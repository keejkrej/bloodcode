// Probe: opens a window of Blood's, draws, closes it, over and over, and tells when closing takes long.
#ifndef COBJMACROS
#define COBJMACROS
#endif
#include <windows.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <math.h>
#include "ui_win.h"

static volatile LONG64 g_since;
static volatile LONG g_round;
static const char *g_cdb;

static DWORD WINAPI watch(LPVOID arg) {
    (void)arg;
    for (;;) {
        Sleep(500);
        LONG64 since = g_since;
        if (!since || (LONG64)GetTickCount64() - since < 12000) continue;
        printf("HANG in round %ld\n", g_round);
        fflush(stdout);
        char line[900];
        snprintf(line, sizeof line, "\"%s\" -pv -p %lu -cf stacks.cdb", g_cdb, GetCurrentProcessId());
        STARTUPINFOA si = { .cb = sizeof si };
        PROCESS_INFORMATION pi;
        if (CreateProcessA(NULL, line, NULL, NULL, TRUE, 0, NULL, NULL, &si, &pi)) WaitForSingleObject(pi.hProcess, 180000);
        TerminateProcess(GetCurrentProcess(), 7);
    }
}

int main(int argc, char **argv) {
    int rounds = argc > 1 ? atoi(argv[1]) : 100;
    g_cdb = argc > 2 ? argv[2] : "cdb.exe";
    int mode = argc > 3 ? atoi(argv[3]) : 0; // 1 hides the window first, 2 minimizes it, 3 hides it a while before
    extern void *ui_win_hwnd_for_host(uint64_t host);
    CreateThread(NULL, 0, watch, NULL, 0, NULL);
    ULONGLONG worst = 0;
    for (int r = 1; r <= rounds; r++) {
        g_round = r;
        static const uint8_t title[] = "probe";
        uint64_t h = blood_ui_open(1008, 681, title, 5, UI_WINDOW_STANDARD);
        if (!h) { printf("no window in round %d\n", r); return 2; }
        QuadInst q[40];
        memset(q, 0, sizeof q);
        HostEvent ev[16];
        int frames = 3 + r % 9;
        for (int f = 0; f < frames; f++) {
            for (int i = 0; i < 40; i++) {
                q[i].rect = (blood_f32x4){ (float)((i * 97 + f * 13) % 900), (float)((i * 53) % 600), 300, 200 };
                q[i].fill = ui_f16x4(0.1f * (float)(f % 9), 0.2f, 0.5f, 1.0f);
            }
            blood_ui_present_frame(h, q, 40, NULL, 0, NULL, 0, NULL, 0, NULL, 0, NULL, 0, NULL, 0, NULL, 0, 3, 0);
            blood_ui_poll(h, (uint64_t)(r % 3 ? 8 : 0), ev, 16);
        }
        if (mode == 1 || mode == 3) blood_ui_set_visible(h, 0);
        if (mode == 2) ShowWindow((HWND)ui_win_hwnd_for_host(h), SW_MINIMIZE);
        if (mode == 3) { Sleep(100); blood_ui_poll(h, 0, ev, 16); }
        ULONGLONG t = GetTickCount64();
        g_since = (LONG64)t;
        blood_ui_close(h);
        g_since = 0;
        t = GetTickCount64() - t;
        if (t > worst) worst = t;
        if (t > 1000) printf("round %d closed after %llu ms\n", r, t);
        if (r % 100 == 0) { printf("round %d, the longest took %llu ms\n", r, worst); fflush(stdout); }
    }
    return 0;
}
