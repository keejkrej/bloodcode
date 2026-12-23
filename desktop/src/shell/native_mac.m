// What the `ui` host does not offer on the Mac: File and View menu items, "Settings…" and "About",
// and right clicks. Menu items arrive in the app as `KeyIn.Hotkey` with the ids in frame.blood;
// a right click arrives as a normal pointer press with the right button set.
#import <AppKit/AppKit.h>
#include <stdint.h>

extern uint64_t blood_ui_post_event(uint64_t host, uint64_t kind, uint64_t mods, int64_t a, int64_t b);

enum { EV_MOVE = 3, EV_DOWN = 4, EV_UP = 5, EV_HOTKEY = 11, BUTTON_RIGHT = 1 << 16 };

@interface T3ShellMenu : NSObject
@property(nonatomic) uint64_t host;
@end

@implementation T3ShellMenu
- (void)run:(NSMenuItem *)item {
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

// Posts the press at the pointer's place in the content view, in the host's 1/16-point units.
static void post_right(NSWindow *win, NSPoint at) {
    NSView *view = win.contentView;
    if (!view) return;
    NSPoint pt = [view convertPoint:at fromView:nil];
    CGFloat y = view.isFlipped ? pt.y : view.bounds.size.height - pt.y;
    int64_t x16 = llround(pt.x * 16.0), y16 = llround(y * 16.0);
    blood_ui_post_event(g_target.host, EV_MOVE, 0, x16, y16);
    blood_ui_post_event(g_target.host, EV_DOWN, BUTTON_RIGHT, x16, y16);
    blood_ui_post_event(g_target.host, EV_UP, BUTTON_RIGHT, x16, y16);
}

void t3_shell_install(uint64_t host) {
    @autoreleasepool {
        if (g_target || !NSApp.mainMenu) return;
        g_target = [[T3ShellMenu alloc] init];
        g_target.host = host;
        NSMenu *bar = NSApp.mainMenu;
        NSMenu *app = bar.itemArray.firstObject.submenu;
        add(app, 0, @"About T3 Code", 7010, @"");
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
        g_monitor = [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskRightMouseDown handler:^NSEvent *(NSEvent *e) {
            if (!e.window) return e;
            post_right(e.window, e.locationInWindow);
            return nil;
        }];
    }
}

int32_t t3_shell_system_dark(void) {
    @autoreleasepool {
        NSString *style = [NSUserDefaults.standardUserDefaults stringForKey:@"AppleInterfaceStyle"];
        return [style isEqualToString:@"Dark"] ? 1 : 0;
    }
}

// The height of the screen whose bottom-left corner is AppKit's origin; window files count from its top.
float t3_shell_screen_height(void) {
    @autoreleasepool { return (float)NSScreen.screens.firstObject.frame.size.height; }
}

// For the live self-test: sends a real right-press NSEvent through the app, at content points.
int32_t t3_shell_test_right_click(uint64_t host, float x, float y) {
    @autoreleasepool {
        (void)host;
        NSWindow *win = NSApp.windows.firstObject;
        if (!win) return 0;
        NSPoint at = NSMakePoint(x, win.contentView.bounds.size.height - y);
        NSEvent *e = [NSEvent mouseEventWithType:NSEventTypeRightMouseDown location:at modifierFlags:0
                                       timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:win.windowNumber
                                         context:nil eventNumber:0 clickCount:1 pressure:1.0];
        [NSApp postEvent:e atStart:NO];
        return 1;
    }
}
