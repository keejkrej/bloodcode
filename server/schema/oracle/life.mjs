// Lets a server live on a home as large as a real one: threads take turn after turn, a client keeps
// opening old threads and searching, and every ten seconds it notes what the server uses.
// usage: node life.mjs T3 HOME_DATABASE PORT SECONDS [THREADS_AT_ONCE [TURNS_PER_THREAD [SETTINGS]]] > samples.jsonl
// HOME_DATABASE comes from `long.py FROM OUT 330`; the server works on a copy in a temporary folder.
// PAUSE=SECONDS rests that long after each turn, and looks and measures once a minute.
// The turns come from this file itself, which stands in for Codex and reaches no provider.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { check, finish, makeRoot, pause, startServer, until } from "../../../tools/test-server.mjs";

const me = fileURLToPath(import.meta.url);
if (process.argv[2] === "codex") await standIn();
const [t3, database, port, seconds, wide = "8", length = "40", more = "{}"] = process.argv.slice(2);
if (!seconds) { console.error("usage: node life.mjs T3 HOME_DATABASE PORT SECONDS [THREADS_AT_ONCE [TURNS_PER_THREAD [SETTINGS]]]"); process.exit(2); }

const rest = Number(process.env.PAUSE ?? 0) * 1000;
const place = makeRoot();
const { root, repo, home } = place;
execFileSync("git", ["-C", repo, "-c", "user.name=Check", "-c", "user.email=check@example.invalid", "commit", "-q", "--allow-empty", "-m", "first"]);
const program = path.join(root, "stand-in-codex");
fs.writeFileSync(program, `#!/bin/sh\nexec '${process.execPath}' '${me}' codex "$@"\n`, { mode: 0o755 });
fs.mkdirSync(path.join(home, "userdata"), { recursive: true });
const file = path.join(home, "userdata", "statev2.sqlite");
fs.copyFileSync(database, file, fs.constants.COPYFILE_FICLONE);
const instance = (enabled) => ({ enabled, environment: [{ name: "CODEX_HOME", value: path.join(root, "codex-home") }], config: { binaryPath: program } });
const settings = { providerInstances: { codex: { driver: "codex", ...instance(true) }, claudeAgent: { driver: "claudeAgent", enabled: false } }, titleGenerationEnabled: false, ...JSON.parse(more) };
const server = await startServer(t3, Number(port), { root, home, settings, extra: { CODEX_HOME: path.join(root, "codex-home") } });
const pid = execFileSync("lsof", ["-nP", "-t", `-iTCP:${port}`, "-sTCP:LISTEN"], { encoding: "utf8" }).trim().split("\n")[0];

const modelSelection = { instanceId: "codex", model: "stand-in", options: [] };
const times = { send: [], open: [], search: [], turn: [] };
const timed = async (kind, work) => { const from = performance.now(); const got = await work(); times[kind].push(performance.now() - from); return got; };
const dispatch = (command) => server.call("orchestration.dispatchCommand", command);
const took = await dispatch({ type: "message.dispatch", commandId: "none", threadId: "none", messageId: "none", text: "", attachments: [], dispatchMode: { type: "start_immediately" }, createdBy: "user", creationSource: "web" });
check("a wrong command is refused", took._tag === "Failure", took);
await server.call("projects.mutate", { type: "project.create", commandId: "life-project", projectId: "life", title: "Life", workspaceRoot: repo });

const over = Date.now() + Number(seconds) * 1000;
let [turns, failed, chats] = [0, 0, 0];
async function live(slot) {
  for (let n = 0; Date.now() < over; n++) {
    const threadId = `life-${slot}-${n}`;
    chats += 1;
    await dispatch({ type: "thread.create", commandId: threadId, threadId, createdBy: "user", creationSource: "web", projectId: "life", title: threadId, modelSelection, runtimeMode: "full-access", interactionMode: "default", branch: null, worktreePath: null });
    const seen = server.stream("orchestration.subscribeThread", { threadId });
    const ended = new Set();
    for (let k = 0; k < Number(length) && Date.now() < over; k++) {
      const messageId = `${threadId}-${k}`;
      const from = performance.now();
      const sent = await timed("send", () => dispatch({ type: "message.dispatch", commandId: messageId, threadId, messageId, text: `Question ${k}`, attachments: [], createdBy: "user", creationSource: "web", dispatchMode: { type: "start_immediately" }, modelSelection }));
      if (sent._tag !== "Success") { failed += 1; if (failed < 4) console.error(JSON.stringify(sent).slice(0, 400)); await pause(200); continue; }
      const done = await until(() => {
        for (const v of seen.got.splice(0)) {
          const e = v.event ?? v;
          if (e.type === "run.updated" && ["completed", "failed", "cancelled", "interrupted"].includes(e.payload?.status)) ended.add(e.payload.status + e.payload.userMessageId);
        }
        return [...ended].find((e) => e.endsWith(messageId));
      }, 30000);
      if (!done?.startsWith("completed")) { failed += 1; if (failed < 4) console.error(`${messageId}: ${done}`); }
      ended.clear();
      times.turn.push(performance.now() - from);
      turns += 1;
      if (rest) await pause(Math.min(rest, Math.max(0, over - Date.now())));
    }
    seen.stop();
  }
}
async function look() {
  const list = server.stream("orchestration.subscribeShell", {});
  for (let n = 0; Date.now() < over; n++) {
    list.got.length = 0;
    const view = server.stream("orchestration.subscribeThread", { threadId: `made-${(n * 12) % 330}` });
    await timed("open", () => until(() => view.got.length > 0, 10000));
    view.stop();
    await timed("search", () => server.call("orchestration.searchThreads", { query: "gamma delta" }));
    await pause(rest ? Math.min(60000, Math.max(0, over - Date.now())) : 1000);
  }
}
const middle = (list, part) => { const s = list.splice(0).sort((x, y) => x - y); return s.length ? Math.round(s[Math.min(s.length - 1, Math.floor(s.length * part))] * 10) / 10 : null; };
const size = (name) => { try { return Math.round(fs.statSync(name).size / 1024) / 1024; } catch { return 0; } };
const sql = (q) => execFileSync("sqlite3", [`file:${file}?mode=ro`, q], { encoding: "utf8" }).trim();
const started = Date.now();
async function measure() {
  for (;;) {
    const [rss, cpu] = execFileSync("ps", ["-o", "rss=,time=", "-p", pid], { encoding: "utf8" }).trim().split(/\s+/);
    const own = process.platform === "darwin" ? /(\d+)([KMG])\S*\s*$/.exec(execFileSync("top", ["-l", "1", "-pid", pid, "-stats", "pid,mem"], { encoding: "utf8" })) : null;
    const [events, eventMb, metadata] = sql("SELECT count(*), round(sum(length(payload_json)) / 1048576.0, 1), (SELECT count(*) FROM orchestration_v2_projection_metadata) FROM orchestration_events").split("|").map(Number);
    const files = execFileSync("lsof", ["-nP", "-p", pid], { encoding: "utf8" }).split("\n").length;
    console.log(JSON.stringify({
      s: Math.round((Date.now() - started) / 1000), turns, failed, chats, rssMb: Math.round(rss / 102.4) / 10, footprintMb: own && Math.round(own[1] * { K: 1 / 1024, M: 1, G: 1024 }[own[2]] * 10) / 10, cpu,
      dbMb: Math.round(size(file)), walMb: Math.round(size(`${file}-wal`) * 10) / 10, events, eventMb, metadata, files, children: server.family().length,
      ...Object.fromEntries(Object.entries(times).flatMap(([k, v]) => { const all = [...v]; v.length = 0; return [[k, middle([...all], 0.5)], [`${k}95`, middle(all, 0.95)]]; })),
    }));
    if (Date.now() >= over) return;
    await pause(Math.min(rest ? 60000 : 10000, Math.max(0, over - Date.now())));
  }
}
await Promise.all([look(), measure(), ...Array.from({ length: Number(wide) }, (_, i) => live(i))]);
check(`${turns} turns, none failed`, failed === 0, failed);
await pause(3000);
await measure();
await server.stop("TERM");
finish(root);

/** Speaks enough of Codex's protocol for turns with three commands and an answer that comes in pieces. */
async function standIn() {
  if (process.argv[3] === "--version") { console.log("codex-cli 0.180.0"); process.exit(0); }
  if (!process.argv.includes("app-server")) process.exit(1);
  const send = (frame) => process.stdout.write(`${JSON.stringify(frame)}\n`);
  const id = `native-${process.pid}`;
  const words = "alpha beta gamma delta epsilon zeta eta theta ".repeat(45);
  let turns = 0;
  const thread = (cwd) => ({ thread: { id, cwd, model: "stand-in", historyMode: "paginated", turns: [] }, model: "stand-in", cwd });
  const answers = {
    initialize: () => ({ userAgent: "stand-in/0.180.0", platformFamily: "unix", platformOs: process.platform }),
    "account/read": () => ({ account: { type: "chatgpt", email: "check@example.invalid", planType: "plus" }, requiresOpenaiAuth: true }),
    "skills/list": () => ({ data: [] }),
    "account/rateLimits/read": () => ({ rateLimits: { primary: null, secondary: null } }),
    "model/list": () => ({ data: [{ id: "stand-in", model: "stand-in", displayName: "Stand-in", hidden: false, isDefault: true, inputModalities: ["text"], supportedReasoningEfforts: [{ reasoningEffort: "low", description: "" }], defaultReasoningEffort: "low" }], nextCursor: null }),
    "config/read": () => ({ config: {}, origins: {} }),
    "thread/start": ({ cwd }) => thread(cwd),
    "thread/resume": ({ cwd }) => thread(cwd),
    "thread/backgroundTerminals/list": () => ({ data: [], nextCursor: null }),
    "turn/start": () => ({ turn: { id: `${id}-turn-${++turns}`, items: [], status: "inProgress", error: null } }),
  };
  async function turn({ threadId, cwd }) {
    const turnId = `${id}-turn-${turns}`;
    const tell = (method, params) => send({ method, params: { threadId, turnId, ...params }, emittedAtMs: Date.now() });
    tell("turn/started", { turn: { id: turnId, items: [], status: "inProgress", error: null } });
    for (let n = 0; n < 3; n++) {
      const run = { type: "commandExecution", id: `${turnId}-run-${n}`, command: `look ${n}`, cwd, processId: null, source: "agent", commandActions: [{ type: "unknown", command: `look ${n}` }] };
      tell("item/started", { item: { ...run, status: "inProgress", aggregatedOutput: null, exitCode: null }, startedAtMs: Date.now() });
      for (let k = 0; k < 4; k++) { await pause(20); tell("item/commandExecution/outputDelta", { itemId: run.id, delta: words }); }
      tell("item/completed", { item: { ...run, status: "completed", aggregatedOutput: words.repeat(4), exitCode: 0 }, completedAtMs: Date.now() });
    }
    const said = { type: "agentMessage", id: `${turnId}-said`, phase: "final_answer" };
    tell("item/started", { item: { ...said, text: "" }, startedAtMs: Date.now() });
    for (let k = 0; k < 30; k++) { await pause(20); tell("item/agentMessage/delta", { itemId: said.id, delta: words.slice(k * 40, k * 40 + 40) }); }
    tell("item/completed", { item: { ...said, text: words.slice(0, 1200) }, completedAtMs: Date.now() });
    tell("thread/tokenUsage/updated", { tokenUsage: { total: { totalTokens: 1010, inputTokens: 1000, cachedInputTokens: 0, outputTokens: 10, reasoningOutputTokens: 0 }, last: { totalTokens: 1010, inputTokens: 1000, cachedInputTokens: 0, outputTokens: 10, reasoningOutputTokens: 0 }, modelContextWindow: 258400 } });
    tell("turn/completed", { turn: { id: turnId, items: [], status: "completed", error: null } });
  }
  for await (const line of readline.createInterface({ input: process.stdin })) {
    const { id: request, method, params } = JSON.parse(line);
    if (request === undefined || !method) continue;
    const answer = answers[method];
    if (!answer) { send({ id: request, error: { code: -32601, message: `the stand-in does not know ${method}` } }); continue; }
    send({ id: request, result: answer(params ?? {}) });
    if (method === "turn/start") turn({ cwd: process.cwd(), ...params });
  }
  process.exit(0);
}
