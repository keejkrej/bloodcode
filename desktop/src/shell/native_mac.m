// What the `ui` host does not offer on the Mac: File and View menu items, "Settings…" and "About",
// and right clicks. Menu items arrive in the app as `KeyIn.Hotkey` with the ids in frame.blood;
// a right click arrives as a normal pointer press with the right button set.
#import <AppKit/AppKit.h>
#import <ImageIO/ImageIO.h>
#import <objc/runtime.h>
#include <stdint.h>
#include <string.h>

extern uint64_t blood_ui_post_event(uint64_t host, uint64_t kind, uint64_t mods, int64_t a, int64_t b);
bool t3_preview_takes(NSEvent *e);
void t3_shell_preview_start(uint64_t host);
void t3_shell_window_start(void);
void t3_shell_show_window(void);

enum { EV_MOVE = 3, EV_DOWN = 4, EV_UP = 5, EV_HOTKEY = 11, BUTTON_RIGHT = 1 << 16 };

@interface T3ShellMenu : NSObject
@property(nonatomic) uint64_t host;
@end

@implementation T3ShellMenu
- (void)run:(NSMenuItem *)item {
    t3_shell_show_window();
    blood_ui_post_event(self.host, EV_HOTKEY, 0, item.tag, 0);
}
@end

static T3ShellMenu *g_target;
static id g_monitor;

static void add(NSMenu *menu, NSInteger at, NSString *title, NSInteger tag, NSString *key) {
    NSMenuItem *item = [[NSMenuItem alloc] initWithTitle:title action:@selector(run:) keyEquivalent:key];
    item.target = g_target;
    item.tag = tag;
    if (at < 0) [menu addItem:item]; else [menu insertItem:item atIndex:at];
}

// The top bar lies under AppKit's title bar, which takes every press there to drag the window. These
// are the horizontal spans holding our controls; presses on them go to the view instead.
enum { MAX_SPANS = 8 };
static struct { float height, x0[MAX_SPANS], x1[MAX_SPANS]; uint32_t n; } g_strip;

void t3_shell_strip_clear(float height) { g_strip.height = height; g_strip.n = 0; }

void t3_shell_strip_add(float x0, float x1) {
    if (g_strip.n == MAX_SPANS) return;
    g_strip.x0[g_strip.n] = x0;
    g_strip.x1[g_strip.n++] = x1;
}

static bool in_strip_control(NSPoint top_left) {
    if (top_left.y < 0.0 || top_left.y >= g_strip.height) return false;
    for (uint32_t i = 0; i < g_strip.n; i++) if (top_left.x >= g_strip.x0[i] && top_left.x < g_strip.x1[i]) return true;
    return false;
}

static NSPoint content_point(NSWindow *win, NSPoint at) {
    NSPoint pt = [win.contentView convertPoint:at fromView:nil];
    return NSMakePoint(pt.x, win.contentView.isFlipped ? pt.y : win.contentView.bounds.size.height - pt.y);
}

// Posts the press at the pointer's place in the content view, in the host's 1/16-point units.
static void post_press(NSPoint pt, bool right) {
    int64_t x16 = llround(pt.x * 16.0), y16 = llround(pt.y * 16.0);
    blood_ui_post_event(g_target.host, EV_MOVE, 0, x16, y16);
    blood_ui_post_event(g_target.host, EV_DOWN, right ? BUTTON_RIGHT : 0, x16, y16);
    // The host reports a left release itself, wherever it happens.
    if (right) blood_ui_post_event(g_target.host, EV_UP, BUTTON_RIGHT, x16, y16);
}

// Files dropped on the window wait here until the main loop takes them. The host's view takes no
// drags, so it learns to: its class gets the four methods AppKit calls.
enum { MAX_DROPPED = 64, EV_WAKE_DROP = 7012 };
static bool g_drop_ok, g_drop_over;
static NSMutableArray<NSData *> *g_dropped;

static void drop_news(bool over) {
    g_drop_over = over;
    if (g_target) blood_ui_post_event(g_target.host, EV_HOTKEY, 0, EV_WAKE_DROP, 0);
}

static NSArray<NSURL *> *dragged_files(id<NSDraggingInfo> info) {
    return [info.draggingPasteboard readObjectsForClasses:@[ NSURL.class ] options:@{ NSPasteboardURLReadingFileURLsOnlyKey : @YES }];
}

static NSDragOperation drag_entered(id self, SEL cmd, id<NSDraggingInfo> info) {
    (void)self; (void)cmd;
    if (!g_drop_ok || !(info.draggingSourceOperationMask & NSDragOperationCopy) || dragged_files(info).count == 0) return NSDragOperationNone;
    drop_news(true);
    return NSDragOperationCopy;
}

static void drag_exited(id self, SEL cmd, id<NSDraggingInfo> info) { (void)self; (void)cmd; (void)info; drop_news(false); }

static BOOL drag_prepare(id self, SEL cmd, id<NSDraggingInfo> info) { (void)self; (void)cmd; (void)info; return g_drop_ok; }

static BOOL drag_perform(id self, SEL cmd, id<NSDraggingInfo> info) {
    (void)self; (void)cmd;
    BOOL took = NO;
    for (NSURL *url in dragged_files(info)) {
        // Finder may name a file by its number; `filePathURL` has the path.
        NSData *path = [url.filePathURL.path dataUsingEncoding:NSUTF8StringEncoding];
        if (!g_drop_ok || path.length == 0 || g_dropped.count == MAX_DROPPED) continue;
        [g_dropped addObject:path];
        took = YES;
    }
    drop_news(false);
    return took;
}

static NSView *drop_view(void) {
    Class kind = NSClassFromString(@"UiMetalView");
    for (NSWindow *win in NSApp.windows) {
        if ([win isKindOfClass:NSPanel.class]) continue;
        for (NSView *view in win.contentView.subviews) if (kind && [view isKindOfClass:kind]) return view;
    }
    return nil;
}

static void take_drops(void) {
    NSView *view = drop_view();
    if (!view) return;
    g_dropped = [NSMutableArray array];
    Class kind = NSClassFromString(@"UiMetalView");
    class_replaceMethod(kind, @selector(draggingEntered:), (IMP)drag_entered, "Q@:@");
    class_replaceMethod(kind, @selector(draggingExited:), (IMP)drag_exited, "v@:@");
    class_replaceMethod(kind, @selector(prepareForDragOperation:), (IMP)drag_prepare, "c@:@");
    class_replaceMethod(kind, @selector(performDragOperation:), (IMP)drag_perform, "c@:@");
    [view registerForDraggedTypes:@[ NSPasteboardTypeFileURL ]];
}

void t3_shell_accept_drops(uint32_t yes) { g_drop_ok = yes != 0; }
int32_t t3_shell_drop_over(void) { return g_drop_over ? 1 : 0; }

uint64_t t3_shell_take_drop(uint8_t *out, uint64_t cap) {
    @autoreleasepool {
        while (g_dropped.count > 0) {
            NSData *path = g_dropped.firstObject;
            [g_dropped removeObjectAtIndex:0];
            if (path.length > cap) continue;
            memcpy(out, path.bytes, path.length);
            return path.length;
        }
        return 0;
    }
}

static NSURL *file_url(const uint8_t *path, uint64_t len) {
    NSString *text = [[NSString alloc] initWithBytes:path length:len encoding:NSUTF8StringEncoding];
    return text.length ? [NSURL fileURLWithPath:text isDirectory:NO] : nil;
}

int32_t t3_shell_open_file(const uint8_t *path, uint64_t len) {
    @autoreleasepool {
        NSURL *url = file_url(path, len);
        return url && [NSWorkspace.sharedWorkspace openURL:url] ? 1 : 0;
    }
}

// ImageIO reads every format the Mac knows, turns photos upright and scales while it decodes.
int32_t t3_shell_thumbnail(const uint8_t *path, uint64_t len, uint32_t side, uint8_t *out, uint64_t cap) {
    if (side == 0 || side > 1024 || cap < (uint64_t)side * side * 4) return 0;
    @autoreleasepool {
        NSURL *url = file_url(path, len);
        CGImageSourceRef src = url ? CGImageSourceCreateWithURL((__bridge CFURLRef)url, NULL) : NULL;
        if (!src) return 0;
        NSDictionary *about = CFBridgingRelease(CGImageSourceCopyPropertiesAtIndex(src, 0, NULL));
        double w = [about[(id)kCGImagePropertyPixelWidth] doubleValue], h = [about[(id)kCGImagePropertyPixelHeight] doubleValue];
        // A small file can claim a huge picture; 150 megapixels is more than any camera's.
        if (!(w >= 1.0) || !(h >= 1.0) || w * h > 150e6) { CFRelease(src); return 0; }
        // The short side has to fill the square. A very long strip is a little blurred instead.
        double longest = side * fmin(fmax(w, h) / fmin(w, h), 8.0);
        NSDictionary *how = @{ (id)kCGImageSourceCreateThumbnailFromImageAlways : @YES, (id)kCGImageSourceCreateThumbnailWithTransform : @YES, (id)kCGImageSourceThumbnailMaxPixelSize : @(ceil(longest)) };
        CGImageRef image = CGImageSourceCreateThumbnailAtIndex(src, 0, (__bridge CFDictionaryRef)how);
        CFRelease(src);
        if (!image) return 0;
        memset(out, 0, (size_t)side * side * 4);
        CGColorSpaceRef space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
        CGContextRef ctx = CGBitmapContextCreate(out, side, side, 8, (size_t)side * 4, space, (CGBitmapInfo)kCGImageAlphaPremultipliedLast);
        CGColorSpaceRelease(space);
        if (!ctx) { CGImageRelease(image); return 0; }
        CGContextSetInterpolationQuality(ctx, kCGInterpolationHigh);
        CGPathRef round = CGPathCreateWithRoundedRect(CGRectMake(0, 0, side, side), side / 11.2, side / 11.2, NULL);
        CGContextAddPath(ctx, round);
        CGContextClip(ctx);
        CGPathRelease(round);
        double iw = CGImageGetWidth(image), ih = CGImageGetHeight(image), scale = side / fmin(iw, ih);
        CGContextDrawImage(ctx, CGRectMake((side - iw * scale) / 2.0, (side - ih * scale) / 2.0, iw * scale, ih * scale), image);
        CGContextRelease(ctx);
        CGImageRelease(image);
        // The renderer wants straight alpha.
        for (uint64_t i = 0; i < (uint64_t)side * side * 4; i += 4) {
            uint32_t a = out[i + 3];
            if (a != 0 && a != 255) for (int c = 0; c < 3; c++) { uint32_t v = (out[i + c] * 255u + a / 2) / a; out[i + c] = (uint8_t)(v > 255 ? 255 : v); }
        }
        return 1;
    }
}

void t3_shell_install(uint64_t host) {
    @autoreleasepool {
        if (g_target || !NSApp.mainMenu) return;
        g_target = [[T3ShellMenu alloc] init];
        g_target.host = host;
        t3_shell_preview_start(host);
        t3_shell_window_start();
        take_drops();
        NSMenu *bar = NSApp.mainMenu;
        NSMenu *app = bar.itemArray.firstObject.submenu;
        add(app, 0, @"About Bloodcode (unofficial)", 7010, @"");
        [app insertItem:[NSMenuItem separatorItem] atIndex:1];
        add(app, 2, @"Settings…", 7001, @",");
        [app insertItem:[NSMenuItem separatorItem] atIndex:3];

        NSMenuItem *fileItem = [[NSMenuItem alloc] init];
        NSMenu *file = [[NSMenu alloc] initWithTitle:@"File"];
        // No key equivalents here: keybindings.json decides those, and AppKit would win over it.
        add(file, -1, @"New Thread", 7002, @"");
        add(file, -1, @"Add Project…", 7003, @"");
        fileItem.submenu = file;
        [bar insertItem:fileItem atIndex:1];

        for (NSMenuItem *top in bar.itemArray) {
            if (![top.submenu.title isEqualToString:@"View"]) continue;
            NSMenu *view = top.submenu;
            add(view, 0, @"Command Palette…", 7005, @"");
            add(view, 1, @"Toggle Sidebar", 7004, @"");
            [view insertItem:[NSMenuItem separatorItem] atIndex:2];
            add(view, 3, @"Back", 7006, @"");
            add(view, 4, @"Forward", 7007, @"");
            add(view, 5, @"Next Thread", 7008, @"");
            add(view, 6, @"Previous Thread", 7009, @"");
            [view insertItem:[NSMenuItem separatorItem] atIndex:7];
        }
        g_monitor = [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskRightMouseDown | NSEventMaskLeftMouseDown | NSEventMaskKeyDown handler:^NSEvent *(NSEvent *e) {
            // Panels such as the folder picker keep their own clicks.
            if (!e.window.contentView || !e.window.toolbar || [e.window isKindOfClass:NSPanel.class]) return e;
            if (e.type == NSEventTypeKeyDown) return t3_preview_takes(e) ? nil : e;
            if (t3_preview_takes(e)) return e;
            NSPoint pt = content_point(e.window, e.locationInWindow);
            bool right = e.type == NSEventTypeRightMouseDown;
            if (!right && !in_strip_control(pt)) return e;
            if (!right && !e.window.isKeyWindow) [e.window makeKeyAndOrderFront:nil];
            post_press(pt, right);
            return nil;
        }];
    }
}

// Window > Close holds Cmd+W, and AppKit looks in the menu before the view. While the app has a use
// for that key the menu gives it up.
void t3_shell_close_key(uint32_t ours) {
    @autoreleasepool {
        for (NSMenuItem *top in NSApp.mainMenu.itemArray) for (NSMenuItem *item in top.submenu.itemArray) {
            if (item.action != @selector(performClose:)) continue;
            NSString *want = ours ? @"" : @"w";
            if (![item.keyEquivalent isEqualToString:want]) item.keyEquivalent = want;
        }
    }
}

int32_t t3_shell_system_dark(void) {
    @autoreleasepool {
        NSString *style = [NSUserDefaults.standardUserDefaults stringForKey:@"AppleInterfaceStyle"];
        return [style isEqualToString:@"Dark"] ? 1 : 0;
    }
}

int32_t t3_shell_day24(void) {
    @autoreleasepool {
        NSString *hours = [NSDateFormatter dateFormatFromTemplate:@"j" options:0 locale:NSLocale.currentLocale];
        return hours != nil && [hours rangeOfString:@"a"].location == NSNotFound ? 1 : 0;
    }
}

void t3_shell_chime(void) {
    @autoreleasepool { [[NSSound soundNamed:@"Glass"] play]; }
}

// The height of the screen whose bottom-left corner is AppKit's origin; window files count from its top.
float t3_shell_screen_height(void) {
    @autoreleasepool { return (float)NSScreen.screens.firstObject.frame.size.height; }
}

// Whether a window with this AppKit frame would have its title bar on some screen.
int32_t t3_shell_on_screen(float x, float y, float w, float h) {
    @autoreleasepool {
        NSRect bar = NSMakeRect(x, y + h - 40.0, w, 40.0);
        for (NSScreen *s in NSScreen.screens) {
            NSRect seen = NSIntersectionRect(s.visibleFrame, bar);
            if (seen.size.width >= 120.0 && seen.size.height >= 20.0) return 1;
        }
        return 0;
    }
}

int32_t t3_shell_full_screen(void) {
    @autoreleasepool {
        for (NSWindow *w in NSApp.windows) if (w.styleMask & NSWindowStyleMaskFullScreen) return 1;
        return 0;
    }
}

// Links the system asks us to open wait here until the main loop takes them.
enum { MAX_LINKS = 16, EV_WAKE_LINK = 7011 };
static NSMutableArray<NSData *> *g_links;

@interface T3ShellLinks : NSObject
@end

@implementation T3ShellLinks
- (void)open:(NSAppleEventDescriptor *)event reply:(NSAppleEventDescriptor *)reply {
    (void)reply;
    NSData *url = [[event paramDescriptorForKeyword:keyDirectObject].stringValue dataUsingEncoding:NSUTF8StringEncoding];
    if (url.length == 0 || g_links.count == MAX_LINKS) return;
    [g_links addObject:url];
    t3_shell_show_window();
    if (g_target) blood_ui_post_event(g_target.host, EV_HOTKEY, 0, EV_WAKE_LINK, 0);
}
@end

static T3ShellLinks *g_opener;

// A link that starts the app is delivered while AppKit finishes launching, before there is a window,
// so the handler goes in from AppKit's own "will finish launching" notice.
__attribute__((constructor)) static void watch_links(void) {
    @autoreleasepool {
        g_links = [NSMutableArray array];
        g_opener = [[T3ShellLinks alloc] init];
        [NSNotificationCenter.defaultCenter addObserverForName:NSApplicationWillFinishLaunchingNotification object:nil queue:nil usingBlock:^(NSNotification *n) {
            (void)n;
            [NSAppleEventManager.sharedAppleEventManager setEventHandler:g_opener andSelector:@selector(open:reply:) forEventClass:kInternetEventClass andEventID:kAEGetURL];
        }];
    }
}

uint64_t t3_shell_take_link(uint8_t *out, uint64_t cap) {
    @autoreleasepool {
        while (g_links.count > 0) {
            NSData *url = g_links.firstObject;
            [g_links removeObjectAtIndex:0];
            if (url.length > cap) return url.length;
            memcpy(out, url.bytes, url.length);
            return url.length;
        }
        return 0;
    }
}

int32_t t3_shell_test_link(const uint8_t *url, uint64_t len) {
    @autoreleasepool {
        NSString *text = [[NSString alloc] initWithBytes:url length:len encoding:NSUTF8StringEncoding];
        NSAppleEventDescriptor *event = [NSAppleEventDescriptor appleEventWithEventClass:kInternetEventClass eventID:kAEGetURL targetDescriptor:NSAppleEventDescriptor.currentProcessDescriptor returnID:kAutoGenerateReturnID transactionID:kAnyTransactionID];
        [event setParamDescriptor:[NSAppleEventDescriptor descriptorWithString:text] forKeyword:keyDirectObject];
        return [event sendEventWithOptions:NSAppleEventSendNoReply timeout:1.0 error:nil] ? 1 : 0;
    }
}

// What a drag would tell the view, without moving the user's pointer.
@interface T3TestDrag : NSObject
@property(nonatomic, strong) NSPasteboard *draggingPasteboard;
@property(nonatomic) NSDragOperation draggingSourceOperationMask;
@end
@implementation T3TestDrag
@end

int32_t t3_shell_test_drop(const uint8_t *path, uint64_t len, uint32_t step) {
    @autoreleasepool {
        NSView *view = drop_view();
        NSURL *url = file_url(path, len);
        if (!view || !url || ![view.registeredDraggedTypes containsObject:NSPasteboardTypeFileURL]) return 0;
        T3TestDrag *drag = [[T3TestDrag alloc] init];
        drag.draggingPasteboard = [NSPasteboard pasteboardWithUniqueName];
        drag.draggingSourceOperationMask = NSDragOperationCopy;
        [drag.draggingPasteboard writeObjects:@[ url ]];
        id<NSDraggingInfo> info = (id<NSDraggingInfo>)drag;
        int32_t ok = 1;
        if (step == 0) ok = [view draggingEntered:info] == NSDragOperationCopy;
        else if (step == 1) ok = [view prepareForDragOperation:info] && [view performDragOperation:info];
        else [view draggingExited:info];
        [drag.draggingPasteboard releaseGlobally];
        return ok;
    }
}

// For the live self-test: real mouse events at content points, and a menu item picked by title.
int32_t t3_shell_test_press(uint64_t host, float x, float y, uint32_t right) {
    @autoreleasepool {
        if (!g_target || g_target.host != host) return 0;
        NSWindow *win = NSApp.windows.firstObject;
        if (!win) return 0;
        NSPoint at = NSMakePoint(x, win.contentView.bounds.size.height - y);
        NSEventType down = right ? NSEventTypeRightMouseDown : NSEventTypeLeftMouseDown;
        NSEventType up = right ? NSEventTypeRightMouseUp : NSEventTypeLeftMouseUp;
        for (int i = 0; i < 2; i++) {
            [NSApp postEvent:[NSEvent mouseEventWithType:i ? up : down location:at modifierFlags:0
                                              timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:win.windowNumber
                                                context:nil eventNumber:0 clickCount:1 pressure:i ? 0.0f : 1.0f] atStart:NO];
        }
        return 1;
    }
}

// One key press, as from the keyboard. `mods` counts 1 Command, 2 Shift, 4 Option, 8 Control.
int32_t t3_shell_test_key(uint64_t host, uint32_t ch, uint32_t mods) {
    @autoreleasepool {
        if (!g_target || g_target.host != host) return 0;
        NSWindow *win = NSApp.windows.firstObject;
        if (!win) return 0;
        // The US layout's codes for a to z; the host reads command keys by code.
        static const unsigned char letters[26] = { 0, 11, 8, 2, 14, 3, 5, 4, 34, 38, 40, 37, 46, 45, 31, 35, 12, 15, 1, 17, 32, 9, 13, 7, 16, 6 };
        unsigned short code = ch >= 'a' && ch <= 'z' ? letters[ch - 'a'] : ch == ' ' ? 49 : ch == '\r' ? 36 : ch == '\t' ? 48 : ch == 0x1b ? 53 : ch == 0x7f ? 51 : ch == NSLeftArrowFunctionKey ? 123 : ch == NSRightArrowFunctionKey ? 124 : ch == NSDownArrowFunctionKey ? 125 : ch == NSUpArrowFunctionKey ? 126 : 0;
        NSEventModifierFlags flags = (mods & 1 ? NSEventModifierFlagCommand : 0) | (mods & 2 ? NSEventModifierFlagShift : 0) | (mods & 4 ? NSEventModifierFlagOption : 0) | (mods & 8 ? NSEventModifierFlagControl : 0);
        NSString *plain = [NSString stringWithFormat:@"%C", (unichar)ch];
        NSString *text = mods & 2 ? plain.uppercaseString : plain;
        for (int i = 0; i < 2; i++) {
            [NSApp postEvent:[NSEvent keyEventWithType:i ? NSEventTypeKeyUp : NSEventTypeKeyDown location:NSZeroPoint modifierFlags:flags
                                              timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:win.windowNumber context:nil
                                             characters:text charactersIgnoringModifiers:text isARepeat:NO keyCode:code] atStart:NO];
        }
        return 1;
    }
}

int32_t t3_shell_test_menu(uint32_t tag) {
    @autoreleasepool {
        for (NSMenuItem *top in NSApp.mainMenu.itemArray) {
            NSInteger at = [top.submenu indexOfItemWithTag:(NSInteger)tag];
            if (at >= 0) { [top.submenu performActionForItemAtIndex:at]; return 1; }
        }
        return 0;
    }
}
