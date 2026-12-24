// Window checks drive the real window, but nobody at this Mac may notice them. Started with any flag
// that ends in "-test", the app stays out of the Dock and the app switcher, never becomes active, and
// its windows are on screen but fully clear, behind everything, and deaf to the real pointer. Panels
// close at once as if cancelled, nothing is opened in other apps, and the clipboard is one of its own.
#import <AppKit/AppKit.h>
#import <crt_externs.h>
#import <objc/runtime.h>
#include <stdint.h>
#include <string.h>

static bool g_quiet;
static IMP g_order_back, g_set_alpha, g_is_active;

bool t3_shell_is_quiet(void) { return g_quiet; }

static void show_clear(NSWindow *self) {
    ((void (*)(id, SEL, CGFloat))g_set_alpha)(self, @selector(setAlphaValue:), 0.0);
    self.ignoresMouseEvents = YES;
    self.collectionBehavior |= NSWindowCollectionBehaviorStationary | NSWindowCollectionBehaviorIgnoresCycle;
    ((void (*)(id, SEL, id))g_order_back)(self, @selector(orderBack:), nil);
}

static void order_front(NSWindow *self, SEL cmd, id sender) { (void)cmd; (void)sender; show_clear(self); }
static void order_front_regardless(NSWindow *self, SEL cmd) { (void)cmd; show_clear(self); }
static void set_alpha(NSWindow *self, SEL cmd, CGFloat to) { (void)to; ((void (*)(id, SEL, CGFloat))g_set_alpha)(self, cmd, 0.0); }
static void nothing(id self, SEL cmd) { (void)self; (void)cmd; }
static void nothing_flag(id self, SEL cmd, BOOL yes) { (void)self; (void)cmd; (void)yes; }
static NSInteger no_attention(id self, SEL cmd, NSUInteger kind) { (void)self; (void)cmd; (void)kind; return 0; }
static BOOL say_yes(id self, SEL cmd) { (void)self; (void)cmd; return YES; }
static BOOL is_key(NSWindow *self, SEL cmd) { (void)cmd; return ![self isKindOfClass:NSPanel.class]; }
static NSModalResponse cancelled(id self, SEL cmd) { (void)self; (void)cmd; return NSModalResponseCancel; }
static BOOL open_none(id self, SEL cmd, NSURL *url) { (void)self; (void)cmd; (void)url; return NO; }
static void show_none(id self, SEL cmd, NSArray *urls) { (void)self; (void)cmd; (void)urls; }
// What a check copies must not replace what the user copied.
static NSPasteboard *own_board(id self, SEL cmd) {
    (void)self; (void)cmd;
    static NSPasteboard *board;
    if (!board) board = [NSPasteboard pasteboardWithUniqueName];
    return board;
}
static BOOL set_policy(NSApplication *self, SEL cmd, NSApplicationActivationPolicy to);
static IMP g_set_policy;
static BOOL set_policy(NSApplication *self, SEL cmd, NSApplicationActivationPolicy to) {
    (void)to;
    return ((BOOL (*)(id, SEL, NSInteger))g_set_policy)(self, cmd, NSApplicationActivationPolicyAccessory);
}

// Every method must be there: a check that might show a window does not start.
static IMP swap(Class kind, SEL name, IMP with) {
    Method m = class_getInstanceMethod(kind, name);
    if (!m) { fprintf(stderr, "FAIL cannot hide the window: no %s\n", sel_getName(name)); _exit(3); }
    IMP was = method_getImplementation(m);
    // Adds it when the class only inherits it.
    if (!class_addMethod(kind, name, with, method_getTypeEncoding(m))) method_setImplementation(m, with);
    return was;
}

__attribute__((constructor)) static void hide_checks(void) {
    @autoreleasepool {
        int n = *_NSGetArgc();
        char **args = *_NSGetArgv();
        for (int i = 1; i < n; i++) {
            size_t len = strlen(args[i]);
            if (len > 7 && strncmp(args[i], "--", 2) == 0 && strcmp(args[i] + len - 5, "-test") == 0) g_quiet = true;
        }
        if (!g_quiet) return;
        // Before AppKit starts, or the Dock would show the bundle's icon for a moment.
        NSMutableDictionary *info = (NSMutableDictionary *)NSBundle.mainBundle.infoDictionary;
        if ([info isKindOfClass:NSMutableDictionary.class]) info[@"LSUIElement"] = @"1";
        Class win = NSWindow.class, app = NSApplication.class;
        g_order_back = class_getMethodImplementation(win, @selector(orderBack:));
        g_set_alpha = swap(win, @selector(setAlphaValue:), (IMP)set_alpha);
        swap(win, @selector(makeKeyAndOrderFront:), (IMP)order_front);
        swap(win, @selector(orderFront:), (IMP)order_front);
        swap(win, @selector(orderFrontRegardless), (IMP)order_front_regardless);
        swap(win, @selector(isKeyWindow), (IMP)is_key);
        g_is_active = swap(app, @selector(isActive), (IMP)say_yes);
        g_set_policy = swap(app, @selector(setActivationPolicy:), (IMP)set_policy);
        swap(app, @selector(activateIgnoringOtherApps:), (IMP)nothing_flag);
        if ([app instancesRespondToSelector:@selector(activate)]) swap(app, @selector(activate), (IMP)nothing);
        swap(app, @selector(requestUserAttention:), (IMP)no_attention);
        swap(NSSavePanel.class, @selector(runModal), (IMP)cancelled);
        swap(NSOpenPanel.class, @selector(runModal), (IMP)cancelled);
        swap(NSAlert.class, @selector(runModal), (IMP)cancelled);
        swap(NSWorkspace.class, @selector(openURL:), (IMP)open_none);
        swap(NSWorkspace.class, @selector(activateFileViewerSelectingURLs:), (IMP)show_none);
        swap(object_getClass(NSPasteboard.class), @selector(generalPasteboard), (IMP)own_board);
    }
}

// Whether a person at this Mac could tell that the app runs.
int32_t t3_shell_test_unseen(void) {
    @autoreleasepool {
        if (!g_quiet || NSApp.activationPolicy == NSApplicationActivationPolicyRegular) return 0;
        if (((BOOL (*)(id, SEL))g_is_active)(NSApp, @selector(isActive))) return 0;
        for (NSWindow *w in NSApp.windows) if (w.visible && (w.alphaValue > 0.0 || !w.ignoresMouseEvents)) return 0;
        return 1;
    }
}
