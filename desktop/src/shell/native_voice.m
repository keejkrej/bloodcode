// The Mac's own ears and voice. Speech is recognised on this Mac or not at all: every request says so
// to the system, and a language it cannot do alone is refused before anything asks for the microphone.
// Nothing here starts by itself; `listen` and `speak` follow a press in the app. A window check gets
// a made-up microphone and recogniser instead, and speech goes into memory, never to a loudspeaker.
#import <AVFoundation/AVFoundation.h>
#import <AppKit/AppKit.h>
#import <AudioToolbox/AudioToolbox.h>
#import <CoreAudio/CoreAudio.h>
#import <NaturalLanguage/NaturalLanguage.h>
#import <Speech/Speech.h>
#include <math.h>
#include <stdint.h>
#include <string.h>

extern uint64_t blood_ui_post_event(uint64_t host, uint64_t kind, uint64_t mods, int64_t a, int64_t b);
bool t3_shell_is_quiet(void);
uint64_t t3_shell_host(void);

enum { EV_HOTKEY = 11, EV_WAKE_VOICE = 7014, MAX_NEWS = 256, LONGEST_S = 600, LAST_WORDS_S = 6 };

static NSMutableArray<NSData *> *g_news;

static void tell(NSDictionary *what) {
    NSData *json = [NSJSONSerialization dataWithJSONObject:what options:0 error:nil];
    if (!g_news) g_news = [NSMutableArray array];
    if (!json || g_news.count >= MAX_NEWS) return;
    [g_news addObject:json];
    blood_ui_post_event(t3_shell_host(), EV_HOTKEY, 0, EV_WAKE_VOICE, 0);
}

// Loudness of a buffer, of 100. Speech at a desk is between -50 and -10 dB.
static int loudness(AVAudioPCMBuffer *sound) {
    if (!sound.floatChannelData || sound.frameLength == 0) return 0;
    const float *x = sound.floatChannelData[0];
    double sum = 0.0;
    for (AVAudioFrameCount i = 0; i < sound.frameLength; i++) sum += (double)x[i * sound.stride] * x[i * sound.stride];
    double db = 10.0 * log10(sum / sound.frameLength + 1e-10);
    return (int)fmin(100.0, fmax(0.0, (db + 55.0) * 2.2));
}

// ---- what hears and what listens in

typedef void (^T3Heard)(NSString *text, bool closed, bool last, NSString *fault);

@protocol T3Ears <NSObject>
- (void)begin:(T3Heard)heard;
// On the microphone's thread.
- (void)take:(AVAudioPCMBuffer *)sound;
- (void)finish;
- (void)drop;
@end

@protocol T3Microphone <NSObject>
// Why it did not open, or nil.
- (NSString *)open:(void (^)(AVAudioPCMBuffer *))sink gone:(void (^)(void))gone;
- (void)close;
@end

@interface T3SystemEars : NSObject <T3Ears>
@property(nonatomic, copy) NSArray<NSString *> *terms;
@property(nonatomic, strong) SFSpeechRecognizer *recogniser;
@property(nonatomic, strong) SFSpeechAudioBufferRecognitionRequest *request;
@property(nonatomic, strong) SFSpeechRecognitionTask *task;
@end

@implementation T3SystemEars
// Nil unless this Mac can recognise the language on its own.
+ (instancetype)forLanguage:(NSString *)language {
    if (t3_shell_is_quiet()) return nil;
    NSMutableArray<NSString *> *names = [NSMutableArray array];
    if (language.length) {
        // "de" means the German of the user's regions first.
        for (NSString *name in NSLocale.preferredLanguages) if ([name.lowercaseString hasPrefix:language.lowercaseString]) [names addObject:name];
        [names addObject:language];
        for (NSLocale *l in SFSpeechRecognizer.supportedLocales) if ([l.localeIdentifier.lowercaseString hasPrefix:language.lowercaseString]) [names addObject:l.localeIdentifier];
    } else {
        [names addObjectsFromArray:NSLocale.preferredLanguages];
        [names addObject:NSLocale.currentLocale.localeIdentifier];
    }
    for (NSString *name in names) {
        SFSpeechRecognizer *r = [[SFSpeechRecognizer alloc] initWithLocale:[NSLocale localeWithLocaleIdentifier:name]];
        if (!r.supportsOnDeviceRecognition) continue;
        T3SystemEars *ears = [[T3SystemEars alloc] init];
        ears.recogniser = r;
        return ears;
    }
    return nil;
}
- (void)begin:(T3Heard)heard {
    self.request = [[SFSpeechAudioBufferRecognitionRequest alloc] init];
    self.request.requiresOnDeviceRecognition = YES;
    self.request.shouldReportPartialResults = YES;
    self.request.addsPunctuation = YES;
    self.request.taskHint = SFSpeechRecognitionTaskHintDictation;
    self.request.contextualStrings = self.terms ?: @[];
    self.task = [self.recogniser recognitionTaskWithRequest:self.request resultHandler:^(SFSpeechRecognitionResult *got, NSError *e) {
        if (got) heard(got.bestTranscription.formattedString, got.speechRecognitionMetadata != nil, got.final, nil);
        // 1110: there was no speech in it. 203 and 216: ended with nothing more to say.
        else if (e.code == 1110 || e.code == 203 || e.code == 216) heard(@"", false, true, nil);
        else if (e) heard(@"", false, true, @"broken");
    }];
}
- (void)take:(AVAudioPCMBuffer *)sound { [self.request appendAudioPCMBuffer:sound]; }
- (void)finish { [self.request endAudio]; }
- (void)drop { [self.task cancel]; }
@end

// The system's number for the microphone with this id, or 0.
static AudioDeviceID device_of(NSString *uid) {
    AudioObjectPropertyAddress at = { kAudioHardwarePropertyTranslateUIDToDevice, kAudioObjectPropertyScopeGlobal, kAudioObjectPropertyElementMain };
    CFStringRef want = (__bridge CFStringRef)uid;
    AudioDeviceID id = kAudioObjectUnknown;
    UInt32 size = sizeof id;
    return AudioObjectGetPropertyData(kAudioObjectSystemObject, &at, sizeof want, &want, &size, &id) == noErr ? id : kAudioObjectUnknown;
}

@interface T3SystemMicrophone : NSObject <T3Microphone>
@property(nonatomic, copy) NSString *uid;
@property(nonatomic, strong) AVAudioEngine *engine;
@property(nonatomic, strong) id watch;
@end

@implementation T3SystemMicrophone
- (NSString *)open:(void (^)(AVAudioPCMBuffer *))sink gone:(void (^)(void))gone {
    if (t3_shell_is_quiet()) return @"no-mic";
    self.engine = [[AVAudioEngine alloc] init];
    AVAudioInputNode *in = self.engine.inputNode;
    // One that is gone meanwhile leaves the system's default.
    AudioDeviceID chosen = self.uid.length ? device_of(self.uid) : kAudioObjectUnknown;
    if (chosen != kAudioObjectUnknown && in.audioUnit) AudioUnitSetProperty(in.audioUnit, kAudioOutputUnitProperty_CurrentDevice, kAudioUnitScope_Global, 0, &chosen, sizeof chosen);
    AVAudioFormat *format = [in outputFormatForBus:0];
    if (!in || format.sampleRate == 0.0 || format.channelCount == 0) return @"no-mic";
    [in installTapOnBus:0 bufferSize:(AVAudioFrameCount)(format.sampleRate / 12.0) format:format block:^(AVAudioPCMBuffer *sound, AVAudioTime *at) { (void)at; sink(sound); }];
    [self.engine prepare];
    if (![self.engine startAndReturnError:nil]) { [self close]; return @"no-mic"; }
    // Another microphone was plugged in or this one is gone.
    self.watch = [NSNotificationCenter.defaultCenter addObserverForName:AVAudioEngineConfigurationChangeNotification object:self.engine queue:NSOperationQueue.mainQueue usingBlock:^(NSNotification *n) { (void)n; gone(); }];
    return nil;
}
- (void)close {
    if (self.watch) [NSNotificationCenter.defaultCenter removeObserver:self.watch];
    self.watch = nil;
    if (!self.engine) return;
    [self.engine.inputNode removeTapOnBus:0];
    [self.engine stop];
    self.engine = nil;
}
@end

// For checks: half a second of silence, then a tone, as buffers like the ones a microphone gives.
@interface T3ToneMicrophone : NSObject <T3Microphone>
@property(nonatomic, strong) NSTimer *timer;
@end

@implementation T3ToneMicrophone
- (NSString *)open:(void (^)(AVAudioPCMBuffer *))sink gone:(void (^)(void))gone {
    (void)gone;
    AVAudioFormat *format = [[AVAudioFormat alloc] initStandardFormatWithSampleRate:16000.0 channels:1];
    __block int n = 0;
    self.timer = [NSTimer scheduledTimerWithTimeInterval:0.05 repeats:YES block:^(NSTimer *t) {
        (void)t;
        AVAudioPCMBuffer *sound = [[AVAudioPCMBuffer alloc] initWithPCMFormat:format frameCapacity:800];
        sound.frameLength = 800;
        float loud = n++ < 10 ? 0.0f : 0.2f;
        for (int i = 0; i < 800; i++) sound.floatChannelData[0][i] = loud * sinf((float)i * 0.17f);
        sink(sound);
    }];
    return nil;
}
- (void)close { [self.timer invalidate]; self.timer = nil; }
@end

// For checks: "hears" fixed words, one more for every few buffers that hold sound.
@interface T3ScriptEars : NSObject <T3Ears>
@property(nonatomic, copy) T3Heard heard;
@property(atomic) int loud;
@end

@implementation T3ScriptEars
- (void)begin:(T3Heard)heard { self.heard = heard; }
- (void)take:(AVAudioPCMBuffer *)sound {
    if (loudness(sound) == 0) return;
    int n = ++self.loud;
    T3Heard heard = self.heard;
    dispatch_async(dispatch_get_main_queue(), ^{
        if (n == 4) heard(@"add", false, false, nil);
        if (n == 8) heard(@"add a test", false, false, nil);
        if (n == 12) heard(@"Add a test.", true, false, nil);
        if (n == 16) heard(@"for the", false, false, nil);
    });
}
- (void)finish {
    T3Heard heard = self.heard;
    NSString *last = self.loud >= 16 ? @"For the parser." : @"";
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 300 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{ heard(last, false, true, nil); });
}
- (void)drop { self.heard = ^(NSString *a, bool b, bool c, NSString *d) { (void)a; (void)b; (void)c; (void)d; }; }
@end

// ---- one recording

@interface T3Recording : NSObject
@property(nonatomic) uint64_t ask;
@property(nonatomic, strong) id<T3Ears> ears;
@property(nonatomic, strong) id<T3Microphone> microphone;
@property(nonatomic) bool over;
@end

static T3Recording *g_recording;

static void after(double s, dispatch_block_t what) { dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(s * NSEC_PER_SEC)), dispatch_get_main_queue(), what); }

@implementation T3Recording
- (void)end:(NSDictionary *)news {
    if (self.over) return;
    self.over = true;
    [self.microphone close];
    if (g_recording == self) g_recording = nil;
    if (news) tell(news);
}
- (void)fail:(NSString *)why { [self end:@{ @"ask" : @(self.ask), @"what" : @"fail", @"why" : why }]; }
- (void)start {
    if (self.over) return;
    __weak T3Recording *weak = self;
    uint64_t ask = self.ask;
    id<T3Ears> ears = self.ears;
    [ears begin:^(NSString *text, bool closed, bool last, NSString *fault) {
        dispatch_async(dispatch_get_main_queue(), ^{
            T3Recording *r = weak;
            if (!r || r.over) return;
            if (fault) { [r fail:fault]; return; }
            if (last) [r end:@{ @"ask" : @(ask), @"what" : @"end", @"text" : text ?: @"" }];
            else tell(@{ @"ask" : @(ask), @"what" : @"words", @"text" : text ?: @"", @"closed" : @(closed) });
        });
    }];
    NSString *why = [self.microphone open:^(AVAudioPCMBuffer *sound) {
        [ears take:sound];
        int level = loudness(sound);
        dispatch_async(dispatch_get_main_queue(), ^{ T3Recording *r = weak; if (r && !r.over) tell(@{ @"ask" : @(ask), @"what" : @"level", @"level" : @(level) }); });
    } gone:^{ [weak finish]; }];
    if (why) { [ears drop]; [self fail:why]; return; }
    tell(@{ @"ask" : @(ask), @"what" : @"on" });
    // A recording someone forgot about.
    after(LONGEST_S, ^{ [weak finish]; });
}
- (void)finish {
    if (self.over) return;
    [self.microphone close];
    [self.ears finish];
    after(LAST_WORDS_S, ^{ [self.ears drop]; [self end:@{ @"ask" : @(self.ask), @"what" : @"end", @"text" : @"" }]; });
}
@end

// 0 for nothing, 1 for both, 2 for reading aloud only, 3 for dictation only.
int32_t t3_shell_voice_can(void) { return 1; }

static NSString *string(const uint8_t *text, uint64_t len) { return [[NSString alloc] initWithBytes:text length:len encoding:NSUTF8StringEncoding] ?: @""; }

void t3_shell_voice_finish(uint32_t keep) {
    @autoreleasepool {
        T3Recording *r = g_recording;
        if (keep) { [r finish]; return; }
        [r.ears drop];
        [r end:nil];
    }
}

void t3_shell_voice_listen(uint64_t ask, const uint8_t *language, uint64_t len, const uint8_t *mic, uint64_t mic_len, const uint8_t *terms, uint64_t terms_len) {
    @autoreleasepool {
        t3_shell_voice_finish(0);
        T3Recording *r = [[T3Recording alloc] init];
        r.ask = ask;
        g_recording = r;
        if (t3_shell_is_quiet()) {
            r.ears = [[T3ScriptEars alloc] init];
            r.microphone = [[T3ToneMicrophone alloc] init];
            [r start];
            return;
        }
        // The system ends a program that asks for these without saying why.
        NSDictionary *info = NSBundle.mainBundle.infoDictionary;
        if (!info[@"NSSpeechRecognitionUsageDescription"] || !info[@"NSMicrophoneUsageDescription"]) { [r fail:@"not-bundled"]; return; }
        T3SystemEars *ears = [T3SystemEars forLanguage:string(language, len)];
        if (!ears) { [r fail:@"not-here"]; return; }
        ears.terms = [string(terms, terms_len) componentsSeparatedByCharactersInSet:NSCharacterSet.newlineCharacterSet];
        r.ears = ears;
        T3SystemMicrophone *from = [[T3SystemMicrophone alloc] init];
        from.uid = string(mic, mic_len);
        r.microphone = from;
        [SFSpeechRecognizer requestAuthorization:^(SFSpeechRecognizerAuthorizationStatus may) {
            dispatch_async(dispatch_get_main_queue(), ^{
                if (r.over) return;
                if (may != SFSpeechRecognizerAuthorizationStatusAuthorized) { [r fail:@"no-speech-right"]; return; }
                [AVCaptureDevice requestAccessForMediaType:AVMediaTypeAudio completionHandler:^(BOOL yes) {
                    dispatch_async(dispatch_get_main_queue(), ^{
                        if (r.over) return;
                        if (yes) [r start]; else [r fail:@"no-mic-right"];
                    });
                }];
            });
        }];
    }
}

// ---- reading aloud

@interface T3Reader : NSObject <AVSpeechSynthesizerDelegate>
@property(nonatomic) uint64_t ask;
@property(nonatomic, strong) AVSpeechSynthesizer *voice;
@end

static T3Reader *g_reader;

@implementation T3Reader
- (void)done:(NSString *)what { if (g_reader != self) return; g_reader = nil; tell(@{ @"ask" : @(self.ask), @"what" : what }); }
- (void)speechSynthesizer:(AVSpeechSynthesizer *)s didFinishSpeechUtterance:(AVSpeechUtterance *)u { (void)s; (void)u; dispatch_async(dispatch_get_main_queue(), ^{ [self done:@"spoken"]; }); }
- (void)speechSynthesizer:(AVSpeechSynthesizer *)s didCancelSpeechUtterance:(AVSpeechUtterance *)u { (void)s; (void)u; dispatch_async(dispatch_get_main_queue(), ^{ [self done:@"cancelled"]; }); }
@end

// The user's own voice for the language the text is in.
static AVSpeechSynthesisVoice *voice_for(NSString *text, NSString *language) {
    if (!language.length) language = [NLLanguageRecognizer dominantLanguageForString:text.length > 2000 ? [text substringToIndex:2000] : text] ?: @"";
    NSString *want = [language componentsSeparatedByString:@"-"].firstObject.lowercaseString;
    if (!want.length) return nil;
    for (NSString *name in NSLocale.preferredLanguages) {
        if (![[name componentsSeparatedByString:@"-"].firstObject.lowercaseString isEqualToString:want]) continue;
        AVSpeechSynthesisVoice *v = [AVSpeechSynthesisVoice voiceWithLanguage:name];
        if (v) return v;
    }
    AVSpeechSynthesisVoice *v = [AVSpeechSynthesisVoice voiceWithLanguage:language];
    if (v) return v;
    for (AVSpeechSynthesisVoice *each in AVSpeechSynthesisVoice.speechVoices) if ([each.language.lowercaseString hasPrefix:want]) return each;
    return nil;
}

void t3_shell_voice_hush(void) {
    @autoreleasepool { T3Reader *was = g_reader; g_reader = nil; [was.voice stopSpeakingAtBoundary:AVSpeechBoundaryImmediate]; }
}

void t3_shell_voice_speak(uint64_t ask, const uint8_t *text, uint64_t len, const uint8_t *language, uint64_t language_len, const uint8_t *voice, uint64_t voice_len, uint32_t speed) {
    @autoreleasepool {
        t3_shell_voice_hush();
        T3Reader *r = [[T3Reader alloc] init];
        r.ask = ask;
        r.voice = [[AVSpeechSynthesizer alloc] init];
        r.voice.delegate = r;
        g_reader = r;
        NSString *words = string(text, len);
        AVSpeechUtterance *u = [AVSpeechUtterance speechUtteranceWithString:words];
        NSString *named = string(voice, voice_len);
        u.voice = (named.length ? [AVSpeechSynthesisVoice voiceWithIdentifier:named] : nil) ?: voice_for(words, string(language, language_len));
        // The system's scale is steep above its usual rate, so faster speech is eased as in the original.
        float by = (float)speed / 100.0f;
        u.rate = AVSpeechUtteranceDefaultSpeechRate * (by > 1.0f ? 1.0f + (by - 1.0f) / 3.0f : by);
        if (!t3_shell_is_quiet()) { [r.voice speakUtterance:u]; return; }
        __block uint64_t frames = 0;
        [r.voice writeUtterance:u toBufferCallback:^(AVAudioBuffer *b) {
            AVAudioFrameCount n = [b isKindOfClass:AVAudioPCMBuffer.class] ? ((AVAudioPCMBuffer *)b).frameLength : 0;
            frames += n;
            if (n > 0) return;
            bool sound = frames > 0;
            dispatch_async(dispatch_get_main_queue(), ^{ [r done:sound ? @"spoken" : @"mute"]; });
        }];
    }
}

// ---- the microphone's test: ten seconds, played back from this Mac only

enum { TEST_DROP, TEST_RECORD, TEST_STOP, TEST_PLAY, TEST_PAUSE, TEST_MS = 10000 };

@interface T3MicTest : NSObject
@property(nonatomic, strong) id<T3Microphone> microphone;
@property(nonatomic, strong) AVAudioFile *file;
@property(nonatomic, strong) NSURL *place;
@property(nonatomic, strong) AVAudioPlayer *player;
@property(nonatomic, strong) NSTimer *clock;
@property(nonatomic) CFTimeInterval since;
@property(nonatomic) double ms, at;
@property(nonatomic) bool stopped;
@end

static T3MicTest *g_test;

@implementation T3MicTest
- (void)record {
    self.place = [NSURL fileURLWithPath:[NSTemporaryDirectory() stringByAppendingPathComponent:[NSUUID.UUID.UUIDString stringByAppendingString:@".caf"]]];
    __weak T3MicTest *weak = self;
    self.since = CACurrentMediaTime();
    NSString *why = [self.microphone open:^(AVAudioPCMBuffer *sound) {
        int level = loudness(sound);
        dispatch_async(dispatch_get_main_queue(), ^{
            T3MicTest *t = weak;
            if (!t || t.stopped || g_test != t) return;
            if (!t.file) t.file = [[AVAudioFile alloc] initForWriting:t.place settings:sound.format.settings commonFormat:sound.format.commonFormat interleaved:sound.format.interleaved error:nil];
            if (![t.file writeFromBuffer:sound error:nil]) { [t fail:@"no-file"]; return; }
            t.ms = fmin(TEST_MS, t.file.length * 1000.0 / sound.format.sampleRate);
            tell(@{ @"what" : @"test-level", @"level" : @(level), @"ms" : @((int)t.ms) });
            if (t.ms >= TEST_MS) [t stop];
        });
    } gone:^{ [weak stop]; }];
    if (why) { [self fail:why]; return; }
    tell(@{ @"what" : @"test-on" });
}
- (void)stop {
    if (self.stopped) return;
    self.stopped = true;
    [self.microphone close];
    // The file is whole only once nothing writes to it.
    self.file = nil;
    if (self.ms <= 0.0) { [self fail:@"silent"]; return; }
    if (!t3_shell_is_quiet()) self.player = [[AVAudioPlayer alloc] initWithContentsOfURL:self.place error:nil];
    tell(@{ @"what" : @"test-ready", @"ms" : @((int)self.ms) });
}
- (double)now { return self.clock ? fmin(self.ms, self.at + (CACurrentMediaTime() - self.since) * 1000.0) : self.at; }
- (void)pause {
    self.at = [self now];
    [self.clock invalidate];
    self.clock = nil;
    [self.player pause];
    tell(@{ @"what" : @"test-at", @"ms" : @((int)self.at), @"playing" : @false });
}
- (void)play {
    if (!self.stopped || self.clock) return;
    if (self.at >= self.ms) self.at = 0.0;
    self.player.currentTime = self.at / 1000.0;
    if (!t3_shell_is_quiet() && ![self.player play]) { [self fail:@"no-play"]; return; }
    self.since = CACurrentMediaTime();
    __weak T3MicTest *weak = self;
    self.clock = [NSTimer scheduledTimerWithTimeInterval:0.1 repeats:YES block:^(NSTimer *c) {
        (void)c;
        T3MicTest *t = weak;
        if ([t now] >= t.ms) { [t pause]; return; }
        tell(@{ @"what" : @"test-at", @"ms" : @((int)[t now]), @"playing" : @true });
    }];
}
- (void)drop {
    self.stopped = true;
    [self.microphone close];
    [self.clock invalidate];
    self.clock = nil;
    [self.player stop];
    self.file = nil;
    if (self.place) [NSFileManager.defaultManager removeItemAtURL:self.place error:nil];
    if (g_test == self) g_test = nil;
}
- (void)fail:(NSString *)why { [self drop]; tell(@{ @"what" : @"test-fail", @"why" : why }); }
@end

void t3_shell_voice_test(uint32_t what, const uint8_t *mic, uint64_t len) {
    @autoreleasepool {
        if (what == TEST_STOP) { [g_test stop]; return; }
        if (what == TEST_PLAY) { [g_test play]; return; }
        if (what == TEST_PAUSE) { [g_test pause]; return; }
        [g_test drop];
        if (what != TEST_RECORD) return;
        T3MicTest *t = [[T3MicTest alloc] init];
        g_test = t;
        if (t3_shell_is_quiet()) { t.microphone = [[T3ToneMicrophone alloc] init]; [t record]; return; }
        if (!NSBundle.mainBundle.infoDictionary[@"NSMicrophoneUsageDescription"]) { [t fail:@"not-bundled"]; return; }
        T3SystemMicrophone *from = [[T3SystemMicrophone alloc] init];
        from.uid = string(mic, len);
        t.microphone = from;
        [AVCaptureDevice requestAccessForMediaType:AVMediaTypeAudio completionHandler:^(BOOL yes) {
            dispatch_async(dispatch_get_main_queue(), ^{
                if (g_test != t) return;
                if (yes) [t record]; else [t fail:@"no-mic-right"];
            });
        }];
    }
}

// Copies the next piece of news as JSON and returns its length, or 0. One longer than `cap` stays.
uint64_t t3_shell_voice_take(uint8_t *out, uint64_t cap) {
    @autoreleasepool {
        NSData *next = g_news.firstObject;
        if (!next || next.length > cap) return next.length;
        [g_news removeObjectAtIndex:0];
        memcpy(out, next.bytes, next.length);
        return next.length;
    }
}

// The microphones (0) or the voices (1), a line each: its id, a tab, its name.
uint64_t t3_shell_voice_list(uint32_t what, uint8_t *out, uint64_t cap) {
    @autoreleasepool {
        NSMutableString *all = [NSMutableString string];
        if (what == 0 && t3_shell_is_quiet()) {
            [all appendString:@"check-1\tDesk microphone\ncheck-2\tHeadset\n"];
        } else if (what == 0) {
            // Their names are no secret; listening is what needs the user's permission.
            AVCaptureDeviceDiscoverySession *found = [AVCaptureDeviceDiscoverySession discoverySessionWithDeviceTypes:@[ AVCaptureDeviceTypeMicrophone, AVCaptureDeviceTypeExternal ] mediaType:AVMediaTypeAudio position:AVCaptureDevicePositionUnspecified];
            for (AVCaptureDevice *d in found.devices) [all appendFormat:@"%@\t%@\n", d.uniqueID, d.localizedName];
        } else {
            NSArray *voices = [AVSpeechSynthesisVoice.speechVoices sortedArrayUsingComparator:^(AVSpeechSynthesisVoice *a, AVSpeechSynthesisVoice *b) { return [a.name localizedStandardCompare:b.name]; }];
            // The voices of the user's languages; there are hundreds of others.
            for (AVSpeechSynthesisVoice *v in voices) for (NSString *mine in NSLocale.preferredLanguages) {
                if (![[v.language componentsSeparatedByString:@"-"].firstObject isEqualToString:[mine componentsSeparatedByString:@"-"].firstObject]) continue;
                [all appendFormat:@"%@\t%@ (%@)\n", v.identifier, v.name, v.language];
                break;
            }
        }
        NSData *text = [all dataUsingEncoding:NSUTF8StringEncoding];
        if (text.length > cap) return 0;
        memcpy(out, text.bytes, text.length);
        return text.length;
    }
}

int32_t t3_shell_keys_down(void) {
    return (NSEvent.modifierFlags & (NSEventModifierFlagCommand | NSEventModifierFlagShift | NSEventModifierFlagOption | NSEventModifierFlagControl)) != 0;
}
