// Several machines in one client: the client without a window (`t3probe.main`) looks after a server
// of its own and is paired with one of ours behind a TLS proxy and with an official one. Everything
// is on loopback, on fresh homes in a temporary folder, with a stand-in for `claude`; the proxy's
// certificate is made here and only the probe trusts it. Each part takes about half a minute, and
// they can run side by side on ports of their own.
// usage: node tools/fleet-check.mjs PROBE OUR_T3 OFFICIAL_T3 FIRST_PORT add|streams|links|renew
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import tls from "node:tls";
import { check, finish, pause, running, until } from "./test-server.mjs";

const [probe, ours, official, first, part] = process.argv.slice(2);
const base = Number(first);
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `t3-fleet-${part}-`)));
const agent = path.resolve(import.meta.dirname, "../desktop/src/shell/stand_in_claude.mjs");
if (!fs.existsSync(agent)) throw new Error("the stand-in is missing");
const children = new Set();
process.once("exit", () => children.forEach((c) => c.kill("SIGKILL")));

const passed = ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "TMPDIR"];
const environment = (home) => ({
  ...Object.fromEntries(passed.filter((n) => process.env[n]).map((n) => [n, process.env[n]])),
  DO_NOT_TRACK: "1", OTEL_SDK_DISABLED: "true", T3CODE_TELEMETRY_ENABLED: "false", T3CODE_HOME: home,
});
const homeOf = (name, more = {}) => {
  const home = path.join(root, name);
  fs.mkdirSync(path.join(home, "userdata"), { recursive: true });
  fs.writeFileSync(path.join(home, "userdata/settings.json"), JSON.stringify({
    defaultRuntimeMode: "approval-required", defaultThreadEnvMode: "local", ...more,
    providerInstances: { codex: { driver: "codex", enabled: false }, claudeAgent: { driver: "claudeAgent", enabled: true, config: { binaryPath: agent } } },
  }));
  return home;
};
const repoOf = (name) => { const dir = path.join(root, "repo", name); execFileSync("git", ["init", "-q", "-b", "main", dir]); return dir; };

/** A server that can be stopped and started again on its home. */
function machine(name, binary, port, more, env) {
  const home = homeOf(name, more);
  const m = { home, port, url: `http://127.0.0.1:${port}` };
  m.start = async () => {
    m.child = spawn(binary, ["serve", "--host", "127.0.0.1", "--port", port, "--base-dir", home, "--no-browser"], { cwd: root, env: { ...environment(home), ...env }, stdio: "ignore" });
    children.add(m.child);
    m.gone = new Promise((done) => m.child.on("exit", () => { children.delete(m.child); done(); }));
    if (!(await until(() => fetch(`${m.url}/.well-known/t3/environment`).then((r) => r.ok, () => false)))) throw new Error(`${name} did not start`);
  };
  m.stop = async (signal = "SIGTERM") => { m.child.kill(signal); await Promise.race([m.gone, pause(10000)]); };
  m.code = async () => {
    // The official server answers before it has let go of its new database.
    const out = await until(() => { try { return execFileSync(binary, ["auth", "pairing", "create", "--base-dir", home, "--json"], { env: environment(home), encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }); } catch { return pause(400); } }, 15000);
    const made = JSON.parse(out);
    return made.credential ?? made.token ?? made.code;
  };
  return m;
}

/** A certificate for `names`, by an authority of its own unless one is given. */
function certificate(tag, names, by) {
  const at = (n) => path.join(root, `${tag}.${n}`);
  const run = (...args) => execFileSync("openssl", args, { stdio: "ignore" });
  const key = ["-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes"];
  if (!by) { run("req", "-x509", ...key, "-keyout", at("key"), "-out", at("pem"), "-days", "2", "-subj", "/CN=T3 check authority", "-addext", "basicConstraints=critical,CA:TRUE", "-addext", "keyUsage=critical,keyCertSign"); return { key: at("key"), pem: at("pem") }; }
  run("req", "-new", ...key, "-keyout", at("key"), "-out", at("csr"), "-subj", "/CN=t3-check");
  fs.writeFileSync(at("ext"), `subjectAltName=${names}\nbasicConstraints=CA:FALSE\nextendedKeyUsage=serverAuth\n`);
  run("x509", "-req", "-in", at("csr"), "-CA", by.pem, "-CAkey", by.key, "-CAcreateserial", "-days", "1", "-extfile", at("ext"), "-out", at("pem"));
  return { key: at("key"), pem: at("pem") };
}

/** Passes what arrives over TLS on to `port`. `bytes` counts what got through decrypted. */
async function proxy(host, listen, port, cert) {
  const p = { bytes: 0, sockets: new Set() };
  p.server = tls.createServer({ key: fs.readFileSync(cert.key), cert: fs.readFileSync(cert.pem) }, (from) => {
    const to = net.connect(port, "127.0.0.1");
    p.sockets.add(from);
    from.on("data", (d) => {
      p.bytes += d.length;
      // As every such proxy does, so that the server knows its address from outside.
      const end = /^(GET|POST) /.test(d.toString("latin1", 0, 5)) ? d.indexOf("\r\n") + 2 : 0;
      to.write(end ? Buffer.concat([d.subarray(0, end), Buffer.from("x-forwarded-proto: https\r\n"), d.subarray(end)]) : d);
    });
    from.on("end", () => to.end());
    to.pipe(from);
    for (const s of [from, to]) { s.on("error", () => {}); s.on("close", () => { p.sockets.delete(from); from.destroy(); to.destroy(); }); }
  });
  p.server.on("tlsClientError", () => {});
  await new Promise((done) => p.server.listen(listen, host, done));
  p.close = () => { p.sockets.forEach((s) => s.destroy()); p.server.close(); };
  return p;
}

/** Runs the probe through its steps. `lines` is what it printed; `on` calls back at a line. */
function drive(home, port, steps, { pem, on = {} } = {}) {
  const child = spawn(probe, [ours, home, port, ...steps], { cwd: root, env: { ...environment(home), ...(pem && { ROOT_PEM: pem }) }, stdio: ["ignore", "ignore", "pipe"] });
  children.add(child);
  const run = { lines: [] };
  let rest = "";
  child.stderr.setEncoding("utf8").on("data", (d) => {
    const parts = (rest + d).split("\n");
    rest = parts.pop();
    for (const l of parts) { run.lines.push(l); for (const [mark, act] of Object.entries(on)) if (l.endsWith(`> ${mark}`)) act(); }
  });
  run.done = new Promise((done) => child.on("exit", (code) => { children.delete(child); run.code = code; done(run); }));
  return run;
}
const machines = (run) => run.lines.filter((l) => l.startsWith("  machine "));
const show = (run) => { fs.appendFileSync(path.join(root, "probe.log"), `${run.lines.join("\n")}\n\n`); if (run.code !== 0) console.log(run.lines.slice(-32).map((l) => l.slice(0, 300)).join("\n")); };
const refusals = (run) => run.lines.filter((l) => l.startsWith("  refused: ")).map((l) => l.slice(11));
const listed = (home) => JSON.parse(fs.readFileSync(path.join(home, "userdata/native-client-machines.json"), "utf8"));

const local = homeOf("local");
const parts = {
  /** Adding machines, by every kind of address, and what is refused. */
  async add() {
    const box = machine("box", ours, base + 1), hub = machine("hub", official, base + 2);
    const ca = certificate("ca"), cert = certificate("leaf", "DNS:localhost,IP:127.0.0.1,IP:::1", ca), wrong = certificate("wrong", "DNS:elsewhere.example", ca);
    await Promise.all([box.start(), hub.start()]);
    const good = await proxy("127.0.0.1", base + 3, box.port, cert), bad = await proxy("127.0.0.1", base + 4, box.port, wrong), six = await proxy("::1", base + 5, box.port, cert);
    const code = await box.code(), again = await box.code(), hubCode = await hub.code();
    const unknown = await drive(local, base, ["count:1", "is:online", `pair:https://localhost:${base + 3} ${code}`, "badjob"], {}).done;
    show(unknown);
    check("a certificate nobody vouches for is refused", unknown.code === 0 && /certificate/i.test(refusals(unknown)[0] ?? ""), refusals(unknown));
    check("nothing was sent to it", good.bytes === 0, good.bytes);
    const r = await drive(local, base, [
      "count:1", "is:online", `pair:https://localhost:${base + 4} ${code}`, "badjob", "pair:http://t3.example.com ABCD", "badjob", `pair:https://localhost:${base + 3} WRONGCODE`, "badjob",
      `pair:https://localhost:${base + 3} ${code}`, "job", "count:2", "on:1", "is:online", `route:https://[::1]:${base + 5}`, "job", `route:http://127.0.0.1:${base + 1}`, "badjob",
      `route:http://127.0.0.1:${base + 2}`, "badjob", `pair:http://127.0.0.1:${base + 2} ${hubCode}`, "job", "count:3", "on:2", "is:online", "name:The hub", "wait:600", "on:1", "name:The box", "icon:laptop", "wait:600", "machines",
    ], { pem: ca.pem }).done;
    show(r);
    const why = refusals(r);
    check("the probe came to its end", r.code === 0);
    check("a certificate for another name is refused, and nothing is sent", /certificate|name/i.test(why[0] ?? "") && bad.bytes === 0, why[0]);
    check("a plain address on the internet is refused", /encrypt|https/i.test(why[1] ?? ""), why[1]);
    check("a wrong code is refused", /code/i.test(why[2] ?? ""), why[2]);
    check("an unencrypted way to a machine added over TLS is refused", /encrypted/i.test(why[3] ?? ""), why[3]);
    check("another machine's address is refused as a way to this one", why.length === 5, why[4]);
    const m = machines(r);
    check("three machines are online", m.length === 3 && m.every((l) => /\] MachineState\.Online| Online/.test(l)), m);
    check("the box has two encrypted ways, one of them over IPv6", / encrypted/.test(m[1] ?? "") && (m[1] ?? "").includes("[::1]") && (m[1]?.match(/ACTIVE/g) ?? []).length === 1, m[1]);
    check("names and icons stick", /The box \[laptop\]/.test(m[1] ?? "") && /The hub/.test(m[2] ?? ""), m);
    const files = fs.readdirSync(path.join(local, "userdata/native-client-sessions"));
    check("each session is in a private file", files.length === 2 && files.every((f) => (fs.statSync(path.join(local, "userdata/native-client-sessions", f)).mode & 0o777) === 0o600), files);
    check("no session is in the list", !/Bearer|token|eyJ/.test(JSON.stringify(listed(local))));
    // A second start needs no code; then one is forgotten, and its session with it.
    const s = await drive(local, base, ["count:3", "on:1", "is:online", "on:2", "is:online", "forget", "count:2", "wait:300"], { pem: ca.pem }).done;
    show(s);
    check("they are back after a restart, and one can be forgotten", s.code === 0 && listed(local).machines.length === 1 && fs.readdirSync(path.join(local, "userdata/native-client-sessions")).length === 1);
    // One whose session was revoked asks for a new code, and takes it.
    const mine = path.join(local, "userdata/native-client-sessions");
    fs.writeFileSync(path.join(mine, fs.readdirSync(mine)[0]), fs.readFileSync(path.join(mine, fs.readdirSync(mine)[0]), "utf8").replace(/[A-Za-z0-9]{6}"/, 'AAAAAA"'));
    const t = await drive(local, base, ["count:2", "on:1", "is:signin", `pair:https://localhost:${base + 3} ${again}`, "job", "is:online", "machines"], { pem: ca.pem }).done;
    show(t);
    check("a machine that no longer lets us in is signed in to again", t.code === 0 && machines(t).length === 2, machines(t));
    [good, bad, six].forEach((p) => p.close());
    await Promise.all([box.stop(), hub.stop()]);
  },
  /** A thread streams on one machine while another stops and comes back. */
  async streams() {
    const box = machine("box", ours, base + 1), hub = machine("hub", official, base + 2);
    await Promise.all([box.start(), hub.start()]);
    const [a, b, c] = ["here", "box", "hub"].map(repoOf);
    const say = (n, dir, text) => [`on:${n}`, "is:online", `add:${dir}`, "wait:1500", "new", "wait:300", "model:claudeAgent/claude-haiku-4-5", `send:${text}`];
    const marks = { stopped: 0 };
    const r = await drive(local, base, [
      "count:1", "is:online", `pair:${box.url} ${await box.code()}`, "job", `pair:${hub.url} ${await hub.code()}`, "job", "count:3",
      ...say(2, c, "WRITE where.txt hub"), "idle", "keep:hub", ...say(0, a, "WRITE where.txt here"), "idle", "keep:here",
      ...say(1, b, "COUNT 60"), "keep:box", "wait:500", "on:2", "is:offline", "machines", "is:online", "machines", "on:1", "idle", "send:WRITE where.txt box", "idle", "back:hub", "wait:800", "send:WRITE again.txt hub", "idle", "machines",
    ], { on: { "is:offline": async () => { await hub.stop("SIGKILL"); marks.stopped = Date.now(); await pause(1500); await hub.start(); } } }).done;
    show(r);
    check("the probe came to its end", r.code === 0);
    const at = (dir, f) => { try { return fs.readFileSync(path.join(dir, f), "utf8").trim(); } catch { return ""; } };
    check("each message ran on its own machine", at(a, "where.txt") === "here" && at(b, "where.txt") === "box" && at(c, "where.txt") === "hub" && at(c, "again.txt") === "hub" && !at(a, "again.txt") && !at(b, "again.txt"), [a, b, c].map((d) => fs.readdirSync(d)));
    // The numbers kept coming, about ten a second, while the other machine was gone.
    const from = r.lines.findIndex((l) => l.endsWith("> is:offline")), to = r.lines.findIndex((l, i) => i > from && l.endsWith("> idle"));
    const seen = r.lines.slice(from, to < 0 ? undefined : to).map((l) => [Number(l.match(/^(\d+) ms/)?.[1]), Number(l.match(/Number (\d+)\./)?.[1])]).filter(([, n]) => n);
    let gap = 0;
    for (let i = 1; i < seen.length; i++) gap = Math.max(gap, seen[i][0] - seen[i - 1][0]);
    check(`the streaming thread never waited for the dead machine (${seen.length} updates, longest gap ${gap} ms)`, seen.length > 15 && gap < 1000, seen.slice(0, 5));
    const m = machines(r);
    check("only the stopped machine was shown as away", /Offline|Connecting/.test(m[2] ?? "") && /Online/.test(m[0] ?? "") && /Online/.test(m[1] ?? ""), m.slice(0, 3));
    check("its thread stayed in the list meanwhile", /threads=1$/.test(m[2] ?? ""), m[2]);
    await Promise.all([box.stop(), hub.stop()]);
  },
  /** Links between machines, where the official server has them. */
  async links() {
    // A server refuses to link to a loopback address, where anything could answer. Written as an
    // IPv6 address, loopback gets past that, and only here, where "two" is known to answer.
    const ca = certificate("ca"), cert = certificate("leaf", "IP:127.0.0.1,IP:::ffff:127.0.0.1", ca);
    const trust = { NODE_EXTRA_CA_CERTS: ca.pem };
    const one = machine("one", official, base + 1, { environmentName: "One" }, trust), two = machine("two", official, base + 2, { environmentName: "Two" }), box = machine("box", ours, base + 3);
    await Promise.all([one.start(), two.start(), box.start()]);
    const far = await proxy("127.0.0.1", base + 4, two.port, cert);
    const r = await drive(local, base, [
      "count:1", "is:online", `pair:${one.url} ${await one.code()}`, "job", `pair:https://[::ffff:7f00:1]:${base + 4} ${await two.code()}`, "job", `pair:${box.url} ${await box.code()}`, "job", "count:4",
      "on:3", "is:online", "on:2", "is:online", "on:1", "is:online", "machines", "link:2 approval-required", "job", "linked:2", "machines", "unlink:2", "job", "wait:500", "machines", "link:3 read-only", "badjob",
    ], { pem: ca.pem }).done;
    show(r);
    const m = machines(r), why = refusals(r);
    check("the probe came to its end", r.code === 0);
    check("the official server says it can be linked, ours says it cannot", /links=(Links\.)?Ready/.test(m[1] ?? "") && /links=(Links\.)?Unsupported/.test(m[3] ?? ""), m.slice(0, 4));
    check("a link is made and seen", /may use Two approval-required/.test(m[5] ?? ""), m[5]);
    check("and taken away again", m[9] && !/may use/.test(m[9]), m[9]);
    check("our own server refuses a link with a reason", /does not support/.test(why.at(-1) ?? ""), why);
    far.close();
    await Promise.all([one.stop(), two.stop(), box.stop()]);
  },
  /** A session that ends is renewed before it does. */
  async renew() {
    const hub = machine("hub", official, base + 1);
    await hub.start();
    const r = await drive(local, base, ["count:1", "is:online", `pair:${hub.url} ${await hub.code()}`, "job", "count:2", "on:1", "is:online"]).done;
    show(r);
    const dir = path.join(local, "userdata/native-client-sessions"), file = path.join(dir, fs.readdirSync(dir)[0]);
    const before = JSON.parse(fs.readFileSync(file, "utf8"));
    check("the official server gave a session bound to a key", r.code === 0 && before.key && before.expiresAt > Date.now() + 1800_000, Object.keys(before));
    fs.writeFileSync(file, JSON.stringify({ ...before, expiresAt: Date.now() + 60_000 }));
    const s = await drive(local, base, ["count:2", "on:1", "is:online", "wait:300"]).done;
    show(s);
    const after = JSON.parse(fs.readFileSync(file, "utf8"));
    check("it was renewed before it ended, with the same key", s.code === 0 && after.token !== before.token && after.key === before.key && after.expiresAt > Date.now() + 1800_000);
    // The server ends the socket of a session that ends, so an open one is renewed too.
    fs.writeFileSync(file, JSON.stringify({ ...after, expiresAt: Date.now() + 330_000 }));
    const t = await drive(local, base, ["count:2", "on:1", "is:online", "wait:35000", "is:online", "machines"]).done;
    show(t);
    const last = JSON.parse(fs.readFileSync(file, "utf8"));
    check("and the new one works, and is renewed while connected", t.code === 0 && last.token !== after.token && last.expiresAt > Date.now() + 1800_000);
    await hub.stop();
  },
};

await parts[part]();
const left = await until(() => (running(new RegExp(root)).length === 0 ? "none" : undefined), 6000);
check("nothing is left running", left === "none", running(new RegExp(root)).map((p) => p.command.slice(0, 120)));
if (process.env.KEEP) console.log(`left to look at: ${root}`);
finish(process.env.KEEP ? path.join(root, "nothing") : root);
