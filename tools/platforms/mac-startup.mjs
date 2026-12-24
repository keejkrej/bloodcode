// Exercise a copied release in temporary users only. The test mode doesn't open any visible UI,
// touch Keychain or start work. No developer's shell or provider configuration is inherited.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";

const app = realpathSync(process.argv[2]);
const program = join(app, "Contents/MacOS/Bloodcode");
if (!readFileSync(program).includes("--startup-test")) throw new Error("rebuild with hidden startup test support");
const availablePort = async (port) => {
  const listener = createServer().listen(port, "127.0.0.1");
  await once(listener, "listening");
  const actual = listener.address().port;
  const closed = once(listener, "close");
  listener.close();
  await closed;
  return actual;
};
const work = mkdtempSync(join(tmpdir(), "bloodcode-first-run-"));
try {
  for (const kind of ["clean", "existing"]) {
    const home = join(work, kind), shots = join(home, "shots"), state = join(home, ".bloodcode/userdata");
    mkdirSync(shots, { recursive: true });
    const theirs = join(home, ".t3/userdata/settings.json"), ours = join(state, "settings.json");
    if (kind === "existing") {
      mkdirSync(state, { recursive: true });
      mkdirSync(join(home, ".t3/userdata"), { recursive: true });
      writeFileSync(ours, '{"defaultAppearance":"dark"}\n', { mode: 0o600 });
      writeFileSync(theirs, '{"defaultAppearance":"light"}\n', { mode: 0o600 });
    }
    const port = await availablePort(0);
    const run = (...args) => spawnSync(program, ["--startup-test", shots, "--port", String(port), ...args], {
      cwd: home, timeout: 50000, encoding: "utf8",
      env: { HOME: home, CFFIXED_USER_HOME: home, PATH: "/usr/bin:/bin:/usr/sbin:/sbin", SHELL: "/bin/sh", TMPDIR: home, DO_NOT_TRACK: "1", OTEL_SDK_DISABLED: "true" },
    });
    const rejected = run("--base-dir", join(home, ".t3"));
    assert.equal(rejected.status, 1, "desktop accepted the T3 Code home");
    assert.match(rejected.stderr, /Choose a separate Bloodcode home/);
    const result = run();
    assert.equal(result.status, 0, "hidden startup test did not complete");
    assert.match(result.stderr, /ok +the window is out of sight/);
    assert.match(result.stderr, /ok +a fresh local server opened the welcome screen/);
    if (existsSync(join(app, "Contents/Resources/relay.json"))) assert.match(result.stderr, /ok +Railway sign-in is configured/);
    assert.ok(existsSync(join(shots, "startup.png")));
    assert.ok(readFileSync(join(state, "environment-id"), "utf8").trim());
    assert.ok(!existsSync(join(state, "preferences-imported")));
    if (kind === "existing") {
      assert.equal(readFileSync(ours, "utf8"), '{"defaultAppearance":"dark"}\n');
      assert.equal(readFileSync(theirs, "utf8"), '{"defaultAppearance":"light"}\n');
    } else {
      assert.ok(!existsSync(join(home, ".t3")));
      for (const dir of [join(home, ".bloodcode"), state, join(state, "secrets")]) assert.equal(lstatSync(dir).mode & 0o777, 0o700);
    }
    await availablePort(port);
    console.log("ok  " + kind + " preferences, hidden welcome screen and local server teardown");
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
