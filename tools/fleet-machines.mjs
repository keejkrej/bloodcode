// Several T3 servers for a check, ours and the official one: each on a fresh home below `root`, on
// loopback, with a stand-in for `claude` and an environment that knows no other home. TLS comes
// from a proxy whose certificate is made here, for whoever is told to trust it.
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import tls from "node:tls";
import { pause, until } from "./test-server.mjs";

// A repeatable 60 MiB transfer in a fresh synthetic repository. Its byte pattern
// makes missing, reordered or duplicated blocks visible even at the expected size.
export function largeFile(repo) {
  const file = path.join(repo, "large.dmg"), fd = fs.openSync(file, "wx", 0o600);
  try {
    const b = Buffer.alloc(1024 * 1024);
    for (let i = 0; i < 60; i++) {
      for (let k = 0; k < b.length; k += 4) b.writeUInt32LE(Math.imul(i * b.length + k, 2654435761) >>> 0, k);
      fs.writeFileSync(fd, b);
    }
  } finally { fs.closeSync(fd); }
  return file;
}

// Keep one-use credentials out of argv and the probe's progress log.
export function startProbe(probe, program, home, port, steps, cwd, env) {
  const lines = [];
  const commands = steps.map((step) => {
    if (!step.startsWith("pair:")) return step;
    if (/[\r\n]/.test(step) || Buffer.byteLength(step) > 8192) throw new Error("Invalid pairing step");
    lines.push(step.slice(5) + "\n");
    return "pair-stdin";
  });
  const child = spawn(probe, [program, home, port, ...commands], { cwd, env, stdio: ["pipe", "ignore", "pipe"] });
  child.stdin.end(lines.join(""));
  return child;
}

export function fleet(root, observe) {
  const agent = path.resolve(import.meta.dirname, "../desktop/src/shell/stand_in_claude.mjs");
  if (!fs.existsSync(agent)) throw new Error("the stand-in is missing");
  const children = new Set();
  // Observe only the checks that ask for a descendant audit. Each restart has its own handle.
  const register = (child) => {
    children.add(child);
    child.once("exit", () => children.delete(child));
    return observe?.(child);
  };
  process.once("exit", () => children.forEach((c) => c.kill("SIGKILL")));

  const passed = ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "TMPDIR"];
  const environment = (home) => ({
    ...Object.fromEntries(passed.filter((n) => process.env[n]).map((n) => [n, process.env[n]])),
    HOME: root, DO_NOT_TRACK: "1", OTEL_SDK_DISABLED: "true", T3CODE_TELEMETRY_ENABLED: "false",
    T3CODE_HOME: home + "-reference", BLOODCODE_HOME: home,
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
    let observer;
    m.start = async () => {
      m.child = spawn(binary, ["serve", "--host", "127.0.0.1", "--port", port, "--base-dir", home, "--no-browser"], { cwd: root, env: { ...environment(home), ...env }, stdio: "ignore" });
      observer = register(m.child);
      m.gone = new Promise((done) => m.child.once("exit", done));
      if (!(await until(() => fetch(`${m.url}/.well-known/t3/environment`).then((r) => r.ok, () => false)))) throw new Error(`${name} did not start`);
    };
    m.stop = async (signal = "SIGTERM") => {
      try { observer?.remember(); }
      finally {
        m.child.kill(signal);
        await Promise.race([m.gone, pause(10000)]);
      }
    };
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
  async function proxy(host, listen, port, cert, how = {}) {
    const p = { bytes: 0, sockets: new Set() };
    p.server = tls.createServer({ key: fs.readFileSync(cert.key), cert: fs.readFileSync(cert.pem), ...how }, (from) => {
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
      // On clean EOF pipe() is still flushing the last TLS records to the desktop.
      // Destroying both sockets on the upstream close can truncate large downloads.
      from.on("error", () => from.destroy());
      to.on("error", () => to.destroy());
      from.on("close", () => { p.sockets.delete(from); to.destroy(); });
      to.on("close", () => { if (!to.readableEnded) from.destroy(); });
    });
    p.server.on("tlsClientError", () => {});
    await new Promise((done) => p.server.listen(listen, host, done));
    p.close = () => { p.sockets.forEach((s) => s.destroy()); p.server.close(); };
    return p;
  }
  /** Answers whatever comes with `bytes`, and hangs up. */
  async function parrot(listen, bytes) {
    const observed = { clientHello: false, applicationData: false };
    const server = net.createServer((s) => {
      s.on("error", () => {});
      let pending = Buffer.alloc(0);
      s.on("data", (chunk) => {
        pending = Buffer.concat([pending, chunk]);
        while (pending.length >= 5) {
          // Handshake and alert records only. No cleartext HTTP, encrypted application
          // records or early data should ever reach one of these fake endpoints.
          if (pending[0] !== 0x16 && pending[0] !== 0x15) { observed.applicationData = true; break; }
          const n = pending.readUInt16BE(3) + 5;
          if (pending.length < n) break;
          if (pending[0] === 0x16 && pending[5] === 1) observed.clientHello = true;
          pending = pending.subarray(n);
        }
      });
      s.once("data", () => s.end(bytes));
    });
    await new Promise((done) => server.listen(listen, "127.0.0.1", done));
    return Object.assign(observed, { close: () => server.close() });
  }

  /** Passes everything on to `port` and notes what goes through each WebSocket: in `calls`, every
   *  request with the sizes and kinds of what came back. `cut` ends all connections. */
  async function tap(listen, port) {
    const t = { calls: [], sockets: new Set(), rounds: 0 };
    t.server = net.createServer((from) => {
      const to = net.connect(port, "127.0.0.1"), calls = new Map();
      let socket = false;
      const messages = (take) => {
        let rest = Buffer.alloc(0), begun = false, said = [], held = "";
        return (d) => {
          rest = Buffer.concat([rest, d]);
          if (!begun) {
            const end = rest.indexOf("\r\n\r\n");
            if (end < 0) return;
            begun = true;
            if (/^upgrade: *websocket/im.test(rest.toString("latin1", 0, end))) { if (!socket) t.rounds += 1; socket = true; }
            rest = rest.subarray(end + 4);
          }
          if (!socket) return;
          for (;;) {
            if (rest.length < 2) return;
            const short = rest[1] & 127, masked = rest[1] >> 7, at = short === 127 ? 10 : short === 126 ? 4 : 2;
            if (rest.length < at + 4 * masked) return;
            const size = short === 127 ? Number(rest.readBigUInt64BE(2)) : short === 126 ? rest.readUInt16BE(2) : short, body = at + 4 * masked;
            if (rest.length < body + size) return;
            const data = Buffer.from(rest.subarray(body, body + size)), last = rest[0] >> 7, kind = rest[0] & 15;
            if (masked) for (let i = 0; i < size; i++) data[i] ^= rest[at + (i & 3)];
            rest = rest.subarray(body + size);
            if (kind > 2) continue;
            said.push(data);
            // A server cuts long messages up; a record separator marks every piece but the last.
            if (last) { const text = Buffer.concat(said).toString(); said = []; if (text[0] === "\x1e") held += text.slice(1); else { take(held + text); held = ""; } }
          }
        };
      };
      const asked = messages((text) => { const m = JSON.parse(text); if (m._tag === "Request") { const c = { round: t.rounds, tag: m.tag, payload: m.payload, items: [] }; calls.set(m.id, c); t.calls.push(c); } });
      const told = messages((text) => { const m = JSON.parse(text); if (m._tag === "Chunk") for (const v of m.values) calls.get(m.requestId)?.items.push({ v, size: JSON.stringify(v).length }); });
      t.sockets.add(from);
      from.on("data", (d) => { to.write(d); asked(d); });
      to.on("data", (d) => { from.write(d); told(d); });
      from.on("end", () => to.end());
      to.on("end", () => from.end());
      for (const s of [from, to]) { s.on("error", () => {}); s.on("close", () => { t.sockets.delete(from); from.destroy(); to.destroy(); }); }
    });
    await new Promise((done) => t.server.listen(listen, "127.0.0.1", done));
    t.cut = () => t.sockets.forEach((s) => s.destroy());
    t.close = () => { t.cut(); t.server.close(); };
    return t;
  }
  /** Passes everything on to `port` like a line of `mbit` megabits a second each way, on which every
   *  byte takes `ms` to arrive. `bytes` counts what came back through it. */
  async function slow(listen, port, ms, mbit) {
    const line = { bytes: 0, sockets: new Set() }, perMs = mbit * 125, free = { up: 0, down: 0 };
    // One line for all: what is sent waits until everything before it has gone through.
    const pass = (way, from, to) => {
      let held = 0;
      // Node can fire independent timers out of order after an event-loop stall.
      // Preserve the TCP byte order, including EOF, with one timer per direction.
      const pending = [];
      const flush = () => {
        while (pending.length) {
          const { due, data } = pending[0], left = due - performance.now();
          if (left > 0) { setTimeout(flush, Math.ceil(left)); return; }
          pending.shift();
          if (!data) { if (!to.destroyed) to.end(); return; }
          held -= data.length;
          if (held <= 262144) from.resume();
          if (!to.destroyed && !to.twin.silent) to.write(data);
        }
      };
      const enqueue = (data) => {
        pending.push({ due: free[way] + ms, data });
        if (pending.length === 1) flush();
      };
      from.on("data", (d) => {
        const now = performance.now(), start = Math.max(now, free[way]);
        free[way] = start + d.length / perMs;
        if (way === "down") line.bytes += d.length;
        held += d.length;
        if (held > 262144) from.pause();
        enqueue(d);
      });
      from.on("end", () => enqueue(null));
    };
    line.server = net.createServer((from) => {
      const to = net.connect(port, "127.0.0.1");
      from.setNoDelay(true); to.setNoDelay(true);
      line.sockets.add(from);
      to.twin = from; from.twin = from;
      pass("up", from, to); pass("down", to, from);
      for (const s of [from, to]) { s.on("error", () => {}); s.on("close", () => { line.sockets.delete(from); setTimeout(() => { from.destroy(); to.destroy(); }, ms * 2 + 2000); }); }
    });
    await new Promise((done) => line.server.listen(listen, "127.0.0.1", done));
    // The network under them is another one now: what is open goes silent without a word.
    line.hush = () => { for (const s of line.sockets) s.silent = true; };
    line.cut = () => line.sockets.forEach((s) => s.destroy());
    line.close = () => { line.cut(); line.server.close(); };
    return line;
  }
  return { slow, agent, children, register, environment, homeOf, repoOf, machine, certificate, proxy, parrot, tap };
}
