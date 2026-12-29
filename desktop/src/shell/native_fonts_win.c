// The font families that are installed, for the lists in Settings > Appearance, as native_fonts.m has them.
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

// The desktop build uses mingw-w64's C DirectWrite bindings. Native Windows unit
// tests use the C++-only SDK header and have neither the renderer overlay nor app.rc.
#ifdef __MINGW32__
#include <dwrite_3.h>

// Keep one private collection for the lifetime of the shared DirectWrite factory. The
// loader copies the resource once. No temporary file or system font registration.
static BOOL CALLBACK load_inter(INIT_ONCE *once, void *factory, void **context) {
    (void)once;
    HRSRC res = FindResourceW(NULL, MAKEINTRESOURCEW(101), RT_RCDATA);
    if (!res) return FALSE;
    const void *bytes = LockResource(LoadResource(NULL, res));
    DWORD size = SizeofResource(NULL, res);
    if (!bytes || !size) return FALSE;

    static const GUID factory5 = {0x958db99a, 0xbe2a, 0x4f09, {0xaf,0x7d,0x65,0x18,0x98,0x03,0xd1,0xd3}};
    IDWriteFactory5 *dw = NULL;
    IDWriteInMemoryFontFileLoader *loader = NULL;
    IDWriteFontFile *file = NULL;
    IDWriteFontSetBuilder1 *builder = NULL;
    IDWriteFontSet *set = NULL;
    IDWriteFontCollection1 *fonts = NULL;
    BOOL registered = FALSE;
    if (FAILED(IDWriteFactory_QueryInterface((IDWriteFactory *)factory, &factory5, (void **)&dw))) return FALSE;
    if (FAILED(IDWriteFactory5_CreateInMemoryFontFileLoader(dw, &loader))) goto done;
    if (FAILED(IDWriteFactory5_RegisterFontFileLoader(dw, (IDWriteFontFileLoader *)loader))) goto done;
    registered = TRUE;
    if (FAILED(IDWriteInMemoryFontFileLoader_CreateInMemoryFontFileReference(loader, (IDWriteFactory *)dw, bytes, size, NULL, &file))) goto done;
    if (FAILED(IDWriteFactory5_CreateFontSetBuilder(dw, &builder))) goto done;
    if (FAILED(IDWriteFontSetBuilder1_AddFontFile(builder, file))) goto done;
    if (FAILED(IDWriteFontSetBuilder1_CreateFontSet(builder, &set))) goto done;
    if (FAILED(IDWriteFactory5_CreateFontCollectionFromFontSet(dw, set, &fonts))) goto done;
    *context = fonts;
done:
    if (set) IDWriteFontSet_Release(set);
    if (builder) IDWriteFontSetBuilder1_Release(builder);
    if (file) IDWriteFontFile_Release(file);
    if (!fonts && registered) IDWriteFactory5_UnregisterFontFileLoader(dw, (IDWriteFontFileLoader *)loader);
    if (loader) IDWriteInMemoryFontFileLoader_Release(loader);
    IDWriteFactory5_Release(dw);
    return fonts != NULL;
}

// Borrowed by the Windows text host in tools/platforms/windows-fonts.h.
IDWriteFontCollection *t3_shell_inter(IDWriteFactory3 *factory) {
    static INIT_ONCE once = INIT_ONCE_STATIC_INIT;
    void *fonts = NULL;
    return InitOnceExecuteOnce(&once, load_inter, factory, &fonts) ? fonts : NULL;
}
#endif

typedef struct Names { wchar_t (*at)[LF_FACESIZE]; size_t n, room; } Names;

static int CALLBACK each(const LOGFONTW *font, const TEXTMETRICW *metric, DWORD kind, LPARAM to) {
    (void)metric; (void)kind;
    Names *all = (Names *)to;
    // A name with @ is the same font for text that runs down the page.
    if (!font->lfFaceName[0] || font->lfFaceName[0] == L'@') return 1;
    if (all->n == all->room) {
        size_t room = all->room ? all->room * 2 : 256;
        void *more = realloc(all->at, room * sizeof *all->at);
        if (!more) return 0;
        all->at = more;
        all->room = room;
    }
    wcsncpy_s(all->at[all->n++], LF_FACESIZE, font->lfFaceName, _TRUNCATE);
    return 1;
}
static int by_name(const void *a, const void *b) {
    return CompareStringEx(LOCALE_NAME_USER_DEFAULT, LINGUISTIC_IGNORECASE | SORT_DIGITSASNUMBERS, a, -1, b, -1, NULL, NULL, 0) - CSTR_EQUAL;
}

// A name on each line, and returns their length. A name that does not fit any more is left out.
uint64_t t3_shell_font_names(uint8_t *out, uint64_t cap) {
    Names all = {0};
    LOGFONTW any = { .lfCharSet = DEFAULT_CHARSET };
    HDC screen = GetDC(NULL);
    if (!screen) return 0;
    EnumFontFamiliesExW(screen, &any, each, (LPARAM)&all, 0);
    ReleaseDC(NULL, screen);
    if (all.n) qsort(all.at, all.n, sizeof *all.at, by_name);
    uint64_t n = 0;
    for (size_t i = 0; i < all.n; i++) {
        // Once for each script it has.
        if (i && wcscmp(all.at[i], all.at[i - 1]) == 0) continue;
        char name[LF_FACESIZE * 3];
        int len = WideCharToMultiByte(CP_UTF8, 0, all.at[i], -1, name, sizeof name, NULL, NULL) - 1;
        if (len <= 0 || n + (uint64_t)len + 1 > cap) continue;
        memcpy(out + n, name, (size_t)len);
        n += (uint64_t)len;
        out[n++] = '\n';
    }
    free(all.at);
    return n;
}
