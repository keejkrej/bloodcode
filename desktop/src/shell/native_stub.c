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

int32_t t3_shell_preview_open(uint64_t tab, const uint8_t *url, uint64_t len) { (void)tab; (void)url; (void)len; return 0; }
int32_t t3_shell_preview_do(uint64_t tab, uint32_t what, uint32_t n) { (void)tab; (void)what; (void)n; return 0; }
int32_t t3_shell_preview_find(uint64_t tab, uint64_t request, const uint8_t *query, uint64_t len, uint32_t backwards) { (void)tab; (void)request; (void)query; (void)len; (void)backwards; return 0; }
void t3_shell_preview_place(uint64_t tab, float x, float y, float w, float h) { (void)tab; (void)x; (void)y; (void)w; (void)h; }
uint64_t t3_shell_preview_focused(void) { return 0; }
void t3_shell_preview_focus(uint64_t tab) { (void)tab; }
int32_t t3_shell_preview_returned(void) { return 0; }
uint64_t t3_shell_preview_take(uint8_t *out, uint64_t cap) { (void)out; (void)cap; return 0; }
void t3_shell_preview_clear(void) {}
int32_t t3_shell_preview_run(uint64_t tab, uint64_t ask, uint32_t among, uint32_t acts, const uint8_t *code, uint64_t len) { (void)tab; (void)ask; (void)among; (void)acts; (void)code; (void)len; return 0; }
int32_t t3_shell_preview_size(uint64_t tab, uint32_t wide, uint32_t high) { (void)tab; (void)wide; (void)high; return 0; }
int32_t t3_shell_preview_drag(uint64_t tab, uint64_t ask, float x, float y, float to_x, float to_y) { (void)tab; (void)ask; (void)x; (void)y; (void)to_x; (void)to_y; return 0; }
int32_t t3_shell_preview_answer(uint64_t tab, uint32_t yes, uint32_t with_text, const uint8_t *text, uint64_t len) { (void)tab; (void)yes; (void)with_text; (void)text; (void)len; return 0; }
int32_t t3_shell_preview_files(uint64_t tab, uint32_t ahead, const uint8_t *paths, uint64_t len) { (void)tab; (void)ahead; (void)paths; (void)len; return 0; }
int32_t t3_shell_preview_film(uint64_t tab, uint64_t ask, uint32_t fps, const uint8_t *path, uint64_t len) { (void)tab; (void)ask; (void)fps; (void)path; (void)len; return 0; }
int32_t t3_shell_preview_film_end(uint64_t tab, uint64_t ask) { (void)tab; (void)ask; return 0; }
int32_t t3_shell_preview_shot(uint64_t tab, uint64_t ask, const uint8_t *path, uint64_t len) { (void)tab; (void)ask; (void)path; (void)len; return 0; }
int32_t t3_shell_preview_press(uint64_t tab, float x, float y, uint32_t times) { (void)times; (void)tab; (void)x; (void)y; return 0; }
int32_t t3_shell_voice_can(void) { return 0; }
void t3_shell_voice_listen(uint64_t ask, const uint8_t *language, uint64_t len, const uint8_t *mic, uint64_t mic_len, const uint8_t *terms, uint64_t terms_len) { (void)ask; (void)language; (void)len; (void)mic; (void)mic_len; (void)terms; (void)terms_len; }
uint64_t t3_shell_voice_list(uint32_t what, uint8_t *out, uint64_t cap) { (void)what; (void)out; (void)cap; return 0; }
int32_t t3_shell_keys_down(void) { return 0; }
void t3_shell_voice_finish(uint32_t keep) { (void)keep; }
void t3_shell_voice_speak(uint64_t ask, const uint8_t *text, uint64_t len, const uint8_t *language, uint64_t language_len, const uint8_t *voice, uint64_t voice_len, uint32_t speed) { (void)voice; (void)voice_len; (void)ask; (void)text; (void)len; (void)language; (void)language_len; (void)speed; }
void t3_shell_voice_hush(void) {}
void t3_shell_voice_test(uint32_t what, const uint8_t *mic, uint64_t len) { (void)what; (void)mic; (void)len; }
uint64_t t3_shell_voice_take(uint8_t *out, uint64_t cap) { (void)out; (void)cap; return 0; }

int32_t t3_shell_snap_can(void) { return 0; }
uint32_t t3_shell_snap_access(void) { return 0; }
void t3_shell_snap_ask(uint32_t reader) { (void)reader; }
int32_t t3_shell_snap_watch(uint32_t kind, uint32_t which, const uint8_t *key, uint64_t len) { (void)kind; (void)which; (void)key; (void)len; return 0; }
int32_t t3_shell_snap_free(uint32_t mods, const uint8_t *key, uint64_t len) { (void)mods; (void)key; (void)len; return 0; }
int32_t t3_shell_snap_held(void) { return 0; }
void t3_shell_snap_play(uint32_t click) { (void)click; }
void t3_shell_snap_shoot(uint32_t how) { (void)how; }
uint64_t t3_shell_snap_take(uint8_t *out, uint64_t cap) { (void)out; (void)cap; return 0; }
