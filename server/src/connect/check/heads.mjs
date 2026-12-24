// Requests with long heads, to a server and through its tunnel. usage:
//   TOKEN=… node heads.mjs PORT [EDGE_PORT HOSTNAME CA_FILE]
// A head of 100 fields and 15 kB, as the official server takes, must be answered like a short one.
// Longer than our own limit is a 431, soon, and holds up nobody. Exits 1 when something is not so.
import fs from "node:fs";
import net from "node:net";
import tls from "node:tls";
const [port, edge, hostname, ca] = process.argv.slice(2);
const auth = `authorization: Bearer ${process.env.TOKEN}\r\n`;
const WS = `/ws?orchestrationProtocol=${process.env.PROTOCOL}`;
const upgrade = "connection: Upgrade\r\nupgrade: websocket\r\nsec-websocket-version: 13\r\nsec-websocket-key: AAAAAAAAAAAAAAAAAAAAAA==\r\n";
let bad = 0;
const say = (ok, name, seen) => { if (!ok) bad++; console.log(`${ok ? "ok " : "BAD"} ${name}: ${seen}`); };

const here = { name: "server", open: () => net.connect(+port, "127.0.0.1"), host: `127.0.0.1:${port}` };
const there = edge && { name: "tunnel", open: () => tls.connect({ port: +edge, host: "127.0.0.1", servername: hostname, ca: fs.readFileSync(ca) }), host: hostname };

function head(way, path, more, fields, bytes) {
  let text = `GET ${path} HTTP/1.1\r\nhost: ${way.host}\r\n${more}`;
  const left = fields - text.split("\r\n").length + 2;
  const each = Math.floor((bytes - text.length) / Math.max(left, 1));
  for (let i = 0; i < left; i++) { const name = `x-${i}: `; text += `${name}${"a".repeat(Math.max(each - name.length - 2, 1))}\r\n`; }
  return `${text}\r\n`;
}
// The status of the first answer and how long it and the end of the connection took.
const ask = (way, text) => new Promise((done) => {
  const began = performance.now(), socket = way.open(), out = { status: 0, first: 0, sent: text.length };
  const end = () => { clearTimeout(timer); socket.destroy(); done({ ...out, closed: Math.round(performance.now() - began) }); };
  const timer = setTimeout(end, 8000);
  socket.on("error", end).on("close", end);
  socket.once("data", (d) => { out.status = +String(d).slice(9, 12); out.first = Math.round(performance.now() - began); if (out.status !== 431) end(); });
  socket.write(text);
});

for (const way of [here, there].filter(Boolean)) {
  for (const [path, more, want] of [["/", "", 0], ["/api/auth/session", auth, 200], [WS, auth + upgrade, 101]]) {
    const short = await ask(way, head(way, path, more, 0, 0));
    const long = await ask(way, head(way, path, more, 100, 15_000));
    say(short.status === (want || short.status) && long.status === short.status && short.status !== 431, `${way.name} ${path.split("?")[0]}`, `${short.status} with a short head, ${long.status} with ${long.sent} bytes in 100 fields after ${long.first} ms`);
  }
}
const long = await ask(here, head(here, "/", "", 2000, 31_000));
say(long.status !== 431 && long.status > 0, "server, 2000 fields", `${long.status} with ${long.sent} bytes`);
for (const [name, fields, bytes] of [["2100 fields", 2100, 31_000], ["40 kB", 100, 40_000], ["1 MB", 100, 1_000_000]]) {
  const r = await ask(here, head(here, "/", "", fields, bytes));
  say(r.status === 431 && r.closed < 4000, `server, ${name}`, `${r.status} after ${r.first} ms, closed after ${r.closed} ms`);
}

// Many of them at once, half of them never ending their head, beside someone with a plain request.
const crowd = Array.from({ length: 100 }, (_, i) => {
  const text = head(here, "/", "", 100, i % 2 ? 40_000 : 30_000);
  const socket = here.open(); let status = 0;
  socket.on("error", () => {}).on("data", (d) => { status ||= +String(d).slice(9, 12); });
  socket.write(i % 2 ? text : text.slice(0, -2));
  return { socket, status: () => status };
});
let worst = 0;
for (let i = 0; i < 40; i++) { const r = await ask(here, head(here, "/api/auth/session", auth, 0, 0)); worst = Math.max(worst, r.status === 200 ? r.first : 1e9); }
const refused = crowd.filter((c) => c.status() === 431).length;
say(worst < 500 && refused === 50, "server, beside 50 heads that are too long and 50 that never end", `the slowest of 40 plain requests took ${worst} ms, ${refused} got 431`);
for (const c of crowd) c.socket.destroy();
console.log(bad ? `${bad} not as wanted` : "all as wanted");
process.exit(bad ? 1 : 0);
