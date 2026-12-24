// Flat C surface over sqlite3 for sqlite.Raw. Handles travel as integers; 0 means failure.
#include <sqlite3.h>
#include <stdint.h>
#include <string.h>

#define DB(h) ((sqlite3 *)(uintptr_t)(h))
#define ST(h) ((sqlite3_stmt *)(uintptr_t)(h))

uint64_t t3db_open(const uint8_t *path, size_t n, int32_t readonly) {
    char buf[4096];
    if (n >= sizeof buf) return 0;
    memcpy(buf, path, n);
    buf[n] = 0;
    sqlite3 *db = NULL;
    int flags = SQLITE_OPEN_FULLMUTEX |
                (readonly ? SQLITE_OPEN_READONLY : SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE);
    if (sqlite3_open_v2(buf, &db, flags, NULL) != SQLITE_OK) {
        sqlite3_close_v2(db);
        return 0;
    }
    sqlite3_busy_timeout(db, 5000);
    return (uint64_t)(uintptr_t)db;
}
void t3db_close(uint64_t db) { sqlite3_close_v2(DB(db)); }

// Copies the last error message; returns its full length.
uint64_t t3db_error(uint64_t db, uint8_t *out, size_t cap) {
    const char *m = sqlite3_errmsg(DB(db));
    size_t n = strlen(m);
    memcpy(out, m, n < cap ? n : cap);
    return n;
}

// Prepares the first statement of sql and reports how many bytes it used.
uint64_t t3db_prepare(uint64_t db, const uint8_t *sql, size_t n, uint64_t *used, int32_t *rc) {
    sqlite3_stmt *st = NULL;
    const char *tail = (const char *)sql;
    *rc = sqlite3_prepare_v2(DB(db), (const char *)sql, (int)n, &st, &tail);
    *used = (uint64_t)(tail - (const char *)sql);
    return (uint64_t)(uintptr_t)st;
}
int32_t t3db_bind_text(uint64_t st, int32_t i, const uint8_t *p, size_t n) {
    return sqlite3_bind_text64(ST(st), i, n ? (const char *)p : "", n, SQLITE_TRANSIENT, SQLITE_UTF8);
}
int32_t t3db_bind_int(uint64_t st, int32_t i, int64_t v) { return sqlite3_bind_int64(ST(st), i, v); }
int32_t t3db_bind_real(uint64_t st, int32_t i, double v) { return sqlite3_bind_double(ST(st), i, v); }
int32_t t3db_bind_null(uint64_t st, int32_t i) { return sqlite3_bind_null(ST(st), i); }
int32_t t3db_step(uint64_t st) { return sqlite3_step(ST(st)); }
void t3db_finalize(uint64_t st) { sqlite3_finalize(ST(st)); }
int32_t t3db_cols(uint64_t st) { return sqlite3_column_count(ST(st)); }
int32_t t3db_type(uint64_t st, int32_t c) { return sqlite3_column_type(ST(st), c); }
int64_t t3db_int(uint64_t st, int32_t c) { return sqlite3_column_int64(ST(st), c); }
double t3db_real(uint64_t st, int32_t c) { return sqlite3_column_double(ST(st), c); }
uint64_t t3db_bytes(uint64_t st, int32_t c) { return (uint64_t)sqlite3_column_bytes(ST(st), c); }
void t3db_copy(uint64_t st, int32_t c, uint8_t *out, size_t cap) {
    const void *p = sqlite3_column_blob(ST(st), c);
    size_t n = (size_t)sqlite3_column_bytes(ST(st), c);
    if (p) memcpy(out, p, n < cap ? n : cap);
}
int64_t t3db_changes(uint64_t db) { return sqlite3_changes64(DB(db)); }
int64_t t3db_last_rowid(uint64_t db) { return sqlite3_last_insert_rowid(DB(db)); }

// Copies every page of db, as its connection sees it, into a new file at path. Returns SQLite's code.
int32_t t3db_backup(uint64_t db, const uint8_t *path, size_t n) {
    char buf[4096];
    if (n >= sizeof buf) return SQLITE_CANTOPEN;
    memcpy(buf, path, n);
    buf[n] = 0;
    sqlite3 *copy = NULL;
    int rc = sqlite3_open_v2(buf, &copy, SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE, NULL);
    if (rc == SQLITE_OK) {
        sqlite3_backup *b = sqlite3_backup_init(copy, "main", DB(db), "main");
        if (b) {
            sqlite3_backup_step(b, -1);
            sqlite3_backup_finish(b);
        }
        rc = sqlite3_errcode(copy);
    }
    sqlite3_close_v2(copy);
    return rc;
}
