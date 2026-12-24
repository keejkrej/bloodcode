// Test the release-only copy path without running the compiler or any client code.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

test("release clients match the approved source and bytes before and after staging", () => {
  const temp = mkdtempSync(join(tmpdir(), "bloodcode-web-stage-"));
  try {
    const repo = join(temp, "source"), client = join(temp, "client"), copy = join(temp, "copy");
    const tool = join(repo, "tools/platforms/package-files.mjs");
    mkdirSync(join(repo, "tools/platforms"), { recursive: true });
    copyFileSync(new URL("./package-files.mjs", import.meta.url), tool);
    const env = { PATH: process.env.PATH, HOME: temp, GIT_CONFIG_NOSYSTEM: "1" };
    const run = (cmd, args, extra) => execFileSync(cmd, args, {
      cwd: repo, env: { ...env, ...extra }, encoding: "utf8", stdio: "pipe",
    }).trim();
    const git = (...args) => run("git", args);
    const commit = () => git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "snapshot", "--allow-empty");
    git("init", "-q");
    git("add", "tools");
    commit();
    mkdirSync(join(client, "assets"), { recursive: true });
    mkdirSync(join(client, ".vite"));
    const manifest = {};
    for (const name of ["app.wasm", "page.css", "icons.js", "files.js", "machines.js", "server.js", "paint.js", "host.js", "main.js"]) {
      const digest = createHash("sha256").update(name).digest("hex").slice(0, 8);
      const file = "assets/" + name.replace(".", "-" + digest + ".");
      writeFileSync(join(client, file), name);
      manifest[name] = { file };
    }
    writeFileSync(join(client, ".vite/manifest.json"), JSON.stringify(manifest));
    const page = join(client, "index.html");
    writeFileSync(page, "page");
    writeFileSync(join(client, "icon.svg"), "icon");
    writeFileSync(join(client, ".t3-web-client"), "");
    const digest = (dir) => run(process.execPath, [tool, "client-digest", dir]);
    const expected = digest(client);
    const stage = (destination, sha = expected) => run(process.execPath, [tool, "build-client", destination], {
      BLOODCODE_RELEASE_CLIENT: client, BLOODCODE_RELEASE_CLIENT_SHA256: sha,
    });
    stage(copy);
    assert.equal(digest(copy), expected);
    const rejected = join(temp, "rejected");
    assert.throws(() => stage(rejected, ""), /supply both/);
    writeFileSync(page, "changed");
    assert.throws(() => stage(rejected), /approved digest/);
    writeFileSync(page, "page");
    const sentinel = join(client, "unexpected");
    writeFileSync(sentinel, "unrelated");
    assert.throws(() => stage(rejected), /unexpected or missing files/);
    rmSync(sentinel);
    rmSync(page);
    symlinkSync(join(copy, "index.html"), page);
    assert.throws(() => stage(rejected), /regular, unlinked/);
    rmSync(page);
    writeFileSync(page, "page");
    writeFileSync(join(repo, "dirty"), "changed");
    assert.throws(() => stage(rejected), /clean source checkout/);
    rmSync(join(repo, "dirty"));
    commit();
    assert.throws(() => stage(rejected), /approved digest or commit/);
  } finally { rmSync(temp, { recursive: true, force: true }); }
});
