// Checks `native_win_place.h` with screens that no test machine has, on any system:
//
//     clang -std=c23 -Wall -Wextra desktop/src/shell/native_win_place_check.c -o check && ./check
#include "native_win_place.h"
#include <stdio.h>

static int failed;
static void check(const char *what, int got, int want) { if (got != want) failed++; printf("%s %s: %d\n", got == want ? "ok  " : "FAIL", what, got); }

int main(void) {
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
    return failed != 0;
}
