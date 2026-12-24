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
/** The position in a cursor is only a fallback, and servers count it differently. */
function plain(answer) {
  const body = structuredClone(answer.body);
  for (const key of ["nextCursor", "historyCursor", "historyGapCursor"]) {
    if (body?.[key]) { body[key] = place(body[key]); delete body[key].p; }
  }
  delete body.eventLogId; delete body.traceId;
  return { status: answer.status, body };
}
const ids = (rows) => rows.map((row) => `${row.sourceThreadId}/${row.sourceItemId}`);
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
  const keep = (name, answer) => ((answers[`${id} ${name}`] = plain(answer)), answer.body);
  const opened = keep("bounded", await get(`${id}/bounded`));
  keep("bounded with prompt", await get(`${id}/bounded?historyGap=1`));
  keep("stream", await first({ threadId: id, acceptBoundedSnapshot: true }));
  keep("stream with prompt", await first({ threadId: id, acceptBoundedSnapshot: true, acceptHistoryGap: true }));
  const call = await socket.call("orchestration.getThreadProjection", { threadId: id });
  keep("projection", { body: { value: call.value ?? call } });
  if (!opened.projection) return void problems.push(`${id}: ${JSON.stringify(call).slice(-700)}`);
  const gap = (await get(`${id}/bounded?historyGap=1`)).body.historyGapCursor;
  if (gap) keep("gap page", await get(`${id}/history?cursor=${cursor(gap)}`));
  // Following the cursors must show the whole thread once.
  for (const view of ["", "&view=conversation"]) {
    let next = opened.historyCursor;
    let seen = ids(opened.projection.visibleTurnItems);
    for (let page = 1; next; page++) {
      const body = keep(`page ${page}${view}`, await get(`${id}/history?cursor=${cursor(next)}${view}`));
      if (!body.items) { problems.push(`${id}${view}: page ${page} failed`); break; }
      seen = [...ids(body.items), ...seen];
      if (page > 200 || body.nextCursor === next) { problems.push(`${id}${view}: the pages do not end`); break; }
      next = body.nextCursor;
    }
    answers[`${id} all${view}`] = { count: seen.length, distinct: new Set(seen).size };
    if (view) continue;
    const whole = (await get(id)).body.projection?.visibleTurnItems;
    if (!whole) return void problems.push(`${id}: the whole thread cannot be read`);
    // Requests of a stop may come twice: a page with only the result brings them along.
    const told = new Set();
    const once = seen.filter((row) => !told.has(row) && told.add(row));
    const missing = ids(whole).filter((row) => !told.has(row));
    if (missing.length || once.length !== whole.length) problems.push(`${id}: ${missing.length} rows never came, ${once.length} of ${whole.length}`);
    if (opened.historyCursor) {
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
