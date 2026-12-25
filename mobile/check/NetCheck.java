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
        String unreadable;
        boolean keyUnavailable;
        Keys() throws Exception {
            KeyPairGenerator g = KeyPairGenerator.getInstance("EC");
            g.initialize(new ECGenParameterSpec("secp256r1"));
            key = g.generateKeyPair();
        }
        public ECPublicKey publicKey() throws IOException {
            if (keyUnavailable) throw new IOException("test key temporarily unavailable");
            return (ECPublicKey) key.getPublic();
        }
        public byte[] sign(byte[] text) throws Exception {
            Signature s = Signature.getInstance("SHA256withECDSA");
            s.initSign(key.getPrivate());
            s.update(text);
            return s.sign();
        }
        public synchronized String get(String name) throws IOException {
            if (name.equals(unreadable)) throw new IOException("test record temporarily unavailable");
            return saved.get(name);
        }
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

    private static void control(String what) throws IOException {
        System.out.println("test " + what);
        if (!"ok".equals(INPUT.readLine())) throw new AssertionError("test machine could not " + what);
    }

    private static Feed.Update nextThread(Feed feed, Net.Wire stream, String what, Directory.Machine machine) throws IOException {
        for (int count = 0; count < 10; count++) {
            byte[] message = stream.next();
            if (message == null) break;
            Feed.Update u = feed.accept(read(message));
            if (u == null || u.roster != null) continue;
            check("received " + what + " for the right machine and thread", u.hint != null
                && machine.id.equals(u.hint.get("machine")) && "notification:test".equals(u.hint.get("thread"))
                && what.equals(u.hint.get("what")) && u.hint.size() == 4);
            return u;
        }
        throw new AssertionError("missing " + what);
    }

    private static final class Local implements Logout.Local {
        final Keys keys;
        String marker;
        boolean write = true, canDelete = true;
        Local(Keys keys) { this.keys = keys; }
        public boolean mark(String origin) { if (write) marker = origin; return write; }
        public boolean erase() { if (canDelete) keys.saved.clear(); return canDelete; }
        public boolean finish() { marker = null; return true; }
    }

    private static void noticeQueue() {
        String command = "Command approval\ntouch approved.txt";
        check("only a complete, verified and displayable command offers approval",
            NoticeQueue.approval(true, "q", command) && !NoticeQueue.approval(false, "q", command)
            && !NoticeQueue.approval(true, "", command) && !NoticeQueue.approval(true, "q", "Command approval")
            && !NoticeQueue.approval(true, "q", command + "\nsecond") && !NoticeQueue.approval(true, "q", command + "\u202e")
            && !NoticeQueue.approval(true, "q", command + "...") && !NoticeQueue.approval(true, "q", command + "x".repeat(80)));
        NoticeQueue queue = new NoticeQueue();
        NoticeQueue.Action tap = new NoticeQueue.Action("a", "m/tap", null, 0);
        NoticeQueue.Action first = new NoticeQueue.Action("a", "m/one", "first", 1);
        NoticeQueue.Action second = new NoticeQueue.Action("b", "n/two", "second", 2);
        check("a cold reply has one deadline across restore, roster and delivery",
            first.remaining(1) == 40_000 && first.remaining(39_101) == 900 && first.remaining(40_000) == 1
            && first.remaining(40_001) == 1 && first.remaining(60_000) == 1);
        queue.add(tap);
        queue.add(first);
        queue.add(second);
        check("two replies survive restoration even when a tap is waiting for a window",
            queue.next(false) == first && queue.next(false) == second && queue.next(false) == null && queue.next(true) == tap);
        queue.add(first);
        queue.add(second);
        queue.removed("a");
        check("retiring a machine drops only its own notification actions", queue.next(true) == second && queue.next(true) == null);
        queue.add(first);
        queue.clear();
        check("sign-out clears every unprocessed notification action", queue.next(true) == null);
    }

    public static void main(String[] args) throws Exception {
        String origin = args[0];
        Net n = new Net();
        if (args.length > 1 && "untrusted".equals(args[1])) {
            try { n.http(origin, "GET", "/", Map.of(), null); throw new AssertionError("accepted unknown CA"); }
            catch (SSLHandshakeException expected) { check("an untrusted relay receives no request", true); }
            return;
        }
        noticeQueue();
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
        String state = "state " + origin;
        keys.keep(state, "pending draft");
        Map<String, String> beforeRead = Map.copyOf(keys.saved);
        for (String item : List.of(account, state)) {
            keys.unreadable = item;
            refused("a temporary " + (item.equals(account) ? "account" : "draft") + " read failure blocks startup",
                () -> new Relay(origin, keys, NetCheck::read).restoreState(state));
        }
        keys.unreadable = null;
        keys.keyUnavailable = true;
        refused("a missing Keystore key blocks startup", () -> new Relay(origin, keys, NetCheck::read).restoreState(state));
        keys.keyUnavailable = false;
        check("retry restores the original grant and unsent draft without signing in again",
            keys.saved.equals(beforeRead) && "pending draft".equals(new Relay(origin, keys, NetCheck::read).restoreState(state)));
        keys.forget(account);
        refused("a remembered account with a missing grant cannot start empty", () -> new Relay(origin, keys, NetCheck::read).restoreState(state));
        check("a missing grant leaves the draft intact", "pending draft".equals(keys.get(state)));
        keys.forget(state);
        keys.keep(account, "0" + old.substring(old.indexOf(' ')));
        Relay resumed = new Relay(origin, keys, NetCheck::read);
        Directory d = resumed.list(n, "");
        check("a restored session renews with a fresh proof and lists four live machines", resumed.restored()
            && !keys.get(account).startsWith("0 ") && d.machines.size() == 4 && d.machines.stream().allMatch(m -> m.online));
        Directory.Machine first = d.machines.stream().filter(m -> m.name.equals("Box 0")).findFirst().orElseThrow();
        check("the shared roster keeps the authenticated relay names", d.roster().stream().allMatch(row ->
            Boolean.TRUE.equals(row.get("account")) && d.machines.stream().anyMatch(m ->
                m.id.equals(row.get("id")) && m.name.equals(row.get("name")))));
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
            if (m.name.equals("Box 3")) {
                try { route.open(group); throw new AssertionError("an unapproved phone got through"); }
                catch (Relay.Waiting pending) { check("a protected machine asks for approval without showing codes", true); }
                control("approve");
            }
            Net.Wire open = route.open(group);
            rpc(open);
            check("a machine accepts its DPoP socket and authenticated API", route.fetch(group, "GET", "/api/auth/session", Map.of(), null, true).status == 200);
            route.retire();
            refused("a replaced route cannot use its former socket", () -> open.write(1, new byte[0]));
            Runnable stop = group.cancel();
            refused("a cancelled connection cannot send a queued message", () -> open.write(1, new byte[0]));
            stop.run();
        }
        Net feed = new Net();
        Net.Wire stream = resumed.feed(feed, -1);
        Feed sequence = new Feed(origin);
        Map<?, ?> hello = read(stream.next());
        Feed.Update initial = sequence.accept(hello);
        check("the authenticated feed opens with this roster", initial.roster.machines.size() == 4 && initial.hint != null);
        control("ask");
        Feed.Update question = nextThread(sequence, stream, "asks", first);
        feed.close();
        control("clear");
        Net again = new Net();
        Net.Wire replay = resumed.feed(again, question.seq);
        Feed second = new Feed(origin);
        Feed.Update before = second.accept(read(replay.next()));
        check("a resumed feed starts with a snapshot at the cursor", before.roster != null && before.seq == question.seq);
        Feed.Update cleared = nextThread(second, replay, "clear", first);
        check("a duplicate event cannot cause a second update", second.accept(Map.of("t", "thread", "seq", cleared.seq)) == null);
        check("ordinary disconnects resume at the last processed event", Feed.resume(cleared.seq, new IOException()) == cleared.seq);
        long after;
        try {
            second.accept(Map.of("t", "thread", "seq", cleared.seq + 2));
            throw new AssertionError("an event gap went unnoticed");
        } catch (IOException gap) { after = Feed.resume(cleared.seq, gap); }
        check("a gap discards the cursor instead of repeating the same replay", after == -1);
        again.close();
        Net fresh = new Net();
        Net.Wire snapshot = resumed.feed(fresh, after);
        Feed reset = new Feed(origin);
        Feed.Update current = reset.accept(read(snapshot.next()));
        check("a fresh snapshot follows the gap", current.roster != null && current.seq >= cleared.seq);
        control("done");
        nextThread(reset, snapshot, "done", first);
        fresh.close();
        Delay late = new Delay();
        Keys other = new Keys();
        String another = login(origin, other);
        Relay expired = new Relay(origin, other, late);
        late.during(() -> expired.enter(new Net(), another), expired::retire);
        check("a late browser exchange cannot sign back in after logout", other.saved.isEmpty() && !expired.restored());
        resumed.retire();
        refused("a retired account cannot use the saved session", () -> resumed.list(n, ""));
        // The app died immediately after persisting the marker. Only revocation,
        // never the normal session or machine routes, may resume on the next launch.
        Local device = new Local(keys);
        device.mark(origin);
        check("interrupted sign-out blocks restoration even with an old origin",
            Logout.remembered(origin, origin, null) && !Logout.remembered(origin, origin, device.marker));
        Relay restarted = new Relay(origin, keys, NetCheck::read);
        String result = Logout.run(device, restarted, origin.equals(device.marker), n);
        check("restarted sign-out revokes the original grant and erases saved credentials",
            result.isEmpty() && device.marker == null && keys.saved.isEmpty() && !restarted.restored());
        try { relay.list(n, ""); throw new AssertionError("old token accepted"); }
        catch (Relay.SignedOut expected) { check("a second instance sees revocation", true); }
        device.write = false;
        keys.keep(account, old);
        check("a failed marker write erases the token immediately without claiming remote success",
            Logout.REMOTE_ERROR.equals(Logout.run(device, new Relay(origin, keys, NetCheck::read), true, n)) && keys.saved.isEmpty());
        device.write = true;
        device.canDelete = false;
        check("incomplete local erasure keeps the sign-out marker and reports a failure",
            Logout.LOCAL_ERROR.equals(Logout.run(device, new Relay(origin, keys, NetCheck::read), false, n)) && device.marker != null);
        n.close();
    }
}
