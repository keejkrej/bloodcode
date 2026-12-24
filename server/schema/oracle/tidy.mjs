// Clears old history on one made-up home twice, once by the official server's code and once by
// ours, and compares every row of every table afterwards.
// usage: node tidy.mjs FROM_DATABASE DRIVER [SEED…]      FROM_DATABASE is the recorded reads.sqlite
//        node tidy.mjs --copy DATABASE DRIVER            for a database as it is; prints counts only
// Needs the official source, which release/source.mjs fetches. Nothing here starts a server.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdtempSync, rmSync, constants } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { source } from "../release/source.mjs";

const VERSION = "0.1.18-nightly.20261223.6701";
const args = process.argv.slice(2);
const asIs = args[0] === "--copy";
if (asIs) args.shift();
const [from, driver, ...seeds] = args;
if (!driver) { console.error("usage: node tidy.mjs [--copy] DATABASE DRIVER [SEED…]"); process.exit(2); }

const dir = source(VERSION);
const at = (path) => import(pathToFileURL(join(dir, path)).href);
const [Effect, Layer, Logger] = await Promise.all(["Effect", "Layer", "Logger"].map((n) => at(`node_modules/effect/dist/${n}.js`)));
const Maintenance = await at("apps/server/src/orchestration-v2/ProjectionMaintenance.ts");
const Client = await at("packages/shared/src/nodeSqliteClient.ts");

const official = (file, steps) => Effect.runPromise(Effect.gen(function* () {
  const m = yield* Maintenance.ProjectionMaintenanceV2;
  const events = yield* m.pruneEventStore();
  return { ...events, ...(steps ? yield* m.pruneSteps() : {}) };
}).pipe(Effect.provide(Maintenance.layer.pipe(Layer.provideMerge(Client.layer({ filename: file })))), Effect.provide(Logger.layer([]))));
const ours = (file, steps) => execFileSync(driver, [steps ? "tidy-steps" : "tidy", file], { encoding: "utf8" }).trim();

const DAY = 86400000;
const now = Date.now();
const iso = (days) => new Date(now - days * DAY).toISOString();

/** Threads of every kind and age that the rules tell apart, with everything they may hold. */
function make(file, seed) {
  let state = seed * 7919 + 1;
  const random = () => ((state = (state * 48271) % 2147483647) / 2147483647);
  const pick = (list) => list[Math.floor(random() * list.length)];
  const chance = (p) => random() < p;
  const db = new DatabaseSync(file);
  const put = (table, row) => db.prepare(`INSERT INTO ${table} (${Object.keys(row).join(", ")}) VALUES (${Object.keys(row).map(() => "?").join(", ")})`).run(...Object.values(row));
  const P = "orchestration_v2_projection_";
  const model = JSON.parse(db.prepare(`SELECT payload_json FROM ${P}threads LIMIT 1`).get().payload_json);
  const step = JSON.parse(db.prepare(`SELECT payload_json FROM ${P}turn_items WHERE type = 'command_execution' LIMIT 1`).get().payload_json);
  const event = (kind, stream, version, type, payload, days, format = 2) => put("orchestration_events", {
    event_id: `e:${stream}:${version}:${format}:${type}`, aggregate_kind: kind, stream_id: stream, stream_version: version, event_type: type, occurred_at: iso(days),
    actor_kind: "server", payload_json: JSON.stringify(payload), metadata_json: '{"kept":true}', application_event_version: format,
  }).lastInsertRowid;
  const ends = ["completed", "completed", "completed", "interrupted", "failed", "cancelled", "rolled_back"];
  const long = (size) => (chance(0.3) ? "\u{1f600}é" : "word ").repeat(Math.ceil(size / 5)) + pick(["", "command not found", "exit code: 3", "\u{1f600}"]);
  const names = Array.from({ length: 160 }, (_, i) => `t${seed}-${i}`);
  db.exec("BEGIN");
  for (const [n, id] of names.entries()) {
    const age = pick([0, 0.1, 1.9, 2.1, 5, 29.9, 30.1, 45, 80]);
    const deleted = chance(0.2);
    const earlier = n > 0 ? names[Math.floor(random() * n)] : null;
    const thread = {
      ...model, id, title: `Thread ${id}`, updatedAt: iso(age), deletedAt: deleted ? iso(age) : null, activeProviderThreadId: null,
      lineage: { parentThreadId: earlier, relationshipToParent: earlier && chance(0.3) ? "subagent" : earlier ? "fork" : null, rootThreadId: id, ...(earlier && chance(0.1) ? { sideChat: true } : {}) },
      ...(earlier && chance(0.25) ? { forkedFrom: { type: pick(["run", "run", "thread"]), threadId: earlier, runId: `${earlier}:r0` } } : {}),
      ...(earlier && chance(0.15) ? { delegatedFrom: { threadId: earlier, runId: `${earlier}:r0` } } : {}),
      ...(chance(0.05) ? { guestShare: { token: "x" } } : {}),
    };
    const done = deleted && chance(0.3);
    if (done) thread.title = "Deleted thread";
    put(`${P}threads`, { thread_id: id, project_id: thread.projectId, title: thread.title, default_provider: "codex", runtime_mode: "full-access", interaction_mode: "default", created_at: iso(90), updated_at: iso(age), deleted_at: thread.deletedAt, payload_json: JSON.stringify(thread), provider_instance_id: "codex" });
    if (chance(0.3)) put("projection_threads", { thread_id: id, project_id: thread.projectId, title: thread.title, created_at: iso(90), updated_at: iso(age), runtime_mode: "full-access", interaction_mode: "default" });
    if (chance(0.3)) put("orchestration_v2_legacy_imports", { thread_id: id, source_updated_at: iso(90), shell_imported_at: iso(80), transcript_imported_at: chance(0.7) ? iso(80) : null });
    if (chance(0.4)) for (let k = 0; k < 4; k++) event("thread", id, k, "thread.message-sent", { text: "old" }, 95, 1);
    if (chance(0.4)) put("orchestration_command_receipts", { command_id: `legacy:${id}`, aggregate_kind: "thread", aggregate_id: id, accepted_at: iso(95), result_sequence: 1, status: "accepted", command_type: "legacy" });
    let version = 10;
    event("thread", id, version++, "thread.created", { ...thread, title: chance(0.5) && !done ? thread.title : "Deleted thread" }, 90);
    let ordinal = 0;
    const prompts = [];
    for (let r = 0; r < Math.floor(random() * 5); r++) {
      const run = `${id}:r${r}`;
      const status = chance(0.06) ? pick(["running", "queued", "waiting"]) : pick(ends);
      put(`${P}runs`, { run_id: run, thread_id: id, ordinal: r, provider: "codex", provider_thread_id: `${id}:p`, status, requested_at: iso(age), payload_json: JSON.stringify({ id: run, threadId: id, status }), provider_instance_id: "codex" });
      const roots = Array.from({ length: chance(0.2) ? 2 : 1 }, (_, k) => `${run}:root${k}`);
      for (const [k, root] of roots.entries()) {
        put(`${P}run_attempts`, { attempt_id: `${run}:a${k}`, thread_id: id, run_id: run, attempt_ordinal: k, root_node_id: root, provider: "codex", provider_thread_id: `${id}:p`, status: "completed", payload_json: "{}" });
        put(`${P}nodes`, { node_id: root, thread_id: id, run_id: run, root_node_id: root, kind: "root_turn", status, payload_json: "{}" });
      }
      event("thread", id, version++, "run.updated", { id: run, status: "running" }, age);
      event("thread", id, version++, "run.updated", { id: run, status }, age);
      for (let k = 0; k < Math.floor(random() * 30); k++) {
        const item = `${run}:i${k}`;
        const type = k > 20 && chance(0.3) ? "compaction" : pick(["command_execution", "command_execution", "dynamic_tool", "dynamic_tool", "reasoning", "file_change", "file_search", "web_search", "assistant_message", "user_message", "compaction", "subagent", "error"]);
        const itemStatus = type === "compaction" && chance(0.7) ? "completed" : pick(["completed", "completed", "completed", "interrupted", "cancelled", "failed", "running"]);
        const days = age + pick([0, 1, 2, 3]);
        const node = chance(0.9) ? `${item}:n` : null;
        const { exitCode, output: _, description: __, ...base } = step;
        const size = pick([10, 1000, 2100, 5000, 20000, 150000]);
        const payload = {
          ...base, id: item, threadId: id, runId: run, nodeId: node, providerThreadId: `${id}:p`, ordinal, type, status: itemStatus, updatedAt: iso(days),
          ...(type === "command_execution" ? { input: long(pick([10, 5000])), ...(chance(0.9) ? { output: long(size) } : {}), ...(chance(0.5) ? { exitCode: pick([0, 1]) } : {}) } : {}),
          ...(type === "dynamic_tool" ? {
            toolName: pick(["Read", "mcp__t3-code__t3_thread_launch", "mcp__t3-code__preview_recording_stop", "mcp__t3-code__delegate_task"]),
            input: { a: long(pick([10, 6000])), list: [long(5000), { type: "image", mimeType: "image/png", data: "A".repeat(6000) }, 5, null, true] },
            output: pick([long(size), { content: [{ type: "text", text: JSON.stringify({ threadId: "x", junk: long(size) }) }] }, { isError: true, content: [{ type: "text", text: long(size) }] }]),
          } : {}),
        };
        put(`${P}turn_items`, { turn_item_id: item, thread_id: id, run_id: run, node_id: node, provider_thread_id: chance(0.85) ? `${id}:p` : pick([null, `${id}:q`]), ordinal, type, status: itemStatus, updated_at: iso(days), payload_json: JSON.stringify(payload), inline_work_output: chance(0.85) ? 0 : pick([1, -1]) });
        put("orchestration_v2_turn_item_positions", { thread_id: id, turn_item_id: item, ordinal });
        if (node) put(`${P}nodes`, { node_id: node, thread_id: id, run_id: run, root_node_id: pick(roots), kind: type === "reasoning" || type === "assistant_message" ? type : pick(["tool_call", "tool_call", "subagent"]), status: chance(0.8) ? itemStatus : "completed", payload_json: "{}" });
        ordinal += 1;
        const sequence = event("thread", id, version++, "turn-item.updated", { ...payload, input: null, output: null, ...(prompts.length && chance(0.3) ? { promptSequence: pick(prompts) } : {}) }, days);
        if (chance(0.3)) prompts.push(Number(sequence));
      }
    }
    // The provider's own subagent works without a run.
    if (chance(0.05)) put(`${P}nodes`, { node_id: `${id}:own`, thread_id: id, root_node_id: `${id}:own`, kind: "root_turn", status: pick(["running", "completed"]), payload_json: "{}" });
    if (chance(0.3)) put(`${P}messages`, { message_id: `${id}:m`, thread_id: id, role: "user", streaming: 0, created_at: iso(age), updated_at: iso(age), payload_json: '{"text":"hello there"}' });
    if (earlier && chance(0.15)) put(`${P}context_transfers`, { context_transfer_id: `${id}:x`, source_thread_id: earlier, target_thread_id: id, type: pick(["merge_back", "merge_back", "fork"]), status: pick(["pending", "ready"]), updated_at: iso(age), payload_json: "{}" });
    if (earlier && chance(0.2)) put(`${P}subagents`, { subagent_id: `${id}:s`, thread_id: earlier, parent_node_id: "n", provider: "codex", child_thread_id: id, origin: "app_owned", status: pick(["running", "completed", "idle"]), updated_at: iso(age), payload_json: "{}" });
    for (let k = 0; k < 3; k++) {
      const effectStatus = pick(["succeeded", "succeeded", "cancelled", "failed", ...(chance(0.2) ? ["pending", "running"] : [])]);
      const over = ["succeeded", "cancelled"].includes(effectStatus);
      put("orchestration_v2_effect_outbox", {
        effect_id: `${id}:f${k}`, command_id: `${id}:c${k}`, thread_id: id, effect_type: pick(["thread-title.generate", "thread-content.purge", "checkpoint.capture", "provider-runtime.continue"]),
        payload_json: JSON.stringify(pick([{ title: "Secret" }, { feedback: "x", answers: [1], kept: 1 }, { sourceRunId: `${id}:r0` }])), status: effectStatus, available_at: iso(age), created_at: iso(age), updated_at: iso(age),
        completed_at: over ? iso(age) : null, last_error: effectStatus === "failed" && chance(0.5) ? "why" : null,
      });
    }
    if (chance(0.2)) put(`${P}metadata`, { projection_name: `expired-output:${id}`, schema_version: 2, last_sequence: Math.floor(random() * 10), updated_at: iso(3) });
    if (deleted && chance(0.5)) event("thread", id, version++, "thread.deleted", thread, age);
  }
  const head = db.prepare("SELECT MAX(sequence) AS n FROM orchestration_events").get().n;
  const mark = db.prepare(`INSERT OR REPLACE INTO ${P}metadata (projection_name, schema_version, last_sequence, updated_at) VALUES (?, 2, ?, ?)`);
  mark.run("thread-projections", head, iso(0));
  if (seed % 5 !== 4) mark.run("event-log-prune-mark", Math.floor(head * 0.8), iso(seed % 5 === 3 ? 0.9 : 1.1));
  // The recorded home has been through a pass. Without its mark the receipts are looked at again.
  if (seed % 3) db.exec(`DELETE FROM ${P}metadata WHERE projection_name = 'legacy-receipts-through'`);
  if (seed % 2) mark.run("event-log-pruned-through", 40, iso(3));
  db.exec("COMMIT");
  db.close();
}

const stable = (value) => (Array.isArray(value) ? value.map(stable) : value && typeof value === "object" ? Object.fromEntries(Object.keys(value).sort().map((k) => [k, stable(value[k])])) : value);
const text = (value) => JSON.stringify(value, (_, v) => (typeof v === "bigint" ? String(v) : v));
const hash = (row) => createHash("sha256").update(text(row)).digest("base64");
/** Every row under its key. The moment of a pass and the order of an object's members do not count. */
function everything(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  const all = new Map();
  for (const { name } of db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND sql NOT LIKE 'CREATE VIRTUAL%' AND name NOT LIKE 'sqlite_%'").all()) {
    const keys = db.prepare("SELECT name FROM pragma_table_info(?) WHERE pk > 0 ORDER BY pk").all(name).map((c) => c.name);
    const every = db.prepare(`SELECT * FROM "${name}"`);
    every.setReadBigInts(true);
    for (const row of every.iterate()) {
      if (name.endsWith("_metadata")) row.updated_at = row.updated_at > iso(0.01) ? "now" : row.updated_at;
      if (name === "orchestration_v2_legacy_imports" && row.transcript_imported_at > iso(0.01)) row.transcript_imported_at = "now";
      const key = `${name} ${text(keys.length ? keys.map((k) => row[k]) : row)}`;
      for (const [k, v] of Object.entries(row)) if (typeof v === "string" && /^[[{]/.test(v)) try { row[k] = JSON.stringify(stable(JSON.parse(v))); } catch {}
        else if (typeof v === "bigint") row[k] = String(v);
        else if (v instanceof Uint8Array) row[k] = Buffer.from(v).toString("hex");
      all.set(key, asIs ? hash(row) : text(row));
    }
  }
  db.close();
  return all;
}

const work = mkdtempSync(join(tmpdir(), "t3-tidy-"));
let wrong = 0;
for (const seed of asIs ? [0] : (seeds.length ? seeds : [1, 2, 3, 4]).map(Number)) {
  const [start, theirs, mine] = ["start", "official", "ours"].map((n) => join(work, `${n}-${seed}.sqlite`));
  copyFileSync(from, start, constants.COPYFILE_FICLONE);
  if (!asIs) make(start, seed);
  for (const steps of [false, true]) {
    for (const file of [theirs, mine]) { for (const end of ["", "-wal", "-shm"]) rmSync(file + end, { force: true }); copyFileSync(start, file, constants.COPYFILE_FICLONE); }
    const told = await official(theirs, steps);
    let from = performance.now();
    const said = ours(mine, steps);
    from = Math.round(performance.now() - from);
    const [before, a, b] = [start, theirs, mine].map(everything);
    const differ = [...new Set([...a.keys(), ...b.keys()])].filter((k) => a.get(k) !== b.get(k));
    const [gone, changed] = [[...before.keys()].filter((k) => !b.has(k)).length, [...before.keys()].filter((k) => b.has(k) && b.get(k) !== before.get(k)).length];
    console.log(`${differ.length ? "FAIL" : "ok  "} ${asIs ? "copy" : `seed ${seed}`}, ${steps ? "with" : "without"} old tool calls: ${before.size} rows, ${gone} deleted, ${changed} changed, ${differ.length} differ; ours took ${from} ms`);
    console.log(`     official ${JSON.stringify(told)}\n     ours     ${said}`);
    if (differ.length) wrong += 1;
    if (asIs) { const by = {}; for (const k of differ) by[k.split(" ")[0]] = (by[k.split(" ")[0]] ?? 0) + 1; if (differ.length) console.log(JSON.stringify(by)); }
    else for (const k of differ.slice(0, 6)) {
      const [x, y] = [a.get(k) ?? "gone", b.get(k) ?? "gone"];
      const near = Math.max(0, [...x].findIndex((c, i) => c !== y[i]) - 60);
      console.log(`  ${k}, from ${near}\n    official ${x.slice(near, near + 240)}\n    ours     ${y.slice(near, near + 240)}`);
    }
  }
}
rmSync(work, { recursive: true, force: true });
process.exit(wrong ? 1 : 0);
