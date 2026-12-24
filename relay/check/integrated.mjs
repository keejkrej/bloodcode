// Four real Bloodcode servers, each in its own home, and one relay using a signed local OIDC issuer.
// usage: node relay/check/integrated.mjs T3_RELAY BLOODCODE
import fs from "node:fs";
import path from "node:path";
import { Browser, check, Device, finish, relay, rpc, signInService, stop, until } from "./stand.mjs";
import { feed, signInDevice } from "./notifications.mjs";
import { connect, exchange, grant, machineEnv, machineRequest, prepare } from "./native.mjs";

const [program, binary] = process.argv.slice(2).map((p) => path.resolve(p));
const servers = ["Study", "Lab", "Office", "Build"].map((n) => prepare(binary, n));
const env = machineEnv(servers);
const issuer = await signInService();
let hub = await relay(program, issuer, { env });
const browser = new Browser("198.51.100.40");
const phone = await signInDevice(new Device(hub, "Phone"), browser);
const watcher = await feed(phone);
const list = async (device) => (await device.ask("GET", "/machines")).json?.machines;
const stateOf = async (device, machine, token) => (await machineRequest(device, machine.url, "/api/auth/session", { token })).json?.authenticated === true;
check("one mobile sign-in lists four machines before setup", issuer.tokens === 1 && (await list(phone))?.length === 4);
for (const s of servers) await s.join(hub);
const machines = await until(async () => { const m = await list(phone); return m?.length === 4 && m.every((x) => x.online && x.environmentId) && m; });
if (!machines) throw new Error("servers did not become reachable");
check("the app's feed and list agree on four independently authenticated servers",
  new Set(machines.map((m) => m.environmentId)).size === 4 && servers.every((s) => machines.some((m) => m.name === s.name && m.url === s.origin)) &&
  await until(() => watcher.frames.at(-1)?.machines?.every((m) => m.online && m.environmentId)));
const desktop = await signInDevice(new Device(hub, "Desktop"), browser, "http://127.0.0.1:4141/back");
const code = await grant(phone, machines[0]);
check("a grant is bound to the device key and to one machine", (await exchange(desktop, machines[0].url, code)).status === 401 &&
  (await exchange(phone, machines[1].url, code)).status === 401);
const first = await exchange(phone, machines[0].url, code);
if (first.json?.token_type !== "DPoP" || !first.json?.access_token) throw new Error("the correct exchange failed (" + first.status + ")");
check("the real server consumes the grant once", (await exchange(phone, machines[0].url, code)).status === 401);
const tokens = [first.json.access_token, ...await Promise.all(machines.slice(1).map((m) => connect(phone, m)))];
const sessions = await Promise.all(machines.map((m, i) => stateOf(phone, m, tokens[i])));
check("one device can use every machine with no extra browser visit", sessions.every(Boolean) && issuer.tokens === 2);
check("a second device cannot use the first device's machine token", !(await stateOf(desktop, machines[0], tokens[0])));
const keep = await connect(desktop, machines[0]);
const renewed = await phone.renew();
check("the app renews at its own relay without another login", renewed.json?.token_type === "DPoP" && issuer.tokens === 2);
phone.token = renewed.json.access_token;
const rpcClients = await Promise.all(machines.map((m, i) => rpc(m.url, tokens[i], phone)));
check("all four authenticated sockets answer RPC", (await Promise.all(rpcClients.map((c) => c.call("server.getConfig")))).every((reply) => reply._tag === "Success"));
const sleeping = servers.find((s) => s.origin === machines[1].url);
await stop(sleeping.child);
check("stopping one server leaves three live and retains the offline identity", await until(async () => {
  const rows = await list(phone);
  return rows?.filter((m) => m.online).length === 3 && rows.some((m) => !m.online && m.environmentId === machines[1].environmentId);
}));
const unused = await grant(phone, machines[0]);
check("a native sign-out closes the feed and all active sockets", (await phone.ask("POST", "/sign-out")).status === 204 &&
  await until(() => watcher.closed && rpcClients.every((c) => c.closed), 3500));
const whenOnline = (m) => until(async () => (await list(desktop))?.find((x) => x.id === m.id && x.online), 30000);
if (!await whenOnline(machines[0])) throw new Error("revocation never completed");
check("the signed-out device loses tokens, renewal and an unused machine grant",
  !(await stateOf(phone, machines[0], tokens[0])) && (await phone.renew()).status === 401 && (await exchange(phone, machines[0].url, unused)).status === 401);
check("another device can reconnect using its existing token", await stateOf(desktop, machines[0], keep));
await stop(hub.child, "SIGKILL");
hub = await relay(program, issuer, { env, port: hub.port, data: hub.data });
await sleeping.boot();
check("a relay restart preserves only active device sessions", (await list(desktop))?.length === 4 && (await phone.renew()).status === 401);
if (!await whenOnline(machines[1]) || !await whenOnline(machines[0])) throw new Error("missing restart/reconnect");
check("the returning machine applied the pending revocation before coming online", !(await stateOf(phone, machines[1], tokens[1])) &&
  await stateOf(desktop, machines[0], keep) && issuer.tokens === 2);
const after = await connect(desktop, machines[1]);
check("the remaining device can open the returned server", await stateOf(desktop, machines[1], after));
check("the T3 homes stayed empty", servers.every((s) => fs.readdirSync(s.env.T3CODE_HOME).length === 0));
check("process logs contain no granted credential", [hub.child, ...servers.map((s) => s.child)].every((p) =>
  [phone.token, desktop.token, ...tokens, keep, after, code, unused, issuer.secret].every((v) => !p.said.includes(v))));
await finish();
