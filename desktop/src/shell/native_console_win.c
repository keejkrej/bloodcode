// Bloodcode.exe is a windowed program, which Windows starts without a console. Started from one, with a
// command-line mode such as --headless-render, it writes there. Handles that lead to a file or a pipe stay.
#define WIN32_LEAN_AND_MEAN
#include <windows.h>

static void console(void) {
    static const struct { DWORD id; const wchar_t *name; } streams[] = {
        {STD_INPUT_HANDLE, L"CONIN$"}, {STD_OUTPUT_HANDLE, L"CONOUT$"}, {STD_ERROR_HANDLE, L"CONOUT$"}};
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
