// Standalone because this changes the OpenSSL provider selection for the process.
// From relay/crypto on Linux, run cc test/no_provider.c -lcrypto -o "$tmp/probe".
// With staged macOS libraries use -I.openssl/include -L.openssl/lib -lbc_crypto.
#include "../auth.c"

int main(void) {
    uint8_t key[32], point[65], sig[64], pub[32], ed[64], sum[32];
    const uint8_t msg[] = "test";
    if (!bc_auth_p256_generate(key, 32) || !bc_auth_p256_public(key, 32, point, 65)
        || !bc_auth_es_sign(key, 32, msg, 4, sig, 64)
        || !bc_auth_es_verify(point + 1, 32, point + 33, 32, msg, 4, sig, 64)
        || !bc_auth_ed_public(key, 32, pub, 32) || !bc_auth_ed_sign(key, 32, msg, 4, ed, 64)
        || !bc_auth_ed_verify(pub, 32, msg, 4, ed, 64)
        || !bc_auth_sha256(msg, 4, sum, 32) || !bc_auth_hmac(key, 32, msg, 4, sum, 32)) return 1;
    if (EVP_set_default_properties(NULL, "provider=unavailable") != 1) return 2;
    // Verify the same valid inputs. Every operation must now report failure.
    uint8_t out[65];
    if (bc_auth_p256_generate(out, 32) || bc_auth_p256_public(key, 32, out, 65)
        || bc_auth_es_sign(key, 32, msg, 4, out, 64)
        || bc_auth_es_verify(point + 1, 32, point + 33, 32, msg, 4, sig, 64)
        || bc_auth_ed_public(key, 32, out, 32) || bc_auth_ed_sign(key, 32, msg, 4, out, 64)
        || bc_auth_ed_verify(pub, 32, msg, 4, ed, 64)
        || bc_auth_sha256(msg, 4, out, 32) || bc_auth_hmac(key, 32, msg, 4, out, 32)) return 3;
    return 0;
}
