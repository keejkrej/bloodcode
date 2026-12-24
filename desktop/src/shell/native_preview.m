// The browser panel's pages. Each tab is a WKWebView laid over the window's own view.
//
// A page is a stranger here. It gets no script handler and nothing else of the app's; its cookies and
// storage live in a store of their own that no other browser shares; it may go to http and https
// addresses only, may not use the camera, the microphone or downloads, and opens nothing in other apps.
#import <AVFoundation/AVFoundation.h>
#import <AppKit/AppKit.h>
#import <WebKit/WebKit.h>
#import <objc/message.h>
#include <stdint.h>
#include <string.h>
#include <sys/stat.h>

extern uint64_t blood_ui_post_event(uint64_t host, uint64_t kind, uint64_t mods, int64_t a, int64_t b);
bool t3_shell_is_quiet(void);
bool t3_preview_takes(NSEvent *e);

enum { EV_HOTKEY = 11, EV_WAKE_PREVIEW = 7013, MAX_NEWS = 256, REFUSED = -9001, NOT_SHOWN = -9002, CRASHED = -9003 };
// How long after an agent's work a dialog waits for its answer, how long after its click a file
// picker is taken for its own, and when either is given up.
enum { HELPED_S = 60, PRESSED_S = 2, WAITING_S = 300, FILM_S = 600 };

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
static bool g_give, g_dragging;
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
// The mouse of an agent must never start a drag the user could see.
- (NSDraggingSession *)beginDraggingSessionWithItems:(NSArray<NSDraggingItem *> *)items event:(NSEvent *)e source:(id<NSDraggingSource>)source {
    return g_dragging ? nil : [super beginDraggingSessionWithItems:items event:e source:source];
}
@end

static NSTimeInterval now_s(void) { return NSProcessInfo.processInfo.systemUptime; }

// A film of one page, made of its own pictures, so that it needs no leave to record the screen.
@interface T3Film : NSObject
@property(nonatomic, strong) AVAssetWriter *writer;
@property(nonatomic, strong) AVAssetWriterInput *input;
@property(nonatomic, strong) AVAssetWriterInputPixelBufferAdaptor *into;
@property(nonatomic, copy) NSString *path;
@property(nonatomic, strong) id awake;
@property(nonatomic) NSTimeInterval start, last;
@property(nonatomic) CGSize size;
@property(nonatomic) uint32_t fps;
@property(nonatomic) NSInteger frames, patience;
@end
@implementation T3Film
@end

@interface T3Page : NSObject <WKNavigationDelegate, WKUIDelegate>
@property(nonatomic) uint64_t tab;
@property(nonatomic, strong) WKWebView *view;
@property(nonatomic, copy) NSString *failed, *why;
@property(nonatomic) NSInteger code;
// An agent works on it out of the user's sight, until this time.
@property(nonatomic) NSTimeInterval staged;
// When an agent last did anything here, and when it last did something a page may answer with a picker.
@property(nonatomic) NSTimeInterval helped, pressed;
// The place the app gave it, the size it is laid out for in its own points or none, and the user's zoom.
@property(nonatomic) NSRect room;
@property(nonatomic) CGFloat wide, high, zoom;
// What the page asks and waits for.
@property(nonatomic, copy) void (^answer)(BOOL, NSString *);
@property(nonatomic, copy) NSString *asking, *asked, *suggested;
@property(nonatomic) NSInteger round;
@property(nonatomic, strong) NSAlert *box;
// The picker an agent's click opened, and files chosen before their picker comes.
@property(nonatomic, copy) void (^pick)(NSArray<NSURL *> *);
@property(nonatomic) bool many;
@property(nonatomic, copy) NSString *kinds;
@property(nonatomic, copy) NSArray<NSURL *> *chosen;
@property(nonatomic) NSTimeInterval chosenAt;
@property(nonatomic, strong) T3Film *film;
// Where the agent's pointer was last, for the film.
@property(nonatomic) NSPoint pointer;
@property(nonatomic) NSTimeInterval pointed;
@end
static T3Page *page(uint64_t tab);
static void film_end(T3Page *p, uint64_t ask);
static void inspect(T3Page *p, bool open);
static NSString *cut(NSString *text, NSUInteger most) { return text.length > most ? [text substringToIndex:most] : text ?: @""; }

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
// Answers what the page waits for. It must be done once for each question, or WebKit stops the app.
- (void)settle:(BOOL)yes text:(NSString *)text {
    void (^then)(BOOL, NSString *) = self.answer;
    NSAlert *box = self.box;
    if (!then) return;
    self.answer = nil;
    self.asking = self.asked = self.suggested = nil;
    self.box = nil;
    if (box.window.sheetParent) [box.window.sheetParent endSheet:box.window returnCode:NSModalResponseAbort];
    then(yes, text);
    [self changed];
}
- (void)choose:(NSArray<NSURL *> *)files {
    void (^then)(NSArray<NSURL *> *) = self.pick;
    if (!then) return;
    self.pick = nil;
    self.kinds = nil;
    then(files.count ? files : nil);
    [self changed];
}
- (void)close {
    [self settle:NO text:nil];
    [self choose:nil];
    film_end(self, 0);
    inspect(self, false);
    for (NSString *key in watched()) [self.view removeObserver:self forKeyPath:key];
    self.view.navigationDelegate = nil;
    self.view.UIDelegate = nil;
    [self.view stopLoading];
    [self.view removeFromSuperview];
}
- (NSDictionary *)state {
    WKWebView *v = self.view;
    NSString *title = cut(v.title, 512);
    return @{ @"tab" : @(self.tab), @"url" : v.URL.absoluteString ?: @"", @"title" : title, @"loading" : @(v.loading), @"progress" : @((int)(v.estimatedProgress * 100.0)),
              @"back" : @(v.canGoBack), @"forward" : @(v.canGoForward), @"failed" : self.failed ?: @"", @"code" : @(self.code), @"why" : self.why ?: @"",
              @"dialog" : self.asking ?: @"", @"dialogText" : self.asked ?: @"", @"dialogDefault" : self.suggested ?: @"",
              @"picks" : @(self.pick ? (self.many ? 2 : 1) : 0), @"kinds" : self.kinds ?: @"", @"filming" : @((bool)(self.film != nil)) };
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
- (void)webViewWebContentProcessDidTerminate:(WKWebView *)v { [self settle:NO text:nil]; [self choose:nil]; [self fail:v.URL.absoluteString code:CRASHED why:@""]; }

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
// Asks the user when they see the page, and an agent that is at work in it; whoever answers first.
- (void)ask:(NSString *)kind text:(NSString *)text suggest:(NSString *)suggest from:(WKFrameInfo *)frame then:(void (^)(BOOL, NSString *))then {
    bool seen = !t3_shell_is_quiet() && self.view.window && !self.view.hidden && self.staged == 0.0;
    bool helped = self.helped != 0.0 && now_s() - self.helped < HELPED_S;
    if (self.answer || (!seen && !helped)) { then(NO, nil); return; }
    self.answer = then;
    self.asking = kind;
    self.asked = cut(text, 2000);
    self.suggested = cut(suggest, 2000);
    NSInteger round = ++self.round;
    [self changed];
    __weak T3Page *weak = self;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, WAITING_S * NSEC_PER_SEC), dispatch_get_main_queue(), ^{ if (weak.round == round && !weak.box) [weak settle:NO text:nil]; });
    if (!seen) return;
    NSAlert *box = [[NSAlert alloc] init];
    box.messageText = [NSString stringWithFormat:@"%@ says", frame.securityOrigin.host.length ? frame.securityOrigin.host : @"This page"];
    box.informativeText = self.asked;
    [box addButtonWithTitle:@"OK"];
    if (![kind isEqualToString:@"alert"]) [box addButtonWithTitle:@"Cancel"];
    NSTextField *field = nil;
    if ([kind isEqualToString:@"prompt"]) {
        field = [[NSTextField alloc] initWithFrame:NSMakeRect(0, 0, 260, 24)];
        field.stringValue = self.suggested;
        box.accessoryView = field;
        box.window.initialFirstResponder = field;
    }
    self.box = box;
    [box beginSheetModalForWindow:self.view.window completionHandler:^(NSModalResponse r) { if (weak.round == round && r != NSModalResponseAbort) { weak.box = nil; [weak settle:r == NSAlertFirstButtonReturn text:field.stringValue]; } }];
}
- (void)webView:(WKWebView *)v runJavaScriptAlertPanelWithMessage:(NSString *)text initiatedByFrame:(WKFrameInfo *)f completionHandler:(void (^)(void))done { (void)v; [self ask:@"alert" text:text suggest:nil from:f then:^(BOOL yes, NSString *said) { (void)yes; (void)said; done(); }]; }
- (void)webView:(WKWebView *)v runJavaScriptConfirmPanelWithMessage:(NSString *)text initiatedByFrame:(WKFrameInfo *)f completionHandler:(void (^)(BOOL))done { (void)v; [self ask:@"confirm" text:text suggest:nil from:f then:^(BOOL yes, NSString *said) { (void)said; done(yes); }]; }
- (void)webView:(WKWebView *)v runJavaScriptTextInputPanelWithPrompt:(NSString *)text defaultText:(NSString *)suggest initiatedByFrame:(WKFrameInfo *)f completionHandler:(void (^)(NSString *))done { (void)v; [self ask:@"prompt" text:text suggest:suggest from:f then:^(BOOL yes, NSString *said) { done(yes ? (said ?: suggest ?: @"") : nil); }]; }
// A picker that an agent's click opened waits for the agent. Only the user's own click shows a panel.
- (void)webView:(WKWebView *)v runOpenPanelWithParameters:(WKOpenPanelParameters *)p initiatedByFrame:(WKFrameInfo *)f completionHandler:(void (^)(NSArray<NSURL *> *))done {
    (void)f;
    NSArray<NSURL *> *chosen = self.chosen;
    self.chosen = nil;
    if (chosen && now_s() - self.chosenAt < PRESSED_S) { done(chosen.count > 1 && !p.allowsMultipleSelection ? nil : chosen); return; }
    [self choose:nil];
    if (self.pressed != 0.0 && now_s() - self.pressed < PRESSED_S) {
        self.pick = done;
        self.many = p.allowsMultipleSelection;
        NSMutableArray *kinds = [NSMutableArray array];
        for (NSString *name in @[ @"_acceptedFileExtensions", @"_acceptedMIMETypes" ]) {
            SEL get = NSSelectorFromString(name);
            if (![p respondsToSelector:get]) continue;
            id list = ((id (*)(id, SEL))objc_msgSend)(p, get);
            if ([list isKindOfClass:NSArray.class]) [kinds addObjectsFromArray:list];
        }
        self.kinds = cut([kinds componentsJoinedByString:@","], 500);
        [self changed];
        __weak T3Page *weak = self;
        void (^mine)(NSArray<NSURL *> *) = self.pick;
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, WAITING_S * NSEC_PER_SEC), dispatch_get_main_queue(), ^{ if (weak.pick == mine) [weak choose:nil]; });
        return;
    }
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

// WebKit chooses its own place for what pages keep.
void t3_shell_preview_home(const uint8_t *folder, uint64_t len) { (void)folder; (void)len; }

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
            @try { [c.preferences setValue:@YES forKey:@"developerExtrasEnabled"]; } @catch (NSException *e) { (void)e; }
            c.mediaTypesRequiringUserActionForPlayback = WKAudiovisualMediaTypeAll;
            p = [[T3Page alloc] init];
            p.tab = tab;
            p.zoom = 1.0;
            p.room = NSMakeRect(0, 0, 800, 600);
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
        // A page that waits for an answer cannot leave.
        [p settle:NO text:nil];
        [p choose:nil];
        [p.view loadRequest:[NSURLRequest requestWithURL:url]];
        return 1;
    }
}

enum { GO_BACK, GO_FORWARD, RELOAD, RELOAD_HARD, STOP, CLOSE, ZOOM, LOOK, INSPECT };

// Puts a page into its place: all of it, or for a chosen size as much as that needs, made smaller
// when it does not fit. The page counts in the points it was laid out for either way.
static void fit(T3Page *p) {
    NSRect at = p.room;
    CGFloat zoom = p.zoom;
    if (p.wide >= 1.0 && p.high >= 1.0) {
        CGFloat most = MAX(1.0, floor(p.wide * MIN(1.0, MIN(at.size.width / p.wide, at.size.height / p.high)))), w = most, h = 0.0;
        // The page counts whole points: a little narrower, until its height comes out as chosen.
        for (; w > 1.0 && w > most - 16.0; w -= 1.0) { h = ceil(p.high * w / p.wide); if (h <= at.size.height && floor(h * p.wide / w) == p.high) break; }
        if (floor(h * p.wide / w) != p.high) { w = most; h = MAX(1.0, floor(p.high * w / p.wide)); }
        zoom *= w / p.wide;
        at = NSMakeRect(floor(NSMidX(at) - w / 2.0), p.view.superview.isFlipped ? at.origin.y : NSMaxY(at) - h, w, h);
    }
    p.view.autoresizingMask = p.wide >= 1.0 ? NSViewMinXMargin | NSViewMinYMargin : NSViewMinXMargin | NSViewHeightSizable;
    if (!NSEqualRects(p.view.frame, at)) p.view.frame = at;
    if (p.view.pageZoom != zoom) p.view.pageZoom = zoom;
}

static NSRect stage_room(T3Page *p, NSView *root) {
    NSRect all = NSInsetRect(root.bounds, 1.0, 1.0);
    return p.wide >= 1.0 ? NSMakeRect(1.0, root.isFlipped ? 1.0 : NSMaxY(all) - p.high, p.wide, p.high) : all;
}

// WebKit has no public way to its inspector, so each step is asked for first.
static id inspector(T3Page *p) {
    SEL get = NSSelectorFromString(@"_inspector");
    return [p.view respondsToSelector:get] ? ((id (*)(id, SEL))objc_msgSend)(p.view, get) : nil;
}
static bool tell_inspector(id it, NSString *what) {
    SEL s = NSSelectorFromString(what);
    if (![it respondsToSelector:s]) return false;
    ((void (*)(id, SEL))objc_msgSend)(it, s);
    return true;
}
static bool inspecting(id it) { SEL s = NSSelectorFromString(@"isVisible"); return [it respondsToSelector:s] && ((BOOL (*)(id, SEL))objc_msgSend)(it, s); }
static void inspect(T3Page *p, bool open) {
    id it = inspector(p);
    if (!open) { if (inspecting(it)) tell_inspector(it, @"close"); return; }
    // In a window of its own: beside the page it would move the page out of its place.
    if (!t3_shell_is_quiet() && tell_inspector(it, @"show")) tell_inspector(it, @"detach");
}

int32_t t3_shell_preview_size(uint64_t tab, uint32_t wide, uint32_t high) {
    @autoreleasepool {
        T3Page *p = page(tab);
        if (!p) return 0;
        p.wide = wide;
        p.high = high;
        if (p.staged != 0.0) p.room = stage_room(p, p.view.superview);
        fit(p);
        return 1;
    }
}

// Search inside WebKit. Neither the page's scripts nor the agent receive the query.
int32_t t3_shell_preview_find(uint64_t tab, uint64_t request, const uint8_t *query, uint64_t len, uint32_t backwards) {
    @autoreleasepool {
        T3Page *p = page(tab);
        NSString *text = [[NSString alloc] initWithBytes:query length:len encoding:NSUTF8StringEncoding];
        if (!p || !text) return 0;
        if (@available(macOS 11.0, *)) {
            WKFindConfiguration *config = [WKFindConfiguration new];
            config.backwards = backwards != 0;
            config.wraps = YES;
            [p.view findString:text withConfiguration:config completionHandler:^(WKFindResult *result) {
                if (len) tell(@{ @"tab": @(tab), @"find": @(request), @"found": @(result.matchFound) });
            }];
            return 1;
        }
        return 0;
    }
}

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
            case ZOOM: p.zoom = n / 100.0; fit(p); break;
            // 0 closes it, 1 opens or closes it, 2 only says whether that can be done.
            case INSPECT: {
                id it = inspector(p);
                for (NSString *need in @[ @"show", @"close", @"detach", @"isVisible" ]) if (![it respondsToSelector:NSSelectorFromString(need)]) return 0;
                if (n < 2) inspect(p, n == 1 && !inspecting(it));
                break;
            }
            case LOOK: p.view.appearance = n == 0 ? nil : [NSAppearance appearanceNamed:n == 1 ? NSAppearanceNameAqua : NSAppearanceNameDarkAqua]; break;
            default: return 0;
        }
        return 1;
    }
}

static void stage(T3Page *p);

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
                p.room = at;
                fit(p);
            }
            if (p.view.hidden == on) {
                NSWindow *win = p.view.window;
                if (!on && [win.firstResponder isKindOfClass:NSView.class] && [(NSView *)win.firstResponder isDescendantOf:p.view]) [win makeFirstResponder:metal()];
                p.view.hidden = !on;
                // What is being filmed goes on out of sight.
                if (!on && p.film) stage(p);
            }
        }
    }
}

// A page nobody looks at is asleep. For an agent it is woken under the window's own view, where it
// has a size and runs but cannot be seen, and put back to sleep half a minute after the last use.
static void stage(T3Page *p) {
    enum { STAGE_S = 30 };
    p.helped = now_s();
    if (!p.view.hidden && p.staged == 0.0) return;
    NSView *base = metal(), *root = base.superview;
    bool on = p.staged != 0.0;
    p.staged = NSDate.timeIntervalSinceReferenceDate + STAGE_S;
    if (!on) {
        [root addSubview:p.view positioned:NSWindowBelow relativeTo:nil];
        p.room = stage_room(p, root);
        fit(p);
        p.view.hidden = NO;
    }
    __weak T3Page *weak = p;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (STAGE_S + 1) * NSEC_PER_SEC), dispatch_get_main_queue(), ^{
        T3Page *q = weak;
        if (!q || q.staged == 0.0 || q.staged > NSDate.timeIntervalSinceReferenceDate) return;
        if (q.film) { stage(q); return; }
        q.staged = 0.0;
        q.view.hidden = YES;
        NSView *over = metal();
        if (over && q.view.superview) [over.superview addSubview:q.view positioned:NSWindowAbove relativeTo:over];
    });
}

// One event of a mouse at a point of the page, in the page's own points from the top left.
static void mouse(T3Page *p, NSEventType type, NSPoint at, NSInteger clicks) {
    static NSInteger number;
    if (type == NSEventTypeLeftMouseDown) number++;
    // WebKit ignores a plain move while the window is not the one the user works in. As a drag that no
    // press came before, it is the same move for the page: no button is down.
    if (type == NSEventTypeMouseMoved) type = NSEventTypeLeftMouseDragged;
    CGFloat zoom = p.view.pageZoom;
    NSPoint in = NSMakePoint(at.x * zoom, p.view.isFlipped ? at.y * zoom : p.view.bounds.size.height - at.y * zoom);
    NSEvent *e = [NSEvent mouseEventWithType:type location:[p.view convertPoint:in toView:nil] modifierFlags:0 timestamp:now_s() windowNumber:p.view.window.windowNumber context:nil eventNumber:number clickCount:clicks pressure:type == NSEventTypeLeftMouseDown || type == NSEventTypeLeftMouseDragged ? 1.0f : 0.0f];
    p.pointer = at;
    p.pointed = now_s();
    if (type == NSEventTypeLeftMouseDown) [p.view mouseDown:e];
    else if (type == NSEventTypeLeftMouseDragged) [p.view mouseDragged:e];
    else [p.view mouseUp:e];
}

// Clicks at a point, or with no `times` only brings the pointer there. The user's pointer and keys
// stay where they are, and the page sees a real mouse.
int32_t t3_shell_preview_press(uint64_t tab, float x, float y, uint32_t times) {
    @autoreleasepool {
        T3Page *p = page(tab);
        NSWindow *win = p.view.window;
        if (!win) return 0;
        stage(p);
        NSPoint at = NSMakePoint(x, y);
        NSResponder *keys = win.firstResponder;
        g_give = true;
        mouse(p, NSEventTypeMouseMoved, at, 0);
        for (NSInteger i = 1; i <= (NSInteger)MIN(times, 3u); i++) {
            mouse(p, NSEventTypeLeftMouseDown, at, i);
            mouse(p, NSEventTypeLeftMouseUp, at, i);
        }
        if (times) p.pressed = now_s();
        if (win.firstResponder != keys) [win makeFirstResponder:keys];
        g_give = false;
        return 1;
    }
}

static void drag_step(T3Page *p, uint64_t ask, NSPoint from, NSPoint to, int step) {
    enum { STEPS = 12 };
    // The page may be gone by now.
    if (page(p.tab) != p || !p.view.window) { g_dragging = false; return; }
    if (step > STEPS) {
        mouse(p, NSEventTypeLeftMouseUp, to, 1);
        g_dragging = false;
        tell(@{ @"tab" : @(p.tab), @"ask" : @(ask), @"ok" : @YES, @"value" : @"null" });
        return;
    }
    CGFloat part = (CGFloat)step / STEPS;
    mouse(p, NSEventTypeLeftMouseDragged, NSMakePoint(from.x + (to.x - from.x) * part, from.y + (to.y - from.y) * part), 1);
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 16 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{ drag_step(p, ask, from, to, step + 1); });
}

// Holds the mouse down from one point to another. The answer comes as news when it let go.
int32_t t3_shell_preview_drag(uint64_t tab, uint64_t ask, float x, float y, float to_x, float to_y) {
    @autoreleasepool {
        T3Page *p = page(tab);
        NSWindow *win = p.view.window;
        if (!win || g_dragging) return 0;
        stage(p);
        NSResponder *keys = win.firstResponder;
        g_give = g_dragging = true;
        mouse(p, NSEventTypeMouseMoved, NSMakePoint(x, y), 0);
        mouse(p, NSEventTypeLeftMouseDown, NSMakePoint(x, y), 1);
        if (win.firstResponder != keys) [win makeFirstResponder:keys];
        g_give = false;
        drag_step(p, ask, NSMakePoint(x, y), NSMakePoint(to_x, to_y), 1);
        return 1;
    }
}

int32_t t3_shell_preview_answer(uint64_t tab, uint32_t yes, uint32_t with_text, const uint8_t *text, uint64_t len) {
    @autoreleasepool {
        T3Page *p = page(tab);
        if (!p.answer) return 0;
        stage(p);
        // What the page does next may open a picker or another dialog.
        p.pressed = now_s();
        [p settle:yes != 0 text:with_text ? string(text, len) : nil];
        return 1;
    }
}

// Gives files, their paths with a zero byte after each, to the picker an agent's click opened or,
// with `ahead`, to the one its next script opens. None closes the picker.
int32_t t3_shell_preview_files(uint64_t tab, uint32_t ahead, const uint8_t *paths, uint64_t len) {
    @autoreleasepool {
        T3Page *p = page(tab);
        if (!p || (!ahead && !p.pick)) return 0;
        NSMutableArray<NSURL *> *files = [NSMutableArray array];
        for (uint64_t from = 0, i = 0; i < len; i++) {
            if (paths[i] != 0) continue;
            NSString *path = string(paths + from, i - from);
            if (!path.length) return 0;
            [files addObject:[NSURL fileURLWithPath:path isDirectory:NO]];
            from = i + 1;
        }
        if (ahead) { p.chosen = files; p.chosenAt = now_s(); } else { stage(p); [p choose:files]; }
        return 1;
    }
}

// ---- films

static NSString *stamp(NSDate *when) {
    NSISO8601DateFormatter *form = [[NSISO8601DateFormatter alloc] init];
    form.formatOptions = NSISO8601DateFormatWithInternetDateTime | NSISO8601DateFormatWithFractionalSeconds;
    return [form stringFromDate:when];
}

// The page in the middle of the film's frame, and the agent's pointer where it was last.
static CVPixelBufferRef film_picture(T3Page *p, T3Film *f, NSImage *image) CF_RETURNS_RETAINED {
    CVPixelBufferRef out = NULL;
    CGImageRef pixels = [image CGImageForProposedRect:NULL context:nil hints:nil];
    if (!pixels || !f.into.pixelBufferPool || CVPixelBufferPoolCreatePixelBuffer(NULL, f.into.pixelBufferPool, &out) != kCVReturnSuccess) return NULL;
    CVPixelBufferLockBaseAddress(out, 0);
    CGColorSpaceRef space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    CGContextRef to = CGBitmapContextCreate(CVPixelBufferGetBaseAddress(out), CVPixelBufferGetWidth(out), CVPixelBufferGetHeight(out), 8, CVPixelBufferGetBytesPerRow(out), space, kCGImageAlphaNoneSkipFirst | kCGBitmapByteOrder32Little);
    CGColorSpaceRelease(space);
    if (to) {
        CGContextSetGrayFillColor(to, 0.0, 1.0);
        CGContextFillRect(to, CGRectMake(0.0, 0.0, f.size.width, f.size.height));
        CGFloat part = MIN(f.size.width / CGImageGetWidth(pixels), f.size.height / CGImageGetHeight(pixels));
        CGRect at = CGRectMake(0.0, 0.0, CGImageGetWidth(pixels) * part, CGImageGetHeight(pixels) * part);
        at.origin = CGPointMake((f.size.width - at.size.width) / 2.0, (f.size.height - at.size.height) / 2.0);
        CGContextDrawImage(to, at, pixels);
        if (p.pointed != 0.0 && now_s() - p.pointed < 1.0 && p.view.bounds.size.width > 0.0) {
            CGFloat unit = at.size.width / p.view.bounds.size.width, zoom = p.view.pageZoom;
            CGPoint tip = CGPointMake(at.origin.x + p.pointer.x * zoom * unit, CGRectGetMaxY(at) - p.pointer.y * zoom * unit);
            CGContextSetRGBFillColor(to, 0.15, 0.4, 0.95, 0.45);
            CGContextSetRGBStrokeColor(to, 1.0, 1.0, 1.0, 0.9);
            CGContextSetLineWidth(to, 2.0 * unit);
            CGContextAddEllipseInRect(to, CGRectMake(tip.x - 9.0 * unit, tip.y - 9.0 * unit, 18.0 * unit, 18.0 * unit));
            CGContextDrawPath(to, kCGPathFillStroke);
        }
        CGContextRelease(to);
    }
    CVPixelBufferUnlockBaseAddress(out, 0);
    return out;
}

static void film_frame(T3Page *p, T3Film *f) {
    if (p.film != f) return;
    NSTimeInterval at = now_s() - f.start;
    if (at > FILM_S || f.writer.status != AVAssetWriterStatusWriting) { film_end(p, 0); return; }
    WKSnapshotConfiguration *how = [[WKSnapshotConfiguration alloc] init];
    how.afterScreenUpdates = NO;
    [p.view takeSnapshotWithConfiguration:how completionHandler:^(NSImage *image, NSError *e) {
        (void)e;
        if (p.film != f) return;
        if (image && f.input.readyForMoreMediaData && (f.frames == 0 || at - f.last > 0.002)) {
            CVPixelBufferRef picture = film_picture(p, f, image);
            if (picture) {
                // The film starts with its first picture, however long that took.
                if ([f.into appendPixelBuffer:picture withPresentationTime:CMTimeMakeWithSeconds(f.frames ? at : 0.0, 600)]) { f.frames++; f.last = at; }
                CVPixelBufferRelease(picture);
            }
        }
        NSTimeInterval rest = MAX(0.004, 1.0 / f.fps - (now_s() - f.start - at));
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(rest * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{ film_frame(p, f); });
    }];
}

int32_t t3_shell_preview_film(uint64_t tab, uint64_t ask, uint32_t fps, const uint8_t *path, uint64_t len) {
    @autoreleasepool {
        T3Page *p = page(tab);
        NSString *file = string(path, len);
        if (!p || !file.length || p.film) return 0;
        stage(p);
        T3Film *f = [[T3Film alloc] init];
        CGFloat scale = p.view.window.backingScaleFactor ?: 1.0;
        CGSize size = CGSizeMake(p.view.bounds.size.width * scale, p.view.bounds.size.height * scale);
        CGFloat less = MIN(1.0, 1920.0 / MAX(size.width, size.height));
        f.size = CGSizeMake(MAX(16.0, floor(size.width * less / 2.0) * 2.0), MAX(16.0, floor(size.height * less / 2.0) * 2.0));
        f.fps = MIN(60u, MAX(1u, fps));
        f.path = file;
        NSError *e = nil;
        f.writer = [AVAssetWriter assetWriterWithURL:[NSURL fileURLWithPath:[file stringByAppendingString:@".part"]] fileType:AVFileTypeMPEG4 error:&e];
        f.input = [AVAssetWriterInput assetWriterInputWithMediaType:AVMediaTypeVideo outputSettings:@{ AVVideoCodecKey : AVVideoCodecTypeH264, AVVideoWidthKey : @(f.size.width), AVVideoHeightKey : @(f.size.height) }];
        f.input.expectsMediaDataInRealTime = YES;
        f.into = [AVAssetWriterInputPixelBufferAdaptor assetWriterInputPixelBufferAdaptorWithAssetWriterInput:f.input sourcePixelBufferAttributes:@{ (id)kCVPixelBufferPixelFormatTypeKey : @(kCVPixelFormatType_32BGRA), (id)kCVPixelBufferWidthKey : @(f.size.width), (id)kCVPixelBufferHeightKey : @(f.size.height) }];
        if (!f.writer || ![f.writer canAddInput:f.input]) return 0;
        [f.writer addInput:f.input];
        if (![f.writer startWriting]) return 0;
        [f.writer startSessionAtSourceTime:kCMTimeZero];
        f.awake = [NSProcessInfo.processInfo beginActivityWithOptions:NSActivityUserInitiatedAllowingIdleSystemSleep reason:@"Recording a page"];
        f.start = now_s();
        p.film = f;
        [p changed];
        film_frame(p, f);
        if (ask) tell(@{ @"tab" : @(tab), @"ask" : @(ask), @"ok" : @YES, @"value" : [NSString stringWithFormat:@"\"%@\"", stamp(NSDate.date)] });
        return 1;
    }
}

// Ends a film. Its file is told as the answer to `ask`, or by itself when nobody asked.
static void film_end(T3Page *p, uint64_t ask) {
    T3Film *f = p.film;
    if (!f) return;
    // Without a single picture there is no film yet.
    if (f.frames == 0 && f.writer.status == AVAssetWriterStatusWriting && f.patience++ < 30 && page(p.tab) == p) {
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 100 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{ if (p.film == f) film_end(p, ask); });
        return;
    }
    p.film = nil;
    [p changed];
    [NSProcessInfo.processInfo endActivity:f.awake];
    uint64_t tab = p.tab;
    NSString *part = [f.path stringByAppendingString:@".part"];
    void (^done)(void) = ^{
        bool ok = f.frames > 0 && f.writer.status == AVAssetWriterStatusCompleted && [NSFileManager.defaultManager moveItemAtPath:part toPath:f.path error:nil];
        if (!ok) [NSFileManager.defaultManager removeItemAtPath:part error:nil];
        chmod(f.path.fileSystemRepresentation, 0600);
        NSNumber *bytes = [NSFileManager.defaultManager attributesOfItemAtPath:f.path error:nil][NSFileSize] ?: @0;
        NSData *json = [NSJSONSerialization dataWithJSONObject:@{ @"path" : f.path, @"sizeBytes" : bytes, @"createdAt" : stamp(NSDate.date) } options:NSJSONWritingWithoutEscapingSlashes error:nil];
        NSString *said = ok ? [[NSString alloc] initWithData:json encoding:NSUTF8StringEncoding] : @"The recording could not be saved.";
        if (ask) tell(@{ @"tab" : @(tab), @"ask" : @(ask), @"ok" : @(ok), @"value" : said });
        else tell(@{ @"tab" : @(tab), @"film" : said, @"saved" : @(ok) });
    };
    if (f.writer.status != AVAssetWriterStatusWriting) { done(); return; }
    [f.input markAsFinished];
    [f.writer endSessionAtSourceTime:CMTimeMakeWithSeconds(MAX(f.last + 1.0 / f.fps, now_s() - f.start), 600)];
    [f.writer finishWritingWithCompletionHandler:^{ dispatch_async(dispatch_get_main_queue(), done); }];
}

int32_t t3_shell_preview_film_end(uint64_t tab, uint64_t ask) {
    @autoreleasepool {
        T3Page *p = page(tab);
        if (!p.film) return 0;
        film_end(p, ask);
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
// between them. With `acts` it does something, so that a file picker it opens is the agent's. The answer comes as news: {"ask", "ok", "value"}, the value as JSON text.
int32_t t3_shell_preview_run(uint64_t tab, uint64_t ask, uint32_t among, uint32_t acts, const uint8_t *code, uint64_t len) {
    @autoreleasepool {
        T3Page *p = page(tab);
        NSString *body = string(code, len);
        if (!p || !body) return 0;
        stage(p);
        if (acts) p.pressed = now_s();
        // Kept, because its variables hold the elements a snapshot named.
        static WKContentWorld *own;
        if (!own) own = [WKContentWorld worldWithName:@"bloodcode"];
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
