// The Android side of the UI library's window: text is measured and frames are drawn by
// Painter.java. Everything runs on the app's main thread.
#ifdef __ANDROID__
#include <jni.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

// What `src/bridge.blood` exports; `--emit-header` writes the same.
extern uint64_t t3m_open(const uint8_t *saved, size_t saved_n, uint64_t view, int64_t tz_min, int64_t now_ms);
extern void t3m_close(uint64_t h);
extern void t3m_size(uint64_t h, float w, float tall, float top, float right, float bottom, float left, float keys, bool dark);
extern void t3m_input(uint64_t h, uint32_t kind, int32_t a, int32_t b, uint64_t now_ns);
extern uint32_t t3m_tell(uint64_t h, uint32_t what, uint64_t n, const uint8_t *a, size_t a_n, const uint8_t *b, size_t b_n, uint64_t now_ns);
extern uint32_t t3m_frame(uint64_t h, uint64_t view, uint64_t now_ns, int64_t now_ms);
extern uint64_t t3m_next(uint64_t h);
extern uint64_t t3m_take(uint64_t h, uint8_t *out, size_t out_n);

static JavaVM *vm;
static JNIEnv *env; // Set on every way in; the way out happens inside it.
static jclass painter;
static jmethodID measure, metrics, present, speak;
static uint8_t *shared;
static size_t shared_cap;

// ---- what Blood calls

static jbyteArray bytes_of(const uint8_t *p, uint64_t n) {
    jbyteArray a = (*env)->NewByteArray(env, (jsize)n);
    if (a && n) (*env)->SetByteArrayRegion(env, a, 0, (jsize)n, (const jbyte *)p);
    return a;
}

float blood_ui_measure_text(uint64_t host, const uint8_t *text, uint64_t len, float size, uint64_t face, const uint8_t *family, uint64_t family_len) {
    (void)host, (void)family, (void)family_len;
    if (!env || !len) return 0;
    jbyteArray a = bytes_of(text, len);
    if (!a) return 0;
    float w = (*env)->CallStaticFloatMethod(env, painter, measure, a, (jint)face, (jint)(size * 16 + 0.5f));
    (*env)->DeleteLocalRef(env, a);
    return w;
}

uint64_t blood_ui_font_metrics(uint64_t host, float size, uint64_t face, float *out, uint64_t n) {
    (void)host;
    if (!env || n < 4) return 0;
    jfloatArray a = (*env)->CallStaticObjectMethod(env, painter, metrics, (jint)face, (jint)(size * 16 + 0.5f));
    if (!a) return 0;
    (*env)->GetFloatArrayRegion(env, a, 0, 4, out);
    (*env)->DeleteLocalRef(env, a);
    return 4;
}

uint64_t blood_ui_font(uint64_t host, uint64_t face, const uint8_t *spec, uint64_t len, uint64_t weight) {
    (void)host, (void)face, (void)spec, (void)len, (void)weight;
    return 1; // Painter.java knows the faces by number.
}

uint64_t blood_ui_set_ime_cursor(uint64_t host, const void *cursor, uint64_t n) {
    (void)host, (void)cursor, (void)n;
    return 0; // The keyboard belongs to the system's own text fields.
}

// Copies the tables one after the other into a buffer that Java can read. A table's place is a
// multiple of 16.
struct Part { const void *at; uint64_t n; size_t size; };

static bool share(const struct Part *parts, int count, jint *where) {
    size_t total = 0;
    for (int i = 0; i < count; i++) total += (parts[i].n * parts[i].size + 15) & ~(size_t)15;
    if (total > shared_cap) {
        uint8_t *more = realloc(shared, total * 2);
        if (!more) return false;
        shared = more;
        shared_cap = total * 2;
    }
    size_t at = 0;
    for (int i = 0; i < count; i++) {
        size_t n = parts[i].n * parts[i].size;
        where[2 * i] = (jint)at;
        where[2 * i + 1] = (jint)parts[i].n;
        if (n) memcpy(shared + at, parts[i].at, n);
        at += (n + 15) & ~(size_t)15;
    }
    return true;
}

static void hand_over(jmethodID to, const struct Part *parts, int count) {
    jint where[16];
    if (!env || !share(parts, count, where)) return;
    jobject buf = (*env)->NewDirectByteBuffer(env, shared, (jlong)shared_cap);
    jintArray at = (*env)->NewIntArray(env, 2 * count);
    if (buf && at) {
        (*env)->SetIntArrayRegion(env, at, 0, 2 * count, where);
        (*env)->CallStaticVoidMethod(env, painter, to, buf, at);
    }
    (*env)->DeleteLocalRef(env, at);
    (*env)->DeleteLocalRef(env, buf);
}

uint64_t blood_ui_present_frame(uint64_t host, const void *quads, uint64_t quad_n, const void *tris, uint64_t tri_n, const void *icons, uint64_t icon_n,
                                const void *runs, uint64_t run_n, const uint8_t *text, uint64_t text_n, const void *strokes, uint64_t stroke_n,
                                const void *images, uint64_t image_n, const void *clips, uint64_t clip_n, uint64_t flags, uint64_t sidebar) {
    (void)host, (void)images, (void)image_n, (void)flags, (void)sidebar;
    struct Part parts[] = {{quads, quad_n, 80}, {tris, tri_n, 64}, {strokes, stroke_n, 64}, {icons, icon_n, 48}, {runs, run_n, 64}, {text, text_n, 1}, {clips, clip_n, 32}};
    hand_over(present, parts, 7);
    return 1;
}

uint64_t blood_ui_a11y_update(uint64_t host, const void *nodes, uint64_t node_n, const uint64_t *gone, uint64_t gone_n, const uint8_t *text, uint64_t text_n, uint64_t focus, uint64_t moved) {
    (void)host, (void)gone, (void)gone_n, (void)focus, (void)moved;
    struct Part parts[] = {{nodes, node_n, 64}, {text, text_n, 1}};
    hand_over(speak, parts, 2);
    return 1;
}

// ---- what Java calls

struct Bytes { jbyte *p; jsize n; };
static struct Bytes open_bytes(JNIEnv *e, jbyteArray a) {
    struct Bytes b = {NULL, 0};
    if (a) { b.n = (*e)->GetArrayLength(e, a); b.p = b.n ? (*e)->GetByteArrayElements(e, a, NULL) : NULL; if (!b.p) b.n = 0; }
    return b;
}
static void shut_bytes(JNIEnv *e, jbyteArray a, struct Bytes b) { if (b.p) (*e)->ReleaseByteArrayElements(e, a, b.p, JNI_ABORT); }

static jlong app_open(JNIEnv *e, jclass c, jbyteArray saved, jlong tz, jlong ms) {
    (void)c; env = e;
    struct Bytes b = open_bytes(e, saved);
    uint64_t h = t3m_open((const uint8_t *)b.p, (size_t)b.n, 1, tz, ms);
    shut_bytes(e, saved, b);
    return (jlong)h;
}
static void app_close(JNIEnv *e, jclass c, jlong h) { (void)c; env = e; t3m_close((uint64_t)h); }
static void app_size(JNIEnv *e, jclass c, jlong h, jfloat w, jfloat tall, jfloat top, jfloat right, jfloat bottom, jfloat left, jfloat keys, jboolean dark) {
    (void)c; env = e; t3m_size((uint64_t)h, w, tall, top, right, bottom, left, keys, dark);
}
static void app_input(JNIEnv *e, jclass c, jlong h, jint kind, jint a, jint b, jlong ns) { (void)c; env = e; t3m_input((uint64_t)h, (uint32_t)kind, a, b, (uint64_t)ns); }
static jint app_tell(JNIEnv *e, jclass c, jlong h, jint what, jlong n, jbyteArray a, jbyteArray b, jlong ns) {
    (void)c; env = e;
    struct Bytes x = open_bytes(e, a), y = open_bytes(e, b);
    uint32_t r = t3m_tell((uint64_t)h, (uint32_t)what, (uint64_t)n, (const uint8_t *)x.p, (size_t)x.n, (const uint8_t *)y.p, (size_t)y.n, (uint64_t)ns);
    shut_bytes(e, a, x);
    shut_bytes(e, b, y);
    return (jint)r;
}
static jint app_frame(JNIEnv *e, jclass c, jlong h, jboolean draw, jlong ns, jlong ms) { (void)c; env = e; return (jint)t3m_frame((uint64_t)h, draw ? 1 : 0, (uint64_t)ns, ms); }
static jlong app_next(JNIEnv *e, jclass c, jlong h) { (void)c; env = e; return (jlong)t3m_next((uint64_t)h); }
static jbyteArray app_take(JNIEnv *e, jclass c, jlong h) {
    (void)c; env = e;
    uint64_t n = t3m_take((uint64_t)h, NULL, 0);
    uint8_t *p = n ? malloc(n) : NULL;
    if (!p) return (*e)->NewByteArray(e, 0);
    n = t3m_take((uint64_t)h, p, n);
    jbyteArray a = bytes_of(p, n);
    free(p);
    return a;
}

// Blood 0.0.20 only exports what Blood itself exports, so JNI_OnLoad is in `src/android.blood`.
int32_t t3m_android_load(uint64_t v) {
    vm = (JavaVM *)(uintptr_t)v;
    JNIEnv *e;
    if ((*vm)->GetEnv(vm, (void **)&e, JNI_VERSION_1_6) != JNI_OK) return JNI_ERR;
    jclass p = (*e)->FindClass(e, "dev/bloodcode/phone/Painter"), n = (*e)->FindClass(e, "dev/bloodcode/phone/Native");
    if (!p || !n) return JNI_ERR;
    painter = (*e)->NewGlobalRef(e, p);
    measure = (*e)->GetStaticMethodID(e, p, "measure", "([BII)F");
    metrics = (*e)->GetStaticMethodID(e, p, "metrics", "(II)[F");
    present = (*e)->GetStaticMethodID(e, p, "present", "(Ljava/nio/ByteBuffer;[I)V");
    speak = (*e)->GetStaticMethodID(e, p, "speak", "(Ljava/nio/ByteBuffer;[I)V");
    if (!measure || !metrics || !present || !speak) return JNI_ERR;
    static const JNINativeMethod calls[] = {
        {"open", "([BJJ)J", (void *)app_open}, {"close", "(J)V", (void *)app_close}, {"size", "(JFFFFFFFZ)V", (void *)app_size},
        {"input", "(JIIIJ)V", (void *)app_input}, {"tell", "(JIJ[B[BJ)I", (void *)app_tell}, {"frame", "(JZJJ)I", (void *)app_frame},
        {"next", "(J)J", (void *)app_next}, {"take", "(J)[B", (void *)app_take},
    };
    return (*e)->RegisterNatives(e, n, calls, sizeof calls / sizeof *calls) == JNI_OK ? JNI_VERSION_1_6 : JNI_ERR;
}
#endif
