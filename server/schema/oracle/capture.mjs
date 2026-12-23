// Records the answer to every orchestration read, for comparing with ours on the same database.
// usage: node capture.mjs ORIGIN TOKEN_FILE OUT_FILE
import { writeFileSync } from "node:fs";
import { bearer, connect } from "./client.mjs";

const [origin, tokenFile, out] = process.argv.slice(2);
const token = await bearer(origin, tokenFile);
const client = await connect(origin, token);
const lines = [];
const add = (method, input, output) => lines.push(JSON.stringify({ method, input, output }));

const call = async (method, input) => add(method, input, await client.call(method, input));
const stream = async (method, input, ms = 700) => {
  const s = client.stream(method, input, () => {});
  await new Promise((r) => setTimeout(r, ms));
  add(method, input, { items: s.items, exit: s.exit });
  client.interrupt(s);
};
const get = async (path) => {
  const r = await fetch(origin + path, {
    headers: { authorization: `Bearer ${token}`, "x-t3-orchestration-protocol": "2" },
  });
  const body = await r.text();
  add("GET", path, { status: r.status, type: r.headers.get("content-type"), etag: r.headers.get("etag"), body: safe(body) });
};
const safe = (text) => { try { return JSON.parse(text); } catch { return text.slice(0, 400); } };

const compact = { compactShell: true, compactIds: true, acceptShellDeltas: true };
const threads = new Set();
const first = client.stream("orchestration.subscribeShell", {}, () => {});
await new Promise((r) => setTimeout(r, 700));
const snapshot = first.items[0].snapshot;
client.interrupt(first);
for (const t of [...snapshot.threads, ...snapshot.archivedThreads]) threads.add(t.id);
const sequence = snapshot.snapshotSequence;

await Promise.all([
  stream("orchestration.subscribeShell", {}),
  stream("orchestration.subscribeShell", { requestCompletionMarker: true }),
  stream("orchestration.subscribeShell", { requestCompletionMarker: true, ...compact }),
  stream("orchestration.subscribeShell", { requestCompletionMarker: true, ...compact, omitIdleSubagents: true, omitOlderSettled: true }),
  stream("orchestration.subscribeShell", { requestCompletionMarker: true, afterSequence: sequence }),
  stream("orchestration.subscribeShell", { requestCompletionMarker: true, afterSequence: Math.max(0, sequence - 10) }),
  stream("orchestration.subscribeShell", { requestCompletionMarker: true, afterSequence: sequence + 5 }),
  call("orchestration.getArchivedShellSnapshot", {}),
  call("orchestration.getArchivedShellSnapshot", { compactShell: true, compactIds: true }),
  call("orchestration.getOlderSettledThreads", { before: { settledAt: "2099-01-01T00:00:00.000Z" }, limit: 50 }),
  call("orchestration.getOlderSettledThreads", { before: { settledAt: "2099-01-01T00:00:00.000Z" }, limit: 1, compactShell: true, compactIds: true }),
  call("orchestration.getOlderSettledThreads", { before: { settledAt: "2099-01-01T00:00:00.000Z" }, limit: 0 }),
  call("orchestration.getThreadTitles", { threadIds: [...threads, "missing"] }),
  call("orchestration.searchThreads", { query: "ok" }),
  call("orchestration.searchThreads", { query: "shell command" }),
  call("orchestration.searchThreads", { query: "zzzznothing" }),
  get("/api/orchestration/shell"),
  get("/api/orchestration/shell?compactShell=1&compactIds=1&omitIdleSubagents=1&omitOlderSettled=1"),
  get(`/api/orchestration/shell?resumeFrom=${sequence}`),
  get("/api/projects"),
]);
for (const threadId of threads) {
  await Promise.all([
    call("orchestration.getThreadProjection", { threadId }),
    stream("orchestration.subscribeThread", { threadId }),
    stream("orchestration.subscribeThread", { threadId, requestCompletionMarker: true }),
    stream("orchestration.subscribeThread", { threadId, requestCompletionMarker: true, afterSequence: sequence }),
    get(`/api/orchestration/threads/${threadId}`),
    get(`/api/orchestration/threads/${threadId}/bounded`),
    get(`/api/orchestration/threads/${threadId}/transcript`),
  ]);
  const projection = JSON.parse(lines.findLast((l) => l.includes("getThreadProjection"))).output.value;
  for (const item of projection.turnItems)
    await call("orchestration.getTurnItem", { threadId, itemId: item.id });
}
await call("orchestration.getThreadProjection", { threadId: "missing" });
await call("orchestration.getTurnItem", { threadId: "missing", itemId: "missing" });
await stream("orchestration.subscribeThread", { threadId: "missing" });
await get("/api/orchestration/threads/missing");
writeFileSync(out, lines.join("\n") + "\n");
console.log(lines.length, "answers at sequence", sequence);
process.exit(0);
