// Plays `codex app-server` and `claude`, so that agent tools can be checked without a real model.
// Started by the wrappers that `lab.mjs` writes: node stand-in.mjs WORK codex|claude ARGS…
//
// It leaves the MCP servers a session was given in WORK/sessions/THREAD.json, and every prompt in
// WORK/prompts. What a turn does is written in its prompt, one step a line:
//   HOLD name     goes on when the file WORK/go/name is there
//   ASK question  asks the user, and says what was answered
//   APPROVE cmd   asks to run a command, and says what was decided
//   CALL tool {…} calls one of T3's own tools with the credential of this session, and says the answer
//   SAY text      ends the turn with this text
//   FAIL text     ends the turn with an error
// Anything else is answered with "done". While the file WORK/go/refuse is there, Codex takes no prompt.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { mcp } from "./mcp.mjs";

const [work, kind, ...args] = process.argv.slice(2);
const log = (what) => appendFileSync(join(work, "stand-in.log"), `${JSON.stringify({ kind, pid: process.pid, ...what })}\n`);
const write = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

if (args.includes("--version") || args.includes("-v")) {
  console.log(kind === "codex" ? "codex-cli 0.180.0" : "2.1.310 (Claude Code)");
  process.exit(0);
}
if (args[0] === "mcp" || args[0] === "plugin") { console.log("[]"); process.exit(0); }
if (args[0] === "auth" || args[0] === "login") { console.log(JSON.stringify({ loggedIn: true, authMethod: "claude.ai" })); process.exit(0); }
if (kind === "codex" && args.includes("exec")) {
  // Names for threads and branches.
  const to = args[args.indexOf("--output-last-message") + 1];
  writeFileSync(to, JSON.stringify({ title: "Named by the stand-in", branch: "named-by-the-stand-in", needsRefinement: false }));
  process.exit(0);
}
if (kind === "codex" && !args.includes("app-server")) process.exit(1);
log({ started: args.filter((a) => a.length < 200) });

let servers = {};
let thread = process.env.BLOODCODE_THREAD_ID ?? process.env.T3CODE_THREAD_ID ?? "";
const remember = (found, whose = thread) => {
  servers = found;
  mkdirSync(join(work, "sessions"), { recursive: true });
  writeFileSync(join(work, "sessions", `${encodeURIComponent(whose)}.json`), JSON.stringify({ kind, pid: process.pid, servers, at: Date.now() }), { mode: 0o600 });
};
/** Calls a tool as the agent would, over the server this session was given. */
async function callTool(name, input, given) {
  const server = given["t3-code"];
  if (!server) return { error: "no t3-code server" };
  return mcp(server).ask("tools/call", { name, arguments: input });
}

let turns = 0;
/** Follows the steps in a prompt. `voice` says how this provider talks. */
async function perform(prompt, voice, stopped) {
  mkdirSync(join(work, "prompts"), { recursive: true });
  writeFileSync(join(work, "prompts", `${Date.now()}-${process.pid}-${++turns}.json`), JSON.stringify({ thread: voice.thread, prompt, context: voice.context, args, cwd: process.cwd() }));
  // Keep a restarted turn alive long enough to interrupt it in the linked-task checks.
  if (prompt.includes("Continue where you left off.")) {
    while (!stopped() && existsSync(join(work, "go", "hold-continuation"))) await pause(30);
  }
  let last = "done";
  for (const line of prompt.split("\n").map((l) => l.replace(/^(?:Task|Prompt): /, "").trim())) {
    if (stopped()) return;
    const [word, rest = ""] = [line.split(" ", 1)[0], line.slice(line.indexOf(" ") + 1)];
    if (word === "HOLD") while (!stopped() && !existsSync(join(work, "go", rest))) await pause(30);
    else if (word === "ASK") last = `answered: ${await voice.ask(rest)}`;
    else if (word === "APPROVE") last = `decided: ${await voice.approve(rest)}`;
    else if (word === "CALL") {
      const [, tool, input = "{}"] = rest.match(/^(\S+)\s*(.*)$/);
      const answer = await callTool(tool, JSON.parse(input.replaceAll("THIS_THREAD", voice.thread)), voice.servers);
      log({ tool, answer });
      last = `${tool}: ${JSON.stringify(answer.result?.structuredContent ?? answer)}`;
      voice.called(tool, JSON.parse(input), answer);
    } else if (word === "SAY") last = rest;
    else if (word === "FAIL") return voice.fail(rest);
  }
  if (!stopped()) voice.say(last);
}

const lines = createInterface({ input: process.stdin });
process.stdin.on("end", () => process.exit(0));

if (kind === "codex") {
  const pending = new Map();
  let ids = 1000;
  // One process may serve several threads, each with a turn of its own.
  const live = new Map();
  const native = new Map();
  const now = () => Math.floor(Date.now() / 1000);
  const shape = (id, cwd) => ({ id, sessionId: id, extra: null, forkedFromId: null, parentThreadId: null, preview: "", ephemeral: false, section: null, sectionEnteredAt: null, projectId: null, historyMode: "paginated", modelProvider: "openai", model: "gpt-6-luna", reasoningEffort: null, createdAt: now(), updatedAt: now(), recencyAt: now(), status: { type: "idle" }, path: null, cwd, cliVersion: "0.180.0", source: "vscode", threadSource: null, agentNickname: null, agentRole: null, gitInfo: null, name: null, turns: [], environments: [] });
  const ask = (method, params) => new Promise((done) => { const id = ++ids; pending.set(id, done); write({ id, method, params }); });
  const note = (method, params) => write({ method, params, emittedAtMs: Date.now() });
  const load = (p, id) => {
    const config = p.config ?? {};
    const whose = config["shell_environment_policy.set.BLOODCODE_THREAD_ID"] ?? config["shell_environment_policy.set.T3CODE_THREAD_ID"] ?? thread;
    remember(Object.fromEntries(Object.entries(config).filter(([k]) => k.startsWith("mcp_servers.")).map(([k, v]) => [k.slice(12), v])), whose);
    log({ load: Object.keys(p), config: Object.keys(config) });
    native.set(id, { cwd: p.cwd, thread: whose, servers });
    return { thread: shape(id, p.cwd), model: p.model ?? "gpt-6-luna", modelProvider: "openai", serviceTier: null, cwd: p.cwd, runtimeWorkspaceRoots: [p.cwd], instructionSources: [], approvalPolicy: "on-request", approvalsReviewer: "user", sandbox: { type: "readOnly", networkAccess: false }, activePermissionProfile: null, reasoningEffort: null, multiAgentMode: "explicitRequestOnly" };
  };
  const model = (slug, isDefault) => ({ id: slug, model: slug, upgrade: null, upgradeInfo: null, availabilityNux: null, displayName: slug, description: slug, hidden: false, supportedReasoningEfforts: ["low", "medium", "high"].map((reasoningEffort) => ({ reasoningEffort, description: reasoningEffort })), defaultReasoningEffort: "medium", inputModalities: ["text", "image"], supportsPersonality: false, additionalSpeedTiers: [], serviceTiers: [], defaultServiceTier: null, isDefault });
  const answers = {
    initialize: () => ({ userAgent: "stand-in/0.180.0", codexHome: join(work, "codex-home"), platformFamily: "unix", platformOs: "macos" }),
    "config/read": () => ({ config: {}, origins: {} }),
    "account/read": () => ({ account: { type: "apiKey" }, requiresOpenaiAuth: true }),
    "account/rateLimits/read": () => ({ rateLimits: { limitId: null, limitName: null, primary: null, secondary: null, credits: null, planType: null } }),
    "model/list": () => ({ data: [model("gpt-6-luna", true), model("gpt-6-sol", false)], nextCursor: null }),
    "skills/list": (p) => ({ data: (p.cwds ?? []).map((cwd) => ({ cwd, skills: [], errors: [] })) }),
    "plugin/list": () => ({ marketplaces: [], remoteSyncError: null, featuredPluginIds: [] }),
    "thread/start": (p) => load(p, randomUUID()),
    "thread/resume": (p) => load(p, p.threadId),
    "thread/name/set": () => ({}),
    "thread/unsubscribe": () => ({ status: "unsubscribed" }),
    "thread/goal/get": () => ({ goal: null }),
    "thread/read": (p) => ({ thread: shape(p.threadId, native.get(p.threadId)?.cwd ?? work) }),
    "thread/backgroundTerminals/list": () => ({ data: [], nextCursor: null }),
    "turn/steer": (p) => { const text = p.input.map((i) => i.text ?? "").join("\n"); log({ steered: text }); return { turnId: live.get(p.threadId).id }; },
    "turn/interrupt": (p) => {
      const mine = live.get(p.threadId);
      if (mine?.id === p.turnId && !mine.stopped) { mine.stopped = true; finish(mine, "interrupted"); }
      return {};
    },
  };
  const finish = ({ id, threadId }, status, error = null) => {
    note("thread/status/changed", { threadId, status: { type: "idle" } });
    note("turn/completed", { threadId, turn: { id, items: [], itemsView: "notLoaded", status, error, startedAt: now(), completedAt: now(), durationMs: 1 } });
    live.delete(threadId);
  };
  const turn = (p) => {
    const mine = { id: randomUUID(), threadId: p.threadId, stopped: false };
    live.set(p.threadId, mine);
    const where = { threadId: p.threadId, turnId: mine.id };
    const item = (what) => { note("item/started", { item: what, ...where, startedAtMs: Date.now() }); note("item/completed", { item: what, ...where, completedAtMs: Date.now() }); };
    setTimeout(() => {
      note("thread/status/changed", { threadId: p.threadId, status: { type: "active", activeFlags: [] } });
      note("turn/started", { threadId: p.threadId, turn: { id: mine.id, items: [], itemsView: "notLoaded", status: "inProgress", error: null, startedAt: now(), completedAt: null, durationMs: null } });
      const prompt = p.input.map((i) => i.text ?? "").join("\n");
      item({ type: "userMessage", id: randomUUID(), clientId: null, content: [{ type: "text", text: prompt, text_elements: [] }] });
      perform(prompt, {
        context: p.additionalContext,
        thread: native.get(p.threadId)?.thread,
        servers: native.get(p.threadId)?.servers ?? {},
        say: (text) => { item({ type: "agentMessage", id: randomUUID(), text, phase: "final_answer", memoryCitation: null }); finish(mine, "completed"); },
        fail: (message) => finish(mine, "failed", { message, codexErrorInfo: null, additionalDetails: null }),
        called: (tool, input, answer) => item({ type: "mcpToolCall", id: randomUUID(), server: "t3-code", tool, status: "completed", arguments: input, result: answer.result ? { content: answer.result.content, structuredContent: answer.result.structuredContent ?? null } : null, error: null, durationMs: 1 }),
        ask: async (question) => {
          const said = await ask("item/tool/requestUserInput", { ...where, itemId: randomUUID(), questions: [{ id: "q", header: "Stand-in", question, isOther: true, isSecret: false, options: [{ label: "Yes", description: "Do it" }, { label: "No", description: "Leave it" }] }], isBlocking: true, autoResolutionMs: null });
          return JSON.stringify(said.answers?.q?.answers ?? said);
        },
        approve: async (command) => {
          const said = await ask("item/commandExecution/requestApproval", { ...where, itemId: randomUUID(), startedAtMs: Date.now(), reason: null, command, cwd: p.cwd, commandActions: [], environmentId: null });
          return JSON.stringify(said.decision ?? said);
        },
      }, () => mine.stopped).catch((error) => { log({ error: String(error.stack) }); if (live.get(p.threadId) === mine) finish(mine, "failed", { message: String(error), codexErrorInfo: null, additionalDetails: null }); });
    }, 20);
    return { turn: { id: mine.id, items: [], itemsView: "notLoaded", status: "inProgress", error: null, startedAt: null, completedAt: null, durationMs: null } };
  };
  lines.on("line", (line) => {
    const m = JSON.parse(line);
    if (m.method === undefined) { pending.get(m.id)?.(m.result ?? m.error); pending.delete(m.id); return; }
    if (m.id === undefined) return;
    if (m.method === "turn/start" && existsSync(join(work, "go", "refuse"))) { log({ refused: true }); write({ id: m.id, error: { code: -32000, message: "not now" } }); return; }
    if (m.method === "turn/start") { log({ turn: Object.keys(m.params), permissions: [m.params.approvalPolicy, m.params.sandboxPolicy, m.params.model, m.params.effort] }); write({ id: m.id, result: turn(m.params) }); return; }
    const answer = answers[m.method];
    if (!answer) log({ unknown: m.method });
    write(answer ? { id: m.id, result: answer(m.params ?? {}) } : { id: m.id, error: { code: -32601, message: `unknown method ${m.method}` } });
  });
} else {
  const at = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  const session = at("--resume") ?? at("--session-id") ?? randomUUID();
  if (at("--mcp-config")) { try { const c = at("--mcp-config"); remember(JSON.parse(c.startsWith("{") ? c : readFileSync(c, "utf8")).mcpServers ?? {}); } catch (error) { log({ error: String(error) }); } }
  const pending = new Map();
  let greeted = false;
  let live;
  let context = at("--append-system-prompt");
  const usage = { input_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 1 };
  const about = { commands: [], agents: [], output_style: "default", available_output_styles: ["default"], models: [{ value: "default", displayName: "Default", description: "Default" }, { value: "haiku", displayName: "Haiku", description: "Haiku" }], account: { email: "nobody@example.com", subscriptionType: "Claude Max" }, pid: process.pid };
  const emit = (message) => write({ ...message, session_id: session, uuid: randomUUID() });
  const speak = (content, stop = null) => emit({ type: "assistant", message: { model: "claude-haiku-5-5", id: `msg_${randomUUID()}`, type: "message", role: "assistant", content, stop_reason: stop, stop_sequence: null, usage }, parent_tool_use_id: null });
  const result = (more) => emit({ type: "result", subtype: "success", is_error: false, duration_ms: 1, duration_api_ms: 1, num_turns: 1, result: "", stop_reason: "end_turn", total_cost_usd: 0, usage, modelUsage: {}, permission_denials: [], ...more });
  const canUse = (tool, input) => new Promise((done) => {
    const request_id = randomUUID();
    const id = `toolu_${randomUUID()}`;
    speak([{ type: "tool_use", id, name: tool, input }]);
    pending.set(request_id, (said) => { emit({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: said.behavior === "allow" ? "ok" : said.message, is_error: said.behavior !== "allow" }] }, parent_tool_use_id: null }); done(said); });
    write({ type: "control_request", request_id, request: { subtype: "can_use_tool", tool_name: tool, input, tool_use_id: id, permission_suggestions: [] } });
  });
  const queue = [];
  const next = () => {
    if (live || queue.length === 0) return;
    const prompt = queue.shift();
    const mine = (live = { stopped: false });
    if (!greeted) { greeted = true; }
    emit({ type: "system", subtype: "init", agents: [], apiKeySource: "none", claude_code_version: "2.1.310", cwd: process.cwd(), tools: [], mcp_servers: Object.keys(servers).map((name) => ({ name, status: "connected" })), model: "claude-haiku-5-5", permissionMode: at("--permission-mode") ?? "default", slash_commands: [], output_style: "default", skills: [], plugins: [], fast_mode_state: "off" });
    const over = (more) => { if (live !== mine) return; result(more); live = undefined; setTimeout(next, 5); };
    mine.stop = () => over({ subtype: "error_during_execution", is_error: true, errors: ["interrupted"], terminal_reason: "aborted_streaming" });
    perform(prompt, {
      context,
      thread,
      servers,
      say: (text) => { speak([{ type: "text", text }], "end_turn"); over({ result: text, terminal_reason: "completed" }); },
      fail: (text) => over({ subtype: "error_during_execution", is_error: true, errors: [text] }),
      called: (tool, input, answer) => {
        const id = `toolu_${randomUUID()}`;
        speak([{ type: "tool_use", id, name: `mcp__t3-code__${tool}`, input }]);
        emit({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: answer.result?.content ?? "failed" }] }, parent_tool_use_id: null });
      },
      ask: async (question) => {
        const said = await canUse("AskUserQuestion", { questions: [{ question, header: "Stand-in", multiSelect: false, options: [{ label: "Yes", description: "Do it" }, { label: "No", description: "Leave it" }] }] });
        return JSON.stringify(said.updatedInput?.answers ?? said.message);
      },
      approve: async (command) => (await canUse("Bash", { command, description: command })).behavior,
    }, () => mine.stopped).catch((error) => { log({ error: String(error.stack) }); over({ subtype: "error_during_execution", is_error: true, errors: [String(error)] }); });
  };
  lines.on("line", (line) => {
    const m = JSON.parse(line);
    if (m.type === "control_response") { pending.get(m.response.request_id)?.(m.response.response ?? {}); pending.delete(m.response.request_id); return; }
    if (m.type === "control_request") {
      const r = m.request;
      const reply = (response) => write({ type: "control_response", response: { subtype: "success", request_id: m.request_id, response } });
      if (r.subtype === "initialize") { log({ initialize: Object.keys(r) }); context = r.appendSystemPrompt ?? context; reply(about); }
      else if (r.subtype === "mcp_set_servers") { remember(r.servers); reply({ added: Object.keys(r.servers), removed: [], errors: {} }); }
      else if (r.subtype === "mcp_status") reply({ mcpServers: Object.keys(servers).map((name) => ({ name, status: "connected", tools: [] })) });
      else if (r.subtype === "interrupt") { reply({}); if (live) { live.stopped = true; live.stop(); } }
      else { log({ control: r.subtype }); reply({}); }
      return;
    }
    if (m.type === "user") {
      const content = m.message.content;
      queue.push(typeof content === "string" ? content : content.map((c) => c.text ?? "").join("\n"));
      next();
    }
  });
}
