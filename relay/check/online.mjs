// Checks a relay that is already deployed, over the internet and with one shared name: signs in,
// links a throwaway `t3` with a stand-in provider, uses it, breaks the connection in each way, and
// tries what a stranger would. It removes the machine at the end. Use it only on a relay for trying:
// it expects no other machine there.
// usage: KEY_FILE=FILE [RESTART='command that restarts the relay'] node relay/check/online.mjs T3_RELAY T3 https://NAME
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

const me = new Browser();
const right = await me.open(`${home}/signin`, { form: { key: KEY }, follow: false });
check("the key opens the dashboard", right.status === 303 && (await me.open(`${home}/`)).body.includes("Add your first machine"), right.status);

// ---- a machine ----
const provider = path.join(root, "codex");
fs.writeFileSync(provider, `#!/bin/sh\nexec '${process.execPath}' '${path.join(import.meta.dirname, "provider.mjs")}' "$@"\n`, { mode: 0o755 });
const settings = { responseStreamingMode: "paragraph", providerInstances: { codex: { driver: "codex", enabled: true, environment: [{ name: "CODEX_HOME", value: path.join(root, "codex-home") }], config: { binaryPath: provider } }, claudeAgent: { driver: "claudeAgent", enabled: false, config: { binaryPath: "/nowhere/at-all" } } } };
const repo = path.join(root, "repo");
execFileSync("git", ["init", "-q", "-b", "main", repo]);
let local = await server(t3, path.join(root, "t3"), { settings });
const box = await link(program, { origin }, path.join(root, "link"), { base: local.home, name: "trial", t3 });
const { seen } = await approve(me, { origin: home }, box.code);
check("the dashboard shows the code's machine and its key", seen.body.includes("trial") && seen.body.includes(box.child.said.match(/key is (\S+)\./)[1]), seen.body);
check("the machine comes online", (await online(box)) === origin, box.child.said);
const list = () => me.open(`${home}/`);
const label = (await until(async () => { const l = await list(); return l.body.includes("Online</span>") && l; }))?.body.match(/machines\/(trial-\w+)"/)?.[1];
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

const big = crypto.randomBytes(50_000_000);
const hash = (b) => crypto.createHash("sha256").update(b).digest("hex");
const send = (method, where, body) => new Promise((done, no) => {
  const q = https.request({ host, method, path: where, headers: body && { "content-length": body.length } }, (res) => { const parts = []; res.on("data", (d) => parts.push(d)); res.on("end", () => done({ status: res.statusCode, body: Buffer.concat(parts) })); res.on("error", no); });
  q.on("error", no);
  q.end(body);
});
if (![...pieces].length || (await client.call("orchestration.getThreadProjection", { threadId: "t" })).value?.runs?.[0]?.status !== "running") await say("t", 2);
const slot = (await client.call("attachments.createUploadUrl", { type: "file", name: "big.bin", mimeType: "video/mp4", sizeBytes: big.length })).value;
const from = pieces.size;
began = Date.now();
const up = await send("POST", slot.relativeUrl, big);
const upMs = Date.now() - began;
const asset = (await client.call("assets.createUrl", { resource: { _tag: "attachment", attachmentId: slot.attachmentId, mimeType: "video/mp4" } })).value;
began = Date.now();
const down = await send("GET", asset.relativeUrl);
const downMs = Date.now() - began;
const rate = (ms) => `${((big.length * 8) / ms / 1000).toFixed(0)} Mbit/s`;
check(`50 MB go up (${rate(upMs)}) and down (${rate(downMs)}) unharmed`, up.status === 204 && down.status === 200 && hash(down.body) === hash(big), [up.status, down.status, down.body.length]);
began = Date.now();
const pair = await Promise.all([send("GET", asset.relativeUrl), send("GET", asset.relativeUrl)]);
console.log(`     two downloads at once: ${rate((Date.now() - began) / 2)} together`);
check("and both are whole", pair.every((p) => hash(p.body) === hash(big)));
await pause(1000);
const busy = [...pieces.values()].slice(from);
console.log(`     age of a piece of the answer when it is seen, median and worst: ${middle(calm)} and ${Math.max(...calm)} ms alone, ${middle(busy)} and ${Math.max(...busy)} ms during the transfers`);

// ---- what a stranger gets now that a machine is there ----
const bare = (where, more = {}) => request("", { host, path: where, ...more });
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
await me.open(`${home}/signout/everywhere`, { form: {} });
check("signed out everywhere, the dashboard asks again", (await list()).status === 401);
await me.open(`${home}/signin`, { form: { key: KEY } });
await me.open(`${home}/machines/${label}/remove`, { form: { sure: "yes" } });
check("a removed machine is gone, and its connector stops", (await until(() => connector.exitCode !== null, 15000)) && (await list()).body.includes("Add your first machine") && (await bare("/api/auth/session")).status !== 200, connector.said);
await command(program, box.home, ["unlink"]);
said.push(box.child.said, connector.said);
check("the key is in no output", !said.join("").includes(KEY));
await finish();
