// The Windows window, as the original has it: no title bar of the system's, but its frame, shadow, snapping
// and animations. The app's top bar moves the window and has the three buttons at its right end. The
// toolkit knows nothing of this; its window gets another procedure in front of the toolkit's.
// Closing the window ends the app. A second start hands its link to the first and brings it to the front.
#include "native_win.h"
#include "native_win_place.h"
#include <dwmapi.h>
#include <math.h>
#include <shellapi.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <windowsx.h>

enum { BUTTON_W = 46, MAX_SPANS = 16, MAX_SCREENS = 16, TIMER_QUIT = 0x7431 };
static HWND g_win;
static WNDPROC g_next;
static uint64_t g_host;
static HHOOK g_hook;

wchar_t *t3_wide(const uint8_t *at, uint64_t len) {
    if (!at || len == 0 || len > 1u << 20) return NULL;
    int n = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, (const char *)at, (int)len, NULL, 0);
    wchar_t *out = n > 0 ? calloc((size_t)n + 1, sizeof *out) : NULL;
    if (out) MultiByteToWideChar(CP_UTF8, 0, (const char *)at, (int)len, out, n);
    return out;
}

uint8_t *t3_narrow(const wchar_t *at, uint32_t *len) {
    int n = at && *at ? WideCharToMultiByte(CP_UTF8, 0, at, -1, NULL, 0, NULL, NULL) : 0;
    uint8_t *out = n > 1 ? malloc((size_t)n) : NULL;
    if (!out) return NULL;
    WideCharToMultiByte(CP_UTF8, 0, at, -1, (char *)out, n, NULL, NULL);
    *len = (uint32_t)n - 1;
    return out;
}

void *t3_win_window(void) { return g_win; }
void t3_shell_wake(int32_t why) { t3_wake_loop(g_host, why); }

// ---- Window checks ----
// Started with a flag that ends in "-test" the window is there and drawn, but Windows shows it nowhere
// and nothing is opened in other apps. With BLOODCODE_TEST_SEEN=1 it is shown, for pictures of the screen.
// Beside a link no flag counts, as in main.blood: a web page may have put it there, to hide the user's own app.
static bool g_quiet, g_checked, g_seen;
static bool is_link(const wchar_t *arg) { return _wcsnicmp(arg, L"bloodcode:", 10) == 0; }

bool t3_shell_is_quiet(void) {
    if (g_checked) return g_quiet;
    int n = 0;
    bool linked = false;
    wchar_t **args = CommandLineToArgvW(GetCommandLineW(), &n), seen[4];
    for (int i = 1; args && i < n; i++) {
        size_t len = wcslen(args[i]);
        if (is_link(args[i])) linked = true;
        if (len > 7 && wcsncmp(args[i], L"--", 2) == 0 && wcscmp(args[i] + len - 5, L"-test") == 0) g_quiet = true;
    }
    LocalFree(args);
    if (linked) g_quiet = false;
    g_seen = GetEnvironmentVariableW(L"BLOODCODE_TEST_SEEN", seen, 4) == 1 && seen[0] == L'1';
    g_checked = true;
    return g_quiet;
}

bool t3_shell_is_unseen(void) { return t3_shell_is_quiet() && !g_seen; }

// ---- The frame ----
static UINT dpi_of(HWND win) { UINT d = GetDpiForWindow(win); return d < 48 ? 96 : d; }
static float scale_of(HWND win) { return (float)dpi_of(win) / 96.0f; }
// The same with the user's zoom, which the views do not know of.
static float view_scale(void) { return scale_of(g_win) * (g_host ? blood_ui_ui_scale(g_host) : 1.0f); }

// set_ui_scale tries to resize the HWND to keep the old logical viewport. That grows
// the saved frame on each launch and even resizes maximized windows. Keep the frame,
// then let the toolkit measure the same client pixels at the new scale. It suppresses
// resize events inside set_ui_scale, so send WM_SIZE only after that call returns.
static bool g_zooming;
void t3_shell_zooming(uint32_t active) {
    g_zooming = active != 0;
    RECT r;
    if (g_zooming || !g_win || IsIconic(g_win) || !GetClientRect(g_win, &r)) return;
    SendMessageW(g_win, WM_SIZE, IsZoomed(g_win) ? SIZE_MAXIMIZED : SIZE_RESTORED, MAKELPARAM(r.right, r.bottom));
}

// The toolkit's full screen takes the frame's style away.
static bool framed(HWND win) { return (GetWindowLongPtrW(win, GWL_STYLE) & WS_CAPTION) == WS_CAPTION; }
static int edge_of(HWND win) { UINT d = dpi_of(win); return GetSystemMetricsForDpi(SM_CYSIZEFRAME, d) + GetSystemMetricsForDpi(SM_CXPADDEDBORDER, d); }
// The toolkit counts all four edges. Our title bar replaces the top one.
static RECT frame_edges(HWND win) {
    RECT r = { 0 };
    AdjustWindowRectExForDpi(&r, (DWORD)GetWindowLongPtrW(win, GWL_STYLE), FALSE, (DWORD)GetWindowLongPtrW(win, GWL_EXSTYLE), dpi_of(win));
    return r;
}

static struct { float height, x0[MAX_SPANS], x1[MAX_SPANS]; uint32_t n; } g_strip;
void t3_shell_strip_clear(float height) { g_strip.height = height; g_strip.n = 0; }
void t3_shell_strip_add(float x0, float x1) {
    if (g_strip.n == MAX_SPANS) return;
    g_strip.x0[g_strip.n] = x0;
    g_strip.x1[g_strip.n++] = x1;
}

static LRESULT inner_size(HWND win, WPARAM wp, LPARAM lp) {
    RECT *r = wp ? &((NCCALCSIZE_PARAMS *)lp)->rgrc[0] : (RECT *)lp;
    LONG top = r->top;
    LRESULT out = CallWindowProcW(g_next, win, WM_NCCALCSIZE, wp, lp);
    if (!framed(win)) return out;
    r->top = top;
    if (!IsZoomed(win)) return out;
    // A maximized window hangs over the screen's edges by its frame.
    r->top += edge_of(win);
    // A taskbar that hides itself comes back only when a line of the screen is left to it.
    MONITORINFO mi = { .cbSize = sizeof mi };
    APPBARDATA bar = { .cbSize = sizeof bar };
    if (!(SHAppBarMessage(ABM_GETSTATE, &bar) & ABS_AUTOHIDE) || !GetMonitorInfoW(MonitorFromWindow(win, MONITOR_DEFAULTTONEAREST), &mi)) return out;
    for (UINT side = ABE_LEFT; side <= ABE_BOTTOM; side++) {
        bar.uEdge = side;
        bar.rc = mi.rcMonitor;
        if (!SHAppBarMessage(ABM_GETAUTOHIDEBAREX, &bar)) continue;
        if (side == ABE_LEFT) r->left++; else if (side == ABE_TOP) r->top++; else if (side == ABE_RIGHT) r->right--; else r->bottom--;
    }
    return out;
}

static LRESULT part_at(HWND win, LPARAM at) {
    LRESULT part = CallWindowProcW(g_next, win, WM_NCHITTEST, 0, at);
    if (part != HTCLIENT || !framed(win)) return part;
    POINT pt = { GET_X_LPARAM(at), GET_Y_LPARAM(at) };
    RECT in;
    ScreenToClient(win, &pt);
    GetClientRect(win, &in);
    float k = scale_of(win), x = (float)pt.x / k, y = (float)pt.y / k, from_right = (float)(in.right - pt.x) / k;
    bool on_bar = y < g_strip.height, on_button = on_bar && from_right > 0.0f && from_right <= 3 * BUTTON_W;
    int edge = edge_of(win);
    if (!IsZoomed(win) && pt.y < (on_button ? edge / 2 : edge)) return pt.x < edge ? HTTOPLEFT : pt.x >= in.right - edge ? HTTOPRIGHT : HTTOP;
    if (on_button) return from_right <= BUTTON_W ? HTCLOSE : from_right <= 2 * BUTTON_W ? HTMAXBUTTON : HTMINBUTTON;
    if (!on_bar) return HTCLIENT;
    for (uint32_t i = 0; i < g_strip.n; i++) if (x >= g_strip.x0[i] && x < g_strip.x1[i]) return HTCLIENT;
    return HTCAPTION;
}

static bool is_button(WPARAM part) { return part == HTMINBUTTON || part == HTMAXBUTTON || part == HTCLOSE; }

// What the views draw the three buttons from: the one under the pointer (1 to 3 from the left, or 0), and
// then whether it is held down (4), the window is maximized (8), not the one in use (16), or has no frame (32).
static WPARAM g_over, g_down;
uint32_t t3_shell_caption(void) {
    if (!g_win) return 0;
    uint32_t over = g_over == HTMINBUTTON ? 1 : g_over == HTMAXBUTTON ? 2 : g_over == HTCLOSE ? 3 : 0;
    return over | (over && g_down == g_over ? 4u : 0u) | (IsZoomed(g_win) ? 8u : 0u) | (GetForegroundWindow() != g_win && !t3_shell_is_unseen() ? 16u : 0u) | (framed(g_win) ? 0u : 32u);
}
static void set_over(WPARAM part) { if (g_over != part) { g_over = part; t3_shell_wake(EV_WAKE_LOOK); } }

// Tells the views where the pointer is, in sixteenths of a point.
static void post_mouse(int kind, uint32_t mods, POINT pt) {
    float k = view_scale();
    if (g_host) blood_ui_post_event(g_host, (uint64_t)kind, mods, llroundf((float)pt.x * 16.0f / k), llroundf((float)pt.y * 16.0f / k));
}

static void post_right(POINT pt) {
    post_mouse(EV_MOVE, 0, pt);
    post_mouse(EV_DOWN, BUTTON_RIGHT, pt);
    post_mouse(EV_UP, BUTTON_RIGHT, pt);
}

// Nothing stays lit when the pointer goes away.
static void pointer_left(HWND win) {
    POINT at;
    if (GetCursorPos(&at) && WindowFromPoint(at) == win) return;
    post_mouse(EV_MOVE, 0, (POINT){ -1000, -1000 });
}

static void to_front(HWND win) {
    // Windows lets only the app in use hand over the front, unless its input is shared for the moment.
    DWORD me = GetCurrentThreadId(), other = GetWindowThreadProcessId(GetForegroundWindow(), NULL);
    bool shared = other && other != me && AttachThreadInput(me, other, TRUE);
    SetForegroundWindow(win);
    if (shared) AttachThreadInput(me, other, FALSE);
}

void t3_shell_show_window(void) {
    if (!g_win || t3_shell_is_unseen()) return;
    ShowWindow(g_win, IsIconic(g_win) ? SW_RESTORE : SW_SHOW);
    if (GetForegroundWindow() != g_win) to_front(g_win);
}

// 0 for a plain window, 1 in full screen or minimized, 2 maximized. Only a plain one has a place to keep.
int32_t t3_shell_full_screen(void) { return !g_win ? 0 : !framed(g_win) || IsIconic(g_win) ? 1 : IsZoomed(g_win) ? 2 : 0; }

// ---- Where it opens ----
static struct { bool set, full; float x, y, w, h, scale, min_w, min_h; } g_want;

static float monitor_scale(HMONITOR on) {
    static HRESULT (WINAPI *ask)(HMONITOR, int, UINT *, UINT *);
    if (!ask) ask = (HRESULT (WINAPI *)(HMONITOR, int, UINT *, UINT *))(void *)GetProcAddress(LoadLibraryExW(L"shcore.dll", NULL, LOAD_LIBRARY_SEARCH_SYSTEM32), "GetDpiForMonitor");
    UINT x = 96, y = 96;
    return ask && SUCCEEDED(ask(on, 0, &x, &y)) && x >= 48 ? (float)x / 96.0f : 1.0f;
}

struct screens { struct t3_screen at[MAX_SCREENS]; HMONITOR on[MAX_SCREENS]; int n; };
static BOOL CALLBACK add_screen(HMONITOR on, HDC dc, RECT *all, LPARAM to) {
    (void)dc; (void)all;
    struct screens *s = (struct screens *)to;
    MONITORINFO mi = { .cbSize = sizeof mi };
    if (!GetMonitorInfoW(on, &mi)) return TRUE;
    s->at[s->n] = (struct t3_screen){ mi.rcWork.left, mi.rcWork.top, mi.rcWork.right, mi.rcWork.bottom, monitor_scale(on) };
    s->on[s->n++] = on;
    return s->n < MAX_SCREENS;
}
static HMONITOR monitor_for(float x, float y, float w, float scale) {
    struct screens s = { 0 };
    EnumDisplayMonitors(NULL, NULL, add_screen, (LPARAM)&s);
    int i = t3_screen_of(s.at, s.n, x, y, w, scale);
    return i < 0 ? NULL : s.on[i];
}

int32_t t3_shell_on_screen(float x, float y, float w, float h) { (void)h; return monitor_for(x, y, w, 0.0f) ? 1 : 0; }
// The scale that the window's place counts in; 0 while there is none.
float t3_shell_scale(void) { return g_win ? scale_of(g_win) : 0.0f; }
// Windows counts from the top, so nothing has to be turned over.
float t3_shell_screen_height(void) { return 0.0f; }

// Save the actual client area. The view is rounded to logical points and may still
// be handling a resize or zoom when the window's place is saved.
int32_t t3_shell_window_bounds(float *out, uint64_t cap) {
    RECT frame, client;
    if (!g_win || cap < 5 || !GetWindowRect(g_win, &frame) || !GetClientRect(g_win, &client)) return 0;
    if (client.right <= 0 || client.bottom <= 0) return 0;
    float k = scale_of(g_win);
    out[0] = frame.left / k;
    out[1] = frame.top / k;
    out[2] = client.right / k;
    out[3] = client.bottom / k;
    out[4] = k;
    return 1;
}

void t3_shell_prepare(void);
void t3_shell_frame(float min_w, float min_h, uint32_t full) {
    t3_shell_prepare();
    g_want.min_w = min_w;
    g_want.min_h = min_h;
    g_want.full = full != 0;
}

void t3_shell_place(float x, float y, float w, float h, float scale) {
    g_want.set = true;
    g_want.x = x; g_want.y = y; g_want.w = w; g_want.h = h; g_want.scale = scale;
}

static void open_there(HWND win) {
    HMONITOR on = g_want.set ? monitor_for(g_want.x, g_want.y, g_want.w, g_want.scale) : NULL;
    bool known = on != NULL;
    if (!on) on = MonitorFromWindow(win, MONITOR_DEFAULTTOPRIMARY);
    MONITORINFO mi = { .cbSize = sizeof mi };
    if (!GetMonitorInfoW(on, &mi)) return;
    // On its screen first, for the frame's size and the scale are the screen's.
    if (known) SetWindowPos(win, NULL, lroundf(g_want.x * monitor_scale(on)), lroundf(g_want.y * monitor_scale(on)), 0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE);
    RECT now, in;
    GetWindowRect(win, &now);
    GetClientRect(win, &in);
    float k = scale_of(win);
    LONG w = now.right - now.left, h = now.bottom - now.top;
    if (g_want.set) { w += lroundf(g_want.w * k) - in.right; h += lroundf(g_want.h * k) - in.bottom; }
    else h += frame_edges(win).top;
    struct t3_screen screen = { mi.rcWork.left, mi.rcWork.top, mi.rcWork.right, mi.rcWork.bottom, k };
    struct t3_frame f = t3_fit_frame(&screen, now.left, now.top, w, h, known);
    SetWindowPos(win, NULL, f.x, f.y, f.w, f.h, SWP_NOZORDER | SWP_NOACTIVATE);
}

// ---- Light and dark ----
int32_t t3_shell_system_dark(void) {
    DWORD light = 1, size = sizeof light;
    RegGetValueW(HKEY_CURRENT_USER, L"Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize", L"AppsUseLightTheme", RRF_RT_REG_DWORD, NULL, &light, &size);
    return light ? 0 : 1;
}

// ---- The menu ----
// Alt alone opens it under the bar, where the original has it too. Its commands are the Mac menu bar's.
enum { MENU_SETTINGS = 7001, MENU_NEW_THREAD, MENU_ADD_PROJECT, MENU_SIDEBAR, MENU_PALETTE, MENU_BACK, MENU_FORWARD, MENU_NEXT, MENU_PREVIOUS, MENU_ABOUT };
enum { OWN_EXIT = 1, OWN_MINIMIZE, OWN_FULL, OWN_KEYS = 0x100, OWN_KEYS_SHIFT = 0x200 };
static const struct { const wchar_t *top, *name; UINT id; } ITEMS[] = {
    { L"&File", L"&New Thread", MENU_NEW_THREAD }, { L"&File", L"&Add Project…", MENU_ADD_PROJECT }, { L"&File", NULL, 0 },
    { L"&File", L"&Settings…\tCtrl+,", MENU_SETTINGS }, { L"&File", NULL, 0 }, { L"&File", L"E&xit\tAlt+F4", OWN_EXIT },
    { L"&Edit", L"&Undo\tCtrl+Z", OWN_KEYS + 'Z' }, { L"&Edit", L"&Redo\tCtrl+Shift+Z", OWN_KEYS_SHIFT + 'Z' }, { L"&Edit", NULL, 0 },
    { L"&Edit", L"Cu&t\tCtrl+X", OWN_KEYS + 'X' }, { L"&Edit", L"&Copy\tCtrl+C", OWN_KEYS + 'C' }, { L"&Edit", L"&Paste\tCtrl+V", OWN_KEYS + 'V' },
    { L"&Edit", L"Paste as Te&xt\tCtrl+Shift+V", OWN_KEYS_SHIFT + 'V' }, { L"&Edit", NULL, 0 }, { L"&Edit", L"Select &All\tCtrl+A", OWN_KEYS + 'A' },
    { L"&View", L"Command &Palette…", MENU_PALETTE }, { L"&View", L"Toggle &Sidebar", MENU_SIDEBAR }, { L"&View", NULL, 0 },
    { L"&View", L"&Back", MENU_BACK }, { L"&View", L"&Forward", MENU_FORWARD }, { L"&View", L"&Next Thread", MENU_NEXT }, { L"&View", L"P&revious Thread", MENU_PREVIOUS }, { L"&View", NULL, 0 },
    { L"&View", L"Toggle Full S&creen\tF11", OWN_FULL }, { L"&Window", L"Mi&nimize", OWN_MINIMIZE }, { L"&Help", L"&About Bloodcode (unofficial)", MENU_ABOUT },
};

static HMENU build_menu(void) {
    HMENU all = CreatePopupMenu(), top = NULL;
    const wchar_t *at = NULL;
    for (size_t i = 0; i < sizeof ITEMS / sizeof *ITEMS; i++) {
        if (!at || wcscmp(at, ITEMS[i].top)) {
            at = ITEMS[i].top;
            top = CreatePopupMenu();
            AppendMenuW(all, MF_POPUP, (UINT_PTR)top, at);
        }
        AppendMenuW(top, ITEMS[i].name ? MF_STRING : MF_SEPARATOR, ITEMS[i].id, ITEMS[i].name);
    }
    return all;
}

// Windows draws menus light unless uxtheme is told otherwise, by functions it has only by number.
static void menu_colors(HWND win) {
    HMODULE lib = LoadLibraryExW(L"uxtheme.dll", NULL, LOAD_LIBRARY_SEARCH_SYSTEM32);
    int (WINAPI *mode)(int) = lib ? (int (WINAPI *)(int))(void *)GetProcAddress(lib, MAKEINTRESOURCEA(135)) : NULL;
    void (WINAPI *flush)(void) = lib ? (void (WINAPI *)(void))(void *)GetProcAddress(lib, MAKEINTRESOURCEA(136)) : NULL;
    BOOL dark = FALSE;
    DwmGetWindowAttribute(win, 20 /* DWMWA_USE_IMMERSIVE_DARK_MODE */, &dark, sizeof dark);
    if (mode) mode(dark ? 2 : 3);
    if (flush) flush();
}

static void send_key(UINT vk, bool ctrl, bool shift, bool alt, bool win_key, uint32_t text);

static void run_item(UINT id) {
    if (id == OWN_EXIT) PostMessageW(g_win, WM_CLOSE, 0, 0);
    else if (id == OWN_MINIMIZE) ShowWindow(g_win, SW_MINIMIZE);
    else if (id == OWN_FULL) send_key(VK_F11, false, false, false, false, 0);
    else if (id >= MENU_SETTINGS) { if (g_host) blood_ui_post_event(g_host, EV_HOTKEY, 0, id, 0); }
    else if (id >= OWN_KEYS) send_key(id & 0xFF, true, id >= OWN_KEYS_SHIFT, false, false, 0);
}

static void open_menu(HWND win) {
    POINT at = { 0, lroundf((framed(win) ? g_strip.height : 0.0f) * scale_of(win)) };
    ClientToScreen(win, &at);
    menu_colors(win);
    HMENU menu = build_menu();
    UINT id = (UINT)TrackPopupMenuEx(menu, TPM_RETURNCMD | TPM_LEFTALIGN | TPM_TOPALIGN, at.x, at.y, win, NULL);
    DestroyMenu(menu);
    if (id) run_item(id);
}

// ---- Ctrl+Q ----
// It has to be held or pressed twice, by the user's setting. The close button and Alt+F4 ask nothing.
enum { QUIT_DIRECT = 0, QUIT_HOLD = 1, QUIT_TWICE = 2, HOLD_MS = 1200, TWICE_MS = 500, LINGER_MS = 1200 };
static uint32_t g_quit = QUIT_HOLD;
static uint64_t g_pressed, g_let_go;
static bool g_holding;

/// Whether the user's clock runs to 24 hours.
int32_t t3_shell_day24(void) {
  wchar_t form[80];
  return GetLocaleInfoEx(LOCALE_NAME_USER_DEFAULT, LOCALE_STIMEFORMAT, form, 80) > 0 && wcschr(form, L'H') ? 1 : 0;
}

/// Sounds come with the notifications here.
void t3_shell_chime(void) {}

void t3_shell_quit_mode(uint32_t mode) { g_quit = mode; }
// Ctrl+W never closes this window; it is the app's own key here.
void t3_shell_close_key(uint32_t ours) { (void)ours; }

static void end_quit_hint(HWND win) {
    KillTimer(win, TIMER_QUIT);
    g_holding = false;
    t3_shell_hint(win, NULL);
}

static void quit_pressed(HWND win, bool again) {
    if (again || g_holding) return;
    uint64_t now = GetTickCount64();
    if (g_quit == QUIT_DIRECT || (g_pressed && now - g_pressed <= TWICE_MS)) { end_quit_hint(win); PostMessageW(win, WM_CLOSE, 0, 0); return; }
    g_pressed = g_let_go = now;
    g_holding = g_quit == QUIT_HOLD;
    t3_shell_hint(win, g_holding ? L"Hold Ctrl+Q or press twice to quit" : L"Press Ctrl+Q again to quit");
    SetTimer(win, TIMER_QUIT, 20, NULL);
}

// The same key in a page of the browser panel, which keeps it from the window.
void t3_win_quit_key(bool again) { if (g_win) quit_pressed(g_win, again); }

static void quit_tick(HWND win) {
    uint64_t now = GetTickCount64();
    if (g_holding && GetAsyncKeyState('Q') < 0) {
        g_let_go = now;
        // The window goes at once and the app when the key is up, so that no Ctrl+Q reaches the next app.
        if (now - g_pressed >= HOLD_MS && IsWindowVisible(win)) { t3_shell_hint(win, NULL); ShowWindow(win, SW_HIDE); }
        return;
    }
    if (g_holding && !IsWindowVisible(win)) { end_quit_hint(win); PostMessageW(win, WM_CLOSE, 0, 0); return; }
    g_holding = false;
    if (now - g_let_go >= LINGER_MS) end_quit_hint(win);
}

// ---- The window's procedure ----
static void press_button(HWND win, WPARAM part) {
    WPARAM what = part == HTMINBUTTON ? SC_MINIMIZE : part == HTCLOSE ? SC_CLOSE : IsZoomed(win) ? SC_RESTORE : SC_MAXIMIZE;
    PostMessageW(win, WM_SYSCOMMAND, what, 0);
}

static bool down(int vk) { return GetKeyState(vk) < 0; }

// Alt was pressed and nothing else since. Windows asks for the menu when Alt is let go, unless it saw another key
// in between; the app keeps those to itself, so Alt+3 would end in the menu.
static bool g_alt_alone;
static void watch_alt(UINT msg, WPARAM wp, LPARAM lp) {
    if (msg == WM_SYSKEYDOWN && wp == VK_MENU) { if (!(lp & (1 << 30))) g_alt_alone = !down(VK_SHIFT) && !down(VK_LWIN) && !down(VK_RWIN); }
    else if (msg == WM_KEYDOWN || msg == WM_SYSKEYDOWN || msg == WM_KILLFOCUS || msg == WM_MOUSEWHEEL || msg == WM_MOUSEHWHEEL
        || msg == WM_LBUTTONDOWN || msg == WM_RBUTTONDOWN || msg == WM_MBUTTONDOWN || msg == WM_XBUTTONDOWN || msg == WM_NCLBUTTONDOWN) g_alt_alone = false;
}

// Not while it is being made: the compositor does not know the window yet.
static void stay_unseen(HWND win) {
    if (!t3_shell_is_unseen()) return;
    BOOL yes = TRUE;
    SetWindowLongPtrW(win, GWL_EXSTYLE, GetWindowLongPtrW(win, GWL_EXSTYLE) | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE);
    DwmSetWindowAttribute(win, DWMWA_CLOAK, &yes, sizeof yes);
}

static LRESULT CALLBACK window_proc(HWND win, UINT msg, WPARAM wp, LPARAM lp) {
    if (win != g_win) return CallWindowProcW(g_next, win, msg, wp, lp);
    static bool opened;
    watch_alt(msg, wp, lp);
    if (t3_win_key(g_host, msg, wp, lp)) return 0;
    switch (msg) {
        case WM_WINDOWPOSCHANGING:
            if (g_zooming) {
                ((WINDOWPOS *)lp)->flags |= SWP_NOSIZE | SWP_NOMOVE;
                return 0;
            }
            break;
        case WM_NCCALCSIZE: return inner_size(win, wp, lp);
        case WM_NCHITTEST: return part_at(win, lp);
        case WM_GETMINMAXINFO: {
            LRESULT out = CallWindowProcW(g_next, win, msg, wp, lp);
            MINMAXINFO *m = (MINMAXINFO *)lp;
            if (opened && framed(win)) {
                RECT edges = frame_edges(win);
                float k = scale_of(win);
                m->ptMinTrackSize.x = lroundf(g_want.min_w * k) + edges.right - edges.left;
                m->ptMinTrackSize.y = lroundf(g_want.min_h * k) + edges.bottom;
            }
            return out;
        }
        case WM_SHOWWINDOW:
            if (wp) stay_unseen(win);
            if (wp && !opened) { opened = true; open_there(win); }
            break;
        case WM_NCMOUSEMOVE: {
            POINT pt = { GET_X_LPARAM(lp), GET_Y_LPARAM(lp) };
            TRACKMOUSEEVENT leave = { .cbSize = sizeof leave, .dwFlags = TME_LEAVE | TME_NONCLIENT, .hwndTrack = win };
            TrackMouseEvent(&leave);
            ScreenToClient(win, &pt);
            set_over(is_button(wp) ? wp : 0);
            if (is_button(wp)) { post_mouse(EV_MOVE, 0, (POINT){ -1000, -1000 }); return 0; }
            post_mouse(EV_MOVE, 0, pt);
            break;
        }
        case WM_MOUSEMOVE: set_over(0); break;
        case WM_NCACTIVATE: t3_shell_wake(EV_WAKE_LOOK); break;
        case WM_NCMOUSELEAVE: set_over(0); pointer_left(win); break;
        case WM_MOUSELEAVE: pointer_left(win); break;
        case WM_NCLBUTTONDOWN:
        case WM_NCLBUTTONDBLCLK:
            g_down = is_button(wp) ? wp : 0;
            if (g_down) { t3_shell_wake(EV_WAKE_LOOK); return 0; }
            break;
        case WM_NCLBUTTONUP:
            if (!is_button(wp)) break;
            if (wp == g_down) press_button(win, wp);
            g_down = 0;
            t3_shell_wake(EV_WAKE_LOOK);
            return 0;
        case WM_RBUTTONDOWN: {
            post_right((POINT){ GET_X_LPARAM(lp), GET_Y_LPARAM(lp) });
            return 0;
        }
        case WM_XBUTTONDOWN:
        case WM_NCXBUTTONDOWN: run_item(GET_XBUTTON_WPARAM(wp) == XBUTTON1 ? MENU_BACK : MENU_FORWARD); return TRUE;
        case WM_KEYDOWN:
            if (wp == 'Q' && down(VK_CONTROL) && !down(VK_SHIFT) && !down(VK_MENU) && !down(VK_LWIN) && !down(VK_RWIN)) { quit_pressed(win, (lp & (1 << 30)) != 0); return 0; }
            break;
        case WM_TIMER:
            if (wp == TIMER_QUIT) { quit_tick(win); return 0; }
            break;
        case WM_SYSCOMMAND:
            // With a space it is the system's own menu. F10 never comes here: programs in a terminal use it.
            if ((wp & 0xFFF0) == SC_KEYMENU && lp == 0) { if (g_alt_alone) { g_alt_alone = false; open_menu(win); } return 0; }
            break;
        case WM_SETTINGCHANGE:
        case WM_SYSCOLORCHANGE:
        case WM_THEMECHANGED:
        case WM_SIZE: {
            LRESULT out = CallWindowProcW(g_next, win, msg, wp, lp);
            t3_shell_wake(EV_WAKE_LOOK);
            return out;
        }
        case WM_NCDESTROY: {
            WNDPROC next = g_next;
            g_win = NULL;
            opened = false;
            return CallWindowProcW(next, win, msg, wp, lp);
        }
    }
    return CallWindowProcW(g_next, win, msg, wp, lp);
}

static BOOL CALLBACK take_icon(HMODULE of, LPCWSTR type, LPWSTR name, LONG_PTR to) {
    (void)type;
    HWND win = (HWND)to;
    UINT d = dpi_of(win);
    for (int big = 0; big < 2; big++) {
        HANDLE icon = LoadImageW(of, name, IMAGE_ICON, GetSystemMetricsForDpi(big ? SM_CXICON : SM_CXSMICON, d), GetSystemMetricsForDpi(big ? SM_CYICON : SM_CYSMICON, d), LR_SHARED);
        if (icon) SendMessageW(win, WM_SETICON, big ? ICON_BIG : ICON_SMALL, (LPARAM)icon);
    }
    return FALSE;
}

// The toolkit makes its window and shows it in one go, so ours is put in front while it is being made.
static LRESULT CALLBACK watch(int code, WPARAM wp, LPARAM lp) {
    if (code == HCBT_CREATEWND) {
        wchar_t kind[32] = L"";
        HWND win = (HWND)wp;
        GetClassNameW(win, kind, 32);
        if (wcscmp(kind, L"BloodUiWindowClass") == 0) {
            g_win = win;
            g_next = (WNDPROC)SetWindowLongPtrW(win, GWLP_WNDPROC, (LONG_PTR)window_proc);
        }
    }
    if (code == HCBT_ACTIVATE && (HWND)wp == g_win && t3_shell_is_unseen()) return 1;
    return CallNextHookEx(g_hook, code, wp, lp);
}

void t3_shell_prepare(void) { if (!g_hook) g_hook = SetWindowsHookExW(WH_CBT, watch, NULL, GetCurrentThreadId()); }

void t3_shell_install(uint64_t host) {
    if (g_host || !g_win) return;
    g_host = host;
    if (!t3_shell_is_unseen()) { UnhookWindowsHookEx(g_hook); g_hook = NULL; }
    EnumResourceNamesW(GetModuleHandleW(NULL), RT_GROUP_ICON, take_icon, (LONG_PTR)g_win);
    t3_shell_take_drops(g_win);
    t3_shell_preview_start(host);
    if (g_want.full) ShowWindow(g_win, SW_MAXIMIZE);
    t3_shell_wake(EV_WAKE_LINK);
}

// ---- Links, and one app per home ----
enum { MAX_LINKS = 16, LINK_MARK = 0x424C4E4B };
static struct { uint8_t *at; uint32_t len; } g_links[MAX_LINKS];
static uint32_t g_linked;
static HWND g_door;

static void keep_link(uint8_t *at, uint32_t len) {
    if (!at || len == 0 || g_linked == MAX_LINKS) { free(at); return; }
    g_links[g_linked].at = at;
    g_links[g_linked++].len = len;
    t3_shell_wake(EV_WAKE_LINK);
}

uint64_t t3_shell_take_link(uint8_t *out, uint64_t cap) {
    if (g_linked == 0) return 0;
    uint8_t *at = g_links[0].at;
    uint32_t len = g_links[0].len;
    memmove(g_links, g_links + 1, --g_linked * sizeof *g_links);
    if (len <= cap) memcpy(out, at, len);
    free(at);
    return len;
}

static LRESULT CALLBACK door_proc(HWND win, UINT msg, WPARAM wp, LPARAM lp) {
    if (msg != WM_COPYDATA) return DefWindowProcW(win, msg, wp, lp);
    const COPYDATASTRUCT *got = (const COPYDATASTRUCT *)lp;
    if (got->dwData != LINK_MARK || got->cbData > 1u << 18) return FALSE;
    uint8_t *copy = got->cbData ? malloc(got->cbData) : NULL;
    if (copy) { memcpy(copy, got->lpData, got->cbData); keep_link(copy, got->cbData); }
    t3_shell_show_window();
    return TRUE;
}

static uint8_t *own_link(uint32_t *len) {
    int n = 0;
    wchar_t **args = CommandLineToArgvW(GetCommandLineW(), &n);
    uint8_t *out = NULL;
    for (int i = 1; args && i < n && !out; i++) if (is_link(args[i])) out = t3_narrow(args[i], len);
    LocalFree(args);
    return out;
}

static bool hand_over(HWND to, const uint8_t *link, uint32_t len) {
    DWORD app = 0;
    DWORD_PTR took = 0;
    GetWindowThreadProcessId(to, &app);
    AllowSetForegroundWindow(app);
    COPYDATASTRUCT what = { LINK_MARK, len, (void *)link };
    return SendMessageTimeoutW(to, WM_COPYDATA, 0, (LPARAM)&what, SMTO_ABORTIFHUNG, 10000, &took) && took;
}

static wchar_t g_app[64]; // The app of a Bloodcode home: its lock and its door have this name.

static bool name_app(const uint8_t *home, uint64_t home_len) {
    wchar_t *path = t3_wide(home, home_len);
    if (!path) return false;
    CharLowerW(path);
    uint64_t sum = 0xCBF29CE484222325u;
    for (const wchar_t *c = path; *c; c++) sum = (sum ^ (*c == L'/' ? L'\\' : *c)) * 0x100000001B3u;
    free(path);
    swprintf(g_app, 64, L"Bloodcode-%016llx", (unsigned long long)sum);
    return true;
}

// Windows opens a notification's link in a new process that knows nothing of the app's options or environment.
// So the link names the app that showed it.
void t3_shell_sign_link(wchar_t *link, size_t cap) {
    size_t n = wcslen(link);
    if (n && *g_app) swprintf(link + n, cap - n, L"%lsapp=%ls", wcschr(link, L'?') ? L"&" : L"?", g_app);
}

// 1 when our link belongs to the app of another Bloodcode home than `home`, which gets it if it still runs.
// A page can write such a link too. It only ever reaches a window that is open, as any other link does.
int32_t t3_shell_pass_on(const uint8_t *home, uint64_t home_len) {
    uint32_t len = 0;
    uint8_t *link = own_link(&len);
    wchar_t *text = link ? t3_wide(link, len) : NULL;
    const wchar_t *mark = text ? wcsstr(text, L"app=Bloodcode-") : NULL;
    bool other = mark && mark > text && wcschr(L"?&", mark[-1]) && wcslen(mark) == 30 && wcsspn(mark + 14, L"0123456789abcdef") == 16
        && name_app(home, home_len) && wcscmp(mark + 4, g_app) != 0;
    if (other) {
        HWND door = FindWindowExW(HWND_MESSAGE, NULL, L"BloodcodeDoor", mark + 4);
        if (!(door && hand_over(door, link, len)) && !t3_shell_is_quiet())
            MessageBoxW(NULL, L"This belongs to a Bloodcode with a folder of its own, which is not open any more. Open it again the way you did before.", L"Bloodcode (unofficial)", MB_ICONINFORMATION);
    }
    free(text);
    free(link);
    return other;
}

// 1 when this process is the only app of the Bloodcode home; else the running one has been told, and 0.
int32_t t3_shell_claim(const uint8_t *home, uint64_t home_len) {
    t3_shell_prepare();
    if (!name_app(home, home_len)) return 1;
    wchar_t lock[80];
    swprintf(lock, 80, L"Local\\%ls", g_app);
    uint32_t len = 0;
    uint8_t *link = own_link(&len);
    // The other one may just be starting, or ending.
    for (int tries = 0;; tries++) {
        HANDLE held = CreateMutexW(NULL, FALSE, lock);
        if (held && GetLastError() != ERROR_ALREADY_EXISTS) break;
        if (held) CloseHandle(held);
        HWND door = FindWindowExW(HWND_MESSAGE, NULL, L"BloodcodeDoor", g_app);
        if (door && hand_over(door, link, len)) { free(link); return 0; }
        if (tries < 100) { Sleep(100); continue; }
        free(link);
        if (!t3_shell_is_quiet()) MessageBoxW(NULL, L"Bloodcode is already running but does not answer. End it in Task Manager and open it again.", L"Bloodcode (unofficial)", MB_ICONWARNING);
        return 0;
    }
    WNDCLASSW kind = { .lpfnWndProc = door_proc, .hInstance = GetModuleHandleW(NULL), .lpszClassName = L"BloodcodeDoor" };
    RegisterClassW(&kind);
    g_door = CreateWindowExW(0, kind.lpszClassName, g_app, 0, 0, 0, 0, 0, HWND_MESSAGE, NULL, kind.hInstance, NULL);
    keep_link(link, len);
    return 1;
}

// ---- What the window checks press ----
int32_t t3_shell_test_link(const uint8_t *url, uint64_t len) { return g_door && len < 1u << 18 && hand_over(g_door, url, (uint32_t)len) ? 1 : 0; }

int32_t t3_shell_test_press(uint64_t host, float x, float y, uint32_t right) {
    if (!g_win || g_host != host) return 0;
    if (!right && t3_preview_test_press(x, y)) return 1;
    float k = view_scale();
    POINT pt = { lroundf(x * k), lroundf(y * k) }, there = pt;
    ClientToScreen(g_win, &there);
    LPARAM in = MAKELPARAM(pt.x, pt.y), out = MAKELPARAM(there.x, there.y);
    LRESULT part = SendMessageW(g_win, WM_NCHITTEST, 0, out);
    if (part == HTCLIENT) {
        PostMessageW(g_win, right ? WM_RBUTTONDOWN : WM_LBUTTONDOWN, right ? MK_RBUTTON : MK_LBUTTON, in);
        PostMessageW(g_win, right ? WM_RBUTTONUP : WM_LBUTTONUP, 0, in);
    } else if (!right && is_button((WPARAM)part)) {
        PostMessageW(g_win, WM_NCLBUTTONDOWN, (WPARAM)part, out);
        PostMessageW(g_win, WM_NCLBUTTONUP, (WPARAM)part, out);
    } else return 0;
    return 1;
}

// The toolkit asks for the modifiers' state as it reads a key, so it is set for the time of the call.
static void send_key(UINT vk, bool ctrl, bool shift, bool alt, bool win_key, uint32_t text) {
    BYTE before[256], now[256];
    GetKeyboardState(before);
    memcpy(now, before, sizeof now);
    int held[] = { VK_CONTROL, VK_LCONTROL, VK_SHIFT, VK_LSHIFT, VK_MENU, VK_LMENU, VK_LWIN, VK_RWIN, VK_RCONTROL, VK_RSHIFT, VK_RMENU };
    for (size_t i = 0; i < sizeof held / sizeof *held; i++) now[held[i]] = 0;
    if (ctrl) now[VK_CONTROL] = now[VK_LCONTROL] = 0x80;
    if (shift) now[VK_SHIFT] = now[VK_LSHIFT] = 0x80;
    if (alt) now[VK_MENU] = now[VK_LMENU] = 0x80;
    if (win_key) now[VK_LWIN] = 0x80;
    SetKeyboardState(now);
    LPARAM scan = (LPARAM)MapVirtualKeyW(vk, MAPVK_VK_TO_VSC) << 16 | 1;
    if (vk) SendMessageW(g_win, alt && !ctrl ? WM_SYSKEYDOWN : WM_KEYDOWN, vk, scan);
    if (text && !ctrl && !alt && !win_key) {
        if (text >= 0x10000) { SendMessageW(g_win, WM_CHAR, 0xD7C0 + (text >> 10), scan); SendMessageW(g_win, WM_CHAR, 0xDC00 + (text & 0x3FF), scan); }
        else SendMessageW(g_win, WM_CHAR, text, scan);
    }
    SetKeyboardState(before);
    if (vk) SendMessageW(g_win, alt && !ctrl ? WM_SYSKEYUP : WM_KEYUP, vk, scan | (LPARAM)0xC0000000);
}

// `mods` counts 1 Ctrl, which is the Mac's Command, 2 Shift, 4 Alt, 8 the Windows key, its Control.
int32_t t3_shell_test_key(uint64_t host, uint32_t ch, uint32_t mods) {
    if (!g_win || g_host != host) return 0;
    if (t3_preview_test_key(ch, mods)) return 1;
    UINT vk = ch >= 'a' && ch <= 'z' ? ch - 32 : ch == ' ' ? VK_SPACE : ch == '\r' ? VK_RETURN : ch == '\t' ? VK_TAB : ch == 0x1b ? VK_ESCAPE : ch == 0x7f ? VK_BACK
        : ch == 0xF700 ? VK_UP : ch == 0xF701 ? VK_DOWN : ch == 0xF702 ? VK_LEFT : ch == 0xF703 ? VK_RIGHT : 0;
    bool named = vk && (ch < 'a' || ch > 'z'); // The space bar too: the toolkit's pump drops its text.
    send_key(vk, mods & 1, mods & 2, mods & 4, mods & 8, named ? 0 : mods & 2 && ch >= 'a' && ch <= 'z' ? ch - 32 : ch);
    return 1;
}

int32_t t3_shell_test_menu(uint32_t tag) {
    HMENU menu = build_menu();
    bool there = GetMenuState(menu, tag, MF_BYCOMMAND) != (UINT)-1;
    DestroyMenu(menu);
    if (there) run_item(tag);
    return there ? 1 : 0;
}

// 0 presses the minimize button and 1 is a second start of the app; 2 tells whether the window is up,
// 3 whether the hint about Ctrl+Q is. 4 presses Ctrl+Q in a page, on the keyboard itself when the window is in front. A window that nobody sees is not brought back by itself.
int32_t t3_shell_test_window(uint32_t what) {
    if (!g_win) return 0;
    if (what == 0) press_button(g_win, HTMINBUTTON);
    else if (what == 1) { hand_over(g_door, NULL, 0); if (t3_shell_is_unseen()) ShowWindow(g_win, SW_SHOWNOACTIVATE); }
    else if (what == 2) return IsWindowVisible(g_win) && !IsIconic(g_win) ? 1 : 0;
    else if (what == 4) {
        if (GetForegroundWindow() != g_win) return t3_preview_test_key('q', 1) ? 1 : 0;
        const BYTE keys[] = { VK_CONTROL, 'Q', 'Q', VK_CONTROL };
        for (int i = 0; i < 4; i++) keybd_event(keys[i], (BYTE)MapVirtualKeyW(keys[i], MAPVK_VK_TO_VSC), i < 2 ? 0 : KEYEVENTF_KEYUP, 0);
        fprintf(stderr, "Ctrl+Q on the keyboard\n");
    } else return t3_shell_hinting() ? 1 : 0;
    return 1;
}

int32_t t3_shell_test_unseen(void) {
    if (!t3_shell_is_quiet() || !g_win) return 0;
    if (g_seen) return 1;
    DWORD cloaked = 0;
    DwmGetWindowAttribute(g_win, DWMWA_CLOAKED, &cloaked, sizeof cloaked);
    if (!cloaked) fprintf(stderr, "the window is not cloaked\n");
    else if (GetForegroundWindow() == g_win) fprintf(stderr, "the window took the keyboard\n");
    else return 1;
    return 0;
}
