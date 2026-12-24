package dev.bloodcode.phone;

import java.io.IOException;
import java.net.URI;
import java.net.URISyntaxException;
import java.net.URLDecoder;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.HashMap;
import java.util.Map;

/** One visit to the system browser. Only state and a challenge go to the browser. The verifier
 * stays in the sealed vault across activity or process death and is consumed before exchange. */
final class Login {
    static final String APP = "/-relay/app", BACK = "bloodcode://signin";
    private static final long WAIT_MS = 10 * 60_000L;
    private static final SecureRandom RANDOM = new SecureRandom();
    private final String state, verifier;
    private final long started;

    private Login(long when, String state, String verifier) {
        this.started = when;
        this.state = state;
        this.verifier = verifier;
    }

    private static String random() {
        byte[] bytes = new byte[32];
        RANDOM.nextBytes(bytes);
        return Proof.base64(bytes);
    }

    static Login begin(long now) { return new Login(now, random(), random()); }

    String saved() { return started + " " + state + " " + verifier; }

    static Login restore(String saved, long now) {
        if (saved == null) return null;
        String[] parts = saved.split(" ", -1);
        if (parts.length != 3 || !parts[1].matches("[A-Za-z0-9_-]{43}") || !parts[2].matches("[A-Za-z0-9_-]{43}")) return null;
        try {
            long start = Long.parseLong(parts[0]);
            if (start < now - WAIT_MS || start > now) return null;
            return new Login(start, parts[1], parts[2]);
        } catch (NumberFormatException e) { return null; }
    }

    static String encode(String s) throws IOException { return URLEncoder.encode(s, "UTF-8"); }

    static String form(String... pairs) throws IOException {
        StringBuilder text = new StringBuilder();
        for (int i = 0; i < pairs.length; i += 2) {
            if (i != 0) text.append('&');
            text.append(encode(pairs[i])).append('=').append(encode(pairs[i + 1]));
        }
        return text.toString();
    }

    String page(String origin, Proof.Signer key) throws Exception {
        new Net.Place(origin);
        return origin + APP + "/authorize?" + form("client_id", "bloodcode", "response_type", "code",
            "redirect_uri", BACK, "state", state, "code_challenge_method", "S256",
            "code_challenge", Proof.base64(Proof.sha256(verifier)), "dpop_jkt", Proof.thumbprint(key),
            "device", "Bloodcode on Android");
    }

    /** Null for a link that isn't ours, empty for an explicit cancellation, otherwise the POST
     * body. Never use an address, message, or any other instructions supplied by an intent. */
    String callback(String url) throws IOException {
        if (url == null || url.length() > 4096 || !url.startsWith(BACK + "?")) return null;
        try {
            URI u = new URI(url);
            if (u.getRawFragment() != null || u.getRawQuery() == null) return null;
            Map<String, String> fields = new HashMap<>();
            for (String p : u.getRawQuery().split("&", -1)) {
                int i = p.indexOf('=');
                if (i < 1) return null;
                String name = URLDecoder.decode(p.substring(0, i), "UTF-8");
                if (fields.put(name, URLDecoder.decode(p.substring(i + 1), "UTF-8")) != null) return null;
            }
            String given = fields.get("state");
            if (given == null || !MessageDigest.isEqual(state.getBytes(StandardCharsets.UTF_8), given.getBytes(StandardCharsets.UTF_8))) return null;
            String code = fields.get("code");
            if (fields.containsKey("error")) return code == null && "access_denied".equals(fields.get("error")) ? "" : null;
            if (code == null || !code.matches("[a-f0-9]{64}")) return null;
            return form("grant_type", "authorization_code", "code", code, "code_verifier", verifier, "redirect_uri", BACK, "client_id", "bloodcode");
        } catch (URISyntaxException | IllegalArgumentException e) { return null; }
    }
}
