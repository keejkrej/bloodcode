// What the relay's checks share: a stand-in for Railway's sign-in service, the programs under
// test, and visitors who behave like browsers. Everything stays on 127.0.0.1.
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import os from "node:os";
import path from "node:path";

export const pause = (ms) => new Promise((done) => setTimeout(done, ms));
export async function until(test, ms = 15000) {
  for (const end = Date.now() + ms; Date.now() < end; await pause(25)) {
    const got = await test();
    if (got) return got;
  }
  return undefined;
}

let failures = 0;
export function check(what, ok, seen) {
  if (!ok) failures += 1;
  // Of a page only what a person would read.
  const text = (s) => s.replace(/^[\s\S]*<main>/, "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
  console.log(`${ok ? "ok  " : "FAIL"} ${what}${ok || seen === undefined ? "" : `: ${String(typeof seen === "string" ? text(seen) : JSON.stringify(seen)).slice(0, 2500)}`}`);
  return ok;
}

export const freePort = () => new Promise((done) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => done(port)); }); });

const children = new Set();
const cleanups = [];
export const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "relay-check-")));
process.once("exit", () => { for (const c of children) c.kill("SIGKILL"); fs.rmSync(root, { recursive: true, force: true }); });
for (const s of ["SIGINT", "SIGTERM"]) process.once(s, () => process.exit(1));

/** Stops everything this check started, and ends. */
export async function finish() {
  for (const f of cleanups) f();
  await Promise.all([...children].map((c) => stop(c)));
  console.log(failures ? `${failures} failed` : "all passed");
  process.exit(failures ? 1 : 0);
}
export async function stop(child, signal = "SIGTERM") {
  if (child.exitCode !== null || child.signalCode) return children.delete(child);
  const gone = new Promise((done) => child.once("exit", done));
  child.kill(signal);
  await Promise.race([gone, pause(8000).then(() => child.kill("SIGKILL"))]);
  children.delete(child);
}

/** Runs a program with only the environment given, so nothing of the user's leaks in. */
export function start(program, args, env = {}) {
  const base = Object.fromEntries(["PATH", "USER", "LANG", "TMPDIR"].filter((n) => process.env[n]).map((n) => [n, process.env[n]]));
  const child = spawn(program, args, { cwd: root, env: { ...base, HOME: path.join(root, "nobody"), DO_NOT_TRACK: "1", T3CODE_TELEMETRY_ENABLED: "false", ...env }, stdio: ["ignore", "pipe", "pipe"] });
  child.said = "";
  child.stdout.on("data", (d) => (child.said += d));
  child.stderr.on("data", (d) => (child.said += d));
  children.add(child);
  return child;
}

/** Stands in for Railway's sign-in service, and is as strict as its documentation says. */
export async function signInService() {
  const port = await freePort();
  const app = { id: "rlwy_app", secret: "s3cret:/+ value", owner: "person-1", person: "person-1", codes: new Map(), asked: [], metadata: {}, claims: {}, header: {}, keys: [], tokens: 0, me: 0 };
  app.url = `http://127.0.0.1:${port}/oauth`;
  app.issuer = new URL(app.url).origin;
  app.rotate = () => {
    const pair = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
    app.privateKey = pair.privateKey;
    app.kid = crypto.randomUUID();
    app.keys = [{ ...pair.publicKey.export({ format: "jwk" }), alg: "ES256", use: "sig", kid: app.kid }];
  };
  app.rotate();
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, app.url);
    let body = "";
    for await (const part of req) body += part;
    const json = (status, value) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(value)); };
    if (app.beforeRequest) await app.beforeRequest(url.pathname);
    if (url.pathname === "/oauth/.well-known/openid-configuration") return json(200, {
      issuer: app.issuer, authorization_endpoint: app.url + "/auth", token_endpoint: app.url + "/token",
      jwks_uri: app.url + "/jwks", id_token_signing_alg_values_supported: ["ES256"], ...app.metadata,
    });
    if (url.pathname === "/oauth/jwks") return json(200, { keys: app.keys });
    if (url.pathname === "/oauth/auth") {
      const q = url.searchParams;
      app.asked.push(q);
      if (q.get("client_id") !== app.id || q.get("response_type") !== "code" || q.get("code_challenge_method") !== "S256" || q.get("scope") !== "openid" || !q.get("nonce")) return json(400, { error: "invalid_request" });
      const code = crypto.randomBytes(12).toString("hex");
      app.codes.set(code, { challenge: q.get("code_challenge"), back: q.get("redirect_uri"), person: { sub: app.person, nonce: q.get("nonce") } });
      res.writeHead(302, { location: `${q.get("redirect_uri")}?code=${code}&state=${q.get("state")}&iss=${encodeURIComponent(app.issuer)}` });
      return res.end();
    }
    if (url.pathname === "/oauth/token") {
      const [id, secret] = Buffer.from((req.headers.authorization ?? "").replace("Basic ", ""), "base64").toString().split(":").map((x) => decodeURIComponent(x.replaceAll("+", " ")));
      const q = new URLSearchParams(body);
      const known = app.codes.get(q.get("code"));
      app.codes.delete(q.get("code"));
      const challenge = crypto.createHash("sha256").update(q.get("code_verifier") ?? "").digest("base64url");
      if (id !== app.id || secret !== app.secret) return json(401, { error: "invalid_client" });
      if (!known || known.back !== q.get("redirect_uri") || known.challenge !== challenge || q.get("grant_type") !== "authorization_code") return json(400, { error: "invalid_grant" });
      app.tokens += 1;
      const part = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
      const now = Math.floor(Date.now() / 1000);
      const header = { alg: "ES256", kid: app.kid, typ: "JWT", ...app.header };
      const claims = { iss: app.issuer, aud: app.id, exp: now + 3600, iat: now, ...known.person, ...app.claims };
      const unsigned = part(header) + "." + part(claims);
      const signature = crypto.sign("sha256", Buffer.from(unsigned), { key: app.privateKey, dsaEncoding: "ieee-p1363" });
      if (app.corrupt) signature[0] ^= 1;
      const id_token = unsigned + "." + signature.toString("base64url");
      return json(200, { access_token: crypto.randomBytes(12).toString("hex"), token_type: "Bearer", expires_in: 3600, id_token, scope: "openid" });
    }
    if (url.pathname === "/oauth/me") { app.me += 1; return json(403, {}); }
    json(404, {});
  }).listen(port, "127.0.0.1");
  cleanups.push(() => server.close());
  return app;
}

/** One request with full control over its head. `host` decides what the relay sees. Without a port it goes to that host, over https. */
export function request(port, { method = "GET", host, path: where = "/", headers = {}, body, agent } = {}) {
  return new Promise((done, failed) => {
    const req = (port ? http : https).request({ host: port ? "127.0.0.1" : host, port: port || 443, method, path: where, agent, headers: { host, ...headers, ...(body !== undefined && { "content-length": Buffer.byteLength(body) }) } }, (res) => {
      const parts = [];
      res.on("data", (p) => parts.push(p));
      res.on("end", () => done({ status: res.statusCode, headers: res.headers, body: Buffer.concat(parts).toString() }));
      res.on("error", failed);
    });
    req.on("error", failed);
    req.end(body);
  });
}

/** Keeps cookies by host name and follows redirects, as a browser does. */
export class Browser {
  constructor(address) { this.address = address; this.jar = new Map(); }
  cookies(host) { return [...(this.jar.get(host) ?? new Map())].map(([n, v]) => `${n}=${v}`).join("; "); }
  /** Opens a URL; with `form`, sends it as the page `from` would. */
  async open(to, { form, from, headers = {}, follow = true } = {}) {
    for (let hops = 0; ; hops += 1) {
      const url = new URL(to);
      const cookie = this.cookies(url.host);
      const body = form && new URLSearchParams(form).toString();
      const res = await request(url.port, {
        method: form ? "POST" : "GET", host: url.host, path: url.pathname + url.search, body,
        headers: { accept: "text/html", "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/143 Safari/537.36", ...(this.address && { "x-forwarded-for": this.address }), ...(cookie && { cookie }), ...(form && { "content-type": "application/x-www-form-urlencoded", origin: from ?? url.origin }), ...headers },
      });
      for (const line of res.headers["set-cookie"] ?? []) {
        const [pair, ...rest] = line.split(";");
        const [name, value] = [pair.slice(0, pair.indexOf("=")), pair.slice(pair.indexOf("=") + 1)];
        if (!this.jar.has(url.host)) this.jar.set(url.host, new Map());
        if (rest.some((r) => r.trim().toLowerCase() === "max-age=0")) this.jar.get(url.host).delete(name); else this.jar.get(url.host).set(name, value);
      }
      if (!follow || !(res.status >= 301 && res.status <= 303) || !res.headers.location || hops > 8) return { ...res, url: to };
      to = new URL(res.headers.location, url).href;
      form = undefined;
    }
  }
}

const sessionSecret = crypto.randomBytes(32).toString("hex");

/** Starts a relay with a fresh state folder, or an earlier one. With `key` people sign in with that instead of an account. */
export async function relay(program, app, { port, data = fs.mkdtempSync(path.join(root, "data-")), env = {}, shared = false, key } = {}) {
  port ??= await freePort();
  const domain = `connect.localhost:${port}`;
  const child = start(program, ["serve"], {
    PORT: String(port), RELAY_DATA: data, RELAY_SESSION_SECRET: sessionSecret, RELAY_TEST_LINK: "yes", ...(key ? { RELAY_KEY: key } : { RELAY_SIGNIN_URL: app.url, RELAY_SIGNIN_ID: app.id, RELAY_SIGNIN_SECRET: app.secret, RELAY_OWNER: app.owner }),
    RELAY_ADDRESS_HEADER: "x-forwarded-for", ...(shared ? { RAILWAY_PUBLIC_DOMAIN: domain, RELAY_SHARE_NAME: "yes" } : { RELAY_DOMAIN: domain }), ...env,
  });
  const up = await until(() => request(port, { host: "healthcheck.railway.app", path: "/-relay/health" }).then((r) => r.status === 200, () => child.exitCode !== null));
  if (!up || child.exitCode !== null) throw new Error(`the relay did not start: ${child.said}`);
  return { child, port, data, domain, origin: `http://${domain}` };
}

/** Signs a browser in through the local Railway stand-in. */
export async function signIn(browser, r) {
  return browser.open(`${r.origin}/signin`);
}

/** Stands in for our app on a device: one key that signs every request, and what it knows of the relay. */
export class Device {
  constructor(r, name, address = "198.51.100.50") {
    Object.assign(this, { r, name, address, base: `${r.origin}/-relay/app`, token: "", late: 0 });
    this.pair = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
    const { kty, crv, x, y } = this.pair.publicKey.export({ format: "jwk" });
    this.jwk = { kty, crv, x, y };
    this.jkt = crypto.createHash("sha256").update(JSON.stringify({ crv, kty, x, y })).digest("base64url");
  }
  proof(method, url, { token, ...more } = {}) {
    const part = (v) => Buffer.from(JSON.stringify(v)).toString("base64url");
    const text = `${part({ typ: "dpop+jwt", alg: "ES256", jwk: this.jwk })}.${part({ jti: crypto.randomUUID(), htm: method, htu: url.split("?")[0], iat: Math.floor(Date.now() / 1000) + this.late, ...(token && { ath: crypto.createHash("sha256").update(token).digest("base64url") }), ...more })}`;
    return `${text}.${crypto.sign("sha256", Buffer.from(text), { key: this.pair.privateKey, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
  }
  /** What the browser opens. */
  opens(back = "http://127.0.0.1:41999/back", more = {}) {
    this.verifier = crypto.randomBytes(32).toString("base64url");
    this.state = crypto.randomBytes(8).toString("hex");
    this.back = back;
    return `${this.base}/authorize?${new URLSearchParams({ response_type: "code", client_id: "bloodcode", redirect_uri: back, state: this.state, code_challenge: crypto.createHash("sha256").update(this.verifier).digest("base64url"), code_challenge_method: "S256", device: this.name, dpop_jkt: this.jkt, ...more })}`;
  }
  async ask(method, where, { form, proof, token = this.token, bare } = {}) {
    const url = new URL(`${this.base}${where}`);
    const body = form && new URLSearchParams(form).toString();
    const res = await request(url.port, { method, host: url.host, path: url.pathname + url.search, body: method === "POST" ? body ?? "" : undefined, headers: { "x-forwarded-for": this.address, ...(form && { "content-type": "application/x-www-form-urlencoded" }), ...(token && !bare && { authorization: `DPoP ${token}` }), dpop: proof ?? this.proof(method, url.href, { token: bare ? undefined : token }) } });
    try { res.json = JSON.parse(res.body); } catch { res.json = undefined; }
    return res;
  }
  enter(code, more = {}) { return this.ask("POST", "/token", { bare: true, form: { grant_type: "authorization_code", client_id: "bloodcode", code, code_verifier: this.verifier, redirect_uri: this.back, ...more } }); }
  renew(token = this.token) { return this.ask("POST", "/token", { bare: true, form: { grant_type: "urn:ietf:params:oauth:grant-type:token-exchange", subject_token: token, subject_token_type: "urn:ietf:params:oauth:token-type:access_token" } }); }
}
/** Presses a button on the page for an app, and returns where the browser goes in the end. */
export async function press(browser, page, r, more = {}) {
  const form = Object.fromEntries([...page.body.matchAll(/type="hidden" name="([^"]+)" value="([^"]*)"/g)].map((m) => [m[1], m[2].replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&#39;", "'").replaceAll("&quot;", '"').replaceAll("&amp;", "&")]));
  const next = await browser.open(`${r.origin}/-relay/app/authorize`, { form: { ...form, ...more } });
  const to = onward(next);
  // The page moves on by itself: to the account service first when nobody is signed in.
  if (!to.includes("/oauth/auth")) return { page: next, to };
  const signedIn = await browser.open(to);
  return { page: signedIn, to: onward(signedIn) };
}

/** Starts a connector and returns it with the code it shows. */
export async function link(program, r, home, { base, name, t3, env = {} } = {}) {
  const child = start(program, ["link", r.origin, "--home", home, ...(base ? ["--base-dir", base] : []), ...(name ? ["--name", name] : []), ...(t3 ? ["--t3", t3] : [])], env);
  const code = await until(() => child.said.match(/enter the code\s+(\S+)/)?.[1]);
  if (!code) throw new Error(`the connector showed no code: ${child.said}`);
  return { child, code, home };
}
export async function approve(browser, r, code, answer = "yes") {
  const seen = await browser.open(`${r.origin}/link`, { form: { code } });
  const done = await browser.open(`${r.origin}/link/answer`, { form: { code, answer } });
  return { seen, done };
}
/** Where a button that makes a one-time code leads. The code is in the answer's body only. */
export function onward(page) {
  const to = page.body.match(/id="onward" class="[^"]*" href="([^"]+)"/)?.[1]?.replaceAll("&amp;", "&");
  if (JSON.stringify(page.headers).includes("token")) throw new Error("a one-time code is in a header");
  return to ?? "";
}
/** Runs one of the connector's commands to its end. */
export function command(program, home, args, env = {}) {
  const child = start(program, [...args, "--home", home], env);
  return new Promise((done) => child.once("close", (code) => { children.delete(child); done({ code, said: child.said }); }));
}
export const online = (connector) => until(() => connector.child.said.match(/Online at (\S+)/)?.[1]);

/** Starts a server that works on a fresh home and never on the user's. */
export async function server(program, home, { client, settings } = {}) {
  const port = await freePort();
  fs.mkdirSync(path.join(home, "userdata"), { recursive: true });
  if (settings) fs.writeFileSync(path.join(home, "userdata", "settings.json"), JSON.stringify(settings));
  const child = start(program, ["serve", "--host", "127.0.0.1", "--port", String(port), "--base-dir", home, "--no-browser"], { T3CODE_HOME: home, BLOODCODE_HOME: home, ...(client && { T3CODE_CLIENT_DIR: client, BLOODCODE_CLIENT_DIR: client }) });
  if (!(await until(() => fetch(`http://127.0.0.1:${port}/api/auth/session`).then(() => true, () => false), 40000))) throw new Error(`the t3 server did not start: ${child.said}`);
  return { child, port, home };
}

/** Trades a one-time code for a token, through the machine's public address. */
export async function tokenOf(origin, code, address = "198.51.100.7") {
  const url = new URL(origin);
  const res = await request(url.port, {
    method: "POST", host: url.host, path: "/oauth/token", headers: { "content-type": "application/x-www-form-urlencoded", "x-forwarded-for": address },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:token-exchange", subject_token: code, subject_token_type: "urn:t3:params:oauth:token-type:environment-bootstrap", requested_token_type: "urn:ietf:params:oauth:token-type:access_token", client_label: "check" }).toString(),
  });
  if (res.status !== 200) throw new Error(`no token: ${res.status} ${res.body}`);
  return JSON.parse(res.body).access_token;
}
/** A client's socket with a server at any address, as the web client and the phone app hold it. */
export async function rpc(origin, bearer, device) {
  const url = new URL(origin);
  const ticketPath = "/api/auth/websocket-ticket/rpc";
  const headers = device ? { authorization: "DPoP " + bearer, dpop: device.proof("POST", origin + ticketPath, { token: bearer }) } : { authorization: `Bearer ${bearer}` };
  const got = await request(url.port, { method: "POST", host: url.host, path: ticketPath, headers, body: "" });
  if (got.status !== 200) throw new Error(`no ticket: ${got.status}`);
  const ticket = JSON.parse(got.body).ticket;
  const query = new URLSearchParams({ orchestrationProtocol: "2", wsTicket: ticket });
  if (device) query.set("dpop", device.proof("GET", origin + "/ws", { token: ticket }));
  const socket = new WebSocket(`${origin.replace("http", "ws")}/ws?${query}`);
  await new Promise((ok, no) => { socket.onopen = ok; socket.onerror = () => no(new Error("the socket did not open")); });
  const open = new Map();
  let ids = 0;
  const client = { closed: 0 };
  socket.onclose = () => { client.closed = Date.now(); for (const q of open.values()) q.end({ _tag: "Closed" }); };
  socket.onmessage = ({ data }) => {
    for (const m of [JSON.parse(data)].flat()) {
      const q = open.get(m.requestId);
      if (m._tag === "Chunk") { q?.each(m.values, data.length); socket.send(JSON.stringify({ _tag: "Ack", requestId: m.requestId })); } else if (m._tag === "Exit") q?.end(m.exit);
    }
  };
  client.stream = (tag, payload = {}, each = () => {}) => { const id = String(++ids); const q = { each }; q.ended = new Promise((done) => (q.end = done)); open.set(id, q); socket.send(JSON.stringify({ _tag: "Request", id, tag, payload, headers: [] })); return q; };
  client.call = (tag, payload) => client.stream(tag, payload).ended;
  client.close = () => socket.close();
  return client;
}

/** Stands in for the local `t3` server and its command: records what arrives, and answers on order. */
export async function standInServer(home) {
  const box = { home, id: `e-${crypto.randomUUID()}`, asked: [], codes: [], paths: {}, t3: path.join(home, "t3") };
  const server = http.createServer(async (req, res) => {
    // The connector asks this before it serves anyone. It is not a visitor.
    if (req.url === "/.well-known/t3/environment" && !req.headers["x-forwarded-for"]) return res.end(JSON.stringify({ environmentId: box.id }));
    const seen = { method: req.method, url: req.url, headers: req.headers, raw: req.rawHeaders, bytes: 0, hash: crypto.createHash("sha256") };
    box.asked.push(seen);
    const act = box.paths[req.url.split("?")[0]];
    if (act?.early) return act(req, res, seen);
    try { for await (const part of req) { seen.bytes += part.length; seen.hash.update(part); } } catch { return; }
    if (act) return act(req, res, seen);
    res.writeHead(200, { "content-type": "text/plain" });
    res.end("from the machine");
  });
  server.on("upgrade", (req, socket) => {
    box.asked.push({ method: req.method, url: req.url, headers: req.headers });
    const accept = crypto.createHash("sha1").update(`${req.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nupgrade: websocket\r\nconnection: Upgrade\r\nsec-websocket-accept: ${accept}\r\n\r\n`);
    socket.on("error", () => {});
    (box.socket ?? (() => {}))(socket, req);
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  box.port = server.address().port;
  cleanups.push(() => { server.closeAllConnections(); server.close(); });
  fs.mkdirSync(path.join(home, "userdata"), { recursive: true });
  fs.writeFileSync(path.join(home, "userdata", "environment-id"), `${box.id}\n`);
  const runtime = path.join(home, "userdata", "server-runtime.json");
  box.up = () => fs.writeFileSync(runtime, JSON.stringify({ version: 1, serverVersion: "0.0.1-stand-in", pid: process.pid, port: box.port, origin: `http://127.0.0.1:${box.port}` }));
  box.up();
  fs.writeFileSync(box.t3, `#!/bin/sh\necho "$@" >> "${home}/commands"\necho '{"credential":"CODE'$$'"}'\n`, { mode: 0o755 });
  return box;
}

/** One frame of a WebSocket as a server sends it, without a mask. */
export function frame(payload, opcode = 2) {
  const p = Buffer.from(payload);
  const head = p.length < 126 ? Buffer.from([0x80 | opcode, p.length]) : p.length < 65536 ? Buffer.from([0x80 | opcode, 126, p.length >> 8, p.length & 255]) : (() => { const h = Buffer.alloc(10); h[0] = 0x80 | opcode; h[1] = 127; h.writeBigUInt64BE(BigInt(p.length), 2); return h; })();
  return Buffer.concat([head, p]);
}
/** Calls `each` with every message a client sends into this socket. */
export function messages(socket, each) {
  let rest = Buffer.alloc(0);
  socket.on("data", (d) => {
    rest = Buffer.concat([rest, d]);
    while (rest.length >= 6) {
      let n = rest[1] & 127, at = 2;
      if (n === 126) { if (rest.length < 8) return; n = rest.readUInt16BE(2); at = 4; } else if (n === 127) { if (rest.length < 14) return; n = Number(rest.readBigUInt64BE(2)); at = 10; }
      if (rest.length < at + 4 + n) return;
      const mask = rest.subarray(at, at + 4), body = Buffer.from(rest.subarray(at + 4, at + 4 + n));
      for (let i = 0; i < n; i += 1) body[i] ^= mask[i & 3];
      const opcode = rest[0] & 15;
      rest = rest.subarray(at + 4 + n);
      each(body, opcode);
    }
  });
}

/** An Ed25519 key, and the relay protocol's words and signatures, written a second time. */
export function identity() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
  const sign = (role, about, more = "") => crypto.sign(null, Buffer.from(`${role}\n${about}\n${more}\n`), privateKey).toString("hex");
  return { key: publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("hex"), sign };
}
export const transcript = (...parts) => crypto.createHash("sha256").update(["t3 self-hosted relay 3", ...parts].map((p) => `${p}\n`).join("")).digest("hex");
export const word = (w) => Buffer.concat([Buffer.from([9, 0, 0, 0, 0]), Buffer.from(JSON.stringify(w))]);
export const wordOf = (m) => (m[0] === 9 ? JSON.parse(Buffer.from(m).subarray(5).toString()) : undefined);
export const nonce = () => crypto.randomBytes(32).toString("hex");

/** A Chrome without a window, with its own profile, that can reach nothing but this machine. */
export async function chrome() {
  const port = await freePort();
  const child = start("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", [
    "--headless=new", `--remote-debugging-port=${port}`, `--user-data-dir=${path.join(root, "chrome")}`, "--no-first-run", "--no-default-browser-check", "--use-mock-keychain", "--password-store=basic",
    "--disable-background-networking", "--disable-component-update", "--disable-sync", "--mute-audio", "--window-size=1280,900", "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE localhost , EXCLUDE *.localhost , EXCLUDE 127.0.0.1", "about:blank",
  ]);
  if (!(await until(() => fetch(`http://127.0.0.1:${port}/json/version`).then((r) => r.ok, () => false), 30000))) throw new Error("Chrome did not start");
  const tab = async () => {
    const info = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: "PUT" })).json();
    const socket = new WebSocket(info.webSocketDebuggerUrl);
    await new Promise((ok, no) => { socket.onopen = ok; socket.onerror = no; });
    const waiting = new Map();
    const t = { log: [], asked: [], violations: [] };
    let ids = 0;
    socket.onmessage = ({ data }) => {
      const m = JSON.parse(data);
      if (m.id) return waiting.get(m.id)?.(m);
      if (m.method === "Network.requestWillBeSent") t.asked.push(m.params.request.url);
      if (m.method === "Runtime.consoleAPICalled" || m.method === "Log.entryAdded") t.log.push(m.params.entry?.text ?? m.params.args.map((a) => a.value ?? a.description).join(" "));
    };
    t.send = (method, params = {}) => new Promise((done, no) => { const id = ++ids; waiting.set(id, (m) => (m.error ? no(new Error(`${method}: ${m.error.message}`)) : done(m.result))); socket.send(JSON.stringify({ id, method, params })); });
    t.run = async (code) => { const r = await t.send("Runtime.evaluate", { expression: code, awaitPromise: true, returnByValue: true, userGesture: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text); return r.result.value; };
    t.go = async (url) => { await t.send("Page.navigate", { url }); };
    t.text = () => t.run("document.body ? document.body.innerText : ''").catch(() => "");
    t.sees = (what, ms = 20000) => until(async () => { const x = await t.text(); return (what instanceof RegExp ? what.test(x) : x.includes(what)) && x; }, ms);
    t.click = (what) => t.run(`(() => { const all = [...document.querySelectorAll("button, a, [role=button]")].filter((e) => e.offsetParent !== null && e.innerText.trim() === ${JSON.stringify(what)}); if (!all[0]) return false; all[0].click(); return true; })()`);
    t.picture = async (file) => fs.writeFileSync(file, Buffer.from((await t.send("Page.captureScreenshot", { format: "png" })).data, "base64"));
    for (const d of ["Page", "Network", "Runtime", "Log"]) await t.send(`${d}.enable`);
    return t;
  };
  return { child, tab };
}
