// Several T3 servers for a check, ours and the official one: each on a fresh home below `root`, on
// loopback, with a stand-in for `claude` and an environment that knows no other home. TLS comes
// from a proxy whose certificate is made here, for whoever is told to trust it.
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import tls from "node:tls";
import { pause, until } from "./test-server.mjs";

export function fleet(root) {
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
    /** Ends every client's session on this machine, as its owner can. Returns how many there were. */
    m.endSessions = () => {
      const auth = (...args) => execFileSync(binary, ["auth", "session", ...args, "--base-dir", home], { env: environment(home), encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
      const all = JSON.parse(auth("list", "--json")), list = Array.isArray(all) ? all : all.sessions;
      for (const s of list) auth("revoke", s.sessionId);
      return list.length;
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
  return { agent, children, environment, homeOf, repoOf, machine, certificate, proxy };
}
