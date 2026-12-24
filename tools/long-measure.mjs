// Check and time a synthetic conversation made by long-thread.mjs. No model or outside service.
//   node tools/long-measure.mjs BINARY PORT FOLDER [SUBSCRIPTIONS]
// The JSON line gives milliseconds, KiB and server RSS in MiB. Subscriptions share a socket.
// PRUNE=1 opts into the desktop's bounded message selection.
// WHOLE=1 also downloads the unbounded projection separately, after the normal memory readings.
// KEEP=FILE saves only the resulting synthetic conversation data. The source server must have stopped.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { exportLongDb } from "./long-database.mjs";
import { copyLongHome, threadId } from "./long-home.mjs";
import { finish, pause, startServer } from "./test-server.mjs";

const [binary, port, folder, count = "2"] = process.argv.slice(2);
const subscriptions = Number(count);
assert(Number.isSafeInteger(subscriptions) && subscriptions >= 1);
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "t3-measure-")));
const file = path.join(root, "home", "userdata", "statev2.sqlite");
const prune = process.env.PRUNE === "1";
const sent = new Map();
const out = { subscriptions, prune };
const timed = async (work) => { const t = performance.now(); const got = await work(); return [performance.now() - t, got]; };
const spread = (list) => {
  const values = [...list].sort((a, b) => a - b);
  const at = (p) => values.length ? Math.round(values[Math.ceil(values.length * p) - 1] * 10) / 10 : null;
  return { n: values.length, mid: at(0.5), p95: at(0.95), max: at(1) };
};
const kb = (value) => Math.round(Buffer.byteLength(JSON.stringify(value)) / 1024);

async function measure(server) {
  const pid = execFileSync("lsof", ["-nP", "-t", `-iTCP:${port}`, "-sTCP:LISTEN"], { encoding: "utf8" }).trim();
  assert(/^\d+$/.test(pid), "expected one local server");
  const usage = () => {
    const [rss, cpu] = execFileSync("ps", ["-o", "rss=,time=", "-p", pid], { encoding: "utf8" }).trim().split(/\s+/);
    return { rssMb: Math.round(rss / 102.4) / 10, cpu: cpu.split(":").reduce((sum, part) => sum * 60 + Number(part), 0) };
  };
  out.atRest = usage();
  const get = async (what) => {
    const r = await server.ask("GET", `/api/orchestration/threads/${threadId}${what}`, { headers: { authorization: `Bearer ${server.token}`, "x-t3-orchestration-protocol": "2" } });
    assert.equal(r.status, 200, `thread read returned HTTP ${r.status}`);
    return r.body;
  };
  const wait = async (stream, done, description) => {
    const end = Date.now() + 60000;
    while (!done()) {
      if (stream.over || Date.now() >= end) throw new Error(`${description} ${stream.over ? "ended" : "timed out"} after ${stream.got.length} frames`);
      await pause(2);
    }
  };
  const open = async (tag, input = {}) => {
    const s = server.stream(tag, { requestCompletionMarker: true, ...input });
    await wait(s, () => s.got.some((v) => v.kind === "synchronized"), tag);
    return s;
  };
  const stop = (s) => { s.stop(); s.got.length = 0; };
  const shell = () => open("orchestration.subscribeShell");
  const thread = (args) => open("orchestration.subscribeThread", { threadId, acceptBoundedSnapshot: true, acceptHistoryGap: true, acceptPrunedOffWindowMessages: prune, ...args });
  const shells = [], opens = [];
  for (let i = 0; i < 5; i++) {
    const [a, list] = await timed(shell); shells.push(a); out.shellKb = kb(list.got); stop(list);
    const [b, one] = await timed(thread); opens.push(b); out.openKb = kb(one.got);
    assert.equal(one.got[0]?.projection?.thread.id, threadId);
    stop(one);
  }
  out.shell = { first: Math.round(shells[0]), ...spread(shells) };
  out.open = { first: Math.round(opens[0]), ...spread(opens) };

  // Walk backwards without a leading prompt. Every generated row must appear exactly
  // once and in the order stored, even across a very large command or a long turn.
  const snapshot = JSON.parse(await get(prune ? "/bounded?pruneOffWindowMessages=1" : "/bounded"));
  const { eventLogId, snapshotSequence } = snapshot;
  const retained = new Set(snapshot.projection.messages.map((m) => m.id));
  for (const item of snapshot.projection.turnItems) {
    if (item.type === "assistant_message" || item.type === "user_message") assert(retained.has(item.messageId), "a displayed message lost its body");
  }
  const large = snapshot.projection.messages.filter((m) => m.role === "assistant" && m.text?.startsWith("Large reply "));
  if (large.length) {
    out.largeReplies = large.length;
    const visible = new Set(snapshot.projection.turnItems.map((item) => item.messageId));
    if (prune) assert(large.filter((m) => !visible.has(m.id)).length <= 1, "off-window replies were not pruned");
  }
  const pages = [];
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const expected = db.prepare("SELECT turn_item_id FROM orchestration_v2_projection_turn_items WHERE thread_id=? ORDER BY ordinal DESC, turn_item_id DESC").iterate(threadId);
    const verify = (rows) => {
      for (let i = rows.length - 1; i >= 0; i--) {
        assert.equal(rows[i].sourceThreadId, threadId);
        assert.equal(rows[i].item.id, rows[i].sourceItemId);
        assert.equal(rows[i].sourceItemId, expected.next().value?.turn_item_id, "missing, repeated or out-of-order item");
      }
    };
    verify(snapshot.projection.visibleTurnItems);
    let next = snapshot.historyCursor, bytes = 0;
    while (next) {
      const [ms, body] = await timed(() => get(`/history?cursor=${encodeURIComponent(next)}`));
      const page = JSON.parse(body);
      assert(page.items.length && page.nextCursor !== next, "history stopped advancing");
      assert.equal(page.hasMoreHistory, !!page.nextCursor);
      verify(page.items);
      pages.push(ms); bytes += Buffer.byteLength(body); next = page.nextCursor;
    }
    assert(expected.next().done, "history ended early");
    out.pages = { ...spread(pages), mb: Math.round(bytes / 1e5) / 10, ms: Math.round(pages.reduce((a, b) => a + b, 0)) };
    // A burst of large replies can exceed the replay limit in just a few
    // events. Check its snapshot fallback and the longest suffix that fits.
    const recent = db.prepare(`SELECT sequence, event_id, octet_length(payload_json) AS bytes, octet_length(metadata_json) AS meta
      FROM orchestration_events WHERE aggregate_kind='thread' AND application_event_version=2 AND stream_id=? AND sequence<=?
      ORDER BY sequence DESC LIMIT 17`).all(threadId, snapshotSequence).reverse();
    assert(recent.length, "the synthetic lead thread needs events");
    let from = recent.length - 1, payload = 0, metadata = 0;
    while (from > 0 && payload + recent[from].bytes <= 1000000 && metadata + recent[from].meta <= 1000000) {
      payload += recent[from].bytes; metadata += recent[from].meta; from--;
    }
    if (from > 0) {
      const [ms, big] = await timed(() => thread({ eventLogId, afterSequence: recent[0].sequence }));
      assert.equal(big.got[0]?.kind, "snapshot");
      assert.equal(big.got[0].snapshotSequence, snapshotSequence);
      assert.equal(big.got[0].projection.visibleTurnItems.at(-1)?.sourceItemId, snapshot.projection.visibleTurnItems.at(-1)?.sourceItemId);
      out.oversizedReplay = { n: recent.length - 1, ms: Math.round(ms) }; stop(big);
    }
    const [elapsed, replay] = await timed(() => thread({ eventLogId, afterSequence: recent[from].sequence }));
    assert.deepEqual(replay.got.filter((v) => v.kind === "event").map((v) => [v.sequence, v.event.id]), recent.slice(from + 1).map((v) => [v.sequence, v.event_id]));
    assert(!replay.got.some((v) => v.kind === "snapshot"));
    out.replay = { n: recent.length - from - 1, ms: Math.round(elapsed) }; stop(replay);
    const [reset, stale] = await timed(() => thread({ eventLogId: "unknown-log", afterSequence: 0 }));
    assert.equal(stale.got[0]?.kind, "snapshot");
    assert.equal(stale.got[0].hasMoreHistory, snapshot.hasMoreHistory);
    out.reopen = Math.round(reset); stop(stale);
  } finally { db.close(); }
  out.afterReading = usage();

  const call = async (tag, input) => {
    const result = await server.call(tag, input);
    assert.equal(result._tag, "Success", `${tag} failed`);
    return result.value;
  };
  const search = async (query) => {
    const times = [];
    for (let i = 0; i < 4; i++) times.push((await timed(() => call("orchestration.searchThreads", { query })))[0]);
    return { first: Math.round(times[0]), ...spread(times) };
  };
  out.search = { common: await search("great number"), rare: await search("Turn 251"), none: await search("zzzunknown") };

  const watchers = [];
  for (let i = 0; i < subscriptions; i++) {
    const one = await thread(), list = await shell();
    assert.equal(one.got[0]?.snapshotSequence, snapshotSequence);
    one.got.length = 0; list.got.length = 0;
    watchers.push({ one, list, events: [], bytes: 0, shellEvents: 0, shellBytes: 0 });
  }
  let n = 0;
  const say = (text, messageId) => {
    sent.set(messageId, text);
    return call("orchestration.dispatchCommand", {
      type: "message.dispatch", commandId: `measure-${++n}`, messageId, threadId, text, attachments: [],
      dispatchMode: { type: "start_immediately" }, createdBy: "user", creationSource: "web",
    });
  };
  const first = watchers[0].one, late = [], ended = new Map();
  const read = () => {
    const now = Date.now();
    for (const w of watchers) {
      for (const v of w.one.got.splice(0)) {
        w.bytes += Buffer.byteLength(JSON.stringify(v));
        if (v.kind !== "event") continue;
        w.events.push(v.sequence);
        if (w.one !== first) continue;
        const e = v.event, r = e.payload;
        late.push(now - Date.parse(e.occurredAt));
        if (e.type === "run.updated" && ["completed", "failed", "interrupted", "cancelled"].includes(r.status)) ended.set(r.userMessageId, r.status);
      }
      for (const v of w.list.got.splice(0)) { w.shellEvents++; w.shellBytes += Buffer.byteLength(JSON.stringify(v)); }
    }
  };
  const over = async (id) => {
    await wait(first, () => { read(); return ended.has(id); }, id);
    assert.equal(ended.get(id), "completed", id);
  };
  const sends = [], turns = [];
  for (let i = 0; i < 5; i++) {
    const id = `short-${i}`, t = performance.now();
    sends.push((await timed(() => say(`SAY answer ${i}`, id)))[0]);
    await over(id); turns.push(performance.now() - t);
  }
  out.send = spread(sends); out.shortTurn = spread(turns);
  const busy = [], before = usage(), t0 = performance.now();
  late.length = 0;
  const prior = watchers[0].events.length;
  for (const w of watchers) { w.bytes = w.shellBytes = w.shellEvents = 0; }
  const watch = setInterval(read, 2);
  try {
    await say("COUNT 100 20\nWORK 800\nREPORT", "long-turn");
    for (let i = 0; i < 6; i++) {
      await pause(200);
      busy.push((await timed(() => say(`SAY in between ${i}`, `mid-${i}`)))[0]);
      if (i !== 2) continue;
      const [ms, during] = await timed(thread);
      const projection = during.got[0].projection;
      const pending = projection.runs.filter((r) => ["queued", "preparing", "starting", "running", "waiting"].includes(r.status));
      const messages = new Map(projection.messages.map((m) => [m.id, m]));
      for (const run of pending) {
        const input = messages.get(run.userMessageId);
        assert.equal(input?.role, "user", "a pending request lost its user message");
        if (sent.has(run.userMessageId)) assert.equal(input.text, sent.get(run.userMessageId));
      }
      out.openDuringWork = { ms: Math.round(ms), pending: pending.length };
      stop(during);
    }
    await over("long-turn");
    // A terminal update can reach one watcher before the others. Compare at a
    // common watermark, including the short turns immediately before the long one.
    const logged = new DatabaseSync(file, { readOnly: true });
    try {
      // A send during work can either steer the active run or queue its own.
      // Let those runs finish before taking the final watermark or saving a copy.
      const unfinished = logged.prepare("SELECT 1 FROM orchestration_v2_projection_runs WHERE thread_id=? AND status NOT IN ('completed','cancelled','interrupted','failed') LIMIT 1");
      await wait(first, () => { read(); return !unfinished.get(threadId); }, "queued turns");
      assert.equal(logged.prepare("SELECT count(*) n FROM orchestration_v2_projection_runs WHERE thread_id=? AND status <> 'completed'").get(threadId).n, 0);
      const expected = logged.prepare("SELECT sequence FROM orchestration_events WHERE aggregate_kind='thread' AND application_event_version=2 AND stream_id=? AND sequence>? ORDER BY sequence")
        .all(threadId, snapshotSequence).map((r) => r.sequence);
      await wait(first, () => { read(); return watchers.every((w) => w.events.at(-1) >= expected.at(-1)); }, "other subscribers");
      for (const w of watchers) assert.deepEqual(w.events.slice(0, expected.length), expected);
    } finally { logged.close(); }
  } finally { clearInterval(watch); }
  const w = watchers[0], after = usage();
  assert(w.events.length > 800 && w.events.every((seq, i) => !i || seq > w.events[i - 1]), "expected ordered events from the scripted turn");
  for (const other of watchers) {
    assert(!other.one.over && !other.list.over && other.shellEvents > 0);
    stop(other.one); stop(other.list);
  }
  out.work = { ms: Math.round(performance.now() - t0), cpu: Math.round((after.cpu - before.cpu) * 100) / 100, events: w.events.length - prior,
    sendMeanwhile: spread(busy), threadLate: spread(late), threadKb: Math.round(w.bytes / 1024), shellKb: Math.round(w.shellBytes / 1024), shellEvents: w.shellEvents };
  const [ms, one] = await timed(thread);
  out.openAfter = Math.round(ms); stop(one);
  await pause(500);
  out.afterWork = usage();
  if (process.env.WHOLE === "1") {
    const [elapsed, body] = await timed(() => get(""));
    out.whole = { ms: Math.round(elapsed), mb: Math.round(Buffer.byteLength(body) / 1e5) / 10, ...usage() };
  }
}

try {
  const setup = copyLongHome(root, folder);
  Object.assign(out, setup.stats);
  const [start, server] = await timed(() => startServer(binary, port, setup));
  out.ready = Math.round(start);
  try { await measure(server); } finally { await server.stop(); }
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    assert.equal(sent.size, 12);
    const message = db.prepare("SELECT role, json_extract(payload_json,'$.text') AS text FROM orchestration_v2_projection_messages WHERE thread_id=? AND message_id=?");
    for (const [id, text] of sent) {
      const row = message.get(threadId, id);
      assert.equal(row?.role, "user");
      assert.equal(row.text, text);
    }
  } finally { db.close(); }
  if (process.env.KEEP) exportLongDb(file, process.env.KEEP, { oldRepo: setup.repo, repo: setup.repo, turns: out.turns });
  console.log(JSON.stringify(out));
} finally { fs.rmSync(root, { recursive: true, force: true }); }
finish(root);
