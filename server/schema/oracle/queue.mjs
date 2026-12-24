// Works on waiting messages and reads a command's output while a turn runs, and writes down every
// answer with what it stored, to compare the official server with ours.
// usage: node queue.mjs ORIGIN TOKEN_FILE DB_FILE WORK_DIR OUT_FILE    (PAIRING: a pairing token)
// ORIGIN is a server, which runs one short Haiku turn and starts a second one only to stop it, or
// engine:BINARY:DB_FILE for our engine with a script for a provider.
// It approves only `sh count.sh`, word for word, and stops the turn when asked for anything else.
import { execFileSync } from "node:child_process";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { bearer, connect } from "./client.mjs";
import { reviewedQueue } from "./reviewed-queue.mjs";

const [origin, tokenFile, file, work, out] = process.argv.slice(2);
const COMMAND = "sh count.sh";
mkdirSync(work, { recursive: true });
const root = realpathSync(work);
writeFileSync(join(root, "count.sh"), 'i=1; while [ $i -le 8 ]; do printf "line $i"; sleep 0.5; printf "\\r\\033[32mLINE $i\\033[0m\\n"; i=$((i+1)); done\n');
execFileSync("git", ["init", "-q", root]);
const client = await connect(origin, await bearer(origin, tokenFile, process.env.PAIRING));
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const answers = [];
const id = "queue";
const command = async (name, fields) => {
  const exit = await client.call("orchestration.dispatchCommand", { commandId: `q-${name}`, threadId: id, ...fields });
  answers.push([`q-${name}`, exit]);
  return exit;
};
const read = async () => (await client.call("orchestration.getThreadProjection", { threadId: id })).value;
const until = async (what, check, seconds = 20) => {
  for (const end = Date.now() + seconds * 1000; ; await wait(60)) {
    const p = await read();
    const found = p && check(p);
    if (found) return found;
    if (Date.now() > end) throw new Error(`no ${what}: ${JSON.stringify(p?.runs.map((r) => [r.id, r.status, r.queueHeld]))}`);
  }
};
const model = { instanceId: "claudeAgent", model: "claude-haiku-5-5" };
const send = (name, text, more = {}) =>
  command(name, { type: "message.dispatch", messageId: `m-${name}`, text, attachments: [], createdBy: "user", creationSource: "web", dispatchMode: { type: "queue_after_active" }, ...more });
const run = (p, name) => p.runs.find((r) => r.userMessageId === `m-${name}`)?.id;

// Our engine alone: what a provider would say.
const speak = (c, kind, more = {}) => client.event({ thread: c.thread, run: c.run, kind, ...more });
let turn;
client.onProvider?.(async (c) => {
  if (c._tag === "Interrupt") return speak(turn, "TurnInterrupted");
  const item = (status, more = {}) => speak(turn, "Item", { item: "tool-1", type: "command_execution", status, title: "Count", data: { input: COMMAND, ...more } });
  if (c._tag === "Respond") {
    speak(turn, "RequestResolved", { item: "tool-1" });
    let output = "";
    for (let i = 1; i <= 8; i++) {
      output += `line ${i}`;
      item("in_progress", { output });
      await wait(200);
      output += `\r\x1b[32mLINE ${i}\x1b[0m\n`;
    }
    return item("completed", { output, exitCode: 0 });
  }
  if (c._tag !== "StartTurn" || turn?.run === c.run) return;
  turn = c;
  await wait(900);
  speak(c, "SessionStarted", { id: "native" });
  await wait(300);
  if (!c.prompt.includes(COMMAND)) return;
  item("in_progress");
  speak(c, "Request", { item: "tool-1", type: "approval_request", data: { requestKind: "command", prompt: COMMAND, nativeItemId: "tool-1" } });
});

await client.call("projects.mutate", { commandId: "q-project", projectId: "queue", type: "project.create", title: "Queue", workspaceRoot: root });
await command("create", { type: "thread.create", createdBy: "user", creationSource: "web", projectId: "queue", title: "Queue", modelSelection: model, runtimeMode: "approval-required", interactionMode: "default", branch: null, worktreePath: null });
await send("first", `Call the Bash tool once with the command field set to exactly these 11 characters: ${COMMAND}\nAppend nothing to it: no semicolon, no echo, no redirect. Any other text is refused. Run it in the foreground, then reply with the single word ok.`, { dispatchMode: { type: "start_immediately" } });
// Before the turn begins: a message that will join it, and one the user adds to it.
await send("early", "Use no other command.");
let p = await until("early message", (x) => run(x, "early") && x);
const first = run(p, "first");
await command("promote-early", { type: "queued-message.promote-to-steer", queuedRunId: run(p, "early"), targetRunId: first });
await send("steer-early", "Write nothing before the command.", { dispatchMode: { type: "steer_active", targetRunId: first } });
const asked = await until("approval", (x) => x.runtimeRequests.find((r) => r.status === "pending") && x);
await until("early steers", (x) => ["m-early", "m-steer-early"].every((m) => x.messages.find((y) => y.id === m)?.runId === first));
for (const [name, text] of [["a", "Reply with the word a."], ["b", "Reply with the word b."], ["c", "/usage please"], ["d", "Reply with the word d."]]) await send(name, text);
p = await until("queue", (x) => run(x, "d") && x);
const [a, b, c, d] = ["a", "b", "c", "d"].map((n) => run(p, n));
const reorder = (name, runId, beforeRunId) => command(name, { type: "queued-run.reorder", runId, beforeRunId });
await reorder("move-d-first", d, a);
await reorder("move-d-first-again", d, a);
await reorder("move-a-last", a, null);
await reorder("move-unknown", "nope", null);
await reorder("move-before-unknown", a, "nope");
await reorder("move-before-itself", a, a);
await reorder("move-running", first, null);
const edit = (name, runId, text, more = {}) => command(name, { type: "queued-run.edit", runId, text, ...more });
await edit("edit-b", b, "Reply with the word B, please.");
await edit("edit-empty", b, "  \n");
await edit("edit-unknown", "nope", "x");
await edit("edit-running", first, "x");
await edit("edit-model", d, "Reply with the word D.", { modelSelection: { ...model, options: [{ id: "effort", value: "low" }] } });
const context = { version: 1, records: [] };
await edit("edit-context", a, "Reply with the word A.", { context });
const promote = (name, queuedRunId, targetRunId) => command(name, { type: "queued-message.promote-to-steer", queuedRunId, targetRunId });
await promote("promote-command", c, first);
await promote("promote-command-again", c, first);
await promote("promote-unknown", "nope", first);
await promote("promote-running", first, first);
await promote("promote-to-unknown", b, "nope");
const start = (name, runId, review = {}) => command(name, { type: "queued-run.start", runId, ...review });
await start("start-while-running", a);
await start("start-unknown", "nope");
await promote("promote-b", b, first);
await promote("promote-b-again", b, first);

// The command's output, from before it runs until after it ends.
const item = asked.turnItems.find((i) => i.type === "command_execution");
const request = asked.runtimeRequests.find((r) => r.status === "pending");
const prompt = asked.turnItems.find((i) => i.requestId === request.id)?.prompt ?? item?.input;
const outputs = {};
if (item?.input !== COMMAND || (prompt !== COMMAND && item.input !== COMMAND)) {
  await command("stop-stray", { type: "run.interrupt", runId: first, holdQueue: true });
  throw new Error(`asked for something else: ${JSON.stringify(prompt ?? item)}`);
}
const watch = (itemId, threadId = id) => client.stream("orchestration.subscribeCommandOutput", { threadId, itemId });
const live = watch(item.id);
const unknown = watch("nope");
const notCommand = watch(asked.turnItems[0].id);
const missing = watch(item.id, "nope");
outputs.unknown = [unknown.items, await unknown.exit];
outputs.notCommand = [notCommand.items, await notCommand.exit];
outputs.missing = [missing.items, await missing.exit];
await wait(300);
outputs.before = [...live.items];
answers.push(["accept", await client.call("orchestration.dispatchCommand", { commandId: "accept", threadId: id, type: "runtime-request.respond", requestId: request.id, decision: "accept" })]);
outputs.liveExit = await Promise.race([live.exit, wait(60000).then(() => "the stream did not end")]);
outputs.live = live.items;
const after = watch(item.id);
outputs.afterExit = await after.exit;
outputs.after = after.items;
outputs.item = (await client.call("orchestration.getTurnItem", { threadId: id, itemId: item.id })).value;
await command("stop", { type: "run.interrupt", runId: first, holdQueue: true });
await until("end of the turn", (x) => x.runs[0].status !== "running" && !x.runs.some((r) => r.status === "starting"));
await wait(500);
p = await read();
console.log(p.runs.map((r) => `${r.userMessageId}:${r.status}:${r.queuePosition}:${r.queueHeld ?? ""}`).join(" "));
if (p.runs[0].status === "interrupted") {
  await start("start-a", a, await reviewedQueue(client, id));
  await until("second turn", (x) => x.runs.find((r) => r.id === a).status !== "queued");
  await command("stop-a", { type: "run.interrupt", runId: a, holdQueue: true });
  await until("end of the second turn", (x) => ["interrupted", "completed"].includes(x.runs.find((r) => r.id === a).status));
  p = await read();
  for (const q of p.runs.filter((r) => r.status === "queued")) await command(`cancel-${q.userMessageId}`, { type: "queued-run.cancel", runId: q.id });
  await command("resume-nothing", { type: "queue.resume" });
}
await command("archive", { type: "thread.archive" });
await start("start-archived", a);
await promote("promote-archived", a, first);
await edit("edit-archived", a, "x");
await wait(1500);
const db = new DatabaseSync(file, { readOnly: true, timeout: 5000 });
const rows = (sql) => db.prepare(sql).all();
writeFileSync(out, JSON.stringify({
  root, answers, outputs,
  events: rows("SELECT command_id, event_type, payload_json, metadata_json FROM orchestration_events WHERE stream_id = 'queue' ORDER BY sequence"),
  receipts: rows("SELECT command_id, status, error, command_type FROM orchestration_command_receipts ORDER BY rowid"),
  effects: rows("SELECT effect_id, command_id, effect_type, payload_json FROM orchestration_v2_effect_outbox ORDER BY rowid"),
}, null, 1));
db.close();
await client.close();
console.log("done");
process.exit(0);
