// The normal operator-provisioned setup, with real browser cookies at the embedded server.
// No compatibility linking, unrecorded code grants or third-party service calls.
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Browser, check, Device, finish, onward, press, relay, request, rpc, signIn, signInService, stop, until } from "./stand.mjs";
import { connect, machineEnv, machineRequest, prepare } from "./native.mjs";
import { signInDevice } from "./notifications.mjs";

const [program, binary] = process.argv.slice(2).map((p) => path.resolve(p));
const machine = prepare(binary, "Private workstation");
const env = machineEnv([machine]);
const issuer = await signInService();
let hub = await relay(program, issuer, { env });
await machine.join(hub);
const owner = new Browser("198.51.100.21");
const dashboard = await signIn(owner, hub);
const host = new URL(machine.origin).host;
const id = host.split(".")[0];
const where = hub.origin + "/machines/" + id;
const first = await until(async () => { const p = await owner.open(hub.origin + "/"); return p.body.includes("Online</span>") && p; });
check("the dashboard offers Open and no manual linking, codes, downloads or phone pairing", dashboard.status === 200 && first &&
  first.body.includes('action="/machines/' + id + '/open"') && !/\/link"|\/window"|\/join"|\/phone"|\/programs"|t3-relay link/.test(first.body));
for (const route of ["/link", "/link/answer", "/window", "/programs", "/machines/" + id + "/phone", "/machines/" + id + "/join"]) {
  const post = await owner.open(hub.origin + route, { form: {} });
  check("disabled route returns 404 for both methods " + route, post.status === 404 && (await owner.open(hub.origin + route)).status === 404);
}
const open = async () => {
  const page = await owner.open(where + "/open", { form: {} });
  const to = onward(page);
  if (!to.startsWith(machine.origin + "/pair#token=")) throw new Error("could not open a browser session (" + page.status + ")");
  return new URL(to).hash.slice(7);
};
const redeem = (credential) => request(hub.port, { method: "POST", host, path: "/api/auth/browser-session",
  headers: { "content-type": "application/json", origin: machine.origin }, body: JSON.stringify({ credential }) });
const cookieOf = async () => {
  const response = await redeem(await open());
  const cookie = response.headers["set-cookie"]?.[0]?.split(";")[0];
  if (!cookie || response.status !== 200) throw new Error("no authenticated browser cookie (" + response.status + ")");
  return cookie;
};
const active = async (cookie) => {
  const res = await request(hub.port, { host, path: "/api/auth/session", headers: { cookie, origin: machine.origin } });
  if (res.status >= 500) return undefined;
  if (res.status === 401) return false;
  return JSON.parse(res.body).authenticated;
};
async function openSocket(cookie) {
  const result = await request(hub.port, { host, method: "POST", path: "/api/auth/websocket-ticket/rpc",
    headers: { cookie, origin: machine.origin }, body: "" });
  if (result.status !== 200) throw new Error("could not obtain a socket ticket");
  const ws = new WebSocket(machine.origin.replace("http", "ws") + "/ws?orchestrationProtocol=2&wsTicket=" + encodeURIComponent(JSON.parse(result.body).ticket));
  await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = () => no(new Error("ticket was refused")); });
  return ws;
}

const cookie = await cookieOf();
const socket = await openSocket(cookie);
const unused = await open();
check("a dashboard browser opens a session on the embedded machine", await active(cookie));
const devicesPage = await owner.open(hub.origin + "/devices");
const logout = dashboard.body.match(/<form method="post" action="(\/signout)">/)?.[1];
check("dashboard sign-out forms preserve the same-origin POST header", logout === "/signout" &&
  [dashboard, first, devicesPage].every((p) => p.headers["referrer-policy"] === "same-origin"));
const signout = hub.origin + "/signout";
check("a form with a null or sibling origin cannot sign out this browser",
  (await owner.open(signout, { form: {}, from: "null" })).status === 403 &&
  (await owner.open(signout, { form: {}, from: machine.origin })).status === 403 && await active(cookie));
const signedOut = await owner.open(signout, { form: {}, follow: false });
check("the dashboard form submits without client-side scripting", signedOut.status === 303 && !owner.cookies(hub.domain));
check("dashboard sign-out ends both the socket and the session cookie",
  await until(() => socket.readyState === WebSocket.CLOSED, 3000) && await until(async () => await active(cookie) === false));
check("even an unused browser grant expires with the browser", (await redeem(unused)).status === 401);

await signIn(owner, hub);
const next = await cookieOf();
const connected = await openSocket(next);
const mobile = await signInDevice(new Device(hub, "Phone"), owner);
const [box] = (await mobile.ask("GET", "/machines")).json.machines;
await connect(mobile, box);
await stop(hub.child);
issuer.owner = "new-owner";
hub = await relay(program, issuer, { env, port: hub.port, data: hub.data });
check("rotating the Railway owner ends the previous browser and native sessions",
  (await owner.open(hub.origin + "/")).status === 401 && (await mobile.renew()).status === 401);
check("the old Railway account can no longer log in", (await signIn(owner, hub)).status === 403);
issuer.person = issuer.owner;
check("the new account can sign in", (await signIn(owner, hub)).status === 200);
check("an open browser session cannot survive an owner change at its machine",
  connected.readyState === WebSocket.CLOSED && await until(async () => await active(next) === false));
const final = await cookieOf();
const stale = await signInDevice(new Device(hub, "Stale"), owner);
await connect(stale, box);
await stop(hub.child);
const db = new DatabaseSync(path.join(hub.data, "relay.db"));
db.exec("UPDATE devices SET seen_ms = 1; UPDATE sessions SET made_ms = 1");
// Only this temporary relay has the constraint. Two devices below can conflict on name
// to force a deterministic insert failure without altering any production code.
db.exec("CREATE UNIQUE INDEX distinct_names ON devices(name)");
db.close();
hub = await relay(program, issuer, { env, port: hub.port, data: hub.data });
check("the first renewal after a restart already enforces the inactivity limit", (await stale.renew()).status === 401);
check("startup retires expired browsers and their machine access", (await owner.open(hub.origin + "/")).status === 401 &&
  await until(async () => await active(final) === false));

// The failed insert must preserve the previous device, its machine grants and the authorization code.
const phone = await signInDevice(new Device(hub, "Phone"), owner);
const other = await signInDevice(new Device(hub, "Occupied"), owner);
const token = await connect(phone, box);
const appSocket = await rpc(box.url, token, phone);
const appActive = async () => (await machineRequest(phone, box.url, "/api/auth/session", { token })).json?.authenticated === true;
check("the original key and machine grant work before replacement", !appSocket.closed && await appActive());
phone.name = "Occupied";
const { to } = await press(owner, await owner.open(phone.opens()), hub);
const code = new URL(to).searchParams.get("code");
const denied = await phone.enter(code);
check("a failed replacement insert returns a retryable error and no token",
  denied.status === 503 && denied.json?.error === "not_saved" && !denied.json?.access_token);
check("the prior app, active socket and machine credential survive the failed insertion",
  (await phone.renew()).status === 200 && !appSocket.closed && await appActive());
check("removing the conflicting device permits a retry", (await other.ask("POST", "/sign-out")).status === 204);
const retried = await phone.enter(code);
check("the same authorization succeeds exactly once with a fresh proof",
  retried.status === 200 && retried.json?.access_token && (await phone.enter(code)).status === 400);
check("only a committed replacement retires the previous app and closes its socket",
  (await phone.renew()).status === 401 && await until(() => appSocket.closed));
if (retried.json?.access_token) {
  phone.token = retried.json.access_token;
  check("the new device can obtain a fresh machine grant after revocation", await until(async () =>
    (await phone.ask("GET", "/machines")).json?.machines?.some((m) => m.online)) && !await appActive() && Boolean(await connect(phone, box)));
}
await finish();
