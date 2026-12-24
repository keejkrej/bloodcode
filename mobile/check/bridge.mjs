// Plays the part of the phone's window for the app without a phone: it calls the same functions as
// android/host.c and ios/App/host.m, carries out the app's commands against a real server, and
// presses and types as a person would. The phones' own code is not run.
// usage: bridge.mjs SHOTS_PROGRAM PICTURES     (check.sh starts it, with a fresh home and a repository)
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";

const [program, pictures] = process.argv.slice(2);
const { T3, HOME_DIR, PORT, REPO: repo } = process.env;
if (!T3 || !HOME_DIR?.includes("-phone-") || !PORT || !repo) throw new Error("start this with check.sh");
const origin = `http://127.0.0.1:${PORT}`;
const pause = (ms) => new Promise((ok) => setTimeout(ok, ms));
// An agent must not inherit the address of whatever runs this check.
const env = Object.fromEntries(["PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "TERM", "TMPDIR"].filter((k) => process.env[k]).map((k) => [k, process.env[k]]));
Object.assign(env, { T3CODE_HOME: HOME_DIR, BLOODCODE_HOME: HOME_DIR, T3CODE_TELEMETRY_ENABLED: "false", DO_NOT_TRACK: "1", CLAUDE_CONFIG_DIR: `${HOME_DIR}/claude`, CODEX_HOME: `${HOME_DIR}/codex` });
let server;
const startServer = async () => {
  server = spawn(T3, ["serve", "--host", "127.0.0.1", "--port", PORT, "--base-dir", HOME_DIR, "--no-browser", repo], { env, stdio: "ignore" });
  for (let i = 0; i < 200; i++, await pause(50)) if (await fetch(`${origin}/api/auth/session`).then((r) => r.ok, () => false)) return;
  throw new Error("the server did not start");
};
const stopServer = () => new Promise((ok) => { const s = server; server = undefined; s.once("exit", ok); s.kill("SIGTERM"); });
const pairingCode = () => {
  const d = JSON.parse(execFileSync(T3, ["auth", "pairing", "create", "--base-dir", HOME_DIR, "--ttl", "5m", "--json"], { env, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }));
  return d.credential ?? d.token;
};
process.once("exit", () => server?.kill("SIGTERM"));
setTimeout(() => { console.log("FAIL it took longer than 100 seconds"); process.exit(1); }, 100000).unref();
const TYPED = 1, DRAFT = 2, BACK = 3, PAIRED = 4, OPENED = 5, CLOSED = 6, FRAME = 7, ANSWERED = 8, TRY = 9;
const child = spawn(program, ["live", "365", "795"], { stdio: ["pipe", "pipe", "inherit"] });
process.once("exit", () => child.kill());
const waiting = [];
createInterface({ input: child.stdout }).on("line", (l) => waiting.shift()(JSON.parse(l)));
let crashed = false;
child.on("exit", (code) => { crashed = true; if (!done) { console.log(`FAIL the app ended by itself (${code})`); process.exit(1); } });
const call = (f, more = {}) => new Promise((ok) => { waiting.push(ok); child.stdin.write(`${JSON.stringify({ f, now: Number(process.hrtime.bigint()), ms: Date.now(), ...more })}\n`); });

let failed = 0, done = false;
const check = (what, ok, seen) => { if (!ok) failed++; console.log(`${ok ? "ok  " : "FAIL"} ${what}${ok || seen === undefined ? "" : `: ${JSON.stringify(seen).slice(0, 600)}`}`); };

// ---- the host

let token, tokenOrigin, saved, fields = [], socket, connects = 0, size = { w: 365, h: 795, keys: 0 };
const tell = (what, n = 0, a = "", b = "") => call("tell", { what, n, a, b });
const commands = {
  fields: (o) => { fields = o.list; },
  save: (o) => { saved = o.text; },
  calm() {}, copy() {}, url() {},
  async pair(o) {
    const r = await fetch(`${o.origin}/oauth/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: o.form });
    if (r.ok) { token = (await r.json()).access_token; tokenOrigin = o.origin; }
    await tell(PAIRED, 0, o.origin, r.ok ? "" : "The code is wrong, has been used, or is too old.");
  },
  forget() { commands.close(); token = undefined; },
  close() { const s = socket; socket = undefined; s?.close(); },
  async connect(o) {
    commands.close();
    connects++;
    const mine = (socket = { close() {} });
    if (o.origin !== tokenOrigin || !token) return tell(CLOSED, 2, "not paired");
    let r;
    try { r = await fetch(`${o.origin}/api/auth/websocket-ticket/rpc`, { method: "POST", headers: { authorization: `Bearer ${token}` } }); } catch { r = undefined; }
    if (socket !== mine) return;
    if (!r?.ok) { socket = undefined; return tell(CLOSED, r?.status === 401 ? 2 : 1, "It does not answer."); }
    const { ticket } = await r.json();
    const s = (socket = new WebSocket(`${o.origin.replace("http", "ws")}/ws?orchestrationProtocol=2&frameParts=1&wsTicket=${encodeURIComponent(ticket)}`));
    s.onopen = () => { if (socket === s) tell(OPENED); };
    s.onmessage = (m) => { if (socket === s) tell(FRAME, 0, m.data); };
    s.onclose = () => { if (socket === s) { socket = undefined; tell(CLOSED, 0); } };
    s.onerror = () => {};
  },
  send: (o) => { if (socket?.readyState === 1) socket.send(o.text); },
  async http(o) {
    const r = await fetch(origin + o.path, { headers: { ...o.headers, authorization: `Bearer ${token}` } }).catch(() => undefined);
    await tell(ANSWERED, o.id * 65536 + (r?.status ?? 0), r ? await r.text() : "It does not answer.");
  },
};
async function turn(draw = true) {
  for (let i = 0; i < 6; i++) {
    const r = await call("frame", { draw });
    if (r & 2) for (const l of (await call("take")).split("\n").filter(Boolean)) {
      const o = JSON.parse(l);
      if (!commands[o.do]) { check(`the command ${o.do} is known`, false); continue; }
      void commands[o.do](o);
    }
    if (!(r & 1)) return;
  }
}

// ---- the person

const spoken = async () => { await turn(); return call("spoken"); };
const find = async (label, ms = 8000) => {
  for (const end = Date.now() + ms; ; await pause(40)) {
    const all = await spoken();
    const hit = all.find((n) => (typeof label === "string" && n.role === 99 ? false : label instanceof RegExp ? label.test(n.label) : n.label === label));
    if (hit) return hit;
    if (Date.now() > end) { console.log(`     on screen: ${all.map((n) => n.label).join(" | ").slice(0, 900)}`); return undefined; }
  }
};
const sees = async (what, label, ms) => { const n = await find(label, ms); check(what, n !== undefined); if (!n) { await picture("failed"); process.exit(1); } return n; };
const at = (kind, x, y) => call("input", { kind, x: Math.round(x * 16), y: Math.round(y * 16) });
const tap = async (label) => {
  const n = await find(label);
  if (!n) { check(`${label} can be pressed`, false); process.exit(1); }
  const x = n.x + n.w / 2, y = n.y + n.h / 2;
  await at(3, x, y); await at(4, x, y); await at(5, x, y); await at(3, -1000, -1000);
  await turn();
};
const type = async (name, text) => {
  await turn();
  if (!fields.some((f) => f.name === name)) check(`the field ${name} is on screen`, false, fields);
  await tell(TYPED, 0, name, text);
  if (name === "draft") await tell(DRAFT, 40 * 16);
  await turn();
};
const write = async (text) => { await type("draft", text); await tap("Send"); };
const picture = async (name) => { await turn(); await call("", { shot: path.join(pictures, `${name}.png`) }); };
const until = async (test, ms = 8000) => { for (const end = Date.now() + ms; Date.now() < end; await pause(40)) { await turn(); if (await test()) return true; } return false; };
// ---- the check

await startServer();
execFileSync(T3, ["project", "add", repo, "--base-dir", HOME_DIR], { env, stdio: "ignore" });
await call("open", { a: "{}" });
await call("size", size);
await sees("it starts with pairing", "Pair with your computer");
await type("link", "http://93.184.216.34:3773");
await type("code", "ABC");
await tap("Pair");
await sees("an address elsewhere is turned down", /is not on your own network/);
await type("link", origin);
await tap("Pair");
await sees("a wrong code is explained", /code is wrong/);
await type("link", `${origin}/pair#token=${pairingCode()}`);
await type("code", "");
await tap("Pair");
await sees("pairing leads to the threads", "New thread");
await sees("the server answers over the socket", /No threads yet/);
check("what is saved holds no credential", !!saved && token && !saved.includes(token), Object.keys(JSON.parse(saved ?? "{}")));
await picture("1-threads");

await tap("New thread");
await tap(/^Model:/);
await tap("Claude Sonnet 5.6");
await sees("a model can be chosen", /^Model: .*Sonnet 5.6/);
await write("Say hello");
await sees("the answer arrives", /Hello from the stand-in agent/);
await picture("2-answer");
await write("Please approve something");
await sees("the approval shows the whole command", /touch approved\.txt/);
await picture("3-approval");
check("nothing runs before the answer", !fs.existsSync(path.join(repo, "approved.txt")));
await tap("Approve");
await sees("the approval reaches the agent", /You said yes/);
check("and then it runs", fs.existsSync(path.join(repo, "approved.txt")));
await write("Please approve something again");
await tap("Decline");
await sees("so does a no", /You said no/);
await write("Ask me a question");
await sees("the question is shown", /Which colour/);
await tap("Blue");
await picture("4-question");
await tap("Send");
await sees("the choice reaches the agent", /You chose Blue/);
await write("Now wait");
await sees("a turn can go on", /Waiting until you stop me/);
await tap("Stop");
check("and be stopped", await until(async () => !(await call("spoken")).some((n) => n.label === "Stop")));

await stopServer();
await sees("a lost server is told", /cannot be reached/, 15000);
await picture("5-offline");
await type("draft", "Are you back?");
await tap("Send");
check("what is written without a server is kept", (await turn(), fields.find((f) => f.name === "draft")?.text) === "Are you back?", fields);
await startServer();
await tap("Try again");
// Until it is connected, Send only says so.
check("it connects again and sends", await until(async () => { await tap("Send"); await pause(300); await turn(); return fields.find((f) => f.name === "draft")?.text === ""; }, 15000));
await sees("after a restart it goes on", /You wrote: are you back/);
size = { w: 795, h: 365, keys: 0 };
await call("size", size);
await sees("held sideways, the thread is still there", "Send");
size = { w: 365, h: 795, keys: 0 };
await call("size", size);
await write("Give me a long answer");
await sees("a long answer arrives", /Paragraph 60 /);
for (let i = 0; i < 20; i++) { await at(3, 180, 300); await at(6, 0, 120); await turn(); }
await sees("a finger scrolls back in it, and there is a way to the end", "Go to the newest message");
await picture("6-scrolled");
check("back leads to the threads", (await tell(BACK)) === 1);
await sees("which show the new one", /garden|Checked by phone/);
await turn();
check("back at the threads leaves the app", (await tell(BACK)) === 0);

// The system ends the app and starts it again.
commands.close();
await call("close");
fields = [];
const before = connects;
await call("open", { a: saved });
await call("size", size);
await sees("started again, it connects by itself", /Checked by phone/);
check("with the kept credential", connects === before + 1, connects - before);
await tell(TRY);
await turn();
await picture("7-again");
await tap("Settings");
await tap("Disconnect this phone");
await picture("8-forget");
await tap(/^Disconnect$/);
await sees("disconnecting leads to pairing", "Pair with your computer");
check("and drops the credential and the connection", token === undefined && socket === undefined);
check("and what is saved names no server", JSON.parse(saved).origin === "", JSON.parse(saved).origin);
done = true;
await stopServer();
child.stdin.end();
console.log(failed === 0 && !crashed ? "all passed" : `${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
