// Probe the CLI in an artificial user folder. No service is installed and no link points outside it.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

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
  link(theirs, ours);
  for (const command of [["serve"], ["status"], ["doctor"], ["pair"], ["relay", "prepare"]]) blocked(command);
  unlinkSync(ours);
  mkdirSync(ours);
  const state = join(ours, "userdata");
  link(data, state);
  blocked(["relay", "prepare"]);
  blocked(["serve"]);
  unlinkSync(state);
  rmSync(ours, { recursive: true });
  const result = run(["relay", "prepare", "--json"]);
  assert.equal(result.status, 0, "preparation in a linked user folder failed");
  assert.ok(existsSync(join(state, "secrets")));
  if (process.platform !== "win32") {
    for (const dir of [ours, state, join(state, "secrets")]) assert.equal(lstatSync(dir).mode & 0o777, 0o700);
  }
  assert.deepEqual(readdirSync(data), []);
  console.log("ok  CLI refuses linked homes, data directories, T3 and its aliases, and creates 0700 directories under a linked user folder");
} finally {
  rmSync(root, { recursive: true, force: true });
}
