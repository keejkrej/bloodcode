// Windows' own ears and voice: native_voice.m with SAPI, which works on this machine alone. Windows'
// newer recogniser sends free dictation to Microsoft, so it is not used; where the older one is not
// installed for any language there is no dictation, and the app leaves its button away.
// Nothing here starts by itself; `listen` and `speak` follow a press in the app. A window check gets a
// made-up microphone and recogniser instead, and speech goes into memory, never to a loudspeaker.
#include "native_voice_win.h"
#include <mmsystem.h>
#include <sapi.h>
#include <elscore.h>
#include <elssrvc.h>
#include <math.h>

void t3_shell_wake(int32_t why);

enum { EV_WAKE_VOICE = 7014, LONGEST_MS = 600000, LAST_WORDS_MS = 6000 };
enum { WM_HEARD = WM_APP + 1, WM_SPOKEN };
enum { T_LONGEST = 1, T_LAST_WORDS, T_SCRIPT };

static News g_news;
static HWND g_hub;

static void put_out(uint64_t ask, const char *what, const char *more, const char *value) {
    Text t = {0};
    putf(&t, "{\"ask\":%llu,\"what\":\"%s\"", (unsigned long long)ask, what);
    if (more) { putf(&t, ",\"%s\":", more); put_json(&t, value); }
    put(&t, "}", 1);
    if (tell(&g_news, t)) t3_shell_wake(EV_WAKE_VOICE);
}
static void put_level(uint64_t ask, int level) {
    Text t = {0};
    putf(&t, "{\"ask\":%llu,\"what\":\"level\",\"level\":%d}", (unsigned long long)ask, level);
    if (tell(&g_news, t)) t3_shell_wake(EV_WAKE_VOICE);
}
static void put_words(uint64_t ask, const char *words, bool closed) {
    Text t = {0};
    putf(&t, "{\"ask\":%llu,\"what\":\"words\",\"closed\":%s,\"text\":", (unsigned long long)ask, closed ? "true" : "false");
    put_json(&t, words);
    put(&t, "}", 1);
    if (tell(&g_news, t)) t3_shell_wake(EV_WAKE_VOICE);
}

void t3_voice_test_news(const char *what, int level, int ms, int playing, const char *why) {
    Text t = {0};
    putf(&t, "{\"what\":\"test-%s\"", what);
    if (level >= 0) putf(&t, ",\"level\":%d", level);
    if (ms >= 0) putf(&t, ",\"ms\":%d", ms);
    if (playing >= 0) putf(&t, ",\"playing\":%s", playing ? "true" : "false");
    if (why) { put(&t, ",\"why\":", 7); put_json(&t, why); }
    put(&t, "}", 1);
    if (tell(&g_news, t)) t3_shell_wake(EV_WAKE_VOICE);
}

// ---- what is installed

static const wchar_t *const VOICES[] = {SPCAT_VOICES, L"HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Speech_OneCore\\Voices"};

// The language number a name like "de" or "en-US" stands for, or 0.
static LANGID language_id(const wchar_t *name) {
    wchar_t full[LOCALE_NAME_MAX_LENGTH];
    if (!name || !*name) return 0;
    LCID id = ResolveLocaleName(name, full, LOCALE_NAME_MAX_LENGTH) ? LocaleNameToLCID(full, 0) : LocaleNameToLCID(name, 0);
    return id == LOCALE_CUSTOM_UNSPECIFIED ? 0 : LANGIDFROMLCID(id);
}
// The first thing in a category that speaks or hears the language in exactly this kind, or in any.
static ISpObjectToken *installed(const wchar_t *category, LANGID language, bool any_kind) {
    ISpObjectTokenCategory *c = NULL;
    IEnumSpObjectTokens *all = NULL;
    ISpObjectToken *found = NULL, *each = NULL;
    if (SUCCEEDED(CoCreateInstance(&CLSID_SpObjectTokenCategory, NULL, CLSCTX_ALL, &IID_ISpObjectTokenCategory, (void **)&c)) && SUCCEEDED(ISpObjectTokenCategory_SetId(c, category, FALSE)) && SUCCEEDED(ISpObjectTokenCategory_EnumTokens(c, NULL, NULL, &all)) && all)
        while (!found && IEnumSpObjectTokens_Next(all, 1, &each, NULL) == S_OK) {
            ISpDataKey *key = NULL;
            LPWSTR list = NULL;
            if (SUCCEEDED(ISpObjectToken_OpenKey(each, L"Attributes", &key)) && SUCCEEDED(ISpDataKey_GetStringValue(key, L"Language", &list)))
                // As "409;9".
                for (wchar_t *s = list; *s && !found;) {
                    LANGID its = (LANGID)wcstoul(s, &s, 16);
                    if (!language || its == language || (any_kind && PRIMARYLANGID(its) == PRIMARYLANGID(language))) found = each;
                    while (*s && *s != ';') s++;
                    if (*s) s++;
                }
            CoTaskMemFree(list);
            if (key) ISpDataKey_Release(key);
            if (!found) ISpObjectToken_Release(each);
        }
    if (all) IEnumSpObjectTokens_Release(all);
    if (c) ISpObjectTokenCategory_Release(c);
    return found;
}
// The user's kind of the language first: "de" means the German they set up.
static LANGID as_user(LANGID language) {
    wchar_t list[512];
    ULONG n = 0, size = 512;
    if (GetUserPreferredUILanguages(MUI_LANGUAGE_NAME, &n, list, &size))
        for (wchar_t *s = list; *s; s += wcslen(s) + 1) { LANGID its = language_id(s); if (!language || PRIMARYLANGID(its) == PRIMARYLANGID(language)) return its; }
    LANGID its = LANGIDFROMLCID(GetUserDefaultLCID());
    return !language || PRIMARYLANGID(its) == PRIMARYLANGID(language) ? its : language;
}
static ISpObjectToken *ears_for(const wchar_t *name) {
    LANGID asked = language_id(name), language = wcschr(name, '-') ? asked : as_user(asked);
    ISpObjectToken *t = installed(SPCAT_RECOGNIZERS, language, false);
    return t ? t : installed(SPCAT_RECOGNIZERS, language, true);
}

// The thing with this id, or NULL when it is gone.
static ISpObjectToken *named(const wchar_t *id) {
    ISpObjectToken *t = NULL;
    if (!id || !*id || FAILED(CoCreateInstance(&CLSID_SpObjectToken, NULL, CLSCTX_ALL, &IID_ISpObjectToken, (void **)&t))) return NULL;
    if (SUCCEEDED(ISpObjectToken_SetId(t, NULL, id, FALSE))) return t;
    ISpObjectToken_Release(t);
    return NULL;
}
UINT t3_voice_mic_number(const wchar_t *id) {
    UINT out = WAVE_MAPPER;
    ISpObjectToken *t = named(id);
    ISpMMSysAudio *audio = NULL;
    if (t && SUCCEEDED(ISpObjectToken_CreateInstance(t, NULL, CLSCTX_ALL, &IID_ISpMMSysAudio, (void **)&audio))) {
        if (FAILED(ISpMMSysAudio_GetDeviceId(audio, &out))) out = WAVE_MAPPER;
        ISpMMSysAudio_Release(audio);
    }
    if (t) ISpObjectToken_Release(t);
    return out;
}

// A line for each thing in a category, its id, a tab and its name. Voices only of the user's languages.
static void list_of(const wchar_t *category, bool voices, Text *out) {
    ISpObjectTokenCategory *c = NULL;
    IEnumSpObjectTokens *all = NULL;
    ISpObjectToken *each = NULL;
    if (SUCCEEDED(CoCreateInstance(&CLSID_SpObjectTokenCategory, NULL, CLSCTX_ALL, &IID_ISpObjectTokenCategory, (void **)&c)) && SUCCEEDED(ISpObjectTokenCategory_SetId(c, category, FALSE)) && SUCCEEDED(ISpObjectTokenCategory_EnumTokens(c, NULL, NULL, &all)) && all)
        while (IEnumSpObjectTokens_Next(all, 1, &each, NULL) == S_OK) {
            LPWSTR id = NULL, name = NULL, list = NULL;
            ISpDataKey *key = NULL;
            bool mine = !voices;
            if (voices && SUCCEEDED(ISpObjectToken_OpenKey(each, L"Attributes", &key)) && SUCCEEDED(ISpDataKey_GetStringValue(key, L"Language", &list))) {
                LANGID its = PRIMARYLANGID((LANGID)wcstoul(list, NULL, 16));
                mine = as_user(its) != its; // It stays as it is for a language the user does not have.
            }
            if (mine && SUCCEEDED(ISpObjectToken_GetId(each, &id)) && SUCCEEDED(ISpObjectToken_GetStringValue(each, NULL, &name)) && !wcspbrk(name, L"\t\n")) {
                char *a = narrow(id), *b = narrow(name);
                if (a && b) { put(out, a, strlen(a)); put(out, "\t", 1); put(out, b, strlen(b)); put(out, "\n", 1); }
                free(a);
                free(b);
            }
            CoTaskMemFree(id);
            CoTaskMemFree(name);
            CoTaskMemFree(list);
            if (key) ISpDataKey_Release(key);
            ISpObjectToken_Release(each);
        }
    if (all) IEnumSpObjectTokens_Release(all);
    if (c) ISpObjectTokenCategory_Release(c);
}
// The microphones (0) or the voices (1).
uint64_t t3_shell_voice_list(uint32_t what, uint8_t *out, uint64_t cap) {
    Text all = {0};
    if (what == 0 && t3_shell_is_quiet()) putf(&all, "check-1\tDesk microphone\ncheck-2\tHeadset\n");
    else if (what == 0) list_of(SPCAT_AUDIOIN, false, &all);
    else for (int i = 0; i < 2; i++) list_of(VOICES[i], true, &all);
    uint64_t n = all.n <= cap ? all.n : 0;
    if (n) memcpy(out, all.s, n);
    free(all.s);
    return n;
}

int32_t t3_shell_keys_down(void) {
    for (int i = 0; i < 5; i++) if (GetAsyncKeyState((const int[]){VK_SHIFT, VK_CONTROL, VK_MENU, VK_LWIN, VK_RWIN}[i]) < 0) return 1;
    return 0;
}

// 0 for nothing, 1 for both, 2 for reading aloud only, 3 for dictation only.
int32_t t3_shell_voice_can(void) {
    ISpObjectToken *ears = installed(SPCAT_RECOGNIZERS, 0, true), *voice = installed(VOICES[0], 0, true);
    if (!voice) voice = installed(VOICES[1], 0, true);
    bool hears = ears || t3_shell_is_quiet();
    int32_t out = voice ? (hears ? 1 : 2) : hears ? 3 : 0;
    if (ears) ISpObjectToken_Release(ears);
    if (voice) ISpObjectToken_Release(voice);
    return out;
}

// ---- one recording

static struct {
    uint64_t ask;
    bool on, ending;
    ISpRecognizer *ears;
    ISpRecoContext *context;
    ISpRecoGrammar *grammar;
    int step;
} g_rec;

static void let_go(void) {
    KillTimer(g_hub, T_LONGEST);
    KillTimer(g_hub, T_LAST_WORDS);
    KillTimer(g_hub, T_SCRIPT);
    if (g_rec.context) ISpRecoContext_SetNotifySink(g_rec.context, NULL);
    if (g_rec.ears) ISpRecognizer_SetRecoState(g_rec.ears, SPRST_INACTIVE_WITH_PURGE);
    if (g_rec.grammar) ISpRecoGrammar_Release(g_rec.grammar);
    if (g_rec.context) ISpRecoContext_Release(g_rec.context);
    if (g_rec.ears) ISpRecognizer_Release(g_rec.ears);
    memset(&g_rec, 0, sizeof g_rec);
}
static void fail(const char *why) { uint64_t ask = g_rec.ask; let_go(); put_out(ask, "fail", "why", why); }
static void end(const char *last) { uint64_t ask = g_rec.ask; let_go(); put_out(ask, "end", "text", last); }

static void drop_event(SPEVENT *e) {
    if (e->elParamType == SPET_LPARAM_IS_OBJECT) { if (e->lParam) IUnknown_Release((IUnknown *)e->lParam); }
    else if ((e->elParamType == SPET_LPARAM_IS_POINTER || e->elParamType == SPET_LPARAM_IS_STRING) && e->lParam) CoTaskMemFree((void *)e->lParam);
}
static void heard(void) {
    SPEVENT e;
    ULONG n = 0;
    while (g_rec.context && ISpRecoContext_GetEvents(g_rec.context, 1, &e, &n) == S_OK && n == 1) {
        bool over = false;
        if (e.eEventId == SPEI_SR_AUDIO_LEVEL) put_level(g_rec.ask, (int)min(e.wParam, 100));
        else if ((e.eEventId == SPEI_HYPOTHESIS || e.eEventId == SPEI_RECOGNITION) && e.lParam) {
            LPWSTR text = NULL;
            ISpRecoResult_GetText((ISpRecoResult *)e.lParam, (ULONG)SP_GETWHOLEPHRASE, (ULONG)SP_GETWHOLEPHRASE, TRUE, &text, NULL);
            char *words = narrow(text);
            CoTaskMemFree(text);
            if (words && *words) put_words(g_rec.ask, words, e.eEventId == SPEI_RECOGNITION);
            free(words);
        } else if (e.eEventId == SPEI_END_SR_STREAM) over = true;
        HRESULT why = over ? (HRESULT)e.lParam : S_OK;
        drop_event(&e);
        // The microphone was unplugged, or it has all been worked through.
        if (over) { if (FAILED(why) && !g_rec.ending) fail("no-mic"); else end(""); }
    }
}

// Opens the ears on the microphone, or for a check on a sound file. Returns why not, or NULL.
static const char *open_ears(const wchar_t *language, const wchar_t *chosen, IUnknown *sound) {
    ISpObjectToken *kind = ears_for(language);
    if (!kind) return "no-language";
    const char *why = "broken";
    if (SUCCEEDED(CoCreateInstance(&CLSID_SpInprocRecognizer, NULL, CLSCTX_INPROC_SERVER, &IID_ISpRecognizer, (void **)&g_rec.ears)) && SUCCEEDED(ISpRecognizer_SetRecognizer(g_rec.ears, kind))) {
        ISpObjectTokenCategory *c = NULL;
        // One that is gone meanwhile leaves the system's usual one.
        ISpObjectToken *mic = sound ? NULL : named(chosen);
        LPWSTR id = NULL;
        why = "no-mic";
        if (!sound && !mic && SUCCEEDED(CoCreateInstance(&CLSID_SpObjectTokenCategory, NULL, CLSCTX_ALL, &IID_ISpObjectTokenCategory, (void **)&c)) && SUCCEEDED(ISpObjectTokenCategory_SetId(c, SPCAT_AUDIOIN, FALSE)) && SUCCEEDED(ISpObjectTokenCategory_GetDefaultTokenId(c, &id))
            && SUCCEEDED(CoCreateInstance(&CLSID_SpObjectToken, NULL, CLSCTX_ALL, &IID_ISpObjectToken, (void **)&mic)) && FAILED(ISpObjectToken_SetId(mic, SPCAT_AUDIOIN, id, FALSE))) { ISpObjectToken_Release(mic); mic = NULL; }
        if ((sound || mic) && SUCCEEDED(ISpRecognizer_SetInput(g_rec.ears, sound ? sound : (IUnknown *)mic, TRUE))) {
            ULONGLONG want = SPFEI(SPEI_HYPOTHESIS) | SPFEI(SPEI_RECOGNITION) | SPFEI(SPEI_SR_AUDIO_LEVEL) | SPFEI(SPEI_END_SR_STREAM);
            why = "broken";
            if (SUCCEEDED(ISpRecognizer_CreateRecoContext(g_rec.ears, &g_rec.context)) && SUCCEEDED(ISpRecoContext_SetNotifyWindowMessage(g_rec.context, g_hub, WM_HEARD, 0, 0)) && SUCCEEDED(ISpRecoContext_SetInterest(g_rec.context, want, want))
                && SUCCEEDED(ISpRecoContext_CreateGrammar(g_rec.context, 1, &g_rec.grammar)) && SUCCEEDED(ISpRecoGrammar_LoadDictation(g_rec.grammar, NULL, SPLO_STATIC))) {
                // This opens the microphone. Windows refuses it when the user's privacy settings do.
                HRESULT ok = ISpRecoGrammar_SetDictationState(g_rec.grammar, SPRS_ACTIVE);
                why = SUCCEEDED(ok) ? NULL : ok == E_ACCESSDENIED ? "windows-mic-right" : "no-mic";
            }
        }
        CoTaskMemFree(id);
        if (mic) ISpObjectToken_Release(mic);
        if (c) ISpObjectTokenCategory_Release(c);
    }
    ISpObjectToken_Release(kind);
    return why;
}

// For checks: "hears" fixed words while a made-up microphone gives half a second of silence, then a tone.
static void script(void) {
    int n = ++g_rec.step;
    uint64_t ask = g_rec.ask;
    if (g_rec.ending) { if (n > 6) end("For the parser."); return; }
    put_level(ask, n <= 10 ? 0 : 86);
    if (n == 14) put_words(ask, "add", false);
    if (n == 18) put_words(ask, "add a test", false);
    if (n == 22) put_words(ask, "Add a test.", true);
    if (n == 26) put_words(ask, "for the", false);
}

static LRESULT CALLBACK hub_proc(HWND win, UINT msg, WPARAM w, LPARAM l);
static bool hub(void) {
    if (g_hub) return true;
    HINSTANCE me = GetModuleHandleW(NULL);
    RegisterClassExW(&(WNDCLASSEXW){.cbSize = sizeof(WNDCLASSEXW), .lpfnWndProc = hub_proc, .hInstance = me, .lpszClassName = L"BloodcodeVoice"});
    g_hub = CreateWindowExW(0, L"BloodcodeVoice", L"", 0, 0, 0, 0, 0, HWND_MESSAGE, NULL, me, NULL);
    return g_hub != NULL;
}

void t3_shell_voice_finish(uint32_t keep) {
    if (!g_rec.on) return;
    if (!keep) { let_go(); return; }
    if (g_rec.ending) return;
    g_rec.ending = true;
    if (!g_rec.ears) { if (g_rec.step < 26) end(""); else g_rec.step = 0; return; }
    // Works through what it has, and then says that the sound has ended.
    ISpRecognizer_SetRecoState(g_rec.ears, SPRST_INACTIVE);
    SetTimer(g_hub, T_LAST_WORDS, LAST_WORDS_MS, NULL);
}

// The user's own words help the recogniser only on the Mac.
void t3_shell_voice_listen(uint64_t ask, const uint8_t *language, uint64_t len, const uint8_t *mic, uint64_t mic_len, const uint8_t *terms, uint64_t terms_len) {
    (void)terms; (void)terms_len;
    if (!hub()) return;
    t3_shell_voice_finish(0);
    g_rec.ask = ask;
    g_rec.on = true;
    if (t3_shell_is_quiet()) SetTimer(g_hub, T_SCRIPT, 50, NULL);
    else {
        wchar_t *name = wide((const char *)language, len), *chosen = wide((const char *)mic, mic_len);
        const char *why = open_ears(name ? name : L"", chosen, NULL);
        free(name);
        free(chosen);
        if (why) { fail(why); return; }
    }
    put_out(ask, "on", NULL, NULL);
    // A recording someone forgot about.
    SetTimer(g_hub, T_LONGEST, LONGEST_MS, NULL);
}

// ---- reading aloud

static struct { uint64_t ask; ISpVoice *voice; ISpStream *into; IStream *memory; } g_read;

static void spoken(void) {
    SPEVENT e;
    ULONG n = 0;
    bool over = false;
    while (g_read.voice && ISpVoice_GetEvents(g_read.voice, 1, &e, &n) == S_OK && n == 1) { over = over || e.eEventId == SPEI_END_INPUT_STREAM; drop_event(&e); }
    if (!over) return;
    uint64_t ask = g_read.ask;
    bool sound = true;
    if (g_read.memory) {
        STATSTG s = {0};
        IStream_Stat(g_read.memory, &s, STATFLAG_NONAME);
        sound = s.cbSize.QuadPart > 0;
    }
    ISpVoice_SetNotifySink(g_read.voice, NULL);
    ISpVoice_Release(g_read.voice);
    if (g_read.into) ISpStream_Release(g_read.into);
    if (g_read.memory) IStream_Release(g_read.memory);
    memset(&g_read, 0, sizeof g_read);
    put_out(ask, sound ? "spoken" : "mute", NULL, NULL);
}

void t3_shell_voice_hush(void) {
    if (!g_read.voice) return;
    ISpVoice_SetNotifySink(g_read.voice, NULL);
    ISpVoice_Speak(g_read.voice, NULL, SPF_ASYNC | SPF_PURGEBEFORESPEAK, NULL);
    ISpVoice_Release(g_read.voice);
    if (g_read.into) ISpStream_Release(g_read.into);
    if (g_read.memory) IStream_Release(g_read.memory);
    memset(&g_read, 0, sizeof g_read);
}

static LRESULT CALLBACK hub_proc(HWND win, UINT msg, WPARAM w, LPARAM l) {
    if (msg == WM_HEARD) { heard(); return 0; }
    if (msg == WM_SPOKEN) { spoken(); return 0; }
    if (msg == WM_TIMER) {
        if (w == T_LONGEST) { KillTimer(win, w); t3_shell_voice_finish(1); }
        if (w == T_LAST_WORDS && g_rec.on) end("");
        if (w == T_SCRIPT && g_rec.on) script();
        return 0;
    }
    return DefWindowProcW(win, msg, w, l);
}

// The language a text is in, as Windows judges it, or 0.
static LANGID language_of(const wchar_t *text) {
    HMODULE lib = LoadLibraryExW(L"elscore.dll", NULL, LOAD_LIBRARY_SEARCH_SYSTEM32);
    if (!lib) return 0;
    __typeof__(MappingGetServices) *services = (__typeof__(MappingGetServices) *)(void *)GetProcAddress(lib, "MappingGetServices");
    __typeof__(MappingRecognizeText) *judge = (__typeof__(MappingRecognizeText) *)(void *)GetProcAddress(lib, "MappingRecognizeText");
    __typeof__(MappingFreePropertyBag) *free_bag = (__typeof__(MappingFreePropertyBag) *)(void *)GetProcAddress(lib, "MappingFreePropertyBag");
    __typeof__(MappingFreeServices) *free_services = (__typeof__(MappingFreeServices) *)(void *)GetProcAddress(lib, "MappingFreeServices");
    LANGID out = 0;
    GUID which = ELS_GUID_LANGUAGE_DETECTION;
    MAPPING_ENUM_OPTIONS how = {.Size = sizeof how, .pGuid = &which};
    MAPPING_SERVICE_INFO *found = NULL;
    DWORD n = 0;
    if (services && judge && free_bag && free_services && SUCCEEDED(services(&how, &found, &n)) && n) {
        MAPPING_PROPERTY_BAG bag = {.Size = sizeof bag};
        size_t len = wcslen(text);
        if (SUCCEEDED(judge(found, text, (DWORD)min(len, 2000u), 0, NULL, &bag))) {
            if (bag.dwRangesCount && bag.prgResultRanges[0].pData) out = language_id(bag.prgResultRanges[0].pData);
            free_bag(&bag);
        }
        free_services(found);
    }
    FreeLibrary(lib);
    return out;
}

// The user's own voice for the language, or another that speaks it.
static void choose_voice(ISpVoice *voice, const wchar_t *text, const wchar_t *name) {
    LANGID asked = name && *name ? language_id(name) : language_of(text);
    if (!asked) return;
    LANGID language = name && wcschr(name, '-') ? asked : as_user(asked);
    ISpObjectToken *own = NULL;
    if (SUCCEEDED(ISpVoice_GetVoice(voice, &own)) && own) {
        ISpDataKey *key = NULL;
        LPWSTR list = NULL;
        bool fits = SUCCEEDED(ISpObjectToken_OpenKey(own, L"Attributes", &key)) && SUCCEEDED(ISpDataKey_GetStringValue(key, L"Language", &list)) && PRIMARYLANGID((LANGID)wcstoul(list, NULL, 16)) == PRIMARYLANGID(language);
        CoTaskMemFree(list);
        if (key) ISpDataKey_Release(key);
        ISpObjectToken_Release(own);
        if (fits) return;
    }
    ISpObjectToken *other = NULL;
    for (int i = 0; i < 4 && !other; i++) other = installed(VOICES[i & 1], language, i > 1);
    if (!other) return;
    ISpVoice_SetVoice(voice, other);
    ISpObjectToken_Release(other);
}

void t3_shell_voice_speak(uint64_t ask, const uint8_t *text, uint64_t len, const uint8_t *language, uint64_t language_len, const uint8_t *voice, uint64_t voice_len, uint32_t speed) {
    if (!hub()) return;
    t3_shell_voice_hush();
    g_read.ask = ask;
    wchar_t *words = wide((const char *)text, len), *name = wide((const char *)language, language_len);
    HRESULT ok = CoCreateInstance(&CLSID_SpVoice, NULL, CLSCTX_ALL, &IID_ISpVoice, (void **)&g_read.voice);
    if (SUCCEEDED(ok)) {
        wchar_t *id = wide((const char *)voice, voice_len);
        ISpObjectToken *chosen = named(id);
        free(id);
        if (!chosen || FAILED(ISpVoice_SetVoice(g_read.voice, chosen))) choose_voice(g_read.voice, words ? words : L"", name);
        if (chosen) ISpObjectToken_Release(chosen);
        // Ten steps make it three times as fast.
        ISpVoice_SetRate(g_read.voice, lround(10.0 * log(max(speed, 10u) / 100.0) / log(3.0)));
        ISpVoice_SetNotifyWindowMessage(g_read.voice, g_hub, WM_SPOKEN, 0, 0);
        ISpVoice_SetInterest(g_read.voice, SPFEI(SPEI_END_INPUT_STREAM), SPFEI(SPEI_END_INPUT_STREAM));
        if (t3_shell_is_quiet()) {
            WAVEFORMATEX f = {.wFormatTag = WAVE_FORMAT_PCM, .nChannels = 1, .nSamplesPerSec = 16000, .nAvgBytesPerSec = 32000, .nBlockAlign = 2, .wBitsPerSample = 16};
            static const GUID wave = {0xc31adbae, 0x527f, 0x4ff5, {0xa2, 0x30, 0xf6, 0x2b, 0xb6, 0x1f, 0xf7, 0x0c}};
            ok = CreateStreamOnHGlobal(NULL, TRUE, &g_read.memory);
            if (SUCCEEDED(ok)) ok = CoCreateInstance(&CLSID_SpStream, NULL, CLSCTX_ALL, &IID_ISpStream, (void **)&g_read.into);
            if (SUCCEEDED(ok)) ok = ISpStream_SetBaseStream(g_read.into, g_read.memory, &wave, &f);
            if (SUCCEEDED(ok)) ok = ISpVoice_SetOutput(g_read.voice, (IUnknown *)g_read.into, TRUE);
        }
        if (SUCCEEDED(ok)) ok = ISpVoice_Speak(g_read.voice, words, SPF_ASYNC | SPF_IS_NOT_XML, NULL);
    }
    free(words);
    free(name);
    // No voice, or no loudspeaker.
    if (FAILED(ok)) { t3_shell_voice_hush(); memset(&g_read, 0, sizeof g_read); put_out(ask, "mute", NULL, NULL); }
}

// Copies the next piece of news as JSON and returns its length, or 0. One longer than `cap` stays.
uint64_t t3_shell_voice_take(uint8_t *out, uint64_t cap) { return take(&g_news, out, cap); }

#ifdef PAGES_CHECK
// Lets the ears hear what the voice says, through a file: whether Windows really does both here.
const char *t3_voice_hears_itself(const char *file, const char *words) {
    static const GUID wave = {0xc31adbae, 0x527f, 0x4ff5, {0xa2, 0x30, 0xf6, 0x2b, 0xb6, 0x1f, 0xf7, 0x0c}};
    WAVEFORMATEX f = {.wFormatTag = WAVE_FORMAT_PCM, .nChannels = 1, .nSamplesPerSec = 16000, .nAvgBytesPerSec = 32000, .nBlockAlign = 2, .wBitsPerSample = 16};
    ISpVoice *v = NULL;
    ISpStream *s = NULL;
    wchar_t *path = wide(file, strlen(file)), *text = wide(words, strlen(words));
    if (!hub() || FAILED(CoCreateInstance(&CLSID_SpVoice, NULL, CLSCTX_ALL, &IID_ISpVoice, (void **)&v)) || FAILED(CoCreateInstance(&CLSID_SpStream, NULL, CLSCTX_ALL, &IID_ISpStream, (void **)&s))) return "no voice";
    if (FAILED(ISpStream_BindToFile(s, path, SPFM_CREATE_ALWAYS, &wave, &f, 0)) || FAILED(ISpVoice_SetOutput(v, (IUnknown *)s, TRUE))) return "no file";
    choose_voice(v, text, L"en-US");
    if (FAILED(ISpVoice_Speak(v, text, SPF_IS_NOT_XML, NULL))) return "did not speak";
    ISpStream_Close(s);
    ISpVoice_Release(v);
    if (FAILED(ISpStream_BindToFile(s, path, SPFM_OPEN_READONLY, NULL, NULL, 0))) return "no sound";
    t3_shell_voice_finish(0);
    g_rec.ask = 99;
    g_rec.on = true;
    const char *why = open_ears(L"en-US", NULL, (IUnknown *)s);
    if (why) let_go();
    ISpStream_Release(s);
    return why;
}
#endif
