package dev.bloodcode.phone;

import java.io.IOException;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.Iterator;
import java.util.Map;
import java.util.concurrent.Semaphore;
import javax.net.ssl.SSLException;
import org.json.JSONException;
import org.json.JSONObject;

/** One lifetime per sign-in, one link per socket number. Only the main thread changes
 * membership. Workers hand back results to the specific object that issued each request. */
final class Connections {
    final Relay relay;
    private final Phone phone;
    private final Map<String, Relay.Route> routes = new HashMap<>();
    private final Map<Long, Link> links = new HashMap<>();
    private Monitor monitor;
    private boolean visible, updates;
    private volatile boolean retired;
    private long retry = 1000;
    private String roster = "";
    private final Runnable reconnect = this::connect;

    Connections(Phone phone, Relay relay) { this.phone = phone; this.relay = relay; }
    boolean current() { return !retired; }
    boolean hasRoster() { return !roster.isEmpty(); }
    Relay.Route route(String thread) {
        int slash = thread.indexOf('/');
        return slash > 0 ? routes.get(thread.substring(0, slash)) : null;
    }

    void watch(boolean shown, boolean listening) {
        if (retired) return;
        boolean change = updates != listening || (!updates && visible != shown);
        visible = shown;
        updates = listening;
        if (change) restart();
    }

    void restart() {
        if (retired) return;
        retry = 1000;
        disconnect();
        connect();
        if (visible) phone.signal(Native.TRY_NOW);
    }

    private void connect() {
        if (retired || monitor != null || !visible && !updates) return;
        monitor = new Monitor(updates, phone.cursor());
        phone.workers.execute(monitor);
    }

    private void disconnect() {
        phone.main.removeCallbacks(reconnect);
        if (monitor != null) {
            phone.workers.execute(monitor.net.cancel());
            monitor = null;
        }
    }

    void retire() {
        retired = true;
        relay.retire();
        disconnect();
        for (Relay.Route r : routes.values()) r.retire();
        for (Link link : new ArrayList<>(links.values())) link.stop();
        routes.clear();
    }

    private void roster(Directory next, String encoded) {
        for (Relay.Route old : new ArrayList<>(routes.values())) {
            Directory.Machine replacement = next.find(old.machine.id);
            if (old.machine.sameRoute(replacement)) continue;
            old.retire();
            routes.remove(old.machine.id);
            for (Link link : new ArrayList<>(links.values())) if (link.route == old) link.stop();
            // The serial queue orders removal before any subsequent load of the same name.
            phone.storage.execute(old::forget);
            phone.removed(old);
        }
        boolean wake = false;
        for (Directory.Machine m : next.machines) {
            Relay.Route r = routes.get(m.id);
            if (r == null) routes.put(m.id, relay.new Route(m));
            else {
                if (r.available(m.online)) wake = true;
                if (!m.online) {
                    for (Link link : new ArrayList<>(links.values())) if (link.route == r) link.ended(new Relay.Offline());
                }
            }
        }
        if (!roster.equals(encoded)) {
            roster = encoded;
            phone.tell(Native.ROSTER, 0, roster, "");
        }
        if (wake) phone.signal(Native.TRY_NOW);
        phone.readyForAlerts();
    }

    /** Backpressure also bounds what can sit in the UI queue if the screen is busy. */
    private void deliver(Semaphore free, Runnable result) throws IOException {
        try { free.acquire(); }
        catch (InterruptedException stopped) { Thread.currentThread().interrupt(); throw new IOException("stopped"); }
        phone.main.post(() -> {
            try { if (!retired) result.run(); }
            finally { free.release(); }
        });
    }

    private final class Monitor implements Runnable {
        final Net net = new Net();
        final boolean feed;
        final long after;
        final Semaphore free = new Semaphore(8);
        Monitor(boolean feed, long after) { this.feed = feed; this.after = after; }

        private void publish(Directory d, Feed.Update event) throws IOException {
            String encoded = d == null ? "" : new JSONObject(Collections.singletonMap("machines", d.roster())).toString();
            String hint = event == null || event.hint == null ? "" : new JSONObject(event.hint).toString();
            deliver(free, () -> {
                if (monitor != this) return;
                if (!feed || event != null) retry = 1000;
                if (d != null) roster(d, encoded);
                if (event != null) {
                    if (!hint.isEmpty()) phone.tell(Native.FEED, 0, hint, "");
                    phone.consumed(event);
                }
            });
        }

        @Override public void run() {
            try {
                // A fresh list distinguishes a revoked account from a socket interruption.
                Directory d = relay.list(net, "");
                publish(d, null);
                if (feed) {
                    Feed f = new Feed(relay.origin);
                    Net.Wire wire = relay.feed(net, after);
                    for (byte[] b; !net.closed() && (b = wire.next()) != null; ) {
                        Feed.Update event = f.accept(Json.read(b));
                        if (event != null) publish(event.roster, event);
                    }
                } else {
                    while (!net.closed()) {
                        if (d.revision.isEmpty()) throw new IOException("Missing revision.");
                        d = relay.list(net, d.revision);
                        publish(d, null);
                    }
                }
                failed(null);
            } catch (IOException e) { failed(e); }
            finally { net.close(); }
        }

        private void failed(IOException problem) {
            phone.main.post(() -> {
                if (retired || monitor != this) return;
                monitor = null;
                if (problem instanceof Relay.SignedOut) { phone.expired(Connections.this); return; }
                if (feed && Feed.resume(phone.cursor(), problem) < 0) phone.resetCursor();
                if (visible && retry == 2000) phone.notice(problem instanceof SSLException
                    ? "The relay’s secure connection failed." : "Cannot reach the relay. Retrying…");
                phone.main.postDelayed(reconnect, retry);
                retry = Math.min(30_000, retry * 2);
            });
        }
    }

    void carryOut(JSONObject o) throws JSONException {
        String op = o.getString("do"), id = o.optString("id");
        long n = o.optLong("n");
        Relay.Route r = routes.get(id);
        Link link = links.get(n);
        switch (op) {
            case "open" -> {
                if (link != null) link.stop();
                if (r == null || !r.machine.url.equals(o.getString("url"))) {
                    phone.tell(Native.CLOSED, n, "This machine changed.", "refused");
                    return;
                }
                Link next = new Link(n, r);
                links.put(n, next);
                phone.storage.execute(() -> { if (!next.net.closed()) phone.workers.execute(next); });
            }
            case "close" -> { if (link != null) link.stop(); }
            case "send" -> { if (link != null) link.send(Phone.utf8(o.getString("text"))); }
            case "fetch" -> {
                if (link != null && link.route == r && link.wire != null && r.machine.url.equals(o.getString("url"))) link.fetch(o);
                else phone.tell(Native.FETCHED, n, "This machine changed. Reconnect and try again.", o.getLong("job") + " 0");
            }
            case "recall" -> {
                if (r == null) { phone.tell(Native.ANSWERED, n, "", ""); return; }
                phone.storage.execute(() -> {
                    try {
                        String saved = phone.vault.get(r.cache);
                        phone.main.post(() -> {
                            if (r.current()) phone.tell(Native.ANSWERED, n, saved == null ? "" : saved, "");
                        });
                    } catch (IOException unreadable) {
                        phone.main.post(() -> {
                            if (!r.current()) return;
                            phone.tell(Native.ANSWERED, n, "", "");
                            phone.notice("Could not read the saved thread list. Reconnecting to the machine.");
                        });
                    }
                });
            }
            case "threads" -> {
                String text = o.getString("text");
                if (r != null) phone.storage.execute(() -> r.keepThreads(text));
            }
            // The old route was retired with its exact cache identity in roster(). A new
            // machine with the same environment id may already be here.
            case "forget" -> { }
        }
    }

    private final class Link implements Runnable {
        final Relay.Route route;
        final long n;
        final Net net = new Net();
        final Semaphore free = new Semaphore(8);
        final ArrayDeque<byte[]> writes = new ArrayDeque<>();
        private Net.Wire wire;
        private boolean writing;
        private int queued;

        Link(long n, Relay.Route route) { this.n = n; this.route = route; }
        boolean current() { return !retired && links.get(n) == this && route.current(); }

        @Override public void run() {
            try {
                Net.Wire opened = route.open(net);
                deliver(free, () -> {
                    if (current()) { wire = opened; phone.signal(Native.OPENED, n); }
                });
                for (byte[] b; !net.closed() && (b = opened.next()) != null; ) {
                    byte[] bytes = b;
                    deliver(free, () -> { if (current()) phone.tell(Native.FRAME, n, bytes, Phone.NONE); });
                }
                phone.main.post(() -> ended(null));
            } catch (IOException e) { phone.main.post(() -> ended(e)); }
            finally { net.close(); }
        }

        void stop() {
            links.remove(n, this);
            phone.workers.execute(net.cancel());
            synchronized (writes) { writes.clear(); queued = 0; }
        }

        void ended(IOException e) {
            if (!current()) return;
            stop();
            if (e instanceof Relay.SignedOut) { phone.expired(Connections.this); return; }
            String text = e instanceof Relay.Waiting || e instanceof Relay.Offline || e instanceof Net.Refused ? e.getMessage()
                : e instanceof SSLException ? "A secure connection to the machine failed." : "Cannot reach the machine.";
            phone.tell(Native.CLOSED, n, text, e instanceof Net.Refused ? "refused"
                : wire != null && !(e instanceof Relay.Offline) ? "lost" : "failed");
        }

        void send(byte[] data) {
            if (wire == null || !current()) return;
            synchronized (writes) {
                if (data.length > Net.MAX - queued) { ended(null); return; }
                writes.add(data);
                queued += data.length;
                if (writing) return;
                writing = true;
            }
            phone.workers.execute(() -> {
                try {
                    while (!net.closed()) {
                        byte[] next;
                        synchronized (writes) {
                            next = writes.poll();
                            if (next == null) { writing = false; return; }
                            queued -= next.length;
                        }
                        wire.write(1, next);
                    }
                } catch (IOException e) { phone.main.post(() -> ended(e)); }
            });
        }

        void fetch(JSONObject o) throws JSONException {
            String method = o.getString("method"), path = o.getString("path"), file = o.getString("file"), text = o.getString("text");
            long job = o.getLong("job");
            boolean signed = o.getBoolean("signed");
            Map<String, String> extra = new HashMap<>();
            JSONObject h = o.getJSONObject("headers");
            for (Iterator<String> i = h.keys(); i.hasNext(); ) { String key = i.next(); extra.put(key, h.getString(key)); }
            phone.workers.execute(() -> {
                String problem = "The machine did not provide a valid upload address.";
                try {
                    if (!file.isEmpty() && (signed || !"POST".equals(method) || !path.startsWith("/api/attachments/upload/")))
                        throw new IOException("Unexpected upload.");
                    problem = "Could not read the picture. Attach it again.";
                    byte[] body = !file.isEmpty() ? Photos.read(phone, file) : method.equals("GET") ? null : Phone.utf8(text);
                    problem = "Could not reach the machine. Check your connection.";
                    Net.Answer a = route.fetch(net, method, path, extra, body, signed);
                    phone.main.post(() -> {
                        if (!current()) return;
                        // An upload can succeed while the message is refused. The mobile
                        // outbox asks us to drop a picture after acceptance or discard.
                        phone.tell(Native.FETCHED, n, a.body, Phone.utf8(job + " " + a.status));
                    });
                } catch (IOException e) {
                    // Neither a signed upload URL nor a local path belongs in an error message.
                    String reason = e instanceof SSLException ? "A secure connection to the machine failed." : problem;
                    phone.main.post(() -> {
                        if (!current()) return;
                        if (e instanceof Relay.SignedOut) phone.expired(Connections.this);
                        else phone.tell(Native.FETCHED, n, reason, job + " 0");
                    });
                }
            });
        }
    }
}
