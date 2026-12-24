// Exercise the staging command in a disposable repository. No compiler, Docker or network required.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fixture } from "./fleet-assets.mjs";
import { packFleet, verifyFleet } from "../fleet.mjs";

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
  const tools = ["Dockerfile", "Dockerfile.prebuilt", "Dockerfile.dockerignore", "Dockerfile.prebuilt.dockerignore", "context.mjs", "build.sh", "start.sh", "fleet.mjs"];
  for (const f of tools) put("relay/" + f, fs.readFileSync(path.join(import.meta.dirname, "..", f)));
  const notices = ["NOTICE.md", "docs/licenses/OpenSSL.txt", "vendor/httpd/LICENSE"];
  const keep = ["web/page/fleet.js", "web/page/index.html", "web/build", "web/wasm-ld", "package.lock", "workspace.blood", "relay/src/hub/test.blood", "relay/shared/src/run.blood", "relay/crypto/auth.c", "wire/src/id.blood", "transport/src/io.blood", "transport/socket.c", "tools/platforms/openssl.sh", "tools/platforms/cache.pl"];
  const stale = [".env", "relay/.env.local", "relay/.railway/railway.ts", "relay/dist/t3-relay-old", "relay/crypto/.openssl/lib/libcrypto.a",
    "transport/.openssl/include/private.h", "web/page/debug.js", "relay/dist/fleet.bundle.old", "out/server", "tools/operator.env", "wire/old.key", "relay/credentials.json", "relay/src/private.db"];
  for (const f of [...notices, ...keep, ...stale]) put(f, "sentinel");
  assert.equal(run("git", ["init", "-q", "-b", "main"]).status, 0);
  assert.equal(run("git", ["add", "."]).status, 0);
  put("relay/src/local.blood", "untracked");
  const source = stage("source");
  assert.deepEqual(source, [...keep, ...notices, "relay/fleet.mjs", "relay/build.sh", "relay/start.sh", "relay/Dockerfile", "relay/Dockerfile.dockerignore"].sort());
  console.log("ok   source has the shared protocol and native adapter, no hidden, untracked or stale inputs");

  const image = "relay/dist/t3-relay", sum = image + ".sha256";
  const elf = Buffer.alloc(64);
  Buffer.from("7f454c460201", "hex").copy(elf);
  elf.writeUInt16LE(62, 18);
  put(image, elf);
  stage("prebuilt", false);
  put(sum, createHash("sha256").update(elf).digest("hex") + "  t3-relay\n");
  stage("prebuilt", false);
  const fleet = "relay/dist/fleet.bundle", fleetSum = fleet + ".sha256";
  const web = path.join(root, "client");
  const manifest = fixture(web);
  fs.writeFileSync(path.join(web, "assets", "private-00000000.js"), "sentinel");
  assert.equal(run(process.execPath, ["relay/fleet.mjs", web, file(fleet)]).status, 0);
  const packed = fs.readFileSync(file(fleet));
  assert.equal(packed.includes("sentinel"), false);
  assert.throws(() => verifyFleet(Buffer.concat([packed, Buffer.from("stale")])));
  assert.deepEqual(stage("prebuilt"), [...notices, image, sum, fleet, fleetSum, "relay/start.sh", "relay/Dockerfile.prebuilt", "relay/Dockerfile.prebuilt.dockerignore"].sort());
  put(fleet, Buffer.concat([packed, Buffer.from("changed")]));
  stage("prebuilt", false);
  put(fleet, packed);
  const old = manifest["fleet.js"].file;
  manifest["fleet.js"].file = "../repo/.env";
  fs.writeFileSync(path.join(web, ".vite", "manifest.json"), JSON.stringify(manifest));
  assert.throws(() => packFleet(web));
  manifest["fleet.js"].file = old;
  fs.writeFileSync(path.join(web, ".vite", "manifest.json"), JSON.stringify(manifest));
  fs.appendFileSync(path.join(web, old), "changed");
  assert.throws(() => packFleet(web));
  console.log("ok   fleet packaging permits only the named, content-addressed dashboard client");
  put(image, Buffer.concat([elf, Buffer.from("changed")]));
  stage("prebuilt", false);
  console.log("ok   prebuilt carries the verified server, fleet client and notices, and refuses a missing or stale checksum");

  if (process.platform !== "win32") {
    // Exercise the real entrypoint with only the fixed mount path relocated and
    // a PATH containing stand-ins. Never invoke a real chown, su or relay.
    const bin = file("bin"), volume = file("data");
    const launch = fs.readFileSync(file("relay/start.sh"), "utf8");
    assert.ok(launch.includes("volume=/data\n"));
    put("launch.sh", launch.replace("volume=/data\n", 'volume="$MOCK_VOLUME"\n'));
    for (const command of ["id", "chown", "su", "t3-relay"]) {
      const body = command === "id" ? 'echo "$MOCK_UID"' : 'echo "' + command + ' $*"';
      put("bin/" + command, "#!/bin/sh\n" + body + "\n");
      fs.chmodSync(file("bin/" + command), 0o755);
    }
    const boot = (vars = {}) => run("/bin/sh", ["launch.sh"], {
      PATH: bin, MOCK_UID: "0", MOCK_VOLUME: volume, RAILWAY_VOLUME_MOUNT_PATH: volume, ...vars,
    });
    const refused = (vars) => {
      const denied = boot(vars);
      assert.equal(denied.status, 2);
      assert.equal(denied.stdout, "");
    };
    refused(); // missing mount
    fs.symlinkSync(root, volume);
    refused();
    fs.unlinkSync(volume);
    put("data", "regular file");
    refused();
    fs.unlinkSync(volume);
    put("data/relay.db", "existing data");
    for (const target of ["/", ".", "data", root, volume + "/../data"]) refused({ RELAY_DATA: target });
    refused({ RAILWAY_VOLUME_MOUNT_PATH: "" });
    const up = boot();
    assert.equal(up.status, 0, up.stderr);
    assert.equal(up.stdout, "chown -h relay:relay " + volume + "\nsu relay -s /bin/sh -c exec t3-relay serve\n");
    assert.equal(boot({ MOCK_UID: "10001", RELAY_DATA: root }).stdout, "t3-relay serve\n");
    assert.equal(fs.readFileSync(file("data/relay.db"), "utf8"), "existing data");
    console.log("ok   the root entrypoint hands off only the dedicated mount and never follows links or recurses");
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
    assert.ok(!fs.existsSync(file(sum)) && !fs.existsSync(file(fleetSum)));
    console.log("ok   symbolic links and hard links are rejected and a failed replacement cannot reuse the previous checksum");
  }
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
