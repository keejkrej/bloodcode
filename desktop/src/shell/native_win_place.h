// Which screen a kept place is on. A place counts in points of its screen: pixels of the whole desktop divided by
// that screen's scale. With several scales the same points can lie on more than one screen, so the scale is
// kept beside them. Plain C for `native_win_place_check.c`.
#ifndef T3_NATIVE_WIN_PLACE_H
#define T3_NATIVE_WIN_PLACE_H
#include <math.h>
#include <stdint.h>

struct t3_screen { int32_t left, top, right, bottom; float scale; }; // where windows may be, in pixels

// Whether a piece of the top bar that a mouse can hold is seen there.
static inline int t3_seen_on(const struct t3_screen *s, float x, float y, float w) {
    float k = s->scale;
    float left = fmaxf(x * k, (float)s->left), right = fminf((x + w) * k, (float)s->right);
    float top = fmaxf(y * k, (float)s->top), bottom = fminf((y + 40.0f) * k, (float)s->bottom);
    return right - left >= 120.0f * k && bottom - top >= 20.0f * k;
}

// The screen's index, or -1 when the place is gone. A scale of 0 is not known.
static inline int t3_screen_of(const struct t3_screen *at, int n, float x, float y, float w, float scale) {
    int any = -1;
    for (int i = 0; i < n; i++) {
        if (!t3_seen_on(at + i, x, y, w)) continue;
        if (fabsf(at[i].scale - scale) < 0.005f) return i;
        if (any < 0) any = i;
    }
    return any;
}
#endif
