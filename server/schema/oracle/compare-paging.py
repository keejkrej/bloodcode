"""Compares two outputs of paging.mjs. usage: compare-paging.py OFFICIAL.json OURS.json"""
import json, sys

theirs, ours = (json.load(open(p)) for p in sys.argv[1:3])


def differ(a, b, at=""):
    if type(a) is not type(b): return [f"{at}: {str(a)[:90]} / {str(b)[:90]}"]
    if isinstance(a, dict):
        out = []
        for k in sorted(a.keys() | b.keys()):
            if k not in a or k not in b: out.append(f"{at}.{k}: only {'theirs' if k in a else 'ours'} {str(a.get(k, b.get(k)))[:90]}")
            else: out += differ(a[k], b[k], f"{at}.{k}")
        return out
    if isinstance(a, list):
        if len(a) != len(b): return [f"{at}: {len(a)} / {len(b)} entries"]
        return [d for i, (x, y) in enumerate(zip(a, b)) for d in differ(x, y, f"{at}[{i}]")]
    return [] if a == b else [f"{at}: {str(a)[:90]} / {str(b)[:90]}"]


wrong = 0
for name in sorted(theirs.keys() | ours.keys()):
    found = differ(theirs.get(name), ours.get(name))
    if not found: continue
    wrong += 1
    print(f"{name}: {len(found)}")
    for line in found[:4]: print("   ", line)
print(f"{len(theirs)} answers, {wrong} differ")
sys.exit(1 if wrong else 0)
