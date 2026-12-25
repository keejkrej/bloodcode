// Windows: tells the window when the client has news. The toolkit cannot watch a socket here, so
// the system calls back when the client's wake becomes readable, and that posts an event the main
// loop turns once for. Reading the wake arms it again.
#include <winsock2.h>
#include <windows.h>
#include <stdint.h>

uint64_t blood_ui_post_event(uint64_t host, uint64_t kind, uint64_t mods, int64_t a, int64_t b);

enum { EV_HOTKEY = 11, EV_WAKE_NEWS = 7015 };
static struct { SOCKET fd; WSAEVENT event; HANDLE wait; uint64_t host; } g_wake = { .fd = INVALID_SOCKET };

static void CALLBACK news(void *arg, BOOLEAN timed_out) {
    (void)arg; (void)timed_out;
    blood_ui_post_event(g_wake.host, EV_HOTKEY, 0, EV_WAKE_NEWS, 0);
}

void t3_shell_wake_unwatch(void) {
    if (g_wake.wait) UnregisterWaitEx(g_wake.wait, INVALID_HANDLE_VALUE);
    if (g_wake.fd != INVALID_SOCKET) WSAEventSelect(g_wake.fd, NULL, 0);
    if (g_wake.event) CloseHandle(g_wake.event);
    g_wake.fd = INVALID_SOCKET; g_wake.event = NULL; g_wake.wait = NULL;
}

int32_t t3_shell_wake_watch(uint64_t host, uint64_t fd) {
    t3_shell_wake_unwatch();
    g_wake.host = host;
    g_wake.fd = (SOCKET)fd;
    // Winsock's own events stay set until they are read; this one resets when the wait ends.
    g_wake.event = CreateEventW(NULL, FALSE, FALSE, NULL);
    if (g_wake.event && WSAEventSelect(g_wake.fd, g_wake.event, FD_READ) == 0
        && RegisterWaitForSingleObject(&g_wake.wait, g_wake.event, news, NULL, INFINITE, WT_EXECUTEDEFAULT)) return 1;
    t3_shell_wake_unwatch();
    return 0;
}
