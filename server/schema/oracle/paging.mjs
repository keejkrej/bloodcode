// Reads every way a client pages through the threads of long.py, and writes the answers down.
// usage: paging.mjs ORIGIN TOKEN_FILE OUT.json   (PAIRING in the environment, the first time)
import { writeFileSync } from "node:fs";
import { bearer, connect } from "./client.mjs";

const [origin, tokenFile, out] = process.argv.slice(2);
const token = await bearer(origin, tokenFile, process.env.PAIRING);
const threads = ["few", "many", "one-long-turn", "heavy", "huge-row", "agents-only", "wakes", "wake-in-turn", "steered", "asks", "odd",
  "fork", "fork-in-long-work", "fork-in-short-work", "fork-with-many-turns", "fork-of-fork"];
const answers = {};
const problems = [];

async function get(path) {
  const response = await fetch(`${origin}/api/orchestration/threads/${path}`, { headers: { authorization: `Bearer ${token}`, "x-t3-orchestration-protocol": "2" } });
  const text = await response.text();
  try { return { status: response.status, body: JSON.parse(text) }; } catch { return { status: response.status, body: text }; }
}
const place = (cursor) => cursor && JSON.parse(Buffer.from(cursor, "base64url"));
/** Compare the shared cursor fields. Servers count the fallback position
 * differently. Check our optional inherited ordinal against the whole thread. */
function plain(answer, anchors = []) {
  const body = structuredClone(answer.body);
  for (const key of ["nextCursor", "historyCursor", "historyGapCursor"]) {
    if (!body?.[key]) continue;
    const at = body[key] = place(body[key]);
    if ("io" in at) { anchors.push({ ...at }); delete at.io; }
    delete at.p;
  }
  delete body.eventLogId; delete body.traceId;
  return { status: answer.status, body };
}
const rowKey = (row) => `${row.sourceThreadId}/${row.sourceItemId}`;
const ids = (rows) => rows.map(rowKey);
const cursor = (value) => encodeURIComponent(value);

const socket = await connect(origin, token);
async function first(input) {
  let done;
  const arrived = new Promise((resolve) => (done = resolve));
  const stream = socket.stream("orchestration.subscribeThread", { requestCompletionMarker: true, ...input }, (items) => {
    if (items.some((item) => item.kind === "synchronized")) done();
  });
  await Promise.race([arrived, stream.exit]);
  socket.interrupt(stream);
  return { body: stream.items.find((item) => item.kind === "snapshot") ?? {} };
}

async function thread(id) {
  const anchors = [], inherited = new Map();
  const keep = (name, answer) => ((answers[`${id} ${name}`] = plain(answer, anchors)), answer.body);
  const opened = keep("bounded", await get(`${id}/bounded`));
  keep("bounded with prompt", await get(`${id}/bounded?historyGap=1`));
  keep("stream", await first({ threadId: id, acceptBoundedSnapshot: true }));
  keep("stream with prompt", await first({ threadId: id, acceptBoundedSnapshot: true, acceptHistoryGap: true }));
  const call = await socket.call("orchestration.getThreadProjection", { threadId: id });
  keep("projection", { body: { value: call.value ?? call } });
  if (!opened.projection) return void problems.push(`${id}: ${JSON.stringify(call).slice(-700)}`);
  const gap = (await get(`${id}/bounded?historyGap=1`)).body.historyGapCursor;
  if (gap) keep("gap page", await get(`${id}/history?cursor=${cursor(gap)}`));
  const whole = (await get(id)).body.projection?.visibleTurnItems;
  if (!whole) return void problems.push(`${id}: the whole thread cannot be read`);
  for (const r of whole) if (r.visibility === "inherited" && r.item.type !== "fork") inherited.set(rowKey(r), r.item.ordinal);
  const steps = new Set(["command_execution", "reasoning", "file_change", "dynamic_tool"]);
  const start = whole.length - opened.projection.visibleTurnItems.length;
  // Following the cursors must show the whole thread once.
  for (const view of ["", "&view=conversation"]) {
    let next = opened.historyCursor;
    let seen = ids(opened.projection.visibleTurnItems);
    const stopCards = new Set();
    for (let page = 1; next; page++) {
      const body = keep(`page ${page}${view}`, await get(`${id}/history?cursor=${cursor(next)}${view}`));
      if (!body.items) { problems.push(`${id}${view}: page ${page} failed`); break; }
      const at = place(next);
      if ("io" in at) {
        delete at.io;
        const old = Buffer.from(JSON.stringify(at)).toString("base64url");
        const legacy = (await get(`${id}/history?cursor=${old}${view}`)).body;
        if (!legacy.items || JSON.stringify(ids(legacy.items)) !== JSON.stringify(ids(body.items)) || legacy.hasMoreHistory !== body.hasMoreHistory)
          problems.push(`${id}${view}: legacy cursor changed page ${page}`);
      }
      const stopped = new Set(body.items.filter((r) => r.item.type === "run_interrupt_result").map((r) => r.item.runId));
      for (const r of body.items) if (r.item.type === "run_interrupt_request" && stopped.has(r.item.runId)) stopCards.add(rowKey(r));
      seen = [...ids(body.items), ...seen];
      if (page > 200 || body.nextCursor === next) { problems.push(`${id}${view}: the pages do not end`); break; }
      next = body.nextCursor;
    }
    answers[`${id} all${view}`] = { count: seen.length, distinct: new Set(seen).size };
    const expected = ids(view ? whole.filter((r, i) => i >= start || !steps.has(r.item.type)) : whole);
    // Compare in order without dropping repeated rows. The one exception is a
    // request card brought along again on the page with its stop result.
    let index = 0;
    for (const row of seen) {
      if (row === expected[index]) { index++; continue; }
      if (stopCards.has(row) && expected.slice(0, index).includes(row)) continue;
      problems.push(`${id}${view}: unexpected row at ${index}, got ${row}, wanted ${expected[index]}`);
      break;
    }
    if (index !== expected.length) problems.push(`${id}${view}: read ${index} of ${expected.length} in order`);
    if (!view && opened.historyCursor) {
      const at = cursor(opened.historyCursor);
      const entry = (row) => row.item.messageId ?? row.item.id;
      for (const share of [0, 0.02, 0.3, 0.6, 0.9]) {
        const target = entry(whole[Math.floor(whole.length * share)]);
        keep(`to ${share}`, await get(`${id}/history?cursor=${at}&throughEntryId=${encodeURIComponent(target)}`));
      }
      keep("to nowhere", await get(`${id}/history?cursor=${at}&throughEntryId=nothing`));
      keep("to the start", await get(`${id}/history?cursor=${at}&throughStart=1`));
      keep("to the start of the talk", await get(`${id}/history?cursor=${at}&throughStart=1&view=conversation`));
      // A row that a rewind took away: its ordinal still says where it was.
      const gone = (change) => cursor(Buffer.from(JSON.stringify({ ...place(opened.historyCursor), ...change })).toString("base64url"));
      keep("from a lost row", await get(`${id}/history?cursor=${gone({ si: "gone" })}`));
    }
  }
  for (const at of anchors) {
    if (at.o !== undefined || inherited.get(`${at.st}/${at.si}`) !== at.io) problems.push(`${id}: wrong inherited ordinal for ${at.si}`);
  }
}
for (let i = 0; i < threads.length; i += 4) await Promise.all(threads.slice(i, i + 4).map(thread));

const bad = { empty: "", letters: "abc", json: Buffer.from("{}").toString("base64url"), version: Buffer.from('{"v":2,"seq":1,"st":"few","si":"x","p":0}').toString("base64url"),
  negative: Buffer.from('{"v":1,"seq":1,"st":"few","si":"x","p":-1}').toString("base64url") };
for (const [name, value] of Object.entries(bad)) answers[`bad cursor: ${name}`] = plain(await get(`few/history?cursor=${value}`));
answers["no cursor"] = plain(await get("few/history"));
const good = Buffer.from('{"v":1,"seq":1,"st":"few","si":"x","p":3}').toString("base64url");
answers["by position"] = plain(await get(`few/history?cursor=${good}`));
answers["no such thread"] = plain(await get(`nothing/history?cursor=${good}`));
socket.close();
writeFileSync(out, JSON.stringify(answers));
console.log(Object.keys(answers).length, "answers;", problems.length ? problems.join("\n") : "every thread came whole");
process.exit(problems.length ? 1 : 0);
