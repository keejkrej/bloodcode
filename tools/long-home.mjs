// A project and provider for long-thread.mjs and long-measure.mjs. A measurement makes
// both anew: it must never run a program from the settings in a copied home.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { twoColours } from "./test-server.mjs";

export const threadId = "lead-of-many";

export function longHome(root) {
  if (!process.env.T3CODE_HOME || !process.env.BLOODCODE_HOME) throw new Error("source tools/dev-env.sh first");
  const repo = path.join(root, "repo"), work = path.join(root, "work"), home = path.join(root, "home"), claude = path.join(work, "claude");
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
  fs.writeFileSync(claude, `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(script)} "$(dirname "$0")" "$@"\n`, { mode: 0o755 });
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

// Copy the test database, redirect its one project to a fresh repository, and
// give it a new stand-in. Leave the source's home, settings, scripts and repo alone.
export function copyLongHome(root, folder) {
  const source = fs.realpathSync(folder);
  const about = JSON.parse(fs.readFileSync(path.join(source, "about.json"), "utf8"));
  assert.equal(about.threadId, threadId, "expected a long-thread.mjs fixture");
  const file = path.join(root, "home", "userdata", "statev2.sqlite");
  const setup = longHome(root);
  const src = path.join(source, "home", "userdata", "statev2.sqlite");
  assert(!fs.existsSync(`${src}-wal`) || !fs.statSync(`${src}-wal`).size, "stop the fixture server first");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.copyFileSync(src, file, fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE);
  const db = new DatabaseSync(file);
  const stats = { turns: about.turns };
  try {
    assert.equal(db.prepare("SELECT count(*) n FROM projection_projects").get().n, 1);
    assert.equal(db.prepare("SELECT count(*) n FROM scheduled_tasks").get().n, 0);
    assert.equal(db.prepare("SELECT count(*) n FROM orchestration_v2_projection_threads WHERE provider_instance_id IS NOT 'claudeAgent' OR json_extract(payload_json, '$.worktreePath') IS NOT NULL").get().n, 0);
    assert.equal(db.prepare("UPDATE projection_projects SET workspace_root=? WHERE project_id='p' AND workspace_root=?").run(setup.repo, path.dirname(about.files[0])).changes, 1);
    assert.equal(db.prepare("SELECT count(*) n FROM orchestration_v2_projection_runs WHERE status NOT IN ('completed','cancelled','interrupted','failed')").get().n, 0, "unfinished fixture");
    stats.tasks = db.prepare("SELECT count(*) n FROM orchestration_v2_projection_subagents WHERE thread_id=? AND status='completed'").get(threadId).n;
    stats.items = db.prepare("SELECT count(*) n FROM orchestration_v2_projection_turn_items WHERE thread_id=?").get(threadId).n;
    assert(stats.items > 0);
    if (about.tasks !== undefined) assert.equal(stats.tasks, about.tasks);
    fs.writeFileSync(path.join(setup.work, "threads"), about.agents.join("\n") + "\n");
  } finally { db.close(); }
  // Recreate the generated test attachments, without importing settings or identity.
  const attachments = path.join(path.dirname(src), "attachments");
  if (fs.existsSync(attachments)) fs.cpSync(attachments, path.join(path.dirname(file), "attachments"), { recursive: true, mode: fs.constants.COPYFILE_FICLONE });
  return { ...setup, stats };
}
