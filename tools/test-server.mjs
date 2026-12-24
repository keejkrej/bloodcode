// Runs a server on a home of its own in a temporary folder, and talks to it as a client does.
// Used by the checks beside it.
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import http from "node:http";
import path from "node:path";
import zlib from "node:zlib";

export const pause = (ms) => new Promise((done) => setTimeout(done, ms));
/** Waits long enough for a login shell: on a busy Mac one can take ten seconds to start. */
export async function until(test, ms = 25000) {
  for (const end = Date.now() + ms; Date.now() < end; await pause(25)) {
    const got = await test();
    if (got) return got;
  }
  return undefined;
}

/** A PNG whose left half has one colour and whose right half has the other, each as [r, g, b]. */
export function twoColours(left, right, size = 64) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(zlib.crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(size, 0);
  head.writeUInt32BE(size, 4);
  head.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.from([0, ...Array.from({ length: size }, (_, x) => (x < size / 2 ? left : right)).flat()]);
  const rows = Buffer.concat(Array(size).fill(row));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", zlib.deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}

let failures = 0;
let unsure = 0;
/** For a check with a real agent that never got the chance to show what it is about. */
export function inconclusive(what, why) {
  unsure += 1;
  console.log(`??   ${what}: ${why}`);
}
export function check(what, ok, seen) {
  if (!ok) failures += 1;
  console.log(`${ok ? "ok  " : "FAIL"} ${what}${ok || seen === undefined ? "" : `: ${JSON.stringify(seen).slice(0, 400)}`}`);
}

/** A temporary folder with an empty home and an empty git repository. */
export function makeRoot() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "t3-check-")));
  const repo = path.join(root, "repo");
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  return { root, repo, home: path.join(root, "home") };
}

/** Removes the folder, reports, and ends this process: 1 for a failure, 3 if something stayed open. */
export function finish(root) {
  fs.rmSync(root, { recursive: true, force: true });
  const open = unsure === 0 ? "" : `${unsure} inconclusive`;
  console.log(failures > 0 ? [`${failures} failed`, open].filter(Boolean).join(", ") : open || "all passed");
  process.exit(failures > 0 ? 1 : unsure > 0 ? 3 : 0);
}

/**
 * What a server gets from this shell. The rest stays out: an agent that inherits the address of a
 * terminal multiplexer or of another agent's session can reach it.
 */
const passed = ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "LC_ALL", "TERM", "TMPDIR", "CODEX_HOME", "CLAUDE_CONFIG_DIR", "T3CODE_CLIENT_DIR"];
const environment = (home) => ({
  ...Object.fromEntries(passed.filter((name) => process.env[name]).map((name) => [name, process.env[name]])),
  DO_NOT_TRACK: "1",
  T3CODE_TELEMETRY_ENABLED: "false",
  T3CODE_HOME: home,
});

const table = () => {
  if (process.platform !== "linux") {
    return execFileSync("ps", ["-axo", "pid=,ppid=,command="], { encoding: "utf8" })
      .split("\n")
      .map((line) => line.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/))
      .filter(Boolean)
      .map(([, pid, parent, command]) => ({ pid, parent, command }));
  }
  // A small Linux system may have no `ps`.
  const rows = [];
  for (const pid of fs.readdirSync("/proc").filter((name) => /^\d+$/.test(name))) {
    try {
      const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
      const [state, parent] = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      const command = fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").replace(/\0+$/, "").replaceAll("\0", " ");
      if (state !== "Z") rows.push({ pid, parent, command });
    } catch {
      // It ended meanwhile.
    }
  }
  return rows;
};

export const running = (pattern) => table().filter((p) => pattern.test(p.command));

/**
 * `settings` is written before the first start; T3_CHECK_SETTINGS names a file to use when a check
 * has none of its own. `marks` are commands only this check would run.
 * `extra` is added to the server's environment, or replaces parts of it.
 */
export async function startServer(binary, port, { root, home, settings, marks = [], extra = {} }) {
  binary = path.resolve(binary);
  const file = path.join(home, "userdata", "settings.json");
  if (!settings && process.env.T3_CHECK_SETTINGS) settings = JSON.parse(fs.readFileSync(process.env.T3_CHECK_SETTINGS, "utf8"));
  if (settings && !fs.existsSync(file)) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(settings));
  }
  const origin = `http://127.0.0.1:${port}`;
  const env = { ...environment(home), ...extra };
  const child = spawn(binary, ["serve", "--host", "127.0.0.1", "--port", port, "--base-dir", home], { cwd: root, env, stdio: "ignore" });
  // A check that breaks off must not leave its server behind.
  process.once("exit", () => child.kill("SIGTERM"));
  const gone = new Promise((done) => child.on("exit", (code, signal) => done(signal ?? code)));
  let token;
  const signIn = async () => {
    if (!(await until(() => fetch(`${origin}/api/auth/session`).then(() => true, () => false)))) throw new Error("the server did not start");
    // The official server answers before it has let go of its new database.
    let why;
    const issued = await until(() => {
      try {
        return execFileSync(binary, ["auth", "session", "issue", "--base-dir", home, "--json"], { env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
      } catch (error) {
        why = error;
        return pause(500);
      }
    }, 15000);
    if (!issued) throw why;
    token = JSON.parse(issued).token;
    let answer;
    // The official server says 503 until it has started whole.
    await until(async () => (answer = await fetch(`${origin}/api/auth/websocket-ticket/rpc`, { method: "POST", headers: { authorization: `Bearer ${token}` } })).status !== 503 || pause(300).then(() => false), 15000);
    if (!answer.ok) throw new Error(`no ticket for the socket: ${answer.status}`);
    const { ticket } = await answer.json();
    const socket = new WebSocket(`${origin.replace("http", "ws")}/ws?orchestrationProtocol=2&wsTicket=${encodeURIComponent(ticket)}`);
    await new Promise((done, fail) => { socket.onopen = done; socket.onerror = () => fail(new Error("the socket did not open")); });
    return socket;
  };
  const socket = await signIn().catch(async (error) => {
    // The caller gets no server to stop, so it must not be left running.
    child.kill("SIGTERM");
    if ((await Promise.race([gone, pause(10000).then(() => "running")])) === "running") {
      child.kill("SIGKILL");
      await gone;
    }
    throw error;
  });

  const open = new Map();
  let ids = 0;
  socket.onmessage = ({ data }) => {
    for (const m of [JSON.parse(data)].flat()) {
      const request = open.get(m.requestId);
      if (m._tag === "Chunk") {
        request?.got.push(...m.values);
        socket.send(JSON.stringify({ _tag: "Ack", requestId: m.requestId }));
      } else if (m._tag === "Exit") request?.end(m.exit);
    }
  };
  /** Starts a call. `got` grows as values arrive, and `ended` is its exit. */
  const stream = (tag, payload = {}) => {
    const id = String(++ids);
    const request = { got: [] };
    request.ended = new Promise((done) => (request.end = done));
    request.stop = () => socket.send(JSON.stringify({ _tag: "Interrupt", requestId: id }));
    open.set(id, request);
    socket.send(JSON.stringify({ _tag: "Request", id, tag, payload, headers: [] }));
    return request;
  };

  const call = (tag, payload) => stream(tag, payload).ended;

  const family = () => {
    const rows = table();
    const found = new Set([String(child.pid)]);
    for (let grew = true; grew; ) {
      grew = false;
      for (const { pid, parent } of rows) if (found.has(parent) && !found.has(pid)) { found.add(pid); grew = true; }
    }
    found.delete(String(child.pid));
    return rows.filter(({ pid }) => found.has(pid));
  };
  // A process that leaves the server's tree is remembered from when it was in it.
  const seen = new Map();
  const remember = () => { for (const p of family()) seen.set(`${p.pid} ${p.command}`, p); };
  const watch = setInterval(remember, 300);
  /** Everything on this machine that comes from this check, wherever it hangs in the process tree. */
  const leftovers = () =>
    table().filter((p) => p.pid !== String(process.pid) && p.pid !== String(child.pid) &&
      (seen.has(`${p.pid} ${p.command}`) || p.command.includes(root) || marks.some((mark) => mark.test(p.command))));
  /** Sends a request with its path exactly as given, dots and all, and without a session. */
  const ask = (method, where, { headers = {}, body } = {}) =>
    new Promise((done, failed) => {
      const request = http.request({ host: "127.0.0.1", port, method, path: where, headers: { ...headers, ...(body && { "content-length": body.length }) } }, (answer) => {
        const parts = [];
        answer.on("data", (part) => parts.push(part));
        answer.on("end", () => done({ status: answer.statusCode, headers: answer.headers, body: Buffer.concat(parts) }));
      });
      request.on("error", failed);
      request.end(body);
    });
  /** Stores a file as a client does, and gives what a message says about it. */
  const upload = async (type, name, mimeType, bytes) => {
    const made = (await call("attachments.createUploadUrl", { type, name, mimeType, sizeBytes: bytes.length })).value;
    const sent = await ask("POST", made.relativeUrl, { body: bytes });
    if (sent.status !== 204) throw new Error(`The upload was answered with ${sent.status} ${sent.body}`);
    return { type, id: made.attachmentId, name, mimeType, sizeBytes: bytes.length };
  };
  return {
    /** For requests of this check that are not on the socket. */
    token,
    stream,
    ask,
    upload,
    call,
    /** Every process below the server. */
    family,
    /** Stops the server and checks that nothing it started is left anywhere. */
    async stop(signal = "TERM") {
      remember();
      clearInterval(watch);
      const from = Date.now();
      child.kill(`SIG${signal}`);
      const how = await Promise.race([gone, pause(15000).then(() => "still running")]);
      check(`the server ends on SIG${signal} (${how}, ${Date.now() - from} ms)`, how !== "still running");
      await until(() => leftovers().length === 0, 5000);
      // Reported and left alone: only the server is ours to kill.
      check(`none of the ${seen.size} processes seen below it is left on this machine`, leftovers().length === 0, leftovers());
      if (how === "still running") child.kill("SIGKILL");
    },
  };
}
