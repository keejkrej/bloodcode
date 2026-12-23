"""Makes a committable fixture from a recorded test home: no auth rows, no local paths, no agent reasoning.
usage: sanitize.py DB_FILE READS.jsonl WORK_DIR OUT_DIR"""
import gzip, json, re, shutil, sqlite3, sys

source, reads, work, out = sys.argv[1:]
copy = out + "/reads.sqlite"
shutil.copy(source, copy)
db = sqlite3.connect(copy)
for (name,) in db.execute("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'auth_%'").fetchall():
    db.execute(f'DELETE FROM "{name}"')

swaps = {work: "/work"}
said = [json.loads(r[0]) for r in db.execute(
    "SELECT payload_json FROM orchestration_v2_projection_turn_items WHERE type IN ('reasoning', 'assistant_message')")]
said += [json.loads(r[0]) for r in db.execute(
    "SELECT payload_json FROM orchestration_events WHERE event_type IN ('turn-item.updated', 'message.updated')")]
for item in said:
    text = item.get("text", "")
    if item.get("type") == "reasoning" or "CLAUDE.md" in text:
        swaps[text] = "Thinking about the request."
order = sorted((k for k in swaps if k), key=len, reverse=True)

def clean(text):
    for k in order:
        for form in {k, json.dumps(k)[1:-1], json.dumps(k, ensure_ascii=False)[1:-1]}:
            text = text.replace(form, swaps[k])
    text = re.sub(r"(-rw-r--r--@? 1 )\S+(\s+)\S+", r"\1user\2staff", text)
    return re.sub(r"/(?:Users|Volumes|private)/[^\s\"\\'`:,)]*", "/local", text)

tables = [r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type = 'table' AND sql NOT LIKE '%VIRTUAL%' AND name NOT LIKE '%_search_%'")]
triggers = db.execute("SELECT name, sql FROM sqlite_master WHERE type = 'trigger'").fetchall()
for name, _ in triggers: db.execute(f'DROP TRIGGER "{name}"')
for table in tables:
    for column in [r[1] for r in db.execute(f'PRAGMA table_info("{table}")') if r[2].upper() == "TEXT"]:
        for (value,) in db.execute(f'SELECT DISTINCT "{column}" FROM "{table}" WHERE "{column}" IS NOT NULL').fetchall():
            if isinstance(value, str) and clean(value) != value:
                db.execute(f'UPDATE "{table}" SET "{column}" = ? WHERE "{column}" = ?', (clean(value), value))
for _, sql in triggers: db.execute(sql)
db.commit()
db.execute("PRAGMA journal_mode = DELETE")
db.execute("VACUUM")
db.close()
with open(copy, "rb") as f: gzip.GzipFile(out + "/reads.sqlite.gz", "wb", mtime=0).write(f.read())
gzip.GzipFile(out + "/reads.jsonl.gz", "wb", mtime=0).write(clean(open(reads).read()).encode())
