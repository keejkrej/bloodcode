package dev.bloodcode.phone;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.pm.PackageManager;
import android.content.Intent;
import android.content.res.Configuration;
import android.graphics.Canvas;
import android.graphics.Insets;
import android.graphics.Rect;
import android.graphics.RectF;
import android.graphics.Typeface;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.text.Editable;
import android.text.InputType;
import android.text.TextWatcher;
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
import java.util.List;
import java.util.Map;
import org.json.JSONArray;
import org.json.JSONObject;

/** The window: it shows what the app draws, passes fingers and typing on, and carries out what the app asks. */
public final class MainActivity extends Activity implements Painter.Listener {
    /** Text is a little larger than on a computer, times the phone's own setting for large text. */
    private static final float BASE_ZOOM = 1.1f, LEAST_WIDTH = 240;
    private static final byte[] NONE = {};

    private final Handler main = new Handler(Looper.getMainLooper());
    private static final int ALERTS = 1, PICTURE = 2;
    private Phone phone;
    private AlertDialog recovery;
    private final Map<String, EditText> fields = new HashMap<>();
    private long app;
    private Board board;
    private FrameLayout root;
    private boolean dark = true;
    private float px = 1;
    private int draftHeight = -1;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        phone = (Phone) getApplication();
        board = new Board(this);
        root = new FrameLayout(this);
        root.addView(board, new FrameLayout.LayoutParams(-1, -1));
        for (String name : new String[] {"search", "draft"}) addField(name);
        setContentView(root);
        if (Build.VERSION.SDK_INT >= 30) getWindow().setDecorFitsSystemWindows(false);
        else root.setSystemUiVisibility(View.SYSTEM_UI_FLAG_LAYOUT_STABLE | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION);
        getWindow().setStatusBarColor(0);
        getWindow().setNavigationBarColor(0);
        if (Build.VERSION.SDK_INT >= 29) getWindow().setNavigationBarContrastEnforced(false);
        getWindow().getAttributes().layoutInDisplayCutoutMode = Build.VERSION.SDK_INT >= 30 ? WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS : WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
        root.setOnApplyWindowInsetsListener((v, insets) -> { measureScreen(); return insets; });
        root.addOnLayoutChangeListener((v, l, t, r, b, ol, ot, or, ob) -> { if (r - l != or - ol || b - t != ob - ot) measureScreen(); });
        if (Build.VERSION.SDK_INT >= 33)
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::back);
        receive(getIntent());
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        receive(intent);
    }

    private void receive(Intent intent) {
        // Never keep a redirect in the activity's reusable intent.
        setIntent(new Intent(this, MainActivity.class));
        if (intent == null) return;
        if (Intent.ACTION_VIEW.equals(intent.getAction())) phone.redirect(intent.getDataString());
        else if (Alerts.OPEN.equals(intent.getAction())) phone.openAlert(intent.getDataString());
    }

    @Override protected void onResume() {
        super.onResume();
        // A stopped singleTask activity can start before Android delivers onNewIntent.
        // Consume the tap first. Showing the window dismisses the active notifications.
        Painter.listener = this;
        phone.show(this);
    }

    void bind(long handle) {
        app = handle;
        measureScreen();
    }

    void cannotRestore() {
        if (isFinishing() || isDestroyed() || recovery != null && recovery.isShowing()) return;
        recovery = new AlertDialog.Builder(this)
            .setTitle("Could not open your saved account")
            .setMessage("Android could not read your secure storage. Bloodcode left your saved data untouched. Unlock your phone and try again.")
            .setPositiveButton("Retry", (dialog, button) -> { recovery = null; phone.retryRestore(this); })
            .setNegativeButton("Close", (dialog, button) -> finish())
            .setOnCancelListener(dialog -> finish()).show();
    }

    @Override protected void onStop() {
        if (recovery != null) { recovery.dismiss(); recovery = null; }
        phone.hide(this);
        if (Painter.listener == this) Painter.listener = null;
        app = 0;
        super.onStop();
    }

    @Override protected void onDestroy() {
        main.removeCallbacksAndMessages(null);
        super.onDestroy();
    }

    boolean browse(String page) {
        // Resolve the system's browser role, away from the app and its credentials.
        Intent open = Intent.makeMainSelectorActivity(Intent.ACTION_MAIN, Intent.CATEGORY_APP_BROWSER);
        open.setAction(Intent.ACTION_VIEW);
        open.setData(Uri.parse(page));
        open.addCategory(Intent.CATEGORY_BROWSABLE);
        open.addFlags(Intent.FLAG_ACTIVITY_EXCLUDE_FROM_RECENTS);
        try { startActivity(open); return true; }
        catch (android.content.ActivityNotFoundException | SecurityException e) { return false; }
    }

    void askAlerts() {
        if (Build.VERSION.SDK_INT >= 33) requestPermissions(new String[] { android.Manifest.permission.POST_NOTIFICATIONS }, ALERTS);
    }

    @Override public void onRequestPermissionsResult(int request, String[] names, int[] grants) {
        super.onRequestPermissionsResult(request, names, grants);
        if (request == ALERTS) phone.permission(grants.length == 1 && grants[0] == PackageManager.PERMISSION_GRANTED);
    }

    boolean pick(Intent intent) {
        try { startActivityForResult(intent, PICTURE); return true; }
        catch (android.content.ActivityNotFoundException | SecurityException e) { return false; }
    }

    @Override protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request == PICTURE) phone.picked(result == RESULT_OK, data == null ? null : data.getData());
    }

    @Override public void onConfigurationChanged(Configuration c) { super.onConfigurationChanged(c); measureScreen(); }

    // Legacy dispatch for API 28–32. On newer systems onCreate registers the native
    // OnBackInvokedDispatcher, including for gesture navigation.
    @android.annotation.SuppressLint("GestureBackNavigation")
    @SuppressWarnings("deprecation")
    @Override public void onBackPressed() { back(); }
    private void back() { if (tell(Native.BACK, 0, NONE, NONE) == 0) moveTaskToBack(true); }

    static byte[] utf8(String s) { return s.getBytes(StandardCharsets.UTF_8); }

    private int tell(int what, long n, byte[] a, byte[] b) { return app == 0 ? 0 : phone.tell(what, n, a, b); }
    private void kick() { if (app != 0) phone.kick(); }

    boolean beforeFrame() {
        if (app == 0 || px <= 0 || root.getWidth() == 0) return false;
        board.fling();
        return true;
    }

    boolean moving() { return board.moving(); }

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
        e.setInputType(draft ? text | InputType.TYPE_TEXT_FLAG_MULTI_LINE | InputType.TYPE_TEXT_FLAG_CAP_SENTENCES | InputType.TYPE_TEXT_FLAG_AUTO_CORRECT : text);
        e.setImeOptions(EditorInfo.IME_FLAG_NO_EXTRACT_UI | EditorInfo.IME_FLAG_NO_FULLSCREEN | EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING | (draft ? 0 : EditorInfo.IME_ACTION_DONE));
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
            f.getValue().setText("");
        }
        placing = false;
        main.post(this::measureDraft);
    }

    private void calm() {
        ((InputMethodManager) getSystemService(INPUT_METHOD_SERVICE)).hideSoftInputFromWindow(root.getWindowToken(), 0);
        board.requestFocus();
    }

    // ---- what the app asks for

    void carryOut(JSONObject o) throws org.json.JSONException {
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

        private void send(int kind, float x, float y) { if (app != 0) Native.input(app, kind, Math.round(x / px * 16), Math.round(y / px * 16), SystemClock.elapsedRealtimeNanos()); }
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
                    } else if (!stopped && Math.hypot(e.getX() - downX, e.getY() - downY) <= slop * 2) { performClick(); tap(downX, downY); }
                    speed.recycle(); speed = null;
                }
                case MotionEvent.ACTION_CANCEL -> { speed.recycle(); speed = null; }
                default -> { }
            }
            return true;
        }

        void tap(float x, float y) {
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
                if (action == AccessibilityNodeInfo.ACTION_CLICK) { RectF r = nodes.get(id).at; performClick(); tap(r.centerX() * px, r.centerY() * px); return true; }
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
