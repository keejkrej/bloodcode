// Small tools that native_preview_win.c and native_voice_win.c share: text that grows, JSON, and
// objects that Windows calls back.
#pragma once
#ifndef COBJMACROS
#define COBJMACROS
#endif
#define WIN32_LEAN_AND_MEAN
#include <initguid.h>
#include <windows.h>
#include <objbase.h>
#include <oleauto.h>
#include <stdarg.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define MAYBE_UNUSED __attribute__((unused))

typedef struct Text { char *s; size_t n, cap; } Text;

MAYBE_UNUSED static void put(Text *t, const char *s, size_t n) {
    if (t->n + n + 1 > t->cap) {
        size_t cap = (t->n + n + 1) * 2;
        char *more = realloc(t->s, cap);
        if (!more) return;
        t->s = more;
        t->cap = cap;
    }
    memcpy(t->s + t->n, s, n);
    t->n += n;
    t->s[t->n] = 0;
}
MAYBE_UNUSED __attribute__((format(printf, 2, 3))) static void putf(Text *t, const char *form, ...) {
    char s[512];
    va_list list;
    va_start(list, form);
    int n = vsnprintf(s, sizeof s, form, list);
    va_end(list);
    if (n > 0) put(t, s, (size_t)n < sizeof s ? (size_t)n : sizeof s - 1);
}
MAYBE_UNUSED static void put_json(Text *t, const char *s) {
    put(t, "\"", 1);
    for (; s && *s; s++) {
        unsigned char c = (unsigned char)*s;
        if (c == '"' || c == '\\') { char e[2] = {'\\', (char)c}; put(t, e, 2); }
        else if (c < 0x20) putf(t, "\\u%04x", c);
        else put(t, s, 1);
    }
    put(t, "\"", 1);
}

MAYBE_UNUSED static char *copy(const char *s, size_t n) {
    char *out = malloc(n + 1);
    if (out) { memcpy(out, s, n); out[n] = 0; }
    return out;
}
// Both are to be freed.
MAYBE_UNUSED static wchar_t *wide(const char *s, size_t n) {
    int need = n ? MultiByteToWideChar(CP_UTF8, 0, s, (int)n, NULL, 0) : 0;
    wchar_t *out = malloc(((size_t)need + 1) * sizeof *out);
    if (!out) return NULL;
    if (need) MultiByteToWideChar(CP_UTF8, 0, s, (int)n, out, need);
    out[need] = 0;
    return out;
}
MAYBE_UNUSED static char *narrow(const wchar_t *s) {
    int need = s ? WideCharToMultiByte(CP_UTF8, 0, s, -1, NULL, 0, NULL, NULL) : 0;
    char *out = malloc(need ? (size_t)need : 1);
    if (!out) return NULL;
    if (need) WideCharToMultiByte(CP_UTF8, 0, s, -1, out, need, NULL, NULL); else out[0] = 0;
    return out;
}

// ---- reading JSON, which here only ever comes from the browser itself

MAYBE_UNUSED static const char *blank(const char *p) { while (*p == ' ' || *p == '\n' || *p == '\r' || *p == '\t') p++; return p; }
// Past the value that starts at `p`.
MAYBE_UNUSED static const char *past(const char *p) {
    int deep = 0;
    do {
        p = blank(p);
        if (*p == '"') { for (p++; *p && *p != '"'; p++) if (*p == '\\' && p[1]) p++; if (*p) p++; }
        else if (*p == '{' || *p == '[') { deep++; p++; continue; }
        else if (*p == '}' || *p == ']') { deep--; p++; }
        else if (*p == ',' || *p == ':') { p++; continue; }
        else while (*p && !strchr(",:]} \n\r\t", *p)) p++;
    } while (deep > 0 && *p);
    return p;
}
// The value at a path like "result.value", up to `*end`, or NULL.
MAYBE_UNUSED static const char *at(const char *json, const char *path, const char **end) {
    const char *p = json ? blank(json) : NULL;
    while (p && *path) {
        size_t n = strcspn(path, ".");
        if (*p != '{') return NULL;
        for (p = blank(p + 1);;) {
            if (*p != '"') return NULL;
            const char *key = p + 1, *over = past(p);
            p = blank(over);
            if (*p != ':') return NULL;
            p = blank(p + 1);
            if ((size_t)(over - key) == n + 1 && !memcmp(key, path, n)) break;
            p = blank(past(p));
            if (*p != ',') return NULL;
            p = blank(p + 1);
        }
        path += n;
        if (*path) path++;
    }
    if (p && end) *end = past(p);
    return p;
}
MAYBE_UNUSED static double number(const char *json, const char *path, double other) { const char *p = at(json, path, NULL); return p && (*p == '-' || (*p >= '0' && *p <= '9')) ? strtod(p, NULL) : other; }
// A string without its quotes, to be freed, or NULL for anything else.
MAYBE_UNUSED static char *unquoted(const char *p) {
    if (!p || *p != '"') return NULL;
    const char *end = past(p);
    char *out = malloc((size_t)(end - p) + 1), *o = out;
    if (!out) return NULL;
    for (p++; p < end - 1; p++) {
        if (*p != '\\') { *o++ = *p; continue; }
        p++;
        if (*p != 'u') { *o++ = *p == 'n' ? '\n' : *p == 't' ? '\t' : *p == 'r' ? '\r' : *p == 'b' ? '\b' : *p == 'f' ? '\f' : *p; continue; }
        wchar_t w[2];
        int n = 0;
        do {
            char hex[5] = {p[1], p[2], p[3], p[4], 0};
            w[n++] = (wchar_t)strtoul(hex, NULL, 16);
            p += 4;
        } while (n == 1 && w[0] >= 0xd800 && w[0] < 0xdc00 && end - p > 7 && p[1] == '\\' && p[2] == 'u' && (p += 2));
        // Never longer than the escape it came from.
        o += WideCharToMultiByte(CP_UTF8, 0, w, n, o, 6, NULL, NULL);
    }
    *o = 0;
    return out;
}
MAYBE_UNUSED static char *words(const char *json, const char *path) { return unquoted(at(json, path, NULL)); }

// ---- news for the app, each a piece of JSON

enum { MAX_NEWS = 256 };
typedef struct News { char *list[MAX_NEWS]; uint32_t n; } News;

// Takes the text over.
MAYBE_UNUSED static bool tell(News *news, Text t) {
    if (!t.s || news->n >= MAX_NEWS) { free(t.s); return false; }
    news->list[news->n++] = t.s;
    return true;
}
// Copies the next piece and returns its length, or 0. One longer than `cap` stays.
MAYBE_UNUSED static uint64_t take(News *news, uint8_t *out, uint64_t cap) {
    if (!news->n) return 0;
    char *next = news->list[0];
    size_t len = strlen(next);
    if (len > cap) return len;
    memcpy(out, next, len);
    free(next);
    memmove(news->list, news->list + 1, --news->n * sizeof *news->list);
    return len;
}
