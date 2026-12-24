// No dictation or reading aloud here.
#include <stdint.h>
int32_t t3_shell_voice_can(void) { return 0; }
void t3_shell_voice_listen(uint64_t ask, const uint8_t *language, uint64_t len) { (void)ask; (void)language; (void)len; }
void t3_shell_voice_finish(uint32_t keep) { (void)keep; }
void t3_shell_voice_speak(uint64_t ask, const uint8_t *text, uint64_t len, const uint8_t *language, uint64_t language_len, uint32_t speed) { (void)ask; (void)text; (void)len; (void)language; (void)language_len; (void)speed; }
void t3_shell_voice_hush(void) {}
uint64_t t3_shell_voice_take(uint8_t *out, uint64_t cap) { (void)out; (void)cap; return 0; }
