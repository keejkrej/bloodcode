// A thread that goes on in another folder, on any server, for comparing two of them.
// usage: node continues.mjs ORIGIN TOKEN_FILE HOME WORK_DIR OUT
// Needs a fresh home. The program for Codex comes from CODEX or the PATH, with a stand-in model.
// This script writes the home's settings.json.
import { execFileSync } from "node:child_process";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { bearer, connect } from "./client.mjs";
import { startModel } from "./stand-in.mjs";

const [origin, tokenFile, homeDir, work, out] = process.argv.slice(2);
mkdirSync(work, { recursive: true });
const root = realpathSync(work);
const home = realpathSync(homeDir);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const rows = (sql, ...args) => {
  const d = new DatabaseSync(join(home, "userdata/statev2.sqlite"), { readOnly: true, timeout: 5000 });
  try { return d.prepare(sql).all(...args); } finally { d.close(); }
};
const model = await startModel(root, home);
const client = await connect(origin, await bearer(origin, tokenFile, process.env.PAIRING));
const ok = (exit) => { if (exit._tag !== "Success") throw new Error(JSON.stringify(exit)); return exit.value; };
const by = { createdBy: "user", creationSource: "web" };
const command = (type, id, name, more = {}) => client.call("orchestration.dispatchCommand", { type, commandId: name, threadId: id, ...more });
const waitFor = async (what, test) => {
  for (const end = Date.now() + 40_000; Date.now() < end; await wait(50)) if (await test()) return;
  throw new Error(`waited in vain until ${what}`);
};
const runs = (id) => rows("SELECT run_id, status FROM orchestration_v2_projection_runs WHERE thread_id = ? ORDER BY ordinal", id);
const quiet = (id, n) => waitFor(`${id} rested`, () => { const r = runs(id); return r.length >= n && r.every((x) => !["queued", "preparing", "starting", "running", "waiting"].includes(x.status)); });
const say = (id, text) => command("message.dispatch", id, `say-${id}`, { ...by, messageId: `say-${id}`, text, attachments: [], dispatchMode: { type: "start_immediately" } });
const working = async (id) => { ok(await say(id, "SLOW")); await waitFor(`${id} worked`, () => runs(id)[0]?.status === "running"); await wait(700); return runs(id)[0].run_id; };

const repo = join(root, "p");
const git = (...args) => execFileSync("git", ["-C", repo, "-c", "user.name=T", "-c", "user.email=t@example.invalid", ...args], { stdio: "ignore" });
mkdirSync(repo);
git("init", "-b", "main");
git("commit", "--allow-empty", "-m", "first");
ok(await client.call("projects.mutate", { commandId: "project", projectId: "p", type: "project.create", title: "p", workspaceRoot: repo }));
const ids = ["rested", "moved", "resumed", "taken", "gone", "gone-text", "stopped"];
for (const id of ids) {
  git("worktree", "add", "-b", id, join(root, `tree-${id}`));
  ok(await command("thread.create", id, `new-${id}`, { ...by, projectId: "p", title: id, modelSelection: { instanceId: "codex", model: "gpt-6-luna" }, runtimeMode: "full-access", interactionMode: "default", branch: null, worktreePath: null }));
}
const answers = [];
const move = async (id, continuation) => {
  const exit = await command("thread.metadata.update", id, `move-${id}`, { branch: id, worktreePath: join(root, `tree-${id}`), expectedWorktreePath: null, continuation: { messageId: `next-${id}`, ...continuation } });
  answers.push({ id, tag: exit._tag, why: exit.cause?.[0]?.error?.detail ?? exit.cause?.[0]?.error?.cause?.cause ?? null });
};
await Promise.all([
  (async () => { ok(await say("rested", "hello")); await quiet("rested", 1); await move("rested", { text: "go on" }); await quiet("rested", 2); })(),
  (async () => { const run = await working("moved"); await move("moved", { text: "go on", resumeRunId: run }); await quiet("moved", 2); })(),
  (async () => { const run = await working("resumed"); await move("resumed", { resumeRunId: run }); await quiet("resumed", 2); })(),
  (async () => { await working("taken"); await move("taken", { resumeRunId: "run:another" }); await quiet("taken", 1); })(),
  (async () => { ok(await say("gone", "hello")); await quiet("gone", 1); await move("gone", { resumeRunId: runs("gone")[0].run_id }); await wait(1500); })(),
  (async () => { ok(await say("gone-text", "hello")); await quiet("gone-text", 1); await move("gone-text", { text: "go on", resumeRunId: runs("gone-text")[0].run_id }); await quiet("gone-text", 2); })(),
  (async () => { const run = await working("stopped"); ok(await command("run.interrupt", "stopped", "halt", { runId: run })); await move("stopped", { text: "go on", resumeRunId: run }); await quiet("stopped", 1); await wait(1500); })(),
]);
await waitFor("the server rested", () => rows("SELECT 1 FROM orchestration_v2_effect_outbox WHERE status IN ('pending', 'running')").length === 0);
const threads = ids.map((id) => ({
  id,
  thread: rows("SELECT payload_json FROM orchestration_v2_projection_threads WHERE thread_id = ?", id).map((r) => JSON.parse(r.payload_json)).map((t) => ({ branch: t.branch, worktreePath: t.worktreePath }))[0],
  runs: rows("SELECT payload_json FROM orchestration_v2_projection_runs WHERE thread_id = ? ORDER BY ordinal", id).map((r) => r.payload_json),
  messages: rows("SELECT payload_json FROM orchestration_v2_projection_messages WHERE thread_id = ? AND role = 'user' ORDER BY rowid", id).map((r) => r.payload_json),
  items: rows("SELECT type, status FROM orchestration_v2_projection_turn_items WHERE thread_id = ? AND type <> 'reasoning' ORDER BY ordinal", id).map((r) => `${r.type} ${r.status}`),
  effects: rows("SELECT effect_type, status FROM orchestration_v2_effect_outbox WHERE thread_id = ? ORDER BY effect_type, rowid", id).map((r) => `${r.effect_type} ${r.status}`),
}));
answers.sort((a, b) => (a.id < b.id ? -1 : 1));
const talks = model.asked.filter((a) => a.kind === "turn").map((a) => a.talk.join("\n")).sort();
writeFileSync(out, JSON.stringify({ root, answers, threads, talks }, null, 1));
console.log(`${answers.length} moves`);
client.close?.();
model.close();
process.exit(0);
