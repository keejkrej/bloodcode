// The browser panel's pages on Windows: native_preview.m with Microsoft Edge WebView2, whose runtime
// Windows 11 has. Each tab is a WebView2 in a child window that lies over the window's own drawing.
//
// A page is a stranger here. It gets no host object and no message channel; its cookies and storage
// live in a folder of their own; it may go to http and https addresses only, may not use the camera,
// the microphone, other permissions or downloads, and opens nothing in other apps.
#include "native_text_win.h"
#include <math.h>
#include <mfapi.h>
#include <mfidl.h>
#include <mfreadwrite.h>
#include <wincodec.h>
#include "WebView2.h"

extern uint64_t blood_ui_post_event(uint64_t host, uint64_t kind, uint64_t mods, int64_t a, int64_t b);
bool t3_shell_is_quiet(void);
void t3_shell_wake(int32_t why);
void *t3_win_window(void);
void t3_win_quit_key(bool again);

enum { EV_KEY = 7, EV_WAKE_PREVIEW = 7013, MOD_CMD = 1, MOD_SHIFT_KEY = 2, MOD_OPT = 4, MOD_REPEAT = 16 };
enum { NOT_SHOWN = -9002, CRASHED = -9003, NO_BROWSER = -9004 };
// How long after an agent's work a dialog waits for its answer, how long after its click a file
// picker is taken for its own, when either is given up, and how long a page out of sight stays awake.
enum { HELPED_S = 60, PRESSED_S = 2, WAITING_S = 300, FILM_S = 600, STAGE_S = 30 };
enum { WM_NEWS = WM_APP + 1, WM_CHORD, WM_BOX };
enum { T_TICK = 1, T_LENT, T_DRAG, T_FILM = 16 };

typedef struct Film {
    IMFSinkWriter *writer;
    DWORD stream;
    wchar_t *path, *part;
    double start, last;
    UINT32 wide, high, fps;
    BYTE *pixels;
    int frames, patience;
} Film;

// A dialog in front of the user, on a thread of its own so that the app goes on.
typedef struct Box { uint64_t tab; LONG round; HWND owner, dlg, field; wchar_t *title, *text, *suggest; bool can_cancel, asks, yes; LONG gone; } Box;

typedef struct Page {
    struct Page *next;
    uint64_t tab, nav, skip;
    HWND holder;
    ICoreWebView2Controller *frame;
    ICoreWebView2 *view;
    // Where it goes once the browser is there.
    char *wanted;
    // Its turn to tell its state, or 0.
    uint64_t dirty;
    bool shown, loading, keys, give, clearing, catches;
    int progress;
    char *failed, *net, *going;
    const char *why;
    int code;
    // Seconds of `now_s`: until when an agent works on it out of the user's sight; when an agent last did
    // anything here, and when it last did something a page may answer with a picker.
    double staged, helped, pressed;
    // The place the app gave it, the size it is laid out for in its own points or none, the user's zoom,
    // and the zoom that follows from these.
    float x, y, w, h;
    double wide, high, zoom, scale;
    uint32_t look;
    // What the page asks and waits for.
    ICoreWebView2ScriptDialogOpeningEventArgs *asks;
    ICoreWebView2Deferral *waits;
    const char *asking;
    char *asked, *suggested;
    LONG round;
    double asked_at;
    Box *box;
    // The file field whose picker an agent's click opened, and files chosen before their picker comes.
    int64_t pick;
    bool many;
    char *kinds, *chosen;
    int chosen_n;
    double picked_at, chosen_at;
    Film *film;
    // Where the agent's pointer was last, for the film.
    double pointer_x, pointer_y, pointed;
} Page;

static uint64_t g_host, g_turn;
static Page *g_pages;
static News g_news;
static wchar_t *g_folder;
static HWND g_hub, g_main;
static WNDPROC g_main_proc;
static ICoreWebView2Environment *g_env;
static bool g_env_waits, g_waking, g_lent, g_dragging;
// The page that had the keys when the user left the window.
static uint64_t g_left;
// A window check has no real keys: the page they are said to go to.
static uint64_t g_played;

static wchar_t *wide_path(const char *s) {
    wchar_t *out = wide(s, strlen(s));
    for (wchar_t *c = out; c && *c; c++) if (*c == '/') *c = '\\';
    return out;
}
static double now_s(void) { return (double)GetTickCount64() / 1000.0; }

static Page *page(uint64_t tab) { for (Page *p = g_pages; p; p = p->next) if (p->tab == tab) return p; return NULL; }

static void wake(void) {
    if (g_waking || !g_hub) return;
    g_waking = PostMessageW(g_hub, WM_NEWS, 0, 0);
}
static void say(Text t) { if (tell(&g_news, t)) wake(); }
static void changed(Page *p) { if (!p->dirty) p->dirty = ++g_turn; wake(); }
static void soon(void) { SetTimer(g_hub, T_TICK, 200, NULL); }

static void answer(uint64_t tab, uint64_t ask, bool ok, const char *value) {
    Text t = {0};
    putf(&t, "{\"tab\":%llu,\"ask\":%llu,\"ok\":%s,\"value\":", (unsigned long long)tab, (unsigned long long)ask, ok ? "true" : "false");
    put_json(&t, value);
    put(&t, "}", 1);
    say(t);
}

static void fail(Page *p, const char *url, int code, const char *why) {
    char *was = p->failed;
    p->failed = copy(url ? url : "", url ? strlen(url) : 0);
    free(was);
    p->code = code;
    p->why = why;
    p->loading = false;
    changed(p);
}

// ---- what WebView2 calls back

typedef struct Ear Ear;
// Every handler of WebView2 has one method with one or two arguments that each fit a register.
typedef void (*Heard)(Ear *e, void *a, void *b);
typedef void (*Said)(Page *p, Ear *e, bool ok, const char *json);
typedef struct EarVtbl {
    HRESULT(STDMETHODCALLTYPE *QueryInterface)(Ear *, REFIID, void **);
    ULONG(STDMETHODCALLTYPE *AddRef)(Ear *);
    ULONG(STDMETHODCALLTYPE *Release)(Ear *);
    HRESULT(STDMETHODCALLTYPE *Invoke)(Ear *, void *, void *);
} EarVtbl;
struct Ear {
    const EarVtbl *v;
    LONG refs;
    const IID *iid;
    Heard heard;
    // A page may be gone by the time something is heard of it, so only its number is kept.
    uint64_t tab, ask;
    Said then, last;
    char *more;
};
static HRESULT STDMETHODCALLTYPE ear_query(Ear *e, REFIID iid, void **out) {
    if (!out) return E_POINTER;
    *out = IsEqualIID(iid, &IID_IUnknown) || IsEqualIID(iid, e->iid) ? e : NULL;
    if (!*out) return E_NOINTERFACE;
    InterlockedIncrement(&e->refs);
    return S_OK;
}
static ULONG STDMETHODCALLTYPE ear_add(Ear *e) { return (ULONG)InterlockedIncrement(&e->refs); }
static ULONG STDMETHODCALLTYPE ear_release(Ear *e) {
    LONG n = InterlockedDecrement(&e->refs);
    if (n == 0) { free(e->more); free(e); }
    return (ULONG)n;
}
static HRESULT STDMETHODCALLTYPE ear_invoke(Ear *e, void *a, void *b) { e->heard(e, a, b); return S_OK; }
static const EarVtbl ear_vtbl = {ear_query, ear_add, ear_release, ear_invoke};
static Ear *ear(const IID *iid, uint64_t tab, Heard heard) {
    Ear *e = calloc(1, sizeof *e);
    if (e) *e = (Ear){.v = &ear_vtbl, .refs = 1, .iid = iid, .heard = heard, .tab = tab};
    return e;
}
#define FAILED_IN(a) FAILED((HRESULT)(intptr_t)(a))
// Hears an event as long as the page lives.
#define HEAR(object, event, handler, heard) do { \
    Ear *e_ = ear(&IID_ICoreWebView2##handler, p->tab, heard); \
    EventRegistrationToken token_; \
    if (e_) { (void)(object)->lpVtbl->add_##event(object, (ICoreWebView2##handler *)(void *)e_, &token_); ear_release(e_); } \
} while (0)

static void cdp_heard(Ear *e, void *a, void *b) {
    char *json = narrow(b);
#ifdef PAGES_CHECK
    if (FAILED_IN(a)) printf("     the inspector refused: %s\n", json ? json : "");
#endif
    // The answer may name the page's own thoughts of itself, which are no news without a page.
    Page *p = page(e->tab);
    if (e->then) e->then(p, e, !FAILED_IN(a), json ? json : "");
    free(json);
}
// Asks the page's inspector, whose answer is JSON. `more` is taken over; it and `last` are for `then`.
static bool cdp_on(Page *p, const wchar_t *method, Text args, Said then, uint64_t ask, char *more, Said last) {
    Ear *e = ear(&IID_ICoreWebView2CallDevToolsProtocolMethodCompletedHandler, p->tab, cdp_heard);
    wchar_t *params = args.s ? wide(args.s, args.n) : wide("{}", 2);
    bool ok = false;
    if (e) { e->then = then; e->last = last; e->ask = ask; e->more = more; } else free(more);
    if (e && params && p->view) ok = SUCCEEDED(ICoreWebView2_CallDevToolsProtocolMethod(p->view, method, params, (ICoreWebView2CallDevToolsProtocolMethodCompletedHandler *)(void *)e));
    if (e) ear_release(e);
    free(params);
    free(args.s);
    return ok;
}
static bool cdp(Page *p, const wchar_t *method, Text args, Said then, uint64_t ask, char *more) { return cdp_on(p, method, args, then, ask, more, NULL); }
static Text args(const char *s) { Text t = {0}; put(&t, s, strlen(s)); return t; }

static bool scheme_is(const char *url, const char *scheme) { size_t n = strlen(scheme); return !_strnicmp(url, scheme, n) && url[n] == ':'; }
// A web address, and for a frame inside a page also what a page makes up itself.
static bool may_open(const char *url, bool main) {
    if (scheme_is(url, "http") || scheme_is(url, "https")) { const char *at = strchr(url, ':') + 1; return at[0] == '/' && at[1] == '/' && at[2] && !strchr("/?#", at[2]); }
    if (!strcmp(url, "about:blank")) return true;
    return !main && (scheme_is(url, "about") || scheme_is(url, "data") || scheme_is(url, "blob"));
}
static void refuse(Page *p, const char *what, size_t n) {
    char *name = copy(what, n);
    Text t = {0};
    putf(&t, "{\"tab\":%llu,\"refused\":", (unsigned long long)p->tab);
    put_json(&t, name);
    put(&t, "}", 1);
    free(name);
    say(t);
}

// ---- the window and the places in it

static HWND window(void) { return IsWindow(g_main) ? g_main : (g_main = t3_win_window()); }
static double density(void) { UINT dpi = GetDpiForWindow(window()); return dpi ? dpi / 96.0 : 1.0; }

// Puts a page into its place: all of it, or for a chosen size as much as that needs, made smaller
// when it does not fit. The page counts in the points it was laid out for either way. Out of the
// user's sight it lies beside the window's content, where it runs but nothing of it can be seen.
static void fit(Page *p) {
    if (!p->holder) return;
    double one = density(), x = p->x, y = p->y, w = p->w, h = p->h, zoom = p->zoom;
    if (p->staged != 0.0) {
        RECT all;
        GetClientRect(window(), &all);
        x = y = 0.0;
        w = p->wide >= 1.0 ? p->wide : fmax(320.0, all.right / one);
        h = p->wide >= 1.0 ? p->high : fmax(240.0, all.bottom / one);
    } else if (p->wide >= 1.0 && p->high >= 1.0) {
        double part = fmin(1.0, fmin(w / p->wide, h / p->high)), to = fmax(1.0, floor(p->wide * part));
        // The page counts whole points: a little narrower, until its height comes out as chosen.
        for (int i = 0; i < 16 && to - i > 1.0; i++) {
            double high = ceil(p->high * (to - i) / p->wide);
            if (high <= h && floor(high * p->wide / (to - i)) == p->high) { to -= i; break; }
        }
        x = floor(x + (w - to) / 2.0);
        w = to;
        h = fmax(1.0, fmin(h, ceil(p->high * w / p->wide)));
    }
    int left = (int)lround(x * one), top = (int)lround(y * one), right = (int)lround((x + w) * one), bottom = (int)lround((y + h) * one);
    if (p->wide >= 1.0 && p->high >= 1.0) zoom *= (right - left) / one / p->wide;
    if (p->staged != 0.0) { left -= right + 16; right = left + (int)lround(w * one); }
    p->scale = zoom;
    SetWindowPos(p->holder, HWND_TOP, left, top, right - left, bottom - top, SWP_NOACTIVATE);
    if (p->frame) ICoreWebView2Controller_SetBoundsAndZoomFactor(p->frame, ((RECT){0, 0, right - left, bottom - top}), zoom);
}
static void rest(Page *p) {
    bool on = p->shown || p->staged != 0.0;
    if (on) fit(p);
    ShowWindow(p->holder, on ? SW_SHOWNA : SW_HIDE);
    if (p->frame) ICoreWebView2Controller_put_IsVisible(p->frame, on);
}
// A page nobody looks at is asleep. For an agent it is woken, and put back to sleep half a minute
// after the last use.
static void stage(Page *p) {
    p->helped = now_s();
    if (p->shown) return;
    bool on = p->staged != 0.0;
    p->staged = now_s() + STAGE_S;
    if (!on) rest(p);
    soon();
}

static void to_app(void) { if (window() && GetForegroundWindow() == window()) SetFocus(window()); }

// The size of the window's content, as it was last.
static int g_wide, g_high;
static LRESULT CALLBACK main_proc(HWND win, UINT msg, WPARAM w, LPARAM l) {
    if (msg == WM_ACTIVATE && LOWORD(w) == WA_INACTIVE) { g_left = 0; for (Page *p = g_pages; p; p = p->next) if (p->keys) g_left = p->tab; }
    if (msg == WM_LBUTTONDOWN || msg == WM_RBUTTONDOWN) for (Page *p = g_pages; p; p = p->next) if (p->keys) SetFocus(win);
    LRESULT out = CallWindowProcW(g_main_proc, win, msg, w, l);
    if (msg == WM_ACTIVATE && LOWORD(w) != WA_INACTIVE) {
        Page *p = page(g_left);
        g_left = 0;
        if (p && p->shown && p->frame && LOWORD(w) == WA_ACTIVE) { p->give = true; ICoreWebView2Controller_MoveFocus(p->frame, COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC); }
    }
    if (msg == WM_SIZE && w != SIZE_MINIMIZED) {
        double one = density();
        // Until the app lays out anew, a page keeps to the right edge and its height follows.
        for (Page *p = g_pages; p; p = p->next) if (p->shown && g_wide) {
            p->x += (float)((LOWORD(l) - g_wide) / one);
            if (p->wide < 1.0) p->h = (float)fmax(1.0, p->h + (HIWORD(l) - g_high) / one);
            fit(p);
        }
        g_wide = LOWORD(l);
        g_high = HIWORD(l);
    }
    if (msg == WM_DPICHANGED) for (Page *p = g_pages; p; p = p->next) if (p->shown || p->staged != 0.0) fit(p);
    if (msg == WM_MOVE || msg == WM_DPICHANGED) for (Page *p = g_pages; p; p = p->next) if (p->frame) ICoreWebView2Controller_NotifyParentWindowPositionChanged(p->frame);
    return out;
}

// ---- dialogs

static void box_end(Page *p) {
    Box *b = p->box;
    p->box = NULL;
    if (!b) return;
    // Its thread sees this when the dialog is not there yet.
    InterlockedExchange(&b->gone, 1);
    if (b->dlg) PostMessageW(b->dlg, WM_CLOSE, 0, 0);
}

// Answers what the page waits for.
static void settle(Page *p, bool yes, const char *text) {
    if (!p->asks) return;
    ICoreWebView2ScriptDialogOpeningEventArgs *asks = p->asks;
    ICoreWebView2Deferral *waits = p->waits;
    p->asks = NULL;
    p->waits = NULL;
    box_end(p);
    if (yes) {
        if (!strcmp(p->asking, "prompt")) {
            const char *said = text ? text : p->suggested ? p->suggested : "";
            wchar_t *w = wide(said, strlen(said));
            if (w) ICoreWebView2ScriptDialogOpeningEventArgs_put_ResultText(asks, w);
            free(w);
        }
        ICoreWebView2ScriptDialogOpeningEventArgs_Accept(asks);
    }
    p->asking = NULL;
    free(p->asked);
    free(p->suggested);
    p->asked = p->suggested = NULL;
    ICoreWebView2Deferral_Complete(waits);
    ICoreWebView2Deferral_Release(waits);
    ICoreWebView2ScriptDialogOpeningEventArgs_Release(asks);
    changed(p);
}

static INT_PTR CALLBACK box_proc(HWND dlg, UINT msg, WPARAM w, LPARAM l) {
    Box *b = (Box *)GetWindowLongPtrW(dlg, DWLP_USER);
    if (msg == WM_INITDIALOG) {
        b = (Box *)l;
        SetWindowLongPtrW(dlg, DWLP_USER, l);
        SetWindowTextW(dlg, b->title);
        UINT dpi = GetDpiForWindow(b->owner);
        int u = dpi ? (int)dpi : 96;
#define PX(n) MulDiv(n, u, 96)
        NONCLIENTMETRICSW m = {.cbSize = sizeof m};
        SystemParametersInfoForDpi(SPI_GETNONCLIENTMETRICS, sizeof m, &m, 0, (UINT)u);
        HFONT font = CreateFontIndirectW(&m.lfMessageFont);
        RECT r = {0, 0, PX(380), 0};
        HDC dc = GetDC(dlg);
        HGDIOBJ was = SelectObject(dc, font);
        DrawTextW(dc, b->text, -1, &r, DT_CALCRECT | DT_WORDBREAK | DT_NOPREFIX | DT_EDITCONTROL);
        SelectObject(dc, was);
        ReleaseDC(dlg, dc);
        int pad = PX(18), wide = PX(380), high = min(r.bottom, PX(420)), row = pad + high + pad;
        HINSTANCE me = GetModuleHandleW(NULL);
        HWND text = CreateWindowExW(0, L"STATIC", b->text, WS_CHILD | WS_VISIBLE | SS_NOPREFIX | SS_EDITCONTROL, pad, pad, wide, high, dlg, NULL, me, NULL);
        SendMessageW(text, WM_SETFONT, (WPARAM)font, 0);
        if (b->asks) {
            b->field = CreateWindowExW(WS_EX_CLIENTEDGE, L"EDIT", b->suggest, WS_CHILD | WS_VISIBLE | WS_TABSTOP | ES_AUTOHSCROLL, pad, row, wide, PX(26), dlg, (HMENU)(INT_PTR)10, me, NULL);
            SendMessageW(b->field, WM_SETFONT, (WPARAM)font, 0);
            row += PX(26) + pad;
        }
        int x = pad + wide;
        if (b->can_cancel) x -= PX(88);
        HWND ok = CreateWindowExW(0, L"BUTTON", L"OK", WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON, x - PX(80), row, PX(80), PX(28), dlg, (HMENU)IDOK, me, NULL);
        SendMessageW(ok, WM_SETFONT, (WPARAM)font, 0);
        if (b->can_cancel) SendMessageW(CreateWindowExW(0, L"BUTTON", L"Cancel", WS_CHILD | WS_VISIBLE | WS_TABSTOP, x + PX(8), row, PX(80), PX(28), dlg, (HMENU)IDCANCEL, me, NULL), WM_SETFONT, (WPARAM)font, 0);
        RECT all = {0, 0, wide + 2 * pad, row + PX(28) + pad}, over;
        AdjustWindowRectExForDpi(&all, (DWORD)GetWindowLongPtrW(dlg, GWL_STYLE), FALSE, (DWORD)GetWindowLongPtrW(dlg, GWL_EXSTYLE), (UINT)u);
        GetWindowRect(b->owner, &over);
        int aw = all.right - all.left, ah = all.bottom - all.top;
        SetWindowPos(dlg, NULL, (over.left + over.right - aw) / 2, max(over.top, (over.top + over.bottom - ah) / 3), aw, ah, SWP_NOZORDER);
        b->dlg = dlg;
        if (b->gone) PostMessageW(dlg, WM_CLOSE, 0, 0);
        SetFocus(b->field ? b->field : ok);
        if (b->field) SendMessageW(b->field, EM_SETSEL, 0, -1);
        return FALSE;
#undef PX
    }
    if (msg == WM_CLOSE) { EndDialog(dlg, 0); return TRUE; }
    if (msg == WM_DESTROY) { HGDIOBJ font = (HGDIOBJ)SendMessageW(GetDlgItem(dlg, IDOK), WM_GETFONT, 0, 0); if (font) DeleteObject(font); return FALSE; }
    if (msg != WM_COMMAND || (LOWORD(w) != IDOK && LOWORD(w) != IDCANCEL)) return FALSE;
    b->yes = LOWORD(w) == IDOK;
    if (b->yes && b->field) {
        int n = GetWindowTextLengthW(b->field);
        wchar_t *said = calloc((size_t)n + 1, sizeof *said);
        if (said) { GetWindowTextW(b->field, said, n + 1); free(b->suggest); b->suggest = said; }
    }
    EndDialog(dlg, 1);
    return TRUE;
}
static DWORD WINAPI box_thread(void *what) {
    Box *b = what;
    SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    // No control is in the template, since their places depend on the text.
    struct { DLGTEMPLATE t; WORD none[4]; } form = {.t = {.style = WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME}};
    DialogBoxIndirectParamW(GetModuleHandleW(NULL), &form.t, b->owner, box_proc, (LPARAM)b);
    b->dlg = NULL;
    PostMessageW(g_hub, WM_BOX, 0, (LPARAM)b);
    return 0;
}
static void box_done(Box *b) {
    Page *p = page(b->tab);
    if (p && p->box == b) {
        p->box = NULL;
        char *said = b->asks ? narrow(b->suggest) : NULL;
        settle(p, b->yes, said);
        free(said);
    }
    free(b->title);
    free(b->text);
    free(b->suggest);
    free(b);
}

static char *cut(const wchar_t *s, size_t most) {
    char *out = narrow(s);
    if (out && strlen(out) > most) { while (most && ((unsigned char)out[most] & 0xc0) == 0x80) most--; out[most] = 0; }
    return out;
}

// Asks the user when they see the page, and an agent that is at work in it; whoever answers first.
static void heard_dialog(Ear *e, void *a, void *b) {
    (void)a;
    ICoreWebView2ScriptDialogOpeningEventArgs *asks = b;
    Page *p = page(e->tab);
    COREWEBVIEW2_SCRIPT_DIALOG_KIND kind = COREWEBVIEW2_SCRIPT_DIALOG_KIND_ALERT;
    ICoreWebView2ScriptDialogOpeningEventArgs_get_Kind(asks, &kind);
    // As on the Mac, a page cannot keep anyone from leaving it.
    if (kind == COREWEBVIEW2_SCRIPT_DIALOG_KIND_BEFOREUNLOAD) { ICoreWebView2ScriptDialogOpeningEventArgs_Accept(asks); return; }
    if (!p || p->asks) return;
    bool seen = !t3_shell_is_quiet() && p->shown, helped = p->helped != 0.0 && now_s() - p->helped < HELPED_S;
    if ((!seen && !helped) || FAILED(ICoreWebView2ScriptDialogOpeningEventArgs_GetDeferral(asks, &p->waits))) return;
    ICoreWebView2ScriptDialogOpeningEventArgs_AddRef(asks);
    p->asks = asks;
    p->asking = kind == COREWEBVIEW2_SCRIPT_DIALOG_KIND_ALERT ? "alert" : kind == COREWEBVIEW2_SCRIPT_DIALOG_KIND_CONFIRM ? "confirm" : "prompt";
    p->asked_at = now_s();
    LPWSTR text = NULL, suggest = NULL, from = NULL;
    ICoreWebView2ScriptDialogOpeningEventArgs_get_Message(asks, &text);
    ICoreWebView2ScriptDialogOpeningEventArgs_get_DefaultText(asks, &suggest);
    ICoreWebView2ScriptDialogOpeningEventArgs_get_Uri(asks, &from);
    p->asked = cut(text, 2000);
    p->suggested = cut(suggest, 2000);
    changed(p);
    soon();
    Box *box = seen ? calloc(1, sizeof *box) : NULL;
    if (box) {
        const wchar_t *host = from ? wcsstr(from, L"://") : NULL;
        host = host ? host + 3 : L"";
        wchar_t title[128];
        int n = (int)wcscspn(host, L"/?#");
        _snwprintf(title, 127, n ? L"%.*ls says" : L"This page says", min(n, 100), host);
        title[127] = 0;
        *box = (Box){.tab = p->tab, .owner = window(), .title = _wcsdup(title), .text = wide(p->asked, strlen(p->asked)), .suggest = wide(p->suggested, strlen(p->suggested)),
                     .can_cancel = kind != COREWEBVIEW2_SCRIPT_DIALOG_KIND_ALERT, .asks = kind == COREWEBVIEW2_SCRIPT_DIALOG_KIND_PROMPT};
        HANDLE t = CreateThread(NULL, 0, box_thread, box, 0, NULL);
        if (t) { CloseHandle(t); p->box = box; } else { free(box->title); free(box->text); free(box->suggest); free(box); }
    }
    CoTaskMemFree(text);
    CoTaskMemFree(suggest);
    CoTaskMemFree(from);
}

// ---- file pickers

// While an agent works, a picker does not come up but is told here.
static void catch_pickers(Page *p, bool on) {
    if (p->catches == on) return;
    p->catches = on;
    cdp(p, L"Page.setInterceptFileChooserDialog", args(on ? "{\"enabled\":true}" : "{\"enabled\":false}"), NULL, 0, NULL);
}
static void acts(Page *p) { p->pressed = now_s(); catch_pickers(p, true); soon(); }

// Gives files, a JSON list, to the waiting picker, or closes it without any.
static void choose(Page *p, const char *files) {
    if (!p->pick) return;
    if (files && strcmp(files, "[]")) {
        Text t = {0};
        putf(&t, "{\"backendNodeId\":%lld,\"files\":", (long long)p->pick);
        put(&t, files, strlen(files));
        put(&t, "}", 1);
        cdp(p, L"DOM.setFileInputFiles", t, NULL, 0, NULL);
    }
    p->pick = 0;
    free(p->kinds);
    p->kinds = NULL;
    changed(p);
}
static void got_kinds(Page *p, Ear *e, bool ok, const char *json) {
    if (!p || !ok || p->pick != (int64_t)e->ask) return;
    const char *list = at(json, "node.attributes", NULL);
    if (!list || *list != '[') return;
    // Names and values take turns.
    for (const char *q = blank(list + 1); *q == '"';) {
        const char *over = past(q);
        bool mine = over - q == 8 && !memcmp(q, "\"accept\"", 8);
        q = blank(over);
        if (*q == ',') q = blank(q + 1);
        if (mine) { free(p->kinds); p->kinds = unquoted(q); if (p->kinds && strlen(p->kinds) > 500) p->kinds[500] = 0; changed(p); return; }
        q = blank(past(q));
        if (*q == ',') q = blank(q + 1);
    }
}
static void heard_picker(Ear *e, void *a, void *b) {
    (void)a;
    Page *p = page(e->tab);
    LPWSTR said = NULL;
    if (!p || FAILED(ICoreWebView2DevToolsProtocolEventReceivedEventArgs_get_ParameterObjectAsJson((ICoreWebView2DevToolsProtocolEventReceivedEventArgs *)b, &said))) return;
    char *json = narrow(said), *mode = words(json, "mode"), *chosen = p->chosen;
    CoTaskMemFree(said);
    p->chosen = NULL;
    choose(p, NULL);
    p->pick = (int64_t)number(json, "backendNodeId", 0.0);
    p->many = mode && !strcmp(mode, "selectMultiple");
    p->picked_at = now_s();
    if (p->pick && chosen && now_s() - p->chosen_at < PRESSED_S) choose(p, p->chosen_n > 1 && !p->many ? NULL : chosen);
    else if (p->pick) {
        Text t = {0};
        putf(&t, "{\"backendNodeId\":%lld}", (long long)p->pick);
        cdp(p, L"DOM.describeNode", t, got_kinds, (uint64_t)p->pick, NULL);
        changed(p);
        soon();
    }
    free(chosen);
    free(json);
    free(mode);
}

// ---- what a page does

static void heard_start(Ear *e, void *a, void *b) {
    (void)a;
    ICoreWebView2NavigationStartingEventArgs *what = b;
    Page *p = page(e->tab);
    LPWSTR to = NULL;
    ICoreWebView2NavigationStartingEventArgs_get_Uri(what, &to);
    char *url = narrow(to);
    CoTaskMemFree(to);
    UINT64 nav = 0;
    ICoreWebView2NavigationStartingEventArgs_get_NavigationId(what, &nav);
    if (!p || !url || !may_open(url, true)) {
        ICoreWebView2NavigationStartingEventArgs_put_Cancel(what, TRUE);
        if (p && url) refuse(p, url, strcspn(url, ":"));
    } else {
        p->nav = nav;
        free(p->going);
        p->going = url;
        url = NULL;
        free(p->failed);
        free(p->net);
        p->failed = p->net = NULL;
        p->why = NULL;
        p->code = 0;
        p->loading = true;
        p->progress = 10;
        changed(p);
    }
    free(url);
}
static void heard_frame_start(Ear *e, void *a, void *b) {
    (void)e; (void)a;
    LPWSTR to = NULL;
    ICoreWebView2NavigationStartingEventArgs_get_Uri((ICoreWebView2NavigationStartingEventArgs *)b, &to);
    char *url = narrow(to);
    CoTaskMemFree(to);
    if (!url || (!may_open(url, false) && *url)) ICoreWebView2NavigationStartingEventArgs_put_Cancel((ICoreWebView2NavigationStartingEventArgs *)b, TRUE);
    free(url);
}
static void heard_content(Ear *e, void *a, void *b) { (void)a; (void)b; Page *p = page(e->tab); if (p) { p->progress = 50; changed(p); } }
static void heard_dom(Ear *e, void *a, void *b) { (void)a; (void)b; Page *p = page(e->tab); if (p) { p->progress = 80; changed(p); } }
static void heard_change(Ear *e, void *a, void *b) { (void)a; (void)b; Page *p = page(e->tab); if (p) changed(p); }

// The Mac's numbers for these, which `load_error` puts into words, or our own words.
static int code_of(COREWEBVIEW2_WEB_ERROR_STATUS s, const char **why) {
    *why = "";
    switch (s) {
        case COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_EXPIRED: return -1201;
        case COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_COMMON_NAME_IS_INCORRECT:
        case COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_REVOKED:
        case COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_IS_INVALID: return -1202;
        case COREWEBVIEW2_WEB_ERROR_STATUS_CLIENT_CERTIFICATE_CONTAINS_ERRORS: *why = "The site asks for a certificate"; return -1205;
        case COREWEBVIEW2_WEB_ERROR_STATUS_SERVER_UNREACHABLE: *why = "The server cannot be reached"; return -1;
        case COREWEBVIEW2_WEB_ERROR_STATUS_TIMEOUT: return -1001;
        case COREWEBVIEW2_WEB_ERROR_STATUS_ERROR_HTTP_INVALID_SERVER_RESPONSE: *why = "The server's answer makes no sense"; return -1011;
        case COREWEBVIEW2_WEB_ERROR_STATUS_CONNECTION_ABORTED:
        case COREWEBVIEW2_WEB_ERROR_STATUS_CONNECTION_RESET: return -1005;
        case COREWEBVIEW2_WEB_ERROR_STATUS_DISCONNECTED: return -1009;
        case COREWEBVIEW2_WEB_ERROR_STATUS_CANNOT_CONNECT: return -1004;
        case COREWEBVIEW2_WEB_ERROR_STATUS_HOST_NAME_NOT_RESOLVED: return -1003;
        case COREWEBVIEW2_WEB_ERROR_STATUS_REDIRECT_FAILED: return -1007;
        default: return -1;
    }
}
// WebView2 calls many failures unknown, a refused connection among them. The inspector has their names, which
// may come before or after.
static int net_code(const char *name) {
    static const struct { const char *name; int code; } known[] = {{"REFUSED", -1004}, {"TIMED_OUT", -1001}, {"NAME_NOT_RESOLVED", -1003}, {"INTERNET_DISCONNECTED", -1009}, {"CONNECTION_RESET", -1005}, {"CONNECTION_CLOSED", -1005}, {"EMPTY_RESPONSE", -1005}, {"_SSL_", -1200}, {"_CERT_", -1202}, {"TOO_MANY_REDIRECTS", -1007}};
    for (size_t i = 0; name && i < sizeof known / sizeof *known; i++) if (strstr(name, known[i].name)) return known[i].code;
    return -1;
}
static void heard_net(Ear *e, void *a, void *b) {
    (void)a;
    Page *p = page(e->tab);
    LPWSTR said = NULL;
    if (!p || FAILED(ICoreWebView2DevToolsProtocolEventReceivedEventArgs_get_ParameterObjectAsJson((ICoreWebView2DevToolsProtocolEventReceivedEventArgs *)b, &said))) return;
    char *json = narrow(said), *type = words(json, "type");
    CoTaskMemFree(said);
    if (type && !strcmp(type, "Document")) {
        free(p->net);
        p->net = words(json, "errorText");
        if (p->failed && p->code == -1) {
            p->code = net_code(p->net);
            // Given up on purpose, which is no failure.
            if (p->net && !strcmp(p->net, "net::ERR_ABORTED")) { free(p->failed); p->failed = NULL; p->code = 0; }
            changed(p);
        }
    }
    free(type);
    free(json);
}
static void heard_end(Ear *e, void *a, void *b) {
    (void)a;
    ICoreWebView2NavigationCompletedEventArgs *what = b;
    Page *p = page(e->tab);
    UINT64 nav = 0;
    BOOL ok = FALSE;
    COREWEBVIEW2_WEB_ERROR_STATUS status = COREWEBVIEW2_WEB_ERROR_STATUS_UNKNOWN;
    ICoreWebView2NavigationCompletedEventArgs_get_NavigationId(what, &nav);
    ICoreWebView2NavigationCompletedEventArgs_get_IsSuccess(what, &ok);
    ICoreWebView2NavigationCompletedEventArgs_get_WebErrorStatus(what, &status);
#ifdef PAGES_CHECK
    printf("     navigation %llu ends: ok %d, status %d\n", (unsigned long long)nav, ok, status);
#endif
    // Refused above, or a newer page is on its way.
    if (!p || nav != p->nav) return;
    p->loading = false;
    p->progress = 100;
    // Stopped by the user, or it became a download. A server's 404 is a page like any other.
    if (ok || nav == p->skip || status == COREWEBVIEW2_WEB_ERROR_STATUS_OPERATION_CANCELED || (p->net && !strcmp(p->net, "net::ERR_ABORTED"))) { changed(p); return; }
    const char *why;
    int code = code_of(status, &why);
    if (code == -1) code = net_code(p->net);
    fail(p, p->going, code, why);
}
static void heard_popup(Ear *e, void *a, void *b) {
    (void)a;
    ICoreWebView2NewWindowRequestedEventArgs *what = b;
    ICoreWebView2NewWindowRequestedEventArgs_put_Handled(what, TRUE);
    BOOL user = FALSE;
    LPWSTR to = NULL;
    ICoreWebView2NewWindowRequestedEventArgs_get_IsUserInitiated(what, &user);
    ICoreWebView2NewWindowRequestedEventArgs_get_Uri(what, &to);
    char *url = narrow(to);
    CoTaskMemFree(to);
    // A new window becomes a tab, and only after a click in the page.
    if (user && url && may_open(url, true) && page(e->tab)) {
        Text t = {0};
        putf(&t, "{\"tab\":%llu,\"popup\":", (unsigned long long)e->tab);
        put_json(&t, url);
        put(&t, "}", 1);
        say(t);
    }
    free(url);
}
static void heard_permission(Ear *e, void *a, void *b) { (void)e; (void)a; ICoreWebView2PermissionRequestedEventArgs_put_State((ICoreWebView2PermissionRequestedEventArgs *)b, COREWEBVIEW2_PERMISSION_STATE_DENY); }
static void heard_login(Ear *e, void *a, void *b) { (void)e; (void)a; ICoreWebView2BasicAuthenticationRequestedEventArgs_put_Cancel((ICoreWebView2BasicAuthenticationRequestedEventArgs *)b, TRUE); }
static void heard_download(Ear *e, void *a, void *b) {
    (void)a;
    ICoreWebView2DownloadStartingEventArgs_put_Cancel((ICoreWebView2DownloadStartingEventArgs *)b, TRUE);
    ICoreWebView2DownloadStartingEventArgs_put_Handled((ICoreWebView2DownloadStartingEventArgs *)b, TRUE);
    Page *p = page(e->tab);
    if (!p) return;
    if (p->loading || p->failed) { p->skip = p->nav; p->loading = false; free(p->failed); p->failed = NULL; p->code = 0; }
    refuse(p, "download", 8);
    changed(p);
}
static void heard_scheme(Ear *e, void *a, void *b) {
    (void)a;
    ICoreWebView2LaunchingExternalUriSchemeEventArgs *what = b;
    ICoreWebView2LaunchingExternalUriSchemeEventArgs_put_Cancel(what, TRUE);
    LPWSTR to = NULL;
    ICoreWebView2LaunchingExternalUriSchemeEventArgs_get_Uri(what, &to);
    char *url = narrow(to);
    CoTaskMemFree(to);
    Page *p = page(e->tab);
    if (p && url) refuse(p, url, strcspn(url, ":"));
    free(url);
}
static void let_go(Page *p);
static void heard_crash(Ear *e, void *a, void *b) {
    (void)a;
    Page *p = page(e->tab);
    COREWEBVIEW2_PROCESS_FAILED_KIND kind = COREWEBVIEW2_PROCESS_FAILED_KIND_UNKNOWN_PROCESS_EXITED;
    ICoreWebView2ProcessFailedEventArgs_get_ProcessFailedKind((ICoreWebView2ProcessFailedEventArgs *)b, &kind);
    if (!p || (kind != COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED && kind != COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED)) return;
    LPWSTR at = NULL;
    ICoreWebView2_get_Source(p->view, &at);
    char *url = narrow(at);
    CoTaskMemFree(at);
    settle(p, false, NULL);
    choose(p, NULL);
    // Without its browser the view is dead for good; the next address gets a new one.
    if (kind == COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED) {
        let_go(p);
        if (g_env) { ICoreWebView2Environment_Release(g_env); g_env = NULL; }
    }
    fail(p, url, CRASHED, "");
    free(url);
}

// ---- the keys

static void heard_focus(Ear *e, void *a, void *b) {
    (void)a; (void)b;
    Page *p = page(e->tab);
    if (!p) return;
    // Only the user's press or the app may give a page the keys, or what the user types elsewhere would
    // end up in a page an agent uses.
    bool user = (GetAsyncKeyState(VK_LBUTTON) | GetAsyncKeyState(VK_RBUTTON) | GetAsyncKeyState(VK_MBUTTON)) & 0x8001;
    bool mine = p->give || (p->shown && user);
    p->give = false;
    if (!mine) { SetFocus(window()); return; }
    p->keys = true;
    wake();
}
static void heard_blur(Ear *e, void *a, void *b) { (void)a; (void)b; Page *p = page(e->tab); if (p) { p->keys = false; wake(); } }

// A Ctrl chord that is not for editing goes to the app, whose shortcuts the page would otherwise swallow.
static void heard_key(Ear *e, void *a, void *b) {
    (void)a;
    ICoreWebView2AcceleratorKeyPressedEventArgs *what = b;
    COREWEBVIEW2_KEY_EVENT_KIND kind = COREWEBVIEW2_KEY_EVENT_KIND_KEY_UP;
    UINT key = 0;
    ICoreWebView2AcceleratorKeyPressedEventArgs_get_KeyEventKind(what, &kind);
    ICoreWebView2AcceleratorKeyPressedEventArgs_get_VirtualKey(what, &key);
    if (kind != COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN && kind != COREWEBVIEW2_KEY_EVENT_KIND_SYSTEM_KEY_DOWN) return;
    bool ctrl = GetKeyState(VK_CONTROL) < 0, shift = GetKeyState(VK_SHIFT) < 0, alt = GetKeyState(VK_MENU) < 0;
    if (!ctrl || (alt && GetKeyState(VK_RMENU) < 0) || !page(e->tab)) return;
    UINT c = (key >= 'A' && key <= 'Z') ? key + 32 : (key >= '0' && key <= '9') ? key : MapVirtualKeyW(key, MAPVK_VK_TO_CHAR) & 0xffff;
    if (c >= 'A' && c <= 'Z') c += 32;
    if (c <= ' ' || c >= 0x7f || (!alt && c < 0x80 && strchr("cxvazy", (int)c))) return;
    ICoreWebView2AcceleratorKeyPressedEventArgs_put_Handled(what, TRUE);
    COREWEBVIEW2_PHYSICAL_KEY_STATUS how = {0};
    ICoreWebView2AcceleratorKeyPressedEventArgs_get_PhysicalKeyStatus(what, &how);
    PostMessageW(g_hub, WM_CHORD, MOD_CMD | (shift ? MOD_SHIFT_KEY : 0) | (alt ? MOD_OPT : 0) | (how.WasKeyDown ? MOD_REPEAT : 0), (LPARAM)c);
}

// ---- opening and closing

static void let_go(Page *p) {
    if (p->view) ICoreWebView2_Release(p->view);
    p->view = NULL;
    if (p->frame) { ICoreWebView2Controller *frame = p->frame; p->frame = NULL; ICoreWebView2Controller_Close(frame); ICoreWebView2Controller_Release(frame); }
    p->keys = p->catches = false;
}
static void film_end(Page *p, uint64_t ask, bool now);
static void drop(Page *p) {
    settle(p, false, NULL);
    choose(p, NULL);
    film_end(p, 0, true);
    // Hidden windows must not keep the keys.
    if (p->keys) SetFocus(window());
    let_go(p);
    if (p->holder) { HWND holder = p->holder; p->holder = NULL; DestroyWindow(holder); }
    for (Page **q = &g_pages; *q; q = &(*q)->next) if (*q == p) { *q = p->next; break; }
    free(p->wanted);
    free(p->failed);
    free(p->net);
    free(p->going);
    free(p->chosen);
    free(p);
}

static void put_look(Page *p) {
    cdp(p, L"Emulation.setEmulatedMedia", args(p->look == 0 ? "{\"features\":[]}" : p->look == 1 ? "{\"features\":[{\"name\":\"prefers-color-scheme\",\"value\":\"light\"}]}" : "{\"features\":[{\"name\":\"prefers-color-scheme\",\"value\":\"dark\"}]}"), NULL, 0, NULL);
}
static void go(Page *p) {
    if (!p->wanted || !p->view) return;
    wchar_t *to = wide(p->wanted, strlen(p->wanted));
    if (!to || FAILED(ICoreWebView2_Navigate(p->view, to))) fail(p, p->wanted, -1, "The address could not be opened");
    free(to);
}
static void cleared(Ear *e, void *a, void *b) { (void)a; (void)b; Page *p = page(e->tab); if (p && p->clearing) drop(p); }
static void clear_with(Page *p) {
    ICoreWebView2_13 *view = NULL;
    ICoreWebView2Profile *profile = NULL;
    ICoreWebView2Profile2 *more = NULL;
    Ear *e = ear(&IID_ICoreWebView2ClearBrowsingDataCompletedHandler, p->tab, cleared);
    if (SUCCEEDED(ICoreWebView2_QueryInterface(p->view, &IID_ICoreWebView2_13, (void **)&view)) && SUCCEEDED(ICoreWebView2_13_get_Profile(view, &profile))
        && SUCCEEDED(ICoreWebView2Profile_QueryInterface(profile, &IID_ICoreWebView2Profile2, (void **)&more)) && e)
        ICoreWebView2Profile2_ClearBrowsingDataAll(more, (ICoreWebView2ClearBrowsingDataCompletedHandler *)(void *)e);
    if (e) ear_release(e);
    if (more) ICoreWebView2Profile2_Release(more);
    if (profile) ICoreWebView2Profile_Release(profile);
    if (view) ICoreWebView2_13_Release(view);
}

static void heard_drag(Ear *e, void *a, void *b);
static void begin(Page *p) {
    ICoreWebView2Settings *s = NULL;
    if (SUCCEEDED(ICoreWebView2_get_Settings(p->view, &s))) {
        ICoreWebView2Settings_put_IsWebMessageEnabled(s, FALSE);
        ICoreWebView2Settings_put_AreHostObjectsAllowed(s, FALSE);
        ICoreWebView2Settings_put_AreDefaultScriptDialogsEnabled(s, FALSE);
        ICoreWebView2Settings_put_IsStatusBarEnabled(s, FALSE);
        ICoreWebView2Settings_put_IsZoomControlEnabled(s, FALSE);
        ICoreWebView2Settings_put_IsBuiltInErrorPageEnabled(s, FALSE);
        ICoreWebView2Settings6 *more = NULL;
        if (SUCCEEDED(ICoreWebView2Settings_QueryInterface(s, &IID_ICoreWebView2Settings6, (void **)&more))) {
            ICoreWebView2Settings6_put_AreBrowserAcceleratorKeysEnabled(more, FALSE);
            ICoreWebView2Settings6_put_IsPasswordAutosaveEnabled(more, FALSE);
            ICoreWebView2Settings6_put_IsGeneralAutofillEnabled(more, FALSE);
            ICoreWebView2Settings6_Release(more);
        }
        ICoreWebView2Settings_Release(s);
    }
    HEAR(p->view, NavigationStarting, NavigationStartingEventHandler, heard_start);
    HEAR(p->view, FrameNavigationStarting, NavigationStartingEventHandler, heard_frame_start);
    HEAR(p->view, ContentLoading, ContentLoadingEventHandler, heard_content);
    HEAR(p->view, NavigationCompleted, NavigationCompletedEventHandler, heard_end);
    HEAR(p->view, SourceChanged, SourceChangedEventHandler, heard_change);
    HEAR(p->view, HistoryChanged, HistoryChangedEventHandler, heard_change);
    HEAR(p->view, DocumentTitleChanged, DocumentTitleChangedEventHandler, heard_change);
    HEAR(p->view, NewWindowRequested, NewWindowRequestedEventHandler, heard_popup);
    HEAR(p->view, PermissionRequested, PermissionRequestedEventHandler, heard_permission);
    HEAR(p->view, ScriptDialogOpening, ScriptDialogOpeningEventHandler, heard_dialog);
    HEAR(p->view, ProcessFailed, ProcessFailedEventHandler, heard_crash);
    HEAR(p->frame, GotFocus, FocusChangedEventHandler, heard_focus);
    HEAR(p->frame, LostFocus, FocusChangedEventHandler, heard_blur);
    HEAR(p->frame, AcceleratorKeyPressed, AcceleratorKeyPressedEventHandler, heard_key);
#define NEWER(n, event, handler, heard) do { \
        ICoreWebView2_##n *newer = NULL; \
        if (SUCCEEDED(ICoreWebView2_QueryInterface(p->view, &IID_ICoreWebView2_##n, (void **)&newer))) { HEAR(newer, event, handler, heard); ICoreWebView2_##n##_Release(newer); } \
    } while (0)
    NEWER(2, DOMContentLoaded, DOMContentLoadedEventHandler, heard_dom);
    NEWER(4, DownloadStarting, DownloadStartingEventHandler, heard_download);
    NEWER(10, BasicAuthenticationRequested, BasicAuthenticationRequestedEventHandler, heard_login);
    NEWER(18, LaunchingExternalUriScheme, LaunchingExternalUriSchemeEventHandler, heard_scheme);
#undef NEWER
    static const struct { const wchar_t *event; Heard heard; } said[] = {{L"Page.fileChooserOpened", heard_picker}, {L"Network.loadingFailed", heard_net}, {L"Input.dragIntercepted", heard_drag}};
    for (int i = 0; i < 3; i++) {
        ICoreWebView2DevToolsProtocolEventReceiver *from = NULL;
        if (FAILED(ICoreWebView2_GetDevToolsProtocolEventReceiver(p->view, said[i].event, &from))) continue;
        HEAR(from, DevToolsProtocolEventReceived, DevToolsProtocolEventReceivedEventHandler, said[i].heard);
        ICoreWebView2DevToolsProtocolEventReceiver_Release(from);
    }
    cdp(p, L"Page.enable", (Text){0}, NULL, 0, NULL);
    // Its bodies are of no use here.
    cdp(p, L"Network.enable", args("{\"maxTotalBufferSize\":0,\"maxResourceBufferSize\":0}"), NULL, 0, NULL);
    if (p->look) put_look(p);
    rest(p);
    if (p->clearing) clear_with(p); else go(p);
}
static void got_view(Ear *e, void *a, void *b) {
    Page *p = page(e->tab);
    ICoreWebView2Controller *frame = b;
    if (!p || p->frame) { if (frame) ICoreWebView2Controller_Close(frame); return; }
    if (FAILED_IN(a) || !frame || FAILED(ICoreWebView2Controller_get_CoreWebView2(frame, &p->view))) {
        if (p->clearing) { drop(p); return; }
        fail(p, p->wanted, -1, "The browser part of Windows did not start");
        return;
    }
    ICoreWebView2Controller_AddRef(frame);
    p->frame = frame;
    begin(p);
}
static void add_view(Page *p) {
    Ear *e = ear(&IID_ICoreWebView2CreateCoreWebView2ControllerCompletedHandler, p->tab, got_view);
    if (!e) return;
    ICoreWebView2CreateCoreWebView2ControllerCompletedHandler *then = (ICoreWebView2CreateCoreWebView2ControllerCompletedHandler *)(void *)e;
    ICoreWebView2Environment10 *env = NULL;
    ICoreWebView2ControllerOptions *how = NULL;
    HRESULT ok = E_FAIL;
    // Checks leave nothing behind.
    if (t3_shell_is_quiet() && SUCCEEDED(ICoreWebView2Environment_QueryInterface(g_env, &IID_ICoreWebView2Environment10, (void **)&env)) && SUCCEEDED(ICoreWebView2Environment10_CreateCoreWebView2ControllerOptions(env, &how))) {
        ICoreWebView2ControllerOptions_put_IsInPrivateModeEnabled(how, TRUE);
        ok = ICoreWebView2Environment10_CreateCoreWebView2ControllerWithOptions(env, p->holder, how, then);
    }
    if (FAILED(ok)) ok = ICoreWebView2Environment_CreateCoreWebView2Controller(g_env, p->holder, then);
    if (how) ICoreWebView2ControllerOptions_Release(how);
    if (env) ICoreWebView2Environment10_Release(env);
    if (FAILED(ok)) got_view(e, (void *)(intptr_t)ok, NULL);
    ear_release(e);
}
static void got_env(Ear *e, void *a, void *b) {
    (void)e;
    g_env_waits = false;
    if (!FAILED_IN(a) && b) { g_env = b; ICoreWebView2Environment_AddRef(g_env); }
    for (Page *p = g_pages, *next; p; p = next) {
        next = p->next;
        if (p->frame) continue;
        if (g_env) add_view(p);
        else if (p->clearing) drop(p);
        else fail(p, p->wanted, HRESULT_FROM_WIN32(ERROR_FILE_NOT_FOUND) == (HRESULT)(intptr_t)a ? NO_BROWSER : -1, "The browser part of Windows did not start");
    }
}

// Finds the runtime as Microsoft's loader does, which needs nothing else to be shipped: Edge's updater
// writes down where it is, for the machine or for the user.
static bool runtime_path(wchar_t *out, DWORD cap) {
    static const wchar_t key[] = L"SOFTWARE\\Microsoft\\EdgeUpdate\\ClientState\\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}";
#if defined(__aarch64__)
    static const wchar_t file[] = L"\\EBWebView\\arm64\\EmbeddedBrowserWebView.dll";
#else
    static const wchar_t file[] = L"\\EBWebView\\x64\\EmbeddedBrowserWebView.dll";
#endif
    HKEY roots[] = {HKEY_LOCAL_MACHINE, HKEY_CURRENT_USER};
    for (int i = 0; i < 2; i++) {
        DWORD size = (cap - (DWORD)(sizeof file / sizeof *file)) * sizeof *out;
        if (RegGetValueW(roots[i], key, L"EBWebView", RRF_RT_REG_SZ | RRF_SUBKEY_WOW6432KEY, NULL, out, &size) != ERROR_SUCCESS || !out[0]) continue;
        wcscat(out, file);
        if (GetFileAttributesW(out) != INVALID_FILE_ATTRIBUTES) return true;
    }
    return false;
}
static void start_env(void) {
    if (g_env_waits) return;
    typedef HRESULT(STDAPICALLTYPE *Create)(bool, int, PCWSTR, IUnknown *, IUnknown *);
    wchar_t path[MAX_PATH * 2];
    HMODULE lib = runtime_path(path, MAX_PATH * 2) ? LoadLibraryExW(path, NULL, LOAD_WITH_ALTERED_SEARCH_PATH) : NULL;
    Create create = lib ? (Create)(void *)GetProcAddress(lib, "CreateWebViewEnvironmentWithOptionsInternal") : NULL;
    Ear *e = ear(&IID_ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler, 0, got_env);
    if (!e) return;
    g_env_waits = true;
    // It may answer before it returns.
    HRESULT ok = create ? create(true, 0, g_folder, NULL, (IUnknown *)(void *)e) : HRESULT_FROM_WIN32(ERROR_FILE_NOT_FOUND);
    if (FAILED(ok)) got_env(e, (void *)(intptr_t)ok, NULL);
    ear_release(e);
}

static LRESULT CALLBACK holder_proc(HWND win, UINT msg, WPARAM w, LPARAM l) {
    if (msg == WM_ERASEBKGND) return 1;
    if (msg == WM_DESTROY) for (Page *p = g_pages; p; p = p->next) if (p->holder == win) { p->holder = NULL; p->shown = false; let_go(p); }
    return DefWindowProcW(win, msg, w, l);
}
static void tick(void);
static void drag_step(void);
static void film_frame(Page *p);
static LRESULT CALLBACK hub_proc(HWND win, UINT msg, WPARAM w, LPARAM l) {
    if (msg == WM_NEWS) { g_waking = false; t3_shell_wake(EV_WAKE_PREVIEW); return 0; }
    // The page keeps the keyboard, so a second press comes the same way.
    if (msg == WM_CHORD && l == 'q' && (w & ~(WPARAM)MOD_REPEAT) == MOD_CMD) { t3_win_quit_key(w & MOD_REPEAT); return 0; }
    if (msg == WM_CHORD) { g_played = 0; SetFocus(window()); blood_ui_post_event(g_host, EV_KEY, w, l, 0); SetTimer(win, T_LENT, 150, NULL); return 0; }
    if (msg == WM_BOX) { box_done((Box *)l); return 0; }
    if (msg == WM_TIMER) {
        if (w == T_TICK) tick();
        if (w == T_LENT) { KillTimer(win, T_LENT); g_lent = true; wake(); }
        if (w == T_DRAG) drag_step();
        if (w >= T_FILM) { KillTimer(win, w); Page *p = page(w - T_FILM); if (p) film_frame(p); }
        return 0;
    }
    return DefWindowProcW(win, msg, w, l);
}

void t3_shell_preview_start(uint64_t host) { g_host = host; }

// The folder that holds what pages keep.
void t3_shell_preview_home(const uint8_t *folder, uint64_t len) {
    free(g_folder);
    char *path = copy((const char *)folder, len);
    g_folder = path ? wide_path(path) : NULL;
    free(path);
}

static Page *add_page(uint64_t tab) {
    HWND base = window();
    if (!base) return NULL;
    HINSTANCE me = GetModuleHandleW(NULL);
    if (!g_hub) {
        RegisterClassExW(&(WNDCLASSEXW){.cbSize = sizeof(WNDCLASSEXW), .lpfnWndProc = holder_proc, .hInstance = me, .lpszClassName = L"BloodcodePage"});
        RegisterClassExW(&(WNDCLASSEXW){.cbSize = sizeof(WNDCLASSEXW), .lpfnWndProc = hub_proc, .hInstance = me, .lpszClassName = L"BloodcodePages"});
        g_hub = CreateWindowExW(0, L"BloodcodePages", L"", 0, 0, 0, 0, 0, HWND_MESSAGE, NULL, me, NULL);
    }
    if (!g_main_proc) {
        RECT all;
        if (GetClientRect(base, &all)) { g_wide = all.right; g_high = all.bottom; }
        g_main_proc = (WNDPROC)SetWindowLongPtrW(base, GWLP_WNDPROC, (LONG_PTR)main_proc);
    }
    Page *p = calloc(1, sizeof *p);
    if (!p) return NULL;
    *p = (Page){.next = g_pages, .tab = tab, .zoom = 1.0, .scale = 1.0, .w = 800.0f, .h = 600.0f};
    // The app's window has no surface of its own for ordinary drawing, which the browser falls back to
    // without a graphics card. A layered child has one.
    p->holder = CreateWindowExW(WS_EX_LAYERED | WS_EX_NOPARENTNOTIFY, L"BloodcodePage", L"", WS_CHILD | WS_CLIPCHILDREN | WS_CLIPSIBLINGS, 0, 0, 800, 600, base, NULL, me, NULL);
    if (!p->holder) { free(p); return NULL; }
    SetLayeredWindowAttributes(p->holder, 0, 255, LWA_ALPHA);
    g_pages = p;
    return p;
}

int32_t t3_shell_preview_open(uint64_t tab, const uint8_t *address, uint64_t len) {
    char *url = copy((const char *)address, len);
    Page *p = url && may_open(url, true) ? page(tab) : NULL;
    if (!url || !may_open(url, true) || (!p && !(p = add_page(tab)))) { free(url); return 0; }
    // A page that waits for an answer cannot leave.
    settle(p, false, NULL);
    choose(p, NULL);
    free(p->wanted);
    p->wanted = url;
    p->loading = true;
    p->progress = 0;
    free(p->failed);
    p->failed = NULL;
    p->code = 0;
    changed(p);
    if (p->view) go(p); else if (g_env) add_view(p); else start_env();
    return 1;
}

enum { GO_BACK, GO_FORWARD, RELOAD, RELOAD_HARD, STOP, CLOSE, ZOOM, LOOK, INSPECT };

int32_t t3_shell_preview_size(uint64_t tab, uint32_t wide, uint32_t high) {
    Page *p = page(tab);
    if (!p) return 0;
    p->wide = wide;
    p->high = high;
    fit(p);
    return 1;
}

static bool run(Page *p, uint64_t ask, bool among, bool acts, const char *code, size_t len, Said then);

static void got_find(Page *p, Ear *e, bool ok, const char *json) {
    const char *value = ok ? at(json, "result.value", NULL) : NULL;
    if (!p) return;
    Text t = {0};
    putf(&t, "{\"tab\":%llu,\"find\":%llu,\"found\":%s}", (unsigned long long)p->tab, (unsigned long long)e->ask, value && *value == 't' ? "true" : "false");
    say(t);
}
// The browser's own search, asked for where the page's scripts do not hear of it.
int32_t t3_shell_preview_find(uint64_t tab, uint64_t request, const uint8_t *query, uint64_t len, uint32_t backwards) {
    Page *p = page(tab);
    if (!p || !p->view) return 0;
    Text t = {0};
    char *text = copy((const char *)query, len);
    if (len == 0) put(&t, "getSelection()?.removeAllRanges()", 33);
    else {
        // A longer word is looked for from where the shorter one was found.
        put(&t, "const s = getSelection(), q = ", 30);
        put_json(&t, text);
        putf(&t, "; if (s.rangeCount && !%s && s.toString().toLowerCase() !== q.toLowerCase()) s.collapseToStart(); return window.find(q, false, %s, true)", backwards ? "true" : "false", backwards ? "true" : "false");
    }
    if (t.s) run(p, request, false, false, t.s, t.n, len ? got_find : NULL);
    free(text);
    free(t.s);
    return 1;
}

int32_t t3_shell_preview_do(uint64_t tab, uint32_t what, uint32_t n) {
    Page *p = page(tab);
    if (!p) return 0;
    if (what == CLOSE) { drop(p); return 1; }
    if (what == ZOOM) { p->zoom = n / 100.0; fit(p); return 1; }
    if (what == LOOK) { p->look = n; if (p->view) put_look(p); return 1; }
    // Edge's inspector is a window of its own, which only the user can close.
    if (what == INSPECT) { if (n == 1 && p->view && !t3_shell_is_quiet()) ICoreWebView2_OpenDevToolsWindow(p->view); return 1; }
    if (!p->view) {
        // The browser went away with the page.
        char *again = p->failed && (what == RELOAD || what == RELOAD_HARD) ? copy(p->failed, strlen(p->failed)) : NULL;
        int32_t ok = again ? t3_shell_preview_open(tab, (const uint8_t *)again, strlen(again)) : 0;
        free(again);
        return ok;
    }
    if (what <= RELOAD_HARD) { free(p->wanted); p->wanted = NULL; }
    switch (what) {
        case GO_BACK: ICoreWebView2_GoBack(p->view); break;
        case GO_FORWARD: ICoreWebView2_GoForward(p->view); break;
        case RELOAD: ICoreWebView2_Reload(p->view); break;
        case RELOAD_HARD: cdp(p, L"Page.reload", args("{\"ignoreCache\":true}"), NULL, 0, NULL); break;
        case STOP: ICoreWebView2_Stop(p->view); break;
        default: return 0;
    }
    return 1;
}

// Shows this tab at a place counted from the content's top left, and hides the others. 0 hides all.
void t3_shell_preview_place(uint64_t tab, float x, float y, float w, float h) {
    for (Page *p = g_pages; p; p = p->next) {
        bool on = p->tab == tab && w >= 1.0f && h >= 1.0f;
        if (on) { p->x = x; p->y = y; p->w = w; p->h = h; p->staged = 0.0; }
        if (!on && !p->shown) continue;
        bool same = p->shown == on;
        p->shown = on;
        if (same) { fit(p); continue; }
        if (!on && p->keys) { p->keys = false; to_app(); }
        // What is being filmed goes on out of sight.
        if (!on && p->film) stage(p); else rest(p);
    }
}

static void tick(void) {
    double now = now_s();
    bool more = false;
    for (Page *p = g_pages; p; p = p->next) {
        if (p->staged != 0.0 && p->film) p->staged = now + STAGE_S;
        if (p->staged != 0.0 && p->staged < now) { p->staged = 0.0; rest(p); }
        if (p->catches && now - p->pressed > PRESSED_S) catch_pickers(p, false);
        if (p->asks && !p->box && now - p->asked_at > WAITING_S) settle(p, false, NULL);
        if (p->pick && now - p->picked_at > WAITING_S) choose(p, NULL);
        more = more || p->staged != 0.0 || p->catches || p->asks || p->pick;
    }
    if (!more) KillTimer(g_hub, T_TICK);
}

// ---- the agent's mouse

// One event of a mouse at a point of the page, in the page's own points from the top left. The user's
// pointer and keys stay where they are, and the page sees a real mouse.
static void mouse(Page *p, const char *type, double x, double y, int clicks, bool down) {
    Text t = {0};
    putf(&t, "{\"type\":\"%s\",\"x\":%.3f,\"y\":%.3f,\"button\":\"%s\",\"buttons\":%d,\"clickCount\":%d}", type, x, y, clicks || down ? "left" : "none", down ? 1 : 0, clicks);
    p->pointer_x = x;
    p->pointer_y = y;
    p->pointed = now_s();
    cdp(p, L"Input.dispatchMouseEvent", t, NULL, 0, NULL);
}

// Clicks at a point, or with no `times` only brings the pointer there.
int32_t t3_shell_preview_press(uint64_t tab, float x, float y, uint32_t times) {
    Page *p = page(tab);
    if (!p || !p->view) return 0;
    stage(p);
    if (times) acts(p);
    mouse(p, "mouseMoved", x, y, 0, false);
    for (int i = 1; i <= (int)min(times, 3u); i++) {
        mouse(p, "mousePressed", x, y, i, true);
        mouse(p, "mouseReleased", x, y, i, false);
    }
    return 1;
}

// `data` is what the page gave the mouse to carry, once it did.
static struct { uint64_t tab, ask; double x, y, to_x, to_y; int step; char *data; } g_drag;

static void heard_drag(Ear *e, void *a, void *b) {
    (void)a;
    LPWSTR said = NULL;
    if (!g_dragging || e->tab != g_drag.tab || FAILED(ICoreWebView2DevToolsProtocolEventReceivedEventArgs_get_ParameterObjectAsJson((ICoreWebView2DevToolsProtocolEventReceivedEventArgs *)b, &said))) return;
    char *json = narrow(said);
    CoTaskMemFree(said);
    const char *end = NULL, *data = json ? at(json, "data", &end) : NULL;
    free(g_drag.data);
    g_drag.data = data ? copy(data, (size_t)(end - data)) : NULL;
    free(json);
}
static void drag_done(void) {
    g_dragging = false;
    KillTimer(g_hub, T_DRAG);
    free(g_drag.data);
    g_drag.data = NULL;
}
static void drag_step(void) {
    enum { STEPS = 12 };
    Page *p = page(g_drag.tab);
    // The page may be gone by now.
    if (!p || !p->view) { drag_done(); return; }
    if (g_drag.step > STEPS) {
        // What the page gave the mouse is let go inside the page. Without an end it would get no mouse any more.
        static const char *const steps[] = {"dragEnter", "dragOver", "drop"};
        for (int i = 0; g_drag.data && i < 3; i++) {
            Text t = {0};
            putf(&t, "{\"type\":\"%s\",\"x\":%.3f,\"y\":%.3f,\"data\":%s}", steps[i], g_drag.to_x, g_drag.to_y, g_drag.data);
            cdp(p, L"Input.dispatchDragEvent", t, NULL, 0, NULL);
        }
        mouse(p, "mouseReleased", g_drag.to_x, g_drag.to_y, 1, false);
        cdp(p, L"Input.setInterceptDrags", args("{\"enabled\":false}"), NULL, 0, NULL);
        drag_done();
        answer(p->tab, g_drag.ask, true, "null");
        return;
    }
    double part = (double)g_drag.step++ / STEPS;
    mouse(p, "mouseMoved", g_drag.x + (g_drag.to_x - g_drag.x) * part, g_drag.y + (g_drag.to_y - g_drag.y) * part, 0, true);
}

// Holds the mouse down from one point to another. The answer comes as news when it let go.
int32_t t3_shell_preview_drag(uint64_t tab, uint64_t ask, float x, float y, float to_x, float to_y) {
    Page *p = page(tab);
    if (!p || !p->view || g_dragging) return 0;
    stage(p);
    g_dragging = true;
    // The mouse of an agent must never start a drag the user could see.
    cdp(p, L"Input.setInterceptDrags", args("{\"enabled\":true}"), NULL, 0, NULL);
    mouse(p, "mouseMoved", x, y, 0, false);
    mouse(p, "mousePressed", x, y, 1, true);
    g_drag.tab = tab; g_drag.ask = ask; g_drag.x = x; g_drag.y = y; g_drag.to_x = to_x; g_drag.to_y = to_y; g_drag.step = 1;
    SetTimer(g_hub, T_DRAG, 16, NULL);
    return 1;
}

int32_t t3_shell_preview_answer(uint64_t tab, uint32_t yes, uint32_t with_text, const uint8_t *text, uint64_t len) {
    Page *p = page(tab);
    if (!p || !p->asks) return 0;
    stage(p);
    // What the page does next may open a picker or another dialog.
    acts(p);
    char *said = with_text ? copy((const char *)text, len) : NULL;
    settle(p, yes != 0, said);
    free(said);
    return 1;
}

// Gives files, their paths with a zero byte after each, to the picker an agent's click opened or,
// with `ahead`, to the one its next script opens. None closes the picker.
int32_t t3_shell_preview_files(uint64_t tab, uint32_t ahead, const uint8_t *paths, uint64_t len) {
    Page *p = page(tab);
    if (!p || (!ahead && !p->pick)) return 0;
    Text t = {0};
    int n = 0;
    put(&t, "[", 1);
    for (uint64_t from = 0, i = 0; i < len; i++) {
        if (paths[i] != 0) continue;
        char *path = copy((const char *)paths + from, i - from);
        if (!path || !*path) { free(path); free(t.s); return 0; }
        for (char *c = path; *c; c++) if (*c == '/') *c = '\\';
        if (n++) put(&t, ",", 1);
        put_json(&t, !strncmp(path, "\\\\?\\", 4) && path[4] && path[5] == ':' ? path + 4 : path);
        free(path);
        from = i + 1;
    }
    put(&t, "]", 1);
    if (ahead) { free(p->chosen); p->chosen = t.s; p->chosen_n = n; p->chosen_at = now_s(); return 1; }
    stage(p);
    choose(p, t.s);
    free(t.s);
    return 1;
}

// ---- pictures

static BYTE *from_base64(const char *s, const char *end, size_t *size) {
    BYTE *out = malloc((size_t)(end - s) / 4 * 3 + 3);
    size_t n = 0;
    uint32_t bits = 0;
    int have = 0;
    for (; out && s < end; s++) {
        int v = *s >= 'A' && *s <= 'Z' ? *s - 'A' : *s >= 'a' && *s <= 'z' ? *s - 'a' + 26 : *s >= '0' && *s <= '9' ? *s - '0' + 52 : *s == '+' ? 62 : *s == '/' ? 63 : -1;
        if (v < 0) continue;
        bits = bits << 6 | (uint32_t)v;
        if ((have += 6) >= 8) out[n++] = (BYTE)(bits >> (have -= 8));
    }
    *size = n;
    return out;
}
static void put_base64(Text *t, const BYTE *s, size_t n) {
    static const char abc[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    for (size_t i = 0; i < n; i += 3) {
        uint32_t v = (uint32_t)s[i] << 16 | (i + 1 < n ? (uint32_t)s[i + 1] << 8 : 0) | (i + 2 < n ? s[i + 2] : 0);
        char four[4] = {abc[v >> 18], abc[v >> 12 & 63], i + 1 < n ? abc[v >> 6 & 63] : '=', i + 2 < n ? abc[v & 63] : '='};
        put(t, four, 4);
    }
}

static IWICImagingFactory *painter(void) {
    static IWICImagingFactory *made;
    if (!made) CoCreateInstance(&CLSID_WICImagingFactory, NULL, CLSCTX_INPROC_SERVER, &IID_IWICImagingFactory, (void **)&made);
    return made;
}
// The picture in this file's bytes, opened to be scaled or read.
static IWICBitmapSource *picture(BYTE *bytes, size_t n, UINT *wide, UINT *high) {
    IWICImagingFactory *f = painter();
    IWICStream *in = NULL;
    IWICBitmapDecoder *decoder = NULL;
    IWICBitmapFrameDecode *frame = NULL;
    if (f && SUCCEEDED(IWICImagingFactory_CreateStream(f, &in)) && SUCCEEDED(IWICStream_InitializeFromMemory(in, bytes, (DWORD)n)) && SUCCEEDED(IWICImagingFactory_CreateDecoderFromStream(f, (IStream *)in, NULL, WICDecodeMetadataCacheOnDemand, &decoder)))
        if (SUCCEEDED(IWICBitmapDecoder_GetFrame(decoder, 0, &frame))) IWICBitmapFrameDecode_GetSize(frame, wide, high);
    if (decoder) IWICBitmapDecoder_Release(decoder);
    if (in) IWICStream_Release(in);
    return (IWICBitmapSource *)frame;
}
// Takes `from` over, also when it fails.
static IWICBitmapSource *scaled(IWICBitmapSource *from, UINT wide, UINT high) {
    IWICBitmapScaler *s = NULL;
    IWICBitmapSource *out = NULL;
    if (from && SUCCEEDED(IWICImagingFactory_CreateBitmapScaler(painter(), &s)) && SUCCEEDED(IWICBitmapScaler_Initialize(s, from, wide, high, WICBitmapInterpolationModeFant)))
        WICConvertBitmapSource(&GUID_WICPixelFormat32bppBGRA, (IWICBitmapSource *)s, &out);
    if (s) IWICBitmapScaler_Release(s);
    if (from) IWICBitmapSource_Release(from);
    return out;
}
static BYTE *png_of(IWICBitmapSource *from, UINT wide, UINT high, size_t *size) {
    IWICImagingFactory *f = painter();
    IStream *to = NULL;
    IWICBitmapEncoder *encoder = NULL;
    IWICBitmapFrameEncode *frame = NULL;
    BYTE *out = NULL;
    HGLOBAL held = NULL;
    if (from && SUCCEEDED(CreateStreamOnHGlobal(NULL, TRUE, &to)) && SUCCEEDED(IWICImagingFactory_CreateEncoder(f, &GUID_ContainerFormatPng, NULL, &encoder)) && SUCCEEDED(IWICBitmapEncoder_Initialize(encoder, to, WICBitmapEncoderNoCache))
        && SUCCEEDED(IWICBitmapEncoder_CreateNewFrame(encoder, &frame, NULL)) && SUCCEEDED(IWICBitmapFrameEncode_Initialize(frame, NULL)) && SUCCEEDED(IWICBitmapFrameEncode_SetSize(frame, wide, high))
        && SUCCEEDED(IWICBitmapFrameEncode_WriteSource(frame, from, NULL)) && SUCCEEDED(IWICBitmapFrameEncode_Commit(frame)) && SUCCEEDED(IWICBitmapEncoder_Commit(encoder)) && SUCCEEDED(GetHGlobalFromStream(to, &held))) {
        STATSTG stat;
        if (SUCCEEDED(IStream_Stat(to, &stat, STATFLAG_NONAME)) && (out = malloc((size_t)stat.cbSize.QuadPart))) {
            *size = (size_t)stat.cbSize.QuadPart;
            memcpy(out, GlobalLock(held), *size);
            GlobalUnlock(held);
        }
    }
    if (frame) IWICBitmapFrameEncode_Release(frame);
    if (encoder) IWICBitmapEncoder_Release(encoder);
    if (to) IStream_Release(to);
    return out;
}

static void got_shot(Page *p, Ear *e, bool ok, const char *json) {
    const char *end = NULL, *data = ok ? at(json, "data", &end) : NULL;
    if (!data || *data != '"' || !p) { answer(e->tab, e->ask, false, "the picture could not be made"); return; }
    size_t n = 0;
    BYTE *png = from_base64(data + 1, end - 1, &n);
    UINT wide = 0, high = 0;
    if (png && n > 24) { wide = (UINT)png[16] << 24 | (UINT)png[17] << 16 | (UINT)png[18] << 8 | png[19]; high = (UINT)png[20] << 24 | (UINT)png[21] << 16 | (UINT)png[22] << 8 | png[23]; }
    if (!wide || !high) { free(png); answer(e->tab, e->ask, false, "the picture could not be made"); return; }
    if (e->more && *e->more) {
        wchar_t *path = wide_path(e->more);
        FILE *to = path ? _wfopen(path, L"wb") : NULL;
        bool written = to && fwrite(png, 1, n, to) == n;
        if (to) written = fclose(to) == 0 && written;
        char size[48];
        snprintf(size, sizeof size, "%ux%u", wide, high);
        answer(e->tab, e->ask, written, written ? size : "the picture could not be written");
        free(path);
    } else {
        double one = density();
        UINT w = (UINT)fmax(1.0, ceil(wide / one)), h = (UINT)fmax(1.0, ceil(high / one));
        if (w != wide || h != high) {
            UINT was_w, was_h;
            IWICBitmapSource *fitted = scaled(picture(png, n, &was_w, &was_h), w, h);
            size_t less = 0;
            BYTE *made = fitted ? png_of(fitted, w, h, &less) : NULL;
            if (fitted) IWICBitmapSource_Release(fitted);
            free(png);
            png = made;
            n = less;
        }
        Text t = {0};
        putf(&t, "{\"mimeType\":\"image/png\",\"width\":%u,\"height\":%u,\"data\":\"", w, h);
        if (png) put_base64(&t, png, n);
        put(&t, "\"}", 2);
        answer(e->tab, e->ask, png != NULL, png ? t.s : "the picture could not be made");
        free(t.s);
    }
    free(png);
}

// Writes what the page shows to a PNG file. The answer is {"ask", "ok", "value"} with its size as
// "WxH". Without a path the value is JSON with the picture in it, one pixel for each point.
int32_t t3_shell_preview_shot(uint64_t tab, uint64_t ask, const uint8_t *path, uint64_t len) {
    Page *p = page(tab);
    if (!p) return 0;
    if (!p->view) { answer(tab, ask, false, "The page is still opening."); return 1; }
    stage(p);
    return cdp(p, L"Page.captureScreenshot", args("{\"format\":\"png\"}"), got_shot, ask, copy((const char *)path, len));
}

// ---- films

// Media Foundation is found at run time, since some editions of Windows come without it.
static struct {
    HRESULT(WINAPI *start)(ULONG, DWORD);
    HRESULT(WINAPI *type)(IMFMediaType **);
    HRESULT(WINAPI *attributes)(IMFAttributes **, UINT32);
    HRESULT(WINAPI *buffer)(DWORD, IMFMediaBuffer **);
    HRESULT(WINAPI *sample)(IMFSample **);
    HRESULT(WINAPI *writer)(LPCWSTR, IMFByteStream *, IMFAttributes *, IMFSinkWriter **);
} mf;
static bool has_mf(void) {
    static int state;
    if (state) return state == 1;
    state = 2;
    HMODULE a = LoadLibraryExW(L"mfplat.dll", NULL, LOAD_LIBRARY_SEARCH_SYSTEM32), b = LoadLibraryExW(L"mfreadwrite.dll", NULL, LOAD_LIBRARY_SEARCH_SYSTEM32);
    if (!a || !b) return false;
    *(void **)&mf.start = (void *)GetProcAddress(a, "MFStartup");
    *(void **)&mf.type = (void *)GetProcAddress(a, "MFCreateMediaType");
    *(void **)&mf.attributes = (void *)GetProcAddress(a, "MFCreateAttributes");
    *(void **)&mf.buffer = (void *)GetProcAddress(a, "MFCreateMemoryBuffer");
    *(void **)&mf.sample = (void *)GetProcAddress(a, "MFCreateSample");
    *(void **)&mf.writer = (void *)GetProcAddress(b, "MFCreateSinkWriterFromURL");
    if (!mf.start || !mf.type || !mf.attributes || !mf.buffer || !mf.sample || !mf.writer || FAILED(mf.start(MF_VERSION, MFSTARTUP_LITE))) return false;
    state = 1;
    return true;
}
static UINT64 pair(UINT32 a, UINT32 b) { return (UINT64)a << 32 | b; }
static bool film_open(Film *f) {
    IMFAttributes *how = NULL;
    IMFMediaType *out = NULL, *in = NULL;
    bool ok = SUCCEEDED(mf.attributes(&how, 2)) && SUCCEEDED(IMFAttributes_SetGUID(how, &MF_TRANSCODE_CONTAINERTYPE, &MFTranscodeContainerType_MPEG4)) && SUCCEEDED(mf.writer(f->part, NULL, how, &f->writer)) && SUCCEEDED(mf.type(&out)) && SUCCEEDED(mf.type(&in));
    if (ok) {
        IMFMediaType_SetGUID(out, &MF_MT_MAJOR_TYPE, &MFMediaType_Video);
        IMFMediaType_SetGUID(out, &MF_MT_SUBTYPE, &MFVideoFormat_H264);
        IMFMediaType_SetUINT32(out, &MF_MT_AVG_BITRATE, max(1000000u, f->wide * f->high * 4));
        IMFMediaType_SetUINT32(out, &MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive);
        IMFMediaType_SetUINT64(out, &MF_MT_FRAME_SIZE, pair(f->wide, f->high));
        IMFMediaType_SetUINT64(out, &MF_MT_FRAME_RATE, pair(f->fps, 1));
        IMFMediaType_SetUINT64(out, &MF_MT_PIXEL_ASPECT_RATIO, pair(1, 1));
        IMFMediaType_SetGUID(in, &MF_MT_MAJOR_TYPE, &MFMediaType_Video);
        IMFMediaType_SetGUID(in, &MF_MT_SUBTYPE, &MFVideoFormat_RGB32);
        IMFMediaType_SetUINT32(in, &MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive);
        // Rows from the top.
        IMFMediaType_SetUINT32(in, &MF_MT_DEFAULT_STRIDE, f->wide * 4);
        IMFMediaType_SetUINT64(in, &MF_MT_FRAME_SIZE, pair(f->wide, f->high));
        IMFMediaType_SetUINT64(in, &MF_MT_FRAME_RATE, pair(f->fps, 1));
        IMFMediaType_SetUINT64(in, &MF_MT_PIXEL_ASPECT_RATIO, pair(1, 1));
        ok = SUCCEEDED(IMFSinkWriter_AddStream(f->writer, out, &f->stream)) && SUCCEEDED(IMFSinkWriter_SetInputMediaType(f->writer, f->stream, in, NULL)) && SUCCEEDED(IMFSinkWriter_BeginWriting(f->writer));
    }
    if (in) IMFMediaType_Release(in);
    if (out) IMFMediaType_Release(out);
    if (how) IMFAttributes_Release(how);
    return ok;
}
static bool film_add(Film *f, double when) {
    DWORD size = f->wide * f->high * 4;
    IMFMediaBuffer *b = NULL;
    IMFSample *s = NULL;
    BYTE *to = NULL;
    bool ok = SUCCEEDED(mf.buffer(size, &b)) && SUCCEEDED(IMFMediaBuffer_Lock(b, &to, NULL, NULL));
    if (ok) {
        memcpy(to, f->pixels, size);
        IMFMediaBuffer_Unlock(b);
        IMFMediaBuffer_SetCurrentLength(b, size);
        ok = SUCCEEDED(mf.sample(&s)) && SUCCEEDED(IMFSample_AddBuffer(s, b)) && SUCCEEDED(IMFSample_SetSampleTime(s, (LONGLONG)(when * 1e7))) && SUCCEEDED(IMFSample_SetSampleDuration(s, 10000000 / f->fps)) && SUCCEEDED(IMFSinkWriter_WriteSample(f->writer, f->stream, s));
    }
    if (s) IMFSample_Release(s);
    if (b) IMFMediaBuffer_Release(b);
    if (ok) { f->frames++; f->last = when; }
    return ok;
}
static void film_free(Film *f) {
    if (f->writer) IMFSinkWriter_Release(f->writer);
    free(f->path);
    free(f->part);
    free(f->pixels);
    free(f);
}

static double film_time(void) { LARGE_INTEGER n, f; QueryPerformanceCounter(&n); QueryPerformanceFrequency(&f); return (double)n.QuadPart / (double)f.QuadPart; }

// The page in the middle of the film's frame, and the agent's pointer where it was last.
static bool film_draw(Page *p, Film *f, BYTE *bytes, size_t n) {
    UINT wide = 0, high = 0;
    IWICBitmapSource *from = picture(bytes, n, &wide, &high);
    if (!from || !wide || !high) { if (from) IWICBitmapSource_Release(from); return false; }
    double part = fmin((double)f->wide / wide, (double)f->high / high);
    UINT w = min(f->wide, (UINT)fmax(1.0, lround(wide * part))), h = min(f->high, (UINT)fmax(1.0, lround(high * part))), left = (f->wide - w) / 2, top = (f->high - h) / 2;
    IWICBitmapSource *fitted = scaled(from, w, h);
    memset(f->pixels, 0, (size_t)f->wide * f->high * 4);
    UINT row = f->wide * 4;
    BYTE *corner = f->pixels + top * row + left * 4;
    bool ok = fitted && SUCCEEDED(IWICBitmapSource_CopyPixels(fitted, NULL, row, row * (h - 1) + w * 4, corner));
    if (fitted) IWICBitmapSource_Release(fitted);
    if (ok && p->pointed != 0.0 && now_s() - p->pointed < 1.0) {
        double unit = part * density(), x = p->pointer_x * p->scale * unit, y = p->pointer_y * p->scale * unit, r = 9.0 * unit;
        for (int j = (int)(y - r - 2); j <= (int)(y + r + 2); j++) for (int i = (int)(x - r - 2); i <= (int)(x + r + 2); i++) {
            double d = hypot(i + 0.5 - x, j + 0.5 - y);
            if (i < 0 || j < 0 || i >= (int)w || j >= (int)h || d > r + unit) continue;
            bool rim = d > r - unit;
            double a = rim ? 0.9 : 0.45;
            const double ink[3] = {rim ? 255 : 242, rim ? 255 : 102, rim ? 255 : 38};
            BYTE *at = corner + j * (int)row + i * 4;
            for (int c = 0; c < 3; c++) at[c] = (BYTE)(at[c] * (1.0 - a) + ink[c] * a);
        }
    }
    return ok;
}
static void got_frame(Page *p, Ear *e, bool ok, const char *json) {
    (void)e;
    Film *f = p ? p->film : NULL;
    if (!f) return;
    const char *end = NULL, *data = ok ? at(json, "data", &end) : NULL;
    double when = film_time() - f->start;
    size_t n = 0;
    BYTE *jpeg = data && *data == '"' ? from_base64(data + 1, end - 1, &n) : NULL;
    // The film starts with its first picture, however long that took.
    if (jpeg && (f->frames == 0 || when - f->last > 0.002) && film_draw(p, f, jpeg, n)) {
        if (f->frames == 0) { f->start = film_time(); when = 0.0; }
        film_add(f, when);
    }
    free(jpeg);
    double left = 1.0 / f->fps - (film_time() - f->start - when);
    SetTimer(g_hub, T_FILM + p->tab, (UINT)fmax(10.0, left * 1000.0), NULL);
}
static void film_frame(Page *p) {
    Film *f = p->film;
    if (!f) return;
    if (film_time() - f->start > FILM_S || !p->view) { film_end(p, 0, false); return; }
    if (!cdp(p, L"Page.captureScreenshot", args("{\"format\":\"jpeg\",\"quality\":90,\"optimizeForSpeed\":true}"), got_frame, 0, NULL)) SetTimer(g_hub, T_FILM + p->tab, 100, NULL);
}

static void stamp(char *out, size_t n) {
    SYSTEMTIME t;
    GetSystemTime(&t);
    snprintf(out, n, "%04d-%02d-%02dT%02d:%02d:%02d.%03dZ", t.wYear, t.wMonth, t.wDay, t.wHour, t.wMinute, t.wSecond, t.wMilliseconds);
}

int32_t t3_shell_preview_film(uint64_t tab, uint64_t ask, uint32_t fps, const uint8_t *path, uint64_t len) {
    Page *p = page(tab);
    if (!p || !p->view || !len || p->film || !has_mf()) return 0;
    stage(p);
    Film *f = calloc(1, sizeof *f);
    if (!f) return 0;
    RECT r;
    GetClientRect(p->holder, &r);
    double less = fmin(1.0, 1920.0 / max(1, max(r.right, r.bottom)));
    f->wide = max(16u, (UINT32)(r.right * less) / 2 * 2);
    f->high = max(16u, (UINT32)(r.bottom * less) / 2 * 2);
    f->fps = min(60u, max(1u, fps));
    char *file = copy((const char *)path, len);
    f->path = file ? wide_path(file) : NULL;
    free(file);
    size_t n = f->path ? wcslen(f->path) : 0;
    f->part = calloc(n + 6, sizeof *f->part);
    f->pixels = malloc((size_t)f->wide * f->high * 4);
    if (f->part && n) { wcscpy(f->part, f->path); wcscat(f->part, L".part"); }
    if (!n || !f->part || !f->pixels || !film_open(f)) { if (f->writer) { IMFSinkWriter_Release(f->writer); f->writer = NULL; } if (f->part) DeleteFileW(f->part); film_free(f); return 0; }
    SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED);
    f->start = film_time();
    p->film = f;
    changed(p);
    film_frame(p);
    if (ask) { char when[40], said[48]; stamp(when, sizeof when); snprintf(said, sizeof said, "\"%s\"", when); answer(tab, ask, true, said); }
    return 1;
}

static uint64_t g_film_ask;
static VOID CALLBACK film_again(HWND win, UINT msg, UINT_PTR id, DWORD time) { (void)msg; (void)time; KillTimer(win, id); Page *p = page(~id); if (p) film_end(p, g_film_ask, false); }

// Ends a film. Its file is told as the answer to `ask`, or by itself when nobody asked.
static void film_end(Page *p, uint64_t ask, bool now) {
    Film *f = p->film;
    if (!f) return;
    // Without a single picture there is no film yet.
    if (!now && f->frames == 0 && f->patience++ < 30 && p->view) { g_film_ask = ask; SetTimer(g_hub, (UINT_PTR)~p->tab, 100, film_again); return; }
    p->film = NULL;
    changed(p);
    KillTimer(g_hub, T_FILM + p->tab);
    SetThreadExecutionState(ES_CONTINUOUS);
    // The last picture stays until the end.
    double when = film_time() - f->start - 1.0 / f->fps;
    if (f->frames && when > f->last + 0.002) film_add(f, when);
    bool ok = f->frames > 0 && SUCCEEDED(IMFSinkWriter_Finalize(f->writer));
    IMFSinkWriter_Release(f->writer);
    f->writer = NULL;
    ok = ok && MoveFileExW(f->part, f->path, MOVEFILE_REPLACE_EXISTING);
    if (!ok) DeleteFileW(f->part);
    WIN32_FILE_ATTRIBUTE_DATA d = {0};
    GetFileAttributesExW(f->path, GetFileExInfoStandard, &d);
    Text said = {0}, t = {0};
    char created[40], *path = narrow(f->path);
    stamp(created, sizeof created);
    if (ok) {
        put(&said, "{\"path\":", 8);
        put_json(&said, path);
        putf(&said, ",\"sizeBytes\":%llu,\"createdAt\":\"%s\"}", (unsigned long long)d.nFileSizeHigh << 32 | d.nFileSizeLow, created);
    } else put(&said, "The recording could not be saved.", 33);
    if (ask) answer(p->tab, ask, ok, said.s);
    else {
        putf(&t, "{\"tab\":%llu,\"film\":", (unsigned long long)p->tab);
        put_json(&t, said.s);
        putf(&t, ",\"saved\":%s}", ok ? "true" : "false");
        say(t);
    }
    free(said.s);
    free(path);
    film_free(f);
}

int32_t t3_shell_preview_film_end(uint64_t tab, uint64_t ask) {
    Page *p = page(tab);
    if (!p || !p->film) return 0;
    film_end(p, ask, false);
    return 1;
}

// ---- whose the keys are

// The tab whose page gets the keys, or 0. A page keeps them while the user is in another window.
uint64_t t3_shell_preview_focused(void) {
    if (t3_shell_is_quiet()) return page(g_played) && page(g_played)->shown ? g_played : 0;
    if (g_left && page(g_left) && page(g_left)->shown) return g_left;
    for (Page *p = g_pages; p; p = p->next) if (p->shown && p->keys) return p->tab;
    return 0;
}

// Gives the keys to a page, or with 0 back to the app.
void t3_shell_preview_focus(uint64_t tab) {
    Page *p = page(tab);
    if (t3_shell_is_quiet()) { g_played = tab; return; }
    if (p && p->shown) {
        if (GetForegroundWindow() != window()) { g_left = tab; return; }
        if (p->keys) return;
        p->give = true;
        if (p->frame) ICoreWebView2Controller_MoveFocus(p->frame, COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC);
        return;
    }
    if (!t3_shell_preview_focused()) return;
    g_left = 0;
    for (p = g_pages; p; p = p->next) p->keys = p->give = false;
    to_app();
}

// Once after each chord a page passed on: whether the app is through with it.
int32_t t3_shell_preview_returned(void) { bool was = g_lent; g_lent = false; return was ? 1 : 0; }

// The window checks' mouse and keys, where they are over a page or go to one. False when it is not so.
bool t3_preview_test_press(float x, float y) {
    for (Page *p = g_pages; p; p = p->next) if (p->shown && p->view && x >= p->x && y >= p->y && x < p->x + p->w && y < p->y + p->h) {
        g_played = p->tab;
        cdp(p, L"Emulation.setFocusEmulationEnabled", args("{\"enabled\":true}"), NULL, 0, NULL);
        for (int i = 0; i < 2; i++) mouse(p, i ? "mouseReleased" : "mousePressed", (x - p->x) / p->scale, (y - p->y) / p->scale, 1, !i);
        return true;
    }
    g_played = 0;
    return false;
}
bool t3_preview_test_key(uint32_t ch, uint32_t mods) {
    Page *p = page(t3_shell_preview_focused());
    if (!p) return false;
    if (mods & MOD_CMD) { PostMessageW(g_hub, WM_CHORD, mods, (LPARAM)ch); return true; }
    UINT vk = ch >= 'a' && ch <= 'z' ? ch - 32 : ch == 0x7f ? VK_BACK : ch;
    Text t = {0}, up = {0};
    putf(&t, "{\"type\":\"%s\",\"windowsVirtualKeyCode\":%u", ch < ' ' || ch >= 0x7f ? "rawKeyDown" : "keyDown", vk);
    if (ch >= ' ' && ch < 0x7f) { char one[2] = {(char)(mods & MOD_SHIFT_KEY ? vk : ch), 0}; put(&t, ",\"text\":", 8); put_json(&t, one); }
    put(&t, "}", 1);
    putf(&up, "{\"type\":\"keyUp\",\"windowsVirtualKeyCode\":%u}", vk);
    cdp(p, L"Input.dispatchKeyEvent", t, NULL, 0, NULL);
    cdp(p, L"Input.dispatchKeyEvent", up, NULL, 0, NULL);
    return true;
}

// ---- news and scripts

static Text state(Page *p) {
    Text t = {0};
    LPWSTR title = NULL, at = NULL;
    BOOL back = FALSE, forward = FALSE;
    if (p->view) {
        ICoreWebView2_get_DocumentTitle(p->view, &title);
        ICoreWebView2_get_Source(p->view, &at);
        ICoreWebView2_get_CanGoBack(p->view, &back);
        ICoreWebView2_get_CanGoForward(p->view, &forward);
    }
    char *name = cut(title, 512), *url = narrow(at);
    putf(&t, "{\"tab\":%llu,\"url\":", (unsigned long long)p->tab);
    put_json(&t, url);
    put(&t, ",\"title\":", 9);
    put_json(&t, name);
    putf(&t, ",\"loading\":%s,\"progress\":%d,\"back\":%s,\"forward\":%s,\"failed\":", p->loading ? "true" : "false", p->progress, back ? "true" : "false", forward ? "true" : "false");
    put_json(&t, p->failed);
    putf(&t, ",\"code\":%d,\"why\":", p->code);
    put_json(&t, p->why);
    put(&t, ",\"dialog\":", 10);
    put_json(&t, p->asking);
    put(&t, ",\"dialogText\":", 14);
    put_json(&t, p->asked);
    put(&t, ",\"dialogDefault\":", 17);
    put_json(&t, p->suggested);
    putf(&t, ",\"picks\":%d,\"kinds\":", p->pick ? (p->many ? 2 : 1) : 0);
    put_json(&t, p->kinds);
    putf(&t, ",\"filming\":%s}", p->film ? "true" : "false");
    free(name);
    free(url);
    CoTaskMemFree(title);
    CoTaskMemFree(at);
    return t;
}

// Copies the next piece of news as JSON and returns its length, or 0. One longer than `cap` stays.
uint64_t t3_shell_preview_take(uint8_t *out, uint64_t cap) {
    while (!g_news.n) {
        Page *first = NULL;
        for (Page *p = g_pages; p; p = p->next) if (p->dirty && (!first || p->dirty < first->dirty)) first = p;
        if (!first) return 0;
        first->dirty = 0;
        if (!first->clearing) tell(&g_news, state(first));
    }
    return take(&g_news, out, cap);
}

void t3_shell_preview_clear(void) {
    for (Page *p = g_pages; p; p = p->next) if (p->view) { clear_with(p); return; }
    // Only a page can do that, so one is made for it that nobody sees.
    if (page(UINT64_MAX)) return;
    Page *p = add_page(UINT64_MAX);
    if (!p) return;
    p->clearing = true;
    if (g_env) add_view(p); else start_env();
}

static void got_run(Page *p, Ear *e, bool ok, const char *json) {
    (void)p;
    if (!ok) {
        char *why = words(json, "message");
        answer(e->tab, e->ask, false, why && *why ? why : "The page went away.");
        free(why);
        return;
    }
    if (at(json, "exceptionDetails", NULL)) {
        // "Error: why" and then where, of which only the first part is the page's own.
        char *why = words(json, "exceptionDetails.exception.description");
        if (!why) why = words(json, "exceptionDetails.exception.value");
        if (!why) why = words(json, "exceptionDetails.text");
        char *where = why ? strstr(why, "\n    at ") : NULL;
        if (where) *where = 0;
        answer(e->tab, e->ask, false, why ? why : "");
        free(why);
        return;
    }
    const char *end = NULL, *value = at(json, "result.value", &end);
    char *text = value ? copy(value, (size_t)(end - value)) : NULL;
    answer(e->tab, e->ask, true, text ? text : "null");
    free(text);
}
// The steps to a script apart from the page's own: the page's frame, its other world, and then the
// script. That world is the same one each time until the page leaves, so its variables stay.
static void got_world(Page *p, Ear *e, bool ok, const char *json) {
    double world = ok ? number(json, "executionContextId", 0.0) : 0.0;
    Text t = {0};
    if (p && world != 0.0) {
        // The arguments wait with an open end.
        put(&t, e->more, strlen(e->more));
        putf(&t, ",\"contextId\":%.0f}", world);
    }
    if (!t.s || !cdp(p, L"Runtime.evaluate", t, e->last, e->ask, NULL)) e->last(p, e, false, "{}");
}
static void got_frame_id(Page *p, Ear *e, bool ok, const char *json) {
    char *id = ok ? words(json, "frameTree.frame.id") : NULL;
    Text t = {0};
    if (p && id) {
        put(&t, "{\"worldName\":\"bloodcode\",\"frameId\":", 35);
        put_json(&t, id);
        put(&t, "}", 1);
    }
    if (!t.s || !cdp_on(p, L"Page.createIsolatedWorld", t, got_world, e->ask, copy(e->more, strlen(e->more)), e->last)) e->last(p, e, false, "{}");
    free(id);
}
// Runs the body of an async function in the page.
static bool run(Page *p, uint64_t ask, bool among, bool acts, const char *code, size_t len, Said then) {
    Text body = {0}, t = {0};
    put(&body, "(async () => {\n", 15);
    put(&body, code, len);
    put(&body, "\n})()", 5);
    putf(&t, "{\"awaitPromise\":true,\"returnByValue\":true,\"userGesture\":%s,\"expression\":", acts ? "true" : "false");
    put_json(&t, body.s);
    free(body.s);
    if (among) { put(&t, "}", 1); return cdp(p, L"Runtime.evaluate", t, then, ask, NULL); }
    return cdp_on(p, L"Page.getFrameTree", (Text){0}, got_frame_id, ask, t.s, then);
}

// Runs the body of an async function in a page, apart from the page's own scripts or, with `among`,
// between them. With `acts` it does something, so that a file picker it opens is the agent's. The answer
// comes as news: {"ask", "ok", "value"}, the value as JSON text.
int32_t t3_shell_preview_run(uint64_t tab, uint64_t ask, uint32_t among, uint32_t does, const uint8_t *code, uint64_t len) {
    Page *p = page(tab);
    if (!p) return 0;
    if (!p->view) { answer(tab, ask, false, "The page is still opening."); return 1; }
    stage(p);
    if (does) acts(p);
    return run(p, ask, among != 0, does != 0, (const char *)code, len, got_run);
}

// ---- the window's own drawing

// Blood's toolkit asks for its drawing to lie above the window's children, where it would cover every
// page. This program's call to make the drawing device arrives here first, and gets one that puts the
// drawing beneath the children and is otherwise the system's own.
typedef struct Device Device;
typedef struct DeviceVtbl {
    HRESULT(STDMETHODCALLTYPE *QueryInterface)(Device *, REFIID, void **);
    ULONG(STDMETHODCALLTYPE *AddRef)(Device *);
    ULONG(STDMETHODCALLTYPE *Release)(Device *);
    HRESULT(STDMETHODCALLTYPE *Commit)(Device *);
    HRESULT(STDMETHODCALLTYPE *WaitForCommitCompletion)(Device *);
    HRESULT(STDMETHODCALLTYPE *GetFrameStatistics)(Device *, void *);
    HRESULT(STDMETHODCALLTYPE *CreateTargetForHwnd)(Device *, HWND, BOOL, void **);
    HRESULT(STDMETHODCALLTYPE *CreateVisual)(Device *, void **);
} DeviceVtbl;
struct Device { const DeviceVtbl *v; Device *real; LONG refs; };
static HRESULT STDMETHODCALLTYPE device_query(Device *d, REFIID iid, void **out) { return d->real->v->QueryInterface(d->real, iid, out); }
static ULONG STDMETHODCALLTYPE device_add(Device *d) { return (ULONG)InterlockedIncrement(&d->refs); }
static ULONG STDMETHODCALLTYPE device_release(Device *d) {
    LONG n = InterlockedDecrement(&d->refs);
    if (n == 0) { d->real->v->Release(d->real); free(d); }
    return (ULONG)n;
}
static HRESULT STDMETHODCALLTYPE device_commit(Device *d) { return d->real->v->Commit(d->real); }
static HRESULT STDMETHODCALLTYPE device_wait(Device *d) { return d->real->v->WaitForCommitCompletion(d->real); }
static HRESULT STDMETHODCALLTYPE device_stats(Device *d, void *out) { return d->real->v->GetFrameStatistics(d->real, out); }
static HRESULT STDMETHODCALLTYPE device_target(Device *d, HWND win, BOOL above, void **out) { (void)above; return d->real->v->CreateTargetForHwnd(d->real, win, FALSE, out); }
static HRESULT STDMETHODCALLTYPE device_visual(Device *d, void **out) { return d->real->v->CreateVisual(d->real, out); }
static const DeviceVtbl device_vtbl = {device_query, device_add, device_release, device_commit, device_wait, device_stats, device_target, device_visual};

HRESULT STDAPICALLTYPE DCompositionCreateDevice(IUnknown *gpu, REFIID iid, void **out) {
    HMODULE lib = LoadLibraryExW(L"dcomp.dll", NULL, LOAD_LIBRARY_SEARCH_SYSTEM32);
    HRESULT(STDAPICALLTYPE *make)(IUnknown *, REFIID, void **) = lib ? (HRESULT(STDAPICALLTYPE *)(IUnknown *, REFIID, void **))(void *)GetProcAddress(lib, "DCompositionCreateDevice") : NULL;
    void *real = NULL;
    HRESULT ok = make ? make(gpu, iid, &real) : E_NOTIMPL;
    *out = NULL;
    if (FAILED(ok)) return ok;
    Device *d = malloc(sizeof *d);
    if (!d) { ((Device *)real)->v->Release(real); return E_OUTOFMEMORY; }
    *d = (Device){&device_vtbl, real, 1};
    *out = d;
    return S_OK;
}
