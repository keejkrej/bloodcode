import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import test from "node:test";

// Substitute every OS process source. No process lookups or signals leave this test.
async function fixture(t, platform) {
  const descriptor = Object.getOwnPropertyDescriptor(process, "platform");
  Object.defineProperty(process, "platform", { value: platform });
  const child = Object.assign(new EventEmitter(), { pid: 70, exitCode: null, signalCode: null });
  const end = () => { child.signalCode = "SIGTERM"; child.emit("exit"); };
  t.after(() => {
    end();
    Object.defineProperty(process, "platform", descriptor);
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  const root = { pid: "70", parent: String(process.pid), born: 10 };
  const helper = { pid: "71", parent: "70", born: 11 };
  const job = { pid: "72", parent: "71", born: 12 };
  const other = { pid: "73", parent: String(process.pid), born: 13 };
  const old = { pid: "74", parent: "71", born: 9 };
  const rows = [job, other, old, root, helper, { pid: "75", parent: "73", born: 14 }];
  const requested = [];
  let change;
  const command = (pid) => {
    requested.push(pid);
    assert.ok(["70", "71", "72"].includes(pid), "unrelated arguments requested");
    return "program " + pid;
  };
  t.mock.method(childProcess, "execFile", (_file, args) => {
    assert.equal(platform, "win32");
    assert.doesNotMatch(args.at(-1), /CommandLine/i);
  });
  t.mock.method(childProcess, "spawnSync", (_file, args) => {
    assert.notEqual(platform, "linux");
    let ids;
    if (platform === "win32") {
      const query = args.at(-1);
      if (/CommandLine/i.test(query)) {
        assert.match(query, /FROM Win32_Process WHERE ProcessId=\d+( OR ProcessId=\d+)*'/);
        ids = [...query.matchAll(/ProcessId=(\d+)/g)].map((m) => m[1]);
      } else assert.match(query, /SELECT ProcessId,ParentProcessId,CreationDate FROM Win32_Process'/);
    } else if (args.includes("-p")) {
      assert.deepEqual(args, ["-ww", "-p", args[2], "-o", "pid=,ppid=,lstart=,command="]);
      ids = args[2].split(",");
    } else assert.deepEqual(args, ["-axo", "pid=,ppid=,lstart="]);
    const stdout = rows.filter((p) => !ids || ids.includes(p.pid)).map((row) => {
      const { pid, parent, born } = (ids && change?.(row)) || row;
      const line = pid + " " + parent + " ";
      if (platform === "win32") return line + (638602001234567890n + BigInt(born)) + (ids ? " " + Buffer.from(command(pid)).toString("base64") : "");
      return line + "Mon Nov  2 00:00:" + String(born).padStart(2, "0") + " 2026" + (ids ? " " + command(pid) : "");
    }).join("\n");
    return { status: 0, stdout, stderr: "" };
  });
  syncBuiltinESMExports();
  const { trackChild, running } = await import(`./test-server.mjs?fixture=${platform}`);
  if (platform === "linux") {
    t.mock.method(fs, "readdirSync", (dir) => {
      assert.equal(dir, "/proc");
      return rows.map((r) => r.pid);
    });
    t.mock.method(fs, "readFileSync", (file) => {
      const [, pid, what] = file.match(/^\/proc\/(\d+)\/(stat|cmdline)$/);
      const row = rows.find((p) => p.pid === pid);
      if (what === "cmdline") return command(pid).replace(" ", "\0") + "\0";
      const { parent, born } = change?.(row) || row;
      return `${pid} (a name ) with spaces) S ${parent} ${"0 ".repeat(17)}${born} 0`;
    });
  }
  const server = trackChild(child);
  return { server, running, end, rows, root, job, requested, change: (fn) => { change = fn; } };
}

for (const platform of ["darwin", "linux", "win32"]) {
  test(platform + " requests arguments only through a registered, live chain", async (t) => {
    const { server, running, end, rows, root, job, requested, change } = await fixture(t, platform);
    server.remember();
    assert.deepEqual(requested, []);
    assert.deepEqual(server.family().map((p) => p.command), ["program 71", "program 72"]);
    assert.deepEqual(running(/^program 72$/).map((p) => p.pid), ["72"]);
    const byId = rows.map(({ pid, parent }) => ({ pid, parent }));
    assert.equal(server.family(byId).length, 3); // Start times are absent in the independent argument check.
    assert.deepEqual(server.family(byId.filter((p) => p.pid !== "70")), []);
    requested.length = 0;
    root.parent = "1";
    assert.deepEqual(server.family(), []);
    root.parent = String(process.pid);
    root.born = 9;
    assert.deepEqual(server.family(), []);
    assert.deepEqual(requested, []);
    root.born = 10;
    // A changed identity between the discovery and argument samples must be rejected.
    let reads = 0;
    change((row) => row === job && (platform !== "linux" || ++reads > 1) && { ...row, born: 15 });
    assert.deepEqual(server.family().map((p) => p.pid), ["71"]);
    if (platform === "linux") assert.ok(!requested.includes("72"));
    change();
    end();
    job.parent = "1";
    rows.splice(0, rows.length, job, { ...root, born: 20 }, { pid: "99", parent: "70", born: 21 });
    requested.length = 0;
    assert.deepEqual(server.leftovers().map((p) => p.pid), ["72"]);
    assert.deepEqual(requested, []);
    assert.equal(running(/program 72/).length, 1);
    assert.deepEqual(requested, ["72"]);
    job.born++;
    assert.deepEqual(server.leftovers(), []);
    assert.deepEqual(running(/program/), []);
    assert.deepEqual(requested, ["72"]);
  });
}
