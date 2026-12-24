// Goes back and forth between servers on one home, as a person who tries ours would: the older
// official release, ours, the newer official one, ours. At every switch work is left waiting: a turn
// that was cut, queued messages, an open question and a task that came due in between. The server
// that did not get its turn starts on a copy of the home, is told the same, and the answers of both
// are compared: when they come up, and after the same day's work.
// usage: node switches.mjs OUR_T3 OLD_OFFICIAL_T3 OFFICIAL_T3 WORK_DIR PORT
// PORT and the next are used, and both + 1000 for the stand-in models. Source tools/dev-env.sh first.
import { cpSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { execFileSync, spawn } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { bearer, connect } from "./client.mjs";
import { startModel } from "./stand-in.mjs";

const [ours, old, official, workDir, firstPort] = process.argv.slice(2);
const { PATH, USER, HOME, T3CODE_HOME } = process.env;
if (!T3CODE_HOME || /\/\.t3\/?$/.test(T3CODE_HOME)) throw new Error("source tools/dev-env.sh first");
mkdirSync(workDir, { recursive: true });
const work = realpathSync(resolve(workDir));
if (/\/\.t3\/userdata/.test(work) || existsSync(join(work, "0"))) throw new Error("wants a new folder");
const running = new Set();
process.on("exit", () => running.forEach((child) => child.kill("SIGTERM")));
const programs = { ours, old, official };
const MINUTE = 60_000;

class Side {
  constructor(kind, dir, port) { Object.assign(this, { kind, dir, port, home: join(dir, "home"), root: join(dir, "root") }); }
  rows(sql, ...args) {
    const d = new DatabaseSync(join(this.home, "userdata/statev2.sqlite"), { timeout: 5000 });
    try { return d.prepare(sql).all(...args); } finally { d.close(); }
  }
  async up() {
    this.log = join(this.dir, "log");
    mkdirSync(this.home, { recursive: true });
    mkdirSync(join(this.root, "p"), { recursive: true });
    process.env.MODEL_PORT = String(this.port + 1000);
    this.model = await startModel(this.root, this.home);
    // Going on by itself after a restart is a choice that ours does not offer.
    const settings = join(this.home, "userdata/settings.json");
    writeFileSync(settings, JSON.stringify({ ...JSON.parse(readFileSync(settings, "utf8")), continueThreadsAfterServerUpdate: false, telemetryEnabled: false }));
    const env = { HOME, PATH, USER, TMPDIR: process.env.TMPDIR ?? "/tmp", SHELL: "/bin/zsh", T3CODE_HOME: this.home, T3CODE_TELEMETRY_ENABLED: "false", DO_NOT_TRACK: "1", OTEL_SDK_DISABLED: "true" };
    if (this.kind === "ours") env.T3CODE_CLIENT_DIR = join(dirname(official), "client");
    const file = openSync(this.log, "w", 0o600);
    this.began = new Date().toISOString();
    this.child = spawn(programs[this.kind], ["serve", "--host", "127.0.0.1", "--port", String(this.port), "--base-dir", this.home, "--no-browser", join(this.root, "p")], { env, stdio: ["ignore", file, file] });
    running.add(this.child);
    this.gone = new Promise((done) => this.child.on("exit", () => (running.delete(this.child), done())));
    for (let i = 0; ; i++) {
      const pairing = /(?:token=|Token: )([A-Za-z0-9]+)/.exec(readFileSync(this.log, "utf8"))?.[1];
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
  async down() {
    this.child.kill("SIGTERM");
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
      SELECT 1 FROM orchestration_v2_projection_runs WHERE status IN ('preparing', 'starting', 'running', 'waiting') AND thread_id <> 'asks'
      UNION ALL SELECT 1 FROM orchestration_v2_projection_runs WHERE status = 'queued' AND COALESCE(json_extract(payload_json, '$.queueHeld'), 0) = 0
      UNION ALL SELECT 1 FROM orchestration_v2_effect_outbox WHERE status IN ('pending', 'running')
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

const model = { instanceId: "codex", model: "gpt-6-luna" };
const task = (id, more = {}) => ({ id, title: `Task ${id}`, prompt: `Do ${id}`, enabled: true, schedule: { type: "interval", everyMs: 60 * MINUTE }, projectId: "p", workspaceStrategy: { type: "root" }, modelSelection: model, runtimeMode: "full-access", interactionMode: "default", ...more });
const threads = { talk: {}, queue: {}, asks: { interactionMode: "plan" }, tasks: {}, quiet: {} };

async function begin(s) {
  // A repository of its own: checkpoints are refs, and must not land in one that the work folder lies in.
  const git = (...args) => execFileSync("git", ["-C", join(s.root, "p"), "-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "core.hooksPath=/dev/null", ...args]);
  git("init", "-q");
  writeFileSync(join(s.root, "p", "a.txt"), "one\n");
  git("add", "a.txt");
  git("commit", "-q", "-m", "first");
  await s.call("projects.mutate", { commandId: "project", projectId: "p", type: "project.create", title: "p", workspaceRoot: join(s.root, "p") });
  for (const [id, more] of Object.entries(threads)) await s.command("thread.create", id, `new-${id}`, { createdBy: "user", creationSource: "web", projectId: "p", title: id, modelSelection: model, runtimeMode: "full-access", interactionMode: "default", branch: null, worktreePath: null, ...more });
  await Promise.all(["talk", "queue", "quiet"].map((id) => s.say(id, `first-${id}`, `hello ${id}`)));
  await s.quiet();
  await s.call("scheduledTasks.upsert", task("hourly", { threadId: "tasks" }));
}
/** What a person does with what the last server left, then something new. */
async function goOn(s, day) {
  const open = s.questions();
  for (const q of open) await s.command("runtime-request.respond", "asks", `answer-${day}`, { requestId: q.id, answers: { color: "Blue" }, createdBy: "user", creationSource: "web" });
  await s.until("the question is answered", () => s.questions().length === 0);
  // Any message of the user lets the held ones go on after it.
  await Promise.all([s.say("talk", `talk-${day}`, `hello again ${day}`), s.say("queue", `queue-${day}`, `go on ${day}`)]);
  await s.command("thread.metadata.update", "quiet", `rename-${day}`, { title: `quiet ${day}` });
  await s.until("the queue is empty", () => s.runs("queue").every((r) => r !== "queued"));
  await s.until("the asking is over", () => s.runs("asks").every((r) => !["queued", "preparing", "starting", "running", "waiting"].includes(r)));
  await s.quiet();
}
/** Work in the middle of which the server stops. */
async function leave(s, day) {
  await s.say("asks", `ask-${day}`, `ASK ${day}`);
  await s.until("the question came", () => s.questions().length > 0);
  await s.say("queue", `slow-${day}`, `SLOW ${day}`);
  await s.until("a turn runs", () => s.rows("SELECT 1 FROM orchestration_v2_projection_provider_turns WHERE thread_id = 'queue' AND status = 'running'").length > 0);
  for (const n of [1, 2]) await s.say("queue", `wait-${day}-${n}`, `waiting ${day} ${n}`, { dispatchMode: { type: "queue_after_active" } });
}
/** The hourly task came due while no server ran. */
const pass = (s) => s.rows("UPDATE scheduled_tasks SET next_run_at = ? WHERE task_id = 'hourly'", new Date(Date.now() - 5 * MINUTE).toISOString());

const differences = (a, b, path = "", found = []) => {
  if (JSON.stringify(a) === JSON.stringify(b)) return found;
  if (a && b && typeof a === "object" && typeof b === "object" && Array.isArray(a) === Array.isArray(b)) {
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) differences(a[key], b[key], `${path}.${key}`, found);
  } else found.push([path, a, b]);
  return found;
};
const short = (v) => JSON.stringify(v)?.slice(0, 160);
/** Differences that are understood, and why they are no fault. */
const KNOWN = [
  [/providerSessions\.\d+\.(status|createdAt|updatedAt)$/, "the official's one process serves every thread, so a thread that rests has a session, too"],
  [/providerThreads\.\d+\.nativeMetadata$/, "ours notes the title that Codex was told"],
  [/providerThreads\.\d+\.contextUsage$/, "ours stores it with a conversation's first turn, the official with a later one"],
  [/turnTokenUsage\.models$/, "ours does not name the models of a turn yet"],
];
let bad = 0;
const compare = (what, theirs, mine) => {
  const all = differences(theirs, mine);
  const found = all.filter(([path]) => !KNOWN.some(([known]) => known.test(path)));
  bad += found.length;
  writeFileSync(join(work, `${what.replace(/[^a-z0-9]+/gi, "-")}.json`), JSON.stringify(all.map(([path, official, ours]) => ({ path, official, ours })), null, 1));
  console.log(`${what}: ${Object.keys(theirs).length} answers, ${found.length} differences, ${all.length - found.length} known`);
  for (const [path, a, b] of found.slice(0, 40)) console.log(`  ${path}\n    official ${short(a)}\n    ours     ${short(b)}`);
};

const port = Number(firstPort);
let side = new Side("old", join(work, "0"), port);
await side.up();
await begin(side);
await leave(side, 0);
await side.down();
pass(side);
console.log("0: the older official release began");
const stops = [["ours", "official"], ["official", "ours"], ["ours", "official"]];
for (const [i, kinds] of stops.entries()) {
  const day = i + 1;
  const pair = kinds.map((kind, n) => new Side(kind, join(work, `${day}${n ? "-other" : ""}`), port + n));
  const known = side.ids();
  for (const s of pair) {
    cpSync(side.dir, s.dir, { recursive: true, filter: (f) => !/server-(owner|runtime)|\.sock$|\/log$|\/tmp\//.test(f) && (statSync(f).isFile() || statSync(f).isDirectory()) });
    // The home names its folders in full.
    s.known = known;
    // Codex notes the full path of each conversation's file: both would go on in the same one.
    const codex = join(s.root, "one");
    for (const file of [join(s.home, "userdata/statev2.sqlite"), ...readdirSync(codex).filter((f) => f.endsWith(".sqlite")).map((f) => join(codex, f))]) {
      const d = new DatabaseSync(file);
      for (const { name } of d.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND sql NOT LIKE '%VIRTUAL%' AND name NOT LIKE '%fts%' AND name NOT LIKE 'sqlite_%'").all()) {
        for (const c of d.prepare("SELECT name FROM pragma_table_info(?)").all(name).filter((c) => /json|root|path|cwd|folder/.test(c.name))) {
          d.prepare(`UPDATE "${name}" SET "${c.name}" = replace("${c.name}", ?, ?) WHERE instr("${c.name}", ?)`).run(`${side.dir}/`, `${s.dir}/`, `${side.dir}/`);
        }
      }
      d.close();
    }
  }
  const both = await Promise.all(pair.map(async (s) => {
    await s.up();
    await s.until("the late task ran", () => s.rows("SELECT run_count FROM scheduled_tasks WHERE task_id = 'hourly'")[0].run_count >= day);
    await s.quiet();
    await sleep(700);
    const came = await s.told();
    await goOn(s, day);
    await sleep(700);
    const after = await s.told();
    await leave(s, day);
    await s.down();
    return { came, after };
  }));
  const [o, u] = kinds[0] === "official" ? both : [both[1], both[0]];
  compare(`${day}: ${kinds[0]} took over, on arrival`, o.came, u.came);
  compare(`${day}: ${kinds[0]} took over, after the same work`, o.after, u.after);
  side = pair[0];
  pass(side);
}
process.exit(bad ? 1 : 0);
