package dev.bloodcode.phone;

import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.res.Configuration;
import android.graphics.Canvas;
import android.graphics.Insets;
import android.graphics.Rect;
import android.graphics.RectF;
import android.graphics.Typeface;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.text.Editable;
import android.text.InputType;
import android.text.TextWatcher;
import android.view.Choreographer;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.VelocityTracker;
import android.view.View;
import android.view.ViewConfiguration;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.view.accessibility.AccessibilityEvent;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.accessibility.AccessibilityNodeProvider;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputMethodManager;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.OverScroller;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.TimeZone;
import java.util.TreeMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONArray;
import org.json.JSONObject;

/** The window: it shows what the app draws, passes fingers and typing on, and carries out what the app asks. */
public final class MainActivity extends Activity implements Painter.Listener {
    /** Text is a little larger than on a computer, times the phone's own setting for large text. */
    private static final float BASE_ZOOM = 1.1f, LEAST_WIDTH = 240;
    private static final byte[] NONE = {};

    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService net = Executors.newCachedThreadPool();
    private final Map<String, EditText> fields = new HashMap<>();
    private long app;
    private Board board;
    private FrameLayout root;
    private Vault vault;
    private SharedPreferences prefs;
    private ConnectivityManager networks;
    private boolean shown, waiting, dark = true;
    private float px = 1;
    private int draftHeight = -1;
    private Link link;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        Painter.load(getAssets());
        Painter.listener = this;
        vault = new Vault(this);
        prefs = getSharedPreferences("app", MODE_PRIVATE);
        long now = System.currentTimeMillis();
        app = Native.open(utf8(prefs.getString("saved", "{}")), TimeZone.getDefault().getOffset(now) / 60000, now);
        board = new Board(this);
        root = new FrameLayout(this);
        root.addView(board, new FrameLayout.LayoutParams(-1, -1));
        for (String name : new String[] {"search", "draft", "link", "code"}) addField(name);
        setContentView(root);
        if (Build.VERSION.SDK_INT >= 30) getWindow().setDecorFitsSystemWindows(false);
        else root.setSystemUiVisibility(View.SYSTEM_UI_FLAG_LAYOUT_STABLE | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION);
        getWindow().setStatusBarColor(0);
        getWindow().setNavigationBarColor(0);
        if (Build.VERSION.SDK_INT >= 29) getWindow().setNavigationBarContrastEnforced(false);
        getWindow().getAttributes().layoutInDisplayCutoutMode = Build.VERSION.SDK_INT >= 30 ? WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS : WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
        root.setOnApplyWindowInsetsListener((v, insets) -> { measureScreen(); return insets; });
        root.addOnLayoutChangeListener((v, l, t, r, b, ol, ot, or, ob) -> { if (r - l != or - ol || b - t != ob - ot) measureScreen(); });
        networks = (ConnectivityManager) getSystemService(CONNECTIVITY_SERVICE);
    }

    private final ConnectivityManager.NetworkCallback onNetwork = new ConnectivityManager.NetworkCallback() {
        @Override public void onAvailable(Network n) { main.post(() -> tell(Native.TRY_NOW, 0, NONE, NONE)); }
    };

    @Override protected void onStart() {
        super.onStart();
        shown = true;
        networks.registerDefaultNetworkCallback(onNetwork);
        tell(Native.TRY_NOW, 0, NONE, NONE);
    }

    @Override protected void onStop() {
        shown = false;
        networks.unregisterNetworkCallback(onNetwork);
        super.onStop();
    }

    @Override protected void onDestroy() {
        if (link != null) link.close();
        main.removeCallbacksAndMessages(null);
        Painter.listener = null;
        Native.close(app);
        app = 0;
        net.shutdown();
        super.onDestroy();
    }

    @Override public void onConfigurationChanged(Configuration c) { super.onConfigurationChanged(c); measureScreen(); }

    @SuppressWarnings("deprecation")
    @Override public void onBackPressed() { if (tell(Native.BACK, 0, NONE, NONE) == 0) moveTaskToBack(true); }

    static byte[] utf8(String s) { return s.getBytes(StandardCharsets.UTF_8); }

    // ---- time and frames

    private int tell(int what, long n, byte[] a, byte[] b) {
        if (app == 0) return 0;
        int r = Native.tell(app, what, n, a, b, System.nanoTime());
        kick();
        return r;
    }

    /** Lets the app work in the next frame, or at once while nothing is shown. */
    private void kick() {
        if (waiting || app == 0) return;
        waiting = true;
        main.removeCallbacks(due);
        if (shown) Choreographer.getInstance().postFrameCallback(t -> work()); else main.post(this::work);
    }
    private final Runnable due = this::kick;

    private void work() {
        waiting = false;
        if (app == 0) return;
        boolean draw = shown && px > 0 && root.getWidth() > 0;
        if (draw) board.fling();
        int r = Native.frame(app, draw, System.nanoTime(), System.currentTimeMillis());
        if ((r & Native.HAS_COMMANDS) != 0) {
            for (String l : new String(Native.take(app), StandardCharsets.UTF_8).split("\n")) {
                if (l.isEmpty()) continue;
                try { carryOut(new JSONObject(l)); } catch (org.json.JSONException e) { throw new IllegalStateException("the app gave a malformed command"); }
            }
        }
        if (draw && ((r & Native.WANTS_FRAME) != 0 || board.moving())) { kick(); return; }
        long at = Native.next(app);
        if (at < 0 || at == Long.MAX_VALUE) at = System.nanoTime() + 60_000_000_000L; // Unsigned: never.
        // Once a second the clocks on screen move on.
        long ms = Math.max(1, (at - System.nanoTime()) / 1_000_000 + 1);
        main.removeCallbacks(due);
        main.postDelayed(due, shown ? Math.min(ms, 1000) : ms);
    }

    @Override public void frame() { board.invalidate(); }
    @Override public void spoken(List<Painter.Node> nodes) { board.nodes = nodes; }

    // ---- the screen

    private void measureScreen() {
        if (app == 0 || root.getWidth() == 0) return;
        WindowInsets in = root.getRootWindowInsets();
        int l = 0, t = 0, r = 0, b = 0, keys = 0;
        if (in != null && Build.VERSION.SDK_INT >= 30) {
            Insets s = in.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
            l = s.left; t = s.top; r = s.right; b = s.bottom;
            keys = in.getInsets(WindowInsets.Type.ime()).bottom;
        } else if (in != null) {
            l = in.getSystemWindowInsetLeft(); t = in.getSystemWindowInsetTop(); r = in.getSystemWindowInsetRight(); b = in.getStableInsetBottom();
            if (in.getSystemWindowInsetBottom() > b) keys = in.getSystemWindowInsetBottom();
        }
        Configuration c = getResources().getConfiguration();
        float density = getResources().getDisplayMetrics().density, narrow = Math.min(root.getWidth(), root.getHeight()) / density;
        px = density * Math.max(1, Math.min(BASE_ZOOM * c.fontScale, narrow / LEAST_WIDTH));
        boolean night = (c.uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
        Native.size(app, root.getWidth() / px, root.getHeight() / px, t / px, r / px, b / px, l / px, keys / px, night);
        kick();
    }

    private void addField(String name) {
        EditText e = new EditText(this);
        boolean draft = name.equals("draft");
        e.setTag(name);
        e.setBackground(null);
        e.setIncludeFontPadding(false);
        e.setTypeface(Typeface.SANS_SERIF);
        e.setSaveEnabled(false);
        e.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO);
        int text = InputType.TYPE_CLASS_TEXT;
        e.setInputType(draft ? text | InputType.TYPE_TEXT_FLAG_MULTI_LINE | InputType.TYPE_TEXT_FLAG_CAP_SENTENCES | InputType.TYPE_TEXT_FLAG_AUTO_CORRECT
            : name.equals("code") ? text | InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
            : name.equals("link") ? text | InputType.TYPE_TEXT_VARIATION_URI | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS : text);
        e.setImeOptions(EditorInfo.IME_FLAG_NO_EXTRACT_UI | EditorInfo.IME_FLAG_NO_FULLSCREEN | (name.equals("search") || draft ? 0 : EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING) | (draft ? 0 : EditorInfo.IME_ACTION_DONE));
        e.setGravity(draft ? Gravity.TOP : Gravity.CENTER_VERTICAL);
        e.setVisibility(View.GONE);
        e.addTextChangedListener(new TextWatcher() {
            @Override public void beforeTextChanged(CharSequence s, int a, int b, int c) {}
            @Override public void onTextChanged(CharSequence s, int a, int b, int c) {}
            @Override public void afterTextChanged(Editable s) { if (!placing) tell(Native.TYPED, 0, utf8(name), utf8(s.toString())); }
        });
        if (draft) e.addOnLayoutChangeListener((v, l, t, r, b, ol, ot, or, ob) -> main.post(this::measureDraft));
        fields.put(name, e);
        root.addView(e, new FrameLayout.LayoutParams(0, 0));
    }

    private boolean placing;

    private void measureDraft() {
        EditText e = fields.get("draft");
        if (e.getLayout() == null || e.getVisibility() != View.VISIBLE) return;
        int h = Math.round((e.getLayout().getHeight() + e.getPaddingTop() + e.getPaddingBottom()) / px * 16);
        if (h == draftHeight) return;
        draftHeight = h;
        tell(Native.DRAFT_HEIGHT, h, NONE, NONE);
    }

    private void placeFields(JSONObject o) throws org.json.JSONException {
        boolean was = dark;
        dark = o.getBoolean("dark");
        if (was != dark || Build.VERSION.SDK_INT >= 30) {
            if (Build.VERSION.SDK_INT >= 30) {
                int light = android.view.WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | android.view.WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
                getWindow().getInsetsController().setSystemBarsAppearance(dark ? 0 : light, light);
            } else {
                int light = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR, now = root.getSystemUiVisibility();
                root.setSystemUiVisibility(dark ? now & ~light : now | light);
            }
        }
        JSONArray list = o.getJSONArray("list");
        List<String> seen = new ArrayList<>();
        placing = true;
        for (int i = 0; i < list.length(); i++) {
            JSONObject f = list.getJSONObject(i);
            String name = f.getString("name"), text = f.getString("text");
            EditText e = fields.get(name);
            seen.add(name);
            FrameLayout.LayoutParams p = new FrameLayout.LayoutParams(Math.round((float) f.getDouble("w") * px), Math.round((float) f.getDouble("h") * px));
            p.leftMargin = Math.round((float) f.getDouble("x") * px);
            p.topMargin = Math.round((float) f.getDouble("y") * px);
            FrameLayout.LayoutParams old = (FrameLayout.LayoutParams) e.getLayoutParams();
            if (p.width != old.width || p.height != old.height || p.leftMargin != old.leftMargin || p.topMargin != old.topMargin) e.setLayoutParams(p);
            e.setTextSize(android.util.TypedValue.COMPLEX_UNIT_PX, 15 * px);
            e.setTextColor(dark ? 0xfff5f5f5 : 0xff18181b);
            e.setHintTextColor(dark ? 0xffa3a3a3 : 0xff71717b);
            e.setHint(f.getString("hint"));
            boolean draft = name.equals("draft");
            int side = draft ? Math.round(10 * px) : 0, top = draft ? Math.round(10 * px) : 0;
            e.setPadding(side, top, side, top);
            if (!e.getText().toString().equals(text)) { e.setText(text); e.setSelection(text.length()); }
            e.setVisibility(View.VISIBLE);
        }
        for (Map.Entry<String, EditText> f : fields.entrySet()) {
            if (seen.contains(f.getKey()) || f.getValue().getVisibility() == View.GONE) continue;
            if (f.getValue().hasFocus()) calm();
            f.getValue().setVisibility(View.GONE);
        }
        placing = false;
        main.post(this::measureDraft);
    }

    private void calm() {
        ((InputMethodManager) getSystemService(INPUT_METHOD_SERVICE)).hideSoftInputFromWindow(root.getWindowToken(), 0);
        board.requestFocus();
    }

    // ---- what the app asks for

    private void carryOut(JSONObject o) throws org.json.JSONException {
        switch (o.getString("do")) {
            case "fields" -> placeFields(o);
            case "copy" -> ((ClipboardManager) getSystemService(CLIPBOARD_SERVICE)).setPrimaryClip(ClipData.newPlainText("message", o.getString("text")));
            case "url" -> {
                Uri u = Uri.parse(o.getString("text"));
                String s = u.getScheme();
                if ("http".equals(s) || "https".equals(s) || "mailto".equals(s)) {
                    try { startActivity(new Intent(Intent.ACTION_VIEW, u)); } catch (android.content.ActivityNotFoundException e) { /* No app for it. */ }
                }
            }
            case "calm" -> calm();
            case "save" -> prefs.edit().putString("saved", o.getString("text")).apply();
            case "pair" -> pair(o.getString("origin"), o.getString("form"));
            case "forget" -> { if (link != null) link.close(); link = null; vault.forget(); }
            case "connect" -> { if (link != null) link.close(); link = new Link(o.getString("origin")); net.execute(link); }
            case "close" -> { if (link != null) link.close(); link = null; }
            case "send" -> { if (link != null) link.send(utf8(o.getString("text"))); }
            case "http" -> fetch(o);
            default -> throw new IllegalStateException("unknown command");
        }
    }

    private void later(int what, long n, byte[] a, byte[] b) { main.post(() -> tell(what, n, a, b)); }

    private static String why(java.io.IOException e) {
        return e instanceof Net.Refused || e.getMessage() != null && e.getMessage().startsWith("That is") ? e.getMessage() : "It does not answer. Is it on, and on the same network?";
    }

    /** Trades the code for a credential. That goes into the vault and nowhere else. */
    private void pair(String origin, String form) {
        net.execute(() -> {
            String trouble = "";
            try {
                Net.Answer a = Net.http(origin, "POST", "/oauth/token", Map.of("Content-Type", "application/x-www-form-urlencoded"), utf8(form));
                if (a.status >= 400 && a.status < 500) trouble = "The code is wrong, has been used, or is too old.";
                else if (a.status != 200) trouble = "The server answered " + a.status + ".";
                else if (!vault.keep(origin, new JSONObject(new String(a.body, StandardCharsets.UTF_8)).getString("access_token"))) trouble = "The phone could not store the credential safely.";
            } catch (java.io.IOException e) { trouble = why(e); } catch (org.json.JSONException e) { trouble = "That is not a T3 server."; }
            later(Native.PAIRED, 0, utf8(origin), utf8(trouble));
        });
    }

    private Map<String, String> signed(String origin) throws Net.Refused {
        String token = vault.get(origin);
        if (token == null) throw new Net.Refused("This phone is not paired any more. Disconnect it in the settings and pair it again.");
        Map<String, String> h = new TreeMap<>();
        h.put("Authorization", "Bearer " + token);
        return h;
    }

    private void fetch(JSONObject o) throws org.json.JSONException {
        long id = o.getLong("id");
        String path = o.getString("path"), origin = link == null ? "" : link.origin;
        Map<String, String> more = new TreeMap<>();
        JSONObject h = o.getJSONObject("headers");
        for (Iterator<String> i = h.keys(); i.hasNext(); ) { String k = i.next(); more.put(k, h.getString(k)); }
        net.execute(() -> {
            try {
                more.putAll(signed(origin));
                Net.Answer a = Net.http(origin, "GET", path, more, null);
                later(Native.ANSWERED, id << 16 | a.status, a.body, NONE);
            } catch (java.io.IOException e) { later(Native.ANSWERED, id << 16, utf8(why(e)), NONE); }
        });
    }

    /** One try to connect, and the connection that comes of it. */
    private final class Link implements Runnable {
        final String origin;
        private final ExecutorService writer = Executors.newSingleThreadExecutor();
        private volatile boolean over;
        private volatile Net.Wire wire;
        Link(String origin) { this.origin = origin; }

        @Override public void run() {
            int how = 1;
            String trouble = "";
            try {
                Net.Answer a = Net.http(origin, "POST", "/api/auth/websocket-ticket/rpc", signed(origin), NONE);
                if (a.status == 401 || a.status == 403) throw new Net.Refused("This phone is not paired any more. Disconnect it in the settings and pair it again.");
                if (a.status != 200) throw new java.io.IOException("ticket");
                String ticket = new JSONObject(new String(a.body, StandardCharsets.UTF_8)).getString("ticket");
                Net.Wire w = new Net.Wire(origin, "/ws?orchestrationProtocol=2&frameParts=1&wsTicket=" + Uri.encode(ticket));
                wire = w;
                if (over) { w.close(); return; }
                news(Native.OPENED, 0, NONE);
                how = 0;
                for (byte[] m; (m = w.next()) != null; ) news(Native.FRAME, 0, m);
            } catch (Net.Refused e) { how = 2; trouble = e.getMessage(); } catch (java.io.IOException e) { trouble = why(e); } catch (org.json.JSONException e) { trouble = "That is not a T3 server."; }
            news(Native.CLOSED, how, utf8(trouble));
            close();
        }
        /** Nothing a connection says counts once it was given up. */
        private void news(int what, long n, byte[] a) { main.post(() -> { if (!over || what == Native.CLOSED && link == this) tell(what, n, a, NONE); }); }
        void send(byte[] frame) {
            if (over) return;
            writer.execute(() -> { try { if (wire != null) wire.write(1, frame); } catch (java.io.IOException e) { wire.close(); } });
        }
        void close() {
            over = true;
            Net.Wire w = wire;
            if (w != null) net.execute(w::close);
            writer.shutdown();
        }
    }

    // ---- fingers, drawing and the screen reader

    private final class Board extends View {
        List<Painter.Node> nodes = new ArrayList<>();
        private final OverScroller scroller;
        private final int slop, fastest;
        private VelocityTracker speed;
        private float downX, downY, lastY;
        private boolean dragging, stopped;
        private int flungTo;

        Board(Context c) {
            super(c);
            scroller = new OverScroller(c);
            slop = ViewConfiguration.get(c).getScaledTouchSlop();
            fastest = ViewConfiguration.get(c).getScaledMaximumFlingVelocity();
            setFocusableInTouchMode(true);
        }

        @Override protected void onDraw(Canvas c) { Painter.draw(c, px, dark ? 0xff000000 : 0xfffcfcfc); }

        private void send(int kind, float x, float y) { Native.input(app, kind, Math.round(x / px * 16), Math.round(y / px * 16), System.nanoTime()); }
        private void scroll(float dy) { if (dy != 0) { send(Native.MOVE, downX, downY); send(Native.SCROLL, 0, dy); kick(); } }

        boolean moving() { return !scroller.isFinished(); }
        void fling() {
            if (!scroller.computeScrollOffset()) return;
            int y = scroller.getCurrY();
            scroll(y - flungTo);
            flungTo = y;
        }

        @Override public boolean onTouchEvent(MotionEvent e) {
            if (app == 0) return false;
            if (speed == null) speed = VelocityTracker.obtain();
            speed.addMovement(e);
            switch (e.getActionMasked()) {
                case MotionEvent.ACTION_DOWN -> {
                    stopped = moving();
                    scroller.forceFinished(true);
                    downX = e.getX(); downY = lastY = e.getY();
                    dragging = false;
                }
                case MotionEvent.ACTION_MOVE -> {
                    if (!dragging && Math.abs(e.getY() - downY) > slop) { dragging = true; lastY = e.getY(); }
                    if (dragging) { scroll(e.getY() - lastY); lastY = e.getY(); }
                }
                case MotionEvent.ACTION_UP -> {
                    if (dragging) {
                        speed.computeCurrentVelocity(1000, fastest);
                        flungTo = 0;
                        scroller.fling(0, 0, 0, Math.round(speed.getYVelocity()), 0, 0, Integer.MIN_VALUE, Integer.MAX_VALUE);
                        kick();
                    } else if (!stopped && Math.hypot(e.getX() - downX, e.getY() - downY) <= slop * 2) tap(downX, downY);
                    speed.recycle(); speed = null;
                }
                case MotionEvent.ACTION_CANCEL -> { speed.recycle(); speed = null; }
                default -> { }
            }
            return true;
        }

        void tap(float x, float y) {
            performClick();
            send(Native.MOVE, x, y); send(Native.DOWN, x, y); send(Native.UP, x, y);
            send(Native.MOVE, -1000, -1000); // A finger does not hover.
            kick();
        }
        @Override public boolean performClick() { return super.performClick(); }

        /** What is drawn, for the screen reader. The text fields are the system's own and speak for themselves. */
        private final AccessibilityNodeProvider reader = new AccessibilityNodeProvider() {
            @Override public AccessibilityNodeInfo createAccessibilityNodeInfo(int id) {
                if (id == HOST_VIEW_ID) {
                    AccessibilityNodeInfo i = AccessibilityNodeInfo.obtain(Board.this);
                    onInitializeAccessibilityNodeInfo(i);
                    for (int k = 0; k < nodes.size(); k++) i.addChild(Board.this, k);
                    return i;
                }
                if (id < 0 || id >= nodes.size()) return null;
                Painter.Node n = nodes.get(id);
                AccessibilityNodeInfo i = AccessibilityNodeInfo.obtain(Board.this, id);
                i.setPackageName(getPackageName());
                i.setParent(Board.this);
                boolean button = n.role == 7;
                i.setClassName(button ? "android.widget.Button" : "android.widget.TextView");
                i.setText(n.value.isEmpty() ? n.label : n.label + ", " + n.value);
                i.setClickable(button);
                i.setEnabled((n.flags & 8) == 0);
                i.setSelected((n.flags & 4) != 0);
                if (button) i.addAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_CLICK);
                i.addAction(focused == id ? AccessibilityNodeInfo.AccessibilityAction.ACTION_CLEAR_ACCESSIBILITY_FOCUS : AccessibilityNodeInfo.AccessibilityAction.ACTION_ACCESSIBILITY_FOCUS);
                i.setAccessibilityFocused(focused == id);
                int[] at = new int[2];
                getLocationOnScreen(at);
                RectF r = n.at;
                i.setBoundsInScreen(new Rect(at[0] + Math.round(r.left * px), at[1] + Math.round(r.top * px), at[0] + Math.round(r.right * px), at[1] + Math.round(r.bottom * px)));
                i.setVisibleToUser(true);
                return i;
            }
            @Override public boolean performAction(int id, int action, Bundle args) {
                if (id < 0 || id >= nodes.size()) return false;
                if (action == AccessibilityNodeInfo.ACTION_CLICK) { RectF r = nodes.get(id).at; tap(r.centerX() * px, r.centerY() * px); return true; }
                if (action == AccessibilityNodeInfo.ACTION_ACCESSIBILITY_FOCUS || action == AccessibilityNodeInfo.ACTION_CLEAR_ACCESSIBILITY_FOCUS) {
                    boolean on = action == AccessibilityNodeInfo.ACTION_ACCESSIBILITY_FOCUS;
                    focused = on ? id : -1;
                    AccessibilityEvent e = AccessibilityEvent.obtain(on ? AccessibilityEvent.TYPE_VIEW_ACCESSIBILITY_FOCUSED : AccessibilityEvent.TYPE_VIEW_ACCESSIBILITY_FOCUS_CLEARED);
                    e.setPackageName(getPackageName());
                    e.setSource(Board.this, id);
                    ((ViewGroup) getParent()).requestSendAccessibilityEvent(Board.this, e);
                    return true;
                }
                return false;
            }
        };
        private int focused = -1;
        @Override public AccessibilityNodeProvider getAccessibilityNodeProvider() { return reader; }
    }
}
