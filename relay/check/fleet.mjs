// Trusted Open all assets, dashboard cookie and key-bound sessions at real isolated servers.
// Optional third argument is a release directory containing the real fleet.bundle.
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { packFleet, verifyFleet } from "../fleet.mjs";
import { fixture } from "./fleet-assets.mjs";
import { machineEnv, prepare } from "./native.mjs";
import { Browser, check, Device, finish, nonce, relay, request, root, signIn, signInService, start, stop, until } from "./stand.mjs";

const [program, binary, release] = process.argv.slice(2).map((p) => path.resolve(p));
const folder = path.join(root, "assets");
fs.mkdirSync(folder);
const client = path.join(root, "client");
if (!release) fixture(client);
const bytes = release ? fs.readFileSync(path.join(release, "fleet.bundle")) : packFleet(client);
verifyFleet(bytes);
const bundle = path.join(folder, "fleet.bundle");
const index = bytes.indexOf(10, "BLOODCODE-FLEET/1\n".length);
const manifest = JSON.parse(bytes.subarray("BLOODCODE-FLEET/1\n".length, index));
const issuer = await signInService();
const machines = ["Office", "Build", "Studio", "Test"].map((n) => prepare(binary, n));
const env = { ...machineEnv(machines), RELAY_FLEET_DIR: folder };
const broken = Buffer.from(bytes);
broken[broken.length - 1] ^= 1;
fs.writeFileSync(bundle, broken);
fs.mkdirSync(path.join(root, "invalid"));
const invalid = start(program, ["serve"], {
  ...env, PORT: "0", RELAY_DATA: path.join(root, "invalid"), RELAY_DOMAIN: "connect.localhost",
  RELAY_SIGNIN_URL: issuer.url, RELAY_SIGNIN_ID: issuer.id, RELAY_SIGNIN_SECRET: issuer.secret, RELAY_OWNER: issuer.owner, RELAY_SESSION_SECRET: nonce(),
});
check("a corrupt Open all client prevents startup", await until(() => invalid.exitCode !== null, 3000) && invalid.exitCode !== 0 &&
  invalid.said.includes("RELAY_FLEET_DIR"));
await stop(invalid);
fs.writeFileSync(bundle, bytes);
let hub = await relay(program, issuer, { env });
const base = hub.origin + "/-relay/fleet/";
const owner = new Browser("198.51.100.12"), other = new Browser("198.51.100.13");
const web = new Device(hub, "Web"), thief = new Device(hub, "Other key");
const api = { "x-bloodcode-fleet": "1", "sec-fetch-site": "same-origin" };
const roster = async (browser) => {
  const page = await browser.open(base + "machines", { headers: api });
  if (page.status !== 200) throw new Error("failed to retrieve roster " + page.status);
  return JSON.parse(page.body);
};
const bookmark = await owner.open(base);
check("a signed-out bookmark offers Railway login, keeping modules and roster private",
  bookmark.status === 401 && bookmark.body.includes("Login with Railway") && (await owner.open(base + manifest.at(-1).file)).status === 401 &&
  (await owner.open(base + "machines", { headers: api })).status === 401);
const started = Date.now();
const dashboard = await signIn(owner, hub);
check("the owner sees Open all, per-machine Open and no linking controls", dashboard.status === 200 &&
  dashboard.body.includes('href="/-relay/fleet/"') && dashboard.body.includes('/open"') && !dashboard.body.includes('action="/link"'));
const page = await owner.open(base);
const first = await roster(owner);
const csp = page.headers["content-security-policy"] ?? "";
const lifetime = 30 * 24 * 60 * 60 * 1000;
check("the browser receives its fixed session expiry in Unix milliseconds",
  Number.isSafeInteger(first.sessionExpiresAt) && first.sessionExpiresAt >= started + lifetime && first.sessionExpiresAt <= Date.now() + lifetime);
check("the trusted page only loads local scripts, styles and the listed machine connections", page.status === 200 &&
  csp.includes("script-src 'self' 'wasm-unsafe-eval'") && csp.includes("frame-ancestors 'none'") && csp.includes("worker-src 'none'") &&
  !csp.includes("*") && !csp.includes("unsafe-inline") && first.machines.every((m) => csp.includes(m.url)) &&
  page.headers["cache-control"] === "no-store" && !page.body.includes(first.csrf));
check("the roster is private even from a sibling machine origin", (await owner.open(base + "machines")).status === 403 &&
  (await owner.open(base + "machines", { headers: { ...api, origin: first.machines[0].url } })).status === 403 &&
  (await owner.open(base + "machines", { headers: { ...api, "sec-fetch-site": "same-site" } })).status === 403);
check("no path, worker, query or machine can substitute another asset", (await owner.open(base + "assets/private.js")).status === 404 &&
  (await owner.open(base + "machines?key=ignored", { headers: api })).status === 404 &&
  (await owner.open(base + manifest.at(-1).file, { headers: { "service-worker": "script" } })).status === 404 &&
  (await owner.open(first.machines[0].url + "/-relay/fleet/")).status === 404);
// Replacing the disk file after startup must not replace any in-memory module.
fs.writeFileSync(bundle, broken);
const fetchAsset = (file) => new Promise((ok, no) => {
  const req = http.get({ host: "127.0.0.1", port: hub.port, path: "/-relay/fleet/" + file,
    headers: { host: hub.domain, cookie: owner.cookies(hub.domain) } }, (res) => {
    const parts = [];
    res.on("data", (part) => parts.push(part));
    res.on("end", () => ok({ status: res.statusCode, headers: res.headers, bytes: Buffer.concat(parts) }));
    res.on("error", no);
  });
  req.on("error", no);
});
let verified = true;
for (const item of manifest) {
  const asset = await fetchAsset(item.file);
  const mime = item.file.endsWith(".wasm") ? "application/wasm" : item.file.endsWith(".js") ? "text/javascript" : item.file.endsWith(".css") ? "text/css" :
    item.file.endsWith(".svg") ? "image/svg+xml" : "text/html";
  verified &&= asset.status === 200 && asset.headers["content-type"]?.startsWith(mime) && asset.headers["cache-control"] === "no-store" &&
    crypto.createHash("sha256").update(asset.bytes).digest("hex") === item.digest;
}
check("all twelve verified assets stream intact after the backing file changes", verified && manifest.length === 12);
fs.writeFileSync(bundle, bytes);

const post = (browser, path, csrf, form = {}, headers = {}) => browser.open(base + path, { form, headers: {
  ...api, ...(csrf ? { "x-bloodcode-csrf": csrf } : {}), ...headers,
} });
const route = (m) => "machines/" + m.id + "/connect";
const target = route(first.machines[0]);
const form = { dpop_jkt: web.jkt };
check("an offline machine is listed without an authorization", first.machines.length === 4 && first.machines.every((m) => !m.online) &&
  (await post(owner, target, first.csrf, form)).status === 409);
check("all grants and logout check browser origin and anti-forgery headers",
  (await post(owner, target, "", form)).status === 403 && (await post(owner, target, first.csrf, form, { origin: first.machines[0].url })).status === 403 &&
  (await post(owner, target, first.csrf, form, { "x-bloodcode-fleet": "0" })).status === 403 &&
  (await post(owner, target, first.csrf, form, { "content-type": "application/json" })).status === 415 &&
  (await post(owner, "sign-out", nonce())).status === 403);
check("a browser grant always requires a canonical key thumbprint", (await post(owner, target, first.csrf)).status === 400 &&
  (await post(owner, target, first.csrf, { dpop_jkt: "arbitrary" })).status === 400);
for (const m of machines) await m.join(hub);
const online = async (who) => until(async () => { const r = await roster(who); return r.machines.length === 4 && r.machines.every((m) => m.online && m.environmentId) && r; });
const list = await online(owner);
if (!list) throw new Error("missing machine");
check("refreshing the roster cannot extend the session", list.sessionExpiresAt === first.sessionExpiresAt);
const machineRequest = async (m, route, { device = web, form, token, method = form ? "POST" : "GET", headers = {} } = {}) => {
  const u = new URL(m.url);
  if (!u.host.endsWith("." + hub.domain)) throw new Error("machine outside the test relay");
  return request(hub.port, { host: u.host, path: route, method, headers: {
    origin: hub.origin, "x-forwarded-for": owner.address, ...(token && { authorization: "DPoP " + token }),
    ...(form && { "content-type": "application/x-www-form-urlencoded" }), ...(method !== "OPTIONS" && { dpop: device.proof(method, m.url + route, { token }) }), ...headers,
  }, body: form && new URLSearchParams(form).toString() });
};
const exchange = (m, code, device) => machineRequest(m, "/oauth/token", { device, form: {
  grant_type: "urn:ietf:params:oauth:grant-type:token-exchange", subject_token: code,
  subject_token_type: "urn:t3:params:oauth:token-type:environment-bootstrap", requested_token_type: "urn:ietf:params:oauth:token-type:access_token",
  client_label: "Dashboard", client_device_type: "desktop",
} });
const grant = async (m, who = owner, csrf = list.csrf) => {
  const response = await post(who, route(m), csrf, form);
  if (response.status !== 200) throw new Error("grant status " + response.status);
  const g = JSON.parse(response.body);
  if (g.url !== m.url || g.environmentId !== m.environmentId || !g.code || !Number.isFinite(Date.parse(g.expiresAt))) throw new Error("grant identity");
  return g.code;
};
const [one, two] = list.machines;
const preflight = (origin) => machineRequest(one, "/oauth/token", { method: "OPTIONS", headers: {
  origin, "access-control-request-method": "POST", "access-control-request-headers": "content-type,dpop",
} });
const valid = await preflight(hub.origin), denied = await preflight(two.url);
check("only the dashboard can preflight a different machine", valid.status === 204 && valid.headers["access-control-allow-origin"] === hub.origin &&
  !valid.headers["access-control-allow-credentials"] && denied.status >= 400 && !denied.headers["access-control-allow-origin"]);
const code = await grant(one);
check("machine credentials are bound to one machine and browser key", (await exchange(one, code, thief)).status === 401 &&
  (await exchange(two, code, web)).status === 401);
const getToken = async (m, c) => {
  const result = await exchange(m, c, web);
  if (result.status !== 200 || result.headers["access-control-allow-origin"] !== hub.origin) throw new Error("exchange status " + result.status);
  const token = JSON.parse(result.body);
  if (token.token_type !== "DPoP" || !token.access_token) throw new Error("unbound exchange");
  return token.access_token;
};
const tokens = [await getToken(one, code), ...await Promise.all(list.machines.slice(1).map(async (m) => getToken(m, await grant(m))))];
const active = async (m, token) => {
  const answer = await machineRequest(m, "/api/auth/session", { token });
  if (answer.status >= 500) return undefined;
  return answer.status === 200 && JSON.parse(answer.body).authenticated === true;
};
check("one dashboard login reaches four machines without another browser visit", issuer.tokens === 1 &&
  (await Promise.all(list.machines.map((m, i) => active(m, tokens[i])))).every(Boolean) && (await exchange(one, code, web)).status === 401);

const privateValues = [code, first.csrf, issuer.secret, ...tokens];
async function openSocket(m, token) {
  const q = await machineRequest(m, "/api/auth/websocket-ticket/rpc", { token, form: {} });
  if (q.status !== 200) throw new Error("socket ticket status " + q.status);
  const ticket = JSON.parse(q.body).ticket;
  const proof = web.proof("GET", m.url + "/ws", { token: ticket });
  privateValues.push(ticket, proof);
  const offer = "bloodcode.rpc.v1, ticket." + Buffer.from(ticket).toString("base64url") + ", dpop." + proof;
  return new Promise((ok, no) => {
    const key = crypto.randomBytes(16).toString("base64");
    const req = http.get({ host: "127.0.0.1", port: hub.port, path: "/ws?orchestrationProtocol=2", headers: {
      host: new URL(m.url).host, origin: hub.origin, connection: "Upgrade", upgrade: "websocket", "sec-websocket-key": key,
      "sec-websocket-version": "13", "sec-websocket-protocol": offer,
    } });
    req.on("error", no);
    req.once("response", (r) => { r.resume(); no(new Error("upgrade status " + r.statusCode)); });
    req.once("upgrade", (response, socket) => {
      const expected = crypto.createHash("sha1").update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
      if (response.headers["sec-websocket-protocol"] !== "bloodcode.rpc.v1" || response.headers["sec-websocket-accept"] !== expected ||
          JSON.stringify(response.headers).includes(proof)) { socket.destroy(); no(new Error("unsafe upgrade")); return; }
      socket.on("error", () => {});
      socket.resume();
      ok(socket);
    });
  });
}
const sockets = await Promise.all(list.machines.map((m, i) => openSocket(m, tokens[i])));
check("four socket upgrades return only the selected protocol without tickets or proofs", sockets.every((s) => !s.destroyed));
const unused = await grant(two);
privateValues.push(unused);
await signIn(other, hub);
const second = await roster(other);
check("the second session has its own expiration and anti-forgery value", second.sessionExpiresAt > first.sessionExpiresAt && second.csrf !== list.csrf && (await post(other, target, list.csrf, form)).status === 403);
const keep = await getToken(one, await grant(one, other, second.csrf));
const signedOut = await post(owner, "sign-out", list.csrf);
check("logout clears the browser and closes all four sockets", signedOut.status === 204 && !owner.cookies(hub.domain) &&
  await until(() => sockets.every((s) => s.destroyed), 4000) && (await owner.open(base + "machines", { headers: api })).status === 401);
if (!await online(other)) throw new Error("missing revocation confirmation");
check("logout retires all of its grants, including unused grants, and preserves a second browser",
  (await Promise.all(list.machines.map((m, i) => active(m, tokens[i])))).every((ok) => ok === false) &&
  (await exchange(two, unused, web)).status === 401 && await active(one, keep));
check("the relay and servers log no grants, tickets, proofs or secrets",
  [hub.child, ...machines.map((m) => m.child)].every((p) => [...privateValues, keep].every((v) => !p.said.includes(v))));
await stop(hub.child);
issuer.owner = "new-owner";
hub = await relay(program, issuer, { env, port: hub.port, data: hub.data });
check("changing the owner rejects the previous dashboard session", (await other.open(base + "machines", { headers: api })).status === 401);
issuer.person = issuer.owner;
await signIn(other, hub);
check("a new owner cannot use the prior browser's machine authorization", await online(other) && await active(one, keep) === false);
await finish();
