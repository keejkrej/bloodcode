package dev.bloodcode.phone;

import java.io.IOException;
import java.math.BigInteger;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.interfaces.ECPublicKey;
import java.util.Base64;
import java.util.UUID;

/** Says that the owner of a key makes one request (RFC 9449). The key itself stays with the `Signer`. */
final class Proof {
    interface Signer {
        ECPublicKey publicKey() throws Exception;
        /** An ECDSA signature with SHA-256, in DER. */
        byte[] sign(byte[] text) throws Exception;
    }

    private Proof() {}

    static String base64(byte[] b) { return Base64.getUrlEncoder().withoutPadding().encodeToString(b); }
    private static byte[] utf8(String s) { return s.getBytes(StandardCharsets.UTF_8); }
    static byte[] sha256(String s) throws java.security.NoSuchAlgorithmException { return MessageDigest.getInstance("SHA-256").digest(utf8(s)); }

    /** Exactly 32 bytes, from the right end of the number. */
    static byte[] whole(BigInteger n) {
        byte[] b = n.toByteArray(), out = new byte[32];
        int k = Math.min(b.length, 32);
        System.arraycopy(b, b.length - k, out, 32 - k, k);
        return out;
    }

    /** The two numbers of a DER signature, 32 bytes each. */
    static byte[] raw(byte[] der) throws IOException {
        byte[] out = new byte[64];
        if (der.length < 8 || der.length > 72 || der[0] != 48 || der[1] != der.length - 2) throw new IOException("Malformed signature.");
        int at = 2;
        for (int half = 0; half < 2; half++) {
            if (at + 2 > der.length || der[at] != 2) throw new IOException("a malformed signature");
            int n = der[at + 1], from = at + 2;
            if (n <= 0 || n > 33 || from + n > der.length || n == 33 && der[from] != 0) throw new IOException("a malformed signature");
            byte[] part = whole(new BigInteger(1, java.util.Arrays.copyOfRange(der, from, from + n)));
            System.arraycopy(part, 0, out, half * 32, 32);
            at = from + n;
        }
        if (at != der.length) throw new IOException("Malformed signature.");
        return out;
    }

    /** The key's name (RFC 7638). */
    static String thumbprint(Signer s) throws Exception {
        ECPublicKey k = s.publicKey();
        return base64(sha256("{\"crv\":\"P-256\",\"kty\":\"EC\",\"x\":\"" + base64(whole(k.getW().getAffineX())) + "\",\"y\":\"" + base64(whole(k.getW().getAffineY())) + "\"}"));
    }

    /** `url` is one of our own making, so nothing in it needs quoting. `token` is null while there is none. */
    static String make(Signer s, String method, String url, String token, long aheadSeconds) throws IOException {
        try {
            if (url.indexOf('"') >= 0 || url.indexOf('\\') >= 0) throw new IOException("a malformed address");
            ECPublicKey k = s.publicKey();
            int end = url.indexOf('?');
            String head = "{\"typ\":\"dpop+jwt\",\"alg\":\"ES256\",\"jwk\":{\"kty\":\"EC\",\"crv\":\"P-256\",\"x\":\"" + base64(whole(k.getW().getAffineX())) + "\",\"y\":\"" + base64(whole(k.getW().getAffineY())) + "\"}}";
            String body = "{\"htm\":\"" + method + "\",\"htu\":\"" + (end < 0 ? url : url.substring(0, end)) + "\",\"jti\":\"" + UUID.randomUUID() + "\",\"iat\":" + (System.currentTimeMillis() / 1000 + aheadSeconds)
                + (token == null ? "" : ",\"ath\":\"" + base64(sha256(token)) + "\"") + "}";
            String text = base64(utf8(head)) + "." + base64(utf8(body));
            return text + "." + base64(raw(s.sign(utf8(text))));
        } catch (IOException e) { throw e; } catch (Exception e) { throw new IOException("The phone's key cannot be used.", e); }
    }
}
