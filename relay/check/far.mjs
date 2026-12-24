// One machine and its visitor, both far from the relay, on a road like the real one: the platform's edge
// ends TLS on both sides, so each side has two TCP connections with buffers of their own, and the home's
// line is 35 ms away, 37 Mbit/s up and 54 down. Shows how much of it one transfer uses, how long a small
// message takes beside it, and what the connector costs. The line between home and edge is played here,
// with a model of TCP that slows down at each lost packet (CUBIC), because nothing gets lost on loopback.
// usage: node relay/check/far.mjs T3_RELAY
//   LOSS=0,0.1 percent of the packets, one round each. UNEVEN=MS makes bytes come up to so much later, as
//   over busy Wi-Fi. SIZE=BYTES, SEED=N. TRACE=1 shows both programs' counters.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import path from "node:path";
import tls from "node:tls";
import { approve, Browser, check, finish, frame, freePort, link, messages, online, pause, relay, root, signIn, signInService, standInServer } from "./stand.mjs";

const program = path.resolve(process.argv[2]);
const size = Number(process.env.SIZE ?? 25_000_000);
const DELAY = 35, UP = 37_000_000 / 8000, DOWN = 54_000_000 / 8000, MSS = 1448, BUFFER = 1 << 20;
// To the connector this name is this machine, and to the relay it is one that needs https.
const NAME = "far.notlocalhost";
setTimeout(() => { check("it ends in time", false); finish(); }, 170_000).unref();

// ---- the home's line, which machine and visitor share ----
const uneven = Number(process.env.UNEVEN ?? 0);
let slow = false, loss = 0, seed = Number(process.env.SEED ?? 1);
const chance = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
const lanes = { up: { free: 0, rate: UP }, down: { free: 0, rate: DOWN } };
function way(from, to, lane) {
  const waiting = [], coming = [];
  let held = 0, flying = 0, last = 0, cut = 0, most = 0, room = 10 * MSS, start = true;
  const lose = (now) => { if (now - cut < 2 * DELAY) return; if (process.env.TRACE) console.log(`     lost with ${Math.round(room / 1024)} KB, queue ${Math.round(lane.free - now)}`); cut = now; most = room; room = Math.max(2 * MSS, room * 0.7); start = false; };
  const grow = (n) => {
    if (start) return void (room = Math.min(room + n, 6 << 20));
    const t = (performance.now() - cut) / 1000, top = most / MSS;
    room = Math.max(room, MSS * Math.max(0.4 * (t - Math.cbrt(top * 0.75)) ** 3 + top, top * 0.7 + 0.53 * (t / (2 * DELAY / 1000))));
  };
  // What is on its way still arrives after the sender left.
  let left = false;
  const leave = () => { if (left && !held && !coming.length) to.end(); };
  from.on("end", () => { left = true; leave(); });
  const go = () => {
    while (held && flying < room) {
      const part = waiting[0].subarray(0, 8 * MSS), now = performance.now();
      if (part.length === waiting[0].length) waiting.shift(); else waiting[0] = waiting[0].subarray(part.length);
      held -= part.length; flying += part.length;
      // A home router's queue holds a tenth of a second.
      const full = lane.free - now > 100;
      if (!full) lane.free = Math.max(lane.free, now) + part.length / lane.rate;
      let there = lane.free + DELAY + chance() * uneven;
      if (full || chance() < 1 - (1 - loss) ** Math.ceil(part.length / MSS)) { there += 2 * DELAY; lose(now); }
      last = Math.max(last, there);
      coming.push(part);
      setTimeout(() => { const p = coming.shift(); if (!to.destroyed) to.write(p); leave(); }, last - now);
      setTimeout(() => { flying -= part.length; grow(part.length); go(); }, there + DELAY - now);
    }
    if (held < BUFFER && from.isPaused()) from.resume();
  };
  from.on("data", (d) => {
    if (!slow && !held && !coming.length) return void to.write(d);
    waiting.push(d); held += d.length;
    if (held >= BUFFER) from.pause();
    go();
  });
}
const join = (a, b) => { for (const [x, y] of [[a, b], [b, a]]) { x.on("error", () => {}); x.on("close", () => setTimeout(() => y.destroy(), 3000)); x.setNoDelay?.(true); } };

// ---- the edge ----
const file = (n) => path.join(root, n);
const openssl = (...args) => execFileSync("openssl", args, { stdio: "ignore", cwd: root });
fs.writeFileSync(file("names"), `subjectAltName=DNS:${NAME},DNS:*.${NAME}\nbasicConstraints=critical,CA:FALSE\n`);
openssl("req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-keyout", "ca.key", "-out", "ca.pem", "-days", "2", "-subj", "/CN=far check");
openssl("req", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-keyout", "edge.key", "-out", "edge.csr", "-subj", `/CN=${NAME}`);
openssl("x509", "-req", "-in", "edge.csr", "-CA", "ca.pem", "-CAkey", "ca.key", "-CAcreateserial", "-out", "edge.pem", "-days", "2", "-extfile", "names");
const [port, front] = [await freePort(), await freePort()];
const edge = tls.createServer({ key: fs.readFileSync(file("edge.key")), cert: fs.readFileSync(file("edge.pem")), highWaterMark: 1 << 18 }, (a) => { const b = net.connect({ port, host: "127.0.0.1", highWaterMark: 1 << 18 }); join(a, b); a.pipe(b); b.pipe(a); });
await new Promise((ok) => edge.listen(0, "127.0.0.1", ok));
const door = net.createServer({ allowHalfOpen: true }, (a) => a.once("data", (d) => {
  // Without TLS it is this check itself, which prepares things.
  const far = d[0] === 0x16, b = net.connect({ port: far ? edge.address().port : port, host: "127.0.0.1", allowHalfOpen: true });
  join(a, b);
  b.write(d);
  if (far) { way(a, b, lanes.up); way(b, a, lanes.down); } else { a.pipe(b); b.pipe(a); }
}).on("error", () => {})).listen(front, "127.0.0.1");

const traced = process.env.TRACE ? { RELAY_TRACE: "1" } : {};
const r = await relay(program, await signInService(), { port, env: { RELAY_DOMAIN: `${NAME}:${front}`, ...traced } });
r.origin = `https://${NAME}:${front}`;
const me = new Browser("198.51.100.7");
await signIn(me, r);
const s = await standInServer(file("box"));
s.socket = (socket) => messages(socket, (body) => socket.write(frame(body)));
s.paths["/big"] = (q, res) => { let left = Number(new URL(q.url, "http://x").searchParams.get("n")); res.writeHead(200, { "content-length": left }); const piece = Buffer.alloc(65536, 7); const go = () => { while (left > 0) { const p = piece.subarray(0, Math.min(left, piece.length)); left -= p.length; if (!res.write(p)) return res.once("drain", go); } res.end(); }; go(); };
const box = await link(program, r, file("link"), { base: s.home, name: "box", t3: s.t3, env: { T3_RELAY_CA: file("ca.pem"), ...(process.env.TRACE && { T3_RELAY_TRACE: "1" }) } });
await approve(me, r, box.code);
const origin = await online(box), host = new URL(origin).host;

// ---- the visitor ----
const to = { host: "127.0.0.1", port: front, servername: NAME, rejectUnauthorized: false };
const chat = tls.connect(to);
let over = false, came = 0, heard = () => {};
chat.on("error", () => {}); chat.on("close", () => { over = true; heard(); });
chat.write(`GET /ws HTTP/1.1\r\nHost: ${host}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`);
await new Promise((ok, no) => { chat.once("data", (d) => (String(d).startsWith("HTTP/1.1 101") ? ok() : no(new Error(String(d))))); chat.once("close", () => no(new Error("no socket"))); });
chat.on("data", (d) => { came += d.length; heard(); });
const text = (() => { const f = frame("x".repeat(200), 1), n = f.length - 200; f[1] |= 0x80; return Buffer.concat([f.subarray(0, n), Buffer.alloc(4), f.subarray(n)]); })();
/** The time a small message takes there and back, or nothing once the socket is cut. */
const ask = () => new Promise((done) => { const from = performance.now(), until = came + 204; heard = () => { if (over) done(undefined); else if (came >= until) done(performance.now() - from); }; if (over) done(undefined); else chat.write(text); });
const at = (list, q) => Math.round([...list].sort((a, b) => a - b)[Math.floor((list.length - 1) * q)]);
const fetched = (options, body) => new Promise((done) => {
  const from = performance.now();
  let got = 0;
  const q = https.request({ ...to, agent: false, headers: { host, ...(body && { "content-length": body.length }) }, ...options }, (res) => { res.on("data", (d) => (got += d.length)); res.on("error", () => done({ whole: false, ms: 1e9 })); res.on("end", () => done({ whole: res.statusCode === 200, got, ms: performance.now() - from })); });
  q.on("error", () => done({ whole: false, ms: 1e9 }));
  q.end(body);
});
const down = (n) => fetched({ path: `/big?n=${n}` }).then((a) => ({ ...a, whole: a.got === n }));
const up = (n) => fetched({ method: "POST", path: "/up" }, Buffer.alloc(n, 1));

slow = true;
for (const percent of (process.env.LOSS ?? "0,0.1").split(",")) {
  loss = Number(percent) / 100;
  const name = `${percent} % loss`;
  const calm = []; for (let i = 0; i < 8; i += 1) calm.push(await ask());
  console.log(`     ${name}: a message there and back ${at(calm, 0.5)} ms`);
  for (const [what, run] of [["one download", () => [down(size)]], ["two downloads", () => [down(size / 2), down(size / 2)]], ["one upload", () => [up(size)]]]) {
    let moving = true;
    const all = Promise.all(run()).finally(() => (moving = false));
    const took = [];
    while (moving && !over) { const t = await ask(); if (t) took.push(t); await pause(20); }
    const got = await all, rate = (size * 8) / Math.max(...got.map((g) => g.ms)) / 1000;
    console.log(`     ${name}, ${what}: ${rate.toFixed(1)} Mbit/s; a message beside it ${at(took, 0.5)} ms, worst twentieth ${at(took, 0.95)}, worst ${at(took, 1)}`);
    const whole = !over && got.every((g) => g.whole);
    // What TCP itself keeps of a line that loses packets is measured by hand, not promised here.
    if (loss === 0) check(`${what} ${what.startsWith("two") ? "use" : "uses"} two thirds of the line, and messages stay quick`, whole && rate > (37 * 2) / 3 && at(took, 0.95) < 500, [rate, at(took, 0.95), over]);
    else check(`with ${name} ${what} still ${what.startsWith("two") ? "arrive" : "arrives"} whole`, whole, [got, over]);
  }
}
slow = false;
// ---- what it costs, on a line without limits ----
const seconds = (child) => execFileSync("ps", ["-o", "time=", "-p", String(child.pid)], { encoding: "utf8" }).trim().split(":").reduce((sum, x) => sum * 60 + Number(x), 0);
for (const [what, run] of [["a download", down], ["an upload", up]]) {
  const before = [box.child, r.child].map(seconds), n = 200_000_000;
  const got = await run(n), [a, b] = [box.child, r.child].map((c, i) => (n * 8) / (seconds(c) - before[i]) / 1e6);
  console.log(`     ${what} without limits: ${((n * 8) / got.ms / 1000).toFixed(0)} Mbit/s; one core of the connector, with TLS, is good for ${a.toFixed(0)}, one of the relay for ${b.toFixed(0)}`);
}

if (process.env.TRACE) { console.log((await me.open(`${r.origin}/speed`)).body); console.log(box.child.said); }
chat.destroy(); door.close(); edge.close();
await finish();
