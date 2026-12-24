// What strangers, other people's accounts, machines and relays try, and what must come of it.
// usage: node relay/check/attacks.mjs T3_RELAY
import net from "node:net";
import path from "node:path";
import { approve, Browser, check, finish, frame, identity, link, messages, nonce, online, onward, pause, relay, request, root, SETUP, signIn, signInService, standInServer, start, stop, transcript, until, word, wordOf } from "./stand.mjs";
import http from "node:http";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";

const program = path.resolve(process.argv[2]);
const app = await signInService();
const r = await relay(program, app);
const secrets = [app.secret, SETUP];

// ---- signing in ----
const thief = new Browser("203.0.113.66");
const me = new Browser("198.51.100.7");
let page = await me.open(`${r.origin}/signin`);
check("a stranger's setup code is refused", (await me.open(`${r.origin}/setup`, { form: { code: "not-the-setup-code" } })).status === 403);
check("nobody sets it up without signing in", (await thief.open(`${r.origin}/setup`, { form: { code: SETUP } })).status === 403);
await me.open(`${r.origin}/setup`, { form: { code: SETUP } });
app.person = "person-2";
page = await thief.open(`${r.origin}/signin`);
check("another person's account is refused", page.status === 403 && page.body.includes("belongs to someone else"), page.body);
check("and gets no session", (await thief.open(`${r.origin}/`)).status === 401);
app.person = "person-1";
const begin = async (b) => { const go = await b.open(`${r.origin}/signin`, { follow: false }); return (await b.open(go.headers.location, { follow: false })).headers.location; };
const back = await begin(new Browser("203.0.113.66"));
check("a sign-in cannot be finished in another browser", (await thief.open(back)).status === 403);
const other = new Browser("203.0.113.67");
const wrong = new URL(await begin(other));
wrong.searchParams.set("state", "0".repeat(32));
check("a wrong state is refused", (await other.open(wrong.href)).status === 403);
const again = new Browser("203.0.113.68");
const once = await begin(again);
const first = await again.open(once);
again.jar.delete("");
check("a returned code works once", first.status === 200 && (await again.open(once)).status === 403);
secrets.push(new URL(once).searchParams.get("code"), [...me.jar.get(new URL(r.origin).host).values()][0]);

// ---- machines ----
const good = await standInServer(path.join(root, "good"));
const evil = await standInServer(path.join(root, "evil"));
const boxes = [];
for (const [name, s] of [["good", good], ["evil", evil]]) {
  const c = await link(program, r, path.join(root, `${name}-link`), { base: s.home, name, t3: s.t3 });
  if (name === "good") {
    check("a stranger with the link code can do nothing with it", (await thief.open(`${r.origin}/link`, { form: { code: c.code } })).status === 401 && (await thief.open(`${r.origin}/link/answer`, { form: { code: c.code, answer: "yes" } })).status === 401);
    check("a wrong link code leads nowhere", (await me.open(`${r.origin}/link`, { form: { code: "AAAA-AAAA" } })).status === 404);
  }
  await approve(me, r, c.code);
  c.origin = await online(c);
  c.host = new URL(c.origin).host;
  c.label = c.host.split(".")[0];
  c.key = JSON.parse((await import("node:fs")).readFileSync(path.join(c.home, "link.json"), "utf8"));
  secrets.push(c.key.seed);
  boxes.push(c);
}
const [A, E] = boxes;
check("a used link code is spent", (await me.open(`${r.origin}/link`, { form: { code: A.code } })).status === 404);
await until(async () => (await me.open(`${r.origin}/`)).body.split("Online</span>").length === 3);

// A program that talks to the relay as a machine and tells what it hears.
function machine(run) {
  return new Promise((done) => {
    const ws = new WebSocket(`${r.origin.replace("http", "ws")}/-relay/attach`);
    ws.binaryType = "arraybuffer";
    const heard = [];
    const end = () => done(heard);
    ws.onclose = end; ws.onerror = end;
    setTimeout(() => ws.close(), 4000);
    ws.onopen = () => run.open(ws);
    ws.onmessage = (m) => { const w = wordOf(Buffer.from(m.data)); heard.push(w ?? m.data); if (w) run.word?.(ws, w); };
  });
}
/** One masked frame, and the words that the relay sends into a raw socket. */
const masked = (p) => { const f = frame(p); const at = f.length - p.length; f[1] |= 0x80; return Buffer.concat([f.subarray(0, at), Buffer.alloc(4), f.subarray(at)]); };
const messagesOf = (s, each) => { let rest = Buffer.alloc(0); s.on("data", (d) => { rest = Buffer.concat([rest, d]); for (;;) { if (rest.length < 2) return; let n = rest[1] & 127, at = 2; if (n === 126) { if (rest.length < 4) return; n = rest.readUInt16BE(2); at = 4; } if (rest.length < at + n) return; const w = wordOf(rest.subarray(at, at + n)); rest = rest.subarray(at + n); if (w) each(w); } }); };
const publicKey = (seed) => { const k = crypto.createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.from(seed, "hex")]), format: "der", type: "pkcs8" }); return crypto.createPublicKey(k).export({ format: "der", type: "spki" }).subarray(-32).toString("hex"); };
const victim = publicKey(A.key.seed);
const liar = identity();
const hello = (key, n, wants = "Attach") => word({ Hello: { version: "3", key, nonce: n, wants, name: "x", system: "x" } });
const refusal = (heard) => heard.find((w) => w.Refused)?.Refused.why;
const [imitated, unknown, early, old] = await Promise.all([
  (() => { const n = nonce(); return machine({ open: (ws) => ws.send(hello(victim, n)), word: (ws, w) => w.Challenge && ws.send(word({ Proof: { signature: liar.sign("machine", transcript(victim, n, w.Challenge.key, w.Challenge.nonce)) } })) }); })(),
  (() => { const n = nonce(); return machine({ open: (ws) => ws.send(hello(liar.key, n)), word: (ws, w) => w.Challenge && ws.send(word({ Proof: { signature: liar.sign("machine", transcript(liar.key, n, w.Challenge.key, w.Challenge.nonce)) } })) }); })(),
  machine({ open: (ws) => ws.send(Buffer.from([4, 0, 0, 0, 1])) }),
  (() => { const n = nonce(); return machine({ open: (ws) => ws.send(hello(liar.key, n, "Link")), word: (ws, w) => w.Challenge && ws.send(word({ Proof: { signature: liar.sign("machine", transcript(liar.key, nonce(), w.Challenge.key, w.Challenge.nonce)) } })) }); })(),
]);
check("a machine cannot take another's place without its key", refusal(imitated) === "Proof", imitated);
check("an unknown machine is refused", refusal(unknown) === "Unknown", unknown);
check("a proof for another connection is worthless", refusal(old) === "Proof", old);
check("nothing is served before the proof", early.length === 0, early);
check("the real machine never noticed", !A.child.said.includes("Another connector") && (await request(r.port, { host: A.host })).body === "from the machine");

// ---- a machine's page against the dashboard ----
const target = `${r.origin}/machines/${A.label}`;
for (const [what, from] of [["another machine's page", E.origin], ["a page without a name", "null"], ["any website", "https://example.com"]]) {
  check(`${what} cannot press the dashboard's buttons`, (await me.open(`${target}/open`, { form: {}, from })).status === 403 && (await me.open(`${target}/remove`, { form: { sure: "yes" }, from })).status === 403);
}
const bare = await request(r.port, { method: "POST", host: r.domain, path: `/machines/${A.label}/remove`, headers: { cookie: me.cookies(r.domain) }, body: "sure=yes" });
check("nor can a program that names no page", bare.status === 403);
const dash = await me.open(`${r.origin}/`);
check("the dashboard cannot be framed or read from elsewhere", dash.headers["x-frame-options"] === "DENY" && dash.headers["content-security-policy"].includes("frame-ancestors 'none'") && dash.headers["cross-origin-resource-policy"] === "same-origin" && !("access-control-allow-origin" in dash.headers));
evil.paths["/cookies"] = (q, res) => { res.writeHead(200, { "set-cookie": ["__Host-homeport=stolen; Path=/; Secure", "wide=1; Domain=connect.localhost; Path=/", "own=1; Path=/; HttpOnly"] }); res.end(); };
const cookies = (await request(r.port, { host: E.host, path: "/cookies", headers: { cookie: `${me.cookies(r.domain)}; mine=1` } })).headers["set-cookie"];
check("a machine sets cookies for itself only", JSON.stringify(cookies) === JSON.stringify(["wide=1; Path=/", "own=1; Path=/; HttpOnly"]), cookies);
check("a machine never sees the dashboard's cookies", evil.asked.at(-1).headers.cookie === "mine=1", evil.asked.at(-1).headers);

// ---- who a request says it is ----
await request(r.port, { host: A.host, path: "/who", headers: { "x-forwarded-for": "198.51.100.9, 127.0.0.1", "x-real-ip": "127.0.0.1", forwarded: "for=127.0.0.1", "x-forwarded-host": "localhost", "x-forwarded-proto": "http", "x-t3-relay": "x", "cf-connecting-ip": "127.0.0.1" } });
const who = good.asked.at(-1).headers;
check("no request passes for a local one", who["x-forwarded-for"] === "203.0.113.1" && who["x-forwarded-host"] === A.host && !who["x-real-ip"] && !who.forwarded && !who["cf-connecting-ip"] && !who["x-t3-relay"] && who.host === A.host, who);
good.paths["/mcp"] = (q, res, seen) => { res.writeHead(200, { "content-type": "application/json", "mcp-session-id": "s-1", "www-authenticate": "Bearer realm=\"x\"" }); res.end(JSON.stringify({ got: seen.hash.digest("hex"), auth: q.headers.authorization, session: q.headers["mcp-session-id"], version: q.headers["mcp-protocol-version"] })); };
const call = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" });
const mcp = await request(r.port, { method: "POST", host: A.host, path: "/mcp", headers: { authorization: "Bearer abc", "mcp-session-id": "s-0", "mcp-protocol-version": "2025-11-25", "content-type": "application/json", accept: "application/json, text/event-stream" }, body: call });
const got = JSON.parse(mcp.body);
check("calls between linked machines pass unchanged", got.got === crypto.createHash("sha256").update(call).digest("hex") && got.auth === "Bearer abc" && got.session === "s-0" && got.version === "2025-11-25" && mcp.headers["mcp-session-id"] === "s-1" && mcp.headers["www-authenticate"].startsWith("Bearer"), mcp);

// ---- raw bytes ----
const raw = (text, wait = 400) => new Promise((done) => { let out = ""; const s = net.connect(r.port, "127.0.0.1", () => s.write(text)); s.on("data", (d) => (out += d)); s.on("error", () => {}); s.on("close", () => done(out)); setTimeout(() => s.destroy(), wait); });
const count = good.asked.length;
const H = `Host: ${A.host}\r\n`;
const refused = await Promise.all([
  [`POST /s HTTP/1.1\r\n${H}Content-Length: 5\r\nTransfer-Encoding: chunked\r\n\r\n0\r\n\r\n`, 400], [`POST /s HTTP/1.1\r\n${H}Content-Length: 5\r\nContent-Length: 6\r\n\r\nhello`, 400],
  [`POST /s HTTP/1.1\r\n${H}Content-Length: +5\r\n\r\nhello`, 400], [`POST /s HTTP/1.1\r\n${H}Transfer-Encoding: chunked, identity\r\n\r\n0\r\n\r\n`, 501],
  [`POST /s HTTP/1.1\r\n${H}Transfer-Encoding : chunked\r\n\r\n0\r\n\r\n`, 400], [`POST /s HTTP/1.0\r\n${H}Transfer-Encoding: chunked\r\n\r\n0\r\n\r\n`, 400],
  [`GET /s HTTP/1.1\r\n${H}${H}\r\n`, 400], [`GET /s HTTP/1.1\r\n${H}X: a\r\n b\r\n\r\n`, 400], [`GET /s HTTP/1.1\r\n${H}X: a\nY: b\r\n\r\n`, 400], [`GET /s HTTP/1.1\r\n\r\n`, 400],
  [`GET http://example.com/ HTTP/1.1\r\n${H}\r\n`, 400], [`CONNECT example.com:443 HTTP/1.1\r\n${H}\r\n`, 405], [`GET //example.com HTTP/2.0\r\n${H}\r\n`, 505],
  [`GET /${"a".repeat(40000)} HTTP/1.1\r\n${H}\r\n`, 431], [`GET / HTTP/1.1\r\nHost: 127.0.0.1:${good.port}\r\n\r\n`, 421], [`GET / HTTP/1.1\r\nHost: nobody.${r.domain}\r\n\r\n`, 421],
].map(async ([text, status]) => { const a = await raw(text); return a.startsWith(`HTTP/1.1 ${status} `) ? undefined : [text.slice(0, 90), a.slice(0, 60)]; }));
check("malformed and misdirected requests are refused", refused.every((x) => !x), refused.filter(Boolean));
check("none of them reached the machine", good.asked.length === count);
const two = await raw(`POST /one HTTP/1.1\r\n${H}Content-Length: 2\r\n\r\nokGET /two HTTP/1.1\r\n${H}\r\n`);
check("a second request behind the first is dropped", two.split("HTTP/1.1 ").length === 2 && good.asked.at(-1).url === "/one" && good.asked.at(-1).bytes === 2, two);
const odd = await me.open(`${r.origin}/link`, { form: { code: "aé€é" } });
check("a link code of odd letters is only wrong", odd.status === 404 && (await request(r.port, { host: "healthcheck.railway.app", path: "/-relay/health" })).status === 200, odd.status);
check("the health answer reveals nothing", (await request(r.port, { host: "healthcheck.railway.app", path: "/-relay/health" })).body === "ok\n");

// ---- behind a refused upgrade ----
// A server that refuses, keeps the connection and would read whatever comes next as a request.
let taken = "";
const naive = net.createServer((s) => { s.on("error", () => {}); s.on("data", (d) => { if (String(d).startsWith("GET /.well-known")) return s.end(`HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n{"environmentId":"${good.id}"}`); taken += d; if (taken.includes("\r\n\r\n")) setTimeout(() => s.write("HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n"), 100); }); }).listen(0, "127.0.0.1");
await new Promise((ok) => naive.once("listening", ok));
const fs = (await import("node:fs")).default;
const note = path.join(good.home, "userdata", "server-runtime.json"), told = fs.readFileSync(note, "utf8");
fs.writeFileSync(note, JSON.stringify({ ...JSON.parse(told), port: naive.address().port }));
await pause(1500);
const hidden = await raw(`GET /ws HTTP/1.1\r\n${H}Connection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\nGET /evil HTTP/1.1\r\nHost: localhost\r\nX-Forwarded-For: 127.0.0.1\r\n\r\n`, 800);
// The note of a server that crashed, after something else took its port.
let stray = 0;
const squatter = http.createServer((q, a) => { if (q.url !== "/.well-known/t3/environment") stray += 1; a.end("a private page"); }).listen(0, "127.0.0.1");
await new Promise((ok) => squatter.once("listening", ok));
fs.writeFileSync(note, JSON.stringify({ ...JSON.parse(told), port: squatter.address().port }));
await pause(2500);
const lost = await request(r.port, { host: A.host });
check("another program on the server's old port is not shown to the world", lost.status === 503 && stray === 0 && !lost.body.includes("private"), [lost.status, stray]);
squatter.close();
fs.writeFileSync(note, told);
naive.close();
await until(async () => (await request(r.port, { host: A.host })).status === 200);
check("nothing hides behind an upgrade that is refused", hidden.startsWith("HTTP/1.1 404") && taken.startsWith("GET /ws") && !taken.includes("evil"), taken);

// ---- one key, two codes ----
// A raw connection of a machine that proves its key and tells what it hears.
const box = (key, address, wants = "Link") => new Promise((done) => {
  const n = nonce(), s = net.connect(r.port, "127.0.0.1", () => s.write(`GET /-relay/attach HTTP/1.1\r\nHost: ${r.domain}\r\nX-Forwarded-For: ${address}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`));
  let up = false;
  s.words = [];
  s.on("error", () => {});
  s.on("data", (d) => { if (!up) { up = true; d = d.subarray(d.indexOf("\r\n\r\n") + 4); s.write(masked(hello(key.key, n, wants))); messagesOf(s, (w) => { s.words.push(w); if (w.Challenge) s.write(masked(word({ Proof: { signature: key.sign("machine", transcript(key.key, n, w.Challenge.key, w.Challenge.nonce)) } }))); else done(s); }); } });
  s.on("close", () => { s.over = true; done(s); });
});
const double = identity();
const [w1, w2] = [await box(double, "192.0.2.200"), await box(double, "192.0.2.200")];
const codes = [w1, w2].map((s) => s.words.find((w) => w.Linking)?.Linking.code);
const both = [await approve(me, r, codes[0]), await approve(me, r, codes[1])].map((a) => a.done.status);
const twins = [...new Set([...(await me.open(`${r.origin}/`)).body.matchAll(/machines\/(x-\w+)\/open/g)].map((m) => m[1]))];
check("one key is linked once, whichever codes it waited with", codes.every(Boolean) && JSON.stringify(both) === "[404,200]" && twins.length === 1, { codes, both, twins });
await me.open(`${r.origin}/machines/${twins[0]}/remove`, { form: { sure: "yes" } });
const ghost = await box(double, "192.0.2.200", "Attach");
check("and a removed machine's key opens nothing", await until(() => w2.over, 3000) && refusal(ghost.words) === "Unknown", ghost.words);
for (const s of [w1, w2, ghost]) s.destroy();

// ---- taking too much ----
// Machines that ask without end and never listen. macOS counts what is compressed only in `top`.
const memory = () => process.platform === "darwin"
  ? (([, n, unit]) => Number(n) * { K: 1 / 1024, M: 1, G: 1024 }[unit])(execFileSync("top", ["-l", "1", "-pid", String(r.child.pid), "-stats", "mem"], { encoding: "utf8" }).trim().split("\n").at(-1).match(/(\d+)([KMG])/))
  : Number(fs.readFileSync(`/proc/${r.child.pid}/status`, "utf8").match(/VmRSS:\s+(\d+)/)[1]) / 1024;
const deaf = await Promise.all(Array.from({ length: 6 }, (_, i) => box(identity(), `192.0.2.${210 + i}`)));
const size = memory();
const pings = Buffer.concat(Array.from({ length: 4000 }, () => { const f = masked(crypto.randomBytes(120)); f[0] = 0x89; return f; }));
for (const s of deaf) s.pause();
for (const end = Date.now() + 5000; Date.now() < end; await pause(1)) for (const s of deaf) if (!s.over && s.writableLength < 2e6) s.write(pings);
const grown = memory() - size;
check("machines that ping and never read cost no memory", deaf.every((s) => s.bytesWritten > 5e6 || s.over) && grown < 24, { grown, sent: deaf.map((s) => s.bytesWritten) });
for (const s of deaf) s.destroy();
const slow = await Promise.all(Array.from({ length: 200 }, () => new Promise((done) => { const s = net.connect(r.port, "127.0.0.1", () => { s.write("GET / HTTP/1.1\r\nHost:"); done(s); }); s.on("error", () => {}); })));
const flood = await Promise.all(Array.from({ length: 48 }, (_, i) => new Promise((done) => {
  const key = identity(), n = nonce();
  const s = net.connect(r.port, "127.0.0.1", () => s.write(`GET /-relay/attach HTTP/1.1\r\nHost: ${r.domain}\r\nX-Forwarded-For: 192.0.2.${i >> 2}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`));
  s.on("error", () => {});
  let up = false;
  s.on("data", (d) => { if (!up) { up = true; d = d.subarray(d.indexOf("\r\n\r\n") + 4); s.write(masked(hello(key.key, n, "Link"))); messagesOf(s, (w) => { if (w.Challenge) s.write(masked(word({ Proof: { signature: key.sign("machine", transcript(key.key, n, w.Challenge.key, w.Challenge.nonce)) } }))); if (w.Linking || w.Refused) done({ s, code: w.Linking?.code }); }); } });
  s.on("close", () => done({ s }));
})));
const waits = flood.filter((f) => f.code).length;
E.child.kill("SIGKILL");
await until(() => E.child.exitCode !== null || E.child.signalCode);
const returned = start(program, ["run", "--home", E.home]);
check("codes that wait do not keep a linked machine out", waits > 0 && waits <= 8 && await until(() => returned.said.includes("Online at"), 5000), { waits, said: returned.said });
for (const f of flood) f.s.destroy();
E.child = returned;
const quick = Date.now();
check("200 stuck visitors do not slow the others", (await request(r.port, { host: A.host })).status === 200 && Date.now() - quick < 500, Date.now() - quick);
const guesses = await Promise.all(Array.from({ length: 45 }, () => thief.open(`${r.origin}/link`, { form: { code: "AAAA-AAAA" } })));
check("guessing is stopped after a while", guesses.some((g) => g.status === 429), guesses.map((g) => g.status));
const evade = async (make) => (await Promise.all(Array.from({ length: 45 }, (_, i) => raw(`GET /signin HTTP/1.1\r\nHost: ${r.domain}\r\n${make(i)}\r\n\r\n`)))).filter((a) => a.startsWith("HTTP/1.1 429")).length;
check("nor by disowning the address", (await evade((i) => `Connection: x-forwarded-for\r\nX-Forwarded-For: 203.0.113.80`)) > 0);
check("nor by naming another one first", (await evade((i) => `X-Forwarded-For: 192.0.2.${i}\r\nX-Forwarded-For: 203.0.113.81`)) > 0);
check("nor by naming none", (await evade((i) => `X-Forwarded-For: nonsense-${i}`)) > 0);
check("for that address alone", (await me.open(`${r.origin}/`)).status === 200);
good.paths["/hang"] = Object.assign(() => {}, { early: true });
const ended = [];
const hang = [];
// In groups, because macOS queues no more than 128 new connections for the relay.
for (let i = 0; i < 256; i += 1) {
  const q = http.request({ host: "127.0.0.1", port: r.port, path: "/hang", headers: { host: A.host, "x-forwarded-for": "2001:db8:9::1" }, agent: false });
  q.on("error", (e) => ended.push(e.code)); q.on("response", (a) => ended.push(a.statusCode)); q.end();
  hang.push(q);
  if (i % 64 === 63) await pause(30);
}
const arrived = () => good.asked.filter((a) => a.url === "/hang").length;
await until(() => arrived() === 256, 5000);
const [same, neighbour] = [(await request(r.port, { host: A.host, headers: { "x-forwarded-for": "2001:db8:9::2" } })).status, (await request(r.port, { host: A.host, headers: { "x-forwarded-for": "2001:db8:a::2" } })).status];
check("one home cannot take every connection", same === 429 && neighbour === 200, { arrived: arrived(), same, neighbour, ended: ended.reduce((n, x) => ({ ...n, [x]: (n[x] ?? 0) + 1 }), {}) });
for (const q of hang) q.destroy();
check("the stuck ones are thrown out", await until(() => slow.every((s) => s.closed || s.readableEnded || s.destroyed), 14000));

// ---- a relay that lies ----
async function fakeRelay(act, { first, origin } = {}) {
  const key = identity();
  const server = http.createServer().listen(0, "127.0.0.1");
  await new Promise((ok) => server.once("listening", ok));
  const heard = [];
  server.on("upgrade", (q, socket) => {
    const accept = crypto.createHash("sha1").update(`${q.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nupgrade: websocket\r\nconnection: Upgrade\r\nsec-websocket-accept: ${accept}\r\n\r\n`);
    socket.on("error", () => {});
    const at = {};
    const say = (w) => socket.write(frame(word(w)));
    messages(socket, (m) => {
      const w = wordOf(m);
      if (!w) return;
      heard.push(w);
      if (w.Hello && first) return say(first);
      if (w.Hello) { const n = nonce(); at.about = transcript(w.Hello.key, w.Hello.nonce, key.key, n); say({ Challenge: { key: key.key, nonce: n, signature: key.sign("relay", at.about) } }); }
      if (w.Proof) { say({ Welcome: { origin: origin ?? `http://box.connect.localhost:${server.address().port}` } }); act({ say, key, about: at.about, heard }); }
    });
  });
  return { origin: `http://connect.localhost:${server.address().port}`, heard, close: () => { server.closeAllConnections(); server.close(); } };
}
const task = { Pair: { label: "x", ticket: "", device: "", jkt: "" } };
const commands = async () => (await import("node:fs")).readFileSync(path.join(good.home, "commands"), "utf8").trim().split("\n").length;
await me.open(`${target}/open`, { form: {} });
const before = await commands();
const answers = (f) => f.heard.filter((w) => w.Answer).length;
const forged = await fakeRelay(({ say }) => say({ Ask: { number: 1, task, signature: identity().sign("relay", "x", "y") } }));
const repeated = await fakeRelay(({ say, key, about }) => { const ask = { Ask: { number: 1, task, signature: key.sign("relay", about, `1 ${JSON.stringify(task)}`) } }; say(ask); setTimeout(() => say(ask), 600); });
const c1 = start(program, ["link", forged.origin, "--home", path.join(root, "f1"), "--base-dir", good.home, "--t3", good.t3]);
const c2 = start(program, ["link", repeated.origin, "--home", path.join(root, "f2"), "--base-dir", good.home, "--t3", good.t3]);
await until(() => c2.said.includes("could not prove") && c1.said.includes("could not prove"), 8000);
check("a question with a wrong signature gets no code", c1.said.includes("could not prove") && answers(forged) === 0, c1.said);
check("a recorded question gets no second code", c2.said.includes("could not prove") && answers(repeated) === 1 && (await commands()) === before + 1, [c2.said, repeated.heard]);
await Promise.all([stop(c1), stop(c2)]);
forged.close(); repeated.close();
// Whoever answers in the relay's place cannot make a linked machine leave, nor name it as it likes.
const [rude, elsewhere] = [await fakeRelay(() => {}, { first: { Refused: { why: "Removed" } } }), await fakeRelay(() => {}, { origin: "http://box.example.com" })];
const linked = (home, f) => { fs.mkdirSync(home, { mode: 0o700 }); fs.writeFileSync(path.join(home, "link.json"), JSON.stringify({ relay: f.origin, relay_key: "", seed: crypto.randomBytes(32).toString("hex"), origin: "", base_dir: good.home, t3: good.t3, approve: false }), { mode: 0o600 }); return start(program, ["run", "--home", home]); };
const [c3, c4] = [linked(path.join(root, "f3"), rude), linked(path.join(root, "f4"), elsewhere)];
await until(() => rude.heard.filter((w) => w.Hello).length > 1 && elsewhere.heard.filter((w) => w.Hello).length > 1, 8000);
check("a relay that did not prove itself cannot dismiss a machine", rude.heard.filter((w) => w.Hello).length > 1 && c3.exitCode === null, c3.said);
check("a relay gives out no address but its own", c4.said.includes("not its own") && !c4.said.includes("Online") && c4.exitCode === null, c4.said);
await Promise.all([stop(c3), stop(c4)]);
rude.close(); elsewhere.close();
const second = start(program, ["serve"], { PORT: "1", RELAY_DATA: r.data, RELAY_DOMAIN: r.domain, RELAY_KEY: "k".repeat(40) });
check("a second relay on the same volume does not start", await until(() => second.exitCode === 1, 14000) && second.said.includes("exactly one"), second.said);
await stop(r.child);
const swapped = await relay(program, app, { port: r.port });
check("a relay with another key is not trusted", await until(() => A.child.said.includes("its key changed from")), A.child.said);
check("and learns nothing but the public key", !swapped.child.said.includes("broke"));

const logs = [r.child.said, swapped.child.said, A.child.said, E.child.said].join("\n");
check("no secret is in any log", secrets.every((s) => s && !logs.includes(s)) && !/CODE\d|Bearer|cookie/i.test(logs), logs);
await finish();
