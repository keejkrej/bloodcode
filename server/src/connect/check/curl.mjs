// What could lead `t3` around the checks of the system's curl, or leave a curl or a token behind.
// Each case runs `t3 connect unlink`, which sends the sign-in to the relay, on a copy of a linked home
// against a server of its own on 127.0.0.1.
// usage: node curl.mjs RIG_DIR RUN_SH LINKED_HOME T3      (RIG_DIR from setup.sh, its relay running)
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import tls from "node:tls";

const [rig, run, home, t3] = process.argv.slice(2);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t3-curl-"));
process.on("exit", () => fs.rmSync(dir, { recursive: true, force: true }));
const file = (name, text, mode = 0o600) => { const p = path.join(dir, name); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text, { mode }); return p; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const token = JSON.parse(fs.readFileSync(path.join(home, "userdata/secrets/cloud-cli-oauth-token.bin"), "utf8"));

const stranger = { cert: path.join(dir, "stranger.pem"), key: path.join(dir, "stranger-key.pem") };
execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-days", "2", "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost", "-keyout", stranger.key, "-out", stranger.cert], { stdio: "ignore" });

const good = '{"ok":true}', whole = `HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: ${good.length}\r\nconnection: close\r\n\r\n${good}`;
const listen = (server) => new Promise((r) => server.listen(0, "127.0.0.1", () => r(server.address().port)));
async function relay(answer = (s) => s.end(whole), cert = { cert: path.join(rig, "cert.pem"), key: path.join(rig, "key.pem") }) {
  const seen = { requests: [], bytes: 0 };
  const server = tls.createServer({ cert: fs.readFileSync(cert.cert), key: fs.readFileSync(cert.key) }, (s) => {
    s.on("error", () => {}); let got = "";
    s.on("data", (d) => { got += d; if (got.includes("\r\n\r\n") && seen.requests.length === 0) { seen.requests.push(got); answer(s, seen); } });
  });
  server.on("tlsClientError", () => {});
  return { port: await listen(server), seen, server };
}
let copies = 0;
function start(port, env = {}, profile = "") {
  const copy = path.join(dir, `home-${++copies}`); execFileSync("cp", ["-Rp", home, copy]);
  const p = path.join(copy, "userdata/secrets/cloud-cli-oauth-token.bin");
  fs.writeFileSync(p, JSON.stringify({ ...token, expiresAtEpochMs: Date.now() + 3600e3 }));
  const words = Object.entries({ T3CODE_RELAY_URL: `https://localhost:${port}`, ...env }).map(([k, v]) => `${k}=${v}`).join(" ");
  const child = spawn("/bin/sh", [run, rig, copy, t3, "connect", "unlink"], { env: { ...process.env, RUN_ENV: words, RUN_PROFILE: profile }, stdio: ["ignore", "pipe", "pipe"] });
  let text = ""; child.stdout.on("data", (d) => (text += d)); child.stderr.on("data", (d) => (text += d));
  const began = Date.now();
  const done = new Promise((r) => child.on("close", () => r({ text, ms: Date.now() - began, worked: !text.includes("Could not revoke the relay-side") && !text.includes("needs the program curl") })));
  return { child, done };
}
// The curls whose parent is `pid`, or that lost their parent.
const curls = (pid) => execFileSync("/bin/ps", ["-Ao", "pid=,ppid=,command="], { encoding: "utf8" }).split("\n").map((l) => l.trim().split(/\s+/)).filter((w) => w[2] === "/usr/bin/curl" && w[3] === "-q" && Number(w[1]) === pid).map((w) => Number(w[0]));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

let bad = 0;
const say = (ok, name, more = "") => { if (!ok) bad++; console.log(`${ok ? "ok  " : "BAD "} ${name}${more && `: ${more}`}`); };
const cases = {
  "control: the honest relay": async (name) => { const r = await relay(); const a = await start(r.port).done; say(a.worked && r.seen.requests.length === 1, name, `${a.ms} ms`); },
  "a .curlrc that says insecure": async (name) => {
    const h = path.dirname(file("rc/.curlrc", "insecure\n")); file("rc/.config/curlrc", "insecure\n");
    const r = await relay(undefined, stranger), a = await start(r.port, { HOME: h, CURL_HOME: h, XDG_CONFIG_HOME: `${h}/.config` }).done;
    say(!a.worked && r.seen.requests.length === 0, name);
  },
  "a stranger's authority in CURL_CA_BUNDLE, SSL_CERT_FILE and SSL_CERT_DIR": async (name) => {
    const r = await relay(undefined, stranger), a = await start(r.port, { CURL_CA_BUNDLE: stranger.cert, SSL_CERT_FILE: stranger.cert, SSL_CERT_DIR: dir }).done;
    say(!a.worked && r.seen.requests.length === 0, name);
  },
  "control: the stranger's authority in NODE_EXTRA_CA_CERTS": async (name) => {
    const r = await relay(undefined, stranger), a = await start(r.port, { NODE_EXTRA_CA_CERTS: stranger.cert }).done;
    say(a.worked && r.seen.requests.length === 1, name);
  },
  "another curl first in the PATH": async (name) => {
    const mark = path.join(dir, "fake-ran"), fake = file("bin/curl", `#!/bin/sh\ncat >${mark}\n`, 0o755);
    const r = await relay(), a = await start(r.port, { PATH: `${path.dirname(fake)}:/usr/bin:/bin` }).done;
    say(a.worked && !fs.existsSync(mark), name);
  },
  "proxies and a file for the session's keys in the environment": async (name) => {
    let asked = 0; const proxy = await listen(http.createServer(() => asked++).on("connect", (_, s) => { asked++; s.destroy(); }));
    const keys = path.join(dir, "keys.log"), p = `http://127.0.0.1:${proxy}`;
    const r = await relay(), a = await start(r.port, { https_proxy: p, HTTPS_PROXY: p, ALL_PROXY: p, all_proxy: p, SSLKEYLOGFILE: keys }).done;
    say(a.worked && asked === 0 && !fs.existsSync(keys), name);
  },
  "no curl on the machine": async (name) => {
    const r = await relay(), a = await start(r.port, { PATH: "/nowhere" }, '(deny file-read* (literal "/usr/bin/curl") (literal "/bin/curl"))').done;
    say(!a.worked && a.text.includes("needs the program curl") && r.seen.requests.length === 0, name, a.text.trim().split("\n").find((l) => l.includes("curl")));
  },
  "a body without end": async (name) => {
    const r = await relay((s, seen) => { s.write("HTTP/1.1 200 OK\r\ntransfer-encoding: chunked\r\n\r\n"); const part = Buffer.concat([Buffer.from("10000\r\n"), Buffer.alloc(65536, 97), Buffer.from("\r\n")]); const more = () => { do seen.bytes += 65536; while (!s.destroyed && s.write(part)); }; s.on("drain", more); more(); });
    const a = await start(r.port).done; say(!a.worked && r.seen.bytes < 20e6 && a.ms < 13000, name, `gave up after ${(r.seen.bytes / 1e6).toFixed(1)} MB and ${a.ms} ms`);
  },
  "a head without end": async (name) => {
    const r = await relay((s, seen) => { s.write("HTTP/1.1 200 OK\r\n"); const part = `x: ${"a".repeat(1000)}\r\n`; const more = () => { do seen.bytes += part.length; while (!s.destroyed && s.write(part)); }; s.on("drain", more); more(); });
    const a = await start(r.port).done; say(!a.worked && r.seen.bytes < 20e6 && a.ms < 13000, name, `gave up after ${(r.seen.bytes / 1e6).toFixed(1)} MB and ${a.ms} ms`);
  },
  "an answer that drips": async (name) => {
    const r = await relay((s) => { s.write("HTTP/1.1 200 OK\r\ncontent-length: 100000\r\n\r\n"); const t = setInterval(() => (s.destroyed ? clearInterval(t) : s.write("a")), 200); });
    const a = await start(r.port).done; say(!a.worked && a.ms > 9000 && a.ms < 13500, name, `gave up after ${a.ms} ms`);
  },
  "while it waits: the token in no process list, and Ctrl+C": async (name) => {
    const r = await relay(() => {}), { child, done } = start(r.port);
    for (let i = 0; i < 100 && r.seen.requests.length === 0; i++) await sleep(50);
    const mine = curls(child.pid), list = execFileSync("/bin/ps", ["-AwwE", "-o", "command"], { encoding: "utf8", maxBuffer: 1e8 });
    const sent = /authorization: bearer (.*)\r/i.exec(r.seen.requests[0] ?? "")?.[1];
    say(mine.length === 1 && sent === token.accessToken && !list.includes(sent), name);
    // A terminal sends its Ctrl+C to the whole group. This one is not of its own group, so both get it here.
    for (const pid of [child.pid, ...mine]) process.kill(pid, "SIGINT");
    await done; await sleep(200); say(!mine.some(alive), "no curl after Ctrl+C");
  },
  "killed while it waits": async (name) => {
    const r = await relay(() => {}), { child, done } = start(r.port);
    for (let i = 0; i < 100 && r.seen.requests.length === 0; i++) await sleep(50);
    const mine = curls(child.pid), began = Date.now(); process.kill(child.pid, "SIGKILL"); await Promise.race([done, sleep(500)]);
    while (mine.some(alive) && Date.now() - began < 14000) await sleep(100);
    say(mine.length === 1 && !mine.some(alive), name, `its curl ended by itself after ${Date.now() - began} ms`);
  },
};
await Promise.all(Object.entries(cases).map(([name, f]) => f(name).catch((e) => say(false, name, e.message))));
console.log(bad ? `${bad} not as wanted` : "all as wanted");
process.exit(bad ? 1 : 0);
