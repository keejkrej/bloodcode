"""Compares recorded official answers with ours. usage: compare.py RECORDED.jsonl DRIVER DB_FILE [INDEX]"""
import json, re, shutil, sqlite3, subprocess, sys, tempfile
from contextlib import closing
from pathlib import Path


def replay(rec, driver, database):
    asked = "".join(json.dumps({"method": r["method"], "input": r["input"]}) + "\n" for r in rec)
    with tempfile.TemporaryDirectory() as work:
        copy = Path(work) / "state.sqlite"
        shutil.copy(database, copy)
        # Drop the events of the shutdown that followed the recording.
        heads = [r["output"]["value"]["snapshotSequence"] for r in rec if r["method"] == "orchestration.getArchivedShellSnapshot"]
        if heads:
            with closing(sqlite3.connect(copy)) as db, db:
                db.execute("DELETE FROM orchestration_events WHERE sequence > ?", (max(heads),))
        got = subprocess.run([driver, copy], input=asked, capture_output=True, text=True)
    if got.returncode:
        sys.exit(f"driver exited with {got.returncode}: {got.stderr}")
    return got.stdout


def expected(record, actual):
    """Remove only capture metadata that the in-process driver cannot reproduce."""
    method, query, output = record["method"], record["input"], record["output"]
    if not isinstance(output, dict) or not isinstance(actual, dict):
        return output
    if method in ("orchestration.subscribeShell", "orchestration.subscribeThread"):
        # capture.mjs serializes the pending exit Promise as {}. The driver returns only the opening.
        if output.get("exit") == {} and "exit" not in actual:
            return {k: v for k, v in output.items() if k != "exit"}
    if method != "GET":
        return output
    # The driver returns HTTP status and body without the transport headers.
    result = {k: v for k, v in output.items() if k not in ("type", "etag") or k in actual}
    body, ours = output.get("body"), actual.get("body")
    if isinstance(body, dict) and isinstance(ours, dict):
        if query == "/api/orchestration/threads/missing" and output.get("status") == 404 and "traceId" in body and ours.get("traceId") == "trace":
            result["body"] = {**body, "traceId": "trace"}
        # The projects list is stamped at the time of each request.
        if query == "/api/projects" and all(re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z", str(b.get("updatedAt"))) for b in (body, ours)):
            result["body"] = {**body, "updatedAt": ours["updatedAt"]}
    return result


def diff(a, b, path=""):
    if isinstance(a, dict) and isinstance(b, dict):
        for k in sorted(set(a) | set(b)):
            if k not in a: yield f"{path}.{k}: only ours {json.dumps(b[k])[:90]}"
            elif k not in b: yield f"{path}.{k}: missing {json.dumps(a[k])[:90]}"
            else: yield from diff(a[k], b[k], f"{path}.{k}")
    elif isinstance(a, list) and isinstance(b, list):
        if len(a) != len(b): yield f"{path}: {len(a)} entries, ours {len(b)}"
        for i, (x, y) in enumerate(zip(a, b)): yield from diff(x, y, f"{path}[{i}]")
    elif a != b or isinstance(a, bool) != isinstance(b, bool):
        yield f"{path}: {json.dumps(a)[:90]} != {json.dumps(b)[:90]}"


def known_difference(record, want, got):
    case = record["method"], record["input"]
    if case == ("orchestration.subscribeThread", {"threadId": "missing"}):
        # The recording has no opening. Our driver immediately reports this specific failure.
        return want == {"items": []} and got == {"items": [], "error": "ReadError.NotFound { thread_id: missing }"}
    if case != ("orchestration.searchThreads", {"query": "shell command"}):
        return False

    # Only the order of tied matches can differ. Keep the entire match, including duplicates.
    def tied_matches(answer):
        if not isinstance(answer, dict) or not isinstance(answer.get("value"), dict):
            return None
        rows = answer["value"].get("matches")
        if not isinstance(rows, list) or answer != {"_tag": "Success", "value": {"matches": rows}}:
            return None
        if not all(isinstance(m, dict) and m.get("quality") == 1.25 and m.get("hits") == 1 for m in rows):
            return None
        return sorted(json.dumps(m, sort_keys=True) for m in rows)

    matches = tied_matches(want)
    return matches is not None and matches == tied_matches(got)


def compare(rec, stdout):
    lines = stdout.splitlines()
    if len(lines) != len(rec):
        problem = f"truncated before answer {len(lines)} ({rec[len(lines)]['method']})" if len(lines) < len(rec) else f"extra output at answer {len(rec)}"
        sys.exit(f"driver response count mismatch: expected {len(rec)}, received {len(lines)}; {problem}")
    bad = known = 0
    for i, r in enumerate(rec):
        try:
            actual = json.loads(lines[i])["output"]
        except (ValueError, KeyError, TypeError):
            sys.exit(f"invalid driver answer {i} ({r['method']}): expected a JSON object with an output field")
        want = expected(r, actual)
        d = list(diff(want, actual))
        if d:
            bad += 1
            accepted = known_difference(r, want, actual)
            known += accepted
            print(i, r["method"], json.dumps(r["input"])[:110], "(known difference)" if accepted else "(unexpected)")
            for line in list(dict.fromkeys(d))[:8]: print("    ", line)
    print(f"{len(rec) - bad} of {len(rec)} answers equal, {known} known differences, {bad - known} unexpected")
    return bad != known


if __name__ == "__main__":
    with open(sys.argv[1]) as recorded:
        rec = [json.loads(line) for line in recorded]
    if not rec:
        sys.exit("empty recording: no answers to compare")
    if len(sys.argv) > 4:
        rec = [rec[int(sys.argv[4])]]
    sys.exit(compare(rec, replay(rec, sys.argv[2], sys.argv[3])))
