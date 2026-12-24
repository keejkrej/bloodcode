import { spawnSync } from "node:child_process";

// Discover the server's descendants by number alone. Only ask for arguments of
// that tree, and verify its ancestry again before accepting the observation.
// Neither ps diagnostics nor the sampled arguments should get into test output.
export function observeArguments(server, good, stub, secrets, run = spawnSync) {
  const list = (args, pattern) => {
    const result = run("ps", args, { encoding: "utf8", timeout: 3000, maxBuffer: 1 << 24 });
    if (result.error || result.status !== 0 || result.stderr || !result.stdout?.trim()) throw new Error();
    const seen = new Set();
    return result.stdout.trim().split("\n").map((line) => {
      const match = line.trim().match(pattern);
      if (!match || seen.has(match[1])) throw new Error();
      const [, pid, parent, command] = match;
      seen.add(pid);
      return { pid, parent, command };
    });
  };
  try {
    const tree = list(["-axo", "pid=,ppid="], /^(\d+)\s+(\d+)$/);
    const root = tree.find((p) => p.pid === String(server.pid) && p.parent === String(process.pid));
    if (!root) return "server missing";
    const targets = new Map([root, ...server.family(tree)].map((p) => [p.pid, p.parent]));
    const rows = list(["-ww", "-p", [...targets.keys()].join(","), "-o", "pid=,ppid=,command="], /^(\d+)\s+(\d+)\s+(.+)$/);
    if (rows.some((p) => targets.get(p.pid) !== p.parent) || !rows.some((p) => p.pid === root.pid)) return "server tree changed";
    if (rows.some((p) => secrets.some((value) => p.command.includes(value)))) return "secret present";
    const family = server.family(rows);
    const active = family.find((p) => good.some((s) => String(s.pid) === p.pid) && p.command.includes(stub));
    if (!active || !family.some((p) => p.pid === active.parent)) return "provider or command server missing";
    return "observed";
  } catch {
    return "process listing failed";
  }
}
