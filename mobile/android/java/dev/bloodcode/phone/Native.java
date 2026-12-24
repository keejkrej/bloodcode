package dev.bloodcode.phone;

/** The app itself, in Blood: `mobile/src/bridge.blood`. Main thread only. */
final class Native {
    static { System.loadLibrary("t3mobile"); }
    private Native() {}

    static final int TYPED = 1, DRAFT_HEIGHT = 2, BACK = 3, PAIRED = 4, OPENED = 5, CLOSED = 6, FRAME = 7, ANSWERED = 8, TRY_NOW = 9;
    static final int WANTS_FRAME = 1, HAS_COMMANDS = 2;
    static final int MOVE = 3, DOWN = 4, UP = 5, SCROLL = 6;

    static native long open(byte[] saved, long tzMinutes, long nowMs);
    static native void close(long app);
    static native void size(long app, float w, float h, float top, float right, float bottom, float left, float keys, boolean dark);
    static native void input(long app, int kind, int a, int b, long ns);
    static native int tell(long app, int what, long n, byte[] a, byte[] b, long ns);
    static native int frame(long app, boolean draw, long ns, long ms);
    static native long next(long app);
    static native byte[] take(long app);
}
