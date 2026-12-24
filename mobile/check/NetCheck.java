package dev.bloodcode.phone;

import com.google.gson.Gson;
import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.Signature;
import java.security.interfaces.ECPublicKey;
import java.security.spec.ECGenParameterSpec;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.FutureTask;
import java.util.concurrent.TimeUnit;
import javax.net.ssl.SSLHandshakeException;

/** The Android app's network and session code against real servers. The JVM stands in only
 * for the platform JSON reader and Keystore. See android.mjs for the local browser and CA. */
final class NetCheck {
    private static final Gson JSON = new Gson();
    private static final BufferedReader INPUT = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8));
    private static void check(String what, boolean ok) {
        if (!ok) throw new AssertionError(what);
        System.out.println("ok   " + what);
    }

    private static final class Keys implements Relay.Store {
        final Map<String, String> saved = new HashMap<>();
        final KeyPair key;
        Keys() throws Exception {
            KeyPairGenerator g = KeyPairGenerator.getInstance("EC");
            g.initialize(new ECGenParameterSpec("secp256r1"));
            key = g.generateKeyPair();
        }
        public ECPublicKey publicKey() { return (ECPublicKey) key.getPublic(); }
        public byte[] sign(byte[] text) throws Exception {
            Signature s = Signature.getInstance("SHA256withECDSA");
            s.initSign(key.getPrivate());
            s.update(text);
            return s.sign();
        }
        public synchronized String get(String name) { return saved.get(name); }
        public synchronized boolean keep(String name, String value) { saved.put(name, value); return true; }
        public synchronized void forget(String name) { saved.remove(name); }
    }

    private static Map<?, ?> read(byte[] raw) {
        return JSON.fromJson(new String(raw, StandardCharsets.UTF_8), Map.class);
    }

    /** Hold a successful token reply just before the app can persist it. */
    private static final class Delay implements Relay.Json {
        private final CountDownLatch arrived = new CountDownLatch(1), go = new CountDownLatch(1);
        public Map<?, ?> read(byte[] raw) throws IOException {
            Map<?, ?> m = NetCheck.read(raw);
            if (m.containsKey("access_token")) {
                arrived.countDown();
                try { if (!go.await(5, TimeUnit.SECONDS)) throw new IOException("time out"); }
                catch (InterruptedException e) { throw new IOException(e); }
            }
            return m;
        }
        void during(Operation operation, Runnable remove) throws Exception {
            FutureTask<Boolean> late = new FutureTask<>(() -> {
                try { operation.run(); return false; }
                catch (IOException expected) { return true; }
            });
            new Thread(late).start();
            if (!arrived.await(15, TimeUnit.SECONDS)) throw new AssertionError("no response to hold");
            remove.run();
            go.countDown();
            check("a token response delivered after retirement is discarded", late.get(5, TimeUnit.SECONDS));
        }
    }

    private interface Operation { void run() throws IOException; }
    private static void refused(String what, Operation operation) throws Exception {
        try { operation.run(); throw new AssertionError(what); }
        catch (IOException expected) { check(what, true); }
    }

    private static String login(String origin, Keys keys) throws Exception {
        long now = System.currentTimeMillis();
        Login start = Login.begin(now);
        String page = start.page(origin, keys);
        String raw = start.saved();
        Login l = Login.restore(raw, now + 30_000);
        check("the browser receives the S256 challenge, never the verifier", l != null
            && page.contains("code_challenge_method=S256") && !page.contains(raw.split(" ")[2]));
        check("stale, future and malformed sign-ins are dropped", Login.restore(raw, now + 600_001) == null
            && Login.restore(raw, now - 1) == null && Login.restore("x", now) == null);
        System.out.println("visit " + page);
        String back = INPUT.readLine();
        check("the signed identity provider redirects to the app", back != null && back.startsWith(Login.BACK + "?"));
        String state = raw.split(" ")[1];
        for (String invalid : List.of(back.replace("signin?", "signin.evil?"), back + "#foo", back.replace(state, "wrong"),
                back + "&state=" + state, back + "&code=second", back + "&error=access_denied", Login.BACK + "?state=%")) {
            if (l.callback(invalid) != null) throw new AssertionError("bad callback accepted");
        }
        check("callback state, destination, duplicates and cancellation are checked",
            "".equals(l.callback(Login.BACK + "?error=access_denied&state=" + state)) && l.callback(back) != null);
        return l.callback(back);
    }

    private static void rpc(Net.Wire w) throws IOException {
        w.write(1, "{\"_tag\":\"Request\",\"id\":\"1\",\"tag\":\"server.getConfig\",\"payload\":{},\"headers\":[]}".getBytes(StandardCharsets.UTF_8));
        for (int i = 0; i < 80; i++) {
            byte[] raw = w.next();
            if (raw == null) break;
            String answer = new String(raw, StandardCharsets.UTF_8);
            if (answer.contains("\"Exit\"") && answer.contains("\"Success\"")) return;
        }
        throw new AssertionError("No RPC response");
    }

    public static void main(String[] args) throws Exception {
        String origin = args[0];
        Net n = new Net();
        if (args.length > 1 && "untrusted".equals(args[1])) {
            try { n.http(origin, "GET", "/", Map.of(), null); throw new AssertionError("accepted unknown CA"); }
            catch (SSLHandshakeException expected) { check("an untrusted relay receives no request", true); }
            return;
        }
        for (String bad : List.of(origin.replace("https:", "http:"), origin + "/", origin + "#x", origin + "?x",
                "https://u@host", "https://a:0", "https://a:99999", "https://host:0443", "https://host./"))
            try { new Net.Place(bad); throw new AssertionError("bad origin accepted"); } catch (Net.Refused expected) { }
        check("only canonical HTTPS origins are accepted", true);
        try { n.http("https://127.0.0.1:" + URI.create(origin).getPort(), "GET", "/", Map.of(), null); throw new AssertionError("accepted wrong hostname"); }
        catch (SSLHandshakeException expected) { check("a trusted leaf for the wrong host is refused", true); }
        Keys keys = new Keys();
        String body = login(origin, keys);
        Relay relay = new Relay(origin, keys, NetCheck::read);
        relay.enter(n, body);
        refused("the browser callback can only be used once", () -> relay.enter(n, body));
        String account = "relay " + origin;
        String old = keys.get(account);
        keys.keep(account, "0" + old.substring(old.indexOf(' ')));
        Relay resumed = new Relay(origin, keys, NetCheck::read);
        Directory d = resumed.list(n, "");
        check("a restored session renews with a fresh proof and lists four live machines", resumed.restored()
            && !keys.get(account).startsWith("0 ") && d.machines.size() == 4 && d.machines.stream().allMatch(m -> m.online));
        Directory.Machine first = d.machines.get(0);
        refused("a roster cannot redirect machine credentials elsewhere", () -> new Directory(origin, Map.of("machines",
            List.of(Map.of("name", "a", "id", "box", "environmentId", "a", "url", "https://foreign.test", "online", true)))));
        Map<String, Object> ask = Map.of("t", "thread", "what", "asks", "machine", first.label, "thread", "abc");
        check("notification hints are scoped to a verified machine", first.id.equals(d.news(ask).get("machine"))
            && d.news(Map.of("t", "thread", "what", "asks", "machine", "unknown", "thread", "abc")) == null);
        Delay held = new Delay();
        Relay alternate = new Relay(origin, keys, held);
        Relay.Route gone = alternate.new Route(first);
        gone.keepThreads("old threads");
        held.during(() -> gone.open(new Net()), () -> { gone.retire(); gone.forget(); });
        gone.keepThreads("late threads");
        check("a retired route cannot restore a session or its cached threads", !gone.current() && keys.saved.size() == 1);
        refused("a retired route cannot fetch again", () -> gone.fetch(new Net(), "GET", "/api/auth/session", Map.of(), null, true));
        for (Directory.Machine m : d.machines) {
            Relay.Route route = resumed.new Route(m);
            Net group = new Net();
            Net.Wire open = route.open(group);
            rpc(open);
            check("a machine accepts its DPoP socket and authenticated API", route.fetch(group, "GET", "/api/auth/session", Map.of(), null, true).status == 200);
            route.retire();
            refused("a replaced route cannot use its former socket", () -> open.write(1, new byte[0]));
            Runnable stop = group.cancel();
            refused("a cancelled connection cannot send a queued message", () -> open.write(1, new byte[0]));
            stop.run();
        }
        if (args.length > 1 && "feed".equals(args[1])) {
            Net feed = new Net();
            Map<?, ?> hello = read(resumed.feed(feed, -1).next());
            check("the authenticated feed opens with this roster", "hello".equals(hello.get("t"))
                && new Directory(origin, hello).machines.size() == 4 && d.news(hello) != null);
            feed.close();
        }
        Delay late = new Delay();
        Keys other = new Keys();
        String another = login(origin, other);
        Relay expired = new Relay(origin, other, late);
        late.during(() -> expired.enter(new Net(), another), expired::retire);
        check("a late browser exchange cannot sign back in after logout", other.saved.isEmpty() && !expired.restored());
        resumed.retire();
        refused("a retired account cannot use the saved session", () -> resumed.list(n, ""));
        check("explicit sign-out revokes the relay session", resumed.revoke(n));
        try { relay.list(n, ""); throw new AssertionError("old token accepted"); }
        catch (Relay.SignedOut expected) { check("a second instance sees revocation", true); }
        n.close();
    }
}
