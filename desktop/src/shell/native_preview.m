// The browser panel's pages. Each tab is a WKWebView laid over the window's own view.
//
// A page is a stranger here. It gets no script handler and nothing else of the app's; its cookies and
// storage live in a store of their own that no other browser shares; it may go to http and https
// addresses only, may not use the camera, the microphone or downloads, and opens nothing in other apps.
#import <AppKit/AppKit.h>
#import <WebKit/WebKit.h>
#include <stdint.h>
#include <string.h>

extern uint64_t blood_ui_post_event(uint64_t host, uint64_t kind, uint64_t mods, int64_t a, int64_t b);
bool t3_shell_is_quiet(void);
bool t3_preview_takes(NSEvent *e);

enum { EV_HOTKEY = 11, EV_WAKE_PREVIEW = 7013, MAX_NEWS = 256, REFUSED = -9001, NOT_SHOWN = -9002, CRASHED = -9003 };

static uint64_t g_host;
uint64_t t3_shell_host(void) { return g_host; }
static NSView *g_metal;
static NSMutableDictionary<NSNumber *, id> *g_pages;
// Ready answers and popups in order, and the tabs whose state is to be told anew.
static NSMutableArray<NSData *> *g_news;
static NSMutableOrderedSet<NSNumber *> *g_dirty;
static WKWebsiteDataStore *g_store;
// A Cmd chord was passed from the page to the app, which has had its turn with it.
static bool g_lent, g_waking;

static void wake(void) {
    if (g_waking || !g_host) return;
    g_waking = true;
    dispatch_async(dispatch_get_main_queue(), ^{ g_waking = false; blood_ui_post_event(g_host, EV_HOTKEY, 0, EV_WAKE_PREVIEW, 0); });
}

static void tell(NSDictionary *what) {
    NSData *json = [NSJSONSerialization dataWithJSONObject:what options:0 error:nil];
    if (!json || g_news.count >= MAX_NEWS) return;
    [g_news addObject:json];
    wake();
}

// A web address, and for a frame inside a page also what a page makes up itself.
static bool may_open(NSURL *url, bool main) {
    NSString *scheme = url.scheme.lowercaseString;
    if ([scheme isEqualToString:@"http"] || [scheme isEqualToString:@"https"]) return url.host.length > 0;
    if ([url.absoluteString isEqualToString:@"about:blank"]) return true;
    return !main && ([scheme isEqualToString:@"about"] || [scheme isEqualToString:@"data"] || [scheme isEqualToString:@"blob"]);
}

static WKWebsiteDataStore *store(void) {
    if (g_store) return g_store;
    if (@available(macOS 14.0, *)) {
        if (!t3_shell_is_quiet()) g_store = [WKWebsiteDataStore dataStoreForIdentifier:[[NSUUID alloc] initWithUUIDString:@"6B1F2C54-0B0E-4B7C-9D55-7A3C0E1D5F21"]];
    }
    // Checks leave nothing behind, and an older macOS cannot keep a store of our own.
    if (!g_store) g_store = [WKWebsiteDataStore nonPersistentDataStore];
    return g_store;
}

// The window of a check is never active, and AppKit keeps the first click into such a window to itself.
@interface T3WebView : WKWebView
@end
static bool g_give;
static NSView *metal(void);
@implementation T3WebView
- (BOOL)acceptsFirstMouse:(NSEvent *)e { return t3_shell_is_quiet() || [super acceptsFirstMouse:e]; }
// WebKit takes the keys whenever a script moves the focus in a page. Only the user's click or the
// app may give them away, or what the user types elsewhere would end up in a page an agent uses.
- (BOOL)becomeFirstResponder {
    NSEventType now = NSApp.currentEvent.type;
    if (g_give || now == NSEventTypeLeftMouseDown || now == NSEventTypeRightMouseDown || now == NSEventTypeOtherMouseDown) return [super becomeFirstResponder];
    NSWindow *win = self.window;
    dispatch_async(dispatch_get_main_queue(), ^{ if (win.firstResponder == win) [win makeFirstResponder:metal()]; });
    return NO;
}
@end

@interface T3Page : NSObject <WKNavigationDelegate, WKUIDelegate>
@property(nonatomic) uint64_t tab;
@property(nonatomic, strong) WKWebView *view;
@property(nonatomic, copy) NSString *failed, *why;
@property(nonatomic) NSInteger code;
// An agent works on it out of the user's sight, until this time.
@property(nonatomic) NSTimeInterval staged;
@end

static NSArray<NSString *> *watched(void) { return @[ @"URL", @"title", @"loading", @"estimatedProgress", @"canGoBack", @"canGoForward" ]; }

@implementation T3Page
- (void)changed { [g_dirty addObject:@(self.tab)]; wake(); }
- (void)observeValueForKeyPath:(NSString *)path ofObject:(id)object change:(NSDictionary *)change context:(void *)context {
    (void)path; (void)object; (void)change; (void)context;
    [self changed];
}
- (void)fail:(NSString *)url code:(NSInteger)code why:(NSString *)why {
    self.failed = url ?: @"";
    self.code = code;
    self.why = why ?: @"";
    [self changed];
}
- (void)close {
    for (NSString *key in watched()) [self.view removeObserver:self forKeyPath:key];
    self.view.navigationDelegate = nil;
    self.view.UIDelegate = nil;
    [self.view stopLoading];
    [self.view removeFromSuperview];
}
- (NSDictionary *)state {
    WKWebView *v = self.view;
    NSString *title = v.title ?: @"";
    if (title.length > 512) title = [title substringToIndex:512];
    return @{ @"tab" : @(self.tab), @"url" : v.URL.absoluteString ?: @"", @"title" : title, @"loading" : @(v.loading), @"progress" : @((int)(v.estimatedProgress * 100.0)),
              @"back" : @(v.canGoBack), @"forward" : @(v.canGoForward), @"failed" : self.failed ?: @"", @"code" : @(self.code), @"why" : self.why ?: @"" };
}

- (void)webView:(WKWebView *)v decidePolicyForNavigationAction:(WKNavigationAction *)act decisionHandler:(void (^)(WKNavigationActionPolicy))answer {
    (void)v;
    bool main = !act.targetFrame || act.targetFrame.mainFrame;
    NSURL *url = act.request.URL;
    if (act.shouldPerformDownload || !may_open(url, main)) {
        answer(WKNavigationActionPolicyCancel);
        if (main) tell(@{ @"tab" : @(self.tab), @"refused" : act.shouldPerformDownload ? @"download" : (url.scheme ?: @"") });
        return;
    }
    answer(WKNavigationActionPolicyAllow);
}
- (void)webView:(WKWebView *)v decidePolicyForNavigationResponse:(WKNavigationResponse *)got decisionHandler:(void (^)(WKNavigationResponsePolicy))answer {
    (void)v;
    if (got.canShowMIMEType) { answer(WKNavigationResponsePolicyAllow); return; }
    answer(WKNavigationResponsePolicyCancel);
    if (got.forMainFrame) [self fail:got.response.URL.absoluteString code:NOT_SHOWN why:got.response.MIMEType];
}
- (void)webView:(WKWebView *)v didStartProvisionalNavigation:(WKNavigation *)nav { (void)v; (void)nav; self.failed = nil; self.why = nil; self.code = 0; [self changed]; }
- (void)webView:(WKWebView *)v didFailProvisionalNavigation:(WKNavigation *)nav withError:(NSError *)e { (void)v; (void)nav; [self broke:e]; }
- (void)webView:(WKWebView *)v didFailNavigation:(WKNavigation *)nav withError:(NSError *)e { (void)v; (void)nav; [self broke:e]; }
- (void)broke:(NSError *)e {
    // Stopped by the user or by a newer page, or refused above.
    if (e.code == NSURLErrorCancelled || ([e.domain isEqualToString:@"WebKitErrorDomain"] && e.code == 102)) return;
    [self fail:e.userInfo[NSURLErrorFailingURLStringErrorKey] ?: self.view.URL.absoluteString code:e.code why:e.localizedDescription];
}
- (void)webViewWebContentProcessDidTerminate:(WKWebView *)v { [self fail:v.URL.absoluteString code:CRASHED why:@""]; }

// A new window becomes a tab, and only after a click in the page.
- (WKWebView *)webView:(WKWebView *)v createWebViewWithConfiguration:(WKWebViewConfiguration *)c forNavigationAction:(WKNavigationAction *)act windowFeatures:(WKWindowFeatures *)f {
    (void)v; (void)c; (void)f;
    if (may_open(act.request.URL, true)) tell(@{ @"tab" : @(self.tab), @"popup" : act.request.URL.absoluteString });
    return nil;
}
- (void)webView:(WKWebView *)v requestMediaCapturePermissionForOrigin:(WKSecurityOrigin *)o initiatedByFrame:(WKFrameInfo *)f type:(WKMediaCaptureType)t decisionHandler:(void (^)(WKPermissionDecision))answer {
    (void)v; (void)o; (void)f; (void)t;
    answer(WKPermissionDecisionDeny);
}
- (void)ask:(NSString *)text from:(WKFrameInfo *)frame cancel:(BOOL)cancel then:(void (^)(BOOL))then {
    if (t3_shell_is_quiet() || !self.view.window || self.view.hidden) { then(NO); return; }
    NSAlert *box = [[NSAlert alloc] init];
    box.messageText = [NSString stringWithFormat:@"%@ says", frame.securityOrigin.host.length ? frame.securityOrigin.host : @"This page"];
    box.informativeText = text.length > 2000 ? [text substringToIndex:2000] : text;
    [box addButtonWithTitle:@"OK"];
    if (cancel) [box addButtonWithTitle:@"Cancel"];
    [box beginSheetModalForWindow:self.view.window completionHandler:^(NSModalResponse r) { then(r == NSAlertFirstButtonReturn); }];
}
- (void)webView:(WKWebView *)v runJavaScriptAlertPanelWithMessage:(NSString *)text initiatedByFrame:(WKFrameInfo *)f completionHandler:(void (^)(void))done { (void)v; [self ask:text from:f cancel:NO then:^(BOOL yes) { (void)yes; done(); }]; }
- (void)webView:(WKWebView *)v runJavaScriptConfirmPanelWithMessage:(NSString *)text initiatedByFrame:(WKFrameInfo *)f completionHandler:(void (^)(BOOL))done { (void)v; [self ask:text from:f cancel:YES then:done]; }
- (void)webView:(WKWebView *)v runOpenPanelWithParameters:(WKOpenPanelParameters *)p initiatedByFrame:(WKFrameInfo *)f completionHandler:(void (^)(NSArray<NSURL *> *))done {
    (void)f;
    if (t3_shell_is_quiet() || !v.window) { done(nil); return; }
    NSOpenPanel *panel = [NSOpenPanel openPanel];
    panel.allowsMultipleSelection = p.allowsMultipleSelection;
    panel.canChooseDirectories = p.allowsDirectories;
    [panel beginSheetModalForWindow:v.window completionHandler:^(NSModalResponse r) { done(r == NSModalResponseOK ? panel.URLs : nil); }];
}
@end

static T3Page *page(uint64_t tab) { return g_pages[@(tab)]; }

static NSString *string(const uint8_t *text, uint64_t len) { return [[NSString alloc] initWithBytes:text length:len encoding:NSUTF8StringEncoding]; }

static NSView *metal(void) {
    if (g_metal.window) return g_metal;
    Class kind = NSClassFromString(@"UiMetalView");
    for (NSWindow *win in NSApp.windows) {
        if ([win isKindOfClass:NSPanel.class]) continue;
        for (NSView *view in win.contentView.subviews) if (kind && [view isKindOfClass:kind]) return g_metal = view;
    }
    return nil;
}

void t3_shell_preview_start(uint64_t host) {
    g_host = host;
    if (g_pages) return;
    g_pages = [NSMutableDictionary dictionary];
    g_news = [NSMutableArray array];
    g_dirty = [NSMutableOrderedSet orderedSet];
}

int32_t t3_shell_preview_open(uint64_t tab, const uint8_t *address, uint64_t len) {
    @autoreleasepool {
        NSString *text = string(address, len);
        NSURL *url = text ? [NSURL URLWithString:text] : nil;
        NSView *base = metal();
        if (!g_pages || !base || !url || !may_open(url, true)) return 0;
        T3Page *p = page(tab);
        if (!p) {
            WKWebViewConfiguration *c = [[WKWebViewConfiguration alloc] init];
            c.websiteDataStore = store();
            c.applicationNameForUserAgent = @"Version/18.0 Safari/605.1.15";
            c.preferences.javaScriptCanOpenWindowsAutomatically = NO;
            c.mediaTypesRequiringUserActionForPlayback = WKAudiovisualMediaTypeAll;
            p = [[T3Page alloc] init];
            p.tab = tab;
            p.view = [[T3WebView alloc] initWithFrame:NSMakeRect(0, 0, 800, 600) configuration:c];
            p.view.hidden = YES;
            p.view.navigationDelegate = p;
            p.view.UIDelegate = p;
            p.view.allowsBackForwardNavigationGestures = YES;
            p.view.allowsMagnification = YES;
            if (@available(macOS 13.3, *)) p.view.inspectable = YES;
            for (NSString *key in watched()) [p.view addObserver:p forKeyPath:key options:0 context:NULL];
            g_pages[@(tab)] = p;
            [base.superview addSubview:p.view positioned:NSWindowAbove relativeTo:base];
        }
        [p.view loadRequest:[NSURLRequest requestWithURL:url]];
        return 1;
    }
}

enum { GO_BACK, GO_FORWARD, RELOAD, RELOAD_HARD, STOP, CLOSE, ZOOM, LOOK };

int32_t t3_shell_preview_do(uint64_t tab, uint32_t what, uint32_t n) {
    @autoreleasepool {
        T3Page *p = page(tab);
        if (!p) return 0;
        switch (what) {
            case GO_BACK: [p.view goBack]; break;
            case GO_FORWARD: [p.view goForward]; break;
            case RELOAD: [p.view reload]; break;
            case RELOAD_HARD: [p.view reloadFromOrigin]; break;
            case STOP: [p.view stopLoading]; break;
            case CLOSE: [p close]; [g_pages removeObjectForKey:@(tab)]; [g_dirty removeObject:@(tab)]; break;
            case ZOOM: p.view.pageZoom = n / 100.0; break;
            case LOOK: p.view.appearance = n == 0 ? nil : [NSAppearance appearanceNamed:n == 1 ? NSAppearanceNameAqua : NSAppearanceNameDarkAqua]; break;
            default: return 0;
        }
        return 1;
    }
}

// Shows this tab at a place counted from the content's top left, and hides the others. 0 hides all.
void t3_shell_preview_place(uint64_t tab, float x, float y, float w, float h) {
    @autoreleasepool {
        NSView *base = metal();
        for (NSNumber *key in g_pages) {
            T3Page *p = g_pages[key];
            bool on = key.unsignedLongLongValue == tab && w >= 1.0f && h >= 1.0f;
            if (on && p.staged != 0.0) { p.staged = 0.0; [base.superview addSubview:p.view positioned:NSWindowAbove relativeTo:base]; }
            if (!on && p.staged != 0.0) continue;
            if (on) {
                NSView *root = p.view.superview;
                NSRect at = NSMakeRect(x, root.isFlipped ? y : root.bounds.size.height - y - h, w, h);
                p.view.autoresizingMask = NSViewMinXMargin | NSViewHeightSizable;
                if (!NSEqualRects(p.view.frame, at)) p.view.frame = at;
            }
            if (p.view.hidden == on) {
                NSWindow *win = p.view.window;
                if (!on && [win.firstResponder isKindOfClass:NSView.class] && [(NSView *)win.firstResponder isDescendantOf:p.view]) [win makeFirstResponder:metal()];
                p.view.hidden = !on;
            }
        }
    }
}

// A page nobody looks at is asleep. For an agent it is woken under the window's own view, where it
// has a size and runs but cannot be seen, and put back to sleep half a minute after the last use.
static void stage(T3Page *p) {
    enum { STAGE_S = 30 };
    if (!p.view.hidden && p.staged == 0.0) return;
    NSView *base = metal(), *root = base.superview;
    bool on = p.staged != 0.0;
    p.staged = NSDate.timeIntervalSinceReferenceDate + STAGE_S;
    if (!on) {
        [root addSubview:p.view positioned:NSWindowBelow relativeTo:nil];
        p.view.frame = NSInsetRect(root.bounds, 1.0, 1.0);
        p.view.hidden = NO;
    }
    __weak T3Page *weak = p;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (STAGE_S + 1) * NSEC_PER_SEC), dispatch_get_main_queue(), ^{
        T3Page *q = weak;
        if (!q || q.staged == 0.0 || q.staged > NSDate.timeIntervalSinceReferenceDate) return;
        q.staged = 0.0;
        q.view.hidden = YES;
        NSView *over = metal();
        if (over && q.view.superview) [over.superview addSubview:q.view positioned:NSWindowAbove relativeTo:over];
    });
}

// A click at a point of the page, in its own points from the top left. The user's pointer stays
// where it is, and the page sees a real click.
int32_t t3_shell_preview_press(uint64_t tab, float x, float y, uint32_t times) {
    @autoreleasepool {
        T3Page *p = page(tab);
        NSWindow *win = p.view.window;
        if (!win) return 0;
        stage(p);
        NSPoint at = [p.view convertPoint:NSMakePoint(x, p.view.isFlipped ? y : p.view.bounds.size.height - y) toView:nil];
        static NSInteger number;
        number++;
        NSTimeInterval now = NSProcessInfo.processInfo.systemUptime;
        NSResponder *keys = win.firstResponder;
        g_give = true;
        [p.view mouseMoved:[NSEvent mouseEventWithType:NSEventTypeMouseMoved location:at modifierFlags:0 timestamp:now windowNumber:win.windowNumber context:nil eventNumber:number clickCount:0 pressure:0.0f]];
        for (NSInteger i = 1; i <= (NSInteger)MIN(times, 3u); i++) {
            [p.view mouseDown:[NSEvent mouseEventWithType:NSEventTypeLeftMouseDown location:at modifierFlags:0 timestamp:now windowNumber:win.windowNumber context:nil eventNumber:number clickCount:i pressure:1.0f]];
            [p.view mouseUp:[NSEvent mouseEventWithType:NSEventTypeLeftMouseUp location:at modifierFlags:0 timestamp:now + 0.05 windowNumber:win.windowNumber context:nil eventNumber:number clickCount:i pressure:0.0f]];
        }
        if (win.firstResponder != keys) [win makeFirstResponder:keys];
        g_give = false;
        return 1;
    }
}

static T3Page *page_at_keys(NSWindow *win) {
    NSResponder *r = win.firstResponder;
    if (![r isKindOfClass:NSView.class]) return nil;
    for (NSNumber *key in g_pages) { T3Page *p = g_pages[key]; if (!p.view.hidden && [(NSView *)r isDescendantOf:p.view]) return p; }
    return nil;
}

// The tab whose page gets the keys, or 0.
uint64_t t3_shell_preview_focused(void) {
    @autoreleasepool { T3Page *p = page_at_keys(metal().window); return p ? p.tab : 0; }
}

// Gives the keys to a page, or with 0 back to the app.
void t3_shell_preview_focus(uint64_t tab) {
    @autoreleasepool {
        NSView *base = metal();
        T3Page *p = page(tab);
        g_give = true;
        if (p && !p.view.hidden) [base.window makeFirstResponder:p.view]; else if (page_at_keys(base.window)) [base.window makeFirstResponder:base];
        g_give = false;
    }
}

// Once after each chord a page passed on: whether the app is through with it.
int32_t t3_shell_preview_returned(void) { bool was = g_lent; g_lent = false; return was ? 1 : 0; }

// For the window's event monitor. A press over a page is the page's. A Cmd chord that is not for
// editing goes to the app, whose shortcuts the page would otherwise swallow.
bool t3_preview_takes(NSEvent *e) {
    if (g_pages.count == 0 || !e.window) return false;
    if (e.type != NSEventTypeKeyDown) {
        NSView *root = e.window.contentView.superview ?: e.window.contentView;
        NSView *hit = [root hitTest:root.superview ? [root.superview convertPoint:e.locationInWindow fromView:nil] : e.locationInWindow];
        for (NSNumber *key in g_pages) if (hit && [hit isDescendantOf:((T3Page *)g_pages[key]).view]) return true;
        return false;
    }
    if (!(e.modifierFlags & NSEventModifierFlagCommand) || !page_at_keys(e.window)) return false;
    NSString *key = e.charactersIgnoringModifiers.lowercaseString;
    if (key.length != 1 || [@"cxvaz" containsString:key]) return false;
    unichar c = [key characterAtIndex:0];
    if (c <= ' ' || c >= 0x7f) return false;
    [e.window makeFirstResponder:metal()];
    [NSApp postEvent:e atStart:YES];
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 150 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{ g_lent = true; wake(); });
    return true;
}

// Copies the next piece of news as JSON and returns its length, or 0. One longer than `cap` stays.
uint64_t t3_shell_preview_take(uint8_t *out, uint64_t cap) {
    @autoreleasepool {
        if (g_news.count == 0) {
            NSNumber *tab = g_dirty.firstObject;
            if (!tab) return 0;
            [g_dirty removeObjectAtIndex:0];
            T3Page *p = g_pages[tab];
            NSData *json = p ? [NSJSONSerialization dataWithJSONObject:[p state] options:0 error:nil] : nil;
            if (!json) return t3_shell_preview_take(out, cap);
            [g_news addObject:json];
        }
        NSData *next = g_news.firstObject;
        if (next.length > cap) return next.length;
        [g_news removeObjectAtIndex:0];
        memcpy(out, next.bytes, next.length);
        return next.length;
    }
}

void t3_shell_preview_clear(void) {
    @autoreleasepool {
        [store() removeDataOfTypes:WKWebsiteDataStore.allWebsiteDataTypes modifiedSince:NSDate.distantPast completionHandler:^{}];
    }
}

// Runs the body of an async function in a page, apart from the page's own scripts or, with `among`,
// between them. The answer comes as news: {"ask", "ok", "value"}, the value as JSON text.
int32_t t3_shell_preview_run(uint64_t tab, uint64_t ask, uint32_t among, const uint8_t *code, uint64_t len) {
    @autoreleasepool {
        T3Page *p = page(tab);
        NSString *body = string(code, len);
        if (!p || !body) return 0;
        stage(p);
        // Kept, because its variables hold the elements a snapshot named.
        static WKContentWorld *own;
        if (!own) own = [WKContentWorld worldWithName:@"t3code"];
        WKContentWorld *world = among ? WKContentWorld.pageWorld : own;
        [p.view callAsyncJavaScript:body arguments:@{} inFrame:nil inContentWorld:world completionHandler:^(id value, NSError *e) {
            NSString *text = nil;
            if (!e) {
                NSData *json = [NSJSONSerialization dataWithJSONObject:@[ value ?: NSNull.null ] options:NSJSONWritingFragmentsAllowed error:nil];
                NSString *list = json ? [[NSString alloc] initWithData:json encoding:NSUTF8StringEncoding] : @"[null]";
                text = [list substringWithRange:NSMakeRange(1, list.length - 2)];
            } else text = e.userInfo[@"WKJavaScriptExceptionMessage"] ?: e.localizedDescription;
            tell(@{ @"tab" : @(p.tab), @"ask" : @(ask), @"ok" : @((bool)(e == nil)), @"value" : text ?: @"" });
        }];
        return 1;
    }
}

// Writes what the page shows to a PNG file. The answer is {"ask", "ok", "value"} with its size as
// "WxH". Without a path the value is JSON with the picture in it, one pixel for each point.
int32_t t3_shell_preview_shot(uint64_t tab, uint64_t ask, const uint8_t *path, uint64_t len) {
    @autoreleasepool {
        T3Page *p = page(tab);
        NSString *file = string(path, len);
        if (!p || !file) return 0;
        stage(p);
        WKSnapshotConfiguration *how = [[WKSnapshotConfiguration alloc] init];
        how.afterScreenUpdates = !p.view.hidden && !t3_shell_is_quiet();
        [p.view takeSnapshotWithConfiguration:how completionHandler:^(NSImage *image, NSError *e) {
            CGImageRef pixels = [image CGImageForProposedRect:NULL context:nil hints:nil];
            NSBitmapImageRep *rep = pixels ? [[NSBitmapImageRep alloc] initWithCGImage:pixels] : nil;
            if (rep && file.length == 0) {
                NSBitmapImageRep *small = [[NSBitmapImageRep alloc] initWithBitmapDataPlanes:NULL pixelsWide:(NSInteger)MAX(1.0, ceil(image.size.width)) pixelsHigh:(NSInteger)MAX(1.0, ceil(image.size.height)) bitsPerSample:8 samplesPerPixel:4 hasAlpha:YES isPlanar:NO colorSpaceName:NSDeviceRGBColorSpace bytesPerRow:0 bitsPerPixel:0];
                NSGraphicsContext *to = [NSGraphicsContext graphicsContextWithBitmapImageRep:small];
                CGContextSetInterpolationQuality(to.CGContext, kCGInterpolationHigh);
                CGContextDrawImage(to.CGContext, CGRectMake(0.0, 0.0, small.pixelsWide, small.pixelsHigh), pixels);
                NSData *made = [small representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
                NSString *json = [NSString stringWithFormat:@"{\"mimeType\":\"image/png\",\"width\":%ld,\"height\":%ld,\"data\":\"%@\"}", (long)small.pixelsWide, (long)small.pixelsHigh, [made base64EncodedStringWithOptions:0]];
                tell(@{ @"tab" : @(p.tab), @"ask" : @(ask), @"ok" : @((bool)(made != nil)), @"value" : made ? json : @"the picture could not be made" });
                return;
            }
            NSData *png = [rep representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
            bool ok = png && [png writeToFile:file atomically:YES];
            NSString *said = ok ? [NSString stringWithFormat:@"%ldx%ld", (long)rep.pixelsWide, (long)rep.pixelsHigh] : (e.localizedDescription ?: @"the picture could not be written");
            tell(@{ @"tab" : @(p.tab), @"ask" : @(ask), @"ok" : @(ok), @"value" : said });
        }];
        return 1;
    }
}
