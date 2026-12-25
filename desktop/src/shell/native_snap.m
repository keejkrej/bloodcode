// SnapShots: a shortcut that works in every app, and a picture of the window the user is in, taken by
// the system's own `screencapture`. Nothing is captured before the user turned it on and macOS allowed
// it. A window check gets a painted picture instead, and no shortcut of it reaches other apps.
#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#import <Carbon/Carbon.h>
#import <ImageIO/ImageIO.h>
#import <QuartzCore/QuartzCore.h>
#include <stdint.h>
#include <string.h>

extern uint64_t blood_ui_post_event(uint64_t host, uint64_t kind, uint64_t mods, int64_t a, int64_t b);
bool t3_shell_is_quiet(void);
uint64_t t3_shell_host(void);
void t3_shell_show_window(void);

enum { WAKE = 11, WAKE_SNAP = 7015, MOST_NEWS = 32, WIDEST = 2560, HIGHEST = 1600, MOST_TEXT = 32000, MOST_ELEMENTS = 10000, DEEPEST = 60 };
enum { SOUND = 1, CLICK = 2, FLASH = 4, FLY = 8, TEXT = 16, TEST = 32 };

static NSMutableArray<NSData *> *g_told;

static void tell(NSDictionary *what) {
    dispatch_async(dispatch_get_main_queue(), ^{
        NSData *json = [NSJSONSerialization dataWithJSONObject:what options:0 error:nil];
        if (!g_told) g_told = [NSMutableArray array];
        if (!json || g_told.count >= MOST_NEWS) return;
        [g_told addObject:json];
        blood_ui_post_event(t3_shell_host(), WAKE, 0, WAKE_SNAP, 0);
    });
}

uint64_t t3_shell_snap_take(uint8_t *out, uint64_t cap) {
    NSData *first = g_told.firstObject;
    if (!first) return 0;
    if (first.length <= cap) { memcpy(out, first.bytes, first.length); [g_told removeObjectAtIndex:0]; }
    return first.length;
}

int32_t t3_shell_snap_can(void) { return 1; }

// ---- the shortcut

static EventHotKeyRef g_key;
static NSTimer *g_pair;
static CFTimeInterval g_last;

static void pressed(void) {
    CFTimeInterval now = CACurrentMediaTime();
    if (now - g_last < 0.5) return;
    g_last = now;
    tell(@{ @"what": @"pressed" });
}

static OSStatus on_key(EventHandlerCallRef next, EventRef e, void *own) { (void)next; (void)e; (void)own; pressed(); return noErr; }

// The device's own bits for the left and the right key: Shift, Command, Control, Option.
static const CGEventFlags PAIRS[4][2] = {
    { NX_DEVICELSHIFTKEYMASK, NX_DEVICERSHIFTKEYMASK }, { NX_DEVICELCMDKEYMASK, NX_DEVICERCMDKEYMASK },
    { NX_DEVICELCTLKEYMASK, NX_DEVICERCTLKEYMASK }, { NX_DEVICELALTKEYMASK, NX_DEVICERALTKEYMASK },
};

// Which pair is held, from 1, or 0.
int32_t t3_shell_snap_held(void) {
    CGEventFlags now = CGEventSourceFlagsState(kCGEventSourceStateCombinedSessionState);
    for (int i = 0; i < 4; i++) if ((now & PAIRS[i][0]) && (now & PAIRS[i][1])) return i + 1;
    return 0;
}

// Two Shifts can also overlap while somebody types capitals, so a key typed since both were up spoils it.
static void watch_pair(uint32_t which) {
    CGEventFlags left = PAIRS[which][0], right = PAIRS[which][1];
    __block bool down = false;
    __block uint32_t typed = CGEventSourceCounterForEventType(kCGEventSourceStateCombinedSessionState, kCGEventKeyDown);
    g_pair = [NSTimer timerWithTimeInterval:0.05 repeats:YES block:^(NSTimer *t) {
        (void)t;
        CGEventFlags now = CGEventSourceFlagsState(kCGEventSourceStateCombinedSessionState);
        uint32_t count = CGEventSourceCounterForEventType(kCGEventSourceStateCombinedSessionState, kCGEventKeyDown);
        bool both = (now & left) && (now & right);
        if (both && !down && count == typed) pressed();
        down = both;
        if (!(now & (left | right))) typed = count;
    }];
    g_pair.tolerance = 0.02;
    [NSRunLoop.mainRunLoop addTimer:g_pair forMode:NSRunLoopCommonModes];
}

// The key that types `name` on the user's keyboard, or -1.
static int code_of(NSString *name) {
    NSDictionary *named = @{ @"enter": @(kVK_Return), @"tab": @(kVK_Tab), @" ": @(kVK_Space), @"escape": @(kVK_Escape), @"backspace": @(kVK_Delete), @"delete": @(kVK_ForwardDelete), @"home": @(kVK_Home), @"end": @(kVK_End), @"pageup": @(kVK_PageUp), @"pagedown": @(kVK_PageDown), @"arrowleft": @(kVK_LeftArrow), @"arrowright": @(kVK_RightArrow), @"arrowup": @(kVK_UpArrow), @"arrowdown": @(kVK_DownArrow), @"f1": @(kVK_F1), @"f2": @(kVK_F2), @"f3": @(kVK_F3), @"f4": @(kVK_F4), @"f5": @(kVK_F5), @"f6": @(kVK_F6), @"f7": @(kVK_F7), @"f8": @(kVK_F8), @"f9": @(kVK_F9), @"f10": @(kVK_F10), @"f11": @(kVK_F11), @"f12": @(kVK_F12) };
    if (named[name]) return [named[name] intValue];
    TISInputSourceRef source = TISCopyCurrentKeyboardLayoutInputSource();
    if (!source) return -1;
    CFDataRef data = TISGetInputSourceProperty(source, kTISPropertyUnicodeKeyLayoutData);
    int found = -1;
    for (UInt16 code = 0; data && code < 128 && found < 0; code++) {
        UInt32 dead = 0;
        UniChar text[4];
        UniCharCount n = 0;
        UCKeyTranslate((const UCKeyboardLayout *)CFDataGetBytePtr(data), code, kUCKeyActionDown, 0, LMGetKbdType(), kUCKeyTranslateNoDeadKeysMask, &dead, 4, &n, text);
        if (n && [[[NSString stringWithCharacters:text length:n] lowercaseString] isEqualToString:name]) found = code;
    }
    CFRelease(source);
    return found;
}

// `mods` counts Command 1, Shift 2, Option 4, Control 8.
static bool register_key(NSString *name, uint32_t mods, EventHotKeyRef *out) {
    int code = code_of(name);
    if (code < 0) return false;
    UInt32 wants = (mods & 1 ? cmdKey : 0) | (mods & 2 ? shiftKey : 0) | (mods & 4 ? optionKey : 0) | (mods & 8 ? controlKey : 0);
    EventHotKeyID id = { 'BLSN', 1 };
    return RegisterEventHotKey((UInt32)code, wants, id, GetApplicationEventTarget(), 0, out) == noErr;
}

// Watches a pair (kind 1, `which` from 0), a key (kind 2) or nothing. 1 when it does.
int32_t t3_shell_snap_watch(uint32_t kind, uint32_t which, const uint8_t *key, uint64_t len) {
    @autoreleasepool {
        if (g_key) { UnregisterEventHotKey(g_key); g_key = NULL; }
        [g_pair invalidate];
        g_pair = nil;
        if (t3_shell_is_quiet()) return kind != 0;
        if (kind == 1) { if (which > 3) return 0; watch_pair(which); return 1; }
        if (kind != 2) return 0;
        static bool listens;
        if (!listens) {
            EventTypeSpec what = { kEventClassKeyboard, kEventHotKeyPressed };
            listens = InstallApplicationEventHandler(on_key, 1, &what, NULL, NULL) == noErr;
        }
        NSString *name = [[NSString alloc] initWithBytes:key length:len encoding:NSUTF8StringEncoding] ?: @"";
        return listens && register_key(name, which, &g_key);
    }
}

// Whether the system would give us this key. It is not kept.
int32_t t3_shell_snap_free(uint32_t mods, const uint8_t *key, uint64_t len) {
    @autoreleasepool {
        EventHotKeyRef probe = NULL;
        if (!register_key([[NSString alloc] initWithBytes:key length:len encoding:NSUTF8StringEncoding] ?: @"", mods, &probe)) return 0;
        UnregisterEventHotKey(probe);
        return 1;
    }
}

// ---- what macOS has to allow

// 1 for the screen, 2 for reading other apps' text.
uint32_t t3_shell_snap_access(void) {
    if (t3_shell_is_quiet()) return 3;
    return (CGPreflightScreenCaptureAccess() ? 1u : 0u) | (AXIsProcessTrusted() ? 2u : 0u);
}

// Asks, and shows the place in System Settings when the system does not ask again.
void t3_shell_snap_ask(uint32_t reader) {
    if (t3_shell_is_quiet()) return;
    @autoreleasepool {
        bool given = reader ? AXIsProcessTrustedWithOptions((__bridge CFDictionaryRef)@{ (__bridge id)kAXTrustedCheckOptionPrompt: @YES }) : CGRequestScreenCaptureAccess();
        if (given) return;
        NSString *place = reader ? @"Privacy_Accessibility" : @"Privacy_ScreenCapture";
        [NSWorkspace.sharedWorkspace openURL:[NSURL URLWithString:[@"x-apple.systempreferences:com.apple.preference.security?" stringByAppendingString:place]]];
    }
}

// ---- sound, flash and flight

void t3_shell_snap_play(uint32_t click) {
    if (t3_shell_is_quiet()) return;
    static NSSound *sounds[2];
    if (!sounds[click != 0]) {
        NSString *shutter = @"/System/Library/Components/CoreAudio.component/Contents/SharedSupport/SystemSounds/system/Screen Capture.aif";
        sounds[click != 0] = click ? ([[NSSound alloc] initWithContentsOfFile:shutter byReference:YES] ?: [NSSound soundNamed:@"Tink"]) : [NSSound soundNamed:@"Blow"];
    }
    [sounds[click != 0] stop];
    [sounds[click != 0] play];
}

// From the screen's top left, as Core Graphics counts, to AppKit's bottom left.
static NSRect flipped(CGRect r) { return NSMakeRect(r.origin.x, NSMaxY(NSScreen.screens.firstObject.frame) - r.origin.y - r.size.height, r.size.width, r.size.height); }

static NSPanel *g_over;

static NSPanel *overlay(NSRect at) {
    [g_over orderOut:nil];
    NSPanel *p = [[NSPanel alloc] initWithContentRect:at styleMask:NSWindowStyleMaskBorderless | NSWindowStyleMaskNonactivatingPanel backing:NSBackingStoreBuffered defer:NO];
    p.releasedWhenClosed = NO;
    p.opaque = NO;
    p.backgroundColor = NSColor.clearColor;
    p.ignoresMouseEvents = YES;
    p.hidesOnDeactivate = NO;
    p.level = NSPopUpMenuWindowLevel;
    p.collectionBehavior = NSWindowCollectionBehaviorCanJoinAllSpaces | NSWindowCollectionBehaviorFullScreenAuxiliary | NSWindowCollectionBehaviorTransient;
    p.contentView.wantsLayer = YES;
    p.contentView.layer.cornerRadius = 10.0;
    p.contentView.layer.masksToBounds = YES;
    g_over = p;
    return p;
}

static void fade(NSPanel *p, NSRect to, double seconds, void (^then)(void)) {
    [NSAnimationContext runAnimationGroup:^(NSAnimationContext *c) {
        c.duration = seconds;
        c.timingFunction = [CAMediaTimingFunction functionWithName:kCAMediaTimingFunctionEaseInEaseOut];
        [p.animator setFrame:to display:YES];
        p.animator.alphaValue = 0.0;
    } completionHandler:^{ [p orderOut:nil]; if (g_over == p) g_over = nil; if (then) then(); }];
}

static bool still(void) { return NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion; }

static void flash(CGRect bounds) {
    NSPanel *p = overlay(flipped(bounds));
    p.contentView.layer.backgroundColor = [NSColor colorWithWhite:1.0 alpha:0.45].CGColor;
    [p orderFrontRegardless];
    fade(p, p.frame, 0.32, nil);
}

// The picture flies from its window into the composer, at the foot of ours.
static void fly(CGRect bounds, CGImageRef picture) {
    NSWindow *home = NSApp.mainWindow;
    if (!home) for (NSWindow *w in NSApp.windows) if (![w isKindOfClass:NSPanel.class] && w.visible) { home = w; break; }
    if (!home || still()) return;
    NSPanel *p = overlay(flipped(bounds));
    p.contentView.layer.contents = (__bridge id)picture;
    p.contentView.layer.contentsGravity = kCAGravityResizeAspectFill;
    [p orderFrontRegardless];
    NSRect at = home.frame;
    fade(p, NSMakeRect(NSMidX(at) - 90.0, NSMinY(at) + 90.0, 180.0, 112.0), 0.42, nil);
}

// ---- the window in front

@interface T3Shot : NSObject
@property(nonatomic) CGWindowID window;
@property(nonatomic) CGRect bounds;
@property(nonatomic) pid_t pid;
@property(nonatomic, copy) NSString *title, *app, *bundle, *path;
@property(nonatomic) NSImage *icon;
@end
@implementation T3Shot
@end

// A strip that belongs to the window behind it, as tab bars and toolbars of some apps do.
static bool is_strip(CGRect a, CGRect b) {
    return (a.origin.x == b.origin.x && a.size.width == b.size.width && a.origin.y <= b.origin.y && b.origin.y - a.origin.y <= b.size.height * 0.25 && a.size.height <= a.size.width * 0.25 && a.size.height <= b.size.height * 0.25)
        || (a.origin.y == b.origin.y && a.size.height == b.size.height && a.origin.x <= b.origin.x && b.origin.x - a.origin.x <= b.size.width * 0.25 && a.size.width <= a.size.height * 0.25 && a.size.width <= b.size.width * 0.25);
}

static T3Shot *front(void) {
    NSRunningApplication *app = NSWorkspace.sharedWorkspace.frontmostApplication;
    if (!app) return nil;
    NSArray *all = CFBridgingRelease(CGWindowListCopyWindowInfo(kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements, kCGNullWindowID));
    NSMutableArray<T3Shot *> *mine = [NSMutableArray array];
    for (NSDictionary *w in all) {
        if ([w[(id)kCGWindowOwnerPID] intValue] != app.processIdentifier || [w[(id)kCGWindowLayer] intValue] != 0 || [w[(id)kCGWindowAlpha] doubleValue] <= 0.0) continue;
        CGRect at;
        if (!CGRectMakeWithDictionaryRepresentation((CFDictionaryRef)w[(id)kCGWindowBounds], &at) || at.size.width <= 0 || at.size.height <= 0) continue;
        T3Shot *s = [[T3Shot alloc] init];
        s.window = [w[(id)kCGWindowNumber] unsignedIntValue];
        s.bounds = at;
        s.title = [w[(id)kCGWindowName] isKindOfClass:NSString.class] ? w[(id)kCGWindowName] : @"";
        // The sign that a window is being shared is a window of its own.
        if ([s.title isEqualToString:@"Window"] && at.size.width < 100 && at.size.height < 28) continue;
        [mine addObject:s];
    }
    for (NSUInteger i = 0; i < mine.count; i++) {
        T3Shot *s = mine[i];
        bool strip = false;
        if (![s.title stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceCharacterSet].length) for (NSUInteger j = i + 1; j < mine.count; j++) if (is_strip(s.bounds, mine[j].bounds)) strip = true;
        if (strip) continue;
        s.pid = app.processIdentifier;
        s.app = app.localizedName ?: @"Window";
        s.bundle = app.bundleIdentifier ?: @"";
        s.icon = app.icon;
        return s;
    }
    return nil;
}

// ---- its text

static id asked(AXUIElementRef e, CFStringRef what) {
    CFTypeRef v = NULL;
    return AXUIElementCopyAttributeValue(e, what, &v) == kAXErrorSuccess ? CFBridgingRelease(v) : nil;
}

static void read_into(AXUIElementRef e, int depth, NSMutableString *out, NSMutableSet *seen, int *left, CFTimeInterval until) {
    if (depth > DEEPEST || --*left < 0 || out.length >= MOST_TEXT || CACurrentMediaTime() > until) return;
    // What is typed into a password field is nobody's business.
    if ([asked(e, kAXSubroleAttribute) isEqual:(__bridge id)kAXSecureTextFieldSubrole]) return;
    for (id name in @[ (__bridge id)kAXTitleAttribute, (__bridge id)kAXValueAttribute, (__bridge id)kAXDescriptionAttribute ]) {
        id v = asked(e, (__bridge CFStringRef)name);
        if (![v isKindOfClass:NSString.class]) continue;
        NSString *text = [v stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
        if (!text.length || [seen containsObject:text]) continue;
        [seen addObject:text];
        [out appendFormat:out.length ? @"\n%@" : @"%@", text];
    }
    NSArray *inside = asked(e, kAXVisibleChildrenAttribute) ?: asked(e, kAXChildrenAttribute);
    if ([inside isKindOfClass:NSArray.class]) for (id c in inside) read_into((__bridge AXUIElementRef)c, depth + 1, out, seen, left, until);
}

static NSString *text_of(T3Shot *s) {
    if (!AXIsProcessTrusted()) return nil;
    AXUIElementRef app = AXUIElementCreateApplication(s.pid);
    AXUIElementSetMessagingTimeout(app, 0.5f);
    NSMutableString *out = [NSMutableString string];
    NSArray *windows = asked(app, kAXWindowsAttribute);
    if ([windows isKindOfClass:NSArray.class]) for (id w in windows) {
        CGPoint at = CGPointZero;
        CGSize size = CGSizeZero;
        id p = asked((__bridge AXUIElementRef)w, kAXPositionAttribute), z = asked((__bridge AXUIElementRef)w, kAXSizeAttribute);
        if (!p || !z || !AXValueGetValue((__bridge AXValueRef)p, kAXValueCGPointType, &at) || !AXValueGetValue((__bridge AXValueRef)z, kAXValueCGSizeType, &size)) continue;
        if (fabs(at.x - s.bounds.origin.x) > 2 || fabs(at.y - s.bounds.origin.y) > 2 || fabs(size.width - s.bounds.size.width) > 2 || fabs(size.height - s.bounds.size.height) > 2) continue;
        int left = MOST_ELEMENTS;
        read_into((__bridge AXUIElementRef)w, 0, out, [NSMutableSet set], &left, CACurrentMediaTime() + 3.0);
        break;
    }
    CFRelease(app);
    return out.length ? out : nil;
}

// ---- the picture

static NSData *png_of(CGImageRef image) {
    NSMutableData *out = [NSMutableData data];
    CGImageDestinationRef to = CGImageDestinationCreateWithData((CFMutableDataRef)out, CFSTR("public.png"), 1, NULL);
    if (!to) return nil;
    CGImageDestinationAddImage(to, image, NULL);
    bool ok = CGImageDestinationFinalize(to);
    CFRelease(to);
    return ok ? out : nil;
}

static CGImageRef drawn(size_t w, size_t h, void (^paint)(CGContextRef)) {
    CGColorSpaceRef space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    CGContextRef c = CGBitmapContextCreate(NULL, w, h, 8, 0, space, (uint32_t)kCGImageAlphaPremultipliedLast);
    CGColorSpaceRelease(space);
    if (!c) return NULL;
    CGContextSetInterpolationQuality(c, kCGInterpolationHigh);
    paint(c);
    CGImageRef out = CGBitmapContextCreateImage(c);
    CGContextRelease(c);
    return out;
}

static NSString *icon_url(NSImage *icon) {
    if (!icon) return nil;
    NSRect at = NSMakeRect(0, 0, 64, 64);
    CGImageRef big = [icon CGImageForProposedRect:&at context:nil hints:nil];
    if (!big) return nil;
    CGImageRef small = drawn(64, 64, ^(CGContextRef c) { CGContextDrawImage(c, CGRectMake(0, 0, 64, 64), big); });
    NSData *png = small ? png_of(small) : nil;
    if (small) CGImageRelease(small);
    NSString *url = png ? [@"data:image/png;base64," stringByAppendingString:[png base64EncodedStringWithOptions:0]] : nil;
    return url.length <= 100000 ? url : nil;
}

static NSString *cut(NSString *s, NSUInteger most) { return s.length <= most ? s : [s substringToIndex:[s rangeOfComposedCharacterSequenceAtIndex:most].location]; }

// Takes the picture of `s` in the points of the screen, at most 2560 by 1600. NULL if the system gave none.
static CGImageRef taken(T3Shot *s, double scale) {
    NSString *raw = [NSTemporaryDirectory() stringByAppendingPathComponent:[NSString stringWithFormat:@"%@.png", NSUUID.UUID.UUIDString]];
    NSTask *task = [[NSTask alloc] init];
    task.executableURL = [NSURL fileURLWithPath:@"/usr/sbin/screencapture"];
    task.arguments = @[ @"-l", [NSString stringWithFormat:@"%u", s.window], @"-o", @"-x", @"-t", @"png", raw ];
    dispatch_semaphore_t done = dispatch_semaphore_create(0);
    task.terminationHandler = ^(NSTask *t) { (void)t; dispatch_semaphore_signal(done); };
    if (![task launchAndReturnError:nil]) return NULL;
    if (dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, 15 * NSEC_PER_SEC))) { [task terminate]; [NSFileManager.defaultManager removeItemAtPath:raw error:nil]; return NULL; }
    CGImageSourceRef from = CGImageSourceCreateWithURL((CFURLRef)[NSURL fileURLWithPath:raw], NULL);
    CGImageRef big = from ? CGImageSourceCreateImageAtIndex(from, 0, (CFDictionaryRef)@{ (id)kCGImageSourceShouldCacheImmediately: @YES }) : NULL;
    if (from) CFRelease(from);
    [NSFileManager.defaultManager removeItemAtPath:raw error:nil];
    if (!big) return NULL;
    double w = CGImageGetWidth(big), h = CGImageGetHeight(big);
    double k = fmin(fmin(1.0 / scale, 1.0), fmin(WIDEST / w, HIGHEST / h));
    if (k >= 1.0) return big;
    size_t nw = (size_t)fmax(1, round(w * k)), nh = (size_t)fmax(1, round(h * k));
    CGImageRef out = drawn(nw, nh, ^(CGContextRef c) { CGContextDrawImage(c, CGRectMake(0, 0, nw, nh), big); });
    CGImageRelease(big);
    return out;
}

static void failed(uint32_t how, NSString *why) { tell(@{ @"what": @"fail", @"why": why, @"test": @((how & TEST) != 0) }); }

// Captures the window in front. The answer comes as news: `shot` with the file, `tested`, or `fail`.
void t3_shell_snap_shoot(uint32_t how) {
    @autoreleasepool {
        bool quiet = t3_shell_is_quiet();
        if (!quiet && !CGPreflightScreenCaptureAccess()) { failed(how, @"access"); return; }
        T3Shot *s = quiet ? [[T3Shot alloc] init] : front();
        if (!s) { failed(how, @"no-window"); return; }
        if (quiet) { s.app = @"Notes"; s.title = @"Shopping"; s.bundle = @"com.example.notes"; s.bounds = CGRectMake(0, 0, 640, 400); }
        if (how & SOUND) t3_shell_snap_play(how & CLICK);
        double scale = 1.0;
        for (NSScreen *x in NSScreen.screens) if (NSIntersectsRect(x.frame, flipped(s.bounds))) scale = fmax(scale, x.backingScaleFactor);
        dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
            CGImageRef image = quiet ? drawn(640, 400, ^(CGContextRef c) { CGContextSetRGBFillColor(c, 0.95, 0.85, 0.4, 1.0); CGContextFillRect(c, CGRectMake(0, 0, 640, 400)); }) : taken(s, scale);
            if (!image) { failed(how, @"no-picture"); return; }
            if (how & TEST) { CGImageRelease(image); tell(@{ @"what": @"tested" }); return; }
            NSString *text = how & TEXT ? (quiet ? @"Milk\nBread" : text_of(s)) : nil;
            NSISO8601DateFormatter *f = [[NSISO8601DateFormatter alloc] init];
            f.formatOptions |= NSISO8601DateFormatWithFractionalSeconds;
            NSString *when = [f stringFromDate:NSDate.date];
            NSString *title = cut([s.title stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet], 1000);
            NSMutableDictionary *source = [@{ @"kind": @"snap-shot", @"capturedAt": when, @"appName": cut(s.app, 255), @"windowTitle": title.length ? title : cut(s.app, 255) } mutableCopy];
            if (text) {
                NSString *short_text = cut(text, MOST_TEXT);
                source[@"accessibleText"] = short_text;
                source[@"accessibility"] = @{ @"format": @"flat-text", @"text": short_text, @"truncated": @(text.length >= MOST_TEXT) };
            }
            if (s.bundle.length) source[@"appIdentifier"] = cut(s.bundle, 255);
            NSString *icon = icon_url(s.icon);
            if (icon) source[@"appIconDataUrl"] = icon;
            NSString *folder = [NSTemporaryDirectory() stringByAppendingPathComponent:@"bloodcode-snap-shots"];
            [NSFileManager.defaultManager createDirectoryAtPath:folder withIntermediateDirectories:YES attributes:@{ NSFilePosixPermissions: @0700 } error:nil];
            NSString *path = [folder stringByAppendingPathComponent:[NSString stringWithFormat:@"window-%@.png", [when stringByReplacingOccurrencesOfString:@":" withString:@"-"]]];
            NSData *png = png_of(image), *about = [NSJSONSerialization dataWithJSONObject:source options:0 error:nil];
            bool kept = [png writeToFile:path atomically:YES] && [about writeToFile:[path stringByAppendingString:@".json"] atomically:YES];
            if (!kept) { CGImageRelease(image); failed(how, @"no-file"); return; }
            dispatch_async(dispatch_get_main_queue(), ^{
                if (!quiet) {
                    if (how & FLASH) flash(s.bounds);
                    t3_shell_show_window();
                    if (how & FLY) fly(s.bounds, image);
                }
                CGImageRelease(image);
                tell(@{ @"what": @"shot", @"path": path });
            });
        });
    }
}
