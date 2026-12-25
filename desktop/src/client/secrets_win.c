// The sessions with other machines, sealed by Windows' Data Protection for this user on this computer,
// in one file of the Bloodcode home. As `secrets.m`, whose contract this is: the file is read once and
// kept in memory, and one that cannot be read is never written over. Windows asks nobody anything here,
// so there is no refusal to remember. Called from any thread.
#include <windows.h>
#include <dpapi.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

bool t3_shell_is_quiet(void);

enum { MAX_FILE = 1 << 22, MAX_KEPT = 1024 };
static const char MARK[8] = "BCSESS1";
static const char USE[] = "Bloodcode machine sessions";

struct one { uint8_t *id, *what; uint32_t id_len, len; };
static SRWLOCK gate = SRWLOCK_INIT;
static struct one held[MAX_KEPT];
static uint32_t count;
static bool known;
static wchar_t *home;

static void forget(uint32_t i) {
    SecureZeroMemory(held[i].what, held[i].len);
    free(held[i].what);
    free(held[i].id);
    held[i] = held[--count];
}

static wchar_t *path_of(const uint8_t *store, uint64_t len) {
    static const wchar_t NAME[] = L"\\native-client-sessions.sealed";
    if (len == 0 || len > 32000) return NULL;
    wchar_t *out = calloc((size_t)len + sizeof NAME / sizeof *NAME, sizeof *out);
    int n = out ? MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, (const char *)store, (int)len, out, (int)len) : 0;
    if (n <= 0) { free(out); return NULL; }
    for (int i = 0; i < n; i++) if (out[i] == L'/') out[i] = L'\\';
    wcscpy(out + n, NAME);
    return out;
}

static bool add(const uint8_t *id, uint32_t id_len, const uint8_t *what, uint32_t len) {
    if (count == MAX_KEPT) return false;
    struct one n = { malloc(id_len + 1), malloc(len + 1), id_len, len };
    if (!n.id || !n.what) { free(n.id); free(n.what); return false; }
    memcpy(n.id, id, id_len);
    memcpy(n.what, what, len);
    held[count++] = n;
    return true;
}

static int find(const uint8_t *id, uint64_t len) {
    for (uint32_t i = 0; i < count; i++) if (held[i].id_len == len && memcmp(held[i].id, id, len) == 0) return (int)i;
    return -1;
}

// The mark, and then each id and its session with their lengths before them.
static bool parse(const uint8_t *at, uint32_t size) {
    if (size < sizeof MARK || memcmp(at, MARK, sizeof MARK)) return false;
    uint32_t i = sizeof MARK;
    while (i < size) {
        uint32_t n[2];
        if (size - i < sizeof n) return false;
        memcpy(n, at + i, sizeof n);
        i += sizeof n;
        if (n[0] == 0 || n[1] == 0 || n[0] > size - i || n[1] > size - i - n[0] || find(at + i, n[0]) >= 0) return false;
        if (!add(at + i, n[0], at + i + n[0], n[1])) return false;
        i += n[0] + n[1];
    }
    return true;
}

static DWORD read_file(const wchar_t *path, uint8_t **out, DWORD *size) {
    // A link in its place is opened as itself, and then is no file of ours.
    HANDLE f = CreateFileW(path, GENERIC_READ, FILE_SHARE_READ, NULL, OPEN_EXISTING, FILE_FLAG_OPEN_REPARSE_POINT, NULL);
    if (f == INVALID_HANDLE_VALUE) return GetLastError();
    BY_HANDLE_FILE_INFORMATION about;
    DWORD st = ERROR_INVALID_DATA, got = 0;
    if (GetFileInformationByHandle(f, &about) && !(about.dwFileAttributes & (FILE_ATTRIBUTE_REPARSE_POINT | FILE_ATTRIBUTE_DIRECTORY)) && about.nNumberOfLinks == 1 && about.nFileSizeHigh == 0 && about.nFileSizeLow <= MAX_FILE) {
        *size = about.nFileSizeLow;
        *out = malloc(*size + 1);
        if (*out) st = ReadFile(f, *out, *size, &got, NULL) && got == *size ? 0 : ERROR_READ_FAULT;
    }
    CloseHandle(f);
    if (st) { free(*out); *out = NULL; }
    return st;
}

static DWORD open_store(const uint8_t *store, uint64_t len) {
    // A window check must never reach the user's sessions, whatever asked for it.
    if (t3_shell_is_quiet()) return ERROR_ACCESS_DENIED;
    wchar_t *path = path_of(store, len);
    if (!path) return ERROR_INVALID_PARAMETER;
    if (!home || wcscmp(home, path)) {
        while (count) forget(count - 1);
        free(home);
        home = path;
        known = false;
    } else free(path);
    if (known) return 0;
    uint8_t *raw = NULL;
    DWORD size = 0, st = read_file(home, &raw, &size);
    if (st == ERROR_FILE_NOT_FOUND || st == ERROR_PATH_NOT_FOUND) { known = true; return 0; }
    if (st) return st;
    DATA_BLOB sealed = { size, raw }, use = { sizeof USE, (BYTE *)USE }, open = { 0 };
    if (!CryptUnprotectData(&sealed, NULL, &use, NULL, NULL, CRYPTPROTECT_UI_FORBIDDEN, &open)) st = GetLastError();
    else if (!parse(open.pbData, open.cbData)) st = ERROR_INVALID_DATA;
    free(raw);
    if (open.pbData) { SecureZeroMemory(open.pbData, open.cbData); LocalFree(open.pbData); }
    if (st) while (count) forget(count - 1);
    known = st == 0;
    return st;
}

static DWORD write_file(const DATA_BLOB *what) {
    size_t n = wcslen(home);
    wchar_t *next = calloc(n + 5, sizeof *next);
    if (!next) return ERROR_OUTOFMEMORY;
    wcscpy(next, home);
    wcscpy(next + n, L".new");
    DeleteFileW(next);
    HANDLE f = CreateFileW(next, GENERIC_WRITE, 0, NULL, CREATE_NEW, FILE_ATTRIBUTE_NORMAL, NULL);
    DWORD st = f == INVALID_HANDLE_VALUE ? GetLastError() : 0, put = 0;
    if (!st) {
        if (!WriteFile(f, what->pbData, what->cbData, &put, NULL) || put != what->cbData || !FlushFileBuffers(f)) st = ERROR_WRITE_FAULT;
        CloseHandle(f);
        if (!st && !MoveFileExW(next, home, MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH)) st = GetLastError();
        if (st) DeleteFileW(next);
    }
    free(next);
    return st;
}

static DWORD keep(void) {
    if (count == 0) return DeleteFileW(home) || GetLastError() == ERROR_FILE_NOT_FOUND ? 0 : GetLastError();
    size_t size = sizeof MARK;
    for (uint32_t i = 0; i < count; i++) size += 8 + (size_t)held[i].id_len + held[i].len;
    if (size > MAX_FILE / 2) return ERROR_FILE_TOO_LARGE;
    uint8_t *all = malloc(size), *at = all;
    if (!all) return ERROR_OUTOFMEMORY;
    memcpy(at, MARK, sizeof MARK);
    at += sizeof MARK;
    for (uint32_t i = 0; i < count; i++) {
        memcpy(at, &held[i].id_len, 4);
        memcpy(at + 4, &held[i].len, 4);
        memcpy(at + 8, held[i].id, held[i].id_len);
        memcpy(at + 8 + held[i].id_len, held[i].what, held[i].len);
        at += 8 + held[i].id_len + held[i].len;
    }
    DATA_BLOB plain = { (DWORD)size, all }, use = { sizeof USE, (BYTE *)USE }, sealed = { 0 };
    DWORD st = CryptProtectData(&plain, L"Bloodcode machine sessions", &use, NULL, NULL, CRYPTPROTECT_UI_FORBIDDEN, &sealed) ? 0 : GetLastError();
    SecureZeroMemory(all, size);
    free(all);
    if (!st) st = write_file(&sealed);
    LocalFree(sealed.pbData);
    return st;
}

// A negative number for Windows' error. DPAPI's own, such as NTE_BAD_KEY_STATE, are negative already.
static int32_t told(DWORD st) { return st & 0x80000000 ? (int32_t)st : -(int32_t)st; }

// The length of the session with machine `id`, 0 when there is none, or Windows' error as a negative number.
int64_t t3_shell_secret_read(const uint8_t *store, uint64_t store_len, const uint8_t *id, uint64_t id_len, int32_t ask_again, uint8_t *out, uint64_t cap) {
    (void)ask_again;
    AcquireSRWLockExclusive(&gate);
    int64_t n = told(open_store(store, store_len));
    int i = n == 0 ? find(id, id_len) : -1;
    if (i >= 0 && held[i].len > cap) n = -ERROR_INSUFFICIENT_BUFFER;
    else if (i >= 0) { memcpy(out, held[i].what, held[i].len); n = held[i].len; }
    ReleaseSRWLockExclusive(&gate);
    return n;
}

// Keeps `secret`, or forgets the machine when it is empty. 0, or Windows' error as a negative number.
int32_t t3_shell_secret_write(const uint8_t *store, uint64_t store_len, const uint8_t *id, uint64_t id_len, int32_t ask_again, const uint8_t *secret, uint64_t size) {
    (void)ask_again;
    if (id_len == 0 || id_len > 4096 || size > MAX_FILE / 4) return -ERROR_INVALID_PARAMETER;
    AcquireSRWLockExclusive(&gate);
    DWORD st = open_store(store, store_len);
    int i = st ? -1 : find(id, id_len);
    bool same = i >= 0 ? held[i].len == size && memcmp(held[i].what, secret, size) == 0 : size == 0;
    if (!st && !same) {
        if (i >= 0) forget((uint32_t)i);
        if (size > 0 && !add(id, (uint32_t)id_len, secret, (uint32_t)size)) st = ERROR_OUTOFMEMORY;
        if (!st) st = keep();
        // What could not be written down is not taken for kept: the file is read again.
        if (st) known = false;
        if (st) while (count) forget(count - 1);
    }
    ReleaseSRWLockExclusive(&gate);
    return told(st);
}
