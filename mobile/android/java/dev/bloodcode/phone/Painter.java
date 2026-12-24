package dev.bloodcode.phone;

import android.graphics.Canvas;
import android.graphics.LinearGradient;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.Rect;
import android.graphics.RectF;
import android.graphics.Shader;
import android.graphics.Typeface;
import android.util.Half;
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
            if (i > 0 && order[i] >> 32 != order[i - 1] >> 32) flush();
            switch ((int) (order[i] >> 32) & 255) {
                case QUADS -> quad(p);
                case TRIS -> tri(p);
                case STROKES -> stroke(p);
                case ICONS -> { }
                default -> run(p);
            }
        }
        flush();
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
        flush();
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

    // Triangles of one color, and lines of one color and width, are gathered into one path. Drawn one
    // by one, neighbours would show their seams, and joints of a see-through line would be darker.
    private static final Path path = new Path();
    private static boolean open, round;
    private static int held_ink;
    private static float held_width, endX, endY;

    private static void flush() {
        if (!open) return;
        open = false;
        if (held_width == 0) { fill.setColor(held_ink); c.drawPath(path, fill); }
        else { pen(held_ink, held_width, round); line.setStrokeJoin(Paint.Join.ROUND); c.drawPath(path, line); }
        path.rewind();
    }

    private static void tri(int p) {
        float ax = b.getFloat(p), ay = b.getFloat(p + 4), bx = b.getFloat(p + 8), by = b.getFloat(p + 12), cx = b.getFloat(p + 16), cy = b.getFloat(p + 20);
        float x = Math.min(ax, Math.min(bx, cx)), y = Math.min(ay, Math.min(by, cy));
        int color = ink(p + 24);
        boolean flat = b.getLong(p + 24) == b.getLong(p + 32) && b.getLong(p + 24) == b.getLong(p + 40);
        if (color == 0 || !within(b.getInt(p + 48), -1, x, y, Math.max(ax, Math.max(bx, cx)) - x, Math.max(ay, Math.max(by, cy)) - y)) return;
        if (!flat) {
            // One middle color for three, and a hairline over the seam to the next triangle.
            int second = ink(p + 32), third = ink(p + 40), mixed = 0;
            for (int k = 0; k < 32; k += 8) mixed |= ((color >>> k & 255) + (second >>> k & 255) + (third >>> k & 255)) / 3 << k;
            color = mixed;
        }
        if (open && (!flat || held_width != 0 || held_ink != color)) flush();
        path.moveTo(ax, ay); path.lineTo(bx, by); path.lineTo(cx, cy); path.close();
        open = true;
        held_ink = color;
        held_width = 0;
        if (flat) return;
        pen(color, 0.75f / scale, true);
        c.drawPath(path, line);
        flush();
    }

    private static void stroke(int p) {
        float ax = b.getFloat(p), ay = b.getFloat(p + 4), d = b.getFloat(p + 8), e = b.getFloat(p + 12), x2 = b.getFloat(p + 16), y2 = b.getFloat(p + 20), width = 2 * b.getFloat(p + 24);
        int color = ink(p + 40), how = b.getInt(p + 60);
        // Lines without width soften the edges of triangles elsewhere; paths here have soft edges.
        if (color == 0 || !(width > 0.01f)) return;
        if (how == 2) box.set(ax - x2 - width, ay - x2 - width, ax + x2 + width, ay + x2 + width);
        else box.set(Math.min(ax, Math.min(d, x2)) - width, Math.min(ay, Math.min(e, y2)) - width, Math.max(ax, Math.max(d, x2)) + width, Math.max(ay, Math.max(e, y2)) + width);
        if (!within(b.getInt(p + 48), -1, box.left, box.top, box.width(), box.height())) return;
        float s0 = half(p + 32), s1 = half(p + 34), sweep = e - d;
        boolean ends = (b.getInt(p + 56) & 1) != 0, whole = s0 == 0 && s1 == 1, circle = how == 2 && whole && Math.abs(sweep) > 6.283f;
        // Where this piece starts and ends, to go on with the path when the one before ended there.
        float sx = how == 2 ? ax + x2 * (float) Math.cos(d) : ax, sy = how == 2 ? ay + x2 * (float) Math.sin(d) : ay;
        float ex = how == 2 ? ax + x2 * (float) Math.cos(e) : x2, ey = how == 2 ? ay + x2 * (float) Math.sin(e) : y2;
        boolean same = open && whole && held_ink == color && held_width == width, on = same && !circle && Math.hypot(sx - endX, sy - endY) < 0.06;
        if (!on && !(same && (circle || round == ends))) flush();
        if (!open) { open = true; held_ink = color; held_width = width; round = ends; }
        endX = ex;
        endY = ey;
        if (how == 2) {
            box.set(ax - x2, ay - x2, ax + x2, ay + x2);
            if (circle) path.addOval(box, Path.Direction.CW);
            else path.arcTo(box, (float) Math.toDegrees(d + sweep * s0), (float) Math.toDegrees(sweep * (s1 - s0)), !on);
        } else if (how == 0) {
            if (!on) path.moveTo(ax + (x2 - ax) * s0, ay + (y2 - ay) * s0);
            path.lineTo(ax + (x2 - ax) * s1 + (ax == x2 && ay == y2 ? 0.001f : 0), ay + (y2 - ay) * s1);
        } else { if (!on) path.moveTo(ax, ay); path.quadTo(d, e, x2, y2); }
        // The next piece must not go on from an end that was cut.
        if (!whole) flush();
    }

    private static String text(int p) {
        int off = b.getInt(p + 32), len = b.getInt(p + 36);
        return len <= 0 || off < 0 || off + len > at[2 * TEXT + 1] ? "" : string(b, at[2 * TEXT] + off, len);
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
