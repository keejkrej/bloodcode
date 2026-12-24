"""Compares two records of queue.mjs, command by command. usage: compare-queue.py OFFICIAL.json[.gz] OURS.json [TRIMMED.json.gz]
With a third name it also writes the first record there without what is not compared and without local paths.
Differences that come from the provider or from how fast it is are named and not counted."""
import gzip, json, re, sys

a, b = (json.loads((gzip.open if p.endswith(".gz") else open)(p, "rt").read().replace("/private/", "/")) for p in sys.argv[1:3])
TIME = re.compile(r"20\d\d-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z")

def norm(value):
    if isinstance(value, dict): return {k: norm(v) for k, v in value.items() if k != "sequence"}
    if isinstance(value, list): return [norm(v) for v in value]
    if isinstance(value, str):
        if value[:1] in "{[" and value[-1:] in "}]":
            try: return norm(json.loads(value))
            except ValueError: pass
        value = re.sub(r"(provider-session:[^ ]*):[0-9a-f-]{36}", r"\1:U", value)
        value = value.replace(a["root"], "/work").replace(b["root"], "/work")
        value = re.sub(r"runtime-request:provider:.*", "REQUEST", value)
        return TIME.sub("T", value)
    return value

def diff(x, y, path=""):
    if isinstance(x, dict) and isinstance(y, dict):
        for k in sorted(set(x) | set(y)):
            if k not in x: yield f"{path}.{k}: only ours {json.dumps(y[k])[:160]}"
            elif k not in y: yield f"{path}.{k}: missing {json.dumps(x[k])[:160]}"
            else: yield from diff(x[k], y[k], f"{path}.{k}")
    elif isinstance(x, list) and isinstance(y, list):
        if len(x) != len(y): yield f"{path}: {len(x)} entries, ours {len(y)}"
        for p, q in zip(x, y): yield from diff(p, q, path + "[]")
    elif x != y: yield f"{path}: {json.dumps(x)[:200]} != {json.dumps(y)[:200]}"

# What only a provider can say, and what depends on how far the turn was.
KNOWN = [
    (r"\.payload_json\.(nativeThreadRef|nativeMetadata|contextUsage|goal|nativeTurnRef|nativeThreadId|pendingBackgroundTasks|orchestrationThreadId)", "the provider's own data"),
    (r"(q-promote-b|deferred-steer).*turn-item\.updated.*\.(status|completedAt):", "the official Claude session confirms a steer, ours counts it as taken"),
    (r"q-(promote-b|stop) turn-item\.updated.*\.ordinal:", "how many items the agent had written"),
    (r"^(q-archive events|q-archive effects|q-archive provider-session)", "a session that ends with its thread is noted at once, not a moment later"),
    (r"^output (after|last live frame|of the item)", "what the agent's shell did with the command"),
]
skipped, failed = {}, 0
def report(name, x, y):
    global failed
    lines = []
    for d in diff(norm(x), norm(y)):
        why = next((w for pattern, w in KNOWN if re.search(pattern, name + d)), None)
        if why: skipped[why] = skipped.get(why, 0) + 1
        else: lines.append(d)
    if lines:
        failed += 1
        print(name, *("\n     " + l for l in lines[:8]))

names = [n for n, _ in a["answers"]]
commands = [n for n in names if n != "accept"] + sorted({e["command_id"] for r in (a, b) for e in r["events"] if "deferred-steer" in (e["command_id"] or "")})
for name in names: report(f"{name} answer", dict(a["answers"]).get(name), dict(b["answers"]).get(name))
for name in commands:
    for table, label in (("events", "event_type"), ("receipts", "command_type"), ("effects", "effect_type")):
        x, y = ([r for r in side[table] if r["command_id"] == name] for side in (a, b))
        if [r[label] for r in x] != [r[label] for r in y]:
            why = next((w for pattern, w in KNOWN if re.search(pattern, f"{name} {table}")), None)
            if why:
                skipped[why] = skipped.get(why, 0) + 1
                continue
            failed += 1
            print(f"{name} {table}:\n     {[r[label] for r in x]}\n     ours {[r[label] for r in y]}")
            continue
        for p, q in zip(x, y): report(f"{name} {p[label]}", p, q)
for key in ("unknown", "notCommand", "missing", "before", "after", "afterExit", "liveExit"): report(f"output {key}", a["outputs"][key], b["outputs"][key])
report("output last live frame", a["outputs"]["live"][-1:], b["outputs"]["live"][-1:])
report("output of the item", a["outputs"]["item"]["item"].get("output"), b["outputs"]["item"]["item"].get("output"))
print(f"{len(commands)} commands and 9 parts of the output compared, {failed} differ")
for side, r in (("official", a), ("ours", b)): print(f"  {side}: {len(r['outputs']['live'])} live frames, kinds {sorted({f['kind'] for f in r['outputs']['live']})}")
for why, n in skipped.items(): print(f"  not counted, {n}: {why}")
if len(sys.argv) > 3:
    kept = {k: [r for r in a[k] if r["command_id"] in commands] for k in ("events", "receipts", "effects")}
    outputs = a["outputs"] | {"live": a["outputs"]["live"][:1] + a["outputs"]["live"][-1:]}
    text = json.dumps({"root": a["root"], "answers": a["answers"], "outputs": outputs} | kept).replace(a["root"], "/work")
    text = re.sub(r"/(?:Users|Volumes|private|tmp)/[^\s\"\\]*", "/local", text)
    with open(sys.argv[3], "wb") as f: gzip.GzipFile(filename="", fileobj=f, mode="wb", mtime=0).write(text.encode())
sys.exit(failed > 0)
