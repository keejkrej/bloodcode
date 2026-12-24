// The harness runs in a child with the real helpers and a synthetic startServer. No provider
// executable is started until its absolute path and both provider homes have been checked.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { finish, windows, WINDOWS_NEEDS } from "./test-server.mjs";
export * from "./test-server.mjs";

const system = Object.fromEntries((windows ? WINDOWS_NEEDS : []).filter((name) => process.env[name]).map((name) => [name, process.env[name]]));

export async function startServer(scenario, port, { root, repo, settings, extra }) {
  const instances = settings.providerInstances;
  const ids = ["codex", "claudeAgent"];
  assert.deepEqual(Object.keys(instances).filter((id) => instances[id].enabled), ids);
  assert.equal(settings.enableProviderUpdateChecks, false);
  assert.equal(extra.HOME, path.join(root, "user"));
  if (process.platform === "darwin") assert.equal(extra.SHELL, process.argv[4] === "KILL" ? "/bin/sh" : "/bin/zsh");
  assert.equal(extra.PATH.split(path.delimiter)[0], path.join(root, "bin"));
  for (const [id, name, key, folder] of [["codex", "codex", "CODEX_HOME", ".codex"], ["claudeAgent", "claude", "CLAUDE_CONFIG_DIR", ".claude"]]) {
    const file = instances[id].config.binaryPath;
    assert.equal(instances[id].usageAccess, "denied");
    assert.equal(file, path.join(root, "bin", name + (windows ? ".cmd" : "")));
    assert.equal(extra[key], path.join(extra.HOME, folder));
    assert.deepEqual(instances[id].environment, [{ name: key, value: extra[key] }]);
    if (scenario !== "no-contact") {
      const options = { env: { ...system, ...extra }, encoding: "utf8", windowsHide: true };
      const version = windows ? execFileSync(system.ComSpec, ["/d", "/c", file, "--version"], options) : execFileSync(file, ["--version"], options);
      assert.match(version.trim(), id === "codex" ? /^codex-cli 0\.157\.0/ : /^2\.1\.170 \(Claude Code\)/);
    }
  }
  const providers = ids.map((id) => ({ instanceId: id, driver: id, enabled: true }));
  const shown = structuredClone(settings);
  if (scenario === "wrong-path") shown.providerInstances.codex.config.binaryPath = "codex";
  if (scenario === "other-driver") providers.push({ instanceId: "other", driver: "other", enabled: true });
  if (scenario === "implicit-default") providers.push({ instanceId: "other", driver: "other" });
  return {
    stop: () => console.log("stopped fixture"),
    call(tag, payload) {
      if (tag === "projects.mutate") {
        assert.equal(scenario, "isolated", "unsafe configuration reached project creation");
        return { _tag: "Success" };
      }
      if (tag === "server.getConfig") return { value: { settings: shown, providers } };
      if (tag === "server.refreshProviders") {
        console.log("refresh requested");
        if (payload.instanceId) return { value: { providers: [{ workspaceSnapshots: [
          { cwd: repo, slashCommands: [], skills: [{ name: "check-skill", scope: "project", description: "Use when: checking" }] },
        ] }] } };
        return { value: { providers: [
          { instanceId: "codex", status: "ready", version: "0.157.0", models: [{ slug: "stand-in" }] },
          { instanceId: "claudeAgent", status: "ready", version: "2.1.170", auth: { email: scenario === "wrong-account" ? "wrong" : "workspace@example.invalid" } },
        ] } };
      }
      if (tag === "terminal.open") finish(root); // Nothing after the provider checks is under test.
      assert.fail(tag);
    },
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  test("workspace refresh requires explicit isolated providers and both fixture replies", async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "workspace fixture's-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const script = path.join(dir, "workspace-check.mjs");
    fs.copyFileSync(new URL("./workspace-check.mjs", import.meta.url), script);
    fs.mkdirSync(path.join(dir, "platforms"));
    fs.copyFileSync(new URL("./platforms/stand-in.mjs", import.meta.url), path.join(dir, "platforms/stand-in.mjs"));
    fs.writeFileSync(path.join(dir, "test-server.mjs"), "export * from " + JSON.stringify(import.meta.url));
    const env = {
      ...system, PATH: process.env.PATH, TMPDIR: dir, TMP: dir, TEMP: dir, HOME: dir, USERPROFILE: dir,
      CODEX_HOME: dir, CLAUDE_CONFIG_DIR: dir, T3_CHECK_SETTINGS: path.join(dir, "must-not-read"),
    };
    for (const trial of ["isolated", "kill", "wrong-path", "other-driver", "implicit-default", "wrong-account", "no-contact"]) {
      const scenario = trial === "kill" ? "isolated" : trial;
      const probe = net.createServer();
      await new Promise((resolve) => probe.listen(0, "127.0.0.1", resolve));
      const port = String(probe.address().port);
      await new Promise((resolve) => probe.close(resolve));
      const got = spawnSync(process.execPath, [script, scenario, port, trial === "kill" ? "KILL" : "TERM"], { env, encoding: "utf8", timeout: 15000 });
      assert.equal(got.status, scenario === "isolated" ? 0 : 1, got.stderr + got.stdout);
      if (scenario !== "isolated") assert.match(got.stdout, /stopped fixture/);
      if (["wrong-path", "other-driver", "implicit-default"].includes(scenario)) {
        assert.doesNotMatch(got.stdout, /refresh requested/);
      } else {
        assert.match(got.stdout, /refresh requested/);
        assert.match(got.stdout, scenario === "isolated" ? /all passed/ : /FAIL Claude stand-in/);
      }
    }
  });
}
