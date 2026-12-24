// Keys that the toolkit does not hand on: Alt with a character, for answers (Alt+3) and for what runs in a
// terminal, and Shift+Insert, the older way to paste.
#include "native_win.h"

enum { EV_KEY = 7, MOD_CMD_ = 1, MOD_SHIFT_ = 2, MOD_OPT_ = 4, MOD_REPEAT_ = 16 };

static bool down(int vk) { return GetKeyState(vk) < 0; }

// Whether a key message is done with.
bool t3_win_key(uint64_t host, UINT msg, WPARAM wp, LPARAM lp) {
    // Without this the system beeps, as no menu has the letter. Alt+Space stays the system's menu.
    if (msg == WM_SYSCHAR) return wp > ' ';
    uint64_t again = (lp & (1 << 30)) ? MOD_REPEAT_ : 0;
    if (msg == WM_KEYDOWN) {
        if (wp != VK_INSERT || !down(VK_SHIFT) || down(VK_CONTROL) || down(VK_MENU)) return false;
        return blood_ui_post_event(host, EV_KEY, MOD_CMD_ | MOD_SHIFT_ | again, 'v', 0) != 0;
    }
    if (msg != WM_SYSKEYDOWN || !down(VK_MENU) || down(VK_CONTROL) || down(VK_LWIN) || down(VK_RWIN)) return false;
    UINT ch = MapVirtualKeyW((UINT)wp, MAPVK_VK_TO_CHAR);
    // Named keys come from the toolkit. The top bit marks an accent that waits for its letter.
    if (ch <= ' ' || ch >= 0xF700 || ch == 0x7F || (wp >= VK_NUMPAD0 && wp <= VK_DIVIDE)) return false;
    if (ch >= 'A' && ch <= 'Z') ch += 32;
    return blood_ui_post_event(host, EV_KEY, MOD_OPT_ | (down(VK_SHIFT) ? MOD_SHIFT_ : 0) | again, ch, 0) != 0;
}
