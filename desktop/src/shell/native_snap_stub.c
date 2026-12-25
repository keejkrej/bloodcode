// SnapShots need the Mac, see native_snap.m.
#include <stdint.h>
int32_t t3_shell_snap_can(void) { return 0; }
uint32_t t3_shell_snap_access(void) { return 0; }
void t3_shell_snap_ask(uint32_t reader) { (void)reader; }
int32_t t3_shell_snap_watch(uint32_t kind, uint32_t which, const uint8_t *key, uint64_t len) { (void)kind; (void)which; (void)key; (void)len; return 0; }
int32_t t3_shell_snap_free(uint32_t mods, const uint8_t *key, uint64_t len) { (void)mods; (void)key; (void)len; return 0; }
int32_t t3_shell_snap_held(void) { return 0; }
void t3_shell_snap_play(uint32_t click) { (void)click; }
void t3_shell_snap_shoot(uint32_t how) { (void)how; }
uint64_t t3_shell_snap_take(uint8_t *out, uint64_t cap) { (void)out; (void)cap; return 0; }
