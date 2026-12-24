// Two servers side by side, each on its own home, for scripts that compare them.
import { mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync, spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { bearer, connect, pairingForTest } from "./client.mjs";
import { startModel } from "./stand-in.mjs";

const { PATH, USER, HOME, T3CODE_HOME } = process.env;
if (!T3CODE_HOME || /\/\.t3\/?$/.test(T3CODE_HOME)) throw new Error("source tools/dev-env.sh first");
const running = new Set();
process.on("exit", () => running.forEach((child) => child.kill("SIGTERM")));

/** A server of one kind on a home of its own, with its stand-in model. */
export class Side {
  /** `programs` names the t3 of each kind; `ours` borrows the client next to `official`. */
  constructor(programs, kind, dir, port, settings = {}) { Object.assign(this, { programs, kind, dir, port, settings, home: join(dir, "home"), root: join(dir, "root") }); }
  rows(sql, ...args) {
    const d = new DatabaseSync(join(this.home, "userdata/statev2.sqlite"), { timeout: 5000 });
    try { return d.prepare(sql).all(...args); } finally { d.close(); }
  }
  /** Threads that wait for an answer. */
  waiting = ["asks"];
  async up() {
    this.log = join(this.dir, "log");
    mkdirSync(this.home, { recursive: true });
    mkdirSync(join(this.root, "p"), { recursive: true });
    process.env.MODEL_PORT = String(this.port + 1000);
    this.model = await startModel(this.root, this.home);
    const settings = join(this.home, "userdata/settings.json");
    writeFileSync(settings, JSON.stringify({ ...JSON.parse(readFileSync(settings, "utf8")), telemetryEnabled: false, ...this.settings }));
    const env = { HOME, PATH, USER, TMPDIR: process.env.TMPDIR ?? "/tmp", SHELL: "/bin/zsh", T3CODE_HOME: this.home, BLOODCODE_HOME: this.home, T3CODE_TELEMETRY_ENABLED: "false", DO_NOT_TRACK: "1", OTEL_SDK_DISABLED: "true" };
    if (this.kind === "ours") env.BLOODCODE_CLIENT_DIR = env.T3CODE_CLIENT_DIR = join(dirname(this.programs.official), "client");
    const file = openSync(this.log, "w", 0o600);
    this.began = new Date().toISOString();
    this.child = spawn(this.programs[this.kind], ["serve", "--host", "127.0.0.1", "--port", String(this.port), "--base-dir", this.home, "--no-browser", join(this.root, "p")], { env, stdio: ["ignore", file, file] });
    running.add(this.child);
    this.gone = new Promise((done) => this.child.on("exit", () => (running.delete(this.child), done())));
    for (let i = 0; ; i++) {
      const pairing = pairingForTest(this.log, this.kind === "ours" && this.programs.ours, env);
      if (pairing) {
        this.origin = `http://127.0.0.1:${this.port}`;
        this.token = await bearer(this.origin, join(this.dir, "bearer"), pairing);
        break;
      }
      if (i > 300 || this.child.exitCode !== null) throw new Error(`${this.kind} did not start, see ${this.log}`);
      await sleep(100);
    }
    this.client = await connect(this.origin, this.token);
  }
  async down(signal = "SIGTERM") {
    // The official server is a program that starts another, which would live on.
    const inner = signal === "SIGKILL" && this.kind !== "ours" ? execFileSync("/bin/sh", ["-c", `pgrep -P ${this.child.pid} || true`], { encoding: "utf8" }).split("\n").filter(Boolean) : [];
    this.child.kill(signal);
    for (const pid of inner) try { process.kill(Number(pid), signal); } catch { /* It ended with the other. */ }
    await this.gone;
    this.client.close();
    this.model.close();
    rmSync(join(this.dir, "bearer"), { force: true });
  }
  async until(what, test, limit = 40_000) {
    for (const end = Date.now() + limit; Date.now() < end; await sleep(80)) if (await test()) return;
    throw new Error(`${this.kind} on ${this.dir}: waited in vain until ${what}`);
  }
  async call(tag, input = {}) {
    const exit = await this.client.call(tag, input);
    if (exit._tag !== "Success") throw new Error(`${this.kind} on ${this.dir}: ${tag} ${JSON.stringify(input).slice(0, 200)}: ${JSON.stringify(exit).slice(0, 500)}`);
    return exit.value;
  }
  command(type, id, name, more = {}) { return this.call("orchestration.dispatchCommand", { type, commandId: name, threadId: id, ...more }); }
  say(id, name, text, more = {}) {
    return this.command("message.dispatch", id, name, { createdBy: "user", creationSource: "web", messageId: name, text, attachments: [], dispatchMode: { type: "start_immediately" }, ...more });
  }
  runs(id) { return this.rows("SELECT status FROM orchestration_v2_projection_runs WHERE thread_id = ? ORDER BY ordinal", id).map((r) => r.status); }
  /** Nothing runs, no checkpoint is owed and no task waits for its run. Held messages may stay. */
  quiet() {
    return this.until("all is quiet", () => this.rows(`
      SELECT 1 FROM orchestration_v2_projection_runs WHERE status IN ('preparing', 'starting', 'running', 'waiting') AND thread_id NOT IN (${this.waiting.map((id) => `'${id}'`)})
      UNION ALL SELECT 1 FROM orchestration_v2_projection_runs WHERE status = 'queued' AND COALESCE(json_extract(payload_json, '$.queueHeld'), 0) = 0
      UNION ALL SELECT 1 FROM orchestration_v2_effect_outbox WHERE status IN ('pending', 'running') AND thread_id NOT IN (${this.waiting.map((id) => `'${id}'`)})
      UNION ALL SELECT 1 FROM scheduled_tasks WHERE pending_outcome_message_id IS NOT NULL OR last_run_status = 'running'`).length === 0);
  }
  questions() { return this.rows("SELECT payload_json FROM orchestration_v2_projection_runtime_requests WHERE thread_id = 'asks' AND status = 'pending' ORDER BY rowid").map((r) => JSON.parse(r.payload_json)); }
  /** What a client reads. */
  async told() {
    const get = async (path) => {
      const answer = await fetch(this.origin + path, { headers: { authorization: `Bearer ${this.token}`, "x-t3-orchestration-protocol": "2" } });
      return { status: answer.status, body: await answer.json() };
    };
    const out = { shell: await get("/api/orchestration/shell"), archived: await this.client.call("orchestration.getArchivedShellSnapshot", {}), tasks: await this.client.call("scheduledTasks.list", {}) };
    const names = this.rows("SELECT thread_id FROM orchestration_v2_projection_threads WHERE deleted_at IS NULL ORDER BY thread_id").map((r) => r.thread_id);
    for (const id of names) {
      out[`thread ${id}`] = await this.client.call("orchestration.getThreadProjection", { threadId: id });
      out[`bounded ${id}`] = await get(`/api/orchestration/threads/${encodeURIComponent(id)}/bounded?historyGap=1`);
    }
    for (const query of ["hello", "Answer"]) out[`search ${query}`] = await this.client.call("orchestration.searchThreads", { query });
    for (const key of ["search hello", "search Answer"]) out[key].value?.matches?.sort((x, y) => (`${x.threadId} ${x.snippet}` < `${y.threadId} ${y.snippet}` ? -1 : 1));
    // Two threads that were busy at the same moment have no order of their own.
    out.shell.body.threads.sort((x, y) => (x.id < y.id ? -1 : 1));
    out.heard = this.model.asked.filter((a) => a.kind === "turn").map((a) => a.talk.join("\n")).sort();
    return this.plain(out);
  }
  /** Without what is new on every run: times of this session, random names and this side's folder. */
  plain(value) {
    const recent = (text) => text.replace(/20\d\d-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z/g, (at) => (at >= this.began ? "NOW" : at));
    const known = this.known ?? new Set();
    const names = (text) => text.replaceAll(this.dir, "/work")
      .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (id) => (known.has(id) ? id : "ID"))
      .replace(/\b(msg|fc|call|resp)_\d+\b/g, "$1_N").replace(/(?<=\D)1[78]\d{11}(?=\D)/g, "MS").replace(/(?<=scheduled-task-message%3A\w+%3A)\d+/g, "MS")
      // Ours names a turn after its attempt and starts a process for each thread; the official shares one.
      .replace(/native-turn:(?:turn%3Arun-attempt[\w%-]+|ID)/g, "native-turn:NEW")
      .replace(/provider-session:provider-instance:codex:(?:shared|thread:[\w-]+:[\w-]+)/g, "provider-session:ONE");
    return JSON.parse(names(recent(JSON.stringify(value, (key, v) => (key === "historyCursor" && v ? { ...JSON.parse(Buffer.from(v, "base64url")), seq: 0 } : ["eventLogId", "snapshotSequence", "sequence", "quality"].includes(key) ? undefined : v)))));
  }
  ids() { return new Set(JSON.stringify(this.rows("SELECT payload_json FROM orchestration_v2_projection_turn_items UNION ALL SELECT payload_json FROM orchestration_v2_projection_provider_threads UNION ALL SELECT payload_json FROM orchestration_v2_projection_provider_turns")).match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g) ?? []); }
}

/** Makes the side's project folder a repository of its own: checkpoints are refs, and must not land
 * in one that the work folder lies in. */
export const plant = (s) => {
  const git = (...args) => execFileSync("git", ["-C", join(s.root, "p"), "-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "core.hooksPath=/dev/null", ...args]);
  git("init", "-q");
  writeFileSync(join(s.root, "p", "a.txt"), "one\n");
  git("add", "a.txt");
  git("commit", "-q", "-m", "first");
};

export const differences = (a, b, path = "", found = []) => {
  if (JSON.stringify(a) === JSON.stringify(b)) return found;
  if (a && b && typeof a === "object" && typeof b === "object" && Array.isArray(a) === Array.isArray(b)) {
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) differences(a[key], b[key], `${path}.${key}`, found);
  } else found.push([path, a, b]);
  return found;
};
const short = (v) => JSON.stringify(v)?.slice(0, 160);
/** Differences that are understood, and why they are no fault. */
export const KNOWN = [
  [/providerSessions\.\d+\.(status|createdAt|updatedAt)$/, "the official's one process serves every thread, so a thread that rests has a session, too"],
  [/providerThreads\.\d+\.nativeMetadata$/, "ours notes the title that Codex was told"],
  [/providerThreads\.\d+\.contextUsage$/, "ours stores it with a conversation's first turn, the official with a later one"],
  [/turnTokenUsage\.models$/, "ours does not name the models of a turn yet"],
];

/** Prints how two answers differ, keeps all of it in `folder`, and returns how many are not understood. */
export const compare = (folder, what, theirs, mine) => {
  const all = differences(theirs, mine);
  const found = all.filter(([path]) => !KNOWN.some(([known]) => known.test(path)));
  writeFileSync(join(folder, `${what.replace(/[^a-z0-9]+/gi, "-")}.json`), JSON.stringify(all.map(([path, official, ours]) => ({ path, official, ours })), null, 1));
  console.log(`${what}: ${Object.keys(theirs).length} answers, ${found.length} differences, ${all.length - found.length} known`);
  for (const [path, a, b] of found.slice(0, 40)) console.log(`  ${path}\n    official ${short(a)}\n    ours     ${short(b)}`);
  return found.length;
};
