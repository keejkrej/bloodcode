import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";

const handle = (pid) => Object.assign(new EventEmitter(), { pid, exitCode: null, signalCode: null });
function setup(t, spawn) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fleet-observer-")));
  t.mock.method(childProcess, "spawn", spawn);
  t.mock.method(childProcess, "execFile", () => assert.fail("unexpected process launch"));
  t.mock.method(childProcess, "execFileSync", () => assert.fail("unexpected process launch"));
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

for (const leak of [false, true]) test(`fleet-home ${leak ? "rejects a surviving" : "accepts a stopped"} backend with a relative home`, async (t) => {
  const argv = process.argv, platform = Object.getOwnPropertyDescriptor(process, "platform");
  const env = process.env;
  t.after(() => {
    process.argv = argv;
    process.env = env;
    Object.defineProperty(process, "platform", platform);
  });
  const rows = new Map([[99, 1]]); // unrelated
  const root = setup(t, (file, args, { cwd }) => {
    assert.equal(file, "fixture-probe");
    const safe = args[1] === "local";
    const child = handle(safe ? 70 : 71);
    child.stdin = new PassThrough();
    child.stderr = new PassThrough();
    rows.set(child.pid, process.pid);
    queueMicrotask(() => {
      if (safe) {
        fs.writeFileSync(path.join(cwd, "local/userdata/statev2.sqlite"), "");
        rows.set(72, child.pid);
        child.stderr.write("1 ms  > count:1\n");
        if (leak) rows.set(72, 1);
        else rows.delete(72);
      } else child.stderr.write("no client\n");
      rows.delete(child.pid);
      child.exitCode = safe ? 0 : 1;
      child.emit("exit", child.exitCode);
    });
    return child;
  });
  Object.defineProperty(process, "platform", { value: "darwin" });
  process.argv = [process.execPath, "fleet-check", "fixture-probe", "ours", "official", "51234", "home"];
  process.env = { TMPDIR: root, TMP: root, TEMP: root };
  const log = [];
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  t.mock.method(console, "log", (line) => log.push(line));
  t.mock.method(globalThis, "fetch", () => assert.fail("unexpected HTTP"));
  t.mock.method(process, "exit", (code) => { throw new Error("fixture exit " + code); });
  t.mock.method(childProcess, "spawnSync", (file, args) => {
    assert.equal(file, "ps");
    const targeted = args.includes("-p");
    if (targeted) {
      assert.ok(leak);
      assert.equal(args[2], "72");
      now += 6001; // Expire the grace period without a six-second sleep.
    } else assert.deepEqual(args, ["-axo", "pid=,ppid=,lstart="]);
    const stdout = [...rows].filter(([pid]) => !targeted || pid === 72).map(([pid, parent]) =>
      `${pid} ${parent} Mon Nov  2 00:00:10 2026${targeted ? " backend --base-dir local" : ""}`).join("\n");
    return { status: 0, stdout, stderr: "" };
  });
  syncBuiltinESMExports();
  await assert.rejects(import(`./fleet-check.mjs?leak=${leak}`), { message: "fixture exit " + Number(leak) });
  assert.ok(log.some((line) => line.startsWith("ok  ") && line.includes("desktop and backend")));
  assert.ok(log.some((line) => line.startsWith("ok  ") && line.includes("ambiguous app homes")));
  assert.ok(log.includes(leak ? 'FAIL nothing is left running: ["72"]' : "ok   nothing is left running"));
  assert.ok(!log.join("\n").includes("--base-dir"));
});

test("each machine restart registers its own handle and observes before stopping", async (t) => {
  const events = [];
  let pid = 80;
  const root = setup(t, () => {
    const child = handle(pid++);
    child.kill = (signal) => {
      events.push(["stop", child.pid]);
      child.signalCode = signal;
      child.emit("exit", null, signal);
    };
    return child;
  });
  t.mock.method(globalThis, "fetch", async () => ({ ok: true }));
  t.mock.method(childProcess, "spawnSync", () => assert.fail("unexpected process lookup"));
  const timeout = setTimeout;
  t.mock.method(globalThis, "setTimeout", (fn, ms, ...args) => {
    const timer = timeout(fn, ms, ...args);
    return ms === 10000 ? timer.unref() : timer;
  });
  syncBuiltinESMExports();
  const { fleet } = await import("./fleet-machines.mjs");
  const { children, machine } = fleet(root, (child) => {
    events.push(["start", child.pid]);
    return { remember() {
      events.push(["observe", child.pid]);
      if (child.pid === 82) throw new Error("failed observation");
    } };
  });
  const box = machine("box", "fixture-server", 51235);
  for (const id of [80, 81, 82]) {
    await box.start();
    assert.ok(children.has(box.child));
    if (id === 82) await assert.rejects(box.stop(), /failed observation/);
    else await box.stop();
    assert.equal(children.size, 0);
    assert.deepEqual(events.splice(0), [["start", id], ["observe", id], ["stop", id]]);
  }
});
