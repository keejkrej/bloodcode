// Runs a server on a home of its own in a temporary folder, and talks to it as a client does.
// Used by the checks beside it.
import { execFile, execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

export const windows = process.platform === "win32";

export const pause = (ms) => new Promise((done) => setTimeout(done, ms));

/** Unblock a check and cancel the outstanding RPC even if the server never returns its exit. */
export async function boundedCall(request, timeoutMs) {
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(request.tag + " timed out."));
      try { request.stop(); } catch { /* The socket closed first. */ }
      request.end({ _tag: "Failure", cause: [{ _tag: "Fail", error: { _tag: "TimedOut" } }] });
    }, timeoutMs);
  });
  try { return await Promise.race([request.ended, deadline]); }
  finally { clearTimeout(timer); }
}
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
  // The native one also replaces short names such as `RUNNER~1`, which programs do not print back.
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "t3-check-")));
  const repo = path.join(root, "repo");
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  return { root, repo, home: path.join(root, "home") };
}

/** Removes the folder, reports, and ends this process: 1 for a failure, 3 if something stayed open. */
export function finish(root) {
  // Windows keeps a folder for a moment after the last program in it has ended.
  try {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  } catch (error) {
    check(`the temporary folder ${root} can be removed`, false, error.message);
  }
  const open = unsure === 0 ? "" : `${unsure} inconclusive`;
  console.log(failures > 0 ? [`${failures} failed`, open].filter(Boolean).join(", ") : open || "all passed");
  process.exit(failures > 0 ? 1 : unsure > 0 ? 3 : 0);
}

/** What programs on Windows cannot do without. None of it is about the user's own files. */
export const WINDOWS_NEEDS = ["SystemRoot", "SystemDrive", "windir", "ComSpec", "PATHEXT", "ProgramFiles", "ProgramFiles(x86)", "ProgramW6432", "ProgramData", "USERNAME", "USERDOMAIN",
  "COMPUTERNAME", "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE", "PSModulePath"];

/**
 * What a server gets from this shell. The rest stays out: an agent that inherits the address of a
 * terminal multiplexer or of another agent's session can reach it.
 */
const passed = ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "LC_ALL", "TERM", "TMPDIR", "CODEX_HOME", "CLAUDE_CONFIG_DIR", "T3CODE_CLIENT_DIR", "BLOODCODE_CLIENT_DIR",
  ...(windows ? WINDOWS_NEEDS : []), ...(windows ? ["USERPROFILE", "APPDATA", "LOCALAPPDATA", "TEMP", "TMP", "T3CODE_TERMINAL_SHELL", "BLOODCODE_TERMINAL_SHELL"] : [])];
const environment = (home) => ({
  ...Object.fromEntries(passed.filter((name) => process.env[name]).map((name) => [name, process.env[name]])),
  DO_NOT_TRACK: "1",
  T3CODE_TELEMETRY_ENABLED: "false",
  T3CODE_HOME: home, BLOODCODE_HOME: home,
});

export const powershell = windows ? path.join(process.env.SystemRoot ?? "C:\\Windows", "System32/WindowsPowerShell/v1.0/powershell.exe") : "";
const quiet = { encoding: "utf8", windowsHide: true, maxBuffer: 1 << 26 };
// Discover ancestry and birth times first. Only the second, PID-restricted query may read arguments.
function listing(ids) {
  const fields = "ProcessId,ParentProcessId,CreationDate" + (ids ? ",CommandLine" : "");
  const where = ids ? " WHERE " + ids.map((pid) => `ProcessId=${pid}`).join(" OR ") : "";
  // Encode the selected command lines before PowerShell writes through an old code page.
  const command = ids ? " + ' ' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string]$_.CommandLine))" : "";
  return ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command",
    `Get-CimInstance -Query 'SELECT ${fields} FROM Win32_Process${where}' -ErrorAction Stop | Where-Object { $null -ne $_.CreationDate } | ForEach-Object { ('{0} {1} {2}' -f $_.ProcessId, $_.ParentProcessId, $_.CreationDate.Ticks)${command} }`];
}
const listed = (out) => out.split("\n").filter((line) => line.trim()).map((line) => {
  const [pid, parent, born, command] = line.trim().split(" ");
  if (![pid, parent, born].every((field) => /^\d+$/.test(field))) throw new Error("Invalid process metadata");
  return { pid, parent, born, ...(command && { command: Buffer.from(command, "base64").toString("utf8") }) };
});

function stat(pid) {
  const line = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
  // The name can contain spaces and parentheses. The remaining fields start at field 3.
  const fields = line.slice(line.lastIndexOf(")") + 2).split(" ");
  if (fields[0] !== "Z") return { pid, parent: fields[1], born: fields[19] };
}
const same = (a, b) => a && b && a.pid === b.pid && a.parent === b.parent && a.born === b.born;
function linuxTable(targets) {
  const rows = [];
  for (const pid of targets?.keys() ?? fs.readdirSync("/proc").filter((name) => /^\d+$/.test(name))) {
    try {
      const row = stat(pid);
      if (!row) continue;
      if (targets) {
        if (!same(row, targets.get(pid))) continue;
        row.command = fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").replace(/\0+$/, "").replaceAll("\0", " ");
        if (!same(row, stat(pid))) continue;
      }
      rows.push(row);
    } catch (error) {
      // A process may end, or belong to an inaccessible namespace.
      if (!["ENOENT", "ESRCH", "EACCES", "EPERM"].includes(error.code)) throw error;
    }
  }
  return rows;
}

function table(selected) {
  if (selected?.length === 0) return [];
  const targets = selected && new Map(selected.map((p) => [p.pid, p]));
  if (process.platform === "linux") return linuxTable(targets);
  const ids = targets && [...targets.keys()];
  const columns = "pid=,ppid=,lstart=";
  const args = ids ? ["-ww", "-p", ids.join(","), "-o", columns + ",command="] : ["-axo", columns];
  const result = spawnSync(windows ? powershell : "ps", windows ? listing(ids) : args,
    { ...quiet, timeout: 20000, env: { ...process.env, LC_ALL: "C", TZ: "UTC" } });
  // ps exits 1 if all selected processes disappeared.
  if (!windows && ids && result.status === 1 && !result.stdout && !result.stderr) return [];
  if (result.error || result.status !== 0 || result.stderr || (!ids && !result.stdout.trim())) throw new Error("Process listing failed");
  const rows = windows ? listed(result.stdout) : result.stdout.split("\n").filter(Boolean).map((line) => {
    const match = line.trim().match(/^(\d+)\s+(\d+)\s+(\w+\s+\w+\s+\d+\s+\d+:\d+:\d+\s+\d{4})(?:\s+(.*))?$/);
    if (!match) throw new Error("Invalid process metadata");
    const [, pid, parent, date, command] = match;
    const born = Date.parse(date + " UTC");
    if (!Number.isFinite(born)) throw new Error("Invalid process start time");
    return { pid, parent, born, command };
  });
  return targets ? rows.filter((p) => same(p, targets.get(p.pid)) && p.command !== undefined) : rows;
}

const tracked = new Set();
const identity = (p) => `${p.pid}:${p.born}`;
/** Follow only an explicitly registered ChildProcess and children reached through its live ancestry.
 * Keep birth times for detached processes. A PID or a matching argument alone never establishes ownership. */
export function trackChild(child) {
  const pid = String(child.pid), seen = new Set();
  const ended = () => child.exitCode !== null || child.signalCode !== null;
  let born;
  function tree(rows) {
    if (ended()) return [];
    const root = rows.find((p) => p.pid === pid && p.parent === String(process.pid));
    if (!root) return [];
    // The argument check may supply its own PID/PPID-only rows.
    if (root.born !== undefined) {
      born ??= root.born;
      if (root.born !== born) return [];
    }
    const found = new Map([[pid, root]]);
    for (let grew = true; grew;) {
      grew = false;
      for (const p of rows) {
        const parent = found.get(p.parent);
        if (!parent || found.has(p.pid)) continue;
        // On Windows a recycled parent number can still be recorded on an older orphan.
        if (parent.born !== undefined && BigInt(p.born) < BigInt(parent.born)) continue;
        found.set(p.pid, p);
        grew = true;
      }
    }
    return [...found.values()];
  }
  function remember(rows = table()) {
    const members = tree(rows);
    for (const p of members.slice(1)) seen.add(identity(p));
    return members;
  }
  function live(rows = table()) {
    const [root] = remember(rows);
    const left = rows.filter((p) => seen.has(identity(p)));
    if (ended() && !left.length) tracked.delete(live);
    return root ? [root, ...left] : left;
  }
  tracked.add(live);
  // A list takes about a second on Windows. The periodic sample never needs command lines.
  const later = () => !ended() && execFile(powershell, listing(), { ...quiet, timeout: 20000 }, (error, out) => {
    if (!error) remember(listed(out));
    if (!ended()) setTimeout(later, 500).unref();
  });
  if (windows) later();
  else {
    const timer = setInterval(remember, 300).unref();
    child.once("exit", () => clearInterval(timer));
  }
  return {
    seen, remember,
    family: (rows) => tree(rows ?? table(remember())).slice(1),
    leftovers: () => live().filter((p) => p.pid !== pid),
  };
}

export function running(pattern) {
  if (!tracked.size) return [];
  const rows = table();
  return table([...tracked].flatMap((live) => live(rows))).filter((p) => pattern.test(p.command));
}

/**
 * Asks a program to stop, or ends it. Windows knows no signals, and Node ends a program there
 * whichever one is sent, so Ctrl+C is pressed in the hidden console that the program has to itself.
 */
export function send(child, signal) {
  // Once Node knows that it ended, Windows may give its number to another program.
  if (child.exitCode !== null || child.signalCode !== null) return;
  if (!windows || signal === "KILL") return void child.kill(`SIG${signal}`);
  try {
    execFileSync(powershell, ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", fileURLToPath(new URL("platforms/ctrl-c.ps1", import.meta.url)), String(child.pid)], quiet);
  } catch (error) {
    check("Ctrl+C can be sent", false, error.message);
  }
}

/**
 * `settings` is written before the first start; T3_CHECK_SETTINGS names a file to use when a check
 * has none of its own.
 * `extra` is added to the server's environment, or replaces parts of it.
 */
export async function startServer(binary, port, { root, home, settings, extra = {}, callTimeoutMs = 0 }) {
  binary = path.resolve(binary);
  const file = path.join(home, "userdata", "settings.json");
  if (!settings && process.env.T3_CHECK_SETTINGS) settings = JSON.parse(fs.readFileSync(process.env.T3_CHECK_SETTINGS, "utf8"));
  if (settings && !fs.existsSync(file)) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(settings));
  }
  const origin = `http://127.0.0.1:${port}`;
  const env = { ...environment(home), ...extra };
  const child = spawn(binary, ["serve", "--host", "127.0.0.1", "--port", port, "--base-dir", home], { cwd: root, env, stdio: "ignore", windowsHide: true });
  // A check that breaks off must not leave its server behind.
  const stopOnExit = () => child.kill("SIGTERM");
  process.once("exit", stopOnExit);
  child.once("exit", () => process.off("exit", stopOnExit));
  const gone = new Promise((done) => child.on("exit", (code, signal) => done(signal ?? code)));
  const { family, remember, leftovers, seen } = trackChild(child);
  let token;
  const signIn = async () => {
    if (!(await until(() => fetch(`${origin}/api/auth/session`).then(() => true, () => false)))) throw new Error("the server did not start");
    // The official server answers before it has let go of its new database.
    let why;
    const issued = await until(() => {
      try {
        return execFileSync(binary, ["auth", "session", "issue", "--base-dir", home, "--json"], { env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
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
  let stopping = false;
  // Without this a check would wait forever for answers that can no longer come.
  socket.onclose = ({ code, reason }) => {
    if (stopping || child.exitCode !== null || child.signalCode !== null) return;
    const waiting = [...open.values()].filter((r) => !r.over);
    check("the server keeps the socket open", false, { code, reason, waiting: waiting.map((r) => r.tag) });
    for (const r of waiting) r.end({ _tag: "Failure", cause: [{ _tag: "Fail", error: { _tag: "SocketClosed" } }] });
  };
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
    const request = { tag, got: [], over: false };
    request.ended = new Promise((done) => (request.end = (exit) => { request.over = true; open.delete(id); done(exit); }));
    request.stop = () => socket.send(JSON.stringify({ _tag: "Interrupt", requestId: id }));
    open.set(id, request);
    socket.send(JSON.stringify({ _tag: "Request", id, tag, payload, headers: [] }));
    return request;
  };

  /** A call that waits this long says what the server does meanwhile, and goes on waiting. */
  const LONG_MS = 90000;
  const explain = async (tag) => {
    const answers = await Promise.race([stream("server.getConfig").ended.then(() => "answers"), pause(5000).then(() => "does not answer")]);
    const members = remember();
    console.log(`     ${tag} has waited ${LONG_MS / 1000} s. The server ${answers} other requests. Its children: ${JSON.stringify(members.slice(1).map((p) => p.pid))}`);
    if (process.platform !== "darwin" || !members.length) return;
    const file = path.join(os.tmpdir(), `t3-waits-${child.pid}.txt`);
    // `sample` itself has hung on macOS.
    execFile("/usr/bin/sample", [String(child.pid), "2", "-file", file], { timeout: 20000 }, (error) => console.log(error ? "     No sample could be taken." : `     Where its threads are: ${file}`));
  };
  const call = (tag, payload) => {
    const request = stream(tag, payload);
    if (callTimeoutMs > 0) return boundedCall(request, callTimeoutMs);
    const late = setTimeout(() => void explain(tag), LONG_MS);
    late.unref();
    return request.ended.finally(() => clearTimeout(late));
  };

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
    pid: child.pid,
    stream,
    ask,
    upload,
    call,
    /** Every process below the server. */
    family,
    /** Stops the server and checks that nothing it started is left anywhere. */
    async stop(signal = "TERM") {
      stopping = true;
      remember();
      const from = Date.now();
      send(child, signal);
      const how = await Promise.race([gone, pause(15000).then(() => "still running")]);
      check(`the server ends on ${windows && signal !== "KILL" ? "Ctrl+C" : `SIG${signal}`} (${how}, ${Date.now() - from} ms)`, how !== "still running");
      await until(() => leftovers().length === 0, 5000);
      // Reported and left alone: only the server is ours to kill.
      const remaining = leftovers().map((p) => p.pid);
      check(`none of the ${seen.size} processes seen below it is left on this machine`, remaining.length === 0, remaining);
      if (how === "still running") send(child, "KILL");
    },
  };
}

/** Stage a synthetic service release. Compute the build ID independently of the launcher. */
export function stageServiceBuild(runtime, release, binary, client) {
  const digest = (file) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  const hash = createHash("sha256").update(`bloodcode-build-v1\0${release}\0${digest(binary)}\0`);
  const names = fs.readdirSync(client, { recursive: true })
    .map((name) => name.split(path.sep).join("/"))
    .sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  for (const name of names) {
    const file = path.join(client, name);
    const info = fs.lstatSync(file);
    if (info.isDirectory()) continue;
    if (!info.isFile() || info.nlink !== 1) throw new Error("Expected an unlinked client file");
    hash.update(`${name}\0${digest(file)}\0`);
  }
  const version = `${release}+blood.${hash.digest("hex")}`;
  const dir = path.join(runtime, "versions", version);
  const program = path.join(dir, windows ? "bloodcode.exe" : "bloodcode");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.copyFileSync(binary, program, fs.constants.COPYFILE_EXCL);
  fs.cpSync(client, path.join(dir, "client"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".install-complete"), version + "\n", { flag: "wx" });
  return { version, program };
}

/** Reproduce the service manager's fixed entry independently of any selected release. */
export function stageServiceLauncher(runtime, binary) {
  const dir = path.join(runtime, "launcher-blood");
  const program = path.join(dir, windows ? "bloodcode.exe" : "bloodcode");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.copyFileSync(binary, program, fs.constants.COPYFILE_EXCL);
  const digest = createHash("sha256").update(fs.readFileSync(program)).digest("hex");
  fs.writeFileSync(path.join(dir, ".install-complete"), `bloodcode-launcher-v1\n${digest}\n`, { flag: "wx" });
  return program;
}
