#include <stdint.h>
void t3_shell_install(uint64_t host) { (void)host; }
void t3_shell_strip_clear(float height) { (void)height; }
void t3_shell_strip_add(float x0, float x1) { (void)x0; (void)x1; }
int32_t t3_shell_system_dark(void) { return 1; }
uint64_t t3_shell_font_names(uint8_t *out, uint64_t cap) { (void)out; (void)cap; return 0; }
int32_t t3_shell_day24(void) { return 0; }
void t3_shell_chime(void) {}
float t3_shell_screen_height(void) { return 0.0f; }
int32_t t3_shell_on_screen(float x, float y, float w, float h) { (void)x; (void)y; (void)w; (void)h; return 0; }
int32_t t3_shell_full_screen(void) { return 0; }
uint64_t t3_shell_take_link(uint8_t *out, uint64_t cap) { (void)out; (void)cap; return 0; }
int32_t t3_shell_test_link(const uint8_t *url, uint64_t len) { (void)url; (void)len; return 0; }
void t3_shell_accept_drops(uint32_t yes) { (void)yes; }
int32_t t3_shell_drop_over(void) { return 0; }
uint64_t t3_shell_take_drop(uint8_t *out, uint64_t cap) { (void)out; (void)cap; return 0; }
int32_t t3_shell_thumbnail(const uint8_t *path, uint64_t len, uint32_t side, uint8_t *out, uint64_t cap) { (void)path; (void)len; (void)side; (void)out; (void)cap; return 0; }
int32_t t3_shell_open_file(const uint8_t *path, uint64_t len) { (void)path; (void)len; return 0; }
int32_t t3_shell_test_drop(const uint8_t *path, uint64_t len, uint32_t step) { (void)path; (void)len; (void)step; return 0; }
int32_t t3_shell_test_press(uint64_t host, float x, float y, uint32_t right) { (void)host; (void)x; (void)y; (void)right; return 0; }
int32_t t3_shell_test_key(uint64_t host, uint32_t ch, uint32_t mods) { (void)host; (void)ch; (void)mods; return 0; }
int32_t t3_shell_test_menu(uint32_t tag) { (void)tag; return 0; }
int32_t t3_shell_test_unseen(void) { return 0; }
void t3_shell_quit_mode(uint32_t mode) { (void)mode; }
void t3_shell_show_window(void) {}
int32_t t3_shell_test_window(uint32_t what) { (void)what; return 0; }
void t3_shell_close_key(uint32_t ours) { (void)ours; }
uint64_t t3_shell_font_names(uint8_t *out, uint64_t cap) { (void)out; (void)cap; return 0; }
