// One machine and its visitor, both far from the relay: 35 ms each way on each side, 37 Mbit/s up and
// 54 down, as measured on a home's line to a relay in the next country. Shows how much of the line one
// transfer uses and how long a small message takes beside it.
// usage: node relay/check/far.mjs T3_RELAY
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { approve, Browser, check, finish, frame, freePort, link, messages, online, pause, relay, request, root, signIn, signInService, standInServer } from "./stand.mjs";

const program = path.resolve(process.argv[2]);
const app = await signInService();
const [port, front] = [await freePort(), await freePort()];
const domain = `connect.localhost:${front}`;
const DELAY = 35, UP = 37_000_000 / 8000, DOWN = 54_000_000 / 8000;

// The home's line. Machine and visitor sit behind the same one, so they share it in each direction.
const lanes = { up: { free: 0, rate: UP }, down: { free: 0, rate: DOWN } };
let slow = false;
function line(from, to, lane) {
  const queue = [];
  from.on("data", (d) => {
    if (!slow) return void to.write(d);
    for (let at = 0; at < d.length; at += 16384) {
      const part = d.subarray(at, at + 16384), now = performance.now();
      lane.free = Math.max(lane.free, now) + part.length / lane.rate;
      queue.push(part);
      setTimeout(() => to.write(queue.shift()), lane.free - now + DELAY);
    }
    // A home router's queue holds a tenth of a second, and the way itself what is under way on it.
    const ahead = lane.free - performance.now();
    if (ahead > 100) { from.pause(); setTimeout(() => from.resume(), ahead - 100); }
  });
}
const proxy = net.createServer((a) => {
  const b = net.connect(port, "127.0.0.1");
  for (const [x, y] of [[a, b], [b, a]]) { x.on("error", () => y.destroy()); x.on("close", () => setTimeout(() => y.destroy(), 300)); x.setNoDelay(true); }
  line(a, b, lanes.up); line(b, a, lanes.down);
}).listen(front, "127.0.0.1");

const r = await relay(program, app, { port, env: { RELAY_DOMAIN: domain } });
r.origin = `http://${domain}`;
const me = new Browser("198.51.100.7");
await signIn(me, r);
const s = await standInServer(path.join(root, "box"));
s.socket = (socket) => messages(socket, (body) => socket.write(frame(body)));
s.paths["/big"] = (q, res) => { let left = Number(new URL(q.url, "http://x").searchParams.get("n")); res.writeHead(200, { "content-length": left }); const piece = Buffer.alloc(65536, 7); const go = () => { while (left > 0) { const p = piece.subarray(0, Math.min(left, piece.length)); left -= p.length; if (!res.write(p)) return res.once("drain", go); } res.end(); }; go(); };
const box = await link(program, r, path.join(root, "link"), { base: s.home, name: "box", t3: s.t3 });
await approve(me, r, box.code);
const origin = await online(box), host = new URL(origin).host;
const chat = await new Promise((ok, no) => { const w = new WebSocket(`${origin.replace("http", "ws")}/ws`); w.onopen = () => ok(w); w.onerror = () => no(new Error("no socket")); });
let heard = () => {};
chat.onmessage = () => heard();
const ask = () => new Promise((done) => { const from = performance.now(); heard = () => done(performance.now() - from); chat.send("x".repeat(200)); });
slow = true;
const at = (list, q) => Math.round([...list].sort((a, b) => a - b)[Math.floor((list.length - 1) * q)]);
const down = (n) => new Promise((done, no) => { const from = performance.now(); let got = 0, half; http.get({ host: "127.0.0.1", port: front, path: `/big?n=${n}`, agent: false, headers: { host } }, (res) => { res.on("data", (d) => { got += d.length; half ??= got > n / 2 ? [performance.now(), got] : undefined; }); res.on("error", no); res.on("end", () => { const end = performance.now(); done({ whole: got === n, rate: (n * 8) / (end - from) / 1000, late: ((got - half[1]) * 8) / (end - half[0]) / 1000 }); }); }).on("error", no); });
const up = async (n) => { const from = performance.now(); const a = await request(front, { method: "POST", host, path: "/up", body: Buffer.alloc(n, 1) }); return { whole: a.status === 200, rate: (n * 8) / (performance.now() - from) / 1000 }; };
const calm = []; for (let i = 0; i < 8; i += 1) calm.push(await ask());
console.log(`     a message there and back: ${at(calm, 0.5)} ms`);
const size = Number(process.env.SIZE ?? 25_000_000);
for (const [what, run] of [["one download", () => [down(size)]], ["two downloads", () => [down(size / 2), down(size / 2)]], ["one upload", () => [up(size)]]]) {
  let moving = true;
  const all = Promise.all(run()).finally(() => (moving = false));
  const took = [];
  while (moving) { took.push(await ask()); await pause(20); }
  const got = await all, rate = got.reduce((sum, g) => sum + g.rate, 0);
  console.log(`     ${what}: ${rate.toFixed(1)} Mbit/s${got[0].late ? `, second half ${got.reduce((sum, g) => sum + g.late, 0).toFixed(1)}` : ""}; a message beside it ${at(took, 0.5)} ms, worst twentieth ${at(took, 0.95)}, worst ${at(took, 1)}`);
  check(`${what} uses two thirds of the line, and messages stay quick`, got.every((g) => g.whole) && rate > (37 * 2) / 3 && at(took, 0.95) < 500, [rate, at(took, 0.95)]);
}
chat.close();
proxy.close();
await finish();
