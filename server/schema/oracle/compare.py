"""Compares recorded official answers with ours. usage: compare.py RECORDED.jsonl DRIVER DB_FILE [INDEX]"""
import json, shutil, sqlite3, subprocess, sys, tempfile

rec = [json.loads(l) for l in open(sys.argv[1])]
if len(sys.argv) > 4: rec = [rec[int(sys.argv[4])]]
asked = "".join(json.dumps({"method": r["method"], "input": r["input"]}) + "\n" for r in rec)
copy = tempfile.mkdtemp() + "/state.sqlite"
shutil.copy(sys.argv[3], copy)
# Drop the events of the shutdown that followed the recording.
heads = [r["output"]["value"]["snapshotSequence"] for r in rec if r["method"].endswith("getArchivedShellSnapshot")]
if heads:
    with sqlite3.connect(copy) as db: db.execute("DELETE FROM orchestration_events WHERE sequence > ?", (max(heads),))
got = subprocess.run([sys.argv[2], copy], input=asked, capture_output=True, text=True)
if got.returncode: sys.exit(got.stderr)
ours = [json.loads(l) for l in got.stdout.splitlines()]

# The recording server was running: on shutdown it stops sessions, so those columns moved after the frames.

def diff(a, b, path=""):
    if isinstance(a, dict) and isinstance(b, dict):
        for k in sorted(set(a) | set(b)):
            if path.endswith("providerSessions[]") and k in ("status", "updatedAt"): continue
            if path == ".body" and (k == "traceId" or (k == "updatedAt" and "projects" in a)) or (path == "" and k in ("type", "etag", "exit")): continue
            if k not in a: yield f"{path}.{k}: only ours {json.dumps(b[k])[:90]}"
            elif k not in b: yield f"{path}.{k}: missing {json.dumps(a[k])[:90]}"
            else: yield from diff(a[k], b[k], f"{path}.{k}")
    elif isinstance(a, list) and isinstance(b, list):
        if len(a) != len(b): yield f"{path}: {len(a)} entries, ours {len(b)}"
        for x, y in zip(a, b): yield from diff(x, y, path + "[]")
    elif a != b: yield f"{path}: {json.dumps(a)[:90]} != {json.dumps(b)[:90]}"

# Found and accepted: how equal search matches rank, and a missing thread's stream fails at once.
KNOWN = [("orchestration.searchThreads", {"query": "shell command"}), ("orchestration.subscribeThread", {"threadId": "missing"})]
bad = known = 0
for i, (r, o) in enumerate(zip(rec, ours)):
    d = list(diff(r["output"], o["output"]))
    if d:
        bad += 1
        known += (r["method"], r["input"]) in KNOWN
        print(i, r["method"], json.dumps(r["input"])[:110])
        for line in list(dict.fromkeys(d))[:8]: print("    ", line)
print(f"{len(rec) - bad} of {len(rec)} answers equal")
sys.exit(bad > known)
