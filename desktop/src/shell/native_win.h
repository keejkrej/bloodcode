// What the files of the Windows window share. All of it runs on the window's own thread.
#ifndef T3_NATIVE_WIN_H
#define T3_NATIVE_WIN_H
#include <windows.h>
#include <stdbool.h>
#include <stdint.h>

// Kinds and mouse bits of the toolkit's events, and the hotkey ids that only wake the main loop.
enum { EV_MOVE = 3, EV_DOWN = 4, EV_UP = 5, EV_HOTKEY = 11, BUTTON_RIGHT = 1 << 16, EV_WAKE_LINK = 7011, EV_WAKE_DROP = 7012, EV_WAKE_LOOK = 7016 };

uint64_t blood_ui_post_event(uint64_t host, uint64_t kind, uint64_t mods, int64_t a, int64_t b);
float blood_ui_ui_scale(uint64_t host);
bool t3_shell_is_quiet(void);   // a window check runs
bool t3_shell_is_unseen(void);  // and nobody may see it
void t3_shell_wake(int32_t why);
void t3_shell_sign_link(wchar_t *link, size_t cap); // adds which app shows it
bool t3_win_key(uint64_t host, UINT msg, WPARAM wp, LPARAM lp);
// The window (HWND), or NULL while there is none.
void *t3_win_window(void);
void t3_shell_take_drops(HWND win);
void t3_shell_preview_start(uint64_t host);
// A check's press or key, when it belongs to a page of the browser panel.
bool t3_preview_test_press(float x, float y);
bool t3_preview_test_key(uint32_t ch, uint32_t mods);
void t3_shell_hint(HWND win, const wchar_t *text);
bool t3_shell_hinting(void);
void t3_win_quit_key(bool again);

// UTF-8 to UTF-16 and back. The caller frees; NULL for text that is empty, damaged or too long.
wchar_t *t3_wide(const uint8_t *at, uint64_t len);
uint8_t *t3_narrow(const wchar_t *at, uint32_t *len);
#endif
