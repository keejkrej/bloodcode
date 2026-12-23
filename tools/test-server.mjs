// Runs a server on a home of its own in a temporary folder, and talks to it as a client does.
// Used by the checks beside it.
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const pause = (ms) => new Promise((done) => setTimeout(done, ms));
/** Waits long enough for a login shell: on a busy Mac one can take ten seconds to start. */
export async function until(test, ms = 25000) {
  for (const end = Date.now() + ms; Date.now() < end; await pause(25)) {
    const got = await test();
    if (got) return got;
  }
  return undefined;
}

let failures = 0;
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

/** Removes the folder, reports, and ends this process. */
export function finish(root) {
  fs.rmSync(root, { recursive: true, force: true });
  console.log(failures === 0 ? "all passed" : `${failures} failed`);
  process.exit(failures === 0 ? 0 : 1);
}

const table = () =>
  execFileSync("ps", ["-axo", "pid=,ppid=,command="], { encoding: "utf8" })
    .split("\n")
    .map((line) => line.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/))
    .filter(Boolean)
    .map(([, pid, parent, command]) => ({ pid, parent, command }));

export const running = (pattern) => table().filter((p) => pattern.test(p.command));

export async function startServer(binary, port, { root, home }) {
  const origin = `http://127.0.0.1:${port}`;
  const env = { ...process.env, T3CODE_HOME: home };
  const child = spawn(binary, ["serve", "--host", "127.0.0.1", "--port", port, "--base-dir", home], { cwd: root, env, stdio: "ignore" });
  const gone = new Promise((done) => child.on("exit", (code, signal) => done(signal ?? code)));
  if (!(await until(() => fetch(`${origin}/api/auth/session`).then(() => true, () => false)))) throw new Error("the server did not start");

  const { token } = JSON.parse(execFileSync(binary, ["auth", "session", "issue", "--base-dir", home, "--json"], { env, encoding: "utf8" }));
  const answer = await fetch(`${origin}/api/auth/websocket-ticket/rpc`, { method: "POST", headers: { authorization: `Bearer ${token}` } });
  const { ticket } = await answer.json();
  const socket = new WebSocket(`${origin.replace("http", "ws")}/ws?orchestrationProtocol=2&wsTicket=${encodeURIComponent(ticket)}`);
  await new Promise((done, fail) => { socket.onopen = done; socket.onerror = fail; });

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
  return {
    stream,
    call: (tag, payload) => stream(tag, payload).ended,
    /** Every process below the server. */
    family,
    /** Stops the server and checks that it took everything it started with it. */
    async stop(signal = "TERM") {
      const children = family();
      const from = Date.now();
      child.kill(`SIG${signal}`);
      const how = await Promise.race([gone, pause(15000).then(() => "still running")]);
      check(`the server ends on SIG${signal} (${how}, ${Date.now() - from} ms)`, how !== "still running");
      const left = () => { const now = table(); return children.filter((c) => now.some((p) => p.pid === c.pid && p.command === c.command)); };
      await until(() => left().length === 0, 5000);
      check(`none of its ${children.length} child processes is left`, left().length === 0, left());
      if (how === "still running") child.kill("SIGKILL");
    },
  };
}
