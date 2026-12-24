// Launches threads in new worktrees and writes down everything that came of it, to compare the
// official server with ours. No agent runs: the provider's program does not exist.
// usage: node launches.mjs ORIGIN TOKEN_FILE HOME_DIR WORK_DIR OUT_FILE PART    (PAIRING: a pairing token)
// PART is base, scripts, stops or waits; each wants a server with a fresh home, so they can run side by side.
// cut leaves while three setups are at work. Kill the server then, start it again and run after.
// HOME_DIR is the server's home; this script writes its settings.json.
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { bearer, connect } from "./client.mjs";

const [origin, tokenFile, homeDir, work, out, part] = process.argv.slice(2);
mkdirSync(work, { recursive: true });
const root = realpathSync(work);
const home = realpathSync(homeDir);
const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const client = await connect(origin, await bearer(origin, tokenFile, process.env.PAIRING));
const ok = (exit) => {
  if (exit._tag !== "Success") throw new Error(JSON.stringify(exit));
  return exit.value;
};

// The repository, and a remote that is one commit ahead of what it knows.
const [repo, remote, other] = ["repo", "remote.git", "other"].map((n) => join(root, n));
const plain = join(root, "plain");
if (part !== "after") {
mkdirSync(repo);
git(root, "init", "-q", "--bare", "-b", "main", remote);
git(repo, "init", "-q", "-b", "main");
writeFileSync(join(repo, "a.txt"), "one\n");
git(repo, "add", ".");
git(repo, "commit", "-qm", "first");
git(repo, "remote", "add", "origin", remote);
git(repo, "push", "-q", "-u", "origin", "main");
git(repo, "branch", "taken");
git(repo, "branch", "nest/inner");
git(repo, "worktree", "add", "-q", "-b", "mine", join(root, "mine"));
git(root, "clone", "-q", remote, other);
writeFileSync(join(other, "a.txt"), "two\n");
git(other, "commit", "-qam", "second");
git(other, "push", "-q", "origin", "main");
mkdirSync(plain);
}

const script = (command, more = {}) => [{ id: "setup", name: "Set up", command, icon: "configure", runOnWorktreeCreate: true, ...more }];
const settings = { providerInstances: { claudeAgent: { driver: "claudeAgent", enabled: true, config: { binaryPath: "/nowhere/claude" } } } };
const projects = {
  repo: [repo],
  good: [repo, script("printf 'line %s\\n' 1 2 3 4 5; pwd > where.txt; echo $T3CODE_PROJECT_ROOT >> where.txt", { async: false })],
  bad: [repo, script("echo oh no; exit 3", { async: false })],
  later: [repo, script("sleep 1; echo done > later.txt; exit 4")],
  "slow-short": [repo, script("sleep 3", { async: false })],
  slow: [repo, script("echo waiting; sleep 30", { async: false })],
  plain: [plain],
};
const file = join(home, "userdata/settings.json");
const use = async (id) => {
  const scripts = projects[id]?.[1] ?? [];
  writeFileSync(file, JSON.stringify({ ...settings, defaultProjectScripts: scripts }));
  await wait(1500);
};
if (part !== "after") await use("repo");
for (const id of part === "after" ? [] : ["repo", "plain"]) ok(await client.call("projects.mutate", { commandId: `p-${id}`, projectId: id, type: "project.create", title: id, workspaceRoot: projects[id][0] }));

const model = { instanceId: "claudeAgent", model: "claude-haiku-5-5" };
const rows = (sql, ...args) => {
  const db = new DatabaseSync(join(home, "userdata/statev2.sqlite"), { readOnly: true, timeout: 5000 });
  try { return db.prepare(sql).all(...args); } finally { db.close(); }
};
const events = (id) => rows("SELECT event_type, command_id, payload_json FROM orchestration_events WHERE stream_id = ? ORDER BY sequence", id);
const trees = () => git(repo, "worktree", "list", "--porcelain").split("\n").filter((l) => /^(worktree|branch) /.test(l));
const branches = () => git(repo, "for-each-ref", "--format=%(refname:short)", "refs/heads").trim().split("\n");
const found = {};
/** Launches `id` and waits until its setup ends and what follows has settled. */
const launch = async (id, strategy, { text = "Reply ok.", project = "repo", during, ...more } = {}) => {
  const before = [trees(), branches()];
  const shown = client.stream("subscribeWorktreeSetup", { threadId: id });
  const exit = await client.call("orchestration.launchThread", {
    commandId: `c-${id}`, threadId: id, projectId: project, title: id, modelSelection: model, runtimeMode: "approval-required", interactionMode: "default",
    workspaceStrategy: strategy, ...(text === null ? {} : { initialMessage: { messageId: `m-${id}`, text, attachments: [] } }), creationSource: "web", ...more });
  const extra = during ? await during() : undefined;
  let still = 0;
  for (let count = -1, tries = 0; still < 8 && tries < 200; tries++) {
    await wait(150);
    const now = events(id).length + shown.items.length;
    const p = exit._tag === "Success" ? ok(await client.call("orchestration.getThreadProjection", { threadId: id })) : null;
    const busy = p?.runs.some((r) => ["preparing", "starting", "running"].includes(r.status)) || shown.items.at(-1)?.phase === "running";
    still = now === count && !busy ? still + 1 : 0;
    count = now;
  }
  client.interrupt(shown);
  const last = exit._tag === "Success" ? ok(await client.call("orchestration.getThreadProjection", { threadId: id })) : null;
  const dir = last?.thread.worktreePath;
  found[id] = {
    exit: exit._tag === "Success" ? { runs: exit.value.projection.runs, thread: exit.value.projection.thread, resumed: exit.value.resumed, items: exit.value.projection.turnItems } : exit,
    ...(extra === undefined ? {} : { extra }),
    events: events(id).map((e) => ({ type: e.event_type, command: e.command_id, payload: JSON.parse(e.payload_json) })),
    effects: rows("SELECT effect_id, effect_type, payload_json FROM orchestration_v2_effect_outbox WHERE thread_id = ? ORDER BY rowid", id),
    receipts: rows("SELECT command_id, status, error, command_type FROM orchestration_command_receipts WHERE aggregate_id = ? ORDER BY rowid", id),
    trees: trees().filter((l) => !before[0].includes(l)), gone: before[0].filter((l) => !trees().includes(l)),
    branches: branches().filter((l) => !before[1].includes(l)), lost: before[1].filter((l) => !branches().includes(l)),
    text: dir ? readFileSync(join(dir, "a.txt"), "utf8") : null,
    written: dir ? ["where.txt", "later.txt"].filter((f) => existsSync(join(dir, f))).map((f) => readFileSync(join(dir, f), "utf8")) : null,
    config: last?.thread.branch ? git(repo, "config", "--get-regexp", `^branch\\.(${last.thread.branch}|none)\\.|^core.bare`).trim() : null,
    setup: shown.items.at(-1),
  };
  console.log(id, exit._tag, last?.runs.map((r) => r.status) ?? "", dir ? "worktree" : "");
  return last;
};
const tree = (more = {}) => ({ type: "worktree", baseRef: "main", ...more });
const until = async (check) => { for (let i = 0; i < 100 && !(await check()); i++) await wait(100); };
const item = (id) => events(id).filter((e) => e.event_type === "turn-item.updated").map((e) => JSON.parse(e.payload_json)).at(-1);
const scripted = (id) => until(() => events(id).some((e) => e.event_type === "turn-item.updated" && JSON.parse(e.payload_json).title === "Starting setup script"));

const hook = join(repo, ".git/hooks/post-checkout");
const setHook = (body) => {
  writeFileSync(hook, `#!/bin/sh\n${body}\n`);
  chmodSync(hook, 0o755);
};
const say = (id, text, name = `say-${id}`) => client.call("orchestration.dispatchCommand", { type: "message.dispatch", commandId: name, threadId: id, messageId: name, text, attachments: [], createdBy: "user", creationSource: "web", dispatchMode: { type: "start_immediately" } });
const project = async (id) => ok(await client.call("orchestration.getThreadProjection", { threadId: id }));

if (part === "base") {
await launch("plain-message", tree());
await launch("named", tree({ branch: "feature/named" }));
await launch("empty", tree({ branch: "empty" }), { text: null });
await launch("fetched", tree({ branch: "fetched", startFromOrigin: true }));
await launch("root", { type: "root" });
await launch("existing", { type: "existing_worktree", worktreePath: join(root, "mine") });
await launch("no-base", { type: "worktree" });
await launch("bad-base", tree({ baseRef: "nothing" }));
await launch("option-base", tree({ baseRef: "--force" }));
await launch("taken", tree({ branch: "taken" }));
await launch("conflict", tree({ branch: "nest" }));
await launch("under", tree({ branch: "taken/below" }));
await launch("no-repo", tree(), { project: "plain" });
await launch("no-repo-asked", { type: "worktree" }, { project: "plain" });

setHook("exit 1");
await launch("hook", tree({ branch: "hook" }));
rmSync(hook);
}

if (part === "scripts") {
await use("good");
await launch("script", tree({ branch: "script" }));
await use("bad");
await launch("script-fails", tree({ branch: "script-fails" }));
await use("repo");
// A setup that failed after the worktree was made is tried again in the same worktree.
const retry = ok(await client.call("orchestration.getThreadProjection", { threadId: "script-fails" }));
const again = await client.call("orchestration.dispatchCommand", { type: "prepared-run.retry", commandId: "again", threadId: "script-fails", runId: retry.runs[0].id });
const twice = await client.call("orchestration.dispatchCommand", { type: "prepared-run.retry", commandId: "again-2", threadId: "script", runId: "run:thread:script:ordinal:1" });
await wait(2000);
found["retried"] = { again: again._tag, twice, events: events("script-fails").map((e) => ({ type: e.event_type, command: e.command_id, payload: JSON.parse(e.payload_json) })) };
const forged = await client.call("orchestration.dispatchCommand", { type: "prepared-run.release", commandId: "forged", threadId: "script", runId: "run:thread:script:ordinal:1" });
found["forged"] = forged._tag;
await use("later");
await launch("script-later", tree({ branch: "script-later" }));
}

if (part === "stops") {
await use("slow");
await launch("stopped", tree({ branch: "stopped" }), { during: async () => {
  await scripted("stopped");
  const queued = await say("stopped", "next");
  await wait(1500);
  const stop = await client.call("orchestration.dispatchCommand", { type: "run.interrupt", commandId: "stop", threadId: "stopped", runId: "run:thread:stopped:ordinal:1", holdQueue: true });
  return [queued._tag, stop._tag];
} });
await launch("cancelled", tree({ branch: "cancelled" }), { during: async () => {
  await scripted("cancelled");
  await wait(1500);
  return await client.call("worktreeSetup.cancel", { threadId: "cancelled" });
} });
await launch("archived", tree({ branch: "archived" }), { during: async () => {
  await scripted("archived");
  await wait(1500);
  return (await client.call("orchestration.dispatchCommand", { type: "thread.archive", commandId: "archive", threadId: "archived" }))._tag;
} });
found["cancel-nothing"] = await client.call("worktreeSetup.cancel", { threadId: "nobody" });
}

if (part === "waits") {
// A message sent while a launch without one makes its worktree.
setHook("sleep 2");
await launch("early", tree({ branch: "early" }), { text: null, during: async () => {
  await wait(700);
  return await say("early", "Go.");
} });
rmSync(hook);
await use("slow-short");
await launch("bound", tree({ branch: "bound" }), { text: null, during: async () => {
  await until(async () => (await project("bound")).thread.worktreePath);
  await wait(300);
  return [await say("bound", "Go."), await wait(4000), await say("bound", "Go.", "say-later")];
} });
await use("repo");
setHook("exit 1");
await launch("unmade", tree({ branch: "unmade" }), { text: null });
found["unmade-message"] = await say("unmade", "Go.");
await launch("failed", tree({ branch: "failed" }));
found["failed-message"] = [(await say("failed", "And then?"))._tag, (await say("failed", "And after that?", "say-more"))._tag, (await project("failed")).runs.map((r) => [r.status, r.queueHeld])];
rmSync(hook);
// The same calls again make what is missing, and nothing twice.
await launch("unmade", tree({ branch: "unmade" }), { text: null });
found["unmade-again"] = found["unmade"];
await launch("failed", tree({ branch: "failed" }));
found["failed-again"] = found["failed"];
// Compare the raw statuses and events below, including queueHeld. The official
// retry also releases waiting work. Bloodcode retries only the selected setup
// and keeps each paused message for an explicit, reviewed queue command.
const retried = await client.call("orchestration.dispatchCommand", { type: "prepared-run.retry", commandId: "again", threadId: "failed", runId: "run:thread:failed:ordinal:1" });
await wait(4000);
const after = await project("failed");
found["failed-retried"] = [retried._tag, after.runs.map((r) => [r.status, r.queueHeld]), after.turnItems.map((i) => [i.type, i.status, i.title]), after.thread.branch,
  events("failed").map((e) => [e.event_type, e.command_id, JSON.parse(e.payload_json).status])];
// The project's thread that was opened first and is launched later.
ok(await client.call("orchestration.dispatchCommand", { type: "thread.create", commandId: "draft", threadId: "draft", projectId: "repo", title: "draft", modelSelection: model, runtimeMode: "approval-required", interactionMode: "default", branch: null, worktreePath: null, createdBy: "user", creationSource: "web" }));
await launch("draft", tree({ branch: "draft" }), { reuseExistingThread: true });
await launch("draft", tree({ branch: "draft" }), { reuseExistingThread: true });
found["draft-again"] = found["draft"];
await launch("early", tree({ branch: "early" }), { reuseExistingThread: true, commandId: "c-early-more" });
found["early-more"] = found["early"].exit;
delete found["early"].exit;
}

if (part === "cut") {
setHook("case $PWD in *cut-worktree*) sleep 20;; esac");
await use("slow");
const go = (id, text) => client.call("orchestration.launchThread", { commandId: `c-${id}`, threadId: id, projectId: "repo", title: id, modelSelection: model, runtimeMode: "approval-required", interactionMode: "default",
  workspaceStrategy: tree({ branch: id }), ...(text ? { initialMessage: { messageId: `m-${id}`, text, attachments: [] } } : {}), creationSource: "web" });
await Promise.all([go("cut-worktree", "Go."), go("cut-script", "Go."), go("cut-empty")]);
await scripted("cut-script");
await say("cut-worktree", "And then?");
await until(async () => (await project("cut-empty")).thread.worktreePath);
await wait(1500);
client.close();
process.exit(0);
}

if (part === "after") {
rmSync(hook, { force: true });
await use("repo");
for (const id of ["cut-worktree", "cut-script", "cut-empty"]) {
  const p = await project(id);
  found[id] = { runs: p.runs, items: p.turnItems, thread: p.thread, trees: trees(), branches: branches(), receipts: rows("SELECT command_id, status, error FROM orchestration_command_receipts WHERE aggregate_id = ? ORDER BY rowid", id) };
}
// Keep the same visible comparison for a worktree interrupted by restart.
const retried = await client.call("orchestration.dispatchCommand", { type: "prepared-run.retry", commandId: "again", threadId: "cut-worktree", runId: "run:thread:cut-worktree:ordinal:1" });
await wait(4000);
const p = await project("cut-worktree");
found["retried"] = [retried, p.runs.map((r) => [r.status, r.queueHeld]), p.turnItems.map((i) => [i.type, i.status, i.title, i.output, i.failure?.message]), p.thread.branch, trees(), branches()];
}

// Names that differ from run to run.
const text = JSON.stringify(found, null, 1)
  .replaceAll(root, "WORK").replaceAll(home, "HOME")
  .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g, "UUID")
  .replace(/\bt3([/-])[0-9a-f]{8}\b/g, "t3$1TEMP").replace(/-[0-9a-f]{16}\b/g, "-HASH")
  .replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d+Z/g, "TIME");
writeFileSync(out, text + "\n");
client.close();
process.exit(0);
