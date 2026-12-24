import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { cacheDirectory, cachedFile, copyPackage, replaceSource, verifiedInputs } from "./build-inputs.mjs";

test("workspace changes stay in the copy and linked build inputs are refused", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bloodcode-build-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, "root"), out = path.join(dir, "out");
  fs.mkdirSync(path.join(root, "vendor/httpd"), { recursive: true });
  const name = "vendor/httpd/input.blood";
  const file = path.join(root, name);
  fs.writeFileSync(file, "source");
  copyPackage(root, out, "vendor/httpd");
  replaceSource(out, name, "patched");
  assert.equal(fs.readFileSync(file, "utf8"), "source");
  assert.equal(fs.readFileSync(path.join(out, name), "utf8"), "patched");
  fs.unlinkSync(path.join(out, name));
  try {
    fs.symlinkSync(file, path.join(out, name));
  } catch (error) {
    if (process.platform !== "win32" || error.code !== "EPERM") throw error;
    return t.skip("Windows has not enabled symbolic links for this user");
  }
  assert.throws(() => replaceSource(out, name, "wrong"), /linked or special/);
  assert.throws(() => copyPackage(out, path.join(dir, "other"), "vendor/httpd"), /linked or special/);
  assert.equal(fs.readFileSync(file, "utf8"), "source");
});

test("only complete, unchanged and unlinked native build inputs can be reused", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bloodcode-inputs-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const cache = path.join(root, "cache");
  const source = path.join(root, "original");
  fs.writeFileSync(source, "original");
  let builds = 0;
  const build = (dir) => {
    builds++;
    fs.mkdirSync(path.join(dir, "lib"));
    fs.writeFileSync(path.join(dir, "lib", "ssl.lib"), "library");
    fs.writeFileSync(path.join(dir, "optional"), "untouched");
  };
  const prepare = (name, make = build) => verifiedInputs(cache, name, "a".repeat(64), ["lib/ssl.lib"], make);
  const ok = prepare("clean");
  assert.equal(prepare("clean"), ok);
  assert.equal(builds, 1, "an intact cache should be a hit");
  assert.throws(() => prepare("partial", () => {}), /ENOENT/);
  assert.equal(fs.readdirSync(cache).length, 1, "an incomplete tree was published");
  const missing = prepare("missing");
  fs.rmSync(path.join(missing, "lib/ssl.lib"));
  assert.throws(() => prepare("missing"), /ENOENT/);
  const altered = prepare("altered");
  fs.writeFileSync(path.join(altered, "optional"), "CHANGED!!");
  assert.throws(() => prepare("altered"), /changed cache/);
  const linked = prepare("linked");
  const marker = path.join(linked, ".bloodcode-inputs-v1");
  fs.rmSync(marker);
  assert.throws(() => prepare("linked"), /incomplete/);
  fs.linkSync(source, marker);
  assert.throws(() => prepare("linked"), /linked or special/);
  assert.throws(() => cachedFile(source), /linked or special/);
  const nested = prepare("nested");
  fs.rmSync(path.join(nested, "lib"), { recursive: true });
  const dirLink = (target, link) => fs.symlinkSync(target, link, process.platform === "win32" ? "junction" : "dir");
  dirLink(root, path.join(nested, "lib"));
  assert.throws(() => prepare("nested"), /linked or special/);
  const alias = path.join(root, "alias");
  dirLink(cache, alias);
  assert.throws(() => cacheDirectory(alias), /linked or invalid/);
  assert.equal(fs.readFileSync(source, "utf8"), "original");
});

// Point this test at the pinned node.exe in a Windows bundle. PowerShell validates
// the executable as data, so it can also run on the packaging Mac.
test("cached Windows Node is checked before use", { skip: !process.env.BLOODCODE_TEST_WIN_NODE }, (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bloodcode-node-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const cache = path.join(root, "cache"), folder = path.join(cache, "node-v24.24.0-win-x64");
  const file = path.join(folder, "node.exe"), original = path.join(root, "original");
  const check = (failure) => {
    const script = fileURLToPath(new URL("./node.ps1", import.meta.url));
    const env = {
      HOME: root, USERPROFILE: root, LOCALAPPDATA: root, TMPDIR: root, TEMP: root, PATH: "/usr/bin:/bin",
      BLOODCODE_CACHE: cache, NODE: file, DOTNET_CLI_TELEMETRY_OPTOUT: "1",
      POWERSHELL_TELEMETRY_OPTOUT: "1", POWERSHELL_UPDATECHECK: "Off",
    };
    if (process.platform === "win32") env.SystemRoot = process.env.SystemRoot;
    const run = spawnSync(process.env.BLOODCODE_TEST_PWSH ?? "pwsh", [
      "-NoProfile", "-NoLogo", "-NonInteractive", "-File", script,
    ], { env, cwd: root, encoding: "utf8", timeout: 15000 });
    assert.ifError(run.error);
    assert.equal(run.status === 0, !failure, run.stderr);
    if (failure) assert.match(run.stderr, failure);
    else assert.equal(run.stdout.trim(), file);
  };
  fs.mkdirSync(folder, { recursive: true });
  fs.copyFileSync(process.env.BLOODCODE_TEST_WIN_NODE, file);
  check();
  fs.writeFileSync(file, "changed");
  check(/pinned archive/);
  fs.rmSync(file);
  fs.writeFileSync(original, "original");
  fs.linkSync(original, file);
  check(/linked or invalid Node executable/);
  fs.rmSync(file);
  if (process.platform !== "win32") {
    fs.symlinkSync(original, file);
    check(/linked or invalid Node executable/);
    fs.rmSync(file);
  }
  fs.rmdirSync(folder);
  const target = path.join(root, "other");
  fs.mkdirSync(target);
  fs.writeFileSync(path.join(target, "node.exe"), "changed");
  fs.symlinkSync(target, folder, process.platform === "win32" ? "junction" : "dir");
  check(/linked or invalid Node directory/);
  assert.equal(fs.readFileSync(original, "utf8"), "original");
});
