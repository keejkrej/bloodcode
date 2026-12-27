// Files and pictures of the Windows window: what is dropped on it, thumbnails, files opened in their
// own app, and the hint that is drawn over it.
#include "native_win.h"
#include <dwmapi.h>
#include <math.h>
#include <sddl.h>
#include <shellapi.h>
#include <shlobj.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <wincodec.h>

// ---- Dropped files, which wait here until the main loop takes them ----
enum { MAX_DROPPED = 64 };
static bool g_drop_ok, g_drop_over, g_drop_files;
static struct { uint8_t *at; uint32_t len; } g_dropped[MAX_DROPPED];
static uint32_t g_waiting;

void t3_shell_accept_drops(uint32_t yes) { g_drop_ok = yes != 0; }
int32_t t3_shell_drop_over(void) { return g_drop_over ? 1 : 0; }

uint64_t t3_shell_take_drop(uint8_t *out, uint64_t cap) {
    uint64_t took = 0;
    while (g_waiting > 0 && took == 0) {
        uint8_t *at = g_dropped[0].at;
        uint32_t len = g_dropped[0].len;
        memmove(g_dropped, g_dropped + 1, --g_waiting * sizeof *g_dropped);
        if (len <= cap) { memcpy(out, at, len); took = len; }
        free(at);
    }
    return took;
}

static void drop_news(bool over) { g_drop_over = over; t3_shell_wake(EV_WAKE_DROP); }

static FORMATETC FILES = { CF_HDROP, NULL, DVASPECT_CONTENT, -1, TYMED_HGLOBAL };

static HRESULT STDMETHODCALLTYPE drop_query(IDropTarget *self, REFIID iid, void **out) {
    bool ours = IsEqualIID(iid, &IID_IUnknown) || IsEqualIID(iid, &IID_IDropTarget);
    *out = ours ? self : NULL;
    return ours ? S_OK : E_NOINTERFACE;
}
// It lives as long as the app.
static ULONG STDMETHODCALLTYPE drop_ref(IDropTarget *self) { (void)self; return 1; }

static DWORD drop_effect(DWORD can) { return g_drop_ok && g_drop_files && (can & DROPEFFECT_COPY) ? DROPEFFECT_COPY : DROPEFFECT_NONE; }

static HRESULT STDMETHODCALLTYPE drop_enter(IDropTarget *self, IDataObject *what, DWORD keys, POINTL at, DWORD *effect) {
    (void)self; (void)keys; (void)at;
    g_drop_files = what && IDataObject_QueryGetData(what, &FILES) == S_OK;
    *effect = drop_effect(*effect);
    if (*effect != DROPEFFECT_NONE) drop_news(true);
    return S_OK;
}
static HRESULT STDMETHODCALLTYPE drop_move(IDropTarget *self, DWORD keys, POINTL at, DWORD *effect) {
    (void)self; (void)keys; (void)at;
    *effect = drop_effect(*effect);
    if (g_drop_over != (*effect != DROPEFFECT_NONE)) drop_news(!g_drop_over);
    return S_OK;
}
static HRESULT STDMETHODCALLTYPE drop_leave(IDropTarget *self) { (void)self; drop_news(false); return S_OK; }

static HRESULT STDMETHODCALLTYPE drop_done(IDropTarget *self, IDataObject *what, DWORD keys, POINTL at, DWORD *effect) {
    (void)self; (void)keys; (void)at;
    *effect = drop_effect(*effect);
    STGMEDIUM got;
    if (*effect != DROPEFFECT_NONE && SUCCEEDED(IDataObject_GetData(what, &FILES, &got))) {
        HDROP files = (HDROP)got.hGlobal;
        UINT n = DragQueryFileW(files, 0xFFFFFFFF, NULL, 0);
        for (UINT i = 0; i < n && g_waiting < MAX_DROPPED; i++) {
            UINT size = DragQueryFileW(files, i, NULL, 0) + 1;
            wchar_t *path = calloc(size, sizeof *path);
            uint32_t len = 0;
            uint8_t *text = path && DragQueryFileW(files, i, path, size) ? t3_narrow(path, &len) : NULL;
            free(path);
            if (!text) continue;
            g_dropped[g_waiting].at = text;
            g_dropped[g_waiting++].len = len;
        }
        ReleaseStgMedium(&got);
    }
    drop_news(false);
    return S_OK;
}

static IDropTargetVtbl DROP_CALLS = { drop_query, drop_ref, drop_ref, drop_enter, drop_move, drop_leave, drop_done };
static IDropTarget g_target = { &DROP_CALLS };

// The toolkit has COM on this thread but not the part of it that drags need.
static HRESULT g_taking = E_FAIL;
void t3_shell_take_drops(HWND win) {
    g_taking = OleInitialize(NULL);
    if (SUCCEEDED(g_taking)) g_taking = RegisterDragDrop(win, &g_target);
    if (FAILED(g_taking)) fprintf(stderr, "t3desktop: files cannot be dropped on the window (0x%08lx)\n", (unsigned long)g_taking);
}

// Goes through what a drag from Explorer would call, with Explorer's own object for the file.
int32_t t3_shell_test_drop(const uint8_t *path, uint64_t len, uint32_t step) {
    wchar_t *wide = SUCCEEDED(g_taking) ? t3_wide(path, len) : NULL;
    if (!wide) return 0;
    for (wchar_t *c = wide; *c; c++) if (*c == L'/') *c = L'\\';
    IShellItem *item = NULL;
    IDataObject *what = NULL;
    if (SUCCEEDED(SHCreateItemFromParsingName(wide, NULL, &IID_IShellItem, (void **)&item))) IShellItem_BindToHandler(item, NULL, &BHID_DataObject, &IID_IDataObject, (void **)&what);
    free(wide);
    if (item) IShellItem_Release(item);
    if (!what) return 0;
    DWORD effect = DROPEFFECT_COPY | DROPEFFECT_MOVE;
    POINTL at = { 0, 0 };
    if (step == 0) IDropTarget_DragEnter(&g_target, what, MK_LBUTTON, at, &effect);
    else if (step == 1) { g_drop_files = true; IDropTarget_Drop(&g_target, what, 0, at, &effect); }
    else { IDropTarget_DragLeave(&g_target); effect = DROPEFFECT_COPY; }
    IDataObject_Release(what);
    return effect == DROPEFFECT_COPY ? 1 : 0;
}

int32_t t3_shell_open_file(const uint8_t *path, uint64_t len) {
    if (t3_shell_is_quiet()) return 0;
    wchar_t *wide = t3_wide(path, len);
    if (!wide) return 0;
    SHELLEXECUTEINFOW how = { .cbSize = sizeof how, .fMask = SEE_MASK_NOASYNC | SEE_MASK_FLAG_NO_UI, .lpVerb = L"open", .lpFile = wide, .nShow = SW_SHOWNORMAL };
    BOOL ok = ShellExecuteExW(&how);
    free(wide);
    return ok ? 1 : 0;
}

// ---- Thumbnails ----
#define DROP(x) do { if (x) { (x)->lpVtbl->Release(x); (x) = NULL; } } while (0)

// How far a pixel of the `side` wide square is inside its rounded corners, 0 to 255.
static uint32_t inside(uint32_t x, uint32_t y, uint32_t w, uint32_t h, float r) {
    float cx = (float)x + 0.5f, cy = (float)y + 0.5f;
    float dx = fmaxf(fmaxf(r - cx, cx - ((float)w - r)), 0.0f), dy = fmaxf(fmaxf(r - cy, cy - ((float)h - r)), 0.0f);
    float in = r - sqrtf(dx * dx + dy * dy) + 0.5f;
    return in >= 1.0f ? 255 : in <= 0.0f ? 0 : (uint32_t)(in * 255.0f);
}

// Which way a camera held the picture, from its Exif data: 1 to 8.
static UINT turn_of(IWICBitmapFrameDecode *frame) {
    IWICMetadataQueryReader *about = NULL;
    PROPVARIANT v;
    UINT turn = 1;
    PropVariantInit(&v);
    if (SUCCEEDED(IWICBitmapFrameDecode_GetMetadataQueryReader(frame, &about)) && SUCCEEDED(IWICMetadataQueryReader_GetMetadataByName(about, L"System.Photo.Orientation", &v)) && v.vt == VT_UI2) turn = v.uiVal;
    PropVariantClear(&v);
    DROP(about);
    return turn;
}

int32_t t3_shell_thumbnail(const uint8_t *path, uint64_t len, uint32_t side, uint8_t *out, uint64_t cap) {
    if (side == 0 || side > 1024 || cap < (uint64_t)side * side * 4) return 0;
    wchar_t *wide = t3_wide(path, len);
    if (!wide) return 0;
    IWICImagingFactory *wic = NULL;
    IWICBitmapDecoder *file = NULL;
    IWICBitmapFrameDecode *frame = NULL;
    IWICFormatConverter *plain = NULL;
    IWICBitmapScaler *fitted = NULL;
    IWICBitmapFlipRotator *up = NULL;
    UINT w = 0, h = 0;
    int32_t ok = 0;
    if (FAILED(CoCreateInstance(&CLSID_WICImagingFactory, NULL, CLSCTX_INPROC_SERVER, &IID_IWICImagingFactory, (void **)&wic))) goto done;
    if (FAILED(IWICImagingFactory_CreateDecoderFromFilename(wic, wide, NULL, GENERIC_READ, WICDecodeMetadataCacheOnDemand, &file))) goto done;
    if (FAILED(IWICBitmapDecoder_GetFrame(file, 0, &frame)) || FAILED(IWICBitmapFrameDecode_GetSize(frame, &w, &h))) goto done;
    // A small file can claim a huge picture; 150 megapixels is more than any camera's.
    if (w == 0 || h == 0 || (double)w * h > 150e6) goto done;
    UINT turn = turn_of(frame);
    if (FAILED(IWICImagingFactory_CreateFormatConverter(wic, &plain)) || FAILED(IWICImagingFactory_CreateBitmapScaler(wic, &fitted)) || FAILED(IWICImagingFactory_CreateBitmapFlipRotator(wic, &up))) goto done;
    // Premultiplied while it is scaled, or see-through parts would color the edges. Blue first, for the scaler gives
    // that whatever it takes.
    if (FAILED(IWICFormatConverter_Initialize(plain, (IWICBitmapSource *)frame, &GUID_WICPixelFormat32bppPBGRA, WICBitmapDitherTypeNone, NULL, 0.0, WICBitmapPaletteTypeCustom))) goto done;
    // The short side fills the square. A very long strip is a little blurred instead of huge.
    double k = (double)side / (w < h ? w : h), longest = (w > h ? w : h) * k;
    UINT sw = (UINT)fmax(1.0, ceil(w * k)), sh = (UINT)fmax(1.0, ceil(h * k));
    if (longest > side * 64.0) goto done;
    if (FAILED(IWICBitmapScaler_Initialize(fitted, (IWICBitmapSource *)plain, sw, sh, WICBitmapInterpolationModeFant))) goto done;
    static const WICBitmapTransformOptions UP[9] = {
        WICBitmapTransformRotate0, WICBitmapTransformRotate0, WICBitmapTransformFlipHorizontal, WICBitmapTransformRotate180, WICBitmapTransformFlipVertical,
        WICBitmapTransformRotate270 | WICBitmapTransformFlipHorizontal, WICBitmapTransformRotate90, WICBitmapTransformRotate90 | WICBitmapTransformFlipHorizontal, WICBitmapTransformRotate270 };
    if (FAILED(IWICBitmapFlipRotator_Initialize(up, (IWICBitmapSource *)fitted, UP[turn <= 8 ? turn : 1]))) goto done;
    IWICBitmapFlipRotator_GetSize(up, &sw, &sh);
    if (sw < side || sh < side) goto done;
    WICRect middle = { (INT)(sw - side) / 2, (INT)(sh - side) / 2, (INT)side, (INT)side };
    if (FAILED(IWICBitmapFlipRotator_CopyPixels(up, &middle, side * 4, side * side * 4, out))) goto done;
    // The renderer wants red first and straight alpha.
    for (uint32_t y = 0; y < side; y++) for (uint32_t x = 0; x < side; x++) {
        uint8_t *p = out + ((size_t)y * side + x) * 4;
        uint32_t a = p[3];
        uint8_t blue = p[0];
        p[0] = p[2];
        p[2] = blue;
        if (a != 0 && a != 255) for (int c = 0; c < 3; c++) { uint32_t v = (p[c] * 255u + a / 2) / a; p[c] = (uint8_t)(v > 255 ? 255 : v); }
        p[3] = (uint8_t)(a * inside(x, y, side, side, (float)side / 11.2f) / 255);
    }
    ok = 1;
done:
    DROP(up); DROP(fitted); DROP(plain); DROP(frame); DROP(file); DROP(wic);
    free(wide);
    return ok;
}

// ---- A hint in a pill over the window, as the original has it for its quit key ----
static HWND g_pill;

bool t3_shell_hinting(void) { return g_pill != NULL; }

void t3_shell_hint(HWND over, const wchar_t *text) {
    if (g_pill) { DestroyWindow(g_pill); g_pill = NULL; }
    if (!text) return;
    BOOL dark = FALSE;
    DwmGetWindowAttribute(over, 20 /* DWMWA_USE_IMMERSIVE_DARK_MODE */, &dark, sizeof dark);
    float k = (float)GetDpiForWindow(over) / 96.0f;
    HDC screen = GetDC(NULL), dc = CreateCompatibleDC(screen);
    HFONT font = CreateFontW(-lroundf(22.0f * k), 0, 0, 0, FW_BOLD, FALSE, FALSE, FALSE, DEFAULT_CHARSET, 0, 0, ANTIALIASED_QUALITY, 0, L"Segoe UI");
    HGDIOBJ old_font = SelectObject(dc, font);
    SIZE in = { 0 };
    int n = (int)wcslen(text);
    GetTextExtentPoint32W(dc, text, n, &in);
    LONG pad_x = lroundf(32.0f * k), pad_y = lroundf(16.0f * k);
    SIZE all = { in.cx + 2 * pad_x, in.cy + 2 * pad_y };
    BITMAPINFO about = { .bmiHeader = { .biSize = sizeof(BITMAPINFOHEADER), .biWidth = all.cx, .biHeight = -all.cy, .biPlanes = 1, .biBitCount = 32 } };
    uint8_t *px = NULL;
    HBITMAP map = CreateDIBSection(dc, &about, DIB_RGB_COLORS, (void **)&px, NULL, 0);
    HGDIOBJ old_map = SelectObject(dc, map);
    // White on black first, which gives how much of each pixel is letter.
    SetBkMode(dc, TRANSPARENT);
    SetTextColor(dc, RGB(255, 255, 255));
    TextOutW(dc, pad_x, pad_y, text, n);
    GdiFlush();
    for (LONG y = 0; px && y < all.cy; y++) for (LONG x = 0; x < all.cx; x++) {
        uint8_t *p = px + ((size_t)y * (size_t)all.cx + (size_t)x) * 4;
        uint32_t a = inside((uint32_t)x, (uint32_t)y, (uint32_t)all.cx, (uint32_t)all.cy, (float)all.cy / 2.0f) * 242 / 255, letter = p[1];
        uint32_t tone = dark ? 255 - letter : letter;
        p[0] = p[1] = p[2] = (uint8_t)(tone * a / 255);
        p[3] = (uint8_t)a;
    }
    RECT win;
    GetClientRect(over, &win);
    POINT at = { (win.right - all.cx) / 2, lroundf((float)win.bottom * 0.22f) }, from = { 0, 0 };
    ClientToScreen(over, &at);
    g_pill = CreateWindowExW(WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW, L"Static", text, WS_POPUP, at.x, at.y, all.cx, all.cy, over, NULL, NULL, NULL);
    BLENDFUNCTION mix = { AC_SRC_OVER, 0, 255, AC_SRC_ALPHA };
    UpdateLayeredWindow(g_pill, screen, &at, &all, dc, &from, 0, &mix, ULW_ALPHA);
    if (!t3_shell_is_unseen()) ShowWindow(g_pill, SW_SHOWNOACTIVATE);
    SelectObject(dc, old_map);
    SelectObject(dc, old_font);
    DeleteObject(map);
    DeleteObject(font);
    DeleteDC(dc);
    ReleaseDC(NULL, screen);
}

// ---- How many threads wait, on the app's button in the taskbar ----
void t3_shell_badge(uint32_t n) {
    static ITaskbarList3 *bar;
    HWND win = t3_win_window();
    if (!win || t3_shell_is_unseen()) return;
    if (!bar && SUCCEEDED(CoCreateInstance(&CLSID_TaskbarList, NULL, CLSCTX_INPROC_SERVER, &IID_ITaskbarList3, (void **)&bar))) ITaskbarList3_HrInit(bar);
    if (!bar) return;
    if (n == 0) { ITaskbarList3_SetOverlayIcon(bar, win, NULL, NULL); return; }
    enum { SIDE = 32 };
    wchar_t text[3] = { n > 9 ? L'9' : (wchar_t)(L'0' + n), n > 9 ? L'+' : 0, 0 }, said[32];
    HDC dc = CreateCompatibleDC(NULL);
    BITMAPINFO about = { .bmiHeader = { .biSize = sizeof(BITMAPINFOHEADER), .biWidth = SIDE, .biHeight = -SIDE, .biPlanes = 1, .biBitCount = 32 } };
    uint8_t *px = NULL;
    HBITMAP map = CreateDIBSection(dc, &about, DIB_RGB_COLORS, (void **)&px, NULL, 0), none = CreateBitmap(SIDE, SIDE, 1, 1, NULL);
    HFONT font = CreateFontW(n > 9 ? -17 : -22, 0, 0, 0, FW_SEMIBOLD, FALSE, FALSE, FALSE, DEFAULT_CHARSET, 0, 0, ANTIALIASED_QUALITY, 0, L"Segoe UI");
    HGDIOBJ old_map = SelectObject(dc, map), old_font = SelectObject(dc, font);
    RECT all = { 0, 0, SIDE, SIDE };
    SetBkMode(dc, TRANSPARENT);
    SetTextColor(dc, RGB(255, 255, 255));
    DrawTextW(dc, text, -1, &all, DT_CENTER | DT_VCENTER | DT_SINGLELINE);
    GdiFlush();
    // White letters on the original's red.
    for (uint32_t i = 0; px && i < SIDE * SIDE; i++) {
        static const uint8_t RED[3] = { 0x4D, 0x48, 0xE5 };
        uint8_t *p = px + i * 4;
        uint32_t letter = p[1], a = inside(i % SIDE, i / SIDE, SIDE, SIDE, SIDE / 2.0f);
        for (int c = 0; c < 3; c++) p[c] = (uint8_t)((RED[c] * (255 - letter) + 255 * letter) / 255);
        p[3] = (uint8_t)a;
    }
    SelectObject(dc, old_map);
    SelectObject(dc, old_font);
    ICONINFO how = { .fIcon = TRUE, .hbmMask = none, .hbmColor = map };
    HICON icon = CreateIconIndirect(&how);
    wsprintfW(said, L"%u waiting", n);
    ITaskbarList3_SetOverlayIcon(bar, win, icon, said);
    if (icon) DestroyIcon(icon);
    DeleteObject(font); DeleteObject(map); DeleteObject(none);
    DeleteDC(dc);
}

// ---- A folder for this user alone ----
int32_t t3_shell_private_folder(const uint8_t *path, uint64_t len) {
    HANDLE token = NULL;
    union { TOKEN_USER user; uint8_t room[128]; } who;
    DWORD size = 0;
    wchar_t *id = NULL, *wide = t3_wide(path, len), rules[256];
    SECURITY_ATTRIBUTES how = { sizeof how, NULL, FALSE };
    BOOL made = FALSE;
    // Full access for the user, the system and administrators, also below, and nothing taken over from around it.
    if (wide && OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &token) && GetTokenInformation(token, TokenUser, &who, sizeof who, &size)
        && ConvertSidToStringSidW(who.user.User.Sid, &id)
        && swprintf(rules, 256, L"D:PAI(A;OICI;FA;;;%ls)(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)", id) > 0
        && ConvertStringSecurityDescriptorToSecurityDescriptorW(rules, SDDL_REVISION_1, &how.lpSecurityDescriptor, NULL))
        made = CreateDirectoryW(wide, &how);
    if (how.lpSecurityDescriptor) LocalFree(how.lpSecurityDescriptor);
    if (id) LocalFree(id);
    if (token) CloseHandle(token);
    free(wide);
    return made ? 1 : 0;
}
