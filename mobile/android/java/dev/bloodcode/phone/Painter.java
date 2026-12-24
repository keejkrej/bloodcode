package dev.bloodcode.phone;

import android.content.res.AssetManager;
import android.graphics.Canvas;
import android.graphics.LinearGradient;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.Rect;
import android.graphics.RectF;
import android.graphics.Shader;
import android.graphics.Typeface;
import android.util.Half;
import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * Measures text for the layout and draws the frames the app hands over: tables of rectangles,
 * lines, icons and text, whose layouts are the UI library's `gpu/abi.blood`. A frame belongs to
 * the app until the next one, so a copy is kept for the system to draw whenever it likes.
 */
final class Painter {
    private Painter() {}

    // ---- text

    private static final Map<Integer, Paint> fonts = new HashMap<>();
    private static final Map<Integer, float[]> known = new HashMap<>();

    /** A size is in sixteenths of a point. The canvas is scaled, so the text is not hinted. */
    private static Paint font(int face, int sixteenths) {
        int key = face << 16 | sixteenths;
        Paint p = fonts.get(key);
        if (p != null) return p;
        p = new Paint(Paint.ANTI_ALIAS_FLAG | Paint.SUBPIXEL_TEXT_FLAG | Paint.LINEAR_TEXT_FLAG);
        p.setTextSize(sixteenths / 16f);
        Typeface sans = Typeface.SANS_SERIF;
        p.setTypeface(switch (face) {
            case 1 -> Typeface.create(sans, 500, false);
            case 2 -> Typeface.create(sans, 600, false);
            case 3 -> Typeface.create(sans, 700, false);
            case 4, 6 -> Typeface.MONOSPACE;
            case 5 -> Typeface.create(sans, 300, false);
            case 40 -> Typeface.create(sans, 400, true);
            case 41 -> Typeface.create(sans, 700, true);
            default -> sans;
        });
        fonts.put(key, p);
        return p;
    }

    static float measure(byte[] text, int face, int sixteenths) { return font(face, sixteenths).measureText(new String(text, StandardCharsets.UTF_8)); }

    /** Ascent, descent, leading and the height of a capital, in points. */
    static float[] metrics(int face, int sixteenths) {
        int key = face << 16 | sixteenths;
        float[] m = known.get(key);
        if (m == null) {
            Paint big = new Paint(font(face, sixteenths));
            Paint.FontMetrics f = big.getFontMetrics();
            Rect r = new Rect();
            big.setTextSize(1000);
            big.getTextBounds("H", 0, 1, r);
            known.put(key, m = new float[] {-f.ascent, f.descent, 0, r.height() / 1000f * sixteenths / 16f});
        }
        return m;
    }

    // ---- icons

    private static final class Mark { char how; Path path; }
    private static final Map<String, Mark[]> icons = new HashMap<>();

    static void load(AssetManager assets) {
        if (!icons.isEmpty()) return;
        try (BufferedReader r = new BufferedReader(new InputStreamReader(assets.open("icons.txt"), StandardCharsets.UTF_8))) {
            for (String l; (l = r.readLine()) != null; ) {
                if (l.startsWith("#") || l.isEmpty()) continue;
                String[] parts = l.split("\t");
                Mark[] marks = new Mark[parts.length - 1];
                for (int i = 1; i < parts.length; i++) { marks[i - 1] = new Mark(); marks[i - 1].how = parts[i].charAt(0); marks[i - 1].path = path(parts[i].substring(1)); }
                icons.put(parts[0], marks);
            }
        } catch (IOException e) { throw new IllegalStateException("icons.txt is missing", e); }
    }

    /** Reads an SVG path. The icons only use the commands below, with absolute places. */
    static Path path(String d) {
        Path p = new Path();
        int[] at = {0};
        float x = 0, y = 0, sx = 0, sy = 0, cx = 0, cy = 0;
        char op = ' ', last = ' ';
        while (skip(d, at)) {
            char c = d.charAt(at[0]);
            if (Character.isLetter(c)) { op = c; at[0]++; }
            switch (op) {
                case 'M' -> { p.moveTo(x = sx = num(d, at), y = sy = num(d, at)); op = 'L'; last = 'M'; continue; }
                case 'L' -> p.lineTo(x = num(d, at), y = num(d, at));
                case 'H' -> p.lineTo(x = num(d, at), y);
                case 'V' -> p.lineTo(x, y = num(d, at));
                case 'C', 'S' -> {
                    float ax = op == 'C' ? num(d, at) : last == 'C' || last == 'S' ? 2 * x - cx : x, ay = op == 'C' ? num(d, at) : last == 'C' || last == 'S' ? 2 * y - cy : y;
                    p.cubicTo(ax, ay, cx = num(d, at), cy = num(d, at), x = num(d, at), y = num(d, at));
                }
                case 'Q' -> p.quadTo(cx = num(d, at), cy = num(d, at), x = num(d, at), y = num(d, at));
                case 'T' -> {
                    boolean on = last == 'Q' || last == 'T';
                    cx = on ? 2 * x - cx : x; cy = on ? 2 * y - cy : y;
                    p.quadTo(cx, cy, x = num(d, at), y = num(d, at));
                }
                case 'A' -> {
                    float r = num(d, at); num(d, at); num(d, at);
                    boolean large = num(d, at) != 0, sweep = num(d, at) != 0;
                    float tx = num(d, at), ty = num(d, at);
                    arc(p, x, y, r, large, sweep, tx, ty);
                    x = tx; y = ty;
                }
                case 'Z' -> { p.close(); x = sx; y = sy; }
                default -> throw new IllegalArgumentException(d);
            }
            last = op;
        }
        return p;
    }

    private static boolean skip(String d, int[] at) {
        while (at[0] < d.length() && (d.charAt(at[0]) == ' ' || d.charAt(at[0]) == ',')) at[0]++;
        return at[0] < d.length();
    }

    private static float num(String d, int[] at) {
        skip(d, at);
        int from = at[0];
        if (d.charAt(at[0]) == '-') at[0]++;
        while (at[0] < d.length() && (Character.isDigit(d.charAt(at[0])) || d.charAt(at[0]) == '.')) at[0]++;
        return Float.parseFloat(d.substring(from, at[0]));
    }

    /** Part of a circle; the icons have no ellipses. */
    private static void arc(Path p, float x, float y, float r, boolean large, boolean sweep, float tx, float ty) {
        double dx = tx - x, dy = ty - y, d = Math.hypot(dx, dy);
        if (d < 1e-6) return;
        double rr = Math.max(r, d / 2), h = Math.sqrt(Math.max(0, rr * rr - d * d / 4)) * (large == sweep ? -1 : 1);
        double cx = x + dx / 2 - h * dy / d, cy = y + dy / 2 + h * dx / d;
        double from = Math.toDegrees(Math.atan2(y - cy, x - cx)), to = Math.toDegrees(Math.atan2(ty - cy, tx - cx)), turn = to - from;
        if (sweep && turn < 0) turn += 360;
        if (!sweep && turn > 0) turn -= 360;
        p.arcTo((float) (cx - rr), (float) (cy - rr), (float) (cx + rr), (float) (cy + rr), (float) from, (float) turn, false);
    }

    // ---- the frame

    /** What the app hands over; the view and the screen reader take it from here. */
    interface Listener { void frame(); void spoken(List<Node> nodes); }
    static Listener listener;

    static final class Node { long id; RectF at; String label, value; int role, flags; }

    private static final int QUADS = 0, TRIS = 1, STROKES = 2, ICONS = 3, RUNS = 4, TEXT = 5, CLIPS = 6;
    private static final int[] SIZE = {80, 64, 64, 48, 64};
    private static ByteBuffer b = ByteBuffer.allocateDirect(0);
    private static int[] at = new int[14];
    private static byte[] scratch = new byte[256];
    /** What to draw, by layer, then band, then kind, then its place in the table. */
    private static long[] order = new long[0];
    private static int count;

    static void present(ByteBuffer shared, int[] where) {
        int end = where[2 * CLIPS] + where[2 * CLIPS + 1] * 32;
        if (b.capacity() < end) b = ByteBuffer.allocateDirect(end * 2).order(ByteOrder.LITTLE_ENDIAN);
        shared.position(0).limit(end);
        b.clear();
        b.put(shared);
        at = where;
        int n = 0;
        for (int k = QUADS; k <= RUNS; k++) n += at[2 * k + 1];
        if (order.length < n) order = new long[n * 2];
        count = 0;
        for (int k = QUADS; k <= RUNS; k++) {
            for (int i = 0; i < at[2 * k + 1]; i++) {
                int p = at[2 * k] + i * SIZE[k];
                int band = switch (k) {
                    case QUADS -> band(b.getInt(p + 36));
                    case TRIS -> band(b.getInt(p + 52));
                    case STROKES -> band(b.getInt(p + 56));
                    case ICONS -> ((b.get(p + 42) & 128) != 0 ? 256 : 0) + (b.get(p + 43) & 0xf0 | (b.get(p + 42) & 0x3c) >> 2);
                    default -> ((b.get(p + 43) & 128) != 0 ? 256 : 0) + ((b.get(p + 43) & 72) == 72 ? b.getInt(p + 20) & 255 : 0);
                };
                order[count++] = (long) band << 40 | (long) k << 32 | p;
            }
        }
        java.util.Arrays.sort(order, 0, count);
        if (listener != null) listener.frame();
    }
    private static int band(int flags) { return ((flags & 4) != 0 ? 256 : 0) + (flags >>> 8 & 255); }

    static void speak(ByteBuffer shared, int[] where) {
        shared.order(ByteOrder.LITTLE_ENDIAN);
        List<Node> out = new ArrayList<>();
        for (int i = 0; i < where[1]; i++) {
            int p = where[0] + i * 64;
            Node n = new Node();
            n.id = shared.getLong(p);
            float x = shared.getFloat(p + 16), y = shared.getFloat(p + 20);
            n.at = new RectF(x, y, x + shared.getFloat(p + 24), y + shared.getFloat(p + 28));
            n.label = string(shared, where[2] + shared.getInt(p + 32), shared.getInt(p + 36));
            n.value = string(shared, where[2] + shared.getInt(p + 40), shared.getInt(p + 44));
            n.role = shared.get(p + 56);
            n.flags = shared.get(p + 57);
            out.add(n);
        }
        if (listener != null) listener.spoken(out);
    }

    private static String string(ByteBuffer from, int off, int len) {
        if (len <= 0) return "";
        if (scratch.length < len) scratch = new byte[len * 2];
        from.position(off);
        from.get(scratch, 0, len);
        from.position(0);
        return new String(scratch, 0, len, StandardCharsets.UTF_8);
    }

    private static final Paint fill = new Paint(Paint.ANTI_ALIAS_FLAG), line = new Paint(Paint.ANTI_ALIAS_FLAG);
    private static final Path shape = new Path();
    private static final RectF box = new RectF();
    private static Canvas c;
    private static float scale;
    private static int saved;
    private static final float[] clip = new float[8], held = new float[8];
    private static boolean clipped;

    /** Draws the last frame; `k` is how many pixels a point has. */
    static void draw(Canvas canvas, float k, int backdrop) {
        c = canvas;
        scale = k;
        c.drawColor(backdrop);
        saved = c.save();
        c.scale(k, k);
        clipped = false;
        line.setStyle(Paint.Style.STROKE);
        for (int i = 0; i < count; i++) {
            int p = (int) order[i];
            switch ((int) (order[i] >> 32) & 255) {
                case QUADS -> quad(p);
                case TRIS -> tri(p);
                case STROKES -> stroke(p);
                case ICONS -> icon(p);
                default -> run(p);
            }
        }
        c.restoreToCount(saved);
        c = null;
    }

    // The Blood renderer packs IEEE binary16 directly into the byte buffer. getShort
    // has no half-float annotation. Half.toFloat(short) does the explicit conversion.
    @android.annotation.SuppressLint("HalfFloat")
    private static float half(int p) { return Half.toFloat(b.getShort(p)); }

    /** Four half floats: light, not sRGB, and already multiplied with their alpha. */
    private static int ink(int p) {
        float a = half(p + 6);
        if (!(a > 0.001f)) return 0;
        a = Math.min(a, 1);
        return Math.round(a * 255) << 24 | srgb(half(p) / a) << 16 | srgb(half(p + 2) / a) << 8 | srgb(half(p + 4) / a);
    }
    private static int srgb(float v) {
        v = Math.max(0, Math.min(1, v));
        return Math.round(255 * (v <= 0.0031308f ? 12.92f * v : 1.055f * (float) Math.pow(v, 1 / 2.4) - 0.055f));
    }
    private static int rgba(int p) { return (b.get(p + 3) & 255) << 24 | (b.get(p) & 255) << 16 | (b.get(p + 1) & 255) << 8 | b.get(p + 2) & 255; }

    /** Clips to a slot of the clip table, or to the rectangle at `rect`. False when nothing of the box shows. */
    private static boolean within(int slot, int rect, float x, float y, float w, float h) {
        boolean any = false;
        java.util.Arrays.fill(clip, 0);
        if (rect >= 0 || slot != -1) {
            if (rect < 0 && (slot < 0 || slot >= at[2 * CLIPS + 1])) return false;
            int p = rect >= 0 ? rect : at[2 * CLIPS] + slot * 32;
            for (int i = 0; i < (rect >= 0 ? 4 : 8); i++) clip[i] = b.getFloat(p + 4 * i);
            any = clip[0] != 0 || clip[1] != 0 || clip[2] != 0 || clip[3] != 0;
        }
        if (any) {
            if (!(clip[2] > 0) || !(clip[3] > 0) || x >= clip[0] + clip[2] || y >= clip[1] + clip[3] || x + w <= clip[0] || y + h <= clip[1]) return false;
            float pad = 0.3f * Math.max(Math.max(clip[4], clip[5]), Math.max(clip[6], clip[7]));
            if (x >= clip[0] + pad && y >= clip[1] + pad && x + w <= clip[0] + clip[2] - pad && y + h <= clip[1] + clip[3] - pad) any = false;
        }
        if (any == clipped && (!any || java.util.Arrays.equals(clip, held))) return true;
        if (clipped) c.restoreToCount(saved + 1);
        clipped = any;
        if (!any) return true;
        System.arraycopy(clip, 0, held, 0, 8);
        c.save();
        box.set(clip[0], clip[1], clip[0] + clip[2], clip[1] + clip[3]);
        if (clip[4] > 0.01f || clip[5] > 0.01f || clip[6] > 0.01f || clip[7] > 0.01f) { round(clip[4], clip[5], clip[6], clip[7], 0); c.clipPath(shape); }
        else c.clipRect(box);
        return true;
    }

    private static final float[] corners = new float[8];
    /** Makes `shape` the rounded `box`. */
    private static void round(float a, float b, float c, float d, float inset) {
        float[] r = {a, b, c, d};
        for (int i = 0; i < 4; i++) corners[2 * i] = corners[2 * i + 1] = Math.max(0, r[i] - inset);
        shape.rewind();
        shape.addRoundRect(box, corners, Path.Direction.CW);
    }

    private static void quad(int p) {
        float x = b.getFloat(p), y = b.getFloat(p + 4), w = b.getFloat(p + 8), h = b.getFloat(p + 12);
        if (!(w > 0) || !(h > 0)) return;
        int kind = b.getInt(p + 32), flags = b.getInt(p + 36);
        float blur = kind == 0 ? half(p + 72) : 0, alpha = kind == 0 ? half(p + 78) : 0;
        boolean cast = blur > 0.01f && alpha > 0.001f;
        float dy = cast ? half(p + 74) : 0, pad = cast ? blur * 2.4f + Math.abs(dy) + 2 : 0;
        if (!within((flags & 32) != 0 ? flags >>> 16 : -1, (flags & 32) != 0 ? -1 : p + 16, x - pad, y - pad, w + 2 * pad, h + 2 * pad)) return;
        int color = ink(p + 56), edge = ink(p + 64);
        float r0 = half(p + 40), r1 = half(p + 42), r2 = half(p + 44), r3 = half(p + 46);
        boolean round = Math.max(Math.max(r0, r1), Math.max(r2, r3)) > 0.01f;
        fill.setColor(color);
        fill.setShader(null);
        if (kind == 5) {
            boolean down = half(p + 72) > 0.5f;
            fill.setColor(0xff000000);
            fill.setShader(new LinearGradient(x, y, down ? x : x + w, down ? y + h : y, color, edge, Shader.TileMode.CLAMP));
        }
        if (cast) fill.setShadowLayer(blur, 0, dy, Math.round(Math.min(1, alpha) * 255) << 24);
        if (color != 0 || kind == 5) {
            if (round) { box.set(x, y, x + w, y + h); round(r0, r1, r2, r3, 0); c.drawPath(shape, fill); }
            else {
                // Square boxes go on whole pixels, so hairlines stay sharp and neighbours leave no gap.
                float x0 = Math.round(x * scale) / scale, y0 = Math.round(y * scale) / scale;
                c.drawRect(x0, y0, Math.max(x0 + 1 / scale, Math.round((x + w) * scale) / scale), Math.max(y0 + 1 / scale, Math.round((y + h) * scale) / scale), fill);
            }
        }
        if (cast) fill.clearShadowLayer();
        fill.setShader(null);
        float width = kind == 0 ? half(p + 48) : 0;
        if (width > 0.01f && edge != 0) {
            pen(edge, width, false);
            box.set(x + width / 2, y + width / 2, x + w - width / 2, y + h - width / 2);
            if (round) { round(r0, r1, r2, r3, width / 2); c.drawPath(shape, line); } else c.drawRect(box, line);
        }
    }

    private static void pen(int color, float width, boolean round) {
        line.setColor(color);
        line.setStrokeWidth(width);
        line.setStrokeCap(round ? Paint.Cap.ROUND : Paint.Cap.BUTT);
        line.setStrokeJoin(round ? Paint.Join.ROUND : Paint.Join.MITER);
    }

    private static void tri(int p) {
        float ax = b.getFloat(p), ay = b.getFloat(p + 4), bx = b.getFloat(p + 8), by = b.getFloat(p + 12), cx = b.getFloat(p + 16), cy = b.getFloat(p + 20);
        float x = Math.min(ax, Math.min(bx, cx)), y = Math.min(ay, Math.min(by, cy));
        int color = ink(p + 24);
        if (color == 0 || !within(b.getInt(p + 48), -1, x, y, Math.max(ax, Math.max(bx, cx)) - x, Math.max(ay, Math.max(by, cy)) - y)) return;
        shape.rewind();
        shape.moveTo(ax, ay); shape.lineTo(bx, by); shape.lineTo(cx, cy); shape.close();
        fill.setColor(color);
        c.drawPath(shape, fill);
    }

    private static void stroke(int p) {
        float ax = b.getFloat(p), ay = b.getFloat(p + 4), d = b.getFloat(p + 8), e = b.getFloat(p + 12), x2 = b.getFloat(p + 16), y2 = b.getFloat(p + 20), width = b.getFloat(p + 24);
        int color = ink(p + 40), how = b.getInt(p + 60);
        if (color == 0 || !(width > 0)) return;
        if (how == 2) box.set(ax - x2 - width, ay - x2 - width, ax + x2 + width, ay + x2 + width);
        else box.set(Math.min(ax, Math.min(d, x2)) - width, Math.min(ay, Math.min(e, y2)) - width, Math.max(ax, Math.max(d, x2)) + width, Math.max(ay, Math.max(e, y2)) + width);
        if (!within(b.getInt(p + 48), -1, box.left, box.top, box.width(), box.height())) return;
        float s0 = half(p + 32), s1 = half(p + 34);
        pen(color, width, (b.getInt(p + 56) & 1) != 0);
        if (how == 2) {
            box.set(ax - x2, ay - x2, ax + x2, ay + x2);
            float sweep = e - d;
            c.drawArc(box, (float) Math.toDegrees(d + sweep * s0), (float) Math.toDegrees(sweep * (s1 - s0)), false, line);
        } else if (how == 0) c.drawLine(ax + (x2 - ax) * s0, ay + (y2 - ay) * s0, ax + (x2 - ax) * s1, ay + (y2 - ay) * s1, line);
        else { shape.rewind(); shape.moveTo(ax, ay); shape.quadTo(d, e, x2, y2); c.drawPath(shape, line); }
    }

    private static String text(int p) {
        int off = b.getInt(p + 32), len = b.getInt(p + 36);
        return len <= 0 || off < 0 || off + len > at[2 * TEXT + 1] ? "" : string(b, at[2 * TEXT] + off, len);
    }

    private static void icon(int p) {
        int kind = b.get(p + 42) & 255, color = rgba(p + 44);
        float x = b.getFloat(p), y = b.getFloat(p + 4), w = b.getFloat(p + 8), h = b.getFloat(p + 12);
        if ((kind & 3) != 0 || color >>> 24 == 0 || !(w > 0.5f) || !(h > 0.5f)) return;
        if (!within((kind & 64) != 0 ? b.getInt(p + 16) : -1, (kind & 64) != 0 ? -1 : p + 16, x, y, w, h)) return;
        Mark[] marks = icons.get(text(p));
        if (marks == null) marks = icons.get("circle");
        float size = (b.getShort(p + 40) & 0xffff) / 16f;
        if (size == 0) size = h;
        float k = Math.min(size * 1.14f, Math.max(w, h) * 1.1f) / 16;
        int weight = b.get(p + 43) & 7, keep = c.save();
        c.translate(x + w / 2 - 8 * k, y + h / 2 - 8 * k);
        c.scale(k, k);
        for (Mark m : marks) {
            if (m.how == 'f') { fill.setColor(color); c.drawPath(m.path, fill); }
            else { pen(m.how == 'c' ? 0xffffffff : color, m.how == 'c' ? 1.7f : weight == 2 || weight == 3 ? 1.9f : weight == 1 ? 1.65f : 1.4f, true); c.drawPath(m.path, line); }
        }
        c.restoreToCount(keep);
    }

    private static void run(int p) {
        int sixteenths = b.getShort(p + 40) & 0xffff, color = rgba(p + 44), face = b.get(p + 42) & 255, align = b.get(p + 43) & 255;
        float x = b.getFloat(p) + b.getFloat(p + 48), y = b.getFloat(p + 4) + b.getFloat(p + 52), w = b.getFloat(p + 8), h = b.getFloat(p + 12);
        if (sixteenths == 0 || color >>> 24 == 0 || !(w > 1) || !(h > 1)) return;
        if (!within((align & 64) != 0 ? b.getInt(p + 16) : -1, (align & 64) != 0 ? -1 : p + 16, x, y, w, h)) return;
        String t = text(p);
        if (t.isEmpty()) return;
        Paint f = font(face, sixteenths);
        f.setColor(color);
        float[] m = metrics(face, sixteenths);
        if ((align & 4) == 0 && h > sixteenths / 16f * 2.2f) { paragraph(t, x, y, w, h, f, align & 3, m[0], m[1]); return; }
        float wide = f.measureText(t);
        if (wide > w + 1 && w > 20 && !(b.getFloat(p + 48) < 0)) {
            int fits = f.breakText(t, true, w - f.measureText("…"), null);
            if (fits > 0 && Character.isHighSurrogate(t.charAt(fits - 1))) fits--;
            t = t.substring(0, fits).stripTrailing() + "…";
            wide = f.measureText(t);
        }
        float left = wide < w ? x + ((align & 3) == 1 ? (w - wide) / 2 : (align & 3) == 2 ? w - wide : 0) : x;
        c.drawText(t, left, (align & 4) != 0 ? y + (h + m[3]) / 2 : y + (h + m[0] - m[1]) / 2, f);
    }

    private static void paragraph(String text, float x, float y, float w, float h, Paint f, int align, float asc, float desc) {
        for (String part : text.split("\n", -1)) {
            int from = 0;
            while (true) {
                // As many words as fit, as the layout counted them.
                int end = part.length();
                if (f.measureText(part, from, end) > w + 0.5f) {
                    end = from;
                    for (int i = from; i < part.length(); ) {
                        int next = part.indexOf(' ', i);
                        next = next < 0 ? part.length() : next;
                        if (end > from && f.measureText(part, from, next) > w + 0.5f) break;
                        end = next;
                        i = next + 1;
                    }
                }
                if (y + asc + desc > y + h + 1) return;
                String l = part.substring(from, end).stripTrailing();
                float wide = f.measureText(l);
                c.drawText(l, x + (align == 1 ? (w - wide) / 2 : align == 2 ? w - wide : 0), y + asc, f);
                y += asc + desc;
                h -= asc + desc;
                if (h < asc) return;
                from = end;
                while (from < part.length() && part.charAt(from) == ' ') from++;
                if (from >= part.length()) break;
            }
        }
    }
}
