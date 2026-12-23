// Checks terminals, files, git and the provider list of a server over its real socket, then stops
// the server and looks for processes it left behind.
//
//   node tools/workspace-check.mjs PATH/TO/t3 PORT [TERM|KILL]
//
// It makes its own home and repository in a temporary folder and removes them at the end. Provider
// CLIs are started to read their version and account, but no turn runs.
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const [binary, port, signal = "TERM"] = process.argv.slice(2);
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "t3-check-")));
const home = path.join(root, "home");
const repo = path.join(root, "repo");
const origin = `http://127.0.0.1:${port}`;
const env = { ...process.env, T3CODE_HOME: home };
// Distinct for each port, so that two runs side by side do not see each other's programs.
const nap = (n) => `9${port}${n}`;
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const git = (...args) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" });

let failures = 0;
function check(what, ok, seen) {
  if (!ok) failures += 1;
  console.log(`${ok ? "ok  " : "FAIL"} ${what}${ok || seen === undefined ? "" : `: ${JSON.stringify(seen).slice(0, 400)}`}`);
}
async function until(test, ms = 8000) {
  for (const end = Date.now() + ms; Date.now() < end; await pause(25)) {
    const got = await test();
    if (got) return got;
  }
  return undefined;
}

fs.mkdirSync(repo, { recursive: true });
execFileSync("git", ["init", "-q", "-b", "main", repo]);
fs.writeFileSync(path.join(repo, "a.txt"), "one\n");
fs.writeFileSync(path.join(root, "secret.txt"), "outside\n");
fs.symlinkSync(path.join(root, "secret.txt"), path.join(repo, "link.txt"));
git("add", "a.txt");
git("-c", "user.name=Check", "-c", "user.email=check@example.invalid", "commit", "-qm", "first");

const server = spawn(binary, ["serve", "--host", "127.0.0.1", "--port", port, "--base-dir", home], { cwd: root, env, stdio: "ignore" });
const gone = new Promise((done) => server.on("exit", (code, sig) => done(sig ?? code)));
await until(() => fetch(`${origin}/api/auth/session`).then(() => true, () => false));

// Only a registered project may be written to; registering one belongs to orchestration.
const db = new DatabaseSync(path.join(home, "userdata/statev2.sqlite"));
db.prepare("INSERT INTO projection_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at) VALUES ('p', 'p', ?, '[]', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')").run(repo);
db.close();

const { token } = JSON.parse(execFileSync(binary, ["auth", "session", "issue", "--base-dir", home, "--json"], { env, encoding: "utf8" }));
const { ticket } = await (await fetch(`${origin}/api/auth/websocket-ticket/rpc`, { method: "POST", headers: { authorization: `Bearer ${token}` } })).json();
const socket = new WebSocket(`${origin.replace("http", "ws")}/ws?orchestrationProtocol=2&wsTicket=${encodeURIComponent(ticket)}`);
await new Promise((done, fail) => { socket.onopen = done; socket.onerror = fail; });

const waiting = new Map();
const values = new Map();
let ids = 0;
socket.onmessage = ({ data }) => {
  const parsed = JSON.parse(data);
  for (const m of Array.isArray(parsed) ? parsed : [parsed]) {
    if (m._tag === "Chunk") {
      values.get(m.requestId)?.push(...m.values);
      socket.send(JSON.stringify({ _tag: "Ack", requestId: m.requestId }));
    } else if (m._tag === "Exit") waiting.get(m.requestId)?.(m.exit);
  }
};
function stream(tag, payload = {}) {
  const id = String(++ids);
  const got = [];
  values.set(id, got);
  const ended = new Promise((done) => waiting.set(id, done));
  socket.send(JSON.stringify({ _tag: "Request", id, tag, payload, headers: [] }));
  return { id, got, ended, stop: () => socket.send(JSON.stringify({ _tag: "Interrupt", requestId: id })) };
}
const call = (tag, payload) => stream(tag, payload).ended;
const reason = (exit) => exit.cause?.[0]?.error ?? exit.cause?.[0]?.defect;

// Providers
const config = (await call("server.getConfig")).value;
check("server.getConfig lists providers", config.providers.some((p) => p.driver === "codex") && config.providers.some((p) => p.driver === "claudeAgent"), config.providers);
const refreshed = (await call("server.refreshProviders", {})).value.providers;
console.log("     " + refreshed.map((p) => `${p.instanceId} ${p.status} ${p.version ?? "-"} (${p.models.length} models)`).join(", "));
check("server.refreshProviders reports versions", refreshed.some((p) => p.version), refreshed);

// Terminals
const at = { threadId: "t", terminalId: "one" };
const typed = (data, terminalId = "one") => call("terminal.write", { ...at, terminalId, data });
const opened = await call("terminal.open", { ...at, cwd: repo, cols: 80, rows: 24 });
check("terminal.open runs a shell", opened.value?.status === "running" && opened.value.pid > 0, opened);
const view = stream("terminal.attach", { ...at, cols: 80, rows: 24 });
const screen = () => view.got.map((v) => v.data ?? v.snapshot?.history ?? "").join("");
await typed("echo made-$((6*7))\r");
check("typed input runs and its output arrives", await until(() => screen().includes("made-42")), screen());
await call("terminal.resize", { ...at, cols: 101, rows: 33 });
await typed("stty size\r");
check("terminal.resize reaches the shell", await until(() => screen().includes("33 101")), screen());
await typed("pwd -P\r");
check("the shell starts in the asked folder", await until(() => screen().includes(`${repo}\r\n`)), screen());
await typed(`sleep ${nap(1)}\r`);
const sleeper = (n) => { try { return execFileSync("pgrep", ["-f", `^sleep ${nap(n)}$`], { encoding: "utf8" }).trim(); } catch { return ""; } };
check("a program runs in the terminal", await until(() => sleeper(1)));
await call("terminal.close", { ...at, deleteHistory: true });
check("terminal.close ends the shell and its program", await until(() => !sleeper(1)), sleeper(1));

// Files
const file = { cwd: repo, relativePath: "notes/new.txt" };
const wrote = await call("projects.writeFile", { ...file, contents: "hello\n" });
check("projects.writeFile creates a file", wrote._tag === "Success" && fs.readFileSync(path.join(repo, file.relativePath), "utf8") === "hello\n", wrote);
const read = await call("projects.readFile", file);
check("projects.readFile returns it", read.value?.contents === "hello\n", read);
for (const relativePath of ["../secret.txt", path.join(root, "secret.txt"), "link.txt"]) {
  const name = relativePath.replace(root, "ROOT");
  const seen = await call("projects.readFile", { cwd: repo, relativePath });
  check(`reading ${name} is refused`, seen._tag === "Failure" && reason(seen)._tag === "ProjectReadFileError", seen);
  const put = await call("projects.writeFile", { cwd: repo, relativePath, contents: "x" });
  check(`writing ${name} is refused`, put._tag === "Failure" && fs.readFileSync(path.join(root, "secret.txt"), "utf8") === "outside\n", put);
}

// Git
const watch = stream("subscribeVcsStatus", { cwd: repo });
const first = await until(() => watch.got[0]);
const listed = first?.local?.workingTree?.files?.map((f) => f.path) ?? [];
check("subscribeVcsStatus sends the changes", first?.local?.refName === "main" && listed.includes("notes/"), first);
const status = await call("vcs.refreshStatus", { cwd: repo });
check("vcs.refreshStatus agrees", status.value?.refName === "main" && status.value.hasWorkingTreeChanges, status);
git("switch", "-qc", "other");
check("a switch made outside is noticed", await until(() => watch.got.some((v) => v.local?.refName === "other")), watch.got);
watch.stop();
await watch.ended;
const count = watch.got.length;
git("switch", "-q", "main");
await pause(1500);
check("a dropped subscription goes quiet", watch.got.length === count, watch.got.slice(count));

// Stopping
for (const [n, line] of [["two", `sleep ${nap(2)}\r`], ["three", `sleep ${nap(3)} &\r`]]) {
  await call("terminal.open", { ...at, terminalId: n, cwd: repo, cols: 80, rows: 24 });
  await typed(line, n);
}
check("programs run in two terminals", await until(() => sleeper(2) && sleeper(3)));
const table = () => execFileSync("ps", ["-axo", "pid=,ppid=,command="], { encoding: "utf8" }).trim().split("\n").map((l) => l.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/)).filter(Boolean);
const family = () => {
  const rows = table();
  const found = new Set([String(server.pid)]);
  for (let grew = true; grew; ) { grew = false; for (const [, pid, parent] of rows) if (found.has(parent) && !found.has(pid)) { found.add(pid); grew = true; } }
  found.delete(String(server.pid));
  return rows.filter(([, pid]) => found.has(pid)).map(([, pid, , command]) => ({ pid, command }));
};
const children = family();
const stopping = Date.now();
server.kill(`SIG${signal}`);
const how = await Promise.race([gone, pause(15000).then(() => "still running")]);
check(`the server ends on SIG${signal} (${how}, ${Date.now() - stopping} ms)`, how !== "still running");
const left = () => { const now = table(); return children.filter((c) => now.some(([, pid, , command]) => pid === c.pid && command === c.command)); };
await until(() => left().length === 0, 5000);
check(`none of its ${children.length} child processes is left`, left().length === 0, left());

if (how === "still running") server.kill("SIGKILL");
fs.rmSync(root, { recursive: true, force: true });
console.log(failures === 0 ? "all passed" : `${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
