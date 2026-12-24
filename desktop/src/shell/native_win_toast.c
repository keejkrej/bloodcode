// Windows' own notifications. A click opens the thread's bloodcode:// link, so it works from the
// notification center too, and when the app has ended since. The headers for this are C++ only; the
// calls needed are looked up by their place in each interface.
#include "native_win.h"
#include <roapi.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <winstring.h>

static const GUID MANAGER = { 0x50AC103F, 0xD235, 0x4598, { 0xBB, 0xEF, 0x98, 0xFE, 0x4D, 0x1A, 0x3A, 0xD4 } };
static const GUID MANAGER2 = { 0x7AB93C52, 0x0E48, 0x4750, { 0xBA, 0x9D, 0x1A, 0x41, 0x13, 0x98, 0x18, 0x47 } };
static const GUID FACTORY = { 0x04124B20, 0x82C6, 0x4229, { 0xB1, 0x09, 0xFD, 0x9E, 0xD4, 0x66, 0x2B, 0x53 } };
static const GUID TOAST2 = { 0x9DFB9FD1, 0x143A, 0x490E, { 0x90, 0xBF, 0xB9, 0xFB, 0xA7, 0x13, 0x2D, 0xE7 } };
static const GUID HISTORY2 = { 0x3BC3D253, 0x2F31, 0x4092, { 0x91, 0x29, 0x8A, 0xD5, 0xAB, 0xF0, 0x67, 0xDA } };
static const GUID XML = { 0xF7F3A506, 0x1E87, 0x42D6, { 0xBC, 0xFB, 0xB8, 0xC8, 0x09, 0xFA, 0x54, 0x94 } };
static const GUID XML_IO = { 0x6CD0E74E, 0xEE65, 0x4489, { 0x9E, 0xBF, 0xCA, 0x43, 0xE8, 0x7B, 0xA6, 0x37 } };

typedef struct { void **calls; } *Obj;
#define CALL(o, n, ...) (((HRESULT (STDMETHODCALLTYPE *)(Obj __VA_OPT__(, TYPES(__VA_ARGS__))))(o)->calls[n])(o __VA_OPT__(,) __VA_ARGS__))
#define TYPES(...) TYPES_(__VA_ARGS__, 2, 1)(__VA_ARGS__)
#define TYPES_(a, b, n, ...) TYPES##n
#define TYPES1(a) __typeof__(a)
#define TYPES2(a, b) __typeof__(a), __typeof__(b)

static HRESULT ask(Obj o, const GUID *iid, Obj *out) { *out = NULL; return CALL(o, 0, iid, out); }
static void drop(Obj o) { if (o) ((ULONG (STDMETHODCALLTYPE *)(Obj))o->calls[2])(o); }

static struct {
    HRESULT (WINAPI *start)(RO_INIT_TYPE);
    HRESULT (WINAPI *factory)(HSTRING, REFIID, void **);
    HRESULT (WINAPI *make)(HSTRING, IInspectable **);
    HRESULT (WINAPI *text)(PCNZWCH, UINT32, HSTRING *);
    HRESULT (WINAPI *text_end)(HSTRING);
} rt;
static HSTRING g_id;
static Obj g_manager;

static HSTRING text(const wchar_t *at) { HSTRING out = NULL; rt.text(at, (UINT32)wcslen(at), &out); return out; }

// Windows shows the notifications of an app it knows the name of.
static bool ready(void) {
    static bool tried;
    if (tried) return g_manager != NULL;
    tried = true;
    HMODULE lib = LoadLibraryExW(L"combase.dll", NULL, LOAD_LIBRARY_SEARCH_SYSTEM32);
    if (!lib) return false;
    rt.start = (void *)GetProcAddress(lib, "RoInitialize");
    rt.factory = (void *)GetProcAddress(lib, "RoGetActivationFactory");
    rt.make = (void *)GetProcAddress(lib, "RoActivateInstance");
    rt.text = (void *)GetProcAddress(lib, "WindowsCreateString");
    rt.text_end = (void *)GetProcAddress(lib, "WindowsDeleteString");
    if (!rt.start || !rt.factory || !rt.make || !rt.text || !rt.text_end) return false;
    rt.start(RO_INIT_SINGLETHREADED);
    const wchar_t *id = t3_shell_is_quiet() ? L"Bloodcode.Test" : L"Bloodcode";
    wchar_t key[80];
    swprintf(key, 80, L"Software\\Classes\\AppUserModelId\\%ls", id);
    static const wchar_t NAME[] = L"Bloodcode (unofficial)";
    RegSetKeyValueW(HKEY_CURRENT_USER, key, L"DisplayName", REG_SZ, NAME, sizeof NAME);
    g_id = text(id);
    HSTRING kind = text(L"Windows.UI.Notifications.ToastNotificationManager");
    rt.factory(kind, &MANAGER, (void **)&g_manager);
    rt.text_end(kind);
    return g_manager != NULL;
}

// `wide` as the text of an XML attribute or element, at the end of `out`.
static void put_wide(wchar_t *out, size_t cap, const wchar_t *wide) {
    size_t n = wcslen(out);
    for (const wchar_t *c = wide; c && *c && n + 12 < cap; c++) {
        bool cut = *c >= 0xD800 && *c < 0xDC00 && n + 14 >= cap;
        if (cut) break;
        if (*c < 0x20) out[n++] = L' ';
        else if (wcschr(L"<>&\"'", *c)) n += (size_t)swprintf(out + n, cap - n, L"&#%d;", (int)*c);
        else if (*c < 0xFFFE) out[n++] = *c;
    }
    out[n] = 0;
}

static void put_text(wchar_t *out, size_t cap, const uint8_t *at, uint64_t len) {
    wchar_t *wide = t3_wide(at, len);
    put_wide(out, cap, wide);
    free(wide);
}

static Obj toast_of(const wchar_t *xml) {
    HSTRING kind = text(L"Windows.Data.Xml.Dom.XmlDocument"), words = text(xml), name = text(L"Windows.UI.Notifications.ToastNotification");
    Obj made = NULL, io = NULL, doc = NULL, factory = NULL, toast = NULL;
    if (SUCCEEDED(rt.make(kind, (IInspectable **)&made)) && SUCCEEDED(ask(made, &XML_IO, &io)) && SUCCEEDED(CALL(io, 6, words)) && SUCCEEDED(ask(made, &XML, &doc))
        && SUCCEEDED(rt.factory(name, &FACTORY, (void **)&factory))) CALL(factory, 6, doc, &toast);
    drop(factory); drop(doc); drop(io); drop(made);
    rt.text_end(kind); rt.text_end(words); rt.text_end(name);
    return toast;
}

// Shows it when `how` has 1, with the system's sound for news when it has 2. A new one about the same link takes the place of the last.
int32_t t3_shell_notify(const uint8_t *title, uint64_t title_len, const uint8_t *body, uint64_t body_len, const uint8_t *link, uint64_t link_len, uint32_t how) {
    if (how & 2 && !t3_shell_is_quiet()) MessageBeep(MB_ICONASTERISK);
    if (!(how & 1)) return 1;
    if (!ready()) return 0;
    wchar_t xml[4096] = L"<toast activationType=\"protocol\" launch=\"", tag_text[20];
    wchar_t to[1024] = L"", *plain = t3_wide(link, link_len);
    if (plain && wcslen(plain) < 960) wcscpy(to, plain);
    free(plain);
    t3_shell_sign_link(to, 1024);
    put_wide(xml, 2048, to);
    wcscat(xml, L"\"><visual><binding template=\"ToastGeneric\"><text>");
    put_text(xml, 2600, title, title_len);
    wcscat(xml, L"</text><text>");
    put_text(xml, 3900, body, body_len);
    wcscat(xml, L"</text></binding></visual><audio silent=\"true\"/></toast>");
    uint64_t sum = 0xCBF29CE484222325u;
    for (uint64_t i = 0; i < link_len; i++) sum = (sum ^ link[i]) * 0x100000001B3u;
    swprintf(tag_text, 20, L"%016llx", (unsigned long long)sum);
    Obj toast = toast_of(xml), named = NULL, show = NULL;
    HSTRING tag = text(tag_text);
    int32_t ok = 0;
    if (toast) {
        if (SUCCEEDED(ask(toast, &TOAST2, &named))) CALL(named, 6, tag);
        if (SUCCEEDED(CALL(g_manager, 7, g_id, &show)) && show) ok = SUCCEEDED(CALL(show, 6, toast));
    }
    rt.text_end(tag);
    drop(show); drop(named); drop(toast);
    return ok;
}

static Obj history(void) {
    Obj more = NULL, out = NULL;
    if (ready() && SUCCEEDED(ask(g_manager, &MANAGER2, &more))) CALL(more, 6, &out);
    drop(more);
    return out;
}

void t3_shell_notify_clear(void) {
    Obj past = history();
    if (past) CALL(past, 12, g_id);
    drop(past);
}

// How many of ours are in the notification center, or -1.
int32_t t3_shell_test_notes(void) {
    Obj past = history(), more = NULL, all = NULL;
    uint32_t n = 0;
    bool ok = past && SUCCEEDED(ask(past, &HISTORY2, &more)) && SUCCEEDED(CALL(more, 7, g_id, &all)) && all && SUCCEEDED(CALL(all, 7, &n));
    drop(all); drop(more); drop(past);
    return ok ? (int32_t)n : -1;
}
