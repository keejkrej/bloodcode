package dev.bloodcode.phone;

import android.app.KeyguardManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.RemoteInput;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.service.notification.StatusBarNotification;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.Map;
import java.util.List;
import java.util.Set;
import java.util.HashSet;
import java.util.UUID;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** One alert per scoped thread. Intents identify a particular alert, never an arbitrary
 * destination, message or request. The app re-reads the request before acting on it. */
final class Alerts {
    static final String OPEN = "dev.bloodcode.phone.OPEN", REPLY = "dev.bloodcode.phone.REPLY", STOP = "dev.bloodcode.phone.STOP";
    static final int SERVICE_ID = 1;
    private static final int ALERT_ID = 2;
    private static final String UPDATES = "agent-updates", SERVICE = "watch", ANSWER = "answer";
    private static final String PREFIX = "bloodcode-internal://alerts/";
    private final Context app;
    private final NotificationManager manager;
    private final Map<String, Alert> active = new HashMap<>();

    static final class Alert {
        final String thread, request, token, machine;
        final boolean pending;
        boolean responding;
        Alert(String thread, String request, String token, String machine, boolean pending) {
            this.machine = machine;
            this.pending = pending;
            this.thread = thread;
            this.request = request;
            this.token = token;
        }
        String id(String kind) { return PREFIX + token + "/" + kind; }
    }

    Alerts(Context context) {
        app = context;
        manager = context.getSystemService(NotificationManager.class);
        NotificationChannel updates = new NotificationChannel(UPDATES, "Agent updates", NotificationManager.IMPORTANCE_DEFAULT);
        updates.setDescription("Requests, questions and results from your machines");
        updates.setLockscreenVisibility(Notification.VISIBILITY_SECRET);
        manager.createNotificationChannel(updates);
        NotificationChannel watch = new NotificationChannel(SERVICE, "Listening for updates", NotificationManager.IMPORTANCE_LOW);
        watch.setShowBadge(false);
        manager.createNotificationChannel(watch);
        // A foreground service can be restarted with previous notifications still on screen.
        for (StatusBarNotification n : manager.getActiveNotifications()) {
            if (n.getId() != ALERT_ID || n.getTag() == null) continue;
            Bundle b = n.getNotification().extras;
            String thread = b.getString("thread", "");
            String machine = b.getString("machine", "");
            if (thread.isEmpty() || machine.isEmpty()) manager.cancel(n.getTag(), ALERT_ID);
            else {
                Alert a = new Alert(thread, b.getString("request", ""), n.getTag(), machine, b.getBoolean("pending"));
                active.put(thread, a);
                // The old process's callbacks cannot arrive now.
                if (b.getBoolean("responding")) progress(a, false);
            }
        }
    }

    boolean allowed() {
        return manager.areNotificationsEnabled() && manager.getNotificationChannel(UPDATES).getImportance() != NotificationManager.IMPORTANCE_NONE;
    }

    Notification ongoing() {
        PendingIntent open = PendingIntent.getActivity(app, 0, new Intent(app, MainActivity.class), PendingIntent.FLAG_IMMUTABLE);
        PendingIntent stop = PendingIntent.getService(app, 0, new Intent(app, WatchService.class).setAction(STOP), PendingIntent.FLAG_IMMUTABLE);
        Notification.Builder b = new Notification.Builder(app, SERVICE).setSmallIcon(R.drawable.notice)
            .setContentTitle("Agent updates are on").setContentText("Listening for requests and results")
            .setContentIntent(open).setOngoing(true).setShowWhen(false).setOnlyAlertOnce(true)
            .addAction(new Notification.Action.Builder(null, "Turn off", stop).build());
        if (Build.VERSION.SDK_INT >= 31) b.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE);
        return b.build();
    }

    private Notification.Action action(Alert a, String kind, String title, RemoteInput input) {
        Intent send = new Intent(app, WatchService.class).setAction(REPLY).setData(Uri.parse(a.id(kind)));
        int flags = PendingIntent.FLAG_ONE_SHOT;
        if (input == null) flags |= PendingIntent.FLAG_IMMUTABLE;
        else if (Build.VERSION.SDK_INT >= 31) flags |= PendingIntent.FLAG_MUTABLE;
        Notification.Action.Builder b = new Notification.Action.Builder(null, title, PendingIntent.getService(app, 0, send, flags));
        if (input != null) b.addRemoteInput(input);
        if (Build.VERSION.SDK_INT >= 31) b.setAuthenticationRequired(true);
        return b.build();
    }

    private PendingIntent tap(Alert a) {
        Intent open = new Intent(app, MainActivity.class).setAction(OPEN).setData(Uri.parse(a.id("open")));
        return PendingIntent.getActivity(app, 0, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_ONE_SHOT);
    }

    private Notification.Builder base(Alert a) {
        Bundle extra = new Bundle();
        extra.putString("thread", a.thread);
        extra.putBoolean("responding", a.responding);
        extra.putString("machine", a.machine);
        extra.putBoolean("pending", a.pending);
        extra.putString("request", a.request);
        return new Notification.Builder(app, UPDATES).setSmallIcon(R.drawable.notice).setExtras(extra)
            .setContentIntent(tap(a)).setVisibility(Notification.VISIBILITY_SECRET).setCategory(Notification.CATEGORY_MESSAGE);
    }

    /** Keep a non-actionable status until this exact reply is confirmed. */
    void progress(Alert a, boolean waiting) {
        if (active.get(a.thread) != a || !allowed()) return;
        a.responding = true;
        String text = waiting ? "Sending your reply…" : "Could not confirm your reply. Open the thread to check.";
        try {
            manager.notify(a.token, ALERT_ID, base(a).setContentTitle("Bloodcode").setContentText(text)
                .setStyle(new Notification.BigTextStyle().bigText(text)).setOnlyAlertOnce(true).build());
        } catch (SecurityException denied) { quiet(a.thread); }
    }

    void post(JSONObject o, Directory.Machine machine) throws JSONException {
        String thread = o.getString("thread"), what = o.getString("what"), text = o.getString("text");
        Alert a = new Alert(thread, o.getString("request"), UUID.randomUUID().toString(), machine.label,
            "asks".equals(what) || "question".equals(what) || "approval".equals(what));
        boolean complete = Boolean.TRUE.equals(o.opt("complete"));
        boolean approval = "approval".equals(what) && NoticeQueue.approval(complete, a.request, text);
        boolean question = "question".equals(what) && complete && !a.request.isEmpty() && !text.trim().isEmpty();
        boolean review = a.pending && !approval && !question;
        if (review && "approval".equals(what)) text = "Open the thread to review this request.";
        Notification.Builder b = base(a)
            .setContentTitle(o.getString("title")).setSubText(o.getString("place")).setContentText(text)
            .setStyle(new Notification.BigTextStyle().bigText(text));
        if (review) {
            Notification.Action.Builder open = new Notification.Action.Builder(null, "Open to review", tap(a));
            if (Build.VERSION.SDK_INT >= 31) open.setAuthenticationRequired(true);
            b.addAction(open.build());
        } else if (approval) {
            b.addAction(action(a, "accept", "Approve", null));
            b.addAction(action(a, "decline", "Decline", null));
        } else if (question || complete && ("done".equals(what) || "failed".equals(what))) {
            RemoteInput.Builder input = new RemoteInput.Builder(ANSWER).setLabel("Reply");
            JSONArray choices = o.getJSONArray("options");
            if (choices.length() > 0) {
                String[] labels = new String[Math.min(5, choices.length())];
                for (int i = 0; i < labels.length; i++) labels[i] = choices.getString(i);
                input.setChoices(labels);
            }
            b.addAction(action(a, "text", "Reply", input.build()));
        }
        quiet(thread);
        active.put(thread, a);
        manager.notify(a.token, ALERT_ID, b.build());
    }

    void quiet(String thread) {
        if (thread.isEmpty()) {
            for (String id : new ArrayList<>(active.keySet())) quiet(id);
            return;
        }
        Alert a = active.remove(thread);
        if (a != null) manager.cancel(a.token, ALERT_ID);
    }

    private Alert find(String data, String kind) {
        for (Alert a : active.values()) if (a.id(kind).equals(data)) return a;
        return null;
    }

    void removed(Directory.Machine machine) {
        for (Alert a : new ArrayList<>(active.values())) if (machine.label.equals(a.machine)) quiet(a.thread);
    }

    /** The service may have been restarted while Android retained old notifications. */
    void reconcile(Feed.Update update) {
        if (update.roster == null || update.hint == null || active.isEmpty()) return;
        Set<String> open = new HashSet<>();
        if (update.hint.get("open") instanceof List<?> rows) {
            for (Object row : rows) if (row instanceof Map<?, ?> item) open.add(item.get("machine") + "/" + item.get("thread"));
        }
        for (Alert a : new ArrayList<>(active.values())) {
            int slash = a.thread.indexOf('/');
            Directory.Machine m = slash < 1 ? null : update.roster.find(a.thread.substring(0, slash));
            if (m == null || !m.label.equals(a.machine) || a.pending && !a.responding && !open.contains(a.thread)) quiet(a.thread);
        }
    }

    Alert open(String data) {
        Alert a = find(data, "open");
        if (a == null) return null;
        quiet(a.thread);
        return a;
    }

    void reply(Phone phone, Intent intent) {
        if (app.getSystemService(KeyguardManager.class).isDeviceLocked()) return;
        if (!REPLY.equals(intent.getAction()) || intent.getData() == null) return;
        String kind = intent.getData().getLastPathSegment();
        if (!"text".equals(kind) && !"accept".equals(kind) && !"decline".equals(kind)) return;
        Alert a = find(intent.getDataString(), kind);
        if (a == null || a.responding) return;
        String answer = "";
        if ("text".equals(kind)) {
            Bundle results = RemoteInput.getResultsFromIntent(intent);
            CharSequence given = results == null ? null : results.getCharSequence(ANSWER);
            if (given == null || given.length() > 4096 || given.toString().trim().isEmpty()) return;
            answer = given.toString();
        } else if (a.request.isEmpty()) return;
        Map<String, String> fields = new HashMap<>();
        fields.put("request", a.request);
        fields.put("how", kind);
        fields.put("text", answer);
        progress(a, true);
        phone.answer(a, new JSONObject(fields).toString());
    }
}
