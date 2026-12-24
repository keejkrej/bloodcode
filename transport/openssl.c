// One SSL and a bounded BIO pair. Blood owns the socket, all waits and timeouts,
// and the source of trust. No pointer into a Blood buffer survives a call.
#include <limits.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <openssl/err.h>
#include <openssl/pem.h>
#include <openssl/ssl.h>
#include <openssl/x509v3.h>

#if OPENSSL_VERSION_MAJOR != 3
#error "Use OpenSSL 3. See transport/README.md"
#endif

typedef struct {
    SSL_CTX *ctx;
    SSL *ssl;
    BIO *net;
    STACK_OF(X509) *denied;
    int anchors;
    int verified;
} Client;

// These values are shared with stream.blood. A positive result is progress,
// zero is a received TLS close_notify, and a negative result is a wait or error.
enum {
    WANT_READ = -1, WANT_WRITE = -2, FAILED = -3, BAD_CERT = -4,
    BAD_NAME = -5, BAD_TIME = -6, BAD_ISSUER = -7, OLD_VERSION = -8
};
enum { BUNDLE, DER, DER_CA, DENIED };

void bc_tls_free(uint64_t handle) {
    Client *c = (Client *)(uintptr_t)handle;
    if (!c) return;
    SSL_free(c->ssl);
    BIO_free(c->net);
    sk_X509_pop_free(c->denied, X509_free);
    SSL_CTX_free(c->ctx);
    free(c);
}

uint64_t bc_tls_new(void) {
    Client *c = calloc(1, sizeof(*c));
    if (!c) return 0;
    c->ctx = SSL_CTX_new(TLS_client_method());
    c->denied = sk_X509_new_null();
    if (!c->ctx || !c->denied || !SSL_CTX_set_min_proto_version(c->ctx, TLS1_3_VERSION)) {
        bc_tls_free((uintptr_t)c);
        return 0;
    }
    SSL_CTX_set_verify(c->ctx, SSL_VERIFY_PEER, NULL);
    SSL_CTX_set_mode(c->ctx, SSL_MODE_ACCEPT_MOVING_WRITE_BUFFER);
    return (uintptr_t)c;
}

static int add_anchor(Client *c, X509 *cert) {
    if (!X509_STORE_add_cert(SSL_CTX_get_cert_store(c->ctx), cert)) return 0;
    c->anchors = 1;
    return 1;
}

int bc_tls_trust(uint64_t handle, int kind, const unsigned char *data, size_t len) {
    Client *c = (Client *)(uintptr_t)handle;
    if (!len || len > INT_MAX || c->ssl) return 0;
    ERR_clear_error();
    if (kind == BUNDLE) {
        BIO *pem = BIO_new_mem_buf(data, (int)len);
        if (!pem) return 0;
        X509 *cert;
        int ok = 1;
        while ((cert = PEM_read_bio_X509_AUX(pem, NULL, NULL, NULL)) != NULL) {
            ok = add_anchor(c, cert);
            X509_free(cert);
            if (!ok) break;
        }
        unsigned long err = ERR_peek_last_error();
        BIO_free(pem);
        ERR_clear_error();
        return ok && c->anchors && ERR_GET_LIB(err) == ERR_LIB_PEM && ERR_GET_REASON(err) == PEM_R_NO_START_LINE;
    }
    const unsigned char *at = data;
    X509 *cert = d2i_X509(NULL, &at, (long)len);
    if (!cert || at != data + len) { X509_free(cert); return 0; }
    if (kind == DENIED && sk_X509_push(c->denied, cert)) return 1;
    // The native ROOT store can include self-signed end-entity certificates.
    int ok = (kind == DER_CA && (X509_check_ca(cert) <= 0 || X509_self_signed(cert, 1) != 1))
        || ((kind == DER_CA || kind == DER) && add_anchor(c, cert));
    X509_free(cert);
    return ok;
}

int bc_tls_start(uint64_t handle, const unsigned char *name, size_t len, int ip) {
    Client *c = (Client *)(uintptr_t)handle;
    char host[256];
    if (!c->anchors || c->ssl || !len || len >= sizeof(host) || memchr(name, 0, len)) return 0;
    memcpy(host, name, len);
    host[len] = 0;
    SSL *ssl = c->ssl = SSL_new(c->ctx);
    if (!ssl) return 0;
    SSL_set_hostflags(ssl, X509_CHECK_FLAG_NEVER_CHECK_SUBJECT | X509_CHECK_FLAG_NO_PARTIAL_WILDCARDS);
    if (ip) {
        if (!X509_VERIFY_PARAM_set1_ip_asc(SSL_get0_param(ssl), host)) return 0;
    } else {
        if (!SSL_set_tlsext_host_name(ssl, host) || !SSL_set1_host(ssl, host)) return 0;
    }
    static const unsigned char protocols[] = "\x08http/1.1";
    if (SSL_set_alpn_protos(ssl, protocols, sizeof(protocols) - 1) != 0) return 0;
    BIO *internal = NULL;
    if (!BIO_new_bio_pair(&internal, 65536, &c->net, 65536)) return 0;
    SSL_set_bio(ssl, internal, internal);
    SSL_set_connect_state(ssl);
    return 1;
}

static int result(Client *c, int rc) {
    if (rc > 0) return rc;
    // SSL_get_error must run on the calling thread, before any other OpenSSL call.
    switch (SSL_get_error(c->ssl, rc)) {
        case SSL_ERROR_WANT_READ: return WANT_READ;
        case SSL_ERROR_WANT_WRITE: return WANT_WRITE;
        case SSL_ERROR_ZERO_RETURN: return 0;
    }
    c->verified = 0;
    unsigned long err = ERR_peek_last_error();
    if (ERR_GET_LIB(err) == ERR_LIB_SSL &&
            (ERR_GET_REASON(err) == SSL_R_TLSV1_ALERT_PROTOCOL_VERSION ||
             ERR_GET_REASON(err) == SSL_R_UNSUPPORTED_PROTOCOL)) return OLD_VERSION;
    switch (SSL_get_verify_result(c->ssl)) {
        case X509_V_OK: return FAILED;
        case X509_V_ERR_HOSTNAME_MISMATCH:
        case X509_V_ERR_IP_ADDRESS_MISMATCH: return BAD_NAME;
        case X509_V_ERR_CERT_NOT_YET_VALID:
        case X509_V_ERR_CERT_HAS_EXPIRED: return BAD_TIME;
        case X509_V_ERR_UNABLE_TO_GET_ISSUER_CERT:
        case X509_V_ERR_UNABLE_TO_GET_ISSUER_CERT_LOCALLY:
        case X509_V_ERR_DEPTH_ZERO_SELF_SIGNED_CERT:
        case X509_V_ERR_SELF_SIGNED_CERT_IN_CHAIN: return BAD_ISSUER;
        default: return BAD_CERT;
    }
}

int bc_tls_handshake(uint64_t handle) {
    Client *c = (Client *)(uintptr_t)handle;
    ERR_clear_error();
    int rc = result(c, SSL_do_handshake(c->ssl));
    if (rc != 1) return rc;
    if (SSL_get_verify_result(c->ssl) != X509_V_OK || !SSL_get0_peer_certificate(c->ssl)) return BAD_CERT;
    STACK_OF(X509) *chain = SSL_get0_verified_chain(c->ssl);
    if (!chain || !sk_X509_num(chain)) return BAD_CERT;
    // A platform denial applies to every certificate in the verified path.
    for (int i = 0; i < sk_X509_num(chain); ++i)
        for (int j = 0; j < sk_X509_num(c->denied); ++j)
            if (X509_cmp(sk_X509_value(chain, i), sk_X509_value(c->denied, j)) == 0) return BAD_CERT;
    const unsigned char *alpn;
    unsigned n;
    SSL_get0_alpn_selected(c->ssl, &alpn, &n);
    if (n && (n != 8 || memcmp(alpn, "http/1.1", 8))) return FAILED;
    c->verified = 1;
    return 1;
}

int bc_tls_read(uint64_t handle, unsigned char *dst, size_t len) {
    Client *c = (Client *)(uintptr_t)handle;
    if (!c->verified || !len || len > INT_MAX) return FAILED;
    ERR_clear_error();
    return result(c, SSL_read(c->ssl, dst, (int)len));
}

int bc_tls_write(uint64_t handle, const unsigned char *src, size_t len) {
    Client *c = (Client *)(uintptr_t)handle;
    if (!c->verified || !len || len > INT_MAX) return FAILED;
    ERR_clear_error();
    return result(c, SSL_write(c->ssl, src, (int)len));
}

int bc_tls_feed(uint64_t handle, const unsigned char *src, size_t len) {
    Client *c = (Client *)(uintptr_t)handle;
    return len <= INT_MAX && BIO_write(c->net, src, (int)len) == (int)len;
}

int bc_tls_drain(uint64_t handle, unsigned char *dst, size_t len) {
    Client *c = (Client *)(uintptr_t)handle;
    if (!BIO_ctrl_pending(c->net)) return 0;
    return len <= INT_MAX ? BIO_read(c->net, dst, (int)len) : FAILED;
}

void bc_tls_shutdown(uint64_t handle) {
    Client *c = (Client *)(uintptr_t)handle;
    if (c->verified) {
        ERR_clear_error();
        (void)SSL_shutdown(c->ssl);
    }
}
