// An isolated TLS edge for the Android checks. The Java process uses the same socket,
// PKCE and DPoP code as the APK. Only this test process trusts the temporary CA or maps
// *.connect.localhost to loopback. Nothing is installed on the host or a phone.
import { execFile, execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { createInterface } from "node:readline";
import tls from "node:tls";
import { promisify } from "node:util";
import { pathToFileURL } from "node:url";

const stand = path.resolve(process.env.RELAY_STAND ?? "relay/check/stand.mjs");
const { Browser, check, finish, freePort, press, relay, root, signInService, start, until } = await import(pathToFileURL(stand));
const program = path.resolve(process.env.T3_RELAY ?? "out/t3-relay"), t3 = path.resolve(process.env.T3);
const file = (name) => path.join(root, name);
const java = (name) => path.resolve(process.env.JAVA, name);
const local = "127.0.0.1", name = "connect.localhost";
const port = await freePort(), front = await freePort();
const only = { T3CODE_RELAY_URL: "https://localhost:1", BLOODCODE_RELAY_URL: "https://localhost:1", OTEL_SDK_DISABLED: "true" };
let child;
process.once("exit", () => child?.kill("SIGKILL"));
setTimeout(() => { console.error("Android check timed out"); process.exit(1); }, 140_000).unref();

const run = (exe, ...args) => execFileSync(exe, args, { stdio: "ignore", cwd: root });
const pair = ["-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes"];
fs.writeFileSync(file("names"), "subjectAltName=DNS:" + name + ",DNS:*." + name + "\nbasicConstraints=critical,CA:FALSE\n");
run("openssl", "req", "-x509", ...pair, "-keyout", "ca.key", "-out", "ca.pem", "-days", "1", "-subj", "/CN=Android check CA");
run("openssl", "req", ...pair, "-keyout", "edge.key", "-out", "edge.csr", "-subj", "/CN=" + name);
run("openssl", "x509", "-req", "-in", "edge.csr", "-CA", "ca.pem", "-CAkey", "ca.key", "-CAcreateserial", "-out", "edge.pem", "-days", "1", "-extfile", "names");
run(java("keytool"), "-importcert", "-noprompt", "-file", "ca.pem", "-keystore", "trust.p12", "-storepass", "only-for-this-test");

function pass(socket, number, first) {
  const other = net.connect(number, local);
  for (const [a, b] of [[socket, other], [other, socket]]) {
    a.on("error", () => b.destroy());
    a.on("close", () => b.destroy());
  }
  if (first) other.write(first);
  socket.pipe(other);
  other.pipe(socket);
}
// Expire the first sign-out at the loopback TLS boundary. The original signed
// token still has to renew at the real relay and the renewed grant must be revoked.
let expiredSignOut = false, renewedAfterExpiry = false, retriedSignOut = false;
const edge = tls.createServer({ key: fs.readFileSync(file("edge.key")), cert: fs.readFileSync(file("edge.pem")) }, (s) => {
  s.on("error", () => {}).once("data", (chunk) => {
    const start = chunk.subarray(0, 40).toString("ascii");
    if (start.startsWith("POST /-relay/app/sign-out ")) {
      if (!expiredSignOut) {
        expiredSignOut = true;
        const body = '{"error":"expired"}';
        s.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: ' + body.length + '\r\n\r\n' + body);
        return;
      }
      retriedSignOut = renewedAfterExpiry;
    } else if (expiredSignOut && start.startsWith("POST /-relay/app/token ")) renewedAfterExpiry = true;
    pass(s, port, chunk);
  });
});
await new Promise((ok) => edge.listen(0, local, ok));
// Only stand.mjs's local browser prepares the owner account over a plaintext socket.
const door = net.createServer((s) => s.on("error", () => {}).once("data", (d) => pass(s, d[0] === 0x16 ? edge.address().port : port, d)));
await new Promise((ok) => door.listen(front, local, ok));

const execute = promisify(execFile);
async function command(env, ...args) {
  try {
    const { stdout } = await execute(t3, ["relay", ...args, "--json"], { env, cwd: root, timeout: 30000 });
    return JSON.parse(stdout);
  } catch { throw new Error("local test machine failed to " + args[0]); }
}

// A different home, key and server for each machine. These are pre-enrolled with the
// relay by public key only. Neither the person nor the phone receives a linking code.
const fleet = [];
for (let i = 0; i < 4; i++) {
  const home = file("user-" + i), base = path.join(home, ".bloodcode"), directory = path.join(base, "userdata");
  const env = {
    ...only, PATH: process.env.PATH, HOME: home, BLOODCODE_HOME: base, T3CODE_HOME: file("separate-" + i),
    T3CODE_HOSTED_APP_URL: "http://127.0.0.1:1", BLOODCODE_RELAY_CA: file("ca.pem"), T3_RELAY_CA: file("ca.pem"),
    CODEX_HOME: path.join(home, "codex"), CLAUDE_CONFIG_DIR: path.join(home, "claude"), DO_NOT_TRACK: "1",
  };
  fs.mkdirSync(env.T3CODE_HOME);
  fs.mkdirSync(directory, { recursive: true });
  const settings = JSON.parse(fs.readFileSync(path.join(process.env.HOME_DIR, "userdata/settings.json")));
  settings.requireConnectDeviceApproval = i === 3;
  fs.writeFileSync(path.join(directory, "settings.json"), JSON.stringify(settings));
  fleet.push({ env, directory, name: "Box " + i, key: (await command(env, "prepare")).key });
}
const service = await signInService();
const machines = fleet.map(({ key, name }) => ({ key, name }));
const hub = await relay(program, service, { port, env: { ...only, RELAY_TEST_TLS: "yes", RELAY_DOMAIN: name + ":" + front,
  RELAY_MACHINES: JSON.stringify(machines) } });
hub.origin = "https://" + name + ":" + front;
const hosts = [name];
for (const box of fleet) {
  const server = start(t3, ["serve", "--host", local, "--port", "0", "--no-browser", process.env.REPO], box.env);
  const runtime = path.join(box.directory, "server-runtime.json");
  if (!await until(async () => {
    if (server.exitCode !== null) throw new Error("test server stopped");
    if (!fs.existsSync(runtime)) return;
    const record = JSON.parse(fs.readFileSync(runtime));
    if (record.pid !== server.pid || record.origin !== "http://" + local + ":" + record.port || record.port <= 1) return;
    return fetch(record.origin + "/api/auth/session").then(() => true, () => false);
  }, 30000)) throw new Error("test server did not start");
  const joined = await command(box.env, "join", hub.origin, "--name", box.name);
  if (joined.state !== "online" || joined.relay !== hub.origin) throw new Error("test server did not join");
  const url = new URL(joined.url);
  if (url.protocol !== "https:" || !url.hostname.endsWith("." + name)) throw new Error("unexpected machine origin");
  hosts.push(url.hostname);
}
check("four isolated machines attached to the relay", new Set(hosts).size === 5);
fs.writeFileSync(file("hosts"), hosts.map((h) => local + " " + h + "\n").join(""));

// Stand in for a user allowing the phone at one machine, and for three changes
// in the local agent's thread. Only the server reads these rows to produce the feed.
let version = 0;
async function control(what) {
  if (what === "approve") {
    const env = fleet[3].env;
    const run = async (...args) => (await execute(t3, ["auth", "connect-device", ...args], { env, cwd: root, timeout: 10000 })).stdout;
    const { waiting } = JSON.parse(await run("list", "--json"));
    if (waiting.length !== 1) throw new Error("expected one waiting device");
    await run("approve", waiting[0].verificationCode);
    return;
  }
  const database = path.join(fleet[0].directory, "statev2.sqlite");
  if (database !== file("user-0/.bloodcode/userdata/statev2.sqlite") || !fs.existsSync(database)) throw new Error("unexpected fixture path");
  const db = new DatabaseSync(database);
  const at = new Date().toISOString(), thread = "notification:test";
  try {
    db.exec("PRAGMA busy_timeout=5000; BEGIN IMMEDIATE");
    if (what === "ask") {
      const title = "Synthetic approval";
      db.prepare("INSERT INTO orchestration_v2_projection_threads (thread_id,project_id,title,default_provider,runtime_mode,interaction_mode,created_at,updated_at,payload_json) VALUES (?, 'test', ?, 'stand-in', 'default', 'default', ?, ?, ?)")
        .run(thread, title, at, at, JSON.stringify({ id: thread, projectId: "test", title, createdAt: at }));
      db.prepare("INSERT INTO orchestration_v2_projection_runtime_requests (runtime_request_id,thread_id,node_id,kind,status,created_at,payload_json) VALUES ('ask', ?, 'test', 'approval', 'pending', ?, ?)")
        .run(thread, at, JSON.stringify({ id: "ask", kind: "approval", createdAt: at }));
    } else if (what === "clear") {
      db.prepare("DELETE FROM orchestration_v2_projection_runtime_requests WHERE thread_id=?").run(thread);
    } else if (what === "done") {
      db.prepare("INSERT INTO orchestration_v2_projection_runs (run_id,thread_id,ordinal,provider,status,requested_at,completed_at,payload_json) VALUES ('test-run', ?, 1, 'stand-in', 'completed', ?, ?, '{}')").run(thread, at, at);
    } else throw new Error("unknown test control");
    db.prepare("INSERT INTO orchestration_events (event_id, aggregate_kind, stream_id, stream_version, event_type, occurred_at, actor_kind, payload_json, metadata_json, application_event_version) VALUES (?, 'thread', ?, ?, ?, ?, 'user', '{}', '{}', 2)")
      .run("test-event-" + ++version, thread, version, what === "done" ? "run.updated" : "runtime-request.updated", at);
    db.exec("COMMIT");
  } finally { db.close(); }
}

async function app(mode) {
  const args = ["-Djdk.net.hosts.file=" + file("hosts"), "-Djava.io.tmpdir=" + root, "-cp", process.env.CLASSES];
  if (mode !== "untrusted") args.push("-Djavax.net.ssl.trustStore=" + file("trust.p12"), "-Djavax.net.ssl.trustStorePassword=only-for-this-test");
  child = spawn(java("java"), [...args, "dev.bloodcode.phone.NetCheck", hub.origin, mode], { cwd: root, stdio: ["pipe", "pipe", "inherit"] });
  const result = once(child, "close");
  for await (const line of createInterface({ input: child.stdout })) {
    if (line.startsWith("visit " + hub.origin + "/-relay/app/authorize?")) {
      const me = new Browser("198.51.100.22");
      const next = await press(me, await me.open(line.slice(6)), hub);
      if (!next.to?.startsWith("bloodcode://signin?")) throw new Error("the test provider did not return to the phone");
      child.stdin.write(next.to + "\n");
    } else if (line.startsWith("test ")) {
      await control(line.slice(5));
      child.stdin.write("ok\n");
    } else if (line.startsWith("ok   ")) console.log(line);
    else throw new Error("unexpected test protocol");
  }
  const [code] = await result;
  child = undefined;
  if (code !== 0) throw new Error("the Android client check failed");
}
await app("untrusted");
await app("feed");
check("sign-out renewed an expired token and retried before closing", retriedSignOut);
check("the stand-in signed both app sign-ins", service.tokens >= 2);
check("the separate T3 homes stayed empty", fleet.every(({ env }) => !fs.readdirSync(env.T3CODE_HOME).length));
await finish();
