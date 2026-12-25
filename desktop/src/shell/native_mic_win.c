// The microphone's test in Settings > Voice, as native_voice.m has it: ten seconds, played back from memory.
// A window check gets a made-up tone, and nothing goes to a loudspeaker.
#include "native_voice_win.h"
#include <mmsystem.h>
#include <math.h>

enum { DROP, RECORD, STOP, PLAY, PAUSE };
enum { RATE = 16000, PIECE = RATE / 10, PIECES = 4, MOST = RATE * 10 };
enum { T_TONE = 21, T_CLOCK };

static struct {
    HWND win;
    HWAVEIN in;
    HWAVEOUT out;
    WAVEHDR parts[PIECES], whole;
    int16_t *sound; // MOST samples, then the pieces that are being filled
    uint32_t n, at;
    ULONGLONG since;
    bool on, playing;
} g_mic;

static const WAVEFORMATEX FORM = {.wFormatTag = WAVE_FORMAT_PCM, .nChannels = 1, .nSamplesPerSec = RATE, .nAvgBytesPerSec = RATE * 2, .nBlockAlign = 2, .wBitsPerSample = 16};
static int ms_of(uint32_t samples) { return (int)(samples / (RATE / 1000)); }

static void still(void) {
    KillTimer(g_mic.win, T_CLOCK);
    if (g_mic.out) { waveOutReset(g_mic.out); waveOutUnprepareHeader(g_mic.out, &g_mic.whole, sizeof g_mic.whole); waveOutClose(g_mic.out); g_mic.out = NULL; }
    g_mic.playing = false;
}
static void deaf(void) {
    KillTimer(g_mic.win, T_TONE);
    g_mic.on = false;
    if (!g_mic.in) return;
    waveInReset(g_mic.in);
    for (int i = 0; i < PIECES; i++) waveInUnprepareHeader(g_mic.in, &g_mic.parts[i], sizeof g_mic.parts[i]);
    waveInClose(g_mic.in);
    g_mic.in = NULL;
}
static void drop(void) {
    if (!g_mic.win) return;
    still();
    deaf();
    free(g_mic.sound);
    HWND win = g_mic.win;
    memset(&g_mic, 0, sizeof g_mic);
    g_mic.win = win;
}
static void fail(const char *why) { drop(); t3_voice_test_news("fail", -1, -1, -1, why); }

static void finish(void) {
    if (!g_mic.on) return;
    deaf();
    if (g_mic.n == 0) fail("silent"); else t3_voice_test_news("ready", -1, ms_of(g_mic.n), -1, NULL);
}

static void hear(const int16_t *some, uint32_t count) {
    if (!g_mic.on || !count) return;
    if (count > MOST - g_mic.n) count = MOST - g_mic.n;
    memcpy(g_mic.sound + g_mic.n, some, count * sizeof *some);
    g_mic.n += count;
    double sum = 0.0;
    for (uint32_t i = 0; i < count; i++) { double x = some[i] / 32768.0; sum += x * x; }
    double level = (10.0 * log10(sum / count + 1e-10) + 55.0) * 2.2;
    t3_voice_test_news("level", (int)min(100.0, max(0.0, level)), ms_of(g_mic.n), -1, NULL);
    if (g_mic.n == MOST) finish();
}

static uint32_t now(void) {
    if (!g_mic.playing) return g_mic.at;
    ULONGLONG gone = (GetTickCount64() - g_mic.since) * (RATE / 1000);
    return gone > g_mic.n - g_mic.at ? g_mic.n : g_mic.at + (uint32_t)gone;
}
static void rest(void) {
    g_mic.at = now();
    still();
    t3_voice_test_news("at", -1, ms_of(g_mic.at), 0, NULL);
}
static void play(void) {
    if (!g_mic.n || g_mic.on || g_mic.playing) return;
    if (g_mic.at >= g_mic.n) g_mic.at = 0;
    if (!t3_shell_is_quiet()) {
        g_mic.whole = (WAVEHDR){.lpData = (char *)(g_mic.sound + g_mic.at), .dwBufferLength = (g_mic.n - g_mic.at) * 2};
        if (waveOutOpen(&g_mic.out, WAVE_MAPPER, &FORM, 0, 0, CALLBACK_NULL) != MMSYSERR_NOERROR) { g_mic.out = NULL; fail("no-play"); return; }
        if (waveOutPrepareHeader(g_mic.out, &g_mic.whole, sizeof g_mic.whole) || waveOutWrite(g_mic.out, &g_mic.whole, sizeof g_mic.whole)) { fail("no-play"); return; }
    }
    g_mic.playing = true;
    g_mic.since = GetTickCount64();
    SetTimer(g_mic.win, T_CLOCK, 100, NULL);
}

static LRESULT CALLBACK proc(HWND win, UINT msg, WPARAM w, LPARAM l) {
    if (msg == MM_WIM_DATA && (HWAVEIN)w == g_mic.in && g_mic.on) {
        WAVEHDR *part = (WAVEHDR *)l;
        hear((const int16_t *)part->lpData, part->dwBytesRecorded / 2);
        // A microphone that is unplugged takes no more.
        if (g_mic.on && waveInAddBuffer(g_mic.in, part, sizeof *part) != MMSYSERR_NOERROR) finish();
        return 0;
    }
    if (msg == WM_TIMER && w == T_TONE) {
        int16_t tone[PIECE];
        for (int i = 0; i < PIECE; i++) tone[i] = (int16_t)(9000.0 * sin(i * 6.283185 * 440.0 / RATE));
        hear(tone, PIECE);
        return 0;
    }
    if (msg == WM_TIMER && w == T_CLOCK) {
        if (now() >= g_mic.n) rest(); else t3_voice_test_news("at", -1, ms_of(now()), 1, NULL);
        return 0;
    }
    return DefWindowProcW(win, msg, w, l);
}

static void record(const wchar_t *id) {
    if (!g_mic.win) {
        HINSTANCE me = GetModuleHandleW(NULL);
        RegisterClassExW(&(WNDCLASSEXW){.cbSize = sizeof(WNDCLASSEXW), .lpfnWndProc = proc, .hInstance = me, .lpszClassName = L"BloodcodeMicrophone"});
        g_mic.win = CreateWindowExW(0, L"BloodcodeMicrophone", L"", 0, 0, 0, 0, 0, HWND_MESSAGE, NULL, me, NULL);
    }
    g_mic.sound = calloc(MOST + PIECE * PIECES, sizeof *g_mic.sound);
    if (!g_mic.win || !g_mic.sound) { fail("broken"); return; }
    if (t3_shell_is_quiet()) SetTimer(g_mic.win, T_TONE, 100, NULL);
    else {
        if (waveInGetNumDevs() == 0) { fail("no-mic"); return; }
        MMRESULT ok = waveInOpen(&g_mic.in, t3_voice_mic_number(id), &FORM, (DWORD_PTR)g_mic.win, 0, CALLBACK_WINDOW);
        if (ok != MMSYSERR_NOERROR) { g_mic.in = NULL; fail(ok == MMSYSERR_ERROR ? "windows-mic-right" : "no-mic"); return; }
        for (int i = 0; i < PIECES; i++) {
            g_mic.parts[i] = (WAVEHDR){.lpData = (char *)(g_mic.sound + MOST + PIECE * i), .dwBufferLength = PIECE * 2};
            if (waveInPrepareHeader(g_mic.in, &g_mic.parts[i], sizeof g_mic.parts[i]) || waveInAddBuffer(g_mic.in, &g_mic.parts[i], sizeof g_mic.parts[i])) { fail("no-mic"); return; }
        }
        if (waveInStart(g_mic.in) != MMSYSERR_NOERROR) { fail("no-mic"); return; }
    }
    g_mic.on = true;
    t3_voice_test_news("on", -1, -1, -1, NULL);
}

void t3_shell_voice_test(uint32_t what, const uint8_t *mic, uint64_t len) {
    if (what == STOP) { finish(); return; }
    if (what == PLAY) { play(); return; }
    if (what == PAUSE) { if (g_mic.playing) rest(); return; }
    drop();
    if (what != RECORD) return;
    wchar_t *id = wide((const char *)mic, len);
    record(id);
    free(id);
}
