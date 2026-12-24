// The usual case and more: four machines behind connections of 25 Mbit/s and 30 ms, twenty clients
// that each hold a socket to every machine, big transfers beside live traffic, and visitors who
// stop reading. Prints what it costs. Use a release build: `relay/build.sh mac`.
// usage: node relay/check/load.mjs T3_RELAY
import { execFileSync } from "node:child_process";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { approve, Browser, check, finish, frame, freePort, link, messages, online, pause, relay, request, root, signIn, signInService, standInServer, until } from "./stand.mjs";

const program = path.resolve(process.argv[2]);
const app = await signInService();
const [port, front] = [await freePort(), await freePort()];
const domain = `connect.localhost:${front}`;

// Stands between: a machine's connection gets the slow line, a visitor's none.
let slow = false;
const RATE = 25_000_000 / 8;
const DELAY = 15;
function line(from, to) {
  let free = 0;
  // Timers of different lengths may overtake each other, bytes on a line never do.
  const queue = [];
  from.on("data", (d) => {
    if (!slow) return void to.write(d);
    const now = performance.now();
    free = Math.max(free, now) + (d.length / RATE) * 1000;
    // A home router's queue holds a tenth of a second.
    if (free - now > 100) { from.pause(); setTimeout(() => from.resume(), free - now - 100); }
    queue.push(d);
    setTimeout(() => to.write(queue.shift()), free - now + DELAY);
  });
}
const proxy = net.createServer((a) => {
  a.once("data", (d) => {
    const b = net.connect(port, "127.0.0.1");
    for (const [x, y] of [[a, b], [b, a]]) { x.on("error", () => y.destroy()); x.on("close", () => y.destroy()); x.setNoDelay(true); }
    b.write(d);
    if (d.includes("/-relay/attach")) { line(a, b); line(b, a); } else { a.pipe(b); b.pipe(a); }
  });
  a.on("error", () => {});
}).listen(front, "127.0.0.1");

const r = await relay(program, app, { port, env: { RELAY_DOMAIN: domain } });
r.origin = `http://${domain}`;
const memory = (child) => Math.round(Number(execFileSync("ps", ["-o", "rss=", "-p", String(child.pid)], { encoding: "utf8" })) / 1024 * 10) / 10;
const seconds = (child) => execFileSync("ps", ["-o", "time=", "-p", String(child.pid)], { encoding: "utf8" }).trim().split(":").reduce((sum, x) => sum * 60 + Number(x), 0);
const empty = memory(r.child);

const me = new Browser("198.51.100.7");
await signIn(me, r);
const machines = await Promise.all(["one", "two", "three", "four"].map(async (name) => {
  const s = await standInServer(path.join(root, name));
  s.socket = (socket) => messages(socket, (body) => socket.write(frame(body)));
  s.paths["/big"] = (q, res) => { const n = Number(new URL(q.url, "http://x").searchParams.get("n")); res.writeHead(200, { "content-length": n }); const piece = Buffer.alloc(65536, 7); let left = n; const go = () => { while (left > 0) { const p = piece.subarray(0, Math.min(left, piece.length)); left -= p.length; if (!res.write(p)) return res.once("drain", go); } res.end(); }; go(); };
  const box = await link(program, r, path.join(root, `${name}-link`), { base: s.home, name, t3: s.t3 });
  await approve(me, r, box.code);
  return { s, box, origin: await online(box) };
}));
await until(async () => (await me.open(`${r.origin}/`)).body.split("Online</span>").length === 5);

const open = (url) => new Promise((ok, no) => { const w = new WebSocket(url); w.binaryType = "arraybuffer"; const waiting = []; w.onopen = () => ok(w); w.onerror = () => no(new Error(`no socket at ${url}`)); w.onmessage = () => waiting.shift()?.(); w.ask = (text) => { const from = performance.now(); return new Promise((done) => { waiting.push(() => done(performance.now() - from)); w.send(text); }); }; });
const clients = [];
for (let c = 0; c < 20; c += 1) clients.push(await Promise.all(machines.map((m) => open(`${m.origin.replace("http", "ws")}/ws`))));
check("twenty clients hold a socket to each of four machines", clients.flat().length === 80);
const at = (list, q) => { const s = [...list].sort((a, b) => a - b); return Math.round(s[Math.floor((s.length - 1) * q)] * 100) / 100; };
const talk = async (sockets, times, gap = 0) => { const took = []; for (let i = 0; i < times; i += 1) { took.push(...(await Promise.all(sockets.map((w) => w.ask("x".repeat(200)))))); if (gap) await pause(gap); } return took; };

const direct = await open(`ws://127.0.0.1:${machines[0].s.port}/ws`);
await talk([direct], 50);
const [near, far] = [await talk([direct], 300), await talk([clients[0][0]], 300)];
console.log(`     one message there and back: ${at(near, 0.5)} ms straight, ${at(far, 0.5)} ms through relay and connector (worst twentieth ${at(far, 0.95)})`);
check("relay and connector together add less than 2 ms", at(far, 0.5) - at(near, 0.5) < 2);
const busy = await talk(clients.flat(), 40);
console.log(`     with all 80 sockets asking at once: ${at(busy, 0.5)} ms, worst twentieth ${at(busy, 0.95)}`);
const resting = memory(r.child);
const [used, usedBox, since] = [seconds(r.child), seconds(machines[0].box.child), performance.now()];
await pause(12000);
const spent = (now, before) => Math.round(((now - before) / (performance.now() - since)) * 1e6) / 1e4;
console.log(`     at rest with 80 sockets: ${spent(seconds(r.child), used)} % of a processor for the relay, ${spent(seconds(machines[0].box.child), usedBox)} % for a connector`);

slow = true;
const calm = await talk(clients.map((c) => c[0]), 10);
let peak = 0;
const sample = setInterval(() => { peak = Math.max(peak, memory(r.child)); }, 200);
const big = 12_000_000;
const down = () => new Promise((done) => { const from = performance.now(); http.get({ host: "127.0.0.1", port, path: `/big?n=${big}`, agent: false, headers: { host: new URL(machines[0].origin).host, "x-forwarded-for": "198.51.100.7" } }, (res) => { let n = 0; res.on("data", (d) => (n += d.length)); res.on("end", () => done({ n, ms: performance.now() - from })); }); });
const up = async () => { const from = performance.now(); const a = await request(port, { method: "POST", host: new URL(machines[0].origin).host, path: "/up", body: Buffer.alloc(big, 1) }); return { status: a.status, ms: performance.now() - from }; };
let moving = true;
const transfers = Promise.all([down(), up()]).then((x) => { moving = false; return x; });
const loaded = [];
await pause(1500);
while (moving) loaded.push(...(await talk(clients.map((c) => c[0]), 1, 50)));
const [d, u] = await transfers;
const rate = (ms) => Math.round((big * 8) / ms / 1000);
console.log(`     on a line of 25 Mbit/s and 30 ms: ${at(calm, 0.5)} ms calm; ${at(loaded, 0.5)} ms while files go both ways at ${rate(d.ms)} and ${rate(u.ms)} Mbit/s, worst twentieth ${at(loaded, 0.95)}`);
// Transfers give way to live traffic, so they leave some of the line unused.
check("files arrive whole, at a good part of the line's speed", d.n === big && u.status === 200 && rate(d.ms) > 8 && rate(u.ms) > 8, [d, u]);
check("live traffic stays quick beside them", at(loaded, 0.5) < 180, at(loaded, 0.5));

slow = false;
const stuck = Array.from({ length: 40 }, (_, i) => { const s = net.connect(port, "127.0.0.1"); s.on("error", () => {}); s.write(`GET /big?n=500000000 HTTP/1.1\r\nHost: ${new URL(machines[i % 4].origin).host}\r\n\r\n`); s.pause(); return s; });
await pause(3000);
const after = await talk(clients.map((c) => c[1]), 20);
clearInterval(sample);
console.log(`     beside 40 visitors who stopped reading 500 MB each: ${at(after, 0.5)} ms; most memory the relay ever held: ${peak} MB`);
check("visitors who stop reading cost neither memory nor time", peak < 120 && at(after, 0.5) < 50, [peak, at(after, 0.5)]);
for (const s of stuck) s.destroy();
await pause(1500);
console.log(`     the relay's memory: ${empty} MB empty, ${resting} MB with 4 machines and 80 sockets, ${memory(r.child)} MB afterwards; a connector: ${memory(machines[0].box.child)} MB`);
check("the relay rests below 50 MB", resting < 50, resting);
for (const w of clients.flat()) w.close();
direct.close();
proxy.close();
await finish();
