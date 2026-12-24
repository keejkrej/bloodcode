// A window like the toolkit's with the pages of native_preview_win.c in it and nothing of Blood, for
// quick trials on Windows: pages_win_check.exe http://127.0.0.1:PORT/ OUT_DIR
// PORT serves preview_page.mjs. It moves the real pointer and presses real keys.
#include "native_text_win.h"
#include <d3d11.h>
#include <dxgi1_2.h>
#include <math.h>

// What mingw-w64's start-up code expects of its compiler: touch each page of a big stack frame.
__asm__(".globl ___chkstk_ms\n___chkstk_ms:\npushq %rcx\npushq %rax\ncmpq $4096, %rax\nleaq 24(%rsp), %rcx\njb 2f\n1:\nsubq $4096, %rcx\norq $0, (%rcx)\nsubq $4096, %rax\ncmpq $4096, %rax\nja 1b\n2:\nsubq %rax, %rcx\norq $0, (%rcx)\npopq %rax\npopq %rcx\nretq\n");

void *t3_win_window(void);
void t3_shell_preview_start(uint64_t host);
void t3_shell_preview_home(const uint8_t *folder, uint64_t len);
int32_t t3_shell_preview_open(uint64_t tab, const uint8_t *url, uint64_t len);
int32_t t3_shell_preview_do(uint64_t tab, uint32_t what, uint32_t n);
int32_t t3_shell_preview_find(uint64_t tab, uint64_t request, const uint8_t *query, uint64_t len, uint32_t backwards);
void t3_shell_preview_place(uint64_t tab, float x, float y, float w, float h);
uint64_t t3_shell_preview_focused(void);
void t3_shell_preview_focus(uint64_t tab);
int32_t t3_shell_preview_returned(void);
uint64_t t3_shell_preview_take(uint8_t *out, uint64_t cap);
void t3_shell_preview_clear(void);
int32_t t3_shell_preview_run(uint64_t tab, uint64_t ask, uint32_t among, uint32_t acts, const uint8_t *code, uint64_t len);
int32_t t3_shell_preview_press(uint64_t tab, float x, float y, uint32_t times);
int32_t t3_shell_preview_size(uint64_t tab, uint32_t wide, uint32_t high);
int32_t t3_shell_preview_drag(uint64_t tab, uint64_t ask, float x, float y, float to_x, float to_y);
int32_t t3_shell_preview_answer(uint64_t tab, uint32_t yes, uint32_t with_text, const uint8_t *text, uint64_t len);
int32_t t3_shell_preview_files(uint64_t tab, uint32_t ahead, const uint8_t *paths, uint64_t len);
int32_t t3_shell_preview_film(uint64_t tab, uint64_t ask, uint32_t fps, const uint8_t *path, uint64_t len);
int32_t t3_shell_preview_film_end(uint64_t tab, uint64_t ask);
int32_t t3_shell_preview_shot(uint64_t tab, uint64_t ask, const uint8_t *path, uint64_t len);
HRESULT STDAPICALLTYPE DCompositionCreateDevice(IUnknown *gpu, REFIID iid, void **out);

int32_t t3_shell_voice_can(void);
void t3_shell_voice_speak(uint64_t ask, const uint8_t *text, uint64_t len, const uint8_t *language, uint64_t language_len, uint32_t speed);
void t3_shell_voice_listen(uint64_t ask, const uint8_t *language, uint64_t len);
void t3_shell_voice_finish(uint32_t keep);
uint64_t t3_shell_voice_take(uint8_t *out, uint64_t cap);
void t3_pages_inspector(uint64_t tab, const char *method, const char *params);
void t3_pages_hear(uint64_t tab, const char *event);
const char *t3_voice_hears_itself(const char *file, const char *words);

static HWND g_win;
static int g_failed;
static uint64_t g_ask;
static char g_state[8][8192], g_last_key[64], *g_answer, *g_other;
static bool g_ok, g_quiet;
static const char *g_out;
#define LEN(s) (const uint8_t *)(s), strlen(s)

void *t3_win_window(void) { return g_win; }
bool t3_shell_is_quiet(void) { return g_quiet; }
void t3_shell_wake(int32_t why) { (void)why; }
uint64_t blood_ui_post_event(uint64_t host, uint64_t kind, uint64_t mods, int64_t a, int64_t b) {
    (void)host; (void)b;
    if (kind == 7) snprintf(g_last_key, sizeof g_last_key, "%c+%llu", (char)a, (unsigned long long)mods);
    return 1;
}
static void said(const char *what, bool ok, const char *more) { printf("%s %s: %.600s\n", ok ? "ok  " : "FAIL", what, more ? more : ""); fflush(stdout); if (!ok) g_failed++; }

static void news(void) {
    static uint8_t buf[1 << 24];
    uint64_t n;
    while ((n = t3_shell_preview_take(buf, sizeof buf - 1)) != 0) {
        buf[n] = 0;
        const char *json = (const char *)buf;
        uint64_t ask = (uint64_t)number(json, "ask", 0), tab = (uint64_t)number(json, "tab", 0);
        if (ask && ask == g_ask) { free(g_answer); g_answer = words(json, "value"); const char *ok = at(json, "ok", NULL); g_ok = ok && *ok == 't'; }
        else if (at(json, "url", NULL) && tab < 8) snprintf(g_state[tab], sizeof g_state[tab], "%s", json);
        else { free(g_other); g_other = copy(json, n); }
    }
}
static void pump(int ms) {
    for (uint64_t end = GetTickCount64() + (uint64_t)ms; GetTickCount64() < end;) {
        MSG m;
        while (PeekMessageW(&m, NULL, 0, 0, PM_REMOVE)) { TranslateMessage(&m); DispatchMessageW(&m); }
        news();
        MsgWaitForMultipleObjects(0, NULL, FALSE, 10, QS_ALLINPUT);
    }
}
static bool loads(int tab) { const char *p = at(g_state[tab], "loading", NULL); return p && *p == 't'; }
static bool loaded(int tab, int ms) { pump(150); for (; ms > 0 && loads(tab); ms -= 100) pump(100); return !loads(tab); }
static char *title(int tab) { static char *t; free(t); t = words(g_state[tab], "title"); return t ? t : ""; }
static const char *waited(int ms) { for (; ms > 0 && !g_answer; ms -= 50) pump(50); return g_answer ? g_answer : "(no answer)"; }
static const char *js(int tab, bool among, const char *code) {
    free(g_answer);
    g_answer = NULL;
    g_ok = false;
    t3_shell_preview_run((uint64_t)tab, ++g_ask, among, 0, LEN(code));
    return waited(8000);
}
static void js_is(const char *what, int tab, const char *code, const char *want) { const char *got = js(tab, true, code); said(what, !strcmp(got, want), got); }
static bool middle(int tab, const char *id, float *x, float *y) {
    char code[256];
    snprintf(code, sizeof code, "const e = document.getElementById('%s'); e.scrollIntoView({ block: 'nearest' }); const b = e.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }", id);
    const char *got = js(tab, false, code);
    *x = (float)number(got, "x", -1);
    *y = (float)number(got, "y", -1);
    return *x >= 0;
}
static void click(int tab, const char *id) { float x, y; if (middle(tab, id, &x, &y)) t3_shell_preview_press((uint64_t)tab, x, y, 1); pump(250); }

static void shot(const char *folder, const char *name, COLORREF *in, int x, int y) {
    int w = GetSystemMetrics(SM_CXSCREEN), h = GetSystemMetrics(SM_CYSCREEN);
    HDC s = GetDC(NULL), m = CreateCompatibleDC(s);
    BITMAPINFO info = {.bmiHeader = {.biSize = sizeof info.bmiHeader, .biWidth = w, .biHeight = h, .biPlanes = 1, .biBitCount = 32}};
    void *bits = NULL;
    HBITMAP b = CreateDIBSection(m, &info, DIB_RGB_COLORS, &bits, NULL, 0);
    HGDIOBJ was = SelectObject(m, b);
    BitBlt(m, 0, 0, w, h, s, 0, 0, SRCCOPY | CAPTUREBLT);
    if (in) *in = GetPixel(m, x, y);
    char path[600];
    snprintf(path, sizeof path, "%s\\%s.bmp", folder, name);
    FILE *f = fopen(path, "wb");
    if (f) {
        BITMAPFILEHEADER head = {.bfType = 0x4d42, .bfOffBits = sizeof head + sizeof info.bmiHeader};
        head.bfSize = head.bfOffBits + (DWORD)(w * h * 4);
        fwrite(&head, sizeof head, 1, f);
        fwrite(&info.bmiHeader, sizeof info.bmiHeader, 1, f);
        fwrite(bits, 4, (size_t)(w * h), f);
        fclose(f);
    }
    SelectObject(m, was);
    DeleteObject(b);
    DeleteDC(m);
    ReleaseDC(NULL, s);
}

typedef struct Thing { void ***v; } Thing;
#define CALL(o, slot, type, ...) ((HRESULT(STDMETHODCALLTYPE *) type)(*(void ***)(o))[slot])((o), ##__VA_ARGS__)
// The app's drawing: all of the window in blue, by the toolkit's way through DirectComposition.
static bool paint(int w, int h) {
    HMODULE lib = LoadLibraryW(L"d3d11.dll");
    PFN_D3D11_CREATE_DEVICE make = (PFN_D3D11_CREATE_DEVICE)(void *)GetProcAddress(lib, "D3D11CreateDevice");
    ID3D11Device *dev = NULL;
    ID3D11DeviceContext *ctx = NULL;
    IDXGIDevice *dxgi = NULL;
    IDXGIAdapter *adapter = NULL;
    IDXGIFactory2 *factory = NULL;
    IDXGISwapChain1 *chain = NULL;
    ID3D11Texture2D *back = NULL;
    ID3D11RenderTargetView *view = NULL;
    HRESULT ok = make(NULL, D3D_DRIVER_TYPE_WARP, NULL, D3D11_CREATE_DEVICE_BGRA_SUPPORT, NULL, 0, D3D11_SDK_VERSION, &dev, NULL, &ctx);
    if (SUCCEEDED(ok)) ok = ID3D11Device_QueryInterface(dev, &IID_IDXGIDevice, (void **)&dxgi);
    if (SUCCEEDED(ok)) ok = IDXGIDevice_GetAdapter(dxgi, &adapter);
    if (SUCCEEDED(ok)) ok = IDXGIAdapter_GetParent(adapter, &IID_IDXGIFactory2, (void **)&factory);
    DXGI_SWAP_CHAIN_DESC1 d = {.Width = (UINT)w, .Height = (UINT)h, .Format = DXGI_FORMAT_B8G8R8A8_UNORM, .SampleDesc = {1, 0}, .BufferUsage = DXGI_USAGE_RENDER_TARGET_OUTPUT, .BufferCount = 2, .SwapEffect = DXGI_SWAP_EFFECT_FLIP_SEQUENTIAL, .AlphaMode = DXGI_ALPHA_MODE_PREMULTIPLIED};
    if (SUCCEEDED(ok)) ok = IDXGIFactory2_CreateSwapChainForComposition(factory, (IUnknown *)dev, &d, NULL, &chain);
    if (SUCCEEDED(ok)) ok = IDXGISwapChain1_GetBuffer(chain, 0, &IID_ID3D11Texture2D, (void **)&back);
    if (SUCCEEDED(ok)) ok = ID3D11Device_CreateRenderTargetView(dev, (ID3D11Resource *)back, NULL, &view);
    if (FAILED(ok)) return false;
    ID3D11DeviceContext_ClearRenderTargetView(ctx, view, ((const FLOAT[4]){0.1f, 0.2f, 0.8f, 1.0f}));
    IDXGISwapChain1_Present(chain, 0, 0);
    static const GUID device_iid = {0xC37EA93A, 0xE7AA, 0x450D, {0xB1, 0x6F, 0x97, 0x46, 0xCB, 0x04, 0x07, 0xF3}};
    void *comp = NULL, *target = NULL, *visual = NULL;
    ok = DCompositionCreateDevice(NULL, &device_iid, &comp);
    if (SUCCEEDED(ok)) ok = CALL(comp, 6, (void *, HWND, BOOL, void **), g_win, TRUE, &target);
    if (SUCCEEDED(ok)) ok = CALL(comp, 7, (void *, void **), &visual);
    if (SUCCEEDED(ok)) ok = CALL(visual, 15, (void *, void *), chain);
    if (SUCCEEDED(ok)) ok = CALL(target, 3, (void *, void *), visual);
    if (SUCCEEDED(ok)) ok = CALL(comp, 3, (void *));
    return SUCCEEDED(ok);
}

static void key(WORD vk, bool ctrl) {
    INPUT in[4] = {0};
    int n = 0;
    if (ctrl) in[n++] = (INPUT){.type = INPUT_KEYBOARD, .ki = {.wVk = VK_CONTROL}};
    in[n++] = (INPUT){.type = INPUT_KEYBOARD, .ki = {.wVk = vk}};
    in[n++] = (INPUT){.type = INPUT_KEYBOARD, .ki = {.wVk = vk, .dwFlags = KEYEVENTF_KEYUP}};
    if (ctrl) in[n++] = (INPUT){.type = INPUT_KEYBOARD, .ki = {.wVk = VK_CONTROL, .dwFlags = KEYEVENTF_KEYUP}};
    SendInput((UINT)n, in, sizeof *in);
    pump(80);
}
static void real_click(int x, int y) {
    POINT p = {x, y};
    ClientToScreen(g_win, &p);
    SetCursorPos(p.x, p.y);
    pump(50);
    INPUT in[2] = {{.type = INPUT_MOUSE, .mi = {.dwFlags = MOUSEEVENTF_LEFTDOWN}}, {.type = INPUT_MOUSE, .mi = {.dwFlags = MOUSEEVENTF_LEFTUP}}};
    SendInput(1, in, sizeof *in);
    pump(60);
    SendInput(1, in + 1, sizeof *in);
    pump(300);
}
static void drags(const char *site) {
    static const char *const ends[] = {"dragCancel", "drop", "", "none"};
    char t[600];
    float x, y, to_x, to_y;
    for (int i = 0; i < 4; i++) {
        t3_shell_preview_open(5, LEN(site));
        t3_shell_preview_place(5, 240.0f, 60.0f, 640.0f, 520.0f);
        for (int n = 0; n < 60 && strcmp(title(5), "Test page"); n++) pump(100);
        loaded(5, 5000);
        t3_pages_hear(5, "Input.dragIntercepted");
        middle(5, "bin", &to_x, &to_y);
        middle(5, "card", &x, &y);
        printf("   -- a drag that ends with '%s'\n", ends[i]);
        t3_pages_inspector(5, "Input.setInterceptDrags", i == 3 ? "{\"enabled\":false}" : "{\"enabled\":true}");
#define MOUSE(type, x, y, down) snprintf(t, sizeof t, "{\"type\":\"%s\",\"x\":%.0f,\"y\":%.0f,\"button\":\"left\",\"buttons\":%d,\"clickCount\":1}", type, x, y, down); t3_pages_inspector(5, "Input.dispatchMouseEvent", t); pump(100)
        MOUSE("mousePressed", x, y, 1);
        for (int n = 1; n <= 5; n++) { MOUSE("mouseMoved", x + (to_x - x) * n / 5, y + (to_y - y) * n / 5, 1); }
        if (i < 2) for (int n = 0; n < 2; n++) {
            snprintf(t, sizeof t, "{\"type\":\"%s\",\"x\":%.0f,\"y\":%.0f,\"data\":{\"items\":[{\"mimeType\":\"text/plain\",\"data\":\"the card\"}],\"dragOperationsMask\":1}}", n ? ends[i] : "dragEnter", to_x, to_y);
            t3_pages_inspector(5, "Input.dispatchDragEvent", t);
            pump(100);
        }
        MOUSE("mouseReleased", to_x, to_y, 0);
        t3_pages_inspector(5, "Input.setInterceptDrags", "{\"enabled\":false}");
        pump(200);
        printf("     the bin has %s\n", js(5, true, "return log.bin"));
        click(5, "press");
        printf("     and a click after it: %s\n", title(5));
        shot(g_out, i == 3 ? "10-drag" : "10-drag-cut", NULL, 0, 0);
        t3_shell_preview_do(5, 5, 0);
        pump(200);
    }
}
static BOOL CALLBACK list_child(HWND w, LPARAM l) {
    (void)l;
    wchar_t name[80];
    RECT r;
    GetClassNameW(w, name, 80);
    GetWindowRect(w, &r);
    printf("     child %ls %ld,%ld %ldx%ld visible %d ex %lx\n", name, r.left, r.top, r.right - r.left, r.bottom - r.top, IsWindowVisible(w), (unsigned long)GetWindowLongPtrW(w, GWL_EXSTYLE));
    return TRUE;
}
static LRESULT CALLBACK proc(HWND w, UINT m, WPARAM a, LPARAM b) { return DefWindowProcW(w, m, a, b); }

// Runs until the voice says one of two things.
static const char *voice_says(const char *one, const char *two, int ms) {
    static char last[4096], all[8192];
    all[0] = 0;
    for (; ms > 0; ms -= 20) {
        uint64_t n;
        while ((n = t3_shell_voice_take((uint8_t *)last, sizeof last - 1)) != 0) {
            last[n] = 0;
            if (!strstr(last, "\"level\"") && strlen(all) + n + 2 < sizeof all) { strcat(all, last); strcat(all, " "); }
            if (strstr(last, one) || strstr(last, two)) return all;
        }
        pump(20);
    }
    return all;
}
static void voices(const char *out) {
    char file[600], more[80];
    bool was = g_quiet;
    snprintf(more, sizeof more, "%d", (int)t3_shell_voice_can());
    said("the voices and ears of this Windows (1 both, 2 only reading, 3 only dictation)", more[0] != '0', more);
    snprintf(file, sizeof file, "%s\\said.wav", out);
    const char *why = t3_voice_hears_itself(file, "Please open the window and close the door.");
    if (why) said("dictation", false, why);
    else { const char *got = voice_says("\"end\"", "\"fail\"", 30000); said("dictation of what the voice said", strstr(got, "window") && strstr(got, "\"end\""), got); }
    g_quiet = false;
    t3_shell_voice_listen(7, LEN("en-US"));
    pump(500);
    t3_shell_voice_finish(1);
    printf("     the microphone here: %s\n", voice_says("\"end\"", "\"fail\"", 8000));
    t3_shell_voice_listen(8, LEN("xx-YY"));
    said("a language it does not know", strstr(voice_says("\"end\"", "\"fail\"", 2000), "no-language") != NULL, "");
    g_quiet = true;
    uint64_t began = GetTickCount64();
    t3_shell_voice_speak(9, LEN("This is read into memory."), LEN(""), 150);
    const char *got = voice_says("\"spoken\"", "\"mute\"", 10000);
    said("reading into memory", strstr(got, "spoken") != NULL, got);
    printf("     after %llu ms\n", (unsigned long long)(GetTickCount64() - began));
    t3_shell_voice_listen(10, LEN(""));
    pump(2200);
    t3_shell_voice_finish(1);
    got = voice_says("\"end\"", "\"fail\"", 3000);
    said("the made-up dictation of the checks", strstr(got, "Add a test.") && strstr(got, "For the parser."), got);
    g_quiet = was;
}

int main(int argc, char **argv) {
    if (argc < 3) return 2;
    const char *site = argv[1], *out = argv[2];
    g_out = out;
    char path[600], home[600], two[300];
    float x, y, to_x, to_y;
    g_quiet = argc > 3 && !strcmp(argv[3], "quiet");
    SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    CoInitializeEx(NULL, COINIT_APARTMENTTHREADED);
    RegisterClassExW(&(WNDCLASSEXW){.cbSize = sizeof(WNDCLASSEXW), .style = CS_HREDRAW | CS_VREDRAW, .lpfnWndProc = proc, .hInstance = GetModuleHandleW(NULL), .lpszClassName = L"BloodUiWindowClass"});
    g_win = CreateWindowExW(WS_EX_NOREDIRECTIONBITMAP, L"BloodUiWindowClass", L"Pages", WS_OVERLAPPEDWINDOW, 20, 20, 960, 680, NULL, NULL, GetModuleHandleW(NULL), NULL);
    said("a window that draws itself", paint(960, 680), "");
    ShowWindow(g_win, SW_SHOW);
    SetForegroundWindow(g_win);
    pump(300);
    said("it is in front", GetForegroundWindow() == g_win, "");
    snprintf(home, sizeof home, "%s\\home\\browser", out);
    t3_shell_preview_home(LEN(home));
    t3_shell_preview_start(1);
    COLORREF c = 0;

    uint64_t began = GetTickCount64();
    said("it takes an address", t3_shell_preview_open(1, LEN(site)) == 1, "");
    t3_shell_preview_place(1, 240.0f, 60.0f, 640.0f, 520.0f);
    for (int i = 0; i < 300 && strcmp(title(1), "Test page"); i++) pump(100);
    loaded(1, 5000);
    snprintf(two, sizeof two, "%llu ms, %s", (unsigned long long)(GetTickCount64() - began), g_state[1]);
    said("a page opens", !strcmp(title(1), "Test page"), two);
    if (g_failed) { shot(out, "0-none", NULL, 0, 0); return 1; }
    pump(800);
    EnumChildWindows(g_win, list_child, 0);
    POINT in = {240 + 600, 60 + 300}, beside = {100, 300};
    ClientToScreen(g_win, &in);
    ClientToScreen(g_win, &beside);
    shot(out, "1-page", &c, in.x, in.y);
    snprintf(two, sizeof two, "%06lx", (unsigned long)c);
    said("it lies over the app's drawing", c == 0xffffff, two);
    shot(out, "1-page", &c, beside.x, beside.y);
    snprintf(two, sizeof two, "%06lx", (unsigned long)c);
    said("which is seen beside it", (c & 0xff0000) > 0x900000 && (c & 0xff) < 0x60, two);

    js_is("a script", 1, "const n = 6; return Promise.resolve(n * 7)", "42");
    js(1, false, "globalThis.kept = 'yes'");
    said("a world apart from the page's", !strcmp(js(1, false, "return kept"), "\"yes\"") && !strcmp(js(1, true, "return typeof kept"), "\"undefined\""), g_answer);
    js(1, true, "throw new Error('no way')");
    said("a script's error", !g_ok && g_answer && !strcmp(g_answer, "Error: no way"), g_answer);
    js_is("no way to the app", 1, "return [typeof chrome === 'undefined' || !chrome.webview ? 'none' : (() => { try { chrome.webview.postMessage('x'); return 'posts' } catch (e) { return String(e) } })(), typeof require].join()", "\"posts,undefined\"");
    js_is("sizes", 1, "return [innerWidth, innerHeight, devicePixelRatio].join()", "\"640,520,1\"");

    t3_shell_preview_focus(1);
    pump(400);
    said("the app gives it the keys", t3_shell_preview_focused() == 1, "");
    middle(1, "press", &x, &y);
    real_click(240 + (int)x, 60 + (int)y);
    said("the user's click", !strcmp(title(1), "Pressed 1"), title(1));
    middle(1, "name", &x, &y);
    real_click(240 + (int)x, 60 + (int)y);
    said("and the keys follow it", t3_shell_preview_focused() == 1, "");
    for (const char *p = "BLOOD"; *p; p++) key((WORD)*p, false);
    js_is("the user's typing", 1, "return said.textContent", "\"Hello blood\"");
    key('L', true);
    pump(300);
    said("a chord goes to the app", !strcmp(g_last_key, "l+1") && t3_shell_preview_focused() == 0 && GetFocus() == g_win, g_last_key);
    said("which is told when it is through", t3_shell_preview_returned() == 1, "");
    js(1, true, "document.getElementById('name').focus(); window.focus(); return 1");
    pump(300);
    said("a script cannot take the keys", t3_shell_preview_focused() == 0 && GetFocus() == g_win, "");
    t3_shell_preview_focus(1);
    pump(300);
    real_click(100, 300);
    said("a click beside it brings them back", t3_shell_preview_focused() == 0 && GetFocus() == g_win, "");

    click(1, "press");
    said("an agent's click", !strcmp(title(1), "Pressed 2") && GetFocus() == g_win, title(1));
    js_is("is trusted", 1, "return trusted", "true");
    middle(1, "spot", &x, &y);
    t3_shell_preview_press(1, x, y, 0);
    pump(200);
    js_is("hovering", 1, "return [log.spot, spot.matches(':hover')].join()", "\"true,true\"");
    js(1, true, "for (const t of ['mousedown', 'mouseup', 'mousemove', 'click']) addEventListener(t, (e) => { window.heard_ = (window.heard_ || '') + [t[5] || t, Math.round(e.clientX), Math.round(e.clientY), e.buttons].join() + ' ' }, true); return 1");
    middle(1, "slot", &to_x, &to_y);
    middle(1, "knob", &x, &y);
    printf("     from %.0f,%.0f to %.0f,%.0f\n", x, y, to_x, to_y);
    free(g_answer);
    g_answer = NULL;
    t3_shell_preview_drag(1, ++g_ask, x, y, to_x, to_y);
    waited(4000);
    js_is("dragging", 1, "return log.knob", "152");
    printf("     heard %.900s\n", js(1, true, "const h = heard_; heard_ = ''; return h"));
    click(1, "press");
    said("and the mouse works on", !strcmp(title(1), "Pressed 3"), title(1));

    click(1, "choose");
    pump(300);
    said("a picker waits for its agent", number(g_state[1], "picks", 0) == 1, g_state[1]);
    snprintf(path, sizeof path, "%s\\two.txt", out);
    FILE *f = fopen(path, "wb");
    if (f) { fputs("two\n", f); fclose(f); }
    t3_shell_preview_files(1, 0, (const uint8_t *)path, strlen(path) + 1);
    pump(500);
    js_is("and takes its file", 1, "return log.hidden", "\"two.txt=two\"");
    t3_shell_preview_files(1, 1, (const uint8_t *)path, strlen(path) + 1);
    const char *pick = "document.getElementById('files').click(); return null";
    t3_shell_preview_run(1, ++g_ask, 0, 1, LEN(pick));
    pump(800);
    js_is("files chosen ahead", 1, "return log.files", "\"two.txt=two\"");
    click(1, "ask");
    pump(300);
    said("a prompt waits for its agent", strstr(g_state[1], "\"dialog\":\"prompt\"") && strstr(g_state[1], "\"dialogDefault\":\"nobody\""), g_state[1]);
    shot(out, "2-prompt", NULL, 0, 0);
    t3_shell_preview_answer(1, 1, 1, LEN("Ada"));
    js_is("and gets its answer", 1, "return log.ask", "\"Ada\"");

    free(g_other); g_other = NULL;
    click(1, "tab");
    pump(300);
    said("a new window is told as a popup", g_other && strstr(g_other, "popup"), g_other);
    free(g_other); g_other = NULL;
    click(1, "mail");
    pump(500);
    said("another app's address is refused", g_other && strstr(g_other, "\"refused\":\"mailto\""), g_other);
    free(g_other); g_other = NULL;
    click(1, "load");
    pump(800);
    said("a download is refused", g_other && strstr(g_other, "\"refused\":\"download\""), g_state[1]);
    click(1, "file");
    pump(500);
    said("a file is not opened", !strcmp(title(1), "Pressed 3"), g_state[1]);
    click(1, "moved");
    pump(800);
    said("nor by a redirect", !strstr(g_state[1], "file:"), g_state[1]);
    t3_shell_preview_open(1, LEN(site));
    loaded(1, 8000);
    pump(300);

    snprintf(path, sizeof path, "%s\\3-shot.png", out);
    free(g_answer); g_answer = NULL;
    t3_shell_preview_shot(1, ++g_ask, LEN(path));
    said("a picture", !strcmp(waited(8000), "640x520"), g_answer);
    free(g_answer); g_answer = NULL;
    t3_shell_preview_shot(1, ++g_ask, LEN(""));
    waited(8000);
    said("a picture for an agent", g_answer && strstr(g_answer, "\"width\":640,\"height\":520,\"data\":\"iVBOR"), g_answer);
    t3_shell_preview_find(1, 5, LEN("everything"), 0);
    pump(400);
    said("find", g_other && strstr(g_other, "\"found\":true"), g_other);
    t3_shell_preview_find(1, 6, LEN("qqq"), 0);
    pump(400);
    said("find nothing", g_other && strstr(g_other, "\"found\":false"), g_other);
    t3_shell_preview_do(1, 7, 2);
    pump(200);
    js_is("dark", 1, "return matchMedia('(prefers-color-scheme: dark)').matches", "true");
    t3_shell_preview_do(1, 7, 0);

    t3_shell_preview_size(1, 844, 390);
    pump(500);
    js_is("laid out for a phone", 1, "return [innerWidth, innerHeight].join()", "\"844,390\"");
    js(1, true, "window.heard_ = ''; addEventListener('mousedown', (e) => { window.heard_ = [e.clientX, e.clientY].join() }, true); return 1");
    click(1, "press");
    middle(1, "press", &x, &y);
    printf("     pressed %.1f,%.1f, heard %s\n", x, y, js(1, true, "return heard_"));
    said("where a click hits", !strcmp(title(1), "Pressed 1"), title(1));
    shot(out, "4-phone", NULL, 0, 0);
    t3_shell_preview_size(1, 0, 0);

    snprintf(path, sizeof path, "%s\\film.mp4", out);
    free(g_answer); g_answer = NULL;
    said("a film starts", t3_shell_preview_film(1, ++g_ask, 30, LEN(path)) == 1, waited(3000));
    pump(1000);
    t3_shell_preview_place(0, 0, 0, 0, 0);
    pump(500);
    shot(out, "5-hidden", &c, in.x, in.y);
    snprintf(two, sizeof two, "%06lx", (unsigned long)c);
    said("a hidden page is gone from sight", (c & 0xff0000) > 0x900000 && (c & 0xff) < 0x60, two);
    click(1, "press");
    said("an agent clicks in it", !strcmp(title(1), "Pressed 2"), title(1));
    js_is("it is awake", 1, "const n = frames_; await new Promise(r => setTimeout(r, 500)); return frames_ - n > 5", "true");
    pump(700);
    free(g_answer); g_answer = NULL;
    t3_shell_preview_film_end(1, ++g_ask);
    waited(8000);
    said("the film is saved", g_ok, g_answer);
    snprintf(path, sizeof path, "%s\\6-hidden.png", out);
    free(g_answer); g_answer = NULL;
    t3_shell_preview_shot(1, ++g_ask, LEN(path));
    waited(8000);
    said("a picture of it", g_ok, g_answer);
    snprintf(two, sizeof two, "%stwo", site);
    t3_shell_preview_open(2, LEN(two));
    for (int i = 0; i < 100 && strcmp(title(2), "Second page"); i++) pump(100);
    said("a page opens unseen", !strcmp(title(2), "Second page"), g_state[2]);
    pump(200);
    snprintf(path, sizeof path, "%s\\7-second.png", out);
    free(g_answer); g_answer = NULL;
    t3_shell_preview_shot(2, ++g_ask, LEN(path));
    waited(8000);
    said("and gives a picture", g_ok, g_answer);
    t3_shell_preview_open(2, LEN("http://127.0.0.1:49151/"));
    loaded(2, 8000);
    said("no server", number(g_state[2], "code", 0) == -1004, g_state[2]);
    t3_shell_preview_open(2, LEN("http://nowhere.invalid/"));
    loaded(2, 20000);
    said("no such name", number(g_state[2], "code", 0) == -1003, g_state[2]);
    t3_shell_preview_do(2, 5, 0);
    t3_shell_preview_place(1, 240.0f, 60.0f, 640.0f, 520.0f);
    pump(300);
    SetWindowPos(g_win, NULL, 60, 40, 1000, 720, SWP_NOZORDER);
    pump(500);
    shot(out, "8-moved", NULL, 0, 0);
    js_is("it follows the window's size", 1, "return [innerWidth, innerHeight].join()", "\"640,560\"");
    t3_shell_preview_clear();
    pump(1000);
    js_is("clearing", 1, "return document.cookie", "\"\"");
    if (!g_quiet) {
        const char *ask = "setTimeout(() => { log.sure = confirm('Really?') }, 10); return 1";
        t3_shell_preview_run(1, ++g_ask, 1, 0, LEN(ask));
        pump(1200);
        shot(out, "9-dialog", NULL, 0, 0);
        key(VK_RETURN, false);
        pump(500);
        js_is("the user answers a dialog", 1, "return log.sure", "true");
    }
    t3_shell_preview_do(1, 5, 0);
    pump(500);
    drags(site);
    voices(out);
    DestroyWindow(g_win);
    pump(500);
    printf("%d failed\n", g_failed);
    return g_failed ? 1 : 0;
}
