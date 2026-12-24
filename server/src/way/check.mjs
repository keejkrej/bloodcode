// Run with the built Bloodcode and relay programs. Only a fresh home and loopback are used.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { check, finish, relay, request, root, signInService, start, stop, until } from "../../../relay/check/stand.mjs";

const withFeed = process.argv.includes("--feed");
const [binary, hub] = process.argv.slice(2, 4).map((file) => fs.realpathSync(file));
if (!binary || !hub) throw new Error("Usage: node server/src/way/check.mjs BLOODCODE RELAY [--feed]");
const home = path.join(root, "owner");
const base = path.join(home, ".bloodcode");
const official = path.join(root, "separate");
const state = path.join(base, "userdata");
const runtime = path.join(state, "server-runtime.json");
const secrets = path.join(state, "secrets");
const keyFile = path.join(secrets, "bloodcode-machine-key.bin");
const linkFile = path.join(secrets, "bloodcode-relay-link.bin");
fs.mkdirSync(home);
fs.mkdirSync(official);
const env = {
  HOME: home, BLOODCODE_HOME: base, T3CODE_HOME: official, PATH: process.env.PATH, NO_COLOR: "1",
  T3CODE_PORT: "1", T3CODE_RELAY_URL: "https://127.0.0.1:1", T3CODE_HOSTED_APP_URL: "http://127.0.0.1:1",
};
const key = () => randomBytes(32).toString("hex");
function run(...args) {
  const result = spawnSync(binary, args, { env, cwd: root, encoding: "utf8", timeout: 30000 });
  if (result.error) throw new Error("Command failed to run");
  return result;
}
function json(...args) {
  const result = run("relay", ...args, "--json");
  if (result.status !== 0) throw new Error("Failed relay command " + args[0]);
  try { return JSON.parse(result.stdout); } catch { throw new Error("Malformed relay status"); }
}
async function serve() {
  const child = start(binary, ["serve", "--port", "0", "--host", "127.0.0.1", "--no-browser"], env);
  const ready = await until(async () => {
    if (child.exitCode !== null) throw new Error("Server stopped before it was ready");
    if (!fs.existsSync(runtime)) return;
    const record = JSON.parse(fs.readFileSync(runtime));
    if (record.pid !== child.pid || record.origin !== "http://127.0.0.1:" + record.port || record.port <= 1) return;
    return fetch(record.origin + "/api/auth/session").then(() => record.origin, () => undefined);
  }, 30000);
  if (!ready) throw new Error("Server did not start on loopback");
  return { child, origin: ready };
}

check("the old hosted sign-in is unavailable", run("connect", "status").status !== 0 && !run("up", "--help").stdout.includes("--connect"));
const prepared = json("prepare").key;
const seed = fs.readFileSync(keyFile);
check("prepare returns a stable public identity, keeping the seed private",
  /^[0-9a-f]{64}$/.test(prepared) && prepared === json("prepare").key && seed.length === 32
  && seed.toString("hex") !== prepared && (process.platform === "win32" || (fs.statSync(keyFile).mode & 0o077) === 0));
check("prepare does not initialize a server", !["settings.json", "statev2.sqlite", "environment-id"].some((n) => fs.existsSync(path.join(state, n))));
check("relay administration requires a live local server", run("relay", "status").status !== 0);
const app = withFeed ? await signInService() : null;
const r = await relay(hub, app, { key: app ? undefined : key(), env: {
  RELAY_SESSION_SECRET: key(), RELAY_MACHINES: JSON.stringify([{ name: "Office", key: prepared }]),
} });
if (r.origin !== "http://connect.localhost:" + r.port) throw new Error("Expected loopback relay");
const privateLabel = "private-user-host";
fs.writeFileSync(path.join(state, "settings.json"), JSON.stringify({ environmentName: privateLabel }), { mode: 0o600 });
let server = await serve();
check("a new server has no relay", json("status").state === "off");
const validRecord = fs.readFileSync(runtime);
try {
  const wrong = { ...JSON.parse(validRecord), origin: "http://127.0.0.1:1" };
  fs.writeFileSync(runtime, JSON.stringify(wrong));
  for (const command of [["project", "add", root], ["auth", "session", "revoke", "synthetic"]]) {
    const refusal = run(...command);
    check(command[0] + " ignores a mismatched runtime address before sending credentials",
      refusal.status !== 0 && refusal.stderr.includes("expected local Bloodcode address"));
  }
} finally { fs.writeFileSync(runtime, validRecord); }
const pending = run("auth", "pairing", "list", "--json");
check("unattended startup neither prints nor creates a pairing credential",
  pending.status === 0 && JSON.parse(pending.stdout).length === 0
  && !/token:|token=|pairing ?url:|app link:/i.test(server.child.said));
const readOnly = run("auth", "session", "issue", "--scope", "relay:read", "--token-only");
if (readOnly.status !== 0 || !readOnly.stdout.trim()) throw new Error("Could not issue a read-only test session");
const headers = { authorization: "Bearer " + readOnly.stdout.trim(), "content-type": "application/json" };
const endpoint = server.origin + "/api/relay";
check("a read-only session can inspect relay status", (await fetch(endpoint, { headers })).status === 200);
for (const action of ["join", "leave"]) {
  const denied = await fetch(endpoint + "/" + action, { headers, method: "POST", body: JSON.stringify({ relay: r.origin }) });
  check("a read-only session cannot " + action, denied.status === 403);
}
check("a malformed address cannot enable a relay", run("relay", "join", r.origin + "/invalid").status !== 0 && json("status").state === "off");
const other = await relay(hub, null, { key: key(), env: { RELAY_SESSION_SECRET: key() } });
if (other.origin !== "http://connect.localhost:" + other.port) throw new Error("Expected loopback relay");
check("an unregistered key is refused without an interactive fallback",
  run("relay", "join", other.origin).status !== 0 && json("status").state === "off" && !fs.existsSync(linkFile));
await stop(other.child);
const joined = json("join", r.origin, "--name", "Office");
check("the server attaches to its registered relay", joined.state === "online" && joined.relay === r.origin && joined.name === "Office");
const discovery = (auth = {}) => request(r.port, {
  host: new URL(joined.url).host, path: "/.well-known/t3/environment", headers: { "x-forwarded-for": "198.51.100.15", ...auth },
});
const preflight = (path, origin) => request(r.port, {
  host: new URL(joined.url).host, method: "OPTIONS", path,
  headers: { origin, "access-control-request-method": path === "/api/assets/file" ? "GET" : "POST",
    "access-control-request-headers": path === "/oauth/token" ? "dpop,content-type" : "x-bloodcode-asset" },
});
for (const path of ["/oauth/token", "/api/assets/file", "/api/attachments/upload/file"]) {
  const valid = await preflight(path, r.origin);
  const allow = (valid.headers["access-control-allow-headers"] ?? "").split(",");
  check("dashboard preflight for " + path, valid.status === 204 && valid.headers["access-control-allow-origin"] === r.origin
    && allow.includes("dpop") && allow.includes("x-bloodcode-asset") === (path !== "/oauth/token"));
  const denied = await preflight(path, "https://other.invalid");
  check("unrelated page receives no permission for " + path, denied.status >= 400 && !denied.headers["access-control-allow-origin"]);
}
const visible = await discovery();
const authorized = await discovery(headers);
const anonymous = JSON.parse(visible.body);
const full = JSON.parse(authorized.body);
check("an anonymous relay request reveals protocol metadata without the private label",
  visible.status === 200 && anonymous.label === "Bloodcode" && !visible.body.includes(privateLabel)
  && anonymous.environmentId && anonymous.orchestrationProtocolVersion && anonymous.serverVersion
  && visible.headers["cache-control"] === "no-store");
check("signed-in clients still see the configured name on the same machine",
  authorized.status === 200 && full.label === privateLabel && full.environmentId === anonymous.environmentId
  && authorized.headers["cache-control"] === "no-store");
if (withFeed) {
  const { activity } = await import("./activity.mjs");
  await activity(r, path.join(state, "statev2.sqlite"));
}
const disk = fs.readFileSync(linkFile, "utf8");
check("status, pinned link and output contain no secret key", ![disk, JSON.stringify(joined), server.child.said].some((s) => s.includes(seed.toString("hex"))) && JSON.parse(disk).link.seed === "");
await stop(server.child);
server = await serve();
check("the pinned connection returns after restart", !!await until(() => json("status").state === "online"));
check("leave removes the pin", json("leave").state === "off" && !fs.existsSync(linkFile));
await stop(server.child);
server = await serve();
check("a departed server stays offline", json("status").state === "off" && !fs.existsSync(linkFile));
await stop(server.child);
check("the other product's home was untouched", fs.readdirSync(official).length === 0);
await finish();
