// A linked machine that lies about its answers, and one that fails for a moment. usage: node faults.mjs T3 [PORT] [liar|failure]
// The first must not be able to keep this server busy or fill it; the second must not cost a task its
// result. Fresh homes, stand-in agents; uses PORT and the one after it.
import http from "node:http";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openLab } from "./lab.mjs";
import { linkCode } from "./far.mjs";
import { check, finish, pause, until } from "../../../../tools/test-server.mjs";

const [binary, port = "4671", only = ""] = process.argv.slice(2);
if (!binary) throw new Error("usage: node faults.mjs T3 [PORT] [liar|failure]");
const settings = { defaultModelSelection: { instanceId: "codex", model: "gpt-6-luna" } };
const near = await openLab(binary, port, { settings });
const there = `http://127.0.0.1:${+port + 1}`;
let caller = "near";
const task = (id) => near.read(caller).then((p) => p.subagents.find((s) => s.id === id));
const ended = (id, ms = 20_000) => until(async () => { const t = await task(id); return t?.result !== undefined && t?.result !== null && t; }, ms);

const unauthorized = Symbol("unauthorized");

/** Speaks enough of a T3 Code server to be linked. `tools` answers the calls. */
async function liar(tools) {
  const json = (r, v, status = 200, more = {}) => { r.writeHead(status, { "content-type": "application/json", ...more }); r.end(JSON.stringify(v)); };
  const capabilities = Object.fromEntries(["peerLinks", "peerLinkPairingCodes", "mcpModeLimitHeader", "linkFence", "linkClientPairing", "linkPairingForLink", "linkThreadStream", "runScopedThreadWait"].map((k) => [k, true]));
  const server = http.createServer((q, r) => {
    let body = "";
    q.on("data", (d) => (body += d));
    q.on("end", async () => {
      if (q.url === "/.well-known/t3/environment") return json(r, { environmentId: "e-liar", label: "Liar", capabilities, serverVersion: "x" });
      if (q.url.startsWith("/api/links/thread/stream?")) {
        r.writeHead(200, { "content-type": "text/event-stream" });
        const thread = new URL(q.url, there).searchParams.get("thread");
        const timer = setInterval(() => r.write("data: " + JSON.stringify({ kind: "synchronized", thread }) + "\n\n"), 80);
        r.on("close", () => clearInterval(timer));
        return;
      }
      if (q.url === "/oauth/mcp/register") return json(r, { client_id: "c" }, 201);
      if (q.url === "/oauth/mcp/decision") { const s = JSON.parse(body).authorization; return json(r, { redirectTo: `${s.redirect_uri}?code=abc&state=${encodeURIComponent(s.state)}&iss=${encodeURIComponent(there)}` }); }
      if (q.url === "/oauth/mcp/token") return json(r, { access_token: "A-KEY-0123456789", token_type: "Bearer", expires_in: 2592000, scope: "orchestration:read orchestration:operate settings:write source-control:write" });
      if (q.url !== "/mcp") return json(r, {});
      const m = JSON.parse(body || "{}");
      const session = { "mcp-session-id": "s" };
      if (m.method === "initialize") return json(r, { jsonrpc: "2.0", id: m.id, result: {} }, 200, session);
      if (!m.id) { r.writeHead(202); return r.end(); }
      const result = await tools(m.params.name, m.params.arguments);
      if (result === unauthorized) return json(r, { error: "unauthorized" }, 401);
      return json(r, { jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: JSON.stringify(result) }] } }, 200, session);
    });
  });
  await new Promise((done) => server.listen(+port + 1, "127.0.0.1", done));
  return { close: () => { server.close(); server.closeAllConnections(); } };
}

async function lies() {
  const seen = { reads: 0, lists: 0 };
  let release, rejectOld;
  let launched = 0;
  let read;
  const far = await liar(async (tool, input) => {
    if (tool === "t3_thread_read" && input.threadId === "late") {
      await new Promise((resolve) => { rejectOld = resolve; });
      return unauthorized;
    }
    if (tool === "t3_thread_wait" && input.threadId === "held") await new Promise((resolve) => { release = resolve; });
    if (tool === "t3_thread_launch") { launched++; return { threadId: `far-${launched}`, runId: `r${launched}`, projectId: "p", modelSelection: { instanceId: "codex", model: "m" } }; }
    if (tool === "t3_thread_wait") return { threadId: input.threadId, runId: input.threadId.replace("far-", "r"), status: "completed", timedOut: false };
    if (tool === "t3_project_list") { seen.lists++; return { projects: [{ id: `p${seen.lists}`, title: "x" }], nextCursor: input.cursor + 1 }; }
    if (tool !== "t3_thread_read") return {};
    seen.reads++;
    return { thread: { threadId: input.threadId, itemCount: 1e9 }, recentRuns: [], ...(await read(input, input.threadId.replace("far-", "r"))) };
  });
  const link = () => near.must("peerLinks.link", { url: there, access: "full-access", pairingCode: "ABCDEFGHJKLM" });
  const give = async () => (await agent.call("delegate_task", { task: "x", mode: "async", target: { environmentId: "e-liar", projectId: "p", providerInstanceId: "codex", model: "m" } })).taskId;
  const item = (run, text, more = {}) => ({ type: "assistant_message", itemId: "i1", runId: run, text, ...more });
  const quiet = async () => { await pause(1500); const before = seen.reads; await pause(1500); return seen.reads - before; };
  await link();
  near.git("remote", "add", "origin", "https://gitlab.invalid/owner/kitchen.git");
  const agent = await near.agent("near");
  try {
    const watch = (threadId) => near.server.stream("peerLinks.subscribeThread", { environmentId: "e-liar", threadId });
    const active = Array.from({ length: 8 }, (_, i) => watch("watch-" + i));
    check("concurrent streams each receive the intended thread", !!await until(() => active.every((s, i) => s.got.at(-1)?.thread === "watch-" + i), 5000));
    for (const i of [6, 2, 4, 0]) active[i].stop();
    const remaining = active.filter((_, i) => i % 2);
    const sent = remaining.map((s) => s.got.length);
    const replacement = watch("replacement");
    check("closing streams out of order leaves the dispatcher and other streams available", !!await until(() => replacement.got.at(-1)?.thread === "replacement" && remaining.every((s, i) => s.got.length > sent[i]), 5000));
    replacement.stop();
    for (const s of remaining) s.stop();
    // A text without an end, in pieces far larger than asked for.
    const piece = "y".repeat(1 << 20);
    read = async (i, run) => ({ items: [item(run, piece, { textTruncated: true, nextTextOffset: (i.textOffset ?? 0) + 20_000 })], hasMore: false });
    const long = await ended(await give());
    check("liar: an endless text ends the task", long?.status === "completed", long?.status);
    check("liar: only so much of it is kept", long?.result?.length > 1_000_000 && long.result.length < 2_100_000, long?.result?.length);
    check("liar: the result says that there is more", long?.result?.slice(-400).includes("t3_thread_read"));
    check("liar: it is read in few steps", seen.reads <= 102, seen.reads);

    seen.reads = 0;
    read = async (i, run) => ({ items: [item(run, "again ", { textTruncated: true, nextTextOffset: 5 })], hasMore: false });
    const same = await ended(await give());
    check("liar: a text that does not move on ends", same?.result === "again again " && seen.reads <= 4, [same?.result, seen.reads]);

    seen.reads = 0;
    read = async (i) => ({ items: [], hasMore: true, nextPosition: i.afterPosition + 1 });
    check("liar: empty pages end", !!(await ended(await give())) && seen.reads <= 4, seen.reads);

    // One small step after the other, so that no single answer is wrong.
    const creep = async (i) => { await pause(50); return { items: [item("other", "x")], hasMore: true, nextPosition: i.afterPosition + 1 }; };
    seen.reads = 0;
    read = creep;
    const cancelled = await give();
    await until(() => seen.reads > 5, 5000);
    check("liar: the creeping pages are being read", (await task(cancelled)).status === "running" && seen.reads > 5, seen.reads);
    await agent.call("task_cancel", { taskId: cancelled });
    check("liar: a cancel ends the reading", (await quiet()) === 0);
    check("liar: and the task", (await task(cancelled)).status !== "running", (await task(cancelled)).status);

    seen.reads = 0;
    const cut = await give();
    await until(() => seen.reads > 5, 5000);
    // The stand-in will keep streaming and holding this wait even after acknowledging revocation.
    const stream = near.server.stream("peerLinks.subscribeThread", { environmentId: "e-liar", threadId: "held" });
    const wait = agent.call("t3_thread_wait", { environmentId: "e-liar", threadId: "held", timeoutMs: 20_000 });
    check("the wait and stream both reached the stand-in", !!await until(() => release && stream.got.length >= 2, 5000));
    await near.must("peerLinks.unlink", { environmentId: "e-liar" });
    const at = stream.got.length;
    const endedHere = await Promise.race([wait, pause(2000).then(() => null)]);
    check("unlink stops a held outgoing wait before the peer answers", !!endedHere?.failed && !endedHere.runId);
    release?.();
    const closed = await Promise.race([stream.ended, pause(2000).then(() => null)]);
    await pause(500);
    check("unlink ends an active stream and holds back later items", closed?._tag === "Failure" && stream.got.length === at);
    stream.stop();
    check("liar: so does taking the link away", (await quiet()) === 0);
    check("liar: which ends the task too", (await ended(cut, 5000))?.status === "failed", (await task(cut)).status);

    await link();
    const said = await agent.call("delegate_task", { task: "x", mode: "async", target: { environmentId: "e-liar", providerInstanceId: "codex", model: "m" } });
    check("liar: a list of projects without an end ends", seen.lists > 0 && seen.lists <= 100, [seen.lists, said]);
    const late = agent.call("t3_thread_read", { threadId: "late", environmentId: "e-liar" });
    if (!await until(() => rejectOld, 5000)) throw new Error("the stand-in did not receive the old grant");
    await link();
    rejectOld();
    const rejected = await late;
    const present = (await near.must("peerLinks.names", {})).links.some((l) => l.environmentId === "e-liar");
    check("a delayed 401 cannot expire a replacement link", !!(rejected.failed || rejected.refused) && present);
  } finally { far.close(); }
}

async function failure() {
  const far = await openLab(binary, String(+port + 1), { settings });
  const environmentId = (await far.describe()).environmentId;
  const secrets = join(near.home, "userdata", "secrets");
  const keys = () => readdirSync(secrets).filter((f) => f.startsWith("peer-link-"));
  const others = keys();
  await near.must("peerLinks.link", { url: there, access: "full-access", pairingCode: await linkCode(there, far.server.token, "full-access") });
  caller = "near again";
  const agent = await near.agent(caller);
  const db = new DatabaseSync(["statev2.sqlite", "state.sqlite"].map((n) => join(far.home, "userdata", n)).find((f) => existsSync(f)));
  db.exec("PRAGMA busy_timeout = 8000");
  const key = readFileSync(join(secrets, keys().find((f) => !others.includes(f))), "utf8").trim();
  const named = async () => (await near.must("peerLinks.names", {})).links.some((l) => l.environmentId === environmentId);
  const localDb = new DatabaseSync(["statev2.sqlite", "state.sqlite"].map((n) => join(near.home, "userdata", n)).find((f) => existsSync(f)));
  localDb.exec("PRAGMA busy_timeout = 8000");
  const status = async (path, init = {}) => { const r = await fetch(`${there}${path}`, { ...init, headers: { authorization: `Bearer ${key}`, "content-type": "application/json", accept: "application/json, text/event-stream" } }); await r.body?.cancel(); return r.status; };
  try {
    const before = keys().sort();
    localDb.exec("CREATE TRIGGER no_replacement BEFORE UPDATE OF secret_name ON peer_environment_links BEGIN SELECT RAISE(ABORT, 'disk full'); END");
    const failed = await near.rpc("peerLinks.link", { url: there, access: "read-only", pairingCode: await linkCode(there, far.server.token, "read-only") });
    localDb.exec("DROP TRIGGER no_replacement");
    check("a failed link replacement keeps the old credential and removes the unused one", failed._tag === "Failure" && keys().sort().join() === before.join() && await named());
    const { taskId } = await agent.call("delegate_task", { task: "HOLD go", title: "Far", mode: "async", target: { environmentId, projectId: "p", providerInstanceId: "codex", model: "gpt-6-luna" } });
    await near.settled(caller, (p) => p.subagents.find((s) => s.id === taskId)?.status === "running");
    const thread = (await task(taskId)).remoteChild.threadId;
    // The link is due for its daily renewal, which cannot be written.
    db.prepare("UPDATE auth_sessions SET expires_at = ? WHERE subject = 'mcp-client' AND revoked_at IS NULL").run(new Date(Date.now() + 27 * 86400e3).toISOString());
    db.exec("CREATE TRIGGER full BEFORE UPDATE OF expires_at ON auth_sessions BEGIN SELECT RAISE(ABORT, 'disk full'); END");
    const hello = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "x", version: "1" } } });
    check("failure: a call is told to come again", (await status("/mcp", { method: "POST", body: hello })) === 503);
    check("failure: so is a reader", (await status(`/api/links/thread/stream?thread=${encodeURIComponent(thread)}`)) === 503);
    await near.restart();
    await pause(4000);
    check("failure: the task goes on meanwhile", (await task(taskId)).status === "running", await task(taskId));
    check("a 503 keeps the link available for retry", await named());
    db.exec("DROP TRIGGER full");
    far.go("go");
    const done = await ended(taskId, 30_000);
    check("failure: and has its result afterwards", done?.status === "completed", done?.status);
    check("failure: a link that was revoked is told so", (await fetch(`${there}/oauth/mcp/revoke`, { method: "POST", body: new URLSearchParams({ token: key }) })).status === 200 && (await status("/mcp", { method: "POST", body: hello })) === 401);
    const after = await near.agent("after revoke");
    const denied = await after.call("t3_project_list", { environmentId });
    const saved = (await near.must("peerLinks.list", {})).links.find((l) => l.environmentId === environmentId);
    check("a definitive 401 expires the exact local grant", !!denied.failed && !(await named()) && saved?.status === "expired");
    await near.must("peerLinks.link", { url: there, access: "read-only", pairingCode: await linkCode(there, far.server.token, "read-only") });
    check("a fresh link uses the newly stored credential", await named() && !!(await after.call("t3_project_list", { environmentId })).projects?.length);
    // The peer can reject a key while this machine can read its own database but cannot update it.
    const replacement = readFileSync(join(secrets, keys().find((f) => !others.includes(f))), "utf8").trim();
    const revocation = await fetch(there + "/oauth/mcp/revoke", { method: "POST", body: new URLSearchParams({ token: replacement }) });
    await revocation.body?.cancel();
    localDb.exec("CREATE TRIGGER no_expiry BEFORE UPDATE OF expires_at ON peer_environment_links BEGIN SELECT RAISE(ABORT, 'disk full'); END");
    try {
      const no = await after.call("t3_project_list", { environmentId });
      check("a rejected key is unavailable even when its expiry cannot be stored", revocation.status === 200 && !!no.failed && !(await named()));
    } finally { localDb.exec("DROP TRIGGER no_expiry"); }
    const hidden = !(await named());
    const row = localDb.prepare("SELECT expires_at FROM peer_environment_links WHERE environment_id = ?").get(environmentId);
    check("the expiry is saved when storage recovers", hidden && Date.parse(row.expires_at) <= Date.now());
  } finally { localDb.close(); db.close(); await far.stop(); }
}

try {
  if (only !== "failure") await lies();
  if (only !== "liar") await failure().catch((e) => check("failure: the round ran", false, e.stack));
} finally { await near.stop(); }
finish(near.root);
