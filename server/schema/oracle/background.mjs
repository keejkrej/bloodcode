// Work that an agent left running in the background when the server restarts, or when the user
// stops a thread at rest, on any server, for comparing two of them.
// usage: node background.mjs ORIGIN TOKEN_FILE HOME WORK_DIR OUT PART
// PART leave prepares threads on a fresh home. Stop the server, run PART away, which writes the
// open work into the database, start the server again and run PART back.
// This script writes the home's settings.json.
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { bearer, connect } from "./client.mjs";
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
const put = (table, row) => rows(`INSERT INTO ${table} (${Object.keys(row).join(", ")}) VALUES (${Object.keys(row).map(() => "?").join(", ")})`, ...Object.values(row));

/** Opens work of a thread's last run, as an agent's process would have reported it. */
const open = (thread, kinds, tasks = []) => {
  const last = JSON.parse(rows("SELECT payload_json FROM orchestration_v2_projection_turn_items WHERE thread_id = ? AND type = 'assistant_message' ORDER BY ordinal DESC LIMIT 1", thread)[0].payload_json);
  const now = new Date().toISOString();
  kinds.forEach((kind, i) => {
    const name = `${thread}-${kind.name}`;
    const nodeId = `node:made:${name}`;
    const { name: _, node, ...rest } = kind;
    const item = {
      id: `turn-item:made:${name}`, threadId: thread, runId: last.runId, nodeId, providerThreadId: last.providerThreadId, providerTurnId: last.providerTurnId,
      nativeItemRef: { driver: "codex", nativeId: `native-${name}`, strength: "strong" }, parentItemId: null, ordinal: last.ordinal + 10 + i, status: "running", title: null,
      startedAt: now, completedAt: null, updatedAt: now, ...rest,
    };
    put("orchestration_v2_projection_turn_items", { turn_item_id: item.id, thread_id: thread, run_id: item.runId, node_id: nodeId, provider_thread_id: item.providerThreadId, provider_turn_id: item.providerTurnId,
      ordinal: item.ordinal, type: item.type, status: "running", updated_at: now, payload_json: JSON.stringify(item) });
    put("orchestration_v2_turn_item_positions", { thread_id: thread, turn_item_id: item.id, ordinal: 9000 + i });
    const run = JSON.parse(rows("SELECT payload_json FROM orchestration_v2_projection_runs WHERE run_id = ?", last.runId)[0].payload_json);
    const made = { id: nodeId, threadId: thread, runId: last.runId, parentNodeId: run.rootNodeId, rootNodeId: run.rootNodeId, kind: item.type === "subagent" ? "subagent" : "tool_call", status: "running", countsForRun: false,
      providerThreadId: item.providerThreadId, providerTurnId: item.providerTurnId, nativeItemRef: item.nativeItemRef, runtimeRequestId: null, checkpointScopeId: null, startedAt: now, completedAt: null };
    const columns = rows("SELECT name FROM pragma_table_info('orchestration_v2_projection_nodes')").map((r) => r.name);
    const all = { node_id: nodeId, thread_id: thread, run_id: last.runId, parent_node_id: run.rootNodeId, root_node_id: run.rootNodeId, kind: made.kind, status: "running", started_at: now, payload_json: JSON.stringify(made) };
    put("orchestration_v2_projection_nodes", Object.fromEntries(Object.entries(all).filter(([k]) => columns.includes(k))));
  });
  if (tasks.length > 0) rows("UPDATE orchestration_v2_projection_provider_threads SET payload_json = json_set(payload_json, '$.pendingBackgroundTasks', json(?)) WHERE thread_id = ?", JSON.stringify(tasks.map((t) => ({ ...t, runId: last.runId }))), thread);
};
const shell = (name, input, more = {}) => ({ name, type: "command_execution", input, ...more });
const tool = (name, toolName, input, more = {}) => ({ name, type: "dynamic_tool", toolName, input, ...more });

if (part === "away") {
  open("told", [
    shell("server", "npm   run dev"), shell("tests", "npm test", { completionWake: "always" }), shell("watch", `tail -f ${"x".repeat(200)}`, { monitor: true }),
    tool("wait", "wait", { persistent: true }), tool("titled", "build", {}, { title: "Build it" }),
  ], [{ taskId: "native-told-server", kind: "command", awaited: true }, { taskId: "job-1", kind: "background_task", description: "Indexing" }, { taskId: "job-2", kind: "monitor" }, { taskId: "job-3", kind: "command", description: "in a subagent", parentTaskId: "sub-1" }]);
  open("many", Array.from({ length: 13 }, (_, i) => shell(`s${i}`, `job ${i}`)));
  open("compacted", [shell("one", "sleep 9")]);
  console.log("away");
  process.exit(0);
}

const model = await startModel(root, home);
const settings = join(home, "userdata/settings.json");
writeFileSync(settings, JSON.stringify({ ...JSON.parse(readFileSync(settings, "utf8")), continueThreadsAfterServerUpdate: false }));
const client = await connect(origin, await bearer(origin, tokenFile, process.env.PAIRING));
const ok = (exit) => { if (exit._tag !== "Success") throw new Error(JSON.stringify(exit)); return exit.value; };
const by = { createdBy: "user", creationSource: "web" };
const command = (type, id, name, more = {}) => client.call("orchestration.dispatchCommand", { type, commandId: `${part}-${name}`, threadId: id, ...more });
const runs = (id) => rows("SELECT run_id, status, payload_json FROM orchestration_v2_projection_runs WHERE thread_id = ? ORDER BY ordinal", id);
const waitFor = async (what, test) => {
  for (const end = Date.now() + 40_000; Date.now() < end; await wait(50)) if (await test()) return;
  throw new Error(`waited in vain until ${what}`);
};
const say = async (id, text) => {
  const n = runs(id).length + 1;
  ok(await command("message.dispatch", id, `say-${id}-${n}`, { ...by, messageId: `${part}-say-${id}-${n}`, text, attachments: [], dispatchMode: { type: "start_immediately" } }));
  await waitFor(`${id} rested`, () => { const r = runs(id); return r.length >= n && r.every((x) => !["queued", "preparing", "starting", "running", "waiting"].includes(x.status)); });
};
const before = ["told", "many", "compacted"];
const now = ["halted", "stopped-held", "idle"];

if (part === "leave") {
  const folder = join(root, "p");
  mkdirSync(folder);
  ok(await client.call("projects.mutate", { commandId: "project", projectId: "p", type: "project.create", title: "p", workspaceRoot: folder }));
  for (const id of [...before, ...now]) ok(await command("thread.create", id, `new-${id}`, { ...by, projectId: "p", title: id, modelSelection: { instanceId: "codex", model: "gpt-6-luna" }, runtimeMode: "full-access", interactionMode: "default", branch: null, worktreePath: null }));
  await Promise.all(before.map((id) => say(id, "hello")));
  console.log("left");
} else {
  await wait(1000);
  await Promise.all([
    (async () => { await say("told", "first"); await say("told", "second"); })(),
    say("many", "first"),
    (async () => { await say("compacted", "/status"); await say("compacted", "first"); })(),
    ...now.map((id) => say(id, "hello")),
  ]);
  const answers = [];
  const halt = async (id, more = {}) => {
    const run = runs(id).at(-1).run_id;
    const exit = await command("run.interrupt", id, `halt-${id}`, { runId: run, ...more });
    answers.push({ id, tag: exit._tag, why: exit.cause?.[0]?.error?.detail ?? exit.cause?.[0]?.error?.cause?.cause ?? null });
    await waitFor(`the work of ${id} ended`, () => rows("SELECT 1 FROM orchestration_v2_projection_turn_items WHERE thread_id = ? AND status = 'running'", id).length === 0);
    await wait(1000);
  };
  open("halted", [shell("server", "npm run dev"), tool("wait", "wait", {})]);
  open("stopped-held", [shell("server", "npm run dev")]);
  for (const [id, more] of [["halted", {}], ["stopped-held", { holdQueue: true, reason: "enough" }], ["idle", {}]]) await halt(id, more);
  await Promise.all(["halted", "stopped-held"].map((id) => say(id, "after")));
  const threads = [...before, ...now].map((id) => ({
    id,
    runs: runs(id).map((r) => JSON.parse(r.payload_json)).map((r) => ({ status: r.status, lost: r.restartCancelledBackgroundWork ?? null })),
    items: rows("SELECT type, status, payload_json FROM orchestration_v2_projection_turn_items WHERE thread_id = ? AND type <> 'reasoning' ORDER BY ordinal", id).map((r) => `${r.type} ${r.status} ${JSON.parse(r.payload_json).message ?? ""}`),
    nodes: rows("SELECT kind, status FROM orchestration_v2_projection_nodes WHERE thread_id = ? AND node_id LIKE 'node:made:%' ORDER BY node_id", id).map((r) => `${r.kind} ${r.status}`),
    tasks: rows("SELECT payload_json FROM orchestration_v2_projection_provider_threads WHERE thread_id = ?", id).map((r) => JSON.parse(r.payload_json).pendingBackgroundTasks),
  }));
  const talks = model.asked.filter((a) => a.kind === "turn").map((a) => a.talk.join("\n")).sort();
  writeFileSync(out, JSON.stringify({ root, answers, threads, talks }, null, 1));
  console.log(`${answers.length} stops`);
}
client.close?.();
model.close();
process.exit(0);
