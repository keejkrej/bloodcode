#ifndef T3_NATIVE_WAKE_H
#define T3_NATIVE_WAKE_H
#include <stdint.h>

uint64_t blood_ui_post_event(uint64_t host, uint64_t kind, uint64_t mods, int64_t a, int64_t b);

// The main loop reads the queues after each turn. Give it a tick when there is news.
// A synthetic hotkey would switch the last mouse click to visible keyboard focus.
static inline void t3_wake_loop(uint64_t host, int32_t reason) {
    enum { EV_TICK = 1 };
    if (host) blood_ui_post_event(host, EV_TICK, 0, reason, 0);
}
#endif
