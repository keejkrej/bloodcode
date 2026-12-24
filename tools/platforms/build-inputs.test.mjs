import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { copyPackage, replaceSource } from "./build-inputs.mjs";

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
