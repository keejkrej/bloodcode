// Makes a home with one very long thread, as an agent that has led a dozen others for days has it, by
// running every turn of it through a server with `stand-in-lead.mjs` as its agent. No model runs.
//
//   node tools/long-thread.mjs T3_BINARY PORT FOLDER [TURNS] [PIECES_OF_WORK]
//
// FOLDER must not exist. It gets `home` (the server's), `repo`, `work` (the stand-in's) and `about.json`
// with the ids. The checks work on copies of it. 260 turns with 10,000 pieces take a few minutes.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { check, pause, startServer, twoColours, until } from "./test-server.mjs";

const [binary, port, folder, turns = "260", pieces = "10000"] = process.argv.slice(2);
if (!process.env.T3CODE_HOME) throw new Error("source tools/dev-env.sh first");
fs.mkdirSync(folder, { recursive: false });
const root = fs.realpathSync(folder), repo = path.join(root, "repo"), work = path.join(root, "work"), home = path.join(root, "home"), claude = path.join(work, "claude");
fs.mkdirSync(path.join(work, "go"), { recursive: true });
fs.mkdirSync(path.join(repo, "src"), { recursive: true });
fs.writeFileSync(claude, `#!/bin/sh\nexec '${process.execPath}' '${fileURLToPath(new URL("stand-in-lead.mjs", import.meta.url))}' "$(dirname "$0")" "$@"\n`, { mode: 0o755 });
const put = (name, bytes) => { fs.writeFileSync(path.join(repo, name), bytes); return path.join(repo, name); };
const named = [put("notes.md", `# Notes\n\n${"One line of the notes.\n".repeat(200)}`), put("picture.png", twoColours([200, 60, 60], [60, 60, 200], 400)), put("build.dmg", randomBytes(1 << 20).toString("base64") + "\0"), put("src/main.blood", "fn main() {}\n".repeat(400))];
fs.writeFileSync(path.join(work, "files"), named.join("\n"));
fs.writeFileSync(path.join(repo, ".gitignore"), "build.dmg\n");
const git = (...a) => execFileSync("git", ["-C", repo, "-c", "user.name=Check", "-c", "user.email=check@example.com", ...a], { stdio: "ignore" });
execFileSync("git", ["init", "-q", "-b", "main", repo]); git("add", "-A"); git("commit", "-qm", "First");

const off = { codex: { driver: "codex", enabled: false } };
const server = await startServer(binary, port, { root, home, settings: { defaultRuntimeMode: "full-access", defaultThreadEnvMode: "local", environmentName: "Studio", providerInstances: { ...off, claudeAgent: { driver: "claudeAgent", enabled: true, config: { binaryPath: claude } } } } });
const id = (() => { let n = 0; return () => `long-${++n}`; })();
const order = async (command) => { const got = await server.call("orchestration.dispatchCommand", { commandId: id(), ...command }); if (got._tag !== "Success") throw new Error(JSON.stringify(got).slice(0, 600)); return got.value; };
await server.call("projects.mutate", { type: "project.create", commandId: "p", projectId: "p", title: "Rewrite", workspaceRoot: repo });
const threadId = "lead-of-many";
await order({ type: "thread.create", threadId, createdBy: "user", creationSource: "web", projectId: "p", title: "Rewrite it all", modelSelection: { instanceId: "claudeAgent", model: "claude-haiku-4-5" }, runtimeMode: "full-access", interactionMode: "default", branch: null, worktreePath: null });

const list = server.stream("orchestration.subscribeShell", { requestCompletionMarker: true });
let seen = 0, status = "";
const statusNow = () => {
  for (; seen < list.got.length; seen++) {
    const v = list.got[seen], t = v.kind === "snapshot" ? (v.snapshot ?? v).threads?.find((x) => x.id === threadId) : v.thread?.id === threadId ? v.thread : undefined;
    if (t) status = t.status;
  }
  return status;
};
const say = async (text, attachments = []) => {
  await order({ type: "message.dispatch", threadId, messageId: id(), text, attachments, dispatchMode: { type: "start_immediately" }, createdBy: "user", creationSource: "web" });
};
const quiet = async () => { await until(() => ["running", "starting", "queued", "preparing"].includes(statusNow()), 3000); if (!(await until(() => !["running", "starting", "queued", "preparing", "waiting"].includes(statusNow()), 300000))) throw new Error(`a turn did not end: ${status}`); };

const names = ["Server and sign-in", "Threads and storage", "Providers and Git", "Agent tools", "Connections", "Window and sidebar", "Chat and diffs", "Phone apps", "Relay", "Platforms", "Security review", "Release"];
const each = Math.floor(Number(pieces) / Number(turns)), from = Date.now();
for (let n = 1; n <= Number(turns); n++) {
  const lines = [`Turn ${n}: go on with the next part, and say what is left.`];
  if (n % 21 === 5 && names.length) lines.push(`CALL delegate_task ${JSON.stringify({ title: names[0], task: `WORK 120\nSAY ${names.shift()} is done.` })}`);
  // Most turns are short, every seventh is long, as work is.
  lines.push(`WORK ${n % 7 === 0 ? each * 4 : Math.ceil(each / 2)}`);
  if (n % 20 === 0) lines.push("COMPACT", "WORK 5");
  if (n % 3 === 0) lines.push("REPORT");
  await say(lines.join("\n"), n % 40 === 3 ? [await server.upload("image", "shot.png", "image/png", twoColours([40, 160, 80], [220, 200, 40], 300))] : []);
  await quiet();
  if (n % 20 === 0) console.log(`     ${n} turns after ${Math.round((Date.now() - from) / 1000)} s`);
}
await pause(1500);
const about = { threadId, environmentId: JSON.parse((await server.ask("GET", "/.well-known/t3/environment")).body).environmentId, turns: Number(turns), files: named, agents: fs.existsSync(path.join(work, "threads")) ? fs.readFileSync(path.join(work, "threads"), "utf8").trim().split("\n") : [] };
fs.writeFileSync(path.join(root, "about.json"), JSON.stringify(about, null, 1));
check("the thread is made", statusNow() === "completed" || statusNow() === "idle", status);
console.log(`     ${about.agents.length} agents, ${Math.round((Date.now() - from) / 1000)} s`);
await server.stop();
