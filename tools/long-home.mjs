// A project and provider for long-thread.mjs and long-measure.mjs. A measurement makes
// both anew: it must never run a program from the settings in a copied home.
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
