// How a Mac app with a server inside goes on and ends, as T3 Code does it. Closing the window only
// hides it: the agents go on, and a click in the Dock brings it back. Cmd+Q asks to be held or
// pressed twice. Logging out ends the app at once. The host itself quits when its window closes.
#import <AppKit/AppKit.h>
#import <CoreServices/CoreServices.h>
#import <objc/runtime.h>
#include <stdint.h>

static __weak NSWindow *g_win;
static bool g_away;
static BOOL (*g_reopen)(id, SEL, NSApplication *, BOOL);
static NSApplicationTerminateReply (*g_terminate)(id, SEL, NSApplication *);

void t3_shell_show_window(void) {
    @autoreleasepool {
        g_away = false;
        NSWindow *win = g_win;
        if (!win || (win.visible && win.keyWindow && NSApp.active)) return;
        if (win.miniaturized) [win deminiaturize:nil];
        [win makeKeyAndOrderFront:nil];
        if (!NSApp.active) [NSApp activateIgnoringOtherApps:YES];
    }
}

static BOOL should_close(id self, SEL cmd, NSWindow *win) {
    (void)self; (void)cmd;
    if (win.styleMask & NSWindowStyleMaskFullScreen) {
        // Hidden in full screen it would leave an empty space behind.
        g_away = true;
        [win toggleFullScreen:nil];
    } else {
        [win orderOut:nil];
    }
    return NO;
}

static BOOL reopen(id self, SEL cmd, NSApplication *app, BOOL visible) {
    t3_shell_show_window();
    return g_reopen ? g_reopen(self, cmd, app, visible) : YES;
}

static NSApplicationTerminateReply should_terminate(id self, SEL cmd, NSApplication *app) {
    // The host answers "not now" and quits a moment later. At a log-out, restart or shutdown macOS
    // would take that for a refusal and stop it. The server ends by itself when its app is gone.
    NSAppleEventDescriptor *event = NSAppleEventManager.sharedAppleEventManager.currentAppleEvent;
    if (event && ([event attributeDescriptorForKeyword:kAEQuitReason] || [event paramDescriptorForKeyword:kAEQuitReason])) return NSTerminateNow;
    return g_terminate ? g_terminate(self, cmd, app) : NSTerminateNow;
}

enum { QUIT_DIRECT = 0, QUIT_HOLD = 1, QUIT_TWICE = 2 };
static const NSTimeInterval HOLD = 1.2, TWICE = 0.5, LINGER = 1.2;
static uint32_t g_mode = QUIT_HOLD;
static NSTimeInterval g_pressed;
static NSTimer *g_hold, *g_fade;
static NSView *g_hint;

void t3_shell_quit_mode(uint32_t mode) { g_mode = mode; }

static void hide_hint(void) {
    [g_fade invalidate];
    g_fade = nil;
    [g_hint removeFromSuperview];
    g_hint = nil;
}

static void show_hint(NSWindow *win, NSString *text) {
    hide_hint();
    NSTextField *label = [NSTextField labelWithString:text];
    label.font = [NSFont systemFontOfSize:22.0 weight:NSFontWeightBold];
    bool dark = [[win.effectiveAppearance bestMatchFromAppearancesWithNames:@[ NSAppearanceNameAqua, NSAppearanceNameDarkAqua ]] isEqualToString:NSAppearanceNameDarkAqua];
    label.textColor = dark ? NSColor.blackColor : NSColor.whiteColor;
    [label sizeToFit];
    NSSize in = label.frame.size, all = win.contentView.bounds.size;
    NSSize pill = NSMakeSize(in.width + 64.0, in.height + 32.0);
    CGFloat y = all.height * 0.22;
    NSView *view = [[NSView alloc] initWithFrame:NSMakeRect(floor((all.width - pill.width) / 2.0), win.contentView.isFlipped ? y : all.height - y - pill.height, pill.width, pill.height)];
    view.wantsLayer = YES;
    view.layer.backgroundColor = [(dark ? NSColor.whiteColor : NSColor.blackColor) colorWithAlphaComponent:0.95].CGColor;
    view.layer.cornerRadius = pill.height / 2.0;
    [label setFrameOrigin:NSMakePoint(32.0, 16.0)];
    [view addSubview:label];
    [win.contentView addSubview:view];
    g_hint = view;
    NSAccessibilityPostNotificationWithUserInfo(win, NSAccessibilityAnnouncementRequestedNotification, @{ NSAccessibilityAnnouncementKey : text });
}

static void fade_later(void) {
    [g_fade invalidate];
    g_fade = [NSTimer scheduledTimerWithTimeInterval:LINGER repeats:NO block:^(NSTimer *t) { (void)t; hide_hint(); }];
}

static void end_hold(void) { [g_hold invalidate]; g_hold = nil; }

// macOS drops the release of a letter while Command is down, so the key itself is asked.
static bool is_down(unsigned short code) { return CGEventSourceKeyState(kCGEventSourceStateCombinedSessionState, code); }

static id g_quit_target;
static SEL g_quit_action;

static void quit(void) { [NSApp sendAction:g_quit_action to:g_quit_target from:nil]; }

@interface T3ShellQuit : NSObject
@end

@implementation T3ShellQuit
// The host sends keys to the menu before anyone else sees them, so the menu item is where to ask.
- (void)run:(id)sender {
    (void)sender;
    NSEvent *e = NSApp.currentEvent;
    NSWindow *win = g_win;
    if (g_mode == QUIT_DIRECT || !win.visible || e.type != NSEventTypeKeyDown || !(e.modifierFlags & NSEventModifierFlagCommand)) { quit(); return; }
    if (e.isARepeat || g_hold) return;
    NSTimeInterval now = e.timestamp;
    if (g_pressed > 0.0 && now - g_pressed <= TWICE) { hide_hint(); quit(); return; }
    g_pressed = now;
    if (g_mode == QUIT_TWICE) { show_hint(win, @"Press ⌘Q again to quit"); fade_later(); return; }
    show_hint(win, @"Hold ⌘Q or press twice to quit");
    unsigned short code = e.keyCode;
    __block bool held = false;
    g_hold = [NSTimer scheduledTimerWithTimeInterval:0.02 repeats:YES block:^(NSTimer *t) {
        (void)t;
        if (is_down(code)) {
            // The window goes at once and the app when the key is up, so that no Cmd+Q reaches the next app.
            if (!held && NSProcessInfo.processInfo.systemUptime - now >= HOLD) { held = true; [g_win orderOut:nil]; }
            return;
        }
        end_hold();
        if (held) { hide_hint(); quit(); } else fade_later();
    }];
}
@end

static T3ShellQuit *g_quit;

static void take_quit(void) {
    for (NSMenuItem *item in NSApp.mainMenu.itemArray.firstObject.submenu.itemArray) {
        if (![item.keyEquivalent isEqualToString:@"q"] || !item.action) continue;
        g_quit = [[T3ShellQuit alloc] init];
        g_quit_target = item.target;
        g_quit_action = item.action;
        item.target = g_quit;
        item.action = @selector(run:);
        return;
    }
}

static IMP put(id on, SEL name, IMP with, const char *types) {
    return on ? class_replaceMethod(object_getClass(on), name, with, types) : NULL;
}

void t3_shell_window_start(void) {
    if (g_win) return;
    for (NSWindow *win in NSApp.windows) if (![win isKindOfClass:NSPanel.class] && win.toolbar) { g_win = win; break; }
    if (!g_win || !NSApp.delegate) return;
    put(g_win.delegate, @selector(windowShouldClose:), (IMP)should_close, "c@:@");
    g_reopen = (BOOL (*)(id, SEL, NSApplication *, BOOL))put(NSApp.delegate, @selector(applicationShouldHandleReopen:hasVisibleWindows:), (IMP)reopen, "c@:@c");
    g_terminate = (NSApplicationTerminateReply (*)(id, SEL, NSApplication *))put(NSApp.delegate, @selector(applicationShouldTerminate:), (IMP)should_terminate, "Q@:@");
    [NSNotificationCenter.defaultCenter addObserverForName:NSWindowDidExitFullScreenNotification object:g_win queue:nil usingBlock:^(NSNotification *n) {
        if (g_away) [(NSWindow *)n.object orderOut:nil];
        g_away = false;
    }];
    take_quit();
}

// For the self-test: 0 closes the window as its red button does, 1 clicks the Dock's icon; 2 tells
// whether the window is there, 3 whether the hint about Cmd+Q is.
int32_t t3_shell_test_window(uint32_t what) {
    @autoreleasepool {
        NSWindow *win = g_win;
        if (!win) return 0;
        if (what == 0) [win performClose:nil];
        else if (what == 1) [NSApp.delegate applicationShouldHandleReopen:NSApp hasVisibleWindows:NO];
        else if (what == 2) return win.visible ? 1 : 0;
        else return g_hint.superview ? 1 : 0;
        return 1;
    }
}
