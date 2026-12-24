// The font families that are installed, for the lists in Settings > Appearance, as native_fonts.m has them.
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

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
