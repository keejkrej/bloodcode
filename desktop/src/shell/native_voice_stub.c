// No dictation or reading aloud here.
#include <stdint.h>
int32_t t3_shell_voice_can(void) { return 0; }
void t3_shell_voice_listen(uint64_t ask, const uint8_t *language, uint64_t len, const uint8_t *mic, uint64_t mic_len, const uint8_t *terms, uint64_t terms_len) { (void)ask; (void)language; (void)len; (void)mic; (void)mic_len; (void)terms; (void)terms_len; }
uint64_t t3_shell_voice_list(uint32_t what, uint8_t *out, uint64_t cap) { (void)what; (void)out; (void)cap; return 0; }
int32_t t3_shell_keys_down(void) { return 0; }
void t3_shell_voice_test(uint32_t what, const uint8_t *mic, uint64_t len) { (void)what; (void)mic; (void)len; }
void t3_shell_voice_finish(uint32_t keep) { (void)keep; }
void t3_shell_voice_speak(uint64_t ask, const uint8_t *text, uint64_t len, const uint8_t *language, uint64_t language_len, const uint8_t *voice, uint64_t voice_len, uint32_t speed) {
    (void)voice; (void)voice_len; (void)ask; (void)text; (void)len; (void)language; (void)language_len; (void)speed; }
void t3_shell_voice_hush(void) {}
uint64_t t3_shell_voice_take(uint8_t *out, uint64_t cap) { (void)out; (void)cap; return 0; }
