// Checks `secrets_win.c` on Windows, with files in a folder of its own that is given as the argument:
//
//     clang -std=c23 -Wall -Wextra -DUNICODE -D_UNICODE desktop/src/client/secrets_win_check.c -o check.exe -lcrypt32 && check.exe FOLDER
#include "secrets_win.c"
#include <stdio.h>

static bool quiet;
bool t3_shell_is_quiet(void) { return quiet; }

static int failed;
static void check(const char *what, bool ok) { if (!ok) failed++; printf("%s %s\n", ok ? "ok  " : "FAIL", what); }
#define S(s) (const uint8_t *)(s), strlen(s)
static char got[64];
static int64_t load(const char *store, const char *id) { memset(got, 0, sizeof got); return t3_shell_secret_read(S(store), S(id), 0, (uint8_t *)got, sizeof got - 1); }
static int32_t save(const char *store, const char *id, const char *what) { return t3_shell_secret_write(S(store), S(id), 0, S(what)); }
// As a new start of the app.
static void restart(void) { while (count) forget(count - 1); known = false; }

static size_t file(const char *path, char *out, size_t cap) {
    FILE *f = fopen(path, "rb");
    if (!f) return 0;
    size_t n = fread(out, 1, cap, f);
    fclose(f);
    return n;
}

int main(int n, char **args) {
    if (n != 2) return 2;
    char a[512], b[512], path[600], raw[8192], after[8192];
    snprintf(a, sizeof a, "%s\\a", args[1]);
    snprintf(b, sizeof b, "%s\\b", args[1]);
    snprintf(path, sizeof path, "%s\\native-client-sessions.sealed", a);
    CreateDirectoryA(a, NULL);
    CreateDirectoryA(b, NULL);
    check("nothing is there at first", load(a, "env-1") == 0);
    check("a session is kept", save(a, "env-1", "secret-token-1") == 0 && save(a, "env-2", "two") == 0);
    restart();
    check("and read after a restart", load(a, "env-1") == 14 && !strcmp(got, "secret-token-1") && load(a, "env-2") == 3);
    size_t size = file(path, raw, sizeof raw);
    bool plain = size == 0;
    for (size_t i = 0; i + 12 <= size; i++) if (!memcmp(raw + i, "secret-token", 12) || !memcmp(raw + i, "env-1", 5)) plain = true;
    check("the file does not show it", !plain);
    check("another home has its own", load(b, "env-1") == 0 && save(b, "env-1", "other") == 0 && load(a, "env-1") == 14 && load(b, "env-1") == 5);
    check("a session too long for its reader is no session", save(a, "env-3", "0123456789012345678901234567890123456789012345678901234567890123456789") == 0 && load(a, "env-3") < 0 && save(a, "env-3", "") == 0);
    size = file(path, raw, sizeof raw);
    check("the same session is not written again", save(a, "env-1", "secret-token-1") == 0 && file(path, after, sizeof after) == size && !memcmp(raw, after, size));
    check("one is forgotten alone", save(a, "env-1", "") == 0 && load(a, "env-1") == 0 && load(a, "env-2") == 3);
    FILE *f = fopen(path, "wb");
    fwrite("broken", 1, 6, f);
    fclose(f);
    restart();
    check("a damaged file is an error and stays as it is", load(a, "env-2") < 0 && save(a, "env-9", "x") < 0 && file(path, after, sizeof after) == 6);
    DeleteFileA(path);
    check("and once it is gone sessions are kept again", load(a, "env-2") == 0 && save(a, "env-2", "two") == 0);
    check("the last one forgotten takes the file with it", save(a, "env-2", "") == 0 && GetFileAttributesA(path) == INVALID_FILE_ATTRIBUTES);
    quiet = true;
    check("a window check gets nothing", load(b, "env-1") < 0 && save(b, "env-1", "x") < 0);
    return failed != 0;
}
