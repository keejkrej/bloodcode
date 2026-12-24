// There is no Keychain here: sessions are kept in files (`Vault.Files`).
#include <stdint.h>
int64_t t3_shell_secret_read(const uint8_t *store, uint64_t store_len, const uint8_t *id, uint64_t id_len, int32_t ask_again, uint8_t *out, uint64_t cap) { (void)store; (void)store_len; (void)id; (void)id_len; (void)ask_again; (void)out; (void)cap; return -25291; }
int32_t t3_shell_secret_write(const uint8_t *store, uint64_t store_len, const uint8_t *id, uint64_t id_len, int32_t ask_again, const uint8_t *secret, uint64_t size) { (void)store; (void)store_len; (void)id; (void)id_len; (void)ask_again; (void)secret; (void)size; return -25291; }
