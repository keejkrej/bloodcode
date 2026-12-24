package dev.bloodcode.phone;

import android.app.Application;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.view.Choreographer;
import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.TimeZone;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import javax.net.ssl.SSLException;
import org.json.JSONException;
import org.json.JSONObject;

/** One instance of the Blood app for the window and the optional foreground service.
 * Its handle, the active account and all UI callbacks belong to Android's main thread.
 * Keystore and disk work are ordered separately from the blocking network operations. */
public final class Phone extends Application {
    static final byte[] NONE = {};
    static byte[] utf8(String s) { return s.getBytes(StandardCharsets.UTF_8); }
    final Handler main = new Handler(Looper.getMainLooper());
    final ExecutorService storage = Executors.newSingleThreadExecutor();
    final ExecutorService workers = Executors.newCachedThreadPool();
    Vault vault;
    Alerts alerts;
    private SharedPreferences prefs;
    private String origin;
    private MainActivity window;
    private long app;
    private Connections connections, requesting;
    private boolean listening, waiting, preparing, restoreBlocked;
    private Login pending;
    private String incoming;
    private Net exchange;
    private long generation;
    private final NoticeQueue actions = new NoticeQueue();
    private Photos.Picker picker;
    private int photoNumber;

    @Override public void onCreate() {
        super.onCreate();
        origin = getString(R.string.relay);
        prefs = getSharedPreferences("account", MODE_PRIVATE);
        vault = new Vault(this);
        alerts = new Alerts(this);
        Painter.load(getAssets());
        getSystemService(ConnectivityManager.class).registerDefaultNetworkCallback(new ConnectivityManager.NetworkCallback() {
            @Override public void onAvailable(Network network) {
                main.post(() -> { if (connections != null) connections.restart(); });
            }
        });
        storage.execute(this::restore);
    }

    private String state() { return "state " + origin; }
    private String visit() { return "browser " + origin; }
    private boolean remembered() {
        return Logout.remembered(origin, prefs.getString("origin", ""), prefs.getString(Logout.MARKER, null));
    }

    private void restore() {
        Photos.clear(this);
        try {
            String ending = prefs.getString(Logout.MARKER, null);
            if (ending != null) {
                Relay relay = new Relay(origin, vault, Json::read);
                main.post(() -> {
                    openApp(null);
                    finishSignOut(relay, origin.equals(ending));
                });
                return;
            }
            if (remembered()) {
                Relay relay = new Relay(origin, vault, Json::read);
                String saved = relay.restoreState(state());
                main.post(() -> loaded(relay, saved, null));
                return;
            }
            Login login = Login.restore(vault.get(visit()), System.currentTimeMillis());
            if (login != null) vault.publicKey();
            main.post(() -> loaded(null, null, login));
        } catch (Exception unreadable) {
            // No empty native model, saves or new account while Android cannot read the old one.
            main.post(() -> {
                restoreBlocked = true;
                stopService(new Intent(this, WatchService.class));
                if (window != null) window.cannotRestore();
            });
        }
    }

    void retryRestore(MainActivity from) {
        if (window != from || app != 0 || !restoreBlocked) return;
        restoreBlocked = false;
        storage.execute(this::restore);
    }

    private void openApp(String saved) {
        long now = System.currentTimeMillis();
        app = Native.open(utf8(saved == null ? "{}" : saved), TimeZone.getDefault().getOffset(now) / 60000, now);
        if (window == null) signal(Native.HIDDEN, 1);
        else window.bind(app);
    }

    private void loaded(Relay relay, String saved, Login login) {
        openApp(saved);
        pending = login;
        if (relay != null) signedIn(relay);
        else {
            updatesOff("");
            account(0, "");
        }
        if (incoming != null) {
            String callback = incoming;
            incoming = null;
            redirect(callback);
        }
    }

    // ---- window and frame lifetime

    void show(MainActivity activity) {
        if (window == activity) return;
        window = activity;
        main.removeCallbacks(rest);
        if (restoreBlocked) { activity.cannotRestore(); return; }
        if (app == 0) return;
        activity.bind(app);
        signal(Native.SHOWN);
        if (pending != null && exchange == null) account(0, "");
        alerts.quiet("");
        if (connections != null) {
            if (wantsUpdates() && !alerts.allowed()) updatesOff("Notifications are off in Android settings.");
            if (wantsUpdates() && !listening) startListening();
            connections.watch(true, listening && wantsUpdates());
            readyForAlerts();
        }
    }

    void hide(MainActivity activity) {
        if (window != activity) return;
        window = null;
        if (connections != null) connections.watch(false, listening && wantsUpdates());
        if (app == 0) return;
        // A display frame can be suspended indefinitely after the screen turns off.
        Choreographer.getInstance().removeFrameCallback(frame);
        waiting = false;
        until = SystemClock.uptimeMillis() + 2000;
        rest.run();
    }

    private long until;
    private final Runnable rest = new Runnable() {
        @Override public void run() {
            if (window == null && tell(Native.HIDDEN, SystemClock.uptimeMillis() >= until ? 1 : 0, NONE, NONE) == 0)
                main.postDelayed(this, 100);
        }
    };

    void signal(int what) { signal(what, 0); }
    void signal(int what, long n) { tell(what, n, NONE, NONE); }
    void notice(String text) { tell(Native.NOTICE, 0, text, ""); }
    private void account(int status, String text) { tell(Native.ACCOUNT, status, text, origin); }
    int tell(int what, long n, String a, String b) { return tell(what, n, utf8(a), utf8(b)); }
    int tell(int what, long n, byte[] a, byte[] b) {
        if (app == 0) return 0;
        int result = Native.tell(app, what, n, a, b, SystemClock.elapsedRealtimeNanos());
        kick();
        return result;
    }

    private final Runnable due = this::kick;
    private final Choreographer.FrameCallback frame = ignored -> work();
    void kick() {
        if (waiting || app == 0) return;
        waiting = true;
        main.removeCallbacks(due);
        if (window != null) Choreographer.getInstance().postFrameCallback(frame);
        else main.post(this::work);
    }

    private void work() {
        waiting = false;
        boolean draw = window != null && window.beforeFrame();
        int flags = Native.frame(app, draw, SystemClock.elapsedRealtimeNanos(), System.currentTimeMillis());
        if ((flags & Native.HAS_COMMANDS) != 0) {
            for (String line : new String(Native.take(app), StandardCharsets.UTF_8).split("\n")) {
                if (line.isEmpty()) continue;
                try { command(new JSONObject(line)); }
                catch (JSONException e) { throw new IllegalStateException("Invalid phone command."); }
            }
        }
        if (draw && ((flags & Native.WANTS_FRAME) != 0 || window.moving())) { kick(); return; }
        if (waiting) return;
        long at = Native.next(app);
        long ms = at < 0 || at == Long.MAX_VALUE ? Long.MAX_VALUE : Math.max(1, (at - SystemClock.elapsedRealtimeNanos()) / 1_000_000 + 1);
        if (window != null) ms = Math.min(ms, 1000);
        main.removeCallbacks(due);
        if (ms < Long.MAX_VALUE) main.postDelayed(due, ms);
    }

    private void command(JSONObject o) throws JSONException {
        Connections owner = connections;
        switch (o.getString("do")) {
            case "signin" -> signIn();
            case "signout" -> signOut(true);
            case "save" -> {
                if (owner == null) return;
                String text = o.getString("text");
                storage.execute(() -> {
                    if (owner.current() && !vault.keep(state(), text))
                        main.post(() -> { if (owner.current()) notice("Could not save your changes on this phone."); });
                });
            }
            case "watch" -> {
                if (o.getBoolean("on")) enableUpdates(); else updatesOff("");
            }
            case "notify" -> {
                Relay.Route route = owner == null ? null : owner.route(o.getString("thread"));
                if (route != null && wantsUpdates()) {
                    try { alerts.post(o, route.machine); }
                    catch (SecurityException denied) { updatesOff("Allow notifications in Android settings."); }
                }
            }
            case "quiet" -> alerts.quiet(o.getString("thread"));
            case "gallery", "camera" -> choose(o.getString("thread"), o.getString("do").equals("camera"));
            case "drop" -> {
                String path = o.getString("text");
                storage.execute(() -> Photos.drop(this, path));
            }
            case "fields", "copy", "url", "calm" -> { if (window != null) window.carryOut(o); }
            default -> { if (owner != null) owner.carryOut(o); }
        }
    }

    // ---- browser and account

    private void signIn() {
        if (origin.isEmpty() || connections != null || preparing || exchange != null) return;
        preparing = true;
        pending = null;
        long attempt = ++generation;
        account(1, "");
        storage.execute(() -> {
            try {
                if (prefs.contains(Logout.MARKER) && (!vault.forgetAll() || !prefs.edit().clear().commit()))
                    throw new IOException("Sign-out is incomplete.");
                vault.prepare();
                Login login = Login.begin(System.currentTimeMillis());
                String page = login.page(origin, vault);
                if (!vault.keep(visit(), login.saved())) throw new IOException();
                main.post(() -> {
                    if (generation != attempt) return;
                    preparing = false;
                    pending = login;
                    if (window == null || !window.browse(page)) {
                        pending = null;
                        storage.execute(() -> vault.forget(visit()));
                        account(0, "Open a browser to sign in. Check that one is installed.");
                    }
                });
            } catch (Exception e) {
                main.post(() -> {
                    if (generation != attempt) return;
                    preparing = false;
                    account(0, "Android could not prepare a secure sign-in. Please try again.");
                });
            }
        });
    }

    void redirect(String url) {
        if (url == null || url.length() > 4096 || !url.startsWith(Login.BACK + "?")) return;
        if (app == 0) { incoming = url; return; }
        if (connections != null || pending == null || exchange != null || preparing) return;
        Login valid = Login.restore(pending.saved(), System.currentTimeMillis());
        if (valid == null) { pending = null; account(0, "That sign-in expired. Please try again."); return; }
        String body;
        try { body = valid.callback(url); } catch (IOException e) { return; }
        if (body == null) return;
        pending = null;
        Net net = new Net();
        exchange = net;
        storage.execute(() -> {
            // Consume the verifier before making the first network call.
            boolean consumed = vault.remove(visit());
            if (!consumed || body.isEmpty()) {
                main.post(() -> { if (exchange == net) { exchange = null; account(0, consumed ? "" : "Sign-in could not be saved securely."); } });
                return;
            }
            workers.execute(() -> {
                try {
                    Relay relay = new Relay(origin, vault, Json::read);
                    relay.enter(net, body);
                    main.post(() -> {
                        if (exchange != net) return;
                        exchange = null;
                        prefs.edit().clear().putString("origin", origin).apply();
                        signedIn(relay);
                    });
                } catch (IOException e) {
                    main.post(() -> {
                        if (exchange != net) return;
                        exchange = null;
                        account(0, e instanceof SSLException ? "A secure connection to the relay failed." : "Sign-in did not finish. Please try again.");
                    });
                } finally { net.close(); }
            });
        });
        account(1, "");
    }

    private void signedIn(Relay relay) {
        connections = new Connections(this, relay);
        account(2, "Railway");
        if (wantsUpdates() && alerts.allowed()) {
            signal(Native.WATCHING, 1);
            if (window != null && !listening) startListening();
        } else updatesOff("");
        connections.watch(window != null, listening && wantsUpdates());
    }

    void expired(Connections owner) {
        if (connections == owner) signOut(false);
    }

    private void signOut(boolean explicit) {
        Connections old = connections;
        if (old == null) return;
        connections = null;
        old.retire();
        finishSignOut(old.relay, explicit);
    }

    private void finishSignOut(Relay relay, boolean explicit) {
        long ending = ++generation;
        preparing = true;
        pending = null;
        incoming = null;
        account(3, "");
        updatesOff("");
        discardPicker();
        storage.execute(() -> {
            Net net = new Net();
            Runnable timeout = () -> workers.execute(net.cancel());
            main.postDelayed(timeout, 8000);
            try {
                String outcome = Logout.run(new Logout.Local() {
                    public boolean mark(String value) {
                        return prefs.edit().clear().putString(Logout.MARKER, value).commit();
                    }
                    public boolean erase() {
                        Photos.clear(Phone.this);
                        return vault.forgetAll();
                    }
                    public boolean finish() { return prefs.edit().clear().commit(); }
                }, relay, explicit, net);
                main.post(() -> {
                    if (generation != ending) return;
                    preparing = false;
                    account(0, outcome);
                });
            } finally {
                main.removeCallbacks(timeout);
                net.close();
            }
        });
    }

    // ---- opt-in background operation and notification actions

    boolean wantsUpdates() { return !restoreBlocked && remembered() && prefs.getBoolean("updates", false); }
    long cursor() { return prefs.getLong("cursor", -1); }
    void resetCursor() { prefs.edit().remove("cursor").apply(); }
    void consumed(Feed.Update update) {
        if (wantsUpdates()) {
            alerts.reconcile(update);
            prefs.edit().putLong("cursor", update.seq).apply();
        }
    }

    private void enableUpdates() {
        if (connections == null || window == null) return;
        requesting = connections;
        if (Build.VERSION.SDK_INT >= 33 && !alerts.allowed()) window.askAlerts();
        else permission(true);
    }

    void permission(boolean granted) {
        if (requesting == null || requesting != connections) return;
        requesting = null;
        if (!granted || !alerts.allowed()) { updatesOff("Allow notifications in Android settings to receive agent updates."); return; }
        prefs.edit().putBoolean("updates", true).apply();
        signal(Native.WATCHING, 1);
        if (window != null) startListening();
    }

    private void startListening() {
        try { startForegroundService(new Intent(this, WatchService.class)); }
        catch (RuntimeException e) { updatesOff("Android could not start agent updates."); }
    }

    void listening(boolean now) {
        listening = now;
        if (connections != null) connections.watch(window != null, now && wantsUpdates());
    }

    void updatesOff(String reason) {
        requesting = null;
        actions.clear();
        prefs.edit().remove("updates").remove("cursor").apply();
        stopService(new Intent(this, WatchService.class));
        alerts.quiet("");
        tell(Native.WATCHING, 0, reason, "");
        if (connections != null) connections.watch(window != null, false);
    }

    void openAlert(String data) {
        if (!wantsUpdates()) return;
        Alerts.Alert tap = alerts.open(data);
        if (tap == null) return;
        actions.add(new NoticeQueue.Action(tap.machine, tap.thread, null, SystemClock.elapsedRealtime()));
        readyForAlerts();
    }

    void answer(Alerts.Alert response, String json) {
        if (!wantsUpdates()) return;
        NoticeQueue.Action action = new NoticeQueue.Action(response.machine, response.thread, json, SystemClock.elapsedRealtime());
        actions.add(action);
        readyForAlerts();
        // A service can receive a reply during a cold start with no network. Do not
        // send that answer much later if the roster eventually becomes available.
        if (actions.contains(action)) main.postDelayed(() -> {
            if (actions.contains(action)) alerts.progress(response, false);
        }, 40_000);
    }

    void readyForAlerts() {
        if (connections == null || !connections.hasRoster() || !wantsUpdates()) return;
        for (NoticeQueue.Action action; (action = actions.next(window != null)) != null; ) {
            Relay.Route r = connections.route(action.thread);
            if (r == null || !r.machine.label.equals(action.machine)) continue;
            if (action.reply == null) tell(Native.SHOW, 0, action.thread, "");
            else tell(Native.REPLIED, action.remaining(SystemClock.elapsedRealtime()), action.thread, action.reply);
        }
    }

    void removed(Relay.Route old) {
        if (picker != null && picker.route == old) discardPicker();
        actions.removed(old.machine.label);
        alerts.removed(old.machine);
    }

    // ---- photo results belong to the exact route and thread that requested them

    private void choose(String thread, boolean camera) {
        Relay.Route r = connections == null ? null : connections.route(thread);
        if (window == null || picker != null || r == null) return;
        storage.execute(() -> {
            try {
                Photos.Picker p = new Photos.Picker(this, thread, r, camera);
                main.post(() -> {
                    if (window == null || !r.current() || picker != null || !window.pick(p.intent())) {
                        storage.execute(() -> p.release(this));
                        if (r.current()) notice(camera ? "No camera is available." : "The photo picker could not open.");
                    } else picker = p;
                });
            } catch (IOException e) { main.post(() -> { if (r.current()) notice("Could not prepare a photo."); }); }
        });
    }

    private void discardPicker() {
        Photos.Picker p = picker;
        picker = null;
        if (p != null) storage.execute(() -> p.release(this));
    }

    void picked(boolean ok, Uri uri) {
        Photos.Picker p = picker;
        if (p == null) return;
        picker = null;
        workers.execute(() -> {
            try {
                if (!ok || !p.route.current()) return;
                File image = p.picture(this, uri);
                long size = image.length();
                main.post(() -> {
                    String name = "Picture " + ++photoNumber + ".jpg";
                    if (!p.route.current() || tell(Native.PICKED, size, image.getPath(), p.thread + "\n" + name) == 0)
                        storage.execute(() -> image.delete());
                });
            } catch (IOException | RuntimeException e) {
                main.post(() -> { if (p.route.current()) notice("Could not read that picture. Try another."); });
            } finally { p.release(this); }
        });
    }
}
