// A project and provider for long-thread.mjs and long-measure.mjs. A measurement makes
// both anew: it must never run a program from the settings in a copied home.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { boundedCall, twoColours } from "./test-server.mjs";
import { exportLongDb, threadId } from "./long-database.mjs";

export { threadId };

export function longHome(root, generating = false) {
  if (!process.env.T3CODE_HOME || !process.env.BLOODCODE_HOME) throw new Error("source tools/dev-env.sh first");
  const repo = path.join(root, "repo"), work = path.join(root, "work"), home = path.join(root, "home"), claude = path.join(work, "claude");
  for (const dir of [repo, work, home]) assert(!fs.existsSync(dir), "a long-thread check needs a fresh root");
  const extra = {
    HOME: path.join(root, "user"), CODEX_HOME: path.join(root, "codex"), CLAUDE_CONFIG_DIR: path.join(root, "claude-config"),
    T3CODE_RELAY_URL: "https://localhost:1", GIT_CONFIG_NOSYSTEM: "1",
  };
  fs.mkdirSync(extra.HOME);
  fs.mkdirSync(path.join(work, "go"), { recursive: true });
  fs.mkdirSync(path.join(repo, "src"), { recursive: true });
  const quote = (s) => "'" + s.replaceAll("'", "'\\''") + "'";
  const script = fileURLToPath(new URL("stand-in-lead.mjs", import.meta.url));
  fs.accessSync(script, fs.constants.R_OK);
  fs.writeFileSync(claude, `#!/bin/sh\nexport LONG_THREAD_GENERATING=${generating ? 1 : 0}\nexec ${quote(process.execPath)} ${quote(script)} "$(dirname "$0")" "$@"\n`, { mode: 0o755 });
  const put = (name, bytes) => { fs.writeFileSync(path.join(repo, name), bytes); return path.join(repo, name); };
  const files = [put("notes.md", `# Notes\n\n${"One line of the notes.\n".repeat(200)}`), put("picture.png", twoColours([200, 60, 60], [60, 60, 200], 400)),
    put("build.dmg", randomBytes(1 << 20).toString("base64") + "\0"), put("src/main.blood", "fn main() {}\n".repeat(400))];
  fs.writeFileSync(path.join(work, "files"), files.join("\n"));
  fs.writeFileSync(path.join(repo, ".gitignore"), "build.dmg\n");
  const git = (...a) => execFileSync("git", ["-C", repo, "-c", "user.name=Check", "-c", "user.email=check@example.com", ...a],
    { stdio: "ignore", env: { PATH: process.env.PATH, ...extra } });
  git("init", "-q", "-b", "main"); git("add", "-A"); git("commit", "-qm", "First");
  const providerInstances = { codex: { driver: "codex", enabled: false }, claudeAgent: { driver: "claudeAgent", enabled: true, config: { binaryPath: claude } } };
  const settings = { defaultRuntimeMode: "full-access", defaultThreadEnvMode: "local", environmentName: "Studio", providerInstances };
  return { root, repo, work, home, files, settings, extra };
}

// The socket can answer while the startup check still lists the stand-in as uninstalled.
// A non-forced refresh waits for that check without starting another one.
export async function readyLongProvider(server, work) {
  const request = async (tag) => (await boundedCall(server.stream(tag, {}), 40000)).value;
  const standIn = (snapshot) => {
    const active = snapshot?.providers?.filter((p) => p.enabled !== false) ?? [];
    const [p] = active;
    assert(active.length === 1 && p.enabled === true && p.instanceId === "claudeAgent" && p.driver === "claudeAgent",
      "expected only the long-thread stand-in to be enabled");
    return p;
  };
  const config = await request("server.getConfig");
  standIn(config);
  assert(config.settings?.providerInstances?.claudeAgent?.config?.binaryPath === path.join(work, "claude"),
    "expected the configured long-thread stand-in path");
  const p = standIn(await request("server.refreshProviders"));
  assert(p.installed === true && p.status === "ready" && p.version === "2.1.310", "the long-thread stand-in did not become ready");
}

// Export the synthetic records, redirect its one project to a fresh repository, and
// give it a new stand-in. Leave the source's home, settings, scripts and repo alone.
export function copyLongHome(root, folder) {
  const source = fs.realpathSync(folder);
  const about = JSON.parse(fs.readFileSync(path.join(source, "about.json"), "utf8"));
  assert.equal(about.threadId, threadId, "expected a long-thread.mjs fixture");
  const file = path.join(root, "home", "userdata", "statev2.sqlite");
  const setup = longHome(root);
  const src = path.join(source, "home", "userdata", "statev2.sqlite");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const stats = exportLongDb(src, file, { oldRepo: path.dirname(about.files[0]), repo: setup.repo, turns: about.turns, images: true });
  if (about.tasks !== undefined) assert.equal(stats.tasks, about.tasks);
  fs.writeFileSync(path.join(setup.work, "threads"), about.agents.join("\n") + "\n");
  return { ...setup, stats };
}
