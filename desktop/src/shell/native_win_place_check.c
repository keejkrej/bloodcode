// Checks the window's wake events and its placement with simulated screens, on any system.
//
//     clang -std=c23 -Wall -Wextra desktop/src/shell/native_win_place_check.c -lm -o check && ./check
#include "native_win_place.h"
#include "native_wake.h"
#include <stdio.h>

static int failed;
static void check(const char *what, int got, int want) { if (got != want) failed++; printf("%s %s: %d\n", got == want ? "ok  " : "FAIL", what, got); }

static int wake_kind;
uint64_t blood_ui_post_event(uint64_t host, uint64_t kind, uint64_t mods, int64_t a, int64_t b) {
    (void)host; (void)mods; (void)a; (void)b;
    wake_kind = (int)kind;
    return 1;
}

int main(void) {
    t3_wake_loop(1, 7015);
    check("server news wakes the window with a tick and keeps mouse focus", wake_kind, 1);
    // 1920 x 1080 at 100 %, and at its right 2560 x 1440 at 150 %. The window is at pixel 2100, 100 of the second.
    const struct t3_screen two[] = { { 0, 0, 1920, 1040, 1.0f }, { 1920, 0, 4480, 1380, 1.5f } };
    check("points that fit both screens are of the one with their scale", t3_screen_of(two, 2, 1400, 66, 900, 1.5f), 1);
    check("and of the other with the other's", t3_screen_of(two, 2, 1400, 66, 900, 1.0f), 0);
    check("a place without a scale is on the first that shows it", t3_screen_of(two, 2, 1400, 66, 900, 0.0f), 0);
    check("a scale that no screen has any more does not hide the place", t3_screen_of(two, 2, 1400, 66, 900, 1.25f), 0);
    check("with the second screen gone it is on the first", t3_screen_of(two, 1, 1400, 66, 900, 1.5f), 0);
    check("a place on no screen is gone", t3_screen_of(two, 1, 2100, 100, 900, 1.0f), -1);
    check("so is one of which only a strip is seen", t3_screen_of(two, 1, 1850, 100, 900, 1.0f), -1);
    // A screen to the left and above has negative places.
    const struct t3_screen left[] = { { 0, 0, 1920, 1040, 1.0f }, { -2880, -300, 0, 1500, 2.0f } };
    check("a screen to the left keeps its window", t3_screen_of(left, 2, -1300, -100, 1000, 2.0f), 1);
    // At 200% with the taskbar on the left. The saved frame can be too low even when its height fits.
    const struct t3_screen desk = { 96, 0, 2880, 1800, 2.0f };
    struct t3_frame f = t3_fit_frame(&desk, 202, 94, 2172, 1721, 1);
    check("a restored window moves only as far as necessary", f.x == 202 && f.y == 79 && f.w == 2172 && f.h == 1721, 1);
    f = t3_fit_frame(&desk, 720, 170, 3226, 1913, 1);
    check("a larger frame fits between the taskbar and the far edge", f.x == 96 && f.y == 0 && f.w == 2784 && f.h == 1800, 1);
    f = t3_fit_frame(&desk, 0, -8, 1200, 800, 1);
    check("the title bar clears the taskbar and top edge", f.x == 96 && f.y == 0, 1);
    f = t3_fit_frame(&desk, 0, 0, 2226, 1573, 0);
    check("a new frame opens centered in the work area", f.x == 375 && f.y == 113, 1);
    f = t3_fit_frame(&left[1], -2600, -200, 2026, 1413, 1);
    check("negative coordinates that fit stay put", f.x == -2600 && f.y == -200 && f.w == 2026 && f.h == 1413, 1);
    f = t3_fit_frame(&left[1], -1000, 100, 2026, 1413, 1);
    check("a restored frame fits on its own screen", f.x == -2026 && f.y == 87, 1);
    return failed != 0;
}
