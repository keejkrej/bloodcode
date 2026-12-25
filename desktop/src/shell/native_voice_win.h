// What native_voice_win.c has for the microphone's test in native_mic_win.c.
#pragma once
#include "native_text_win.h"
bool t3_shell_is_quiet(void);
// One piece of news of the test. Numbers below 0 are left out; `playing` is 0 or 1.
void t3_voice_test_news(const char *what, int level, int ms, int playing, const char *why);
// The number that Windows' older sound functions have for a microphone's id, or the usual one's.
UINT t3_voice_mic_number(const wchar_t *id);
