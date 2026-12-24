// Exercise the staging command in a disposable repository. No compiler, Docker or network required.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "relay-filter-"));
const repo = path.join(root, "repo");
const file = (name) => path.join(repo, name);
const put = (name, data) => {
  fs.mkdirSync(path.dirname(file(name)), { recursive: true });
  fs.writeFileSync(file(name), data);
};
const run = (program, args, vars) => spawnSync(program, args, {
  cwd: repo, encoding: "utf8", timeout: 10000, env: { PATH: process.env.PATH, HOME: root, TMPDIR: root, GIT_CONFIG_NOSYSTEM: "1", ...vars },
});
const stage = (mode, succeeds = true) => {
  const cmd = run(process.execPath, ["relay/context.mjs", mode]);
  assert.equal(cmd.status === 0, succeeds, cmd.stderr);
  if (!succeeds) return;
  const dir = cmd.stdout.trim();
  assert.ok(dir.startsWith(root + path.sep));
  return fs.readdirSync(dir, { recursive: true }).filter((f) => fs.statSync(path.join(dir, f)).isFile()).sort();
};
try {
  const tools = ["Dockerfile", "Dockerfile.prebuilt", "Dockerfile.dockerignore", "Dockerfile.prebuilt.dockerignore", "context.mjs", "build.sh", "start.sh"];
  for (const f of tools) put("relay/" + f, fs.readFileSync(path.join(import.meta.dirname, "..", f)));
  const notices = ["NOTICE.md", "docs/licenses/OpenSSL.txt", "vendor/httpd/LICENSE"];
  const keep = ["package.lock", "workspace.blood", "relay/src/hub/test.blood", "relay/shared/src/run.blood", "relay/crypto/auth.c", "wire/src/id.blood", "transport/src/io.blood", "transport/socket.c", "tools/platforms/openssl.sh", "tools/platforms/cache.pl"];
  const stale = [".env", "relay/.env.local", "relay/.railway/railway.ts", "relay/dist/t3-relay-old", "relay/crypto/.openssl/lib/libcrypto.a",
    "transport/.openssl/include/private.h", "out/server", "tools/operator.env", "wire/old.key", "relay/credentials.json", "relay/src/private.db"];
  for (const f of [...notices, ...keep, ...stale]) put(f, "sentinel");
  assert.equal(run("git", ["init", "-q", "-b", "main"]).status, 0);
  assert.equal(run("git", ["add", "."]).status, 0);
  put("relay/src/local.blood", "untracked");
  const source = stage("source");
  assert.deepEqual(source, [...keep, ...notices, "relay/build.sh", "relay/start.sh", "relay/Dockerfile", "relay/Dockerfile.dockerignore"].sort());
  console.log("ok   source has the shared protocol and native adapter, no hidden, untracked or stale inputs");

  const image = "relay/dist/t3-relay", sum = image + ".sha256";
  const elf = Buffer.alloc(64);
  Buffer.from("7f454c460201", "hex").copy(elf);
  elf.writeUInt16LE(62, 18);
  put(image, elf);
  stage("prebuilt", false);
  put(sum, createHash("sha256").update(elf).digest("hex") + "  t3-relay\n");
  assert.deepEqual(stage("prebuilt"), [...notices, image, sum, "relay/start.sh", "relay/Dockerfile.prebuilt", "relay/Dockerfile.prebuilt.dockerignore"].sort());
  put(image, Buffer.concat([elf, Buffer.from("changed")]));
  stage("prebuilt", false);
  console.log("ok   prebuilt carries exactly one verified binary and notices, and refuses a missing or stale checksum");

  if (process.platform !== "win32") {
    fs.unlinkSync(file("relay/start.sh"));
    fs.symlinkSync(file(".env"), file("relay/start.sh"));
    stage("source", false);
    fs.unlinkSync(file("relay/start.sh"));
    fs.linkSync(file(".env"), file("relay/start.sh"));
    stage("source", false);
    fs.unlinkSync(file("relay/start.sh"));
    put("relay/start.sh", "runner");
    fs.unlinkSync(file(image));
    fs.symlinkSync(file(".env"), file(image));
    stage("prebuilt", false);
    fs.chmodSync(file("relay/build.sh"), 0o755);
    const failed = () => run("sh", ["relay/build.sh", "image"], { SYSROOT: "/usr/bin/false", BLOOD_CC: "/usr/bin/false" });
    assert.notEqual(failed().status, 0);
    assert.equal(fs.readFileSync(file(".env"), "utf8"), "sentinel");
    assert.ok(fs.existsSync(file(sum)));
    fs.unlinkSync(file(image));
    fs.linkSync(file(".env"), file(image));
    stage("prebuilt", false);
    assert.notEqual(failed().status, 0);
    assert.equal(fs.readFileSync(file(".env"), "utf8"), "sentinel");
    assert.ok(fs.existsSync(file(sum)));
    fs.unlinkSync(file(image));
    put(image, elf);
    assert.notEqual(failed().status, 0);
    assert.ok(!fs.existsSync(file(sum)));
    console.log("ok   symbolic links and hard links are rejected and a failed replacement cannot reuse the previous checksum");
  }
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
