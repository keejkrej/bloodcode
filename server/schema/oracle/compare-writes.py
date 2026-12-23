"""Compares what two servers stored for the same commands.
usage: compare-writes.py OFFICIAL.jsonl OFFICIAL.sqlite OURS.jsonl OURS.sqlite [LAST_SEQUENCE [COMMAND_PREFIX]]
Exits with 1 when anything differs."""
import json, re, sqlite3, sys

rec_a, db_a, rec_b, db_b = sys.argv[1:5]
last = int(sys.argv[5]) if len(sys.argv) > 5 else 1 << 60
prefix = sys.argv[6] if len(sys.argv) > 6 else ""
failed = False
TIME = re.compile(r"20(?!99|20)\d\d-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z")

def norm(value, key=""):
    if isinstance(value, dict): return {k: norm(v, k) for k, v in value.items()}
    if isinstance(value, list): return [norm(v) for v in value]
    if isinstance(value, str):
        if value[:1] in "{[":
            try: return norm(json.loads(value))
            except ValueError: pass
        value = re.sub(r"(provider-session:[^ ]*):[0-9a-f-]{36}", r"\1:U", value)
        value = re.sub(r'/[^" ]*/(?=[a-z]-p\d)', "W/", value)
        return TIME.sub("T", value) if value != "2026-12-01T00:00:00.000Z" else value
    if isinstance(value, int) and value > 1_700_000_000_000: return "T"
    return value

def table(path, sql):
    db = sqlite3.connect(path); db.row_factory = sqlite3.Row
    return [norm(dict(r)) for r in db.execute(sql, {"last": last, "mine": prefix + "%"})]

def diff(a, b, path=""):
    if isinstance(a, dict) and isinstance(b, dict):
        for k in sorted(set(a) | set(b)):
            if k not in a: yield f"{path}.{k}: only ours {json.dumps(b[k])[:120]}"
            elif k not in b: yield f"{path}.{k}: missing {json.dumps(a[k])[:120]}"
            else: yield from diff(a[k], b[k], f"{path}.{k}")
    elif isinstance(a, list) and isinstance(b, list):
        if len(a) != len(b): yield f"{path}: {len(a)} entries, ours {len(b)}"
        for x, y in zip(a, b): yield from diff(x, y, path + "[]")
    elif a != b: yield f"{path}: {json.dumps(a)[:160]} != {json.dumps(b)[:160]}"

def report(name, a, b):
    global failed
    bad = [(i, d) for i, (x, y) in enumerate(zip(a, b)) if (d := list(diff(x, y)))]
    print(f"{name}: {len(a)} official, {len(b)} ours, {len(bad)} differ")
    failed = failed or bool(bad) or len(a) != len(b)
    if len(a) != len(b): print("    the numbers differ")
    for i, d in bad[:12]:
        label = a[i].get("command_id") or a[i].get("event_type") or a[i].get("name") or i
        print("   ", i, label, *("\n       " + line for line in d[:6]))

lines = lambda p: [norm(json.loads(l)) for l in open(p)]
report("answers", lines(rec_a), lines(rec_b))
own = "(SELECT command_id FROM orchestration_events WHERE sequence <= :last UNION SELECT command_id FROM orchestration_command_receipts WHERE status = 'rejected' AND command_id LIKE :mine)"
queries = {
    "events": "SELECT sequence, aggregate_kind, stream_id, stream_version, event_type, command_id, causation_event_id, correlation_id, actor_kind, payload_json, metadata_json, application_event_version FROM orchestration_events WHERE sequence <= :last ORDER BY sequence",
    "receipts": f"SELECT command_id, aggregate_kind, aggregate_id, result_sequence, status, error, command_type FROM orchestration_command_receipts WHERE command_id IN {own} ORDER BY command_id",
    "effects": f"SELECT effect_id, command_id, thread_id, effect_type, payload_json, status FROM orchestration_v2_effect_outbox WHERE command_id IN {own} ORDER BY effect_id",
    "projects": "SELECT * FROM projection_projects ORDER BY project_id",
}
if last == 1 << 60: queries["threads"] = "SELECT * FROM orchestration_v2_projection_threads ORDER BY thread_id"
for name, sql in queries.items(): report(name, table(db_a, sql), table(db_b, sql))
sys.exit(failed)
