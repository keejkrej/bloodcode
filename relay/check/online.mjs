// Checks a relay that is already deployed, over the internet and with one shared name: signs in,
// links a throwaway `t3` with a stand-in provider, uses it, breaks the connection in each way, and
// tries what a stranger would. It removes the machine at the end. Use it only on a relay for trying:
// it expects no other machine there.
// usage: KEY_FILE=FILE [RESTART='command that restarts the relay'] node relay/check/online.mjs T3_RELAY T3 https://NAME
//   SPEED=1 measures only how fast it is, and prints what both programs counted, one line a second: how much
//   is on the way and may be, what the way takes, and what long transfers waited for. The relay counts when
//   it runs with RELAY_TRACE=1, and only the owner sees it. Transfers take a few minutes at 10 Mbit/s. Then
//   it also sends plain bytes to the relay and back without a machine. Machine and visitor share this
//   computer's line here, so "both at once" of these is the most that a transfer through a machine can get.
//   KEY_FILE holds RELAY_KEY. SOAK=SECONDS keeps a socket open that long and counts the breaks.
import { execFileSync, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import https from "node:https";
import path from "node:path";
import { approve, Browser, check, command, finish, link, online, onward, pause, request, root, rpc, server, start, stop, tokenOf, until } from "./stand.mjs";

const [program, t3] = process.argv.slice(2, 4).map((p) => path.resolve(p));
const { origin, host } = new URL(process.argv[4]);
const home = `${origin}/-relay/home`;
const KEY = fs.readFileSync(process.env.KEY_FILE, "utf8").trim();
const middle = (list, q = 0.5) => [...list].sort((a, b) => a - b)[Math.floor((list.length - 1) * q)];
const said = [];

// ---- whatever happens, no machine stays behind: the relay would take no other ----
const me = new Browser();
let label;
const tidy = async () => {
  await me.open(`${home}/signin`, { form: { key: KEY } });
  const left = (await me.open(`${home}/`)).body.match(/machines\/(trial-\w+)"/)?.[1];
  if (left) await me.open(`${home}/machines/${left}/remove`, { form: { sure: "yes" } });
  return left;
};
let died = false;
const die = async (why) => {
  if (died) return;
  died = true;
  check("the check gets to its end", false, why?.stack ?? String(why));
  console.log(`     ${await tidy().then((left) => (left ? `removed ${left}` : "no machine was left"), (e) => `could not remove the machine: ${e.message}`)}`);
  await finish();
};
process.on("uncaughtException", die);
process.on("unhandledRejection", die);
for (const s of ["SIGINT", "SIGTERM"]) { process.removeAllListeners(s); process.once(s, () => die(s)); }
const old = await tidy();
if (old) console.log(`     removed ${old}, which an earlier run left behind`);
me.jar?.clear?.();

// ---- a stranger, before anything is linked ----
const stranger = new Browser();
const front = await stranger.open(`${origin}/`);
check("a stranger is asked for the key and sees nothing else", front.status === 401 && front.body.includes('type="password"') && !front.body.includes("machines/"), front.body);
check("the page may not be framed, kept or scripted by others", front.headers["cache-control"] === "no-store" && /frame-ancestors 'none'/.test(front.headers["content-security-policy"] ?? "") && /max-age=\d{6,}/.test(front.headers["strict-transport-security"] ?? ""), front.headers);
const plain = await fetch(`http://${host}/`, { redirect: "manual" });
check("plain http leads to https", plain.status === 301 && plain.headers.get("location")?.startsWith("https://"), plain.status);
const wrong = await stranger.open(`${home}/signin`, { form: { key: "0".repeat(64) }, follow: false });
check("a wrong key is refused", wrong.status === 403 && !wrong.headers["set-cookie"], wrong.status);
const foreign = await stranger.open(`${home}/signin`, { form: { key: KEY }, from: "https://example.com", follow: false });
check("another site cannot send even the right one", foreign.status === 403 && !foreign.headers["set-cookie"], foreign.status);

const right = await me.open(`${home}/signin`, { form: { key: KEY }, follow: false });
check("the key opens the dashboard", right.status === 303 && (await me.open(`${home}/`)).body.includes("Add your first machine"), right.status);

// ---- a machine ----
const provider = path.join(root, "codex");
fs.writeFileSync(provider, `#!/bin/sh\nPIECES=2000 exec '${process.execPath}' '${path.join(import.meta.dirname, "provider.mjs")}' "$@"\n`, { mode: 0o755 });
const settings = { responseStreamingMode: "paragraph", providerInstances: { codex: { driver: "codex", enabled: true, environment: [{ name: "CODEX_HOME", value: path.join(root, "codex-home") }], config: { binaryPath: provider } }, claudeAgent: { driver: "claudeAgent", enabled: false, config: { binaryPath: "/nowhere/at-all" } } } };
const repo = path.join(root, "repo");
execFileSync("git", ["init", "-q", "-b", "main", repo]);
let local = await server(t3, path.join(root, "t3"), { settings });
const box = await link(program, { origin }, path.join(root, "link"), { base: local.home, name: "trial", t3, env: { ...(process.env.SPEED && { T3_RELAY_TRACE: "1" }), ...(process.env.T3_RELAY_CA && { T3_RELAY_CA: process.env.T3_RELAY_CA }) } });
const { seen } = await approve(me, { origin: home }, box.code);
check("the dashboard shows the code's machine and its key", seen.body.includes("trial") && seen.body.includes(box.child.said.match(/key is (\S+)\./)[1]), seen.body);
check("the machine comes online", (await online(box)) === origin, box.child.said);
const list = () => me.open(`${home}/`);
label = (await until(async () => { const l = await list(); return l.body.includes("Online</span>") && l; }))?.body.match(/machines\/(trial-\w+)"/)?.[1];
check("and the list shows it", label, (await list()).body);

const opened = await me.open(`${home}/machines/${label}/open`, { form: {} });
const to = onward(opened);
check("Open leads to it with a one-time code", to.startsWith(`${origin}/pair#token=`), opened.body);
let began = Date.now();
const page = await me.open(to);
const assets = [...new Set([...page.body.matchAll(/(?:src|href)="(\/[^"]+\.(?:js|css|wasm))"/g)].map((m) => m[1]))];
const loaded = await Promise.all(assets.map((a) => request("", { host, path: a })));
check(`its web client loads (${Date.now() - began} ms)`, page.status === 200 && assets.length > 0 && loaded.every((a) => a.status === 200), [page.status, assets, loaded.map((a) => a.status)]);
const code = new URL(to).hash.replace("#token=", "");
const bearer = await tokenOf(origin, code);
check("the code works once", await tokenOf(origin, code).then(() => false, () => true));
let client = await rpc(origin, bearer);

async function leave(connector) {
  await me.open(`${home}/signout/everywhere`, { form: {} });
  check("signed out everywhere, the dashboard asks again", (await list()).status === 401);
  await me.open(`${home}/signin`, { form: { key: KEY } });
  await me.open(`${home}/machines/${label}/remove`, { form: { sure: "yes" } });
  check("a removed machine is gone, and its connector stops", (await until(() => connector.exitCode !== null, 15000)) && (await list()).body.includes("Add your first machine") && (await bare("/api/auth/session")).status !== 200, connector.said);
  await command(program, box.home, ["unlink"]);
}
const bare = (where, more = {}) => request("", { host, path: where, ...more });

const big = crypto.randomBytes(Number(process.env.SIZE ?? 50_000_000));
const hash = (b) => crypto.createHash("sha256").update(b).digest("hex");
const send = (method, where, body, headers = {}) => new Promise((done, no) => {
  const q = https.request({ host, method, path: where, agent: false, headers: { ...headers, ...(body && { "content-length": body.length }) } }, (res) => { const parts = []; res.on("data", (d) => parts.push(d)); res.on("end", () => done({ status: res.statusCode, body: Buffer.concat(parts) })); res.on("error", no); });
  q.on("error", no);
  q.end(body);
});
/** What a call answers. One without a value is told in full, and tried again on a new socket if this one was cut. */
async function asked(tag, payload) {
  for (let tries = 0; tries < 3; tries += 1) {
    const got = await client.call(tag, payload);
    if (got.value !== undefined) return got.value;
    check(`${tag} answers`, false, { got, socket: client.closed ? `cut ${Date.now() - client.closed} ms ago` : "open", connector: box.child.said.slice(-300) });
    await pause(1000);
    if (client.closed) { client = await until(() => rpc(origin, bearer).catch(() => undefined), 60000); watched?.(); }
  }
  throw new Error(`${tag} never answered`);
}
let watched;
const upload = () => asked("attachments.createUploadUrl", { type: "file", name: "big.bin", mimeType: "video/mp4", sizeBytes: big.length });
const download = async (slot) => (await asked("assets.createUrl", { resource: { _tag: "attachment", attachmentId: slot.attachmentId, mimeType: "video/mp4" } })).relativeUrl;
/** Sends the file until it arrived, and tells about each time that it did not. */
async function sent() {
  for (let tries = 0; tries < 3; tries += 1) {
    const slot = await upload(), from = Date.now();
    const up = await send("POST", slot.relativeUrl, big).catch((e) => ({ status: 0, body: e.message }));
    if (up.status === 204) return { slot, ms: Date.now() - from };
    check("the upload is taken", false, { status: up.status, body: String(up.body).slice(0, 300), after: `${Date.now() - from} ms`, socket: client.closed ? "cut" : "open", connector: box.child.said.slice(-300) });
  }
  throw new Error("no upload was taken");
}

// ---- only how fast it is ----
if (process.env.SPEED) {
  // What the system counts about the connector's own connection: bytes sent again tell of a lossy line.
  const lost = () => { try { const [head, ...rows] = execFileSync("nettop", ["-x", "-n", "-L", "1", "-m", "tcp", "-p", String(box.child.pid), "-J", "bytes_in,bytes_out,rx_dupe,rx_ooo,re-tx,rtt_avg,rcvsize,tx_win"], { encoding: "utf8" }).trim().split("\n"); return `${head.slice(1)} ${rows.find((x) => new RegExp(`<->\\S+[.:]${new URL(origin).port || 443},`).test(x))?.replace(/^[^,]*,/, "") ?? "?"}`; } catch { return "unknown"; } };
  const names = { sent_mbit: "sent", got_mbit: "got", window_kb: "window", on_way_kb: "on way", unsent_kb: "unsent", rate_mbit: "way takes", best_ms: "best", last_ms: "last", worst_ms: "worst", there_ms: "queue there", back_ms: "queue back", shared: "shared", window: "wait:window", socket: "wait:socket", reader: "wait:reader", source: "wait:source", busy_ms: "busy", turns: "turns" };
  const counted = async () => [...(await me.open(`${home}/speed`)).body.split("\n"), ...box.child.said.split("\n")].filter((l) => l.startsWith('{"side"')).map((l) => JSON.parse(l));
  console.log(`     the relay counts: ${(await me.open(`${home}/speed`)).status === 200 ? "yes" : "no, it runs without RELAY_TRACE=1"}`);
  const measure = async (what, bytes, run) => {
    const before = (await counted()).length, times = [];
    let moving = true;
    began = performance.now();
    const all = run().finally(() => (moving = false));
    while (moving) { const from = performance.now(); await client.call("server.getConfig", {}); times.push(performance.now() - from); await pause(50); }
    const answers = [await all].flat(), ms = performance.now() - began;
    check(`${what}: ${((bytes * 8) / ms / 1000).toFixed(1)} Mbit/s; a call beside it ${middle(times).toFixed(0)} ms, worst twentieth ${middle(times, 0.95).toFixed(0)}, worst ${Math.max(...times).toFixed(0)}`, answers.every((a) => a.status < 300), answers.map((a) => a.status));
    await pause(1500);
    console.log(`     the connector's connection: ${lost()}`);
    for (const l of (await counted()).sort((a, b) => a.at - b.at).slice(before)) console.log(`       ${l.side.padEnd(7)} ${Object.entries(names).map(([k, n]) => `${n} ${l[k]}`).join(", ")}`);
  };
  await measure("calls alone", 0, () => pause(5000).then(() => ({ status: 200 })));
  const plainly = (await me.open(`${home}/speed`)).status === 200;
  const PLAIN = 20_000_000, block = Buffer.alloc(PLAIN, 1);
  const get = () => send("GET", "/-relay/home/speed/plain", undefined, { cookie: me.cookies(host) });
  const put = () => send("POST", "/-relay/home/speed/plain", block, { cookie: me.cookies(host), origin });
  const alone = async (when) => {
    if (!plainly) return;
    await measure(`the road ${when}, 20 MB from the relay without a machine`, PLAIN, get);
    await measure(`the road ${when}, 20 MB to the relay`, PLAIN, put);
    await measure(`the road ${when}, both at once, as each file through a machine is`, PLAIN, () => Promise.all([get(), put()]));
  };
  await alone("before");
  const slot = await upload();
  await measure("one upload", big.length, () => send("POST", slot.relativeUrl, big));
  const where = await download(slot);
  await measure("one download", big.length, () => send("GET", where));
  await measure("two downloads", 2 * big.length, () => Promise.all([send("GET", where), send("GET", where)]));
  const second = await upload();
  await measure("up and down together", 2 * big.length, () => Promise.all([send("GET", where), send("POST", second.relativeUrl, big)]));
  await alone("after");
  await leave(box.child);
  await finish();
}

// ---- chats, terminals, files ----
const took = [];
for (let i = 0; i < 30; i += 1) { began = performance.now(); await client.call("server.getConfig", {}); took.push(performance.now() - began); }
console.log(`     a call there and back: ${middle(took).toFixed(0)} ms, worst ${Math.max(...took).toFixed(0)}`);
await until(async () => (await client.call("server.refreshProviders", {})).value?.providers?.some((p) => p.instanceId === "codex" && p.status === "ready"), 20000);
const modelSelection = { instanceId: "codex", model: "stand-in", options: [{ id: "reasoningEffort", value: "low" }] };
const dispatch = (c) => client.call("orchestration.dispatchCommand", c);
await client.call("projects.mutate", { type: "project.create", commandId: "p", projectId: "p", title: "Check", workspaceRoot: repo });
const make = (id) => dispatch({ type: "thread.create", commandId: id, threadId: id, createdBy: "user", creationSource: "web", projectId: "p", title: "Check", modelSelection, runtimeMode: "full-access", interactionMode: "default", branch: null, worktreePath: null });
const say = (id, n) => dispatch({ type: "message.dispatch", commandId: `${id}-${n}`, threadId: id, messageId: `${id}-${n}-message`, text: "Talk.", attachments: [], createdBy: "user", creationSource: "web", dispatchMode: { type: "start_immediately" }, modelSelection });
const pieces = new Map();
const watch = (c) => c.stream("orchestration.subscribeThread", { threadId: "t" }, (values) => { const now = Date.now(); for (const [, i, at] of JSON.stringify(values).matchAll(/(\d+)@(\d{13}) /g)) if (!pieces.has(`${at}/${i}`)) pieces.set(`${at}/${i}`, now - Number(at)); });
watched = () => watch(client);
check("a thread is made", (await make("t"))._tag === "Success");
watch(client);
check("a message is sent", (await say("t", 1))._tag === "Success");
check("the answer streams", await until(() => pieces.size > 20));
const calm = [...pieces.values()].slice(1);

const term = { threadId: "t", terminalId: "one" };
let screen = "";
await client.call("terminal.open", { ...term, cwd: repo, cols: 80, rows: 24 });
client.stream("terminal.attach", { ...term, cols: 80, rows: 24 }, (values) => { for (const v of values) screen += v.data ?? v.snapshot?.history ?? ""; });
const type = (data) => client.call("terminal.write", { ...term, data });
await type("echo made-$((6*7))\r");
check("a terminal runs", await until(() => screen.includes("made-42")), screen);
const echo = [];
for (let i = 0; i < 15; i += 1) { const mark = `k${i}z`; began = performance.now(); type(mark); await until(() => screen.includes(mark), 5000); echo.push(performance.now() - began); }
await type("\x15");
console.log(`     a key pressed in the terminal shows after ${middle(echo).toFixed(0)} ms, worst ${Math.max(...echo).toFixed(0)}`);
await type("i=0; while [ $i -lt 30000 ]; do echo line-$i-of-many; i=$((i+1)); done; echo all-$((1+1))-there\r");
check("much output arrives to its end", await until(() => screen.includes("all-2-there"), 40000), screen.slice(-200));

let said2 = 1;
/** How old the pieces of a streaming answer are when they are seen, while something else runs. */
const ages = [];
async function beside(what, run) {
  const runs = (await client.call("orchestration.getThreadProjection", { threadId: "t" })).value?.runs ?? [];
  if (!runs.some((r) => r.status === "running")) { await say("t", (said2 += 1)); const n = pieces.size; await until(() => pieces.size > n + 5); }
  const from = pieces.size, got = await run();
  const seen = [...pieces.values()].slice(from);
  ages.push(seen.length ? `${what} ${middle(seen)} and ${Math.max(...seen)}` : `${what}: none seen`);
  return got;
}
const { slot, ms: upMs } = await beside("an upload", sent);
const asset = { relativeUrl: await download(slot) };
began = Date.now();
const down = await beside("a download", () => send("GET", asset.relativeUrl));
const downMs = Date.now() - began;
const rate = (ms) => `${((big.length * 8) / ms / 1000).toFixed(0)} Mbit/s`;
check(`50 MB go up (${rate(upMs)}) and down (${rate(downMs)}) unharmed`, down.status === 200 && hash(down.body) === hash(big), [down.status, down.body.length]);
began = Date.now();
const pair = await beside("two downloads", () => Promise.all([send("GET", asset.relativeUrl), send("GET", asset.relativeUrl)]));
console.log(`     two downloads at once: ${rate((Date.now() - began) / 2)} together`);
check("and both are whole", pair.every((p) => hash(p.body) === hash(big)));
console.log(`     age of a piece of the answer when it is seen, median and worst ms: alone ${middle(calm)} and ${Math.max(...calm)}, beside ${ages.join(", ")}`);

// ---- what a stranger gets now that a machine is there ----
const refused = async (what, answers, fits) => { const got = await Promise.all(answers); check(what, got.every(fits), got.map((g) => [g.status, g.body.slice(0, 120)])); };
await refused("a stranger gets no ticket, whatever address they claim", [{}, { "x-forwarded-for": "127.0.0.1" }, { "x-real-ip": "127.0.0.1" }, { forwarded: "for=127.0.0.1" }, { authorization: "Bearer x" }].map((headers) => bare("/api/auth/websocket-ticket/rpc", { method: "POST", headers, body: "" })), (g) => g.status === 401 || g.status === 403);
await refused("nor the dashboard's pages and buttons", ["/", "/activity", `/machines/${label}/open`].map((p) => bare(`/-relay/home${p}`)).concat(["open", "phone", "remove", "devices"].map((p) => bare(`/-relay/home/machines/${label}/${p}`, { method: "POST", headers: { origin, "content-type": "application/x-www-form-urlencoded" }, body: "sure=yes" }))), (g) => [401, 404].includes(g.status) && !g.body.includes("Online</span>"));
const socketOf = (url) => new Promise((done) => { const s = new WebSocket(url); s.onopen = () => { s.close(); done("opened"); }; s.onerror = () => done("refused"); });
const sockets = await Promise.all(["/ws?orchestrationProtocol=2", "/ws?orchestrationProtocol=2&wsTicket=x", "/-relay/attach"].map((p) => socketOf(`wss://${host}${p}`)));
check("nor a chat's socket", sockets[0] === "refused" && sockets[1] === "refused", sockets);
// The long part is what the server signed; behind it stands only the file's name.
const altered = (url) => url.replace(/[\w.-]{60,}/, (signed) => `${signed.slice(0, -9)}${signed.at(-9) === "A" ? "B" : "A"}${signed.slice(-8)}`);
await refused("the upload's address does not work twice or altered", [bare(slot.relativeUrl, { method: "POST", body: "x" }), bare(altered(asset.relativeUrl))], (g) => g.status >= 400);
check("a page of the machine cannot register a service worker", (await bare("/sw.js", { headers: { "service-worker": "script" } })).status === 403);

// ---- broken connections ----
async function back() {
  client = await until(() => rpc(origin, bearer).catch(() => undefined), 180000);
  if (!client) return false;
  return (await client.call("server.getConfig", {}))._tag === "Success";
}
began = Date.now();
await stop(box.child, "SIGKILL");
check("without its connector the client hears it", await until(() => client.closed, 10000), client.closed);
console.log(`     after ${client.closed - began} ms`);
began = Date.now();
const gone = await bare("/");
check(`and visitors are told, after a wait for its return (${gone.status}, ${Date.now() - began} ms)`, gone.status >= 500 && gone.status < 600, gone.body);
began = Date.now();
let connector = start(program, ["run", "--home", box.home]);
let was = await back();
check(`a new connector brings it back (${Date.now() - began} ms)`, was, connector.said);
await stop(local.child, "SIGKILL");
await until(() => client.closed, 10000);
fs.rmSync(path.join(local.home, "userdata", "server-runtime.json"), { force: true });
began = Date.now();
local = await server(t3, local.home, {});
was = await back();
check(`a new t3 as well, on another port (${Date.now() - began} ms)`, was, connector.said);

if (process.env.RESTART) {
  let answers = [];
  let watching = true;
  const watcher = (async () => { while (watching) { answers.push([Date.now(), await bare("/-relay/health").then((r) => r.status, (e) => e.code)]); await pause(500); } })();
  const closedBefore = client.closed;
  began = Date.now();
  const child = spawn("/bin/sh", ["-c", process.env.RESTART], { stdio: "ignore" });
  await new Promise((done) => child.once("exit", done));
  const heard = await until(() => client.closed !== closedBefore && client.closed, 240000);
  check(`the client hears that the relay restarted (${heard - began} ms after the command)`, heard);
  check("and is back with the same sign-in", await back(), connector.said.slice(-400));
  console.log(`     back ${Date.now() - heard} ms after it was cut`);
  await until(async () => (await list()).body.includes("Online</span>"), 60000);
  check("the owner's session and the machine survived", (await list()).body.includes("Online</span>"));
  await pause(20000);
  watching = false; await watcher;
  const bad = answers.filter(([, a]) => a !== 200);
  console.log(`     while it changed, ${bad.length} of ${answers.length} health calls failed: ${JSON.stringify([...new Set(bad.map(([, a]) => a))])}${bad.length ? `, over ${bad.at(-1)[0] - bad[0][0]} ms` : ""}`);
}

if (process.env.SOAK) {
  let breaks = 0, calls = 0, worst = 0;
  for (const end = Date.now() + Number(process.env.SOAK) * 1000; Date.now() < end;) {
    // Long silences too, because proxies cut quiet connections.
    await pause([1000, 5000, 70000, 1000, 130000][calls % 5]);
    if (client.closed) { breaks += 1; console.log(`     cut after ${calls} calls: ${connector.said.slice(-200)}`); await back(); }
    began = performance.now(); await client.call("server.getConfig", {}); worst = Math.max(worst, performance.now() - began); calls += 1;
  }
  check(`an open socket lasts ${process.env.SOAK} s (${calls} calls, worst ${worst.toFixed(0)} ms)`, breaks === 0, breaks);
}

// ---- the end ----
await leave(connector);
said.push(box.child.said, connector.said);
check("the key is in no output", !said.join("").includes(KEY));
await finish();
