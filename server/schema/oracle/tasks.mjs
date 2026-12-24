// Makes scheduled tasks, changes them and lets them run, and writes down what a server answered,
// stored and sent to the model, to compare the official server with ours. The model is a stand-in.
// usage: node tasks.mjs ORIGIN TOKEN_FILE HOME_DIR WORK_DIR OUT_FILE PART    (PAIRING: a pairing token)
// PART is edits, runs, talks, busy or gates; each wants a server with a fresh home, so they can run side by side.
// PART leave prepares a home. Stop the server, run PART away, which needs no server, start the
// server again and run PART back: it tells what became of runs that were missed or cut short.
// The program for Codex comes from CODEX or the PATH. This script writes the home's settings.json.
import { existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { bearer, connect } from "./client.mjs";
import { reviewedQueue } from "./reviewed-queue.mjs";
import { startModel } from "./stand-in.mjs";

const [origin, tokenFile, homeDir, work, out, part] = process.argv.slice(2);
mkdirSync(work, { recursive: true });
const root = realpathSync(work);
const home = realpathSync(homeDir);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const rows = (sql, ...args) => {
  const d = new DatabaseSync(join(home, "userdata/statev2.sqlite"), { timeout: 5000 });
  try { return d.prepare(sql).all(...args); } finally { d.close(); }
};
const MINUTE = 60_000;
const DAY = 1440 * MINUTE;
const iso = (ms) => new Date(ms).toISOString();
const clock = (ms) => { const d = new Date(ms); return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };

if (part === "away") {
  // Each task's next run, or its cut run, as if the server had been off for a while.
  const now = Date.now();
  const due = (id, ms) => rows("UPDATE scheduled_tasks SET next_run_at = ? WHERE task_id = ?", iso(ms), id);
  const plan = (id, schedule) => rows("UPDATE scheduled_tasks SET schedule_json = ? WHERE task_id = ?", JSON.stringify(schedule), id);
  const daily = (id, ms) => (plan(id, { type: "fixed_time", timeOfDay: clock(ms) }), due(id, ms - (ms % MINUTE)));
  const once = (id, ms) => (plan(id, { type: "once", runAt: iso(ms) }), due(id, ms));
  due("hours", now - 7.5 * 60 * MINUTE);
  once("once", now - 3 * 60 * MINUTE);
  daily("missed", now - 30 * MINUTE);
  daily("late", now - 5 * MINUTE);
  daily("days", now - 5 * MINUTE);
  due("days", now - (now % MINUTE) - 3 * DAY - 5 * MINUTE);
  due("off", now - 60 * MINUTE);
  rows("UPDATE scheduled_tasks SET enabled = 0 WHERE task_id = 'off'");
  due("hook", now - 60 * MINUTE);
  due("odd", now - 60 * MINUTE);
  const cut = (id, began) => rows("UPDATE scheduled_tasks SET last_run_status = 'running', last_run_at = ?, updated_at = ?, last_run_error = NULL WHERE task_id = ?", iso(began), iso(began), id);
  const receipt = (id, began, how, kind = "message.dispatch") =>
    rows(`INSERT INTO orchestration_command_receipts (command_id, aggregate_kind, aggregate_id, accepted_at, result_sequence, status, error, command_type)
      VALUES (?, 'thread', 't', ?, 1, 'accepted', NULL, ?)`, `scheduled-task:${id}:${began}:${how}`, iso(began), kind);
  const began = now - 2 * MINUTE;
  for (const id of ["cut", "cut-sent", "cut-now"]) due(id, began - 1000);
  due("cut-ahead", now + 30 * MINUTE);
  for (const id of ["cut", "cut-sent", "cut-now", "cut-ahead", "cut-odd"]) cut(id, began);
  receipt("cut-sent", began, "scheduled");
  receipt("cut-now", began, "manual", "thread.create");
  for (const id of ["cut-day", "cut-day-sent"]) {
    daily(id, now - 4 * MINUTE);
    cut(id, now - 2 * MINUTE);
  }
  receipt("cut-day-sent", now - 2 * MINUTE, "scheduled");
  once("cut-once", now - 2 * MINUTE);
  cut("cut-once", now - 2 * MINUTE);
  console.log("away");
  process.exit(0);
}

const model = await startModel(root, home);
const client = await connect(origin, await bearer(origin, tokenFile, process.env.PAIRING));
const ok = (exit) => {
  if (exit._tag !== "Success") throw new Error(JSON.stringify(exit));
  return exit.value;
};
const one = { instanceId: "codex", model: "gpt-6-luna" };
const by = { createdBy: "user", creationSource: "web" };
const answers = [];
/** Times as minutes from now, for they never come out the same. */
const near = (at) => (at === null || at === undefined ? at : `${Math.round((Date.parse(at) - Date.now()) / MINUTE)} min`);
const shape = (task) => ({
  ...task, createdAt: "at", updatedAt: "at", nextRunAt: near(task.nextRunAt), lastRunAt: near(task.lastRunAt), webhook: undefined,
  ...(task.schedule?.type === "once" ? { schedule: { type: "once", runAt: near(task.schedule.runAt) } } : {}),
});
const shaped = (exit) => (exit._tag !== "Success" ? exit : { ok: exit.value?.task ? shape(exit.value.task) : exit.value?.tasks ? exit.value.tasks.map(shape) : exit.value });
const ask = async (name, tag, input = {}) => {
  const exit = await client.call(`scheduledTasks.${tag}`, input);
  answers.push({ name, exit: shaped(exit) });
  return exit;
};
/** The list as every client sees it, from the stream. */
const listed = async (name) => {
  let seen;
  const stream = client.stream("scheduledTasks.subscribe", {}, (lists) => (seen = lists.at(-1)));
  await until("the list came", () => seen);
  client.interrupt(stream);
  answers.push({ name, list: seen.tasks.map(shape), zone: seen.timeZone });
};
const task = (id, more = {}) => ({
  id, title: `Task ${id}`, prompt: `Do ${id}`, enabled: true, schedule: { type: "interval", everyMs: 60 * MINUTE }, projectId: "p", workspaceStrategy: { type: "root" },
  modelSelection: one, runtimeMode: "approval-required", interactionMode: "default", ...more,
});
const save = (id, more = {}, name = id) => ask(`save ${name}`, "upsert", task(id, more));
const stored = (id) => rows("SELECT * FROM scheduled_tasks WHERE task_id = ?", id)[0];
const command = (type, id, name, more = {}) => client.call("orchestration.dispatchCommand", { type, commandId: name, threadId: id, ...more });
const create = async (id, more = {}) =>
  ok(await command("thread.create", id, `new-${id}`, { ...by, projectId: "p", title: id, modelSelection: one, runtimeMode: "approval-required", interactionMode: "default", branch: null, worktreePath: null, ...more }));
let count = 0;
const say = async (id, text, more = {}) =>
  ok(await command("message.dispatch", id, `say-${++count}`, { ...by, messageId: `say-${count}`, text, attachments: [], dispatchMode: { type: "start_immediately" }, ...more }));
const until = async (what, test, limit = 40_000) => {
  const end = Date.now() + limit;
  while (Date.now() < end) {
    const found = await test();
    if (found) return found;
    await wait(100);
  }
  throw new Error(`waited in vain until ${what}`);
};
/** Every run is over, its checkpoint made, and no task waits for one. */
const quiet = () => until("all is quiet", () => rows(`
  SELECT 1 FROM orchestration_v2_projection_runs WHERE status NOT IN ('completed', 'failed', 'interrupted', 'cancelled', 'rolled_back')
  UNION ALL SELECT 1 FROM orchestration_v2_effect_outbox WHERE status IN ('pending', 'running')
  UNION ALL SELECT 1 FROM scheduled_tasks WHERE pending_outcome_message_id IS NOT NULL OR last_run_status = 'running'`).length === 0);
const ran = (id, times) => until(`${id} ran ${times} times`, () => stored(id)?.run_count >= times);
const putOff = (id) => until(`${id} was put off`, () => Date.parse(stored(id).next_run_at) > Date.now());
const turning = (id) => until("a turn runs", () => rows("SELECT 1 FROM orchestration_v2_projection_provider_turns WHERE thread_id = ? AND status = 'running'", id).length > 0);
/** Makes a task due, and tells the server that something changed. */
const due = async (id, ms = Date.now() - 1000) => {
  rows("UPDATE scheduled_tasks SET next_run_at = ? WHERE task_id = ?", iso(ms), id);
  await client.call("scheduledTasks.upsert", task("poke", { enabled: false, title: `Poke ${++count}` }));
};
const project = async (id, folder) => {
  mkdirSync(join(root, folder), { recursive: true });
  ok(await client.call("projects.mutate", { commandId: `project-${id}`, projectId: id, type: "project.create", title: folder, workspaceRoot: join(root, folder) }));
};

const parts = {
  async edits() {
    const seen = [];
    const stream = client.stream("scheduledTasks.subscribe", {}, (lists) => seen.push(...lists.map((l) => l.tasks.map((t) => t.id))));
    await project("q", "other");
    await create("here");
    await create("put-away");
    ok(await command("thread.archive", "put-away", "archive"));
    await create("elsewhere", { projectId: "q" });
    const fixed = (timeOfDay, weekdays) => ({ schedule: { type: "fixed_time", timeOfDay, ...(weekdays ? { weekdays } : {}) } });
    const at = (ms) => ({ schedule: { type: "once", runAt: iso(Date.now() + ms) } });
    await save("a");
    await save("a", { title: "  Renamed  ", prompt: " x \n" }, "renamed");
    await save("a", { schedule: { type: "interval", everyMs: 5 * MINUTE } }, "interval");
    await save("a", { schedule: { type: "interval", everyMs: 1000 } }, "too often");
    await save("a", fixed("25:00"), "no such time");
    await save("a", fixed(" 9:30 ", [1, 3]), "weekdays");
    await save("a", fixed("09:30", [3, 1]), "the same weekdays");
    await save("a", fixed("09:30", [7]), "no such day");
    await save("a", at(DAY), "tomorrow");
    await save("a", at(-DAY), "yesterday");
    await save("a", { ...at(-DAY), enabled: false }, "yesterday, off");
    await ask("too late", "setEnabled", { id: "a", enabled: true });
    await save("a", { schedule: { type: "once", runAt: "2099-02-30T10:00:00Z" } }, "no such date");
    await save("a", {}, "hourly again");
    await ask("on already", "setEnabled", { id: "a", enabled: true });
    await ask("off", "setEnabled", { id: "a", enabled: false });
    await ask("on", "setEnabled", { id: "a", enabled: true });
    await save("a", { title: " " }, "no title");
    await save("a", { prompt: "" }, "no prompt");
    await save("a", { gateScript: "true" }, "gate");
    await save("a", {}, "gate kept");
    await save("a", { gateScript: null }, "gate gone");
    await save("a", { sendMode: "auto", threadId: "here" }, "bound");
    await save("a", {}, "still bound");
    await save("a", { threadMode: "fresh_session" }, "fresh");
    await save("a", { projectId: "q" }, "moved away");
    await save("a", { threadId: "here", projectId: "q" }, "wrong project");
    await save("a", { threadId: "elsewhere", projectId: "q" }, "right project");
    await save("a", { unbindThread: true, projectId: "q" }, "unbound");
    await save("a", { threadMode: "new_thread", threadId: "here" }, "new thread each time");
    await save("a", { threadId: "here" }, "continues");
    await save("b", { threadId: "put-away" });
    await save("b", { threadId: "nobody" });
    await save("b", { threadId: "here", threadMode: "new_thread" });
    await save("b", { requireExisting: true, title: "There" });
    await save("c", { requireExisting: true, title: "Not there" });
    await save("d", { workspaceStrategy: { type: "worktree", baseRef: "main" } }, "worktree without git");
    const agent = { createdBy: "agent", creationSource: "mcp", createdFrom: { threadId: "here" } };
    await save("d", agent, "maker stays");
    await save("e", agent, "by an agent");
    await ask("from a command", "upsert", { ...task("x"), id: undefined, commandId: "make-it" });
    await ask("no such task", "setEnabled", { id: "zz", enabled: true });
    await ask("run no such task", "runNow", { id: "zz" });
    await ask("token of an hourly task", "rotateWebhookToken", { id: "a" });
    await ask("deliveries", "listWebhookDeliveries", { id: "a" });
    await ask("no such delivery", "getWebhookDelivery", { id: "a", deliveryId: "zz" });
    await save("f", { schedule: { type: "webhook", signature: null, maxDeliveryAgeMinutes: null }, enabled: false }, "webhook, off");
    await save("g", { threadId: "here" });
    ok(await command("thread.delete", "here", "delete"));
    await until("its tasks are gone", () => !stored("g"));
    await ask("delete", "delete", { id: "b" });
    await ask("delete again", "delete", { id: "b" });
    await wait(300);
    client.interrupt(stream);
    return { last: seen.at(-1), first: seen[0] };
  },
  async runs() {
    await create("busy");
    await save("now");
    await ask("now", "runNow", { id: "now" });
    await quiet();
    await listed("list after");
    await save("soon", { schedule: { type: "once", runAt: iso(Date.now() + 5000) }, title: "Soon" });
    await until("the one-time task is gone", () => !stored("soon"));
    await save("every", { schedule: { type: "interval", everyMs: 10 * MINUTE } });
    await due("every", Date.now() - 25.5 * MINUTE);
    await ran("every", 1);
    await quiet();
    await save("gone", { projectId: "nowhere" });
    await ask("no project", "runNow", { id: "gone" });
    await save("put-away", { threadId: "busy" });
    ok(await command("thread.archive", "busy", "archive"));
    await ask("archived", "runNow", { id: "put-away" });
    await due("put-away");
    await ran("put-away", 2);
    ok(await command("thread.unarchive", "busy", "unarchive"));
    await save("tree", { workspaceStrategy: { type: "worktree", baseRef: "main" } });
    await ask("worktree without git", "runNow", { id: "tree" });
    await quiet();
  },
  async talks() {
    await save("goes-on", { threadMode: "continue", schedule: { type: "interval", everyMs: 5 * MINUTE } });
    for (let i = 1; i < 3; i++) {
      await due("goes-on");
      await ran("goes-on", i);
      await quiet();
    }
    await save("fresh", { threadMode: "fresh_session" });
    for (let i = 1; i < 4; i++) {
      await ask(`fresh ${i}`, "runNow", { id: "fresh" });
      await quiet();
    }
    const thread = stored("fresh").thread_id;
    const talk = async (text, more) => (await say(thread, text, more), quiet());
    await talk("the user goes on");
    await ask("fresh after the user", "runNow", { id: "fresh" });
    await quiet();
    await talk("the user again");
    await talk("cleared", { freshContext: true });
    await talk("after clearing");
  },
  async busy() {
    await create("busy");
    await save("queues", { threadId: "busy" });
    await save("joins", { threadId: "busy", sendMode: "auto" });
    await say("busy", "SLOW work");
    await turning("busy");
    await ask("queues", "runNow", { id: "queues" });
    await due("queues");
    await putOff("queues");
    await ask("joins", "runNow", { id: "joins" });
    await quiet();
    // Stopping holds what waits.
    await say("busy", "SLOW again");
    await turning("busy");
    await ask("queues again", "runNow", { id: "queues" });
    const running = () => rows("SELECT run_id FROM orchestration_v2_projection_runs WHERE thread_id = 'busy' AND status = 'running'")[0];
    ok(await command("run.interrupt", "busy", "stop", { runId: running().run_id, holdQueue: true }));
    await until("the queue is held", () => rows("SELECT 1 FROM orchestration_v2_projection_runs WHERE thread_id = 'busy' AND json_extract(payload_json, '$.queueHeld') = 1").length > 0);
    await due("queues");
    await putOff("queues");
    await listed("held");
    ok(await command("queue.resume", "busy", "resume", await reviewedQueue(client, "busy")));
    await quiet();
    await listed("sent");
    await save("stopped", { threadId: "busy", prompt: "SLOW task" });
    await ask("stopped", "runNow", { id: "stopped" });
    await turning("busy");
    ok(await command("run.interrupt", "busy", "stop-task", { runId: (await until("it runs", running)).run_id }));
    await quiet();
  },
  async gates() {
    await save("passes", { gateScript: "pwd > ran-here; test -d ." });
    await save("fails", { gateScript: "exit 3" });
    await save("missing", { gateScript: "no-such-program" });
    await save("nowhere", { gateScript: "true", workspaceStrategy: { type: "existing_worktree", worktreePath: join(root, "not-there") } });
    for (const id of ["passes", "fails", "missing", "nowhere"]) await due(id);
    await ran("passes", 1);
    for (const id of ["fails", "missing", "nowhere"]) await putOff(id);
    await quiet();
    await ask("by hand", "runNow", { id: "fails" });
    await quiet();
    // A change while the command runs wins.
    await save("changed", { gateScript: "echo x >> changed-ran; sleep 3; true" });
    await due("changed");
    await until("the command runs", () => existsSync(join(root, "project/changed-ran")));
    await save("changed", { gateScript: "exit 1", title: "Changed meanwhile" });
    await putOff("changed");
    await wait(4000);
  },
  async leave() {
    await create("t");
    for (const id of ["hours", "missed", "late", "days", "off", "cut", "cut-sent", "cut-now", "cut-ahead", "cut-day", "cut-day-sent", "odd", "cut-odd"]) await save(id);
    for (const id of ["once", "cut-once"]) await save(id, { schedule: { type: "once", runAt: iso(Date.now() + DAY) } });
    await save("hook", { enabled: false, schedule: { type: "webhook", signature: null, maxDeliveryAgeMinutes: null } });
    rows("UPDATE scheduled_tasks SET model_selection_json = 'nonsense' WHERE task_id IN ('odd', 'cut-odd')");
    rows("UPDATE scheduled_tasks SET thread_mode = 'continue' WHERE task_id = 'cut-now'");
  },
  async back() {
    await wait(8000);
    await quiet();
    await wait(1000);
  },
};
if (part !== "back") await project("p", "project");
const more = await parts[part]().catch((why) => {
  console.log(JSON.stringify(answers.slice(-2), null, 1));
  console.log(JSON.stringify(rows("SELECT task_id, next_run_at, last_run_status, last_run_error, run_count, pending_outcome_message_id FROM scheduled_tasks"), null, 1));
  throw why;
});
await wait(300);
if (part !== "leave") {
  const payloads = (table, more = "", order = "rowid") => rows(`SELECT payload_json FROM orchestration_v2_projection_${table} ${more} ORDER BY ${order}`).map((r) => JSON.parse(r.payload_json));
  const keep = ({ created_at, updated_at, webhook_token, next_run_at, last_run_at, schedule_json, ...r }) =>
    ({ ...r, next_run_at: near(next_run_at), last_run_at: near(last_run_at), schedule: JSON.parse(schedule_json).type === "once" ? "once" : schedule_json });
  writeFileSync(out, JSON.stringify({
    root, answers, more, asked: model.asked.filter((a) => a.kind === "turn"),
    tasks: rows("SELECT * FROM scheduled_tasks WHERE task_id <> 'poke' ORDER BY task_id").map(keep),
    messages: payloads("messages", "WHERE role = 'user'"), runs: payloads("runs"), items: payloads("turn_items", "WHERE type = 'user_message'"),
    threads: payloads("threads"), talks: payloads("provider_threads"),
    receipts: rows("SELECT command_id, status, error, command_type FROM orchestration_command_receipts WHERE command_id LIKE 'scheduled-%' ORDER BY rowid"),
  }));
}
console.log(`${part}: ${answers.length} answers, ${model.asked.length} prompts`);
client.close();
model.close();
