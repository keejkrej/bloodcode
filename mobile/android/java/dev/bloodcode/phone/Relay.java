package dev.bloodcode.phone;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.HashMap;
import java.util.Map;

/** One signed-in account. All I/O runs off the main thread. Each connection owns a Net so
 * closing it cancels its requests. A late reply cannot update a retired account or route. */
final class Relay {
    interface Store extends Proof.Signer {
        String get(String name) throws IOException;
        boolean keep(String name, String value);
        void forget(String name);
    }
    interface Json { Map<?, ?> read(byte[] raw) throws IOException; }
    @SuppressWarnings("serial") static final class SignedOut extends IOException { SignedOut() { super("Sign in again. Your relay ended this session."); } }
    @SuppressWarnings("serial") static final class Offline extends IOException { Offline() { super("This machine is offline."); } }
    @SuppressWarnings("serial") static final class Waiting extends IOException { Waiting() { super("Allow this phone on the machine to connect."); } }

    private static final String GRANT = "urn:ietf:params:oauth:grant-type:token-exchange";
    private static final String ACCESS = "urn:ietf:params:oauth:token-type:access_token";
    private static final String BOOTSTRAP = "urn:t3:params:oauth:token-type:environment-bootstrap";
    private static final String TOKEN = Login.APP + "/token", TICKET = "/api/auth/websocket-ticket/rpc";

    final String origin;
    private final Store store;
    private final Json json;
    private final Slot account;
    private volatile long aheadSeconds;
    private volatile boolean retired;

    Relay(String origin, Store store, Json json) throws IOException {
        new Net.Place(origin);
        this.origin = origin;
        this.store = store;
        this.json = json;
        account = new Slot("relay " + origin);
    }

    private static byte[] utf8(String text) { return text.getBytes(StandardCharsets.UTF_8); }

    private static final class Token {
        final String value;
        final long until;
        Token(String value, long until) throws IOException {
            if (value.isEmpty() || value.length() > 8192 || !value.matches("[a-zA-Z0-9._~-]+")) throw new IOException("Malformed token.");
            this.value = value;
            this.until = until;
        }
        static Token read(String raw) throws IOException {
            if (raw == null) return null;
            int at = raw.indexOf(' ');
            if (at <= 0) throw new IOException("Unreadable session.");
            try { return new Token(raw.substring(at + 1), Long.parseLong(raw.substring(0, at))); }
            catch (NumberFormatException e) { throw new IOException("Unreadable session."); }
        }
        String saved() { return until + " " + value; }
        boolean due() { return until <= System.currentTimeMillis() + 60_000L; }
    }

    /** Serialize renewal of a credential. Do not hold the store lock over the network. The
     * store lock orders any last write before a removal, even when the response arrives late. */
    private final class Slot {
        final String name;
        volatile boolean gone;
        Token held;
        Slot(String name) { this.name = name; }
        void check(Net net) throws IOException {
            if (retired || gone || net.closed()) throw new IOException("This connection has ended.");
        }
        synchronized Token saved() throws IOException {
            if (held == null) held = Token.read(store.get(name));
            return held;
        }
        synchronized Token save(Net net, Token token) throws IOException {
            synchronized (store) {
                check(net);
                if (!store.keep(name, token.saved())) throw new IOException("The phone could not keep the session safely.");
                held = token;
            }
            return token;
        }
    }

    boolean restored() throws IOException { return !retired && account.saved() != null; }
    /** Restore the grant, key and drafts together before allowing any save to overwrite them. */
    String restoreState(String state) throws IOException {
        if (!restored()) throw new IOException("Missing saved account.");
        try { if (store.publicKey() == null) throw new IOException(); }
        catch (Exception e) { throw new IOException("Cannot read the phone's sign-in key."); }
        return store.get(state);
    }

    void retire() { retired = true; }

    private Map<String, String> headers(String method, String url, String token) throws IOException {
        Map<String, String> h = new HashMap<>();
        if (token != null) h.put("Authorization", "DPoP " + token);
        h.put("DPoP", Proof.make(store, method, url, token, aheadSeconds));
        return h;
    }

    /** A clock correction comes only from the configured relay, never a machine or an intent. */
    private Net.Answer call(Net net, String host, String path, String token, String form, boolean relay) throws IOException {
        return transmit(net, host, path, token, form, relay, false);
    }

    private Net.Answer transmit(Net net, String host, String path, String token, String form, boolean relay, boolean ending) throws IOException {
        String method = form == null ? "GET" : "POST";
        for (int attempt = 0; ; attempt++) {
            if (retired && !ending || net.closed()) throw new IOException("Signed out.");
            Map<String, String> h = headers(method, host + path, token);
            if (form != null) h.put("Content-Type", "application/x-www-form-urlencoded");
            Net.Answer a = net.http(host, method, path, h, form == null ? null : utf8(form));
            if (!relay || attempt != 0 || a.status != 400) return a;
            Map<?, ?> error = json.read(a.body);
            if (!"proof".equals(error.get("error")) || !"time_window".equals(error.get("reason"))) return a;
            long server = Directory.number(error, "now");
            if (server < 1_500_000_000L || server > 10_000_000_000L) return a;
            aheadSeconds = server - System.currentTimeMillis() / 1000;
        }
    }

    private Map<?, ?> response(Net.Answer a, boolean relay) throws IOException {
        if (a.status == 200) return json.read(a.body);
        if (a.status == 401 && relay && "signed_out".equals(json.read(a.body).get("error"))) throw new SignedOut();
        if (!relay && a.status == 403 && "EnvironmentConnectApprovalPendingError".equals(json.read(a.body).get("_tag"))) throw new Waiting();
        if (a.status == 401 || a.status == 403) throw new Net.Refused("The request was not authorized.");
        if (a.status == 409 || a.status == 503) throw new Offline();
        throw new IOException("Server response " + a.status);
    }

    private Token exchange(Net net, String host, String body, boolean relay) throws IOException {
        Map<?, ?> result = response(call(net, host, relay ? TOKEN : "/oauth/token", null, body, relay), relay);
        long seconds = Directory.number(result, "expires_in");
        if (!"DPoP".equals(result.get("token_type")) || seconds < 1 || seconds > 86_400L) throw new IOException("Expected a key-bound session.");
        return new Token(Directory.string(result, "access_token"), System.currentTimeMillis() + seconds * 1000);
    }

    private static String renewal(String access) throws IOException {
        return Login.form("grant_type", GRANT, "subject_token_type", ACCESS, "requested_token_type", ACCESS, "subject_token", access);
    }

    void enter(Net net, String form) throws IOException {
        account.save(net, exchange(net, origin, form, true));
    }

    private Token access(Net net, Token refused) throws IOException {
        synchronized (account) {
            account.check(net);
            Token token = account.saved();
            if (token == null) throw new SignedOut();
            return token.due() || token == refused ? account.save(net, exchange(net, origin, renewal(token.value), true)) : token;
        }
    }

    private Net.Answer request(Net net, String path, String body) throws IOException {
        Token t = access(net, null);
        Net.Answer a = call(net, origin, Login.APP + path, t.value, body, true);
        if (a.status == 401 && "expired".equals(json.read(a.body).get("error")))
            a = call(net, origin, Login.APP + path, access(net, t).value, body, true);
        account.check(net);
        return a;
    }

    Directory list(Net net, String after) throws IOException {
        String path = "/machines" + (after.isEmpty() ? "" : "?after=" + Login.encode(after));
        return new Directory(origin, response(request(net, path, null), true));
    }

    Net.Wire feed(Net net, long after) throws IOException {
        String path = Login.APP + "/feed";
        Token t = access(net, null);
        return net.new Wire(origin, path + (after < 0 ? "" : "?after=" + after), headers("GET", origin + path, t.value), 4 << 20, () -> !retired);
    }

    /** This single operation may run after retirement. The host clears local storage regardless
     * of the outcome, and reports when the dashboard could not be reached to end the session. */
    boolean revoke(Net net) {
        try {
            Token t = account.saved();
            if (t == null) return false;
            String path = Login.APP + "/sign-out";
            for (int attempt = 0; attempt < 2; attempt++) {
                Net.Answer answer = transmit(net, origin, path, t.value, "", true, true);
                if (answer.status == 204) return true;
                if (answer.status != 401) return false;
                String why = Directory.string(json.read(answer.body), "error");
                if ("signed_out".equals(why)) return true;
                if (!"expired".equals(why) || attempt != 0) return false;
                // Renew for this final request only. Never save the token or reactivate the account.
                Map<?, ?> next = response(transmit(net, origin, TOKEN, null, renewal(t.value), true, true), true);
                if (!"DPoP".equals(next.get("token_type"))) return false;
                t = new Token(Directory.string(next, "access_token"), 0);
            }
        } catch (SignedOut ended) { return true; } catch (IOException ignored) { }
        return false;
    }

    /** A route is immutable. A changed label, environment or address gets a new object. */
    final class Route {
        final Directory.Machine machine;
        final String cache;
        private final Slot session;
        private String waiting = "";
        private volatile boolean online;

        Route(Directory.Machine machine) {
            this.machine = machine;
            online = machine.online;
            String key = origin + " " + machine.label + " " + machine.id + " " + machine.url;
            session = new Slot("session " + key);
            cache = "threads " + key;
        }

        boolean available(boolean now) {
            boolean back = !online && now;
            online = now;
            return back;
        }
        void retire() { session.gone = true; }
        void forget() { synchronized (store) { store.forget(session.name); store.forget(cache); } }
        boolean current() { return !retired && !session.gone; }
        void keepThreads(String text) { synchronized (store) { if (current()) store.keep(cache, text); } }

        private Token connect(Net net) throws IOException {
            session.check(net);
            Net.Answer r = request(net, "/machines/" + machine.label + "/connect", Login.form("ticket", waiting));
            session.check(net);
            if (r.status == 403) {
                Map<?, ?> reason = json.read(r.body);
                if ("waits".equals(reason.get("error"))) {
                    waiting = Directory.string(reason, "ticket");
                    if (waiting.length() > 80) waiting = "";
                    throw new Waiting();
                }
            }
            waiting = "";
            Map<?, ?> door = response(r, true);
            if (!machine.url.equals(door.get("url")) || !machine.id.equals(door.get("environmentId")))
                throw new Net.Refused("The machine changed. Refresh the list.");
            String body = Login.form("grant_type", GRANT, "subject_token_type", BOOTSTRAP, "requested_token_type", ACCESS,
                "subject_token", Directory.string(door, "code"), "client_label", "Bloodcode", "client_device_type", "mobile", "client_os", "Android");
            session.check(net);
            return session.save(net, exchange(net, machine.url, body, false));
        }

        private Token credential(Net net, Token refused) throws IOException {
            synchronized (session) {
                session.check(net);
                Token t = session.saved();
                if (t != null && !t.due() && t != refused) return t;
                if (t != null) {
                    try { return session.save(net, exchange(net, machine.url, renewal(t.value), false)); }
                    catch (Net.Refused denied) { /* Get a new grant from the relay. */ }
                }
                return connect(net);
            }
        }

        Net.Wire open(Net net) throws IOException {
            session.check(net);
            if (!online) throw new Offline();
            // The server identifies itself before it is given a bootstrap or a saved credential.
            Net.Answer card = net.http(machine.url, "GET", "/.well-known/t3/environment", Collections.emptyMap(), null);
            if (!machine.id.equals(response(card, false).get("environmentId")))
                throw new Net.Refused("A different machine answers there.");
            Token token = credential(net, null);
            session.check(net);
            Net.Answer a = call(net, machine.url, TICKET, token.value, "", false);
            if (a.status == 401 || a.status == 403)
                a = call(net, machine.url, TICKET, credential(net, token).value, "", false);
            String ticket = Directory.string(response(a, false), "ticket");
            session.check(net);
            String path = "/ws?orchestrationProtocol=2&frameParts=1&wsTicket=" + Login.encode(ticket);
            return net.new Wire(machine.url, path, Collections.singletonMap("DPoP", Proof.make(store, "GET", machine.url + "/ws", ticket, aheadSeconds)), Net.MAX, this::current);
        }

        Net.Answer fetch(Net net, String method, String path, Map<String, String> extra, byte[] body, boolean signed) throws IOException {
            session.check(net);
            if (!path.startsWith("/api/") || path.contains("..")) throw new IOException("Unexpected path.");
            Map<String, String> h = new HashMap<>();
            for (Map.Entry<String, String> field : extra.entrySet()) {
                String k = field.getKey();
                if (k.equalsIgnoreCase("content-type") || k.equalsIgnoreCase("x-t3-orchestration-protocol")) h.put(k, field.getValue());
            }
            if (!signed && !(method.equals("POST") && path.startsWith("/api/attachments/upload/"))) throw new IOException("Unexpected unsigned request.");
            Token t = signed ? credential(net, null) : null;
            if (signed) h.putAll(headers(method, machine.url + path, t.value));
            session.check(net);
            Net.Answer a = net.http(machine.url, method, path, h, body);
            if (signed && a.status == 401 && method.equals("GET")) {
                h.putAll(headers(method, machine.url + path, credential(net, t).value));
                session.check(net);
                a = net.http(machine.url, method, path, h, null);
            }
            session.check(net);
            return a;
        }
    }
}
