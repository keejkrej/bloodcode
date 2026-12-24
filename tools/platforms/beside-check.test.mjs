import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import net from "node:net";
import os from "node:os";
import { join } from "node:path";
import test from "node:test";

const { spawnSync } = childProcess;

// Never bind a real port or start a server. Stop at the first attempted launch.
async function prepare(t, occupied) {
  const dir = fs.realpathSync(fs.mkdtempSync(join(os.tmpdir(), "beside-check-")));
  const argv = process.argv;
  t.after(() => {
    process.argv = argv;
    t.mock.restoreAll();
    syncBuiltinESMExports();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const binds = [], requests = [], launches = [];
  t.mock.method(net, "createServer", () => Object.assign(new EventEmitter(), {
    listen(port, host, done) {
      assert.equal(host, "127.0.0.1");
      binds.push(port);
      if (port === occupied) this.emit("error", new Error("busy"));
      else done();
    },
    close(done) { done(); },
  }));
  t.mock.method(globalThis, "fetch", async (url) => { requests.push(url); return { ok: false }; });
  t.mock.method(childProcess, "execFileSync", (file, args) => {
    assert.equal(file, "/usr/bin/git");
    assert.equal(args[0], "init");
  });
  t.mock.method(childProcess, "spawnSync", () => assert.fail("unexpected synchronous launch"));
  t.mock.method(childProcess, "spawn", (file, args, { env, stdio }) => {
    launches.push({ file, env });
    fs.closeSync(stdio[1]);
    throw new Error("fixture ready");
  });
  syncBuiltinESMExports();
  process.argv = [process.execPath, "beside-check", process.execPath, "official-test", "54773", dir];
  await assert.rejects(import(`./beside-check.mjs?port=${occupied}`), { message: occupied ? `port ${occupied} must be free` : "fixture ready" });
  assert.deepEqual(requests, []);
  return { dir, binds, launches };
}

for (const port of [4773, 54773]) test(`an occupied ${port} refuses before HTTP or a launch`, async (t) => {
  const { dir, binds, launches } = await prepare(t, port);
  assert.deepEqual(binds, port === 4773 ? [4773] : [4773, 54773]);
  assert.deepEqual(launches, []);
  assert.deepEqual(fs.readdirSync(dir), []);
});

test("only private stand-ins can answer provider or manager requests", { skip: process.platform === "win32" }, async (t) => {
  const { dir, launches } = await prepare(t);
  const [{ file, env }] = launches;
  const work = join(dir, fs.readdirSync(dir)[0]), bin = join(work, "bin");
  assert.equal(file, "official-test");
  assert.equal(env.PATH, bin);
  assert.equal(env.HOME, join(work, "user"));
  assert.equal(env.TMPDIR, join(work, "tmp"));
  assert.equal(fs.readFileSync(join(env.HOME, ".zprofile"), "utf8"), `export PATH='${bin}'\n`);
  const run = (name, ...args) => {
    const path = join(bin, name);
    assert.ok(fs.lstatSync(path).isFile());
    return spawnSync(path, args, { env, encoding: "utf8", timeout: 5000 });
  };
  assert.equal(run("launchctl", "print", "test").status, 113);
  assert.equal(run("systemctl", "--user", "show", "test").stdout, "LoadState=not-found\n");
  assert.equal(run("launchctl", "bootstrap").status, 1);
  assert.equal(run("systemctl", "--user", "start").status, 1);
  for (const name of ["codex", "claude"]) assert.equal(run(name, "--version").status, 1);
  const { providerInstances } = JSON.parse(fs.readFileSync(join(env.T3CODE_HOME, "userdata", "settings.json"), "utf8"));
  assert.equal(providerInstances.codex.config.binaryPath, join(bin, "test-codex"));
  assert.equal(run("test-codex", "--version").stdout, "codex-cli 0.157.0\n");
});
