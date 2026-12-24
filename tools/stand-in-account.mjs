// Stands in for `codex` and `claude` with accounts, and without a model or a network. An account is a
// file in the home that the environment names, as with the real programs, so two homes are two
// accounts. Every answer says which account gave it. Signing in ends once the file `approve` appears
// beside the notes, or for Claude with the pasted code `good-code`.
// usage, by a wrapper in the search path: node stand-in-account.mjs codex|claude NOTES ARGS…
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { mcp } from "../server/src/tools/check/mcp.mjs";

const [kind, notes, ...args] = process.argv.slice(2);
const codex = kind === "codex";
const home = codex ? (process.env.CODEX_HOME || path.join(process.env.HOME, ".codex")) : (process.env.CLAUDE_CONFIG_DIR || path.join(process.env.HOME, ".claude"));
const login = path.join(home, codex ? "auth.json" : ".credentials.json");
const account = () => { try { return JSON.parse(fs.readFileSync(login, "utf8")); } catch { return undefined; } };
const save = (who) => { fs.mkdirSync(home, { recursive: true }); fs.writeFileSync(login, JSON.stringify(who), { mode: 0o600 }); };
const after = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const say = (line) => process.stdout.write(`${JSON.stringify(line)}\n`);
const note = (what, more = {}) => fs.appendFileSync(path.join(notes, "accounts.ndjson"), `${JSON.stringify({ kind, home, who: account()?.email, what, ...more })}\n`);
const approved = async () => { while (!fs.existsSync(path.join(notes, "approve"))) await new Promise((done) => setTimeout(done, 50)); };
const session = (id) => path.join(home, "stand-in-sessions", id);
const keep = (id) => { fs.mkdirSync(path.dirname(session(id)), { recursive: true }); fs.writeFileSync(session(id), ""); };
/** What a turn says: who it is, and what became of `CALL tool {…}`. */
async function reply(text, server) {
  note("turn", { text, env: Object.keys(process.env).filter((name) => /^(MARK|CODEX_HOME|CLAUDE_CONFIG_DIR)$/.test(name)).map((name) => `${name}=${process.env[name]}`) });
  const call = text.match(/^CALL (\S+) (\{.*\})$/m);
  if (!call) return `I am ${account()?.email ?? "nobody"}.`;
  // A real agent thinks first, and by then its run is known.
  await new Promise((done) => setTimeout(done, 500));
  const got = server ? await mcp(server).call(call[1], JSON.parse(call[2])) : { failed: "no tools" };
  note("call", { got });
  return `Called as ${account()?.email}.`;
}
const WORDS = { title: `Named by ${account()?.email}`, body: "It works.", subject: `Written by ${account()?.email}`, branch: "written", needsRefinement: false };
const written = (schema) => Object.fromEntries(Object.keys(schema.properties).map((key) => [key, WORDS[key] ?? ""]));

if (args.includes("--version")) { console.log(codex ? "codex-cli 0.180.0" : "2.1.310 (Claude Code)"); process.exit(0); }
if (args.includes("mcp") && args.includes("list") || args[0] === "plugin") { console.log("[]"); process.exit(0); }
if (codex && args.includes("app-server")) await serveCodex();
else if (codex && args[0] === "exec") {
  note("write", { prompt: fs.readFileSync(0, "utf8").slice(0, 80) });
  fs.writeFileSync(after("--output-last-message"), JSON.stringify(written(JSON.parse(fs.readFileSync(after("--output-schema"), "utf8")))));
} else if (codex) process.exit(1);
else if (args[0] === "auth") await signClaude();
else if (args.includes("-p")) {
  note("write", { prompt: fs.readFileSync(0, "utf8").slice(0, 80) });
  say({ type: "result", subtype: "success", is_error: false, result: "", structured_output: written(JSON.parse(after("--json-schema"))) });
} else serveClaude();

async function signClaude() {
  if (args[1] === "status") { console.log(JSON.stringify({ loggedIn: account() !== undefined })); process.exit(account() ? 0 : 1); }
  if (args[1] === "logout") { note("logout"); fs.rmSync(login, { force: true }); process.exit(0); }
  note("login", { args });
  spawnSync(process.env.BROWSER, ["https://claude.ai/oauth/authorize?redirect_uri=http%3A%2F%2Flocalhost%3A5%2Fcallback"]);
  console.log("If the browser didn't open, visit: \x1b[4mhttps://claude.ai/oauth/authorize?code=true\x1b[0m");
  const code = await Promise.race([approved().then(() => "good-code"), new Promise((done) => createInterface({ input: process.stdin }).once("line", done))]);
  if (code !== "good-code") process.exit(1);
  save({ email: `new-${path.basename(home)}@example.com`, plan: "max" });
  process.exit(0);
}

function serveClaude() {
  const id = after("--resume") ?? after("--session-id") ?? randomUUID();
  if (after("--resume") && !fs.existsSync(session(id))) { console.error("No conversation found with session ID"); process.exit(1); }
  let servers = {}, begun = false;
  const model = after("--model") ?? "claude-haiku-5-5";
  createInterface({ input: process.stdin }).on("line", async (line) => {
    const m = JSON.parse(line);
    if (m.type === "control_request") {
      const who = account();
      if (m.request.subtype === "mcp_set_servers") servers = m.request.servers;
      const response = m.request.subtype === "initialize" ? { commands: [], models: who ? [{ resolvedModel: `claude-${path.basename(home).replace(/^\./, "")}`, displayName: `Only ${who.email}` }] : [], account: who ? { email: who.email, subscriptionType: who.plan, tokenSource: "claude.ai", apiProvider: "firstParty" } : { tokenSource: "none", apiProvider: "firstParty" } }
        : m.request.subtype === "mcp_set_servers" ? { added: Object.keys(servers), removed: [], errors: {} } : {};
      say({ type: "control_response", response: { subtype: "success", request_id: m.request_id, response } });
    }
    if (m.type !== "user") return;
    if (!begun) { keep(id); note("session", { id, resumed: after("--resume") !== undefined }); }
    say({ type: "system", subtype: "init", uuid: randomUUID(), session_id: id, model, cwd: process.cwd(), tools: [] });
    begun = true;
    const text = typeof m.message.content === "string" ? m.message.content : m.message.content.map((part) => part.text ?? "").join("\n");
    const said = await reply(text, servers["t3-code"]);
    say({ type: "assistant", uuid: randomUUID(), session_id: id, parent_tool_use_id: null, message: { id: `msg_${randomUUID()}`, role: "assistant", content: [{ type: "text", text: said }], usage: { input_tokens: 1, output_tokens: 1 } } });
    say({ type: "result", subtype: "success", is_error: false, uuid: randomUUID(), session_id: id, result: said, num_turns: 1, usage: { input_tokens: 1, output_tokens: 1 }, modelUsage: {} });
  });
}

async function serveCodex() {
  let thread, turns = 0, server, signing;
  const tell = (method, params) => say({ method, params });
  const used = (who) => ({ rateLimits: { primary: { usedPercent: who.used ?? 0, windowDurationMins: 300, resetsAt: 1893456000 } } });
  for await (const line of createInterface({ input: process.stdin })) {
    const { id, method, params } = JSON.parse(line);
    if (id === undefined || !method) continue;
    const who = account();
    const answer = (result) => say({ id, result });
    if (method === "initialize") answer({ userAgent: "stand-in/0.180.0", codexHome: home, platformFamily: "unix", platformOs: "macos" });
    else if (method === "account/read") answer({ requiresOpenaiAuth: true, account: who ? { type: "chatgpt", email: who.email, planType: who.plan } : null });
    else if (method === "account/rateLimits/read") who ? answer(used(who)) : say({ id, error: { code: 1, message: "signed out" } });
    else if (method === "model/list") answer({ data: who ? [{ id: "only", model: `gpt-${path.basename(home).replace(/^\./, "")}`, displayName: `Only ${who.email}`, description: "", hidden: false, isDefault: true, supportedReasoningEfforts: [{ reasoningEffort: "low", description: "" }], defaultReasoningEffort: "low", inputModalities: ["text"], serviceTiers: [] }] : [] });
    else if (method === "account/logout") { note("logout"); fs.rmSync(login, { force: true }); answer({}); }
    else if (method === "account/login/start") {
      note("login", { params: { ...params, apiKey: params.apiKey && "given" } });
      if (params.type === "apiKey") {
        if (params.apiKey !== "good-key") { say({ id, error: { code: 1, message: `refused ${params.apiKey}` } }); continue; }
        save({ email: `key-${path.basename(home)}@example.com`, plan: "plus" });
        answer({ type: "apiKey" });
        tell("account/login/completed", { loginId: null, success: true, error: null });
        continue;
      }
      signing = randomUUID();
      const mine = signing;
      answer(params.type === "chatgpt" ? { type: "chatgpt", loginId: mine, authUrl: "https://auth.openai.com/oauth/authorize?state=1" } : { type: "chatgptDeviceCode", loginId: mine, verificationUrl: "https://auth.openai.com/codex/device", userCode: "ABCD-12345" });
      approved().then(() => {
        if (signing !== mine) return;
        save({ email: `new-${path.basename(home)}@example.com`, plan: "pro", used: 1 });
        tell("account/login/completed", { loginId: mine, success: true, error: null });
      });
    } else if (method === "account/login/cancel") { note("login-cancel"); signing = undefined; answer({}); }
    else if (method === "thread/start" || method === "thread/resume") {
      if (method === "thread/resume" && !fs.existsSync(session(params.threadId))) { say({ id, error: { code: -32600, message: "no rollout found for thread id" } }); continue; }
      thread = params.threadId ?? randomUUID();
      server = params.config?.mcp_servers?.["t3-code"] ?? params.config?.["mcp_servers.t3-code"] ?? server;
      keep(thread);
      note("session", { id: thread, resumed: method === "thread/resume" });
      answer({ thread: { id: thread, historyMode: "paginated" }, model: "stand-in" });
    } else if (method === "turn/start") {
      const turn = `${thread}-${process.pid}-${++turns}`, at = { threadId: thread, turnId: turn };
      answer({ turn: { id: turn, status: "inProgress" } });
      tell("turn/started", { ...at, turn: { id: turn, status: "inProgress" } });
      const text = await reply(params.input.map((part) => part.text ?? "").join("\n"), server);
      tell("item/completed", { ...at, item: { type: "agentMessage", id: `${turn}-said`, text } });
      tell("turn/completed", { ...at, turn: { id: turn, status: "completed" } });
    } else answer(method === "config/read" ? { config: {}, origins: {} } : { data: [] });
  }
  process.exit(0);
}
