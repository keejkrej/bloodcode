// No browser panel here.
#include <stdint.h>
void t3_shell_preview_home(const uint8_t *folder, uint64_t len) { (void)folder; (void)len; }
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
