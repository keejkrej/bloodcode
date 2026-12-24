// The window on an iPhone: it shows what the app draws, passes fingers and typing on, and carries
// out what the app asks. The app itself is `mobile/src/bridge.blood`. Everything runs on the main
// thread except the network, which answers there.
#import <QuartzCore/CAMetalLayer.h>
#import <Security/Security.h>
#import <UIKit/UIKit.h>
#import "ui_abi.h" // From the UI library, whose renderer build.sh compiles.

extern uint64_t t3m_open(const uint8_t *saved, size_t saved_n, uint64_t view, int64_t tz_min, int64_t now_ms);
extern void t3m_size(uint64_t h, float w, float tall, float top, float right, float bottom, float left, float keys, bool dark);
extern void t3m_input(uint64_t h, uint32_t kind, int32_t a, int32_t b, uint64_t now_ns);
extern uint32_t t3m_tell(uint64_t h, uint32_t what, uint64_t n, const uint8_t *a, size_t a_n, const uint8_t *b, size_t b_n, uint64_t now_ns);
extern uint32_t t3m_frame(uint64_t h, uint64_t view, uint64_t now_ns, int64_t now_ms);
extern uint64_t t3m_next(uint64_t h);
extern uint64_t t3m_take(uint64_t h, uint8_t *out, size_t out_n);
extern uint32_t blood_last_trap_code(void);

enum { Typed = 1, DraftHeight, Back, Paired, Opened, Closed, Frame, Answered, TryNow };
enum { WantsFrame = 1, HasCommands = 2 };
enum { Move = 3, Down, Up, Scroll };

// Text is a little larger than on a computer, times the phone's own setting for large text.
static const CGFloat BaseZoom = 1.1, LeastWidth = 240;

static uint64_t now_ns(void) { return clock_gettime_nsec_np(CLOCK_MONOTONIC); }
static int64_t now_ms(void) { return (int64_t)(NSDate.date.timeIntervalSince1970 * 1000); }
static NSData *utf8(NSString *s) { return [s dataUsingEncoding:NSUTF8StringEncoding]; }
static NSString *text(NSData *d) { return [[NSString alloc] initWithData:d encoding:NSUTF8StringEncoding]; }

// ---- the credential

// One credential, in the Keychain, readable only on this phone while it is unlocked. The account
// is the server's origin, so it cannot be sent to another one. It is never logged.
static NSString *const Vault = @"dev.bloodcode.phone.credential";

static void vault_forget(void) {
    SecItemDelete((__bridge CFDictionaryRef) @{(id)kSecClass: (id)kSecClassGenericPassword, (id)kSecAttrService: Vault});
}
static BOOL vault_keep(NSString *origin, NSString *secret) {
    vault_forget();
    NSDictionary *item = @{(id)kSecClass: (id)kSecClassGenericPassword, (id)kSecAttrService: Vault, (id)kSecAttrAccount: origin,
                           (id)kSecAttrAccessible: (id)kSecAttrAccessibleWhenUnlockedThisDeviceOnly, (id)kSecAttrSynchronizable: @NO, (id)kSecValueData: utf8(secret)};
    return SecItemAdd((__bridge CFDictionaryRef)item, NULL) == errSecSuccess;
}
static NSString *vault_get(NSString *origin) {
    NSDictionary *q = @{(id)kSecClass: (id)kSecClassGenericPassword, (id)kSecAttrService: Vault, (id)kSecAttrAccount: origin, (id)kSecReturnData: @YES};
    CFTypeRef found = NULL;
    if (SecItemCopyMatching((__bridge CFDictionaryRef)q, &found) != errSecSuccess) return nil;
    return text(CFBridgingRelease(found));
}

// ---- the network

static NSString *const Unpaired = @"This phone is not paired any more. Disconnect it in the settings and pair it again.";
static NSString *const NoAnswer = @"It does not answer. Is it on, and on the same network? The phone may also have to allow this app to use the local network, in the system settings.";

/// Sends nothing on after a redirect, and keeps no cookies, cache or proxy: the credential goes to the paired server only.
@interface Net : NSObject <NSURLSessionTaskDelegate>
@property(nonatomic) NSURLSession *session;
@end
@implementation Net
- (instancetype)init {
    if (!(self = [super init])) return nil;
    NSURLSessionConfiguration *c = NSURLSessionConfiguration.ephemeralSessionConfiguration;
    c.timeoutIntervalForRequest = 15;
    c.HTTPCookieStorage = nil;
    c.URLCache = nil;
    c.URLCredentialStorage = nil;
    c.connectionProxyDictionary = @{};
    c.allowsCellularAccess = NO; // A private address is not at the other end of a phone network.
    _session = [NSURLSession sessionWithConfiguration:c delegate:self delegateQueue:NSOperationQueue.mainQueue];
    return self;
}
- (void)URLSession:(NSURLSession *)s task:(NSURLSessionTask *)t willPerformHTTPRedirection:(NSHTTPURLResponse *)r newRequest:(NSURLRequest *)n completionHandler:(void (^)(NSURLRequest *))done { done(nil); }

/// Answers with the status, or 0 and the reason.
- (void)ask:(NSString *)method at:(NSString *)url headers:(NSDictionary *)headers body:(NSData *)body then:(void (^)(NSInteger status, NSData *body))then {
    NSURL *u = [NSURL URLWithString:url];
    if (!u) { then(0, utf8(@"That address cannot be used.")); return; }
    NSMutableURLRequest *r = [NSMutableURLRequest requestWithURL:u];
    r.HTTPMethod = method;
    r.HTTPBody = body;
    [headers enumerateKeysAndObjectsUsingBlock:^(NSString *k, NSString *v, BOOL *stop) { (void)stop; [r setValue:v forHTTPHeaderField:k]; }];
    [[_session dataTaskWithRequest:r completionHandler:^(NSData *d, NSURLResponse *a, NSError *e) {
        if (e || ![a isKindOfClass:NSHTTPURLResponse.class]) then(0, utf8(NoAnswer)); else then([(NSHTTPURLResponse *)a statusCode], d ?: NSData.data);
    }] resume];
}
@end

static id field_of(NSData *json, NSString *name) {
    id o = [NSJSONSerialization JSONObjectWithData:json options:0 error:NULL];
    id v = [o isKindOfClass:NSDictionary.class] ? o[name] : nil;
    return [v isKindOfClass:NSString.class] ? v : nil;
}

// ---- the window

@interface Node : UIAccessibilityElement
@end

@interface Board : UIView
@property(nonatomic) UiMetal *metal;
@end
@implementation Board
+ (Class)layerClass { return CAMetalLayer.class; }
@end

@interface Phone : UIViewController <UITextViewDelegate, UITextFieldDelegate>
@property(nonatomic, readonly) CGFloat zoom; // How many of the system's points one of the app's has.
@end

static Phone *phone;
static Board *board;

@implementation Phone {
    uint64_t _app;
    Net *_net;
    CADisplayLink *_clock;
    NSTimer *_due;
    NSURLSessionWebSocketTask *_socket;
    NSUInteger _attempt; // Counts connections, so that news of an old one is not taken for the new one's.
    NSString *_origin;
    NSDictionary<NSString *, UIView *> *_fields;
    UILabel *_hint;
    CGFloat _keys;
    CGPoint _place;
    CGFloat _speed, _rest;
    CFTimeInterval _last;
    NSInteger _draftHeight;
    BOOL _dark, _shown, _placing, _redraw;
}

- (void)viewDidLoad {
    [super viewDidLoad];
    phone = self;
    _dark = YES;
    _zoom = 1;
    _net = [Net new];
    NSString *saved = [NSUserDefaults.standardUserDefaults stringForKey:@"saved"];
    // The Keychain outlives an app that was deleted; its credential does not count for a new one.
    if (!saved) vault_forget();
    self.view.backgroundColor = UIColor.blackColor;
    board = [[Board alloc] initWithFrame:self.view.bounds];
    board.layer.anchorPoint = CGPointZero;
    [self.view addSubview:board];
    [self addFields];
    UITapGestureRecognizer *tap = [[UITapGestureRecognizer alloc] initWithTarget:self action:@selector(tapped:)];
    UIPanGestureRecognizer *pan = [[UIPanGestureRecognizer alloc] initWithTarget:self action:@selector(dragged:)];
    pan.maximumNumberOfTouches = 1;
    UIScreenEdgePanGestureRecognizer *edge = [[UIScreenEdgePanGestureRecognizer alloc] initWithTarget:self action:@selector(swipedBack:)];
    edge.edges = UIRectEdgeLeft;
    [pan requireGestureRecognizerToFail:edge];
    for (UIGestureRecognizer *g in @[tap, pan]) [board addGestureRecognizer:g];
    [self.view addGestureRecognizer:edge];
    _clock = [CADisplayLink displayLinkWithTarget:self selector:@selector(work)];
    _clock.paused = YES;
    [_clock addToRunLoop:NSRunLoop.mainRunLoop forMode:NSRunLoopCommonModes];
    [NSNotificationCenter.defaultCenter addObserver:self selector:@selector(keysMoved:) name:UIKeyboardWillChangeFrameNotification object:nil];
    [NSNotificationCenter.defaultCenter addObserver:self selector:@selector(resized) name:UIContentSizeCategoryDidChangeNotification object:nil];
    [self registerForTraitChanges:@[UITraitUserInterfaceStyle.class] withTarget:self action:@selector(resized)];
    NSData *s = utf8(saved ?: @"{}");
    _app = t3m_open(s.bytes, s.length, 1, NSTimeZone.localTimeZone.secondsFromGMT / 60, now_ms());
    [self check];
}

- (UIStatusBarStyle)preferredStatusBarStyle { return _dark ? UIStatusBarStyleLightContent : UIStatusBarStyleDarkContent; }
- (UIInterfaceOrientationMask)supportedInterfaceOrientations { return UIInterfaceOrientationMaskAllButUpsideDown; }

/// A trap leaves the app in an unknown state. Stopping is better than showing something wrong.
- (void)check { if (blood_last_trap_code()) abort(); }

// ---- time and frames

- (uint32_t)tell:(uint32_t)what n:(uint64_t)n a:(NSData *)a b:(NSData *)b {
    uint32_t r = t3m_tell(_app, what, n, a.bytes, a.length, b.bytes, b.length, now_ns());
    [self check];
    [self kick];
    return r;
}

/// Lets the app work in the next frame, or at once while nothing is shown.
- (void)kick {
    [_due invalidate];
    _due = nil;
    if (_shown) _clock.paused = NO; else dispatch_async(dispatch_get_main_queue(), ^{ [self work]; });
}

- (void)work {
    if (!_app) return;
    BOOL draw = _shown && board.metal;
    if (draw) [self glide];
    uint32_t r = t3m_frame(_app, draw ? 1 : 0, now_ns(), now_ms());
    [self check];
    if (r & HasCommands) [self carryOut];
    if (_redraw && draw) { _redraw = NO; [self tellSize]; r |= WantsFrame; }
    if (draw && ((r & WantsFrame) || _speed != 0)) { _clock.paused = NO; return; }
    _clock.paused = YES;
    // The clocks on screen move on once a second. Out of sight, the system stops the app anyway.
    if (!_shown) return;
    uint64_t at = t3m_next(_app), t = now_ns();
    double wait = at <= t ? 0.001 : at - t > NSEC_PER_SEC ? 1 : (at - t) / 1e9;
    [_due invalidate];
    __weak Phone *me = self;
    _due = [NSTimer scheduledTimerWithTimeInterval:wait repeats:NO block:^(NSTimer *x) { (void)x; [me kick]; }];
}

- (void)again { _redraw = YES; [self kick]; }

- (void)shown:(BOOL)on {
    _shown = on;
    if (!on) { _clock.paused = YES; [_due invalidate]; _speed = 0; return; }
    [self resized];
    [self tell:TryNow n:0 a:nil b:nil];
}

// ---- the screen

static void again(void *ctx) { (void)ctx; dispatch_async(dispatch_get_main_queue(), ^{ [phone again]; }); }

- (void)viewDidLayoutSubviews { [super viewDidLayoutSubviews]; [self resized]; }
- (void)viewSafeAreaInsetsDidChange { [super viewSafeAreaInsetsDidChange]; [self resized]; }

- (void)keysMoved:(NSNotification *)n {
    CGRect r = [self.view convertRect:[n.userInfo[UIKeyboardFrameEndUserInfoKey] CGRectValue] fromView:nil];
    CGFloat h = self.view.bounds.size.height - r.origin.y;
    _keys = r.size.height > 0 && h > 0 ? h : 0;
    [self resized];
}

- (void)resized {
    CGSize s = self.view.bounds.size;
    CGFloat pixels = self.traitCollection.displayScale;
    if (!_app || s.width < 1 || s.height < 1 || pixels < 1) return;
    CGFloat large = [[UIFontMetrics metricsForTextStyle:UIFontTextStyleBody] scaledValueForValue:100] / 100;
    CGFloat zoom = MAX(1, MIN(BaseZoom * large, MIN(s.width, s.height) / LeastWidth));
    // The renderer counts in whole points, so the zoom gives way a little.
    uint32_t w = (uint32_t)lround(s.width / zoom);
    _zoom = s.width / w;
    uint32_t h = (uint32_t)ceil(s.height / _zoom);
    if (!board.metal) {
        board.metal = ui_metal_create((__bridge void *)board.layer, w, h, pixels * _zoom, false);
        if (!board.metal) abort();
        ui_metal_set_icon_ready_cb(board.metal, again, NULL);
        ui_metal_set_shader_ready_cb(board.metal, again, NULL);
    } else ui_metal_resize(board.metal, w, h, pixels * _zoom);
    board.frame = CGRectMake(0, 0, w * _zoom, h * _zoom);
    [self tellSize];
    [self kick];
}

- (void)tellSize {
    UIEdgeInsets e = self.view.safeAreaInsets;
    CGSize s = self.view.bounds.size;
    CGFloat z = _zoom;
    t3m_size(_app, s.width / z, s.height / z, e.top / z, e.right / z, e.bottom / z, e.left / z, _keys / z, self.traitCollection.userInterfaceStyle == UIUserInterfaceStyleDark);
    [self check];
}

// ---- typing: the system's own fields, laid over the places the app names

- (void)addFields {
    UITextView *draft = [UITextView new];
    draft.delegate = self;
    draft.textContainer.lineFragmentPadding = 0;
    _hint = [UILabel new];
    _hint.isAccessibilityElement = NO;
    [draft addSubview:_hint];
    NSMutableDictionary *all = [@{@"draft": draft} mutableCopy];
    for (NSString *name in @[@"search", @"link", @"code"]) {
        UITextField *f = [UITextField new];
        f.delegate = self;
        f.returnKeyType = UIReturnKeyDone;
        [f addTarget:self action:@selector(typedField:) forControlEvents:UIControlEventEditingChanged];
        f.autocapitalizationType = UITextAutocapitalizationTypeNone;
        f.autocorrectionType = UITextAutocorrectionTypeNo;
        f.spellCheckingType = UITextSpellCheckingTypeNo;
        if ([name isEqual:@"link"]) f.keyboardType = UIKeyboardTypeURL;
        if ([name isEqual:@"code"]) f.keyboardType = UIKeyboardTypeASCIICapable;
        all[name] = f;
    }
    _fields = all;
    [all enumerateKeysAndObjectsUsingBlock:^(NSString *name, UIView *f, BOOL *stop) {
        (void)stop;
        f.backgroundColor = UIColor.clearColor;
        f.accessibilityIdentifier = name;
        f.hidden = YES;
        [self.view addSubview:f];
    }];
}

- (void)typed:(NSString *)name text:(NSString *)t { if (!_placing) [self tell:Typed n:0 a:utf8(name) b:utf8(t)]; }
- (void)typedField:(UITextField *)f { [self typed:f.accessibilityIdentifier text:f.text ?: @""]; }
- (void)textViewDidChange:(UITextView *)v { _hint.hidden = v.hasText; [self typed:@"draft" text:v.text]; [self measureDraft]; }
- (BOOL)textFieldShouldReturn:(UITextField *)f { [f resignFirstResponder]; return NO; }

- (void)measureDraft {
    UITextView *v = (UITextView *)_fields[@"draft"];
    if (v.hidden || v.bounds.size.width < 1) return;
    NSInteger h = lround([v sizeThatFits:CGSizeMake(v.bounds.size.width, CGFLOAT_MAX)].height / _zoom * 16);
    if (h == _draftHeight) return;
    _draftHeight = h;
    [self tell:DraftHeight n:(uint64_t)h a:nil b:nil];
}

- (void)placeFields:(NSDictionary *)o {
    BOOL dark = [o[@"dark"] boolValue];
    if (dark != _dark) { _dark = dark; [self setNeedsStatusBarAppearanceUpdate]; }
    self.view.backgroundColor = dark ? UIColor.blackColor : [UIColor colorWithWhite:0.988 alpha:1];
    CGFloat z = _zoom;
    UIFont *font = [UIFont systemFontOfSize:15 * z];
    UIColor *ink = [UIColor colorWithWhite:dark ? 0.96 : 0.09 alpha:1], *faint = [UIColor colorWithWhite:dark ? 0.64 : 0.44 alpha:1];
    NSMutableSet *seen = [NSMutableSet new];
    _placing = YES;
    for (NSDictionary *f in o[@"list"]) {
        NSString *name = f[@"name"], *t = f[@"text"];
        UIView *v = _fields[name];
        if (!v) continue;
        [seen addObject:name];
        v.frame = CGRectMake([f[@"x"] doubleValue] * z, [f[@"y"] doubleValue] * z, [f[@"w"] doubleValue] * z, [f[@"h"] doubleValue] * z);
        v.hidden = NO;
        v.accessibilityLabel = f[@"hint"];
        ((UITextField *)v).keyboardAppearance = dark ? UIKeyboardAppearanceDark : UIKeyboardAppearanceLight;
        if ([v isKindOfClass:UITextView.class]) {
            UITextView *d = (UITextView *)v;
            d.font = font;
            d.textColor = ink;
            d.textContainerInset = UIEdgeInsetsMake(10 * z, 10 * z, 10 * z, 10 * z);
            // Text that is still being composed is the keyboard's.
            if (!d.markedTextRange && ![d.text isEqual:t]) d.text = t;
            _hint.text = f[@"hint"];
            _hint.font = font;
            _hint.textColor = faint;
            _hint.frame = CGRectMake(10 * z, 10 * z, v.bounds.size.width - 20 * z, font.lineHeight);
            _hint.hidden = d.hasText;
        } else {
            UITextField *d = (UITextField *)v;
            d.font = font;
            d.textColor = ink;
            if (!d.markedTextRange && ![d.text isEqual:t]) d.text = t;
            d.attributedPlaceholder = [[NSAttributedString alloc] initWithString:f[@"hint"] attributes:@{NSForegroundColorAttributeName: faint}];
        }
    }
    [_fields enumerateKeysAndObjectsUsingBlock:^(NSString *name, UIView *v, BOOL *stop) {
        (void)stop;
        if ([seen containsObject:name] || v.hidden) return;
        [v resignFirstResponder];
        v.hidden = YES;
    }];
    _placing = NO;
    [self measureDraft];
}

// ---- fingers

- (void)send:(uint32_t)kind at:(CGPoint)p {
    t3m_input(_app, kind, (int32_t)lround(p.x / _zoom * 16), (int32_t)lround(p.y / _zoom * 16), now_ns());
    [self check];
}

- (void)tapAt:(CGPoint)p {
    [self send:Move at:p]; [self send:Down at:p]; [self send:Up at:p];
    [self send:Move at:CGPointMake(-1000, -1000)]; // A finger does not hover.
    [self kick];
}

- (void)tapped:(UITapGestureRecognizer *)g {
    if (_speed != 0) { _speed = 0; return; } // The finger stops the list.
    [self tapAt:[g locationInView:board]];
}

- (void)scroll:(CGFloat)dy {
    [self send:Move at:_place];
    [self send:Scroll at:CGPointMake(0, dy)];
}

- (void)dragged:(UIPanGestureRecognizer *)g {
    if (g.state == UIGestureRecognizerStateBegan) { _speed = 0; _place = [g locationInView:board]; }
    if (g.state == UIGestureRecognizerStateBegan || g.state == UIGestureRecognizerStateChanged) {
        [self scroll:[g translationInView:board].y];
        [g setTranslation:CGPointZero inView:board];
    } else if (g.state == UIGestureRecognizerStateEnded) {
        _speed = [g velocityInView:board].y;
        _last = CACurrentMediaTime();
        _rest = 0;
    }
    [self kick];
}

/// The list runs on after a flick and slows down as the system's own lists do.
- (void)glide {
    if (_speed == 0) return;
    CFTimeInterval t = CACurrentMediaTime(), dt = MIN(t - _last, 0.05);
    _last = t;
    CGFloat slow = pow(UIScrollViewDecelerationRateNormal, dt * 1000), way = _rest + _speed * dt;
    _speed *= slow;
    if (fabs(_speed) < 12) _speed = 0;
    CGFloat whole = round(way * 16) / 16;
    _rest = way - whole;
    if (whole != 0) [self scroll:whole];
}

- (void)swipedBack:(UIScreenEdgePanGestureRecognizer *)g {
    if (g.state == UIGestureRecognizerStateEnded && [g translationInView:self.view].x > 60) [self tell:Back n:0 a:nil b:nil];
}
- (BOOL)accessibilityPerformEscape { return [self tell:Back n:0 a:nil b:nil] != 0; }

// ---- what the app asks for

- (void)carryOut {
    NSMutableData *d = [NSMutableData dataWithLength:t3m_take(_app, NULL, 0)];
    d.length = t3m_take(_app, d.mutableBytes, d.length);
    [self check];
    for (NSString *l in [text(d) componentsSeparatedByString:@"\n"]) {
        if (!l.length) continue;
        NSDictionary *o = [NSJSONSerialization JSONObjectWithData:utf8(l) options:0 error:NULL];
        NSString *what = o[@"do"], *t = o[@"text"];
        if ([what isEqual:@"fields"]) [self placeFields:o];
        else if ([what isEqual:@"copy"]) UIPasteboard.generalPasteboard.string = t;
        else if ([what isEqual:@"url"]) {
            NSURL *u = [NSURL URLWithString:t];
            if ([@[@"http", @"https", @"mailto"] containsObject:u.scheme.lowercaseString ?: @""]) [UIApplication.sharedApplication openURL:u options:@{} completionHandler:nil];
        } else if ([what isEqual:@"calm"]) [self.view endEditing:YES];
        else if ([what isEqual:@"save"]) [NSUserDefaults.standardUserDefaults setObject:t forKey:@"saved"];
        else if ([what isEqual:@"pair"]) [self pair:o[@"origin"] form:o[@"form"]];
        else if ([what isEqual:@"forget"]) { [self hangUp]; vault_forget(); }
        else if ([what isEqual:@"close"]) [self hangUp];
        else if ([what isEqual:@"connect"]) [self connect:o[@"origin"]];
        else if ([what isEqual:@"send"]) [_socket sendMessage:[[NSURLSessionWebSocketMessage alloc] initWithString:t] completionHandler:^(NSError *e) { (void)e; /* The read ends too. */ }];
        else if ([what isEqual:@"http"]) [self fetch:o];
        else abort();
    }
}

/// Trades the code for a credential. That goes into the Keychain and nowhere else.
- (void)pair:(NSString *)origin form:(NSString *)form {
    [_net ask:@"POST" at:[origin stringByAppendingString:@"/oauth/token"] headers:@{@"Content-Type": @"application/x-www-form-urlencoded"} body:utf8(form) then:^(NSInteger status, NSData *body) {
        NSString *trouble = @"", *token = status == 200 ? field_of(body, @"access_token") : nil;
        if (status == 0) trouble = text(body);
        else if (status >= 400 && status < 500) trouble = @"The code is wrong, has been used, or is too old.";
        else if (status != 200) trouble = [NSString stringWithFormat:@"The server answered %ld.", (long)status];
        else if (!token) trouble = @"That is not a T3 server.";
        else if (!vault_keep(origin, token)) trouble = @"The phone could not store the credential safely.";
        [self tell:Paired n:0 a:utf8(origin) b:utf8(trouble)];
    }];
}

- (void)fetch:(NSDictionary *)o {
    uint64_t id = [o[@"id"] unsignedLongLongValue];
    NSString *token = _origin ? vault_get(_origin) : nil;
    if (!token) { [self tell:Answered n:id << 16 a:utf8(Unpaired) b:nil]; return; }
    NSMutableDictionary *h = [o[@"headers"] mutableCopy];
    h[@"Authorization"] = [@"Bearer " stringByAppendingString:token];
    [_net ask:@"GET" at:[_origin stringByAppendingString:o[@"path"]] headers:h body:nil then:^(NSInteger status, NSData *body) { [self tell:Answered n:id << 16 | (uint64_t)status a:body b:nil]; }];
}

- (void)hangUp {
    _attempt++;
    [_socket cancelWithCloseCode:NSURLSessionWebSocketCloseCodeNormalClosure reason:nil];
    _socket = nil;
}

- (void)ended:(uint64_t)how why:(NSString *)why { [self hangUp]; [self tell:Closed n:how a:utf8(why) b:nil]; }

- (void)connect:(NSString *)origin {
    [self hangUp];
    _origin = origin;
    NSUInteger mine = _attempt;
    NSString *token = vault_get(origin);
    // Told in a turn of its own: the app is not done with this one.
    if (!token) { dispatch_async(dispatch_get_main_queue(), ^{ if (self->_attempt == mine) [self ended:2 why:Unpaired]; }); return; }
    [_net ask:@"POST" at:[origin stringByAppendingString:@"/api/auth/websocket-ticket/rpc"] headers:@{@"Authorization": [@"Bearer " stringByAppendingString:token]} body:NSData.data then:^(NSInteger status, NSData *body) {
        if (self->_attempt != mine) return;
        NSString *ticket = status == 200 ? field_of(body, @"ticket") : nil;
        if (status == 401 || status == 403) { [self ended:2 why:Unpaired]; return; }
        if (!ticket) { [self ended:1 why:status == 0 ? text(body) : [NSString stringWithFormat:@"The server answered %ld.", (long)status]]; return; }
        NSString *safe = [ticket stringByAddingPercentEncodingWithAllowedCharacters:NSCharacterSet.alphanumericCharacterSet];
        NSURL *u = [NSURL URLWithString:[NSString stringWithFormat:@"ws%@/ws?orchestrationProtocol=2&frameParts=1&wsTicket=%@", [origin substringFromIndex:4], safe]];
        NSURLSessionWebSocketTask *s = [self->_net.session webSocketTaskWithURL:u];
        s.maximumMessageSize = 64 << 20;
        self->_socket = s;
        [s resume];
        // The answer to a ping is the first sign that the socket is open.
        [s sendPingWithPongReceiveHandler:^(NSError *e) {
            dispatch_async(dispatch_get_main_queue(), ^{
                if (self->_attempt != mine) return;
                if (e) { [self ended:1 why:NoAnswer]; return; }
                [self tell:Opened n:0 a:nil b:nil];
                [self read:s attempt:mine];
            });
        }];
    }];
}

- (void)read:(NSURLSessionWebSocketTask *)s attempt:(NSUInteger)mine {
    [s receiveMessageWithCompletionHandler:^(NSURLSessionWebSocketMessage *m, NSError *e) {
        dispatch_async(dispatch_get_main_queue(), ^{
            if (self->_attempt != mine) return;
            if (e) { [self ended:0 why:@""]; return; }
            if (m.type == NSURLSessionWebSocketMessageTypeString) [self tell:Frame n:0 a:utf8(m.string) b:nil];
            [self read:s attempt:mine];
        });
    }];
}
@end

// ---- the screen reader

@implementation Node
- (BOOL)accessibilityActivate {
    if (!(self.accessibilityTraits & UIAccessibilityTraitButton)) return NO;
    CGRect r = self.accessibilityFrameInContainerSpace;
    [phone tapAt:CGPointMake(CGRectGetMidX(r), CGRectGetMidY(r))];
    return YES;
}
@end

static NSString *span(const uint8_t *p, uint64_t n, uint32_t at, uint32_t len) {
    return !len || at > n || len > n - at ? nil : [[NSString alloc] initWithBytes:p + at length:len encoding:NSUTF8StringEncoding];
}

uint64_t blood_ui_a11y_update(uint64_t h, const UiA11yNode *nodes, uint64_t n, const uint64_t *gone, uint64_t gone_n, const uint8_t *p, uint64_t len, uint64_t focus, uint64_t moved) {
    (void)h, (void)gone, (void)gone_n, (void)focus, (void)moved;
    NSArray<Node *> *old = board.accessibilityElements;
    BOOL other = old.count != n;
    NSMutableArray *all = [NSMutableArray arrayWithCapacity:n];
    CGFloat z = phone.zoom;
    for (uint64_t i = 0; i < n; i++) {
        // An element that stays keeps its object, so the reader keeps its place.
        Node *e = i < old.count ? old[i] : [[Node alloc] initWithAccessibilityContainer:board];
        NSString *label = span(p, len, nodes[i].label_at, nodes[i].label_len);
        if (![e.accessibilityLabel isEqual:label]) other = YES;
        e.accessibilityLabel = label;
        e.accessibilityValue = span(p, len, nodes[i].value_at, nodes[i].value_len);
        e.accessibilityTraits = (nodes[i].role == UI_A11Y_ROLE_BUTTON ? UIAccessibilityTraitButton : nodes[i].role == UI_A11Y_ROLE_HEADING ? UIAccessibilityTraitHeader : UIAccessibilityTraitStaticText) |
            (nodes[i].flags & UI_A11Y_FLAG_DISABLED ? UIAccessibilityTraitNotEnabled : 0) | (nodes[i].flags & (UI_A11Y_FLAG_SELECTED | UI_A11Y_FLAG_CHECKED) ? UIAccessibilityTraitSelected : 0);
        e.accessibilityFrameInContainerSpace = CGRectMake(nodes[i].x * z, nodes[i].y * z, nodes[i].w * z, nodes[i].h * z);
        [all addObject:e];
    }
    board.accessibilityElements = all;
    if (other) UIAccessibilityPostNotification(UIAccessibilityLayoutChangedNotification, nil);
    return 1;
}

// ---- the renderer, as the UI library calls it

float blood_ui_measure_text(uint64_t h, const uint8_t *p, uint64_t n, float size, uint64_t face, const uint8_t *family, uint64_t len) { (void)h; return board.metal ? ui_metal_measure_text(board.metal, p, n, size, (uint32_t)face, family, len) : 0; }
uint64_t blood_ui_font_metrics(uint64_t h, float size, uint64_t face, float *out, uint64_t n) { (void)h; return board.metal && n >= 4 && ui_metal_font_metrics(board.metal, size, (uint32_t)face, out) ? 4 : 0; }
uint64_t blood_ui_set_ime_cursor(uint64_t h, const ImeCursor *cursor, uint64_t n) { (void)h, (void)cursor, (void)n; return 0; }
uint64_t blood_ui_font(uint64_t h, uint64_t face, const uint8_t *spec, uint64_t n, uint64_t weight) { (void)h, (void)face, (void)spec, (void)n, (void)weight; return 1; }

uint64_t blood_ui_present_frame(uint64_t h, const QuadInst *q, uint64_t nq, const TriInst *tri, uint64_t nt, const IconRun *icons, uint64_t ni, const TextRun *runs, uint64_t nr, const uint8_t *bytes, uint64_t nb,
                                const StrokeInst *lines, uint64_t nl, const ImageInst *images, uint64_t nm, const ClipRect *clips, uint64_t nc, uint64_t flags, uint64_t sidebar) {
    (void)h, (void)flags, (void)sidebar;
    if (!board.metal) return 0;
    uint64_t dropped = ui_metal_dropped_frames(board.metal);
    uint64_t us = ui_metal_render_frame(board.metal, q, (uint32_t)nq, tri, (uint32_t)nt, icons, (uint32_t)ni, runs, (uint32_t)nr, bytes, nb, lines, (uint32_t)nl, images, (uint32_t)nm, clips, (uint32_t)nc, 0, 0);
    if (ui_metal_dropped_frames(board.metal) != dropped) again(NULL);
    return us;
}

// ---- the app's life

@interface Scene : UIResponder <UIWindowSceneDelegate>
@property(nonatomic) UIWindow *window;
@end
@implementation Scene
- (void)scene:(UIScene *)scene willConnectToSession:(UISceneSession *)s options:(UISceneConnectionOptions *)o {
    (void)s, (void)o;
    _window = [[UIWindow alloc] initWithWindowScene:(UIWindowScene *)scene];
    _window.rootViewController = [Phone new];
    [_window makeKeyAndVisible];
}
- (void)sceneWillEnterForeground:(UIScene *)s { (void)s; [phone shown:YES]; }
- (void)sceneDidEnterBackground:(UIScene *)s { (void)s; [phone shown:NO]; }
@end

@interface App : UIResponder <UIApplicationDelegate>
@end
@implementation App
@end

int main(int argc, char **argv) { @autoreleasepool { return UIApplicationMain(argc, argv, nil, NSStringFromClass(App.class)); } }
