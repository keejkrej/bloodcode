// An isolated TLS edge for the Android checks. The Java process uses the same socket,
// PKCE and DPoP code as the APK. Only this test process trusts the temporary CA or maps
// *.connect.localhost to loopback. Nothing is installed on the host or a phone.
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { createInterface } from "node:readline";
import tls from "node:tls";
import { pathToFileURL } from "node:url";

const stand = path.resolve(process.env.RELAY_STAND ?? "relay/check/stand.mjs");
const { approve, Browser, check, finish, freePort, link, online, press, relay, root, signIn, signInService, start, until } = await import(pathToFileURL(stand));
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
const edge = tls.createServer({ key: fs.readFileSync(file("edge.key")), cert: fs.readFileSync(file("edge.pem")) }, (s) => pass(s, port));
await new Promise((ok) => edge.listen(0, local, ok));
// Only stand.mjs's local browser prepares the owner account over a plaintext socket.
const door = net.createServer((s) => s.on("error", () => {}).once("data", (d) => pass(s, d[0] === 0x16 ? edge.address().port : port, d)));
await new Promise((ok) => door.listen(front, local, ok));

const service = await signInService();
const hub = await relay(program, service, { port, env: { ...only, RELAY_TEST_TLS: "yes", RELAY_DOMAIN: name + ":" + front } });
hub.origin = "https://" + name + ":" + front;
const owner = new Browser("198.51.100.8");
if ((await signIn(owner, hub)).status !== 200) throw new Error("could not prepare the test owner");
const hosts = [name];
for (let i = 0; i < 4; i++) {
  const home = file("machine-" + i);
  fs.mkdirSync(path.join(home, "userdata"), { recursive: true });
  fs.copyFileSync(path.join(process.env.HOME_DIR, "userdata/settings.json"), path.join(home, "userdata/settings.json"));
  const at = await freePort();
  const env = { ...only, T3CODE_HOME: home, BLOODCODE_HOME: home, CODEX_HOME: path.join(home, "codex"), CLAUDE_CONFIG_DIR: path.join(home, "claude") };
  const server = start(t3, ["serve", "--host", local, "--port", String(at), "--base-dir", home, "--no-browser", process.env.REPO], env);
  if (!await until(() => fetch("http://" + local + ":" + at + "/api/auth/session").then(() => true, () => server.exitCode !== null)) || server.exitCode !== null)
    throw new Error("test server did not start");
  // This provisions the test fleet. The phone never sees a pairing or connector code.
  const box = await link(program, hub, file("connector-" + i), { base: home, name: "Box " + i, t3, env: { ...env, T3_RELAY_CA: file("ca.pem") } });
  await approve(owner, hub, box.code);
  const served = await online(box);
  if (!served) throw new Error("test connector did not come online");
  const url = new URL(served);
  if (url.protocol !== "https:" || !url.hostname.endsWith("." + name)) throw new Error("unexpected machine origin");
  hosts.push(url.hostname);
}
check("four isolated machines attached to the relay", new Set(hosts).size === 5);
fs.writeFileSync(file("hosts"), hosts.map((h) => local + " " + h + "\n").join(""));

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
    } else if (line.startsWith("ok   ")) console.log(line);
    else throw new Error("unexpected test protocol");
  }
  const [code] = await result;
  child = undefined;
  if (code !== 0) throw new Error("the Android client check failed");
}
await app("untrusted");
await app(process.env.CHECK_FEED === "0" ? "login" : "feed");
check("the stand-in signed both app sign-ins", service.tokens >= 3);
await finish();
