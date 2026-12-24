// Plays the part of the phone's window for the app without a phone: it calls the same functions as
// android/host.c and ios/App/host.m, carries out the app's commands against a real server, and
// presses and types as a person would. The phones' own code is not run.
// usage: bridge.mjs SHOTS_PROGRAM PICTURES     (check.sh starts it, with a fresh home and a repository)
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import { createHash, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import path from "node:path";
import { createInterface } from "node:readline";

const [program, pictures] = process.argv.slice(2);
const { T3, HOME_DIR, PORT, REPO: repo } = process.env;
if (!T3 || !HOME_DIR?.includes("-phone-") || !PORT || !repo) throw new Error("start this with check.sh");
const origin = `http://127.0.0.1:${PORT}`;
const pause = (ms) => new Promise((ok) => setTimeout(ok, ms));
// An agent must not inherit the address of whatever runs this check.
const env = Object.fromEntries(["PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "TERM", "TMPDIR"].filter((k) => process.env[k]).map((k) => [k, process.env[k]]));
Object.assign(env, { T3CODE_HOME: path.join(path.dirname(HOME_DIR), "official"), BLOODCODE_HOME: HOME_DIR, T3CODE_RELAY_URL: "https://localhost:1", T3CODE_TELEMETRY_ENABLED: "false", DO_NOT_TRACK: "1", CLAUDE_CONFIG_DIR: `${HOME_DIR}/claude`, CODEX_HOME: `${HOME_DIR}/codex` });
let server;
const startServer = async () => {
  server = spawn(T3, ["serve", "--host", "127.0.0.1", "--port", PORT, "--base-dir", HOME_DIR, "--no-browser", repo], { env, stdio: "ignore" });
  for (let i = 0; i < 200; i++, await pause(50)) if (await fetch(`${origin}/api/auth/session`).then((r) => r.ok, () => false)) return;
  throw new Error("the server did not start");
};
const stopServer = () => new Promise((ok) => { const s = server; server = undefined; s.once("exit", ok); s.kill("SIGTERM"); });
// Another device than the phone, for what happens while the phone is not looking.
const elsewhere = async (threadId, text) => {
  const post = async (p, body, token) => (await fetch(origin + p, { method: "POST", body, headers: token ? { authorization: `Bearer ${token}` } : {} })).json();
  const { access_token: token } = await post("/oauth/token", new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:token-exchange", requested_token_type: "urn:ietf:params:oauth:token-type:access_token", subject_token: pairingCode(), subject_token_type: "urn:t3:params:oauth:token-type:environment-bootstrap" }));
  const { ticket } = await post("/api/auth/websocket-ticket/rpc", undefined, token);
  const w = new WebSocket(`${origin.replace("http", "ws")}/ws?orchestrationProtocol=2&wsTicket=${encodeURIComponent(ticket)}`);
  await new Promise((ok) => { w.onopen = ok; });
  const id = randomUUID();
  await new Promise((ok) => {
    w.onmessage = (m) => { if (String(m.data).includes('"Exit"')) { if (!String(m.data).includes("Success")) console.log(`     the other device: ${String(m.data).slice(0, 500)}`); ok(); } };
    w.send(JSON.stringify({ _tag: "Request", id: "1", tag: "orchestration.dispatchCommand", payload: { type: "message.dispatch", commandId: id, threadId, createdBy: "user", creationSource: "web", messageId: randomUUID(), text, attachments: [], deliveryIntent: "auto", dispatchMode: { type: "start_immediately" } }, headers: [] }));
  });
  w.close();
};
const pairingCode = () => {
  const d = JSON.parse(execFileSync(T3, ["auth", "pairing", "create", "--base-dir", HOME_DIR, "--ttl", "5m", "--json"], { env, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }));
  return d.credential ?? d.token;
};
process.once("exit", () => server?.kill("SIGTERM"));
setTimeout(() => { console.log("FAIL it took longer than 100 seconds"); process.exit(1); }, 100000).unref();
const TYPED = 1, DRAFT = 2, BACK = 3, ANSWERED = 4, OPENED = 5, CLOSED = 6, FRAME = 7, FETCHED = 8, TRY = 9, ACCOUNT = 10, HIDDEN = 11, SHOWN = 12, SHOW = 13, REPLIED = 14, FEED = 15, PICKED = 16, ROSTER = 17, WATCHING = 18;
const child = spawn(program, ["live", "365", "795"], { stdio: ["pipe", "pipe", "inherit"] });
process.once("exit", () => child.kill());
const waiting = [];
createInterface({ input: child.stdout }).on("line", (l) => waiting.shift()(JSON.parse(l)));
let crashed = false;
child.on("exit", (code) => { crashed = true; if (!done) { console.log(`FAIL the app ended by itself (${code})`); process.exit(1); } });
let slept = 0n;
const call = (f, more = {}) => new Promise((ok) => { waiting.push(ok); child.stdin.write(`${JSON.stringify({ f, now: Number(process.hrtime.bigint() + slept), ms: Date.now(), ...more })}\n`); });

let failed = 0, done = false;
const check = (what, ok, seen) => { if (!ok) failed++; console.log(`${ok ? "ok  " : "FAIL"} ${what}${ok || seen === undefined ? "" : `: ${JSON.stringify(seen).slice(0, 600)}`}`); };

// ---- the host

// Sessions by machine, as the vault keeps them: bound to a key, as the phone's Keystore does it.
let uploaded = 0, signIn = false, thread = "", saved, fields = [], connects = 0, size = { w: 365, h: 795, keys: 0 };
const vault = new Map(), sockets = new Map(), kept = new Map(), notices = new Map(), said = [];
const b64 = (x) => Buffer.from(x).toString("base64url");
const proof = (key, method, url, token) => {
  const { kty, crv, x, y } = key.publicKey.export({ format: "jwk" });
  const text = [{ typ: "dpop+jwt", alg: "ES256", jwk: { kty, crv, x, y } }, { htm: method, htu: url.split("?")[0], jti: randomUUID(), iat: Math.floor(Date.now() / 1000), ...(token ? { ath: b64(createHash("sha256").update(token).digest()) } : {}) }].map((p) => b64(JSON.stringify(p))).join(".");
  return `${text}.${b64(sign("sha256", Buffer.from(text), { key: key.privateKey, dsaEncoding: "ieee-p1363" }))}`;
};
const signed = (s, method, url) => ({ authorization: `DPoP ${s.token}`, dpop: proof(s.key, method, url, s.token) });
const tell = (what, n = 0, a = "", b = "") => call("tell", { what, n, a, b });
const drop = (n) => { const s = sockets.get(n); sockets.delete(n); s?.close(); };
let answerMode, held;
let visits = 0, subscriptions = 0, loseUpload = true, retry = false;
const uncertain = "Check the late reply", submissions = [];
const picked = new Set(), pictureMessages = [];
const refuse = (socket, requestId, payload) => {
  const error = { _tag: "OrchestrationV2DispatchCommandError", commandId: payload.commandId, commandType: payload.type, message: "Refused by test server." };
  return tell(FRAME, socket, JSON.stringify({ _tag: "Exit", requestId, exit: { _tag: "Failure", cause: [{ _tag: "Fail", error }] } }));
};
const commands = {
  fields: (o) => { fields = o.list; },
  save: (o) => { saved = o.text; },
  calm() {}, copy() {}, url() {}, watch() {},
  drop(o) {
    if (!picked.delete(o.text)) return check("only a currently owned picture is released", false);
    fs.unlinkSync(o.text);
  },
  signin() { signIn = true; },
  signout() { signIn = false; vault.clear(); kept.clear(); return tell(ACCOUNT, 0); },
  threads: (o) => { kept.set(o.id, o.text); },
  recall: (o) => tell(ANSWERED, o.n, kept.get(o.id) ?? ""),
  notify: (o) => { notices.set(o.thread, o); said.push(o); },
  quiet: (o) => { if (o.thread) notices.delete(o.thread); else notices.clear(); },
  forget: (o) => { vault.delete(o.id); kept.delete(o.id); },
  close: (o) => drop(o.n),
  async open(o) {
    connects++;
    const mine = { close() {} };
    sockets.set(o.n, mine);
    const s = vault.get(o.id), url = `${o.url}/api/auth/websocket-ticket/rpc`;
    if (!s) return tell(CLOSED, o.n, "There is no session.", "refused");
    let r;
    try { r = await fetch(url, { method: "POST", headers: signed(s, "POST", url) }); } catch { r = undefined; }
    if (sockets.get(o.n) !== mine) return;
    if (!r?.ok) { sockets.delete(o.n); return tell(CLOSED, o.n, "It is not answering.", r?.status === 401 ? "refused" : "failed"); }
    const { ticket } = await r.json();
    const w = new WebSocket(`${o.url.replace("http", "ws")}/ws?orchestrationProtocol=2&frameParts=1&wsTicket=${encodeURIComponent(ticket)}&dpop=${encodeURIComponent(proof(s.key, "GET", `${o.url}/ws`, ticket))}`);
    sockets.set(o.n, w);
    w.onopen = () => { if (sockets.get(o.n) === w) tell(OPENED, o.n); };
    w.onmessage = (m) => {
      if (sockets.get(o.n) !== w) return;
      if (held?.socket === w) held.frames.push(m.data);
      else tell(FRAME, o.n, m.data);
    };
    w.onclose = () => { if (sockets.get(o.n) === w) { sockets.delete(o.n); tell(CLOSED, o.n, "", "lost"); } };
    w.onerror = () => {};
  },
  send(o) {
    thread = /"message\.dispatch".*?"threadId":"([^"]+)"/.exec(o.text)?.[1] ?? thread;
    const s = sockets.get(o.n);
    if (s?.readyState !== 1) return;
    const { id, tag, payload } = JSON.parse(o.text);
    if (tag === "orchestration.subscribeThread") subscriptions++;
    if (payload?.type === "thread.visit") visits++;
    if (payload?.type === "message.dispatch" && payload.text === uncertain) {
      submissions.push([payload.commandId, payload.messageId]);
      if (!retry) return; // The connection stays up, but this request never reaches the server.
    }
    if (payload?.type === "message.dispatch" && payload.attachments?.length) {
      pictureMessages.push(payload);
      if (pictureMessages.length !== 2) return refuse(o.n, id, payload);
    }
    if (answerMode && o.text.includes('"runtime-request.respond"')) {
      const mode = answerMode;
      answerMode = null;
      if (mode === "reject") {
        // The relay already moved its cursor past this new alert when the previous answer fails.
        void feed("asks");
        return refuse(o.n, id, payload);
      }
      held = { socket: s, n: o.n, frames: [] };
    }
    s.send(o.text);
  },
  async fetch(o) {
    const s = vault.get(o.id), url = o.url + o.path, body = o.file ? fs.readFileSync(o.file) : o.text || undefined;
    const r = await fetch(url, { method: o.method, body, headers: { ...o.headers, ...(o.signed ? signed(s, o.method, url) : {}) } }).catch(() => undefined);
    const text = r ? await r.text() : "It is not answering.", job = `${o.job} ${r?.status ?? 0}`;
    if (!o.file || !r?.ok) return tell(FETCHED, o.n, text, job);
    if (loseUpload) {
      loseUpload = false;
      // The app knows this socket has gone, but the host has not seen its close command yet.
      const [, accepted] = await Promise.all([tell(FRAME, o.n, "broken frame"), tell(FETCHED, o.n, text, job)]);
      check("a lost socket cannot release the only copy of a picture", accepted === 0);
      return;
    }
    const accepted = await tell(FETCHED, o.n, text, job);
    if (accepted === 1) uploaded++;
    check("only the current upload can be accepted, once", accepted === 1 && await tell(FETCHED, o.n, text, job) === 0);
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
await tell(ACCOUNT, 0, "", "https://relay.example.net");
await sees("it starts with Railway", "Sign in with Railway");
await picture("0-welcome");
await tap("Sign in with Railway");
check("the host was asked to open the browser", signIn);
// Stand in for a signed-in Android host. Only this local check knows the one-use bootstrap.
// The shared app receives the roster and never sees a credential.
const info = await (await fetch(origin + "/.well-known/t3/environment")).json();
const key = generateKeyPairSync("ec", { namedCurve: "P-256" }), url = origin + "/oauth/token";
const body = new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:token-exchange", requested_token_type: "urn:ietf:params:oauth:token-type:access_token", subject_token: pairingCode(), subject_token_type: "urn:t3:params:oauth:token-type:environment-bootstrap", client_label: "Check", client_device_type: "mobile" });
const response = await fetch(url, { method: "POST", body, headers: { dpop: proof(key, "POST", url) } });
const got = await response.json();
if (!response.ok || got.token_type !== "DPoP" || !got.access_token) throw new Error("no key-bound session");
vault.set(info.environmentId, { key, token: got.access_token });
const roster = JSON.stringify({ machines: [{ id: info.environmentId, name: "Check", urls: [origin], account: true }] });
await tell(ACCOUNT, 2, "Railway");
await tell(ROSTER, 0, roster);
await sees("the machine list leads to the threads", "New thread");
await sees("the server answers over the socket", /No threads yet/);
const token = [...vault.values()][0]?.token;
check("what is saved holds no credential", !!saved && token && saved.includes(origin) && !saved.includes(token));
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
for (const n of [...sockets.keys()]) drop(n);
await call("close");
fields = [];
const before = connects;
await call("open", { a: saved });
await call("size", size);
await turn();
check("a saved list cannot dial before the account is read", connects === before);
await tell(ACCOUNT, 2, "Railway", "https://relay.example.net");
await tell(ROSTER, 0, roster);
await tell(WATCHING, 1);
await sees("started again, it connects by itself", /Checked by phone/);
check("with the kept session", connects === before + 1, connects - before);
await tell(TRY);
await turn();
await picture("7-again");

// A picture, as the gallery gives it.
await tap(/Checked by phone|garden/);
await sees("the thread opens again", "Send");
const photo = path.join(HOME_DIR, "photo.png"), other = path.join(HOME_DIR, "discard.png");
const pick = async (file) => {
  fs.writeFileSync(file, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64"));
  picked.add(file);
  check("the current thread accepts the picture", await tell(PICKED, fs.statSync(file).size, file, info.environmentId + "/" + thread + "\nPicture 1.png") === 1);
};
check("an old picker cannot attach to a different thread", await tell(PICKED, 1, photo, "other/thread\nPicture 1.png") === 0);
await pick(photo);
await sees("a picture waits in the draft", "Remove Picture 1.png");
await write("Look at this picture");
await sees("a refused picture message offers a retry", "Retry the original message and files");
check("the host kept its private copy through upload and message refusal", uploaded === 1 && fs.existsSync(photo) && !saved.includes(photo));
await tap("Retry the original message and files");
await sees("and goes with the message", /You wrote:\s+look at this picture/i);
check("retry re-uploaded the same picture under a fresh attachment and command", uploaded === 2 && pictureMessages.length === 2 &&
  pictureMessages[0].messageId === pictureMessages[1].messageId && pictureMessages[0].commandId !== pictureMessages[1].commandId &&
  pictureMessages[0].attachments[0].id !== pictureMessages[1].attachments[0].id);
check("accepting the message releases the picture", await until(() => !fs.existsSync(photo)));
await pick(other);
await write("Discard this picture");
await sees("a refused message can also be discarded", "Discard this unsent message");
check("the file was kept for that choice", fs.existsSync(other));
await tap("Discard this unsent message");
check("discard releases its picture", await until(() => !fs.existsSync(other)) && picked.size === 0);
await type("draft", "Separate draft");

// The phone is put away.
const dark = async () => { const r = await call("frame", { draw: false }); if (r & 2) for (const l of (await call("take")).split("\n").filter(Boolean)) void commands[JSON.parse(l).do](JSON.parse(l)); };
const unseen = async (test, ms = 12000) => { for (const end = Date.now() + ms; Date.now() < end; await pause(40)) { await dark(); if (await test()) return true; } return false; };
const feed = (what) => tell(FEED, 0, JSON.stringify({ t: "thread", seq: 1, machine: [...vault.keys()][0], thread, what }));
check("put away, it lets go of everything", await unseen(async () => (await tell(HIDDEN)) === 1) && await unseen(() => sockets.size === 0, 2000), sockets.size);
const calls = connects, seenBefore = visits, readBefore = subscriptions;
fs.rmSync(path.join(repo, "approved.txt"));
await elsewhere(thread, "Please approve something while I am away");
await unseen(() => false, 1500);
check("and stays quiet by itself", connects === calls && (await call("next")) === "18446744073709551615", connects - calls);
await feed("clear");
await feed("asks");
await tell(FEED, 0, JSON.stringify({ t: "hello", open: [{ machine: info.environmentId, thread }] }));
const notice = () => [...notices.values()][0];
check("the relay's word brings a notification with the whole command", await unseen(() => notice()?.what === "approval" && notice().complete && notice().text.includes("touch approved.txt")), said);
check("reading a request in the background does not mark the thread visited", subscriptions > readBefore && visits === seenBefore);
check("of the right thread", notice()?.title.includes("Checked by phone") && notice().place === "garden", notice());
check("then it lets go again", await unseen(() => sockets.size === 0, 6000), sockets.size);
check("nothing runs before the answer", !fs.existsSync(path.join(repo, "approved.txt")));
const approve = () => tell(REPLIED, 0, notice().thread, JSON.stringify({ request: notice().request, how: "accept" }));
answerMode = "reject";
await approve();
check("a refused answer reports a failure and does not reach the agent",
  await unseen(() => notice()?.what === "unsent") && !fs.existsSync(path.join(repo, "approved.txt")));
check("the newer alert survives the refusal without another feed event", await unseen(() => notice()?.what === "approval"));
answerMode = "delay";
await approve();
check("“Approve” in the notification reaches the agent", await unseen(() => fs.existsSync(path.join(repo, "approved.txt"))));
await feed("clear");
await unseen(() => false, 3500);
check("an answer waits for confirmation beyond three seconds and a clear hint",
  held?.frames.length > 0 && sockets.get(held.n) === held.socket && notices.size === 1);
const delayed = held;
held = null;
for (const frame of delayed?.frames ?? []) await tell(FRAME, delayed.n, frame);
check("and the notification goes", await unseen(() => notices.size === 0, 3000), said);
check("it lets go once more", await unseen(() => sockets.size === 0, 8000), sockets.size);
await feed("done");
check("the end of the turn is told", await unseen(() => notice()?.what === "done"), said);
const wrote = said.length;
await tell(REPLIED, 0, notice().thread, JSON.stringify({ request: "", how: "text", text: "Thanks from the lock screen" }));
check("words from the notification are sent", await unseen(() => notices.size === 0 && sockets.size === 0));
await elsewhere(thread, "Ask me a question");
await feed("asks");
check("a question comes with its choices", await unseen(() => notice()?.what === "question" && notice().options.includes("Green")), said.slice(wrote));
await tell(REPLIED, 0, notice().thread, JSON.stringify({ request: notice().request, how: "text", text: "Green" }));
check("and takes one", await unseen(() => notices.size === 0 && sockets.size === 0), said.slice(wrote));
await feed("done");
await unseen(() => notice()?.what === "done");
await tell(REPLIED, 8000, notice().thread, JSON.stringify({ request: "", how: "text", text: uncertain }));
check("an uncertain reply leaves the host once", await unseen(() => submissions.length === 1));
slept += 9_000_000_000n;
check("the remaining time includes sleep and ends in a warning", await unseen(() => notice()?.what === "unsent" && sockets.size === 0));
check("neither approvals nor replies count as visits", visits === seenBefore);
check("only the unconfirmed text is saved for manual retry", JSON.parse(saved).retries?.length === 1 &&
  submissions[0].every((id) => saved.includes(id)) && !saved.includes(token) && !saved.includes(photo) && !saved.includes(other));
// Android can end the process before anyone taps the warning. Restore in the
// background, then revalidate the account and its roster before opening the thread.
await call("close");
fields = [];
await call("open", { a: saved });
await call("size", size);
await tell(HIDDEN, 1);
await tell(ACCOUNT, 2, "Railway", "https://relay.example.net");
await tell(ROSTER, 0, roster);
await tell(WATCHING, 1);
await dark();
check("restoring a warning opens no socket or automatic submission", sockets.size === 0 && submissions.length === 1);
await tell(SHOW, 0, notice()?.thread ?? "");
await sees("a press on the notification opens the thread", /Delivery was not confirmed/);
await sees("the original reply can be retried", "Retry the original message and files");
check("opening the thread records a visit", await until(() => visits > seenBefore, 3000), [seenBefore, visits]);
check("reconnecting did not resend the reply", submissions.length === 1);
check("the existing draft is separate from the reply", fields.some((f) => f.name === "draft" && f.text === "Separate draft"));
retry = true;
await tap("Retry the original message and files");
await sees("an explicit retry reaches the agent", /You wrote: Check the late reply/i);
check("the retry preserved both submission IDs", submissions.length === 2 && submissions[0].every((id, i) => id && submissions[1][i] === id));
check("the receipt removes the saved retry and keeps the original draft", await until(() => JSON.parse(saved).retries.length === 0) && saved.includes("Separate draft"));
await sees("the earlier lock screen reply is also there", /You wrote: Thanks from the lock screen/i);
await sees("with the answer given from it", /You chose Green/);
check("and nothing stays in the status bar", await until(() => notices.size === 0), [...notices.keys()]);
await picture("8-after");
await tap("Back to threads");
await tap("Settings");
await picture("9-settings");
await tap("Sign out");
await tap("Sign out");
await sees("signing out leads back to the start", "Sign in with Railway");
check("the host ended the sign-in", !signIn);
check("and drops its session and the connection", vault.size === 0 && sockets.size === 0 && kept.size === 0, [vault.size, sockets.size, kept.size]);
check("and what is saved names no machine", !saved.includes(origin), saved);
done = true;
await stopServer();
child.stdin.end();
console.log(failed === 0 && !crashed ? "all passed" : `${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
