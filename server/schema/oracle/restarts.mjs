// What goes on by itself after a restart, and what does not: the same threads on the official server
// and on ours, which then end or are killed in the middle of the work and start again.
// usage: node restarts.mjs OUR_T3 OFFICIAL_T3 WORK_DIR PORT PART
// PART is term (ended as asked), kill (killed), twice (killed again while the work goes on) or loop
// (killed whenever it goes on, until it does not). PORT and the next are used, and both + 1000.
import { existsSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { compare, plant, Side } from "./sides.mjs";

const [ours, official, workDir, firstPort, part = "term"] = process.argv.slice(2);
mkdirSync(workDir, { recursive: true });
const work = realpathSync(resolve(workDir));
if (/\/\.t3\/userdata/.test(work) || existsSync(join(work, "ours"))) throw new Error("wants a new folder");
const model = { instanceId: "codex", model: "gpt-6-luna" };
const loop = part === "loop";
/** Threads in the middle of a turn, or after one. */
const busy = loop ? ["slow"] : ["slow", "again", "gone", "halted", "settled", "put-off", "other-project"];
const resting = loop ? [] : ["awaits", "serves", "idle"];
const waiting = loop ? [] : ["asks", "wants"];

async function begin(s) {
  plant(s);
  for (const id of ["p", "q"]) {
    if (id === "q") mkdirSync(join(s.root, "q"));
    await s.call("projects.mutate", { commandId: `project-${id}`, projectId: id, type: "project.create", title: id, workspaceRoot: join(s.root, id) });
  }
  mkdirSync(join(s.root, "gone"));
  const make = (id, more = {}) => s.command("thread.create", id, `new-${id}`, { createdBy: "user", creationSource: "web", projectId: "p", title: id, modelSelection: model, runtimeMode: "full-access", interactionMode: "default", branch: null, worktreePath: null, ...more });
  const special = { gone: { worktreePath: join(s.root, "gone") }, "other-project": { projectId: "q" }, asks: { interactionMode: "plan" }, wants: { runtimeMode: "approval-required" } };
  for (const id of [...busy, ...resting, ...waiting]) await make(id, special[id]);
  await Promise.all([...resting, ...(loop ? [] : ["again"])].map((id) => s.say(id, `first-${id}`, `hello ${id}`)));
  await s.until("the first turns are over", () => [...resting, ...(loop ? [] : ["again"])].every((id) => s.runs(id)[0] === "completed"));
}

/** Work that an agent left in the background, as its process would have reported it. */
function open(s, thread, tasks) {
  const run = s.rows("SELECT run_id FROM orchestration_v2_projection_runs WHERE thread_id = ? ORDER BY ordinal DESC LIMIT 1", thread)[0].run_id;
  s.rows("UPDATE orchestration_v2_projection_provider_threads SET payload_json = json_set(payload_json, '$.pendingBackgroundTasks', json(?)) WHERE thread_id = ?", JSON.stringify(tasks.map((t) => ({ ...t, runId: run }))), thread);
}

async function leave(s) {
  s.model.long = 40_000;
  await Promise.all([...waiting.map((id) => s.say(id, `more-${id}`, id === "asks" ? "ASK" : "RUN"))]);
  const open_requests = () => s.rows("SELECT 1 FROM orchestration_v2_projection_runtime_requests WHERE status = 'pending'").length;
  await s.until("both questions came", () => open_requests() === waiting.length);
  await Promise.all(busy.map((id) => s.say(id, `slow-${id}`, `SLOW ${id}`)));
  await s.until("all turns run", () => s.rows("SELECT 1 FROM orchestration_v2_projection_provider_turns WHERE status = 'running'").length === busy.length + waiting.length && heard(s, /SLOW/) === busy.length);
  if (loop) return;
  await s.say("again", "wait-again", "waiting", { dispatchMode: { type: "queue_after_active" } });
  await s.command("run.interrupt", "halted", "halt", { runId: s.rows("SELECT run_id FROM orchestration_v2_projection_runs WHERE thread_id = 'halted'")[0].run_id });
  await s.until("the stopped turn ended", () => s.runs("halted")[0] === "interrupted");
  await s.command("thread.snooze", "put-off", "snooze", { snoozedUntil: new Date(Date.now() + 3_600_000).toISOString() }).catch(() => {});
  open(s, "awaits", [{ taskId: "job", kind: "background_task", description: "Indexing" }]);
  open(s, "serves", [{ taskId: "job", kind: "command", description: "npm run dev" }]);
}

/** How many prompts of the kind the model of this server got. */
const heard = (s, kind) => s.model.asked.filter((a) => a.kind === "turn" && kind.test(a.talk.at(-1))).length;

/** What each thread did and what the model heard. */
function told(s, prompts) {
  const out = {};
  for (const id of [...busy, ...resting, ...waiting]) {
    const runs = s.rows("SELECT run_id, payload_json FROM orchestration_v2_projection_runs WHERE thread_id = ? ORDER BY ordinal", id).map((r) => JSON.parse(r.payload_json));
    const place = (run) => (run ? (runs.find((r) => r.id === run)?.ordinal ?? "elsewhere") : null);
    out[id] = {
      runs: runs.map((r) => ({ status: r.status, from: place(r.restartContinuationOfRunId), held: r.queueHeld ?? null, began: Boolean(r.startedAt), lost: r.restartCancelledBackgroundWork?.map((w) => w.label) ?? null })),
      thread: s.rows("SELECT payload_json FROM orchestration_v2_projection_threads WHERE thread_id = ?", id).map((r) => JSON.parse(r.payload_json)).map((t) => [t.settledOverride ?? null, Boolean(t.snoozedUntil), Boolean(t.lastVisitedAt)])[0],
      items: s.rows("SELECT payload_json FROM orchestration_v2_projection_turn_items WHERE thread_id = ? AND type <> 'reasoning' ORDER BY ordinal", id).map((r) => JSON.parse(r.payload_json))
        .map((i) => ({ run: place(i.runId), type: i.type, status: i.status, title: i.title, text: i.text ?? i.message ?? i.failure?.message ?? null, summary: i.summary ?? null, detail: i.detail ?? null, outcome: i.outcome ?? null, source: i.source ?? null })),
      messages: s.rows("SELECT payload_json FROM orchestration_v2_projection_messages WHERE thread_id = ? AND json_extract(payload_json, '$.role') = 'user' ORDER BY rowid", id).map((r) => JSON.parse(r.payload_json))
        .map(({ id, text, createdBy, creationSource, notification }) => ({ id: id.replace(/(?<=ordinal%3A)\d+|(?<=ordinal:)\d+/, "N"), text, createdBy, creationSource, notification: notification ?? null })),
      talks: s.rows("SELECT payload_json FROM orchestration_v2_projection_provider_threads WHERE thread_id = ? AND json_extract(payload_json, '$.ownerNodeId') IS NULL", id).map((r) => JSON.parse(r.payload_json)).map((t) => [t.status, t.firstRunOrdinal, t.lastRunOrdinal]),
      requests: s.rows("SELECT payload_json FROM orchestration_v2_projection_runtime_requests WHERE thread_id = ?", id).map((r) => JSON.parse(r.payload_json)).map((r) => [r.kind, r.status, r.responseCapability.type]),
      goesOn: s.rows("SELECT effect_id, command_id, status, attempt_count, json_extract(payload_json, '$.processLossCount') AS crashes FROM orchestration_v2_effect_outbox WHERE thread_id = ? AND (effect_type = 'provider-runtime.continue' OR command_id LIKE 'command:restart-resend:%') ORDER BY rowid", id)
        .map((e) => ({ ...e, command_id: e.command_id.replace(/:20\d\d-.*|:\d+$/, "").replace(/^(command:runtime-reconcile:startup).*/, "$1") })),
    };
  }
  out.heard = prompts.sort();
  return s.plain(out);
}

const programs = { ours, official };
const both = await Promise.all(["official", "ours"].map(async (kind, n) => {
  const s = new Side(programs, kind, join(work, kind), Number(firstPort) + n, { projectSettingsOverrides: { q: { continueThreadsAfterServerUpdate: false } } });
  s.waiting = [...waiting, "gone"];
  const prompts = [];
  const down = async (signal) => {
    prompts.push(...s.model.asked.filter((a) => a.kind === "turn").map((a) => a.talk.join("\n")));
    await s.down(signal);
  };
  await s.up();
  await begin(s);
  await leave(s);
  await down(part === "term" ? "SIGTERM" : "SIGKILL");
  rmSync(join(s.root, "gone"), { recursive: true, force: true });
  const again = /Continue where you left off/;
  for (let round = 1; round <= (loop ? 6 : part === "twice" ? 1 : 0); round++) {
    await s.up();
    Object.assign(s.model, { slow: again, long: 40_000 });
    for (const end = Date.now() + 15_000; Date.now() < end && (heard(s, again) < (loop ? 1 : 3) || !busy.every((id) => (loop ? s.runs(id).at(-1) === "running" : s.runs(id).at(-1) !== "starting"))); ) await sleep(20);
    const went = heard(s, again);
    await down("SIGKILL");
    if (went === 0) break;
  }
  await s.up();
  await sleep(1500);
  await s.quiet();
  await sleep(500);
  const first = told(s, prompts.concat(s.model.asked.filter((a) => a.kind === "turn").map((a) => a.talk.join("\n"))));
  // The next message of the user comes after all of it.
  await Promise.all([...busy, ...resting].filter((id) => id !== "gone").map((id) => s.say(id, `after-${id}`, `hello after ${id}`)));
  await sleep(500);
  await s.quiet();
  await down("SIGTERM");
  return { first, then: told(s, prompts) };
}));
// The official server starts a run there that fails, and tries twice more. Ours says that the folder is gone.
for (const [n, kind] of ["official", "ours"].entries()) if (!loop) for (const when of ["first", "then"]) {
  console.log(`${kind}, folder gone, ${when}: ${both[n][when].gone.runs.map((r) => r.status).join(", ")}`);
  delete both[n][when].gone;
  // The official server notes a run of a project with the setting off, and leaves it when it starts.
  delete both[n][when]["other-project"].goesOn;
}
let bad = 0;
for (const when of ["first", "then"]) bad += compare(work, `${part}, ${when}`, both[0][when], both[1][when]);
process.exit(bad ? 1 : 0);
