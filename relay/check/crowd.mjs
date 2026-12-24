// The owner beside a crowd: many addresses that hold uploads or pretend to be machines, a device that is
// signed out while it still loads, and the note of a server that crashed.
// usage: node relay/check/crowd.mjs T3_RELAY
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { approve, Browser, check, finish, frame, identity, link, nonce, online, pause, relay, request, root, signIn, signInService, standInServer, transcript, until, word, wordOf } from "./stand.mjs";

const program = path.resolve(process.argv[2]);
const r = await relay(program, await signInService());
const me = new Browser("198.51.100.7");
await signIn(me, r);
const s = await standInServer(path.join(root, "box"));
fs.writeFileSync(s.t3, `#!/bin/sh\ncase "$*" in *list*) echo '[{"sessionId":"s-1","client":{"label":"A"},"connected":true}]';; *) echo '{"credential":"CODE1","revoked":true}';; esac\n`, { mode: 0o755 });
const box = await link(program, r, path.join(root, "link"), { base: s.home, name: "box", t3: s.t3 });
await approve(me, r, box.code);
const host = new URL(await online(box)).host, at = `${r.origin}/machines/${host.split(".")[0]}`;

/** Sends these bytes and keeps the connection. `head` is what came back first. */
const visit = (text) => new Promise((done) => {
  const k = net.connect(r.port, "127.0.0.1", () => { k.write(text); done(k); });
  k.head = ""; k.last = 0;
  k.on("data", (d) => { k.last = Date.now(); if (k.head.length < 2000) k.head += d.toString("latin1"); });
  k.on("error", () => {}); k.on("close", () => (k.over = true));
});
const UPGRADE = "Connection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n";
const get = (where, from, more = "") => visit(`GET ${where} HTTP/1.1\r\nHost: ${host}\r\nX-Forwarded-For: ${from}\r\n${more}\r\n`);

// ---- uploads that never go on ----
const every = (k, bytes) => { const timer = setInterval(() => k.write(bytes), 100); k.on("close", () => clearInterval(timer)); k.on("error", () => {}); };
s.socket = (k) => every(k, frame("tick", 1));
s.paths["/upload"] = Object.assign(() => {}, { early: true });
s.paths["/events"] = (q, res) => { res.writeHead(200, { "content-type": "text/event-stream" }); every(res, "data: x\n\n"); };
s.paths["/film"] = (q, res) => { res.writeHead(200, { "content-type": "video/mp4" }); every(res, "xxxxx"); };
const own = await Promise.all(Array.from({ length: 10 }, () => get("/ws", "198.51.100.7", UPGRADE)));
await until(() => own.every((k) => k.head.includes(" 101 ")));
const crowd = [];
for (const [what, addresses] of [["60 addresses", 60], ["540 addresses", 540]]) {
  for (let i = 0; i < 540; i += 1) {
    crowd.push(await visit(`POST /upload HTTP/1.1\r\nHost: ${host}\r\nX-Forwarded-For: 10.${(i % addresses) >> 8}.${i % addresses & 255}.1\r\nContent-Length: 1000\r\n\r\n`));
    // In groups, because macOS queues no more than 128 new connections for the relay.
    if (i % 40 === 39) await pause(30);
  }
  await pause(addresses === 540 ? 6000 : 500);
  const next = await Promise.all(Array.from({ length: 8 }, () => request(r.port, { host, headers: { "x-forwarded-for": "198.51.100.7" } })));
  check(`idle uploads from ${what} close no socket of the owner and refuse no request`, own.every((k) => !k.over && Date.now() - k.last < 1000) && next.every((a) => a.status === 200), [own.filter((k) => k.over).length, next.map((a) => a.status)]);
}
for (const k of crowd) k.destroy();

// ---- signing a device out ----
const open = { socket: own[0], events: await get("/events", "203.0.113.7"), film: await get("/film", "203.0.113.7") };
await until(() => open.film.last && open.events.last);
const runs = (k) => !k.over && Date.now() - k.last < 600;
await me.open(`${at}/signout`, { form: { id: "nobody" } });
await pause(700);
check("a made-up device ends nothing", Object.values(open).every(runs), Object.values(open).map(runs));
await me.open(`${at}/signout`, { form: { id: "s-1" } });
check("signing out ends sockets, event streams and downloads", await until(() => Object.values(open).every((k) => k.over), 3000), Object.entries(open).map(([n, k]) => [n, k.over]));

// ---- the note of a server that crashed, after another home's server took its port ----
const other = await standInServer(path.join(root, "other"));
const note = path.join(s.home, "userdata", "server-runtime.json"), told = fs.readFileSync(note, "utf8");
fs.writeFileSync(note, JSON.stringify({ ...JSON.parse(told), port: other.port }));
await pause(2500);
const strayed = await request(r.port, { host });
check("another home's server is not shown under this one's address", strayed.status === 503 && other.asked.length === 0, [strayed.status, other.asked.length]);
fs.writeFileSync(note, told);
check("and its own is found again", await until(async () => (await request(r.port, { host })).status === 200, 8000));

const counters = await Promise.all([me.open(`${r.origin}/speed`), new Browser("203.0.113.9").open(`${r.origin}/speed`)]);
check("the relay's counters are not there unless asked for", counters.every((a) => a.status === 404), counters.map((a) => a.status));
const heap = await me.open(`${r.origin}/speed/plain`, { form: { x: "y".repeat(100_000) } });
check("and it takes no long uploads of its own", heap.status === 413, heap.status);

// ---- strangers who arrive as machines ----
const masked = (p) => { const f = frame(p), n = f.length - p.length; f[1] |= 0x80; return Buffer.concat([f.subarray(0, n), Buffer.alloc(4), f.subarray(n)]); };
const attach = (from, more = "") => visit(`GET /-relay/attach HTTP/1.1\r\nHost: ${r.domain}\r\nX-Forwarded-For: ${from}\r\n${UPGRADE}${more}\r\n`);
/** A machine whose way there and back takes `way` ms. Tells what became of it. */
async function arrive(key, from, wants, way) {
  const n = nonce(), k = await attach(from, `X-Relay-Machine: ${key.key}\r\n`), words = [];
  let rest = Buffer.alloc(0), up = false;
  k.on("data", (d) => {
    rest = Buffer.concat([rest, d]);
    if (!up) { const end = rest.indexOf("\r\n\r\n"); if (end < 0) return; rest = rest.subarray(end + 4); up = true; setTimeout(() => k.write(masked(word({ Hello: { version: "3", key: key.key, nonce: n, wants, name: "far", system: "x" } }))), way); }
    while (rest.length >= 2) {
      let size = rest[1] & 127, from = 2;
      if (size === 126) { if (rest.length < 4) return; size = rest.readUInt16BE(2); from = 4; }
      if (rest.length < from + size) return;
      const w = wordOf(rest.subarray(from, from + size));
      rest = rest.subarray(from + size);
      if (w) words.push(w);
      if (w?.Challenge) setTimeout(() => k.write(masked(word({ Proof: { signature: key.sign("machine", transcript(key.key, n, w.Challenge.key, w.Challenge.nonce)) } }))), way);
    }
  });
  await until(() => k.over || words.some((w) => w.Welcome || w.Linking || w.Refused), 4000);
  return { k, said: Object.keys(words.at(-1) ?? { cut: 1 })[0], words };
}
const far = identity();
const first = await arrive(far, "192.0.2.1", "Link", 0);
await approve(me, r, first.words.find((w) => w.Linking)?.Linking.code);
await until(() => first.words.some((w) => w.Welcome));
first.k.destroy();
let on = true, came = 0;
const flood = (async () => { while (on) { for (let i = 0; i < 10; i += 1) { came += 1; attach(`10.9.${came % 300 >> 8}.${came % 300 & 255}`).then((k) => crowd.push(k)); } await pause(50); } })();
await pause(1000);
const got = [];
for (let i = 0; i < 4; i += 1) { const a = await arrive(far, "192.0.2.1", "Attach", 200); got.push(a.said); a.k.destroy(); await pause(100); }
check(`a linked machine 200 ms away gets in beside 200 strangers a second (${came} came)`, got.every((x) => x === "Welcome") && came > 300, got);
on = false; await flood;
for (const k of crowd) k.destroy();
await finish();
