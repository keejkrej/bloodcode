// Bloodcode.exe is a windowed program, which Windows starts without a console. Started from one, with a
// command-line mode such as --headless-render, it writes there. Handles that lead to a file or a pipe stay.
// The app itself stays away from that console: Ctrl+C there, or closing it, would end the app and its agents.
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <shellapi.h>
#include <stdbool.h>
#include <wchar.h>

static bool writes(void) {
    int n = 0;
    bool yes = false;
    wchar_t **args = CommandLineToArgvW(GetCommandLineW(), &n);
    for (int i = 1; args && i < n; i++) {
        size_t len = wcslen(args[i]);
        if (_wcsnicmp(args[i], L"bloodcode:", 10) == 0) { yes = false; break; } // Beside a link no option counts.
        yes |= wcscmp(args[i], L"--headless-render") == 0 || wcscmp(args[i], L"--states") == 0
            || (len > 7 && wcsncmp(args[i], L"--", 2) == 0 && wcscmp(args[i] + len - 5, L"-test") == 0);
    }
    LocalFree(args);
    return yes;
}

static void console(void) {
    static const struct { DWORD id; const wchar_t *name; } streams[] = {
        {STD_INPUT_HANDLE, L"CONIN$"}, {STD_OUTPUT_HANDLE, L"CONOUT$"}, {STD_ERROR_HANDLE, L"CONOUT$"}};
    if (!writes()) return;
    HANDLE before[3];
    for (int i = 0; i < 3; i++) before[i] = GetStdHandle(streams[i].id);
    if (!AttachConsole(ATTACH_PARENT_PROCESS)) return;
    for (int i = 0; i < 3; i++) {
        HANDLE h = before[i];
        if (!h || h == INVALID_HANDLE_VALUE || GetFileType(h) == FILE_TYPE_UNKNOWN)
            h = CreateFileW(streams[i].name, GENERIC_READ | GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE, NULL, OPEN_EXISTING, 0, NULL);
        SetStdHandle(streams[i].id, h);
    }
}

// The C start-up code runs this before main.
__attribute__((used, section(".CRT$XCU"))) static void (*const run_console)(void) = console;
