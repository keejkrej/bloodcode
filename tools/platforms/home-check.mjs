// Probe the CLI in an artificial user folder. No service is installed and no link points outside it.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";

const binary = realpathSync(process.argv[2]);
const root = mkdtempSync(join(tmpdir(), "bloodcode-home-test-"));
const user = join(root, "user"), parent = join(root, "linked-parent"), ours = join(user, ".bloodcode");
const theirs = join(user, ".t3"), data = join(theirs, "userdata"), alias = join(root, "alias");
const link = (to, at) => symlinkSync(to, at, process.platform === "win32" ? "junction" : "dir");
try {
  mkdirSync(data, { recursive: true });
  link(user, parent);
  link(theirs, alias);
  const run = (args, home) => {
    const env = { HOME: parent, USERPROFILE: parent, PATH: "/usr/bin:/bin", TMPDIR: root, TEMP: root, T3CODE_HOME: theirs };
    if (process.platform === "win32") env.SystemRoot = process.env.SystemRoot;
    if (home) env.BLOODCODE_HOME = home;
    return spawnSync(binary, args, { cwd: root, timeout: 6000, env, encoding: "utf8" });
  };
  const blocked = (args, home) => {
    const result = run(args, home);
    assert.equal(result.status, 1, "an unsafe home was accepted or the command hung");
    assert.match(result.stderr, /Choose a separate Bloodcode home/);
    assert.deepEqual(readdirSync(theirs), ["userdata"]);
    assert.deepEqual(readdirSync(data), []);
  };
  blocked(["status", "--base-dir", theirs]);
  blocked(["relay", "prepare"], join(alias, "new"));
  // Resolving this after following the link would select the test user's .t3.
  // Lexically dropping ".." first would select a different tree under root.
  const ambiguous = [alias, "..", ".t3", "new"].join(sep);
  blocked(["relay", "prepare", "--base-dir", ambiguous]);
  blocked(["serve"], ambiguous);
  assert.equal(existsSync(join(root, ".t3")), false);
  // In the opposite direction, a lexical creator would write under our T3 test home.
  const exit = join(user, "redirect");
  const away = join(root, "away");
  mkdirSync(away, { mode: 0o700 });
  link(away, exit);
  const intoT3 = [exit, "..", ".t3", "new"].join(sep);
  blocked(["relay", "prepare", "--base-dir", intoT3]);
  blocked(["__service-launcher"], intoT3);
  assert.equal(existsSync(join(root, ".t3")), false);
  assert.deepEqual(readdirSync(theirs), ["userdata"]);
  link(theirs, ours);
  for (const command of [["serve"], ["status"], ["doctor"], ["pair"], ["relay", "prepare"]]) blocked(command);
  unlinkSync(ours);
  mkdirSync(ours, { mode: 0o700 });
  const state = join(ours, "userdata");
  link(data, state);
  blocked(["relay", "prepare"]);
  blocked(["serve"]);
  unlinkSync(state);
  mkdirSync(join(state, "secrets"), { recursive: true, mode: 0o700 });
  mkdirSync(join(state, "logs"), { mode: 0o700 });
  const terminals = join(state, "logs", "terminals");
  link(data, terminals);
  blocked(["relay", "prepare"]);
  unlinkSync(terminals);
  mkdirSync(terminals, { mode: 0o700 });
  const runtime = join(ours, "runtime");
  mkdirSync(runtime, { mode: 0o700 });
  if (process.platform !== "win32") {
    for (const dir of [ours, state, join(state, "secrets"), terminals, runtime]) {
      for (const mode of [0o720, 0o702]) {
        chmodSync(dir, mode);
        blocked(["relay", "prepare"]);
        assert.equal(lstatSync(dir).mode & 0o777, mode, "the guard changed an existing folder");
      }
      chmodSync(dir, 0o700);
    }
  }
  const outside = join(root, "another-file");
  writeFileSync(outside, Buffer.alloc(32, 1), { mode: 0o600 });
  for (const file of [
    "statev2.sqlite", "statev2.sqlite-wal", "statev2.sqlite-shm", "statev2.sqlite-journal",
    "server-owner.sqlite", "secrets/server-signing-key.bin", "../runtime/.restart-pending",
    "secrets/bloodcode-machine-key.bin", "secrets/bloodcode-relay-link.bin",
    "logs/boot-service.log", "logs/boot-service.log.1", "logs/terminals/terminal_test.log", "logs/terminals/terminal_test.LOG",
  ]) {
    const path = join(state, file);
    if (process.platform === "win32") link(data, path);
    else symlinkSync(outside, path, "file");
    blocked(["relay", "prepare"]);
    blocked(["__service-launcher"], ours);
    assert.deepEqual(readFileSync(outside), Buffer.alloc(32, 1));
    unlinkSync(path);
    linkSync(outside, path);
    blocked(["relay", "prepare"]);
    blocked(["__service-launcher"], ours);
    assert.deepEqual(readFileSync(outside), Buffer.alloc(32, 1));
    unlinkSync(path);
  }
  for (const suffix of ["bin", "BIN", "Bin"]) {
    const dynamic = join(state, "secrets", "synthetic-provider." + suffix);
    linkSync(outside, dynamic);
    blocked(["relay", "prepare"]);
    unlinkSync(dynamic);
  }
  rmSync(ours, { recursive: true });
  const result = run(["relay", "prepare", "--json"]);
  assert.equal(result.status, 0, "preparation in a linked user folder failed");
  assert.ok(existsSync(join(state, "secrets")));
  if (process.platform !== "win32") {
    for (const dir of [ours, state, join(state, "secrets")]) assert.equal(lstatSync(dir).mode & 0o777, 0o700);
  }
  assert.deepEqual(readdirSync(data), []);
  console.log("ok  CLI rejects aliases, linked files and unsafe homes, and creates private directories under a linked parent");
} finally {
  rmSync(root, { recursive: true, force: true });
}
