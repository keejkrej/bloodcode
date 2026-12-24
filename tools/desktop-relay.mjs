// Usage: node tools/desktop-relay.mjs PROBE BLOODCODE RELAY [SYNTHETIC_LONG_FIXTURE]
// Real desktop client, hub and embedded connectors. Only the Railway issuer and OS
// Keychain are stand-ins. All listeners and the test DNS provider stay on loopback.
import fs from "node:fs";
import { createHash, createHmac, randomBytes } from "node:crypto";
import net from "node:net";
import path from "node:path";
import { once } from "node:events";
import { fleet, largeFile } from "./fleet-machines.mjs";
import { Browser, check, finish, freePort, press, relay, root, signInService, start, stop, until } from "../relay/check/stand.mjs";

const [probe, server, hub, fixture] = process.argv.slice(2).map((name) => fs.realpathSync(name));
if (!probe || !server || !hub) throw new Error("Usage: node tools/desktop-relay.mjs PROBE BLOODCODE RELAY [SYNTHETIC_LONG_FIXTURE]");
const { certificate, homeOf, proxy } = fleet(root);
const ca = certificate("root");
const leaf = certificate("relay", "DNS:connect.localhost,DNS:*.connect.localhost", ca);
const front = await freePort();
const domain = "connect.localhost:" + front;
const origin = "https://" + domain;
// Deliberately give all four servers the same label. The dashboard owns their names.
const serverLabel = "Same computer";
const envFor = (name) => ({
  HOME: fs.mkdtempSync(path.join(root, "user-")), BLOODCODE_HOME: homeOf(name, { environmentName: serverLabel }),
  T3CODE_HOME: fs.mkdtempSync(path.join(root, "reference-")), T3CODE_RELAY_URL: "https://localhost:1",
  BLOODCODE_RELAY_CA: ca.pem,
});

async function completed(child, label) {
  const over = await until(() => child.exitCode !== null || child.signalCode, 60000);
  if (!over || child.exitCode !== 0) {
    const step = child.said.match(/gave up on ([a-z-]+)\b/)?.[1];
    throw new Error(label + " failed" + (step ? " during " + step : ""));
  }
  return child.said;
}
async function control(env, ...args) {
  const cmd = start(server, ["relay", ...args, "--json"], env);
  return JSON.parse(await completed(cmd, "relay " + args[0]));
}
const machines = [];
let transfer;
const hash = (file) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
for (const name of ["Office", "Workshop", "Studio", "Lab"]) {
  const env = envFor(name);
  if (fixture && name === "Office") {
    const { copyLongHome, threadId } = await import("./long-home.mjs");
    const setup = copyLongHome(fs.mkdtempSync(path.join(root, "long-")), fixture);
    Object.assign(env, setup.extra, { BLOODCODE_HOME: setup.home });
    fs.writeFileSync(path.join(setup.home, "userdata/settings.json"), JSON.stringify({ ...setup.settings, environmentName: serverLabel }), { mode: 0o600 });
    const file = largeFile(setup.repo), to = path.join(root, "through-relay.dmg");
    transfer = { file, to, digest: hash(file), steps: [`thread:${threadId}`, "shown", `download:${file} ${to}`, "downloaded"] };
  }
  const { key } = await control(env, "prepare");
  machines.push({ name, key, env });
}
const railway = await signInService();
const testSecret = randomBytes(32).toString("hex");
const registered = machines.map(({ key, name }) => ({ key, name }));
const r = await relay(hub, railway, { env: {
  RELAY_DOMAIN: domain, RELAY_TEST_TLS: "yes", RELAY_TEST_LINK: "", RELAY_MACHINES: JSON.stringify(registered),
  RELAY_SESSION_SECRET: testSecret,
} });
const edge = await proxy("127.0.0.1", 0, r.port, leaf);
// The browser fixture speaks HTTP to the listener. Both native clients use TLS.
const door = net.createServer((a) => {
  a.on("error", () => a.destroy());
  a.once("data", (chunk) => {
    const b = net.connect(chunk[0] === 22 ? edge.server.address().port : r.port, "127.0.0.1");
    b.on("error", () => b.destroy());
    a.on("close", () => b.destroy());
    // Let pipe finish any queued encrypted bytes after a clean upstream EOF.
    b.on("close", () => { if (!b.readableEnded) a.destroy(); });
    b.write(chunk);
    a.pipe(b).pipe(a);
  });
}).listen(front, "127.0.0.1");
await once(door, "listening");

for (const machine of machines) {
  const { env, name } = machine;
  const child = start(server, ["serve", "--port", "0", "--host", "127.0.0.1", "--no-browser"], env);
  const runtime = path.join(env.BLOODCODE_HOME, "userdata/server-runtime.json");
  if (!(await until(() => fs.existsSync(runtime) && JSON.parse(fs.readFileSync(runtime)).pid === child.pid, 30000))) {
    throw new Error("Loopback server failed to start");
  }
  const link = await control(env, "join", origin, "--name", name);
  machine.label = new URL(link.url).hostname.split(".")[0];
  if (!check(name + " joins its own HTTPS subdomain", link.state === "online" && new URL(link.url).host.endsWith("." + domain))) {
    throw new Error("Could not register machine");
  }
}
const desktop = envFor("desktop");
const store = fs.mkdtempSync(path.join(root, "keychain-"));
const data = path.join(desktop.BLOODCODE_HOME, "userdata");
const vault = () => fs.readdirSync(store).filter((k) => k.startsWith("item-") && fs.statSync(path.join(store, k)).size);
const launch = async (steps, env = desktop, keychain = store) => start(probe,
  [server, env.BLOODCODE_HOME, String(await freePort()), "is:online", ...steps],
  { ...env, RELAY: origin, RELAY_TEST_LOCAL: "yes", ROOT_PEM: ca.pem, KEYCHAIN: keychain, BLOODCODE_DEVICE_NAME: "Desktop Check" });
async function localSessions(env) {
  const rows = JSON.parse(await completed(start(server, ["auth", "session", "list", "--json"], env), "count local sessions"));
  return (rows.sessions ?? rows).map((s) => s.sessionId);
}
const online = ["signed-in", "count:" + (machines.length + 1), ...machines.flatMap((_, i) => ["on:" + (i + 1), "is:online"]), "machines", "account"];
const browser = new Browser();
async function authorize(child, checkAmbiguous = false) {
  const url = await until(() => child.said.match(/  page (https:\/\/[^\s]+)/)?.[1], 30000);
  if (!url || new URL(url).origin !== origin) throw new Error("No authorization URL for this relay");
  const { to } = await press(browser, await browser.open(url), { origin });
  const back = new URL(url).searchParams.get("redirect_uri");
  if (!/^http:\/\/127\.0\.0\.1:\d+\/back$/.test(back) || !to.startsWith(back + "?")) throw new Error("Unexpected callback address");
  if (checkAmbiguous) {
    for (const extra of ["state=other", "%63ode=another", "error=access_denied"]) {
      const refused = await fetch(to + "&" + extra, { redirect: "error", signal: AbortSignal.timeout(5000) });
      await refused.text();
      check("the desktop rejects a crossed or repeated " + decodeURIComponent(extra.split("=")[0]) + " in a browser callback", refused.status === 404);
    }
  }
  const callback = await fetch(to, { redirect: "error", signal: AbortSignal.timeout(20000) });
  return callback.ok && (await callback.text()).includes("You are signed in");
}
const begin = ["count:1", "sign-in:", "page"];
const first = await launch([...begin, ...online, ...(transfer?.steps ?? [])]);
check("the app accepts the signed Railway sign-in", await authorize(first, true));
const output = await completed(first, "desktop login");
if (transfer) {
  const { file, to, digest } = transfer;
  const bytes = fs.existsSync(to) ? fs.statSync(to).size : 0;
  const unchanged = hash(file) === digest;
  const progress = output.match(/^  download .*? (\d+ of \d+ done=\w+)/m)?.[1];
  check("the TLS relay delivers the entire 60 MiB file from a synthetic thread",
    unchanged && bytes === 60 * 1024 * 1024 && hash(to) === digest, { unchanged, bytes, progress });
}
const active = output.split("\n").filter((line) => /\.connect\.localhost:\d+ Reach\.Computer encrypted ACTIVE/.test(line));
check("one login opens four remote machines under their registered names", railway.tokens === 1 && machines.every(({ name }) => active.some((line) => line.includes(" " + name + " ["))));
check("only the Keychain holds the relay and four machine sessions", vault().length === 5 && !fs.existsSync(path.join(data, "native-client-sessions")));
const gone = () => vault().length === 0 && !JSON.parse(fs.readFileSync(path.join(data, "native-client-machines.json"))).machines.length;
const again = await launch([...online, "signed-out", "count:1", "account", "wait:500"]);
if (!await until(() => again.said.includes("> signed-out"), 30000)) throw new Error("Desktop did not restore all machines");
check("a restart needs no new login", railway.tokens === 1);
await browser.open(origin + "/signin");
const logins = railway.tokens;
const office = machines[0].label;
const renamed = await browser.open(origin + "/machines/" + office + "/rename", { form: { title: "Lounge" }, headers: { "hx-request": "true" } });
check("a live dashboard rename reaches only its intended machine", renamed.body.includes("Lounge") && await until(() => {
  const rows = JSON.parse(fs.readFileSync(path.join(data, "native-client-machines.json"))).machines;
  return rows.length === machines.length && machines.every(({ label, name }) =>
    rows.some((row) => row.relayed === "https://" + label + "." + domain && row.name === (label === office ? "Lounge" : name)));
}, 15000));
const devices = (await browser.open(origin + "/devices")).body;
const deviceId = devices.match(/<h2>Desktop Check<\/h2>[\s\S]*?name="id" value="([^"]+)"/)?.[1];
if (!deviceId) throw new Error("Desktop not registered in dashboard");
const prior = await Promise.all(machines.map(({ env }) => localSessions(env)));
await browser.open(origin + "/devices/signout", { form: { id: deviceId } });
const signedOut = await completed(again, "dashboard revocation");
check("dashboard revocation removes the complete machine list and all credentials", gone() && signedOut.includes("You were signed out"));
const none = await until(async () => {
  const left = await Promise.all(machines.map(({ env }) => localSessions(env)));
  return left.every((sessions, i) => prior[i].length > 0 && !sessions.some((id) => prior[i].includes(id)));
});
check("the four servers revoke their sessions", none);
const restart = async () => completed(await launch(["count:1", "signed-out", "error-free"]), "signed-out restart");
await restart();
check("a revoked device stays signed out across restart", railway.tokens === logins && gone());
const registeredDesktop = async () => (await browser.open(origin + "/devices")).body.includes("<h2>Desktop Check</h2>");
const fresh = await launch([...begin, ...online]);
if (!await authorize(fresh)) throw new Error("Fresh account sign-in failed");
await completed(fresh, "fresh sign-in");
check("the relay records the new desktop device", await registeredDesktop());
const sessions = await Promise.all(machines.map(({ env }) => localSessions(env)));
// Issue an already expired token for this test device with the fixture's own signing key.
// The cached expiry stays ahead, as it would be on a computer with a slow clock. The
// client's normal startup refresh cannot mask whether sign-out itself renews the token.
const item = path.join(store, "item-relay-account");
const login = JSON.parse(fs.readFileSync(item));
const [id] = login.token.split(".");
const ends = Math.floor(Date.now() / 1000) - 60;
const key = createHash("sha256").update("app tokens " + testSecret).digest();
const seal = createHmac("sha256", key).update(id + " " + ends).digest("hex");
login.token = [id, ends, seal].join(".");
fs.writeFileSync(item, JSON.stringify(login));
// No wait after the command. Closing must drain this one revocation.
await completed(await launch(["no-relay", "sign-out"]), "immediate quit after local sign-out");
check("sign-out of an expired device reaches the relay before quit", !await registeredDesktop());
check("local sign-out revokes all four machine sessions", await until(async () => {
  const left = await Promise.all(machines.map(({ env }) => localSessions(env)));
  return left.every((rows, i) => sessions[i].length > 0 && !rows.some((id) => sessions[i].includes(id)));
}));
await restart();
check("local sign-out also survives a restart", gone());

// Hold the mock vault write across sign-out as if macOS were waiting for a user response.
const hold = path.join(store, "hold-write");
fs.writeFileSync(hold, "yes");
const delayed = await launch([...begin, "signed-in", "sign-out", "wait:105", "signed-out", "count:1", "wait:500"]);
if (!await authorize(delayed)) throw new Error("Delayed sign-in failed");
if (!await until(() => fs.existsSync(path.join(store, "writing")) && delayed.said.includes("> wait:105"), 5000)) throw new Error("No delayed vault write");
fs.unlinkSync(hold);
await completed(delayed, "delayed sign-out");
await restart();
check("sign-out during a delayed vault write clears the relay and local account", gone() && !await registeredDesktop());
check("repeated desktop bootstrap leaves one active session and no token file",
  (await localSessions(desktop)).length === 1 && !fs.existsSync(path.join(data, "native-client-session")));

// An independently running server must be able to outlive and reuse a desktop attach.
const cli = envFor("cli");
const attachedStore = fs.mkdtempSync(path.join(root, "attached-keychain-"));
const detached = start(server, ["serve", "--port", "0", "--host", "127.0.0.1", "--no-browser"], cli);
const ready = path.join(cli.BLOODCODE_HOME, "userdata/server-runtime.json");
if (!await until(() => fs.existsSync(ready) && JSON.parse(fs.readFileSync(ready)).pid === detached.pid, 30000)) throw new Error("CLI server failed to start");
await completed(await launch(["count:1", "error-free"], cli, attachedStore), "attach");
const before = await localSessions(cli);
await completed(await launch(["count:1", "error-free"], cli, attachedStore), "reattach");
const after = await localSessions(cli);
check("reattaching reuses one local session without writing a token file",
  detached.exitCode === null && before.length === 1 && after.length === 1 && before[0] === after[0] &&
  !fs.existsSync(path.join(cli.BLOODCODE_HOME, "userdata/native-client-session")));
await stop(detached);
await stop(r.child);
door.close();
edge.close();
await finish();
