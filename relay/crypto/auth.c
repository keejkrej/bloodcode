// Blood owns all buffers. Each entry takes (pointer, size) slices, returns 1 on
// success and releases all OpenSSL objects before returning to Blood.
#if !__has_include(<openssl/evp.h>)
#error "Bloodcode sign-in requires OpenSSL 3 headers and libcrypto for this target"
#else
#define OPENSSL_API_COMPAT 30000
#define OPENSSL_NO_DEPRECATED
#define OPENSSL_NO_FILENAMES
#include <openssl/bn.h>
#include <openssl/core_names.h>
#include <openssl/crypto.h>
#include <openssl/ec.h>
#include <openssl/err.h>
#include <openssl/evp.h>
#include <openssl/params.h>
#include <stdint.h>
#include <string.h>

// Invalid signatures may leave errors on the thread used for the next TLS call.
static int32_t result(int ok) {
    ERR_clear_error();
    return ok == 1;
}

int32_t bc_auth_equal(const uint8_t *a, size_t an, const uint8_t *b, size_t bn) {
    return an == bn && (!an || CRYPTO_memcmp(a, b, an) == 0);
}

int32_t bc_auth_sha256(const uint8_t *msg, size_t n, uint8_t *out, size_t cap) {
    size_t written = 0;
    return result(cap == 32 && EVP_Q_digest(NULL, "SHA256", NULL, msg, n, out, &written) == 1
                  && written == cap);
}

int32_t bc_auth_hmac(const uint8_t *key, size_t len, const uint8_t *msg, size_t n,
                     uint8_t *out, size_t cap) {
    size_t written = 0;
    return result(cap == 32 && len && EVP_Q_mac(NULL, "HMAC", NULL, "SHA256", NULL,
                  key, len, msg, n, out, cap, &written) && written == cap);
}

// Pure Ed25519 signs the message directly. ES256 hashes it once inside EVP.
static int sign_message(EVP_PKEY *key, const char *digest, const uint8_t *msg, size_t n,
                        uint8_t *out, size_t *written) {
    EVP_MD_CTX *ctx = EVP_MD_CTX_new();
    int ok = key && ctx && EVP_DigestSignInit_ex(ctx, NULL, digest, NULL, NULL, key, NULL) == 1
             && EVP_DigestSign(ctx, out, written, msg, n) == 1;
    EVP_MD_CTX_free(ctx);
    return ok;
}

static int verify_message(EVP_PKEY *key, const char *digest, const uint8_t *msg, size_t n,
                          const uint8_t *sig, size_t len) {
    EVP_MD_CTX *ctx = EVP_MD_CTX_new();
    int ok = key && ctx && EVP_DigestVerifyInit_ex(ctx, NULL, digest, NULL, NULL, key, NULL) == 1
             && EVP_DigestVerify(ctx, sig, len, msg, n) == 1;
    EVP_MD_CTX_free(ctx);
    return ok;
}

int32_t bc_auth_ed_public(const uint8_t *seed, size_t len, uint8_t *out, size_t cap) {
    if (len != 32 || cap != 32) return 0;
    EVP_PKEY *key = EVP_PKEY_new_raw_private_key_ex(NULL, "ED25519", NULL, seed, len);
    int ok = key && EVP_PKEY_get_raw_public_key(key, out, &cap) == 1 && cap == 32;
    EVP_PKEY_free(key);
    return result(ok);
}

int32_t bc_auth_ed_sign(const uint8_t *seed, size_t len, const uint8_t *msg, size_t n,
                        uint8_t *out, size_t cap) {
    if (len != 32 || cap != 64) return 0;
    EVP_PKEY *key = EVP_PKEY_new_raw_private_key_ex(NULL, "ED25519", NULL, seed, len);
    int ok = sign_message(key, NULL, msg, n, out, &cap) && cap == 64;
    EVP_PKEY_free(key);
    return result(ok);
}

int32_t bc_auth_ed_verify(const uint8_t *pub, size_t len, const uint8_t *msg, size_t n,
                          const uint8_t *sig, size_t siglen) {
    if (len != 32 || siglen != 64) return 0;
    EVP_PKEY *key = EVP_PKEY_new_raw_public_key_ex(NULL, "ED25519", NULL, pub, len);
    int ok = verify_message(key, NULL, msg, n, sig, siglen);
    EVP_PKEY_free(key);
    return result(ok);
}

int32_t bc_auth_p256_generate(uint8_t *out, size_t cap) {
    if (cap != 32) return 0;
    EVP_PKEY *key = EVP_PKEY_Q_keygen(NULL, NULL, "EC", "prime256v1");
    BIGNUM *d = NULL;
    int ok = key && EVP_PKEY_get_bn_param(key, OSSL_PKEY_PARAM_PRIV_KEY, &d) == 1
             && BN_bn2binpad(d, out, 32) == 32;
    BN_clear_free(d);
    EVP_PKEY_free(key);
    if (!ok) OPENSSL_cleanse(out, cap);
    return result(ok);
}

// The desktop stores just the 32-byte private value. Wrap it in RFC 5915
// ECPrivateKey with the P-256 named curve and no optional public point. The
// OpenSSL decoder derives the public key. Reject invalid saved keys as well.
static EVP_PKEY *desktop_key(const uint8_t *secret) {
    uint8_t der[51] = {
        0x30, 0x31, 0x02, 0x01, 0x01, 0x04, 0x20,
        [39] = 0xa0, 0x0a, 0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07
    };
    memcpy(der + 7, secret, 32);
    const uint8_t *p = der;
    EVP_PKEY *key = d2i_PrivateKey_ex(EVP_PKEY_EC, NULL, &p, sizeof(der), NULL, NULL);
    OPENSSL_cleanse(der, sizeof(der));
    EVP_PKEY_CTX *check = key ? EVP_PKEY_CTX_new_from_pkey(NULL, key, NULL) : NULL;
    if (!check || p != der + sizeof(der) || EVP_PKEY_private_check(check) != 1) {
        EVP_PKEY_free(key);
        key = NULL;
    }
    EVP_PKEY_CTX_free(check);
    return key;
}

int32_t bc_auth_p256_public(const uint8_t *secret, size_t len, uint8_t *out, size_t cap) {
    if (len != 32 || cap != 65) return 0;
    EVP_PKEY *key = desktop_key(secret);
    size_t written = 0;
    int ok = key && EVP_PKEY_get_octet_string_param(key, OSSL_PKEY_PARAM_ENCODED_PUBLIC_KEY,
             out, cap, &written) == 1 && written == cap && out[0] == POINT_CONVERSION_UNCOMPRESSED;
    EVP_PKEY_free(key);
    return result(ok);
}

// JWS uses two fixed-width, unsigned integers (RFC 7518 section 3.4).
// Let OpenSSL handle the DER encoding in both directions.
int32_t bc_auth_es_sign(const uint8_t *secret, size_t len, const uint8_t *msg, size_t n,
                        uint8_t *out, size_t cap) {
    if (len != 32 || cap != 64) return 0;
    EVP_PKEY *key = desktop_key(secret);
    uint8_t der[72];
    size_t written = sizeof(der);
    const uint8_t *p = der;
    ECDSA_SIG *sig = NULL;
    if (sign_message(key, "SHA256", msg, n, der, &written) && written <= sizeof(der))
        sig = d2i_ECDSA_SIG(NULL, &p, (long)written);
    int ok = sig && p == der + written && BN_bn2binpad(ECDSA_SIG_get0_r(sig), out, 32) == 32
             && BN_bn2binpad(ECDSA_SIG_get0_s(sig), out + 32, 32) == 32;
    ECDSA_SIG_free(sig);
    EVP_PKEY_free(key);
    return result(ok);
}

static EVP_PKEY *public_key(const uint8_t *x, const uint8_t *y) {
    uint8_t point[65] = { POINT_CONVERSION_UNCOMPRESSED };
    memcpy(point + 1, x, 32);
    memcpy(point + 33, y, 32);
    char group[] = "prime256v1";
    OSSL_PARAM params[] = {
        OSSL_PARAM_utf8_string(OSSL_PKEY_PARAM_GROUP_NAME, group, 0),
        OSSL_PARAM_octet_string(OSSL_PKEY_PARAM_PUB_KEY, point, sizeof(point)),
        OSSL_PARAM_END
    };
    EVP_PKEY *key = NULL;
    EVP_PKEY_CTX *ctx = EVP_PKEY_CTX_new_from_name(NULL, "EC", NULL);
    int ok = ctx && EVP_PKEY_fromdata_init(ctx) == 1
             && EVP_PKEY_fromdata(ctx, &key, EVP_PKEY_PUBLIC_KEY, params) == 1;
    EVP_PKEY_CTX_free(ctx);
    EVP_PKEY_CTX *check = ok ? EVP_PKEY_CTX_new_from_pkey(NULL, key, NULL) : NULL;
    if (!check || EVP_PKEY_public_check(check) != 1) {
        EVP_PKEY_free(key);
        key = NULL;
    }
    EVP_PKEY_CTX_free(check);
    return key;
}

int32_t bc_auth_es_verify(const uint8_t *x, size_t xn, const uint8_t *y, size_t yn,
                          const uint8_t *msg, size_t n, const uint8_t *raw, size_t len) {
    if (xn != 32 || yn != 32 || len != 64) return 0;
    EVP_PKEY *key = public_key(x, y);
    if (!key) return result(0);
    ECDSA_SIG *sig = ECDSA_SIG_new();
    BIGNUM *r = BN_bin2bn(raw, 32, NULL);
    BIGNUM *s = BN_bin2bn(raw + 32, 32, NULL);
    uint8_t *der = NULL;
    int size = 0;
    if (sig && r && s && ECDSA_SIG_set0(sig, r, s) == 1) {
        size = i2d_ECDSA_SIG(sig, &der);
    } else {
        BN_free(r);
        BN_free(s);
    }
    int ok = size > 0 && verify_message(key, "SHA256", msg, n, der, (size_t)size);
    OPENSSL_free(der);
    ECDSA_SIG_free(sig);
    EVP_PKEY_free(key);
    return result(ok);
}
#endif
