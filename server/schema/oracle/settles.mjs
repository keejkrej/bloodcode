// Which threads settle by themselves, on any server, for comparing two of them.
// usage: node settles.mjs ORIGIN TOKEN_FILE HOME WORK_DIR OUT PART
// PART leave makes threads on a fresh home. Stop the server, run PART away, which ages them and
// needs no server, start the server again and run PART back: it tells which threads settled.
// PART groups needs a fresh home of its own and shows how threads share groups.
// The program for Codex comes from CODEX or the PATH. This script writes the home's settings.json.
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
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
const DAY = 86_400_000;
const iso = (ms) => new Date(ms).toISOString();
// Whole days before a fixed point, so that two servers get the same times.
const base = Math.floor(Date.now() / DAY) * DAY;
const ago = (days) => iso(base - days * DAY);
const names = ["old", "young", "pinned", "kept", "active", "asleep", "woken", "slept", "merged", "closed", "merged-before", "seen", "open", "branch", "talked", "child", "child-busy", "orphan", "away-from-home"];

if (part === "away") {
  const age = (id, days, more = {}) => {
    const at = ago(days);
    const [{ payload_json }] = rows("SELECT payload_json FROM orchestration_v2_projection_threads WHERE thread_id = ?", id);
    rows("UPDATE orchestration_v2_projection_threads SET payload_json = ?, created_at = ?, updated_at = ? WHERE thread_id = ?",
      JSON.stringify({ ...JSON.parse(payload_json), createdAt: at, updatedAt: at, ...more }), at, at, id);
  };
  // The host does not exist, so no server can ask a real one.
  const pull = (state, ended, source = "created", linked = 10) => ({
    pullRequests: [{ host: "git.invalid", repository: "nobody/nothing", number: 1, url: "https://git.invalid/nobody/nothing/pull/1", source, linkedAt: ago(linked), stack: null,
      snapshot: { state, title: "x", headBranch: "h", baseBranch: "b", isDraft: false, updatedAt: ago(ended), closedAt: state === "closed" ? ago(ended) : null, mergedAt: state === "merged" ? ago(ended) : null, syncedAt: iso(Date.now()) } }],
  });
  age("old", 10);
  age("young", 2);
  age("pinned", 10, { pinnedAt: ago(9), pinOrderKey: "a0" });
  age("kept", 10, { autoSettleDisabledAt: ago(9) });
  age("active", 10, { settledOverride: "active", unsettledAt: ago(9) });
  age("asleep", 10, { snoozedAt: ago(9), snoozedUntil: ago(-9) });
  age("woken", 10, { snoozedAt: ago(9), snoozedUntil: ago(2) });
  age("slept", 20, { snoozedAt: ago(19), snoozedUntil: ago(12) });
  age("merged", 3, pull("merged", 1, "created", 2));
  age("closed", 3, pull("closed", 1, "created", 2));
  age("merged-before", 3, pull("merged", 2, "created", 1));
  age("seen", 3, pull("merged", 1, "agent", 2));
  age("open", 10, pull("open", 1, "created", 9));
  age("branch", 10, { branch: "somewhere" });
  age("talked", 30);
  age("away-from-home", 10, { worktreePath: join(root, "gone") });
  const under = (parent, relationshipToParent = "subagent") => ({ lineage: { rootThreadId: parent, parentThreadId: parent, relationshipToParent } });
  age("child", 1, under("old"));
  age("child-busy", 1, under("young"));
  age("orphan", 1, under("nobody"));
  // The conversation is as old as the days say, its thread older.
  const talk = ago(9);
  rows("UPDATE orchestration_v2_projection_messages SET updated_at = ?1, payload_json = json_set(payload_json, '$.createdAt', ?1, '$.updatedAt', ?1) WHERE thread_id = 'talked'", talk);
  rows("UPDATE orchestration_v2_projection_runs SET requested_at = ?1, completed_at = ?1, payload_json = json_set(payload_json, '$.requestedAt', ?1, '$.startedAt', ?1, '$.completedAt', ?1) WHERE thread_id = 'talked'", talk);
  console.log("away");
  process.exit(0);
}

const model = await startModel(root, home);
const client = await connect(origin, await bearer(origin, tokenFile, process.env.PAIRING));
const ok = (exit) => { if (exit._tag !== "Success") throw new Error(JSON.stringify(exit)); return exit.value; };
const by = { createdBy: "user", creationSource: "web" };
const command = (type, id, name, more = {}) => client.call("orchestration.dispatchCommand", { type, commandId: name, threadId: id, ...more });
const waitFor = async (what, test) => {
  for (const end = Date.now() + 40_000; Date.now() < end; await wait(100)) if (await test()) return;
  throw new Error(`waited in vain until ${what}`);
};
if (part === "leave") {
  mkdirSync(join(root, "p"), { recursive: true });
  ok(await client.call("projects.mutate", { commandId: "project", projectId: "p", type: "project.create", title: "p", workspaceRoot: join(root, "p") }));
  for (const id of names) ok(await command("thread.create", id, `new-${id}`, { ...by, projectId: "p", title: id, modelSelection: { instanceId: "codex", model: "gpt-6-luna" }, runtimeMode: "approval-required", interactionMode: "default", branch: null, worktreePath: null }));
  ok(await command("message.dispatch", "talked", "say", { ...by, messageId: "say", text: "hello", attachments: [], dispatchMode: { type: "start_immediately" } }));
  await waitFor("the turn ended", () => rows("SELECT 1 FROM orchestration_v2_projection_runs WHERE status = 'completed'").length > 0
    && rows("SELECT 1 FROM orchestration_v2_effect_outbox WHERE status IN ('pending', 'running')").length === 0);
} else if (part === "groups") {
  mkdirSync(join(root, "p"), { recursive: true });
  ok(await client.call("projects.mutate", { commandId: "project", projectId: "p", type: "project.create", title: "p", workspaceRoot: join(root, "p") }));
  const create = (id, more = {}) => command("thread.create", id, `new-${id}`, { ...by, projectId: "p", title: `Thread  ${id}`, modelSelection: { instanceId: "codex", model: "gpt-6-luna" }, runtimeMode: "approval-required", interactionMode: "default", branch: null, worktreePath: null, ...more });
  const answers = [];
  const note = (name, exit) => answers.push({ name, tag: exit._tag, why: exit.cause?.[0]?.error?.detail ?? exit.cause?.[0]?.error?.cause?.cause ?? null });
  const group = { id: "g1", name: "One" };
  let n = 0;
  const set = async (name, id, more) => note(name, await command("thread.group.set", id, `set-${++n}`, more));
  note("made while off", await create("off", { group }));
  await set("set while off", "off", { group });
  ok(await client.call("server.updateSettings", { patch: { threadGroupsEnabled: true } }));
  await wait(500);
  note("made in a group", await create("a", { group }));
  for (const id of ["b", "c", "d", "source"]) await create(id);
  await set("joins", "b", { group, expectedGroup: null });
  await set("again", "b", { group });
  await set("wrong guess", "b", { group: null, expectedGroup: { id: "g2", name: "One" } });
  await set("an icon", "b", { group: { ...group, icon: { kind: "monogram", text: "AB", color: "blue" } } });
  await set("a long icon", "b", { group: { ...group, icon: { kind: "monogram", text: "ABC", color: "blue" } } });
  await set("leaves", "b", { group: null, expectedGroup: group });
  const until = iso(base + 5 * DAY);
  for (const id of ["a", "b"]) ok(await command("thread.snooze", id, `snooze-${id}`, { snoozedUntil: until }));
  await set("joins one asleep", "c", { group });
  await create("e", { group });
  await set("joins when one is awake", "d", { group });
  ok(await command("message.dispatch", "source", "say", { ...by, messageId: "say", text: "hello", attachments: [], dispatchMode: { type: "start_immediately" } }));
  await waitFor("the turn ended", () => rows("SELECT 1 FROM orchestration_v2_projection_runs WHERE status = 'completed'").length > 0);
  const fork = (id, from, more = {}) => client.call("orchestration.dispatchCommand", { ...by, type: "thread.fork", commandId: `fork-${id}`, sourceThreadId: from, targetThreadId: id, sourcePoint: { type: "latest_stable" }, ...more });
  note("fork", await fork("forked", "source"));
  note("fork again", await fork("forked-again", "source"));
  note("side chat", await fork("side", "source", { sideChat: true }));
  const ids = new Map();
  const threads = rows("SELECT thread_id, payload_json FROM orchestration_v2_projection_threads ORDER BY thread_id").map((r) => {
    const t = JSON.parse(r.payload_json);
    const g = t.group && { ...t.group, id: t.group.id.length > 30 ? (ids.has(t.group.id) || ids.set(t.group.id, `made ${ids.size}`), ids.get(t.group.id)) : t.group.id };
    return { id: r.thread_id, group: g, snoozed: t.snoozedUntil ?? null, recovery: t.limitRecovery };
  });
  const events = rows("SELECT stream_id, event_type FROM orchestration_events WHERE event_type LIKE 'thread.%' ORDER BY sequence").map((e) => `${e.stream_id} ${e.event_type}`);
  writeFileSync(out, JSON.stringify({ root, answers, threads, events }, null, 1));
  console.log(`${answers.length} answers`);
} else {
  const settled = () => rows("SELECT thread_id FROM orchestration_v2_projection_threads WHERE json_extract(payload_json, '$.settledOverride') = 'settled'").length;
  await waitFor("something settled", () => settled() > 0);
  for (let seen = -1; seen !== settled(); await wait(4000)) seen = settled();
  const before = settled();
  // A client may ask for it too. A task's thread follows the one it belongs to.
  const answers = [(await command("thread.auto-settle", "young", "stale", { snapshotAt: iso(0) }))._tag, (await command("thread.auto-settle", "young", "by-hand", { snapshotAt: iso(Date.now()) }))._tag];
  await waitFor("the child follows", () => rows("SELECT 1 FROM orchestration_v2_projection_threads WHERE thread_id = 'child-busy' AND json_extract(payload_json, '$.settledOverride') = 'settled'").length > 0);
  const threads = rows("SELECT thread_id, payload_json FROM orchestration_v2_projection_threads ORDER BY thread_id").map((r) => {
    const t = JSON.parse(r.payload_json);
    const at = t.settledAt && (Date.now() - Date.parse(t.settledAt) < DAY / 24 ? "now" : `${(base - Date.parse(t.settledAt)) / DAY} days ago`);
    return { id: r.thread_id, settled: t.settledOverride, at, snoozed: t.snoozedUntil ?? null, unsettledAt: t.unsettledAt ?? null };
  });
  const receipts = rows("SELECT command_type, status, count(*) AS n FROM orchestration_command_receipts WHERE command_id LIKE 'server:auto-settle:%' AND status = 'accepted' GROUP BY 1, 2");
  writeFileSync(out, JSON.stringify({ root, before, answers, threads, receipts }, null, 1));
  console.log(`${threads.filter((t) => t.settled === "settled").length} of ${threads.length} threads settled`);
}
await model.close?.();
process.exit(0);
