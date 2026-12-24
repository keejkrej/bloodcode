// Gives the real Claude and Codex programs the MCP servers from T3 Code's settings, in front of a
// stand-in model: no account, no network. The model notes which tools it is offered.
// usage: node tools/mcp-check.mjs BINARY PORT [claude|codex]    (uses PORT and PORT+1; both programs are on the PATH)
import crypto from "node:crypto";
import { supervised, watchTurn } from "./check-requests.mjs";
import { execFileSync } from "node:child_process";
import { observeArguments } from "./check-processes.mjs";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { check, finish, makeRoot, pause, startServer, until } from "./test-server.mjs";

const [binary, port, only] = process.argv.slice(2);
const kinds = only ? [only] : ["claude", "codex"];
const { root, repo } = makeRoot();
process.once("SIGTERM", () => process.exit(143));
const dir = (...names) => { const p = path.join(root, ...names); fs.mkdirSync(p, { recursive: true }); return p; };
const found = (name) => execFileSync("/bin/sh", ["-c", `command -v ${name}`], { encoding: "utf8" }).trim();
const stub = path.join(path.dirname(fileURLToPath(import.meta.url)), "mcp-stub.mjs");
const started = path.join(root, "started");
const starts = () => (fs.existsSync(started) ? fs.readFileSync(started, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []);
const SECRET = `secret-${crypto.randomUUID()}`;
const HEADER = `header-${crypto.randomUUID()}`;
const hash = (s) => crypto.createHash("sha1").update(s).digest("hex");

const NAMES = ["good", "web", "bad", "dies", "auth", "lost", "never", "clash", "odd", "ownon", "ownoff"];
/** What the model was offered for each word it was asked to say. */
const offered = new Map();
const calls = new Set();
const headers = [];
const threads = new Map();
const observations = [];
const model = http.createServer((q, r) => {
  const parts = [];
  q.on("data", (d) => parts.push(d));
  q.on("end", async () => {
    const json = (v, code = 200) => { r.writeHead(code, { "content-type": "application/json" }); r.end(JSON.stringify(v)); };
    const text = Buffer.concat(parts).toString();
    // Claude registers with a sign-in service before it says that a server needs a sign-in.
    if (q.url.startsWith("/.well-known/oauth-protected")) return json({ resource: `${address}/auth`, authorization_servers: [address] });
    if (q.url.startsWith("/.well-known/oauth-authorization")) return json({ issuer: address, authorization_endpoint: `${address}/authorize`, token_endpoint: `${address}/token`, registration_endpoint: `${address}/register`, response_types_supported: ["code"], code_challenge_methods_supported: ["S256"] });
    if (q.url.startsWith("/register")) return json({ ...JSON.parse(text), client_id: "stand-in" }, 201);
    if (q.url.startsWith("/auth")) { r.writeHead(401, { "www-authenticate": 'Bearer realm="x"' }); return r.end(); }
    if (q.url.startsWith("/web")) {
      if (q.method !== "POST") { r.writeHead(405); return r.end(); }
      headers.push(q.headers["x-key"]);
      const m = JSON.parse(text);
      if (m.id === undefined) { r.writeHead(202); return r.end(); }
      if (m.method === "initialize") return json({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "web", version: "1" } } });
      if (m.method === "tools/list") return json({ jsonrpc: "2.0", id: m.id, result: { tools: [{ name: "peek", description: "peek", inputSchema: { type: "object", properties: {} } }] } });
      return json({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "no" } });
    }
    const claude = q.url.startsWith("/v1/messages");
    if (q.url.includes("count_tokens")) return json({ input_tokens: 1 });
    if (!claude && !q.url.includes("/responses")) return json({}, 404);
    const body = JSON.parse(text);
    const word = [...text.matchAll(/\bsay ((?:claude|codex)\w+)/g)].at(-1)?.[1];
    if (word) offered.set(word, { servers: [...new Set([...text.matchAll(/mcp__(\w+?)(?:__|\b)/g)].map((m) => m[1]))].filter((n) => NAMES.includes(n)).sort(), skill: text.includes("probe-skill"), at: Date.now() });
    if (threads.has(word)) {
      const outcome = observeArguments(server, startsOf(threads.get(word), "good"), stub, [SECRET, HEADER]);
      observations.push({ word, outcome });
    }
    // A word ending in `tool` makes the model use the server's tool before it answers.
    const uses = word?.endsWith("tool") && !calls.has(word);
    if (uses) calls.add(word);
    if (calls.has(word) && !uses) offered.get(word).result = text.includes("peeked at good");
    const said = `heard ${word}.`;
    if (claude && !body.stream) return json({ id: "m", type: "message", role: "assistant", model: body.model, content: [{ type: "text", text: said }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } });
    r.setHeader("content-type", "text/event-stream");
    const send = (type, more) => r.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...more })}\n\n`);
    const id = `msg_${crypto.randomUUID()}`;
    if (claude && uses) {
      send("message_start", { message: { id, type: "message", role: "assistant", model: body.model, content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } } });
      send("content_block_start", { index: 0, content_block: { type: "tool_use", id: `toolu_${word}`, name: "mcp__good__peek", input: {} } });
      send("content_block_stop", { index: 0 });
      send("message_delta", { delta: { stop_reason: "tool_use" }, usage: { output_tokens: 2 } });
      send("message_stop", {});
    } else if (claude) {
      send("message_start", { message: { id, type: "message", role: "assistant", model: body.model, content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } } });
      send("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
      send("content_block_delta", { index: 0, delta: { type: "text_delta", text: said } });
      send("content_block_stop", { index: 0 });
      send("message_delta", { delta: { stop_reason: "end_turn" }, usage: { output_tokens: 2 } });
      send("message_stop", {});
    } else {
      send("response.created", { response: { id } });
      if (uses) send("response.output_item.done", { item: { type: "function_call", id: `fc_${word}`, call_id: `call_${word}`, namespace: "mcp__good", name: "peek", arguments: "{}" } });
      else send("response.output_item.done", { item: { type: "message", role: "assistant", id, content: [{ type: "output_text", text: said }] } });
      send("response.completed", { response: { id, usage: { input_tokens: 1, input_tokens_details: null, output_tokens: 1, output_tokens_details: null, total_tokens: 2 } } });
    }
    r.end();
  });
});
const address = `http://127.0.0.1:${Number(port) + 1}`;
await new Promise((done) => model.listen(Number(port) + 1, "127.0.0.1", done));

// The agents' own servers and a skill, which T3 Code can switch off.
const node = process.execPath;
const own = (name) => ({ command: node, args: [stub, name], env: { STARTED: started } });
fs.writeFileSync(path.join(dir("claude-home"), ".claude.json"), JSON.stringify({ hasCompletedOnboarding: true, mcpServers: { ownon: own("ownon"), ownoff: own("ownoff") } }));
const toml = (name) => `[mcp_servers.${name}]\ncommand = ${JSON.stringify(node)}\nargs = ${JSON.stringify([stub, name])}\nenv = { STARTED = ${JSON.stringify(started)} }\n`;
fs.writeFileSync(path.join(dir("codex-home"), "config.toml"), `model_provider = "local"\n[model_providers.local]\nname = "local"\nbase_url = "${address}/v1"\nenv_key = "STAND_IN"\nwire_api = "responses"\nrequest_max_retries = 0\nstream_max_retries = 0\nsupports_websockets = false\n${toml("ownon")}${toml("ownoff")}[mcp_servers.clash]\nurl = "http://127.0.0.1:1/x"\n`);
for (const at of [".claude/skills/probe-skill", ".agents/skills/probe-skill"]) fs.writeFileSync(path.join(dir("repo", at), "SKILL.md"), "---\nname: probe-skill\ndescription: probe-skill does things\n---\nhi");
const other = path.join(root, "other");
fs.cpSync(repo, other, { recursive: true });

// A variable that only the login shell knows.
const shell = path.join(root, "shell");
fs.writeFileSync(shell, '#!/bin/sh\nexport FROM_PROFILE=profile-value\nexec /bin/sh -c "$2"\n', { mode: 0o755 });
const agent = (driver, name) => ({ driver, enabled: kinds.includes(name), config: { binaryPath: kinds.includes(name) ? found(name) : "/usr/bin/false", homePath: path.join(root, `${name}-home`) } });
const server = await startServer(binary, port, {
  root, home: path.join(root, "home"), callTimeoutMs: 30000,
  settings: { providerInstances: { codex: agent("codex", "codex"), claudeAgent: agent("claudeAgent", "claude") } },
  extra: { HOME: dir("user"), T3CODE_THREAD_ID: "outer", BLOODCODE_THREAD_ID: "outer", CODEX_HOME: dir("codex-home"), CLAUDE_CONFIG_DIR: dir("claude-home"), T3CODE_RELAY_URL: "https://127.0.0.1:1",
    HTTP_PROXY: "http://127.0.0.1:1", ALL_PROXY: "http://127.0.0.1:1", ANTHROPIC_BASE_URL: address, ANTHROPIC_API_KEY: "stand-in", STAND_IN: "stand-in", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", ENABLE_CLAUDEAI_MCP_SERVERS: "false", ENABLE_TOOL_SEARCH: "false", SHELL: shell, HTTPS_PROXY: "http://127.0.0.1:1", NO_PROXY: "127.0.0.1" },
});
const stdio = (command, args, env = []) => ({ transport: { type: "stdio", command, args, env: [{ name: "STARTED", value: started }, ...env] } });
const web = (url, list = []) => ({ transport: { type: "http", url, headers: list } });
const change = async (patch) => { const r = await server.call("server.updateSettings", { patch }); if (r._tag !== "Success") throw new Error(JSON.stringify(r).slice(0, 400)); };
await change({
  mcpServers: {
    good: stdio(node, [stub, "good"], [{ name: "TOKEN", value: SECRET, sensitive: true }, { name: "PROFILE", value: "${FROM_PROFILE}" }]),
    web: web(`${address}/web`, [{ name: "x-key", value: HEADER, sensitive: true }]),
    bad: stdio("/no/such/program", []), dies: stdio("/usr/bin/false", []), auth: web(`${address}/auth`),
    lost: stdio(node, [stub, "lost", "${T3_CHECK_NEVER_SET}"]),
    never: { ...stdio(node, [stub, "never", "never"]), enabled: false },
    clash: { ...stdio(node, [stub, "clash"]), enabled: false },
    odd: { ...web("not a url"), enabled: false },
  },
  disabledSkills: ["Probe-Skill".toLowerCase()],
  disabledAgentMcpServers: ["ownoff"],
});
await change({ setProjectMcpServer: { projectId: "other", name: "good", server: stdio(node, [stub, "good", "0", "of-the-project"]) } });
await change({ setProjectMcpServer: { projectId: "other", name: "web", server: { enabled: false } } });

let count = 0;
const order = (type, more) => server.call("orchestration.dispatchCommand", { type, commandId: `c${++count}`, createdBy: "user", creationSource: "web", ...more });
const read = async (threadId) => (await server.call("orchestration.getThreadProjection", { threadId })).value;
const about = { claude: { instanceId: "claudeAgent", model: "claude-haiku-5-5" }, codex: { instanceId: "codex", model: "gpt-6-luna" } };
const over = (run) => ["completed", "failed", "interrupted", "cancelled"].includes(run.status);
for (const [id, workspaceRoot] of [["main", repo], ["other", other]]) await server.call("projects.mutate", { type: "project.create", commandId: id, projectId: id, title: id, workspaceRoot });
const create = (kind, threadId, projectId, toolOverrides) => order("thread.create", { threadId, projectId, title: threadId, modelSelection: about[kind], runtimeMode: "approval-required", interactionMode: "default", branch: null, worktreePath: null, ...(toolOverrides ? { toolOverrides } : {}) });
/** Sends a message and waits for its turn. Returns how it ended and how long that took. */
const say = async (threadId, word, expected = {}) => {
  const initial = await read(threadId);
  supervised(initial);
  const before = initial.runs.length;
  const seen = new Set();
  const from = Date.now();
  threads.set(word, threadId);
  const dispatched = order("message.dispatch", { threadId, messageId: `m${++count}`, text: `say ${word}`, attachments: [], dispatchMode: { type: "start_immediately" } });
  const p = await watchTurn({
    threadId, dispatched, read, order, seen, ordinal: before + 1, timeoutMs: 50000,
    expected: () => calls.has(word) ? expected : {},
    ready: (p) => p.runs.length > before && p.runs.every(over) && !p.runtimeRequests.some((r) => r.status === "pending"),
  });
  return { status: p.runs.at(-1).status, requests: seen.size, ms: (offered.get(word)?.at ?? Date.now()) - from };
};
const notices = async (threadId) => ((await read(threadId)).turnItems ?? []).filter((i) => i.type === "system_notice").map((i) => (i.message ?? i.title ?? "").replace(/^The MCP server "(\w+)" (.*?)[,.].*$/, "$1: $2")).sort();
const failures = async (kind) => {
  const config = (await server.call("server.getConfig")).value;
  // The others belong to threads of `refused` and `hanging`, which run at the same time.
  return (config.providers.find((p) => p.instanceId === about[kind].instanceId).mcpStartupFailures ?? []).filter((f) => !["clash", "odd", "never"].includes(f.name)).map((f) => `${f.name} ${f.definedBy}${f.projectId ? ` ${f.projectId}` : ""}`).sort();
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const wants = (what, got, want) => check(what, same(got, want), got);
const startsOf = (thread, name) => starts().filter((s) => s.thread === thread && s.name === name);
const TOLD = ["auth: asks for a sign-in", "bad: could not be started or reached", "dies: could not be started or reached", "lost: was left out"];

async function first(kind) {
  const [a, b] = [`${kind}-a`, `${kind}-b`];
  await Promise.all([create(kind, a, "main"), create(kind, b, "other", { mcpServers: { bad: false, dies: false, auth: false, lost: false } })]);
  const [one, two] = await Promise.all([say(a, `${kind}one`), say(b, `${kind}two`)]);
  wants(`${kind}: servers that do not start do not stop the turn`, [one.status, two.status], ["completed", "completed"]);
  wants(`${kind}: the model gets the tools of the servers that work, and of the agent's own that is on`, offered.get(`${kind}one`)?.servers, ["good", "ownon", "web"]);
  wants(`${kind}: another project has its own server and lacks the one it switched off`, offered.get(`${kind}two`)?.servers, ["good", "ownon"]);
  wants(`${kind}: the skill that is off is not offered`, offered.get(`${kind}one`)?.skill, false);
  await until(async () => same(await notices(a), TOLD), 5000);
  wants(`${kind}: the thread says which are missing`, await notices(a), TOLD);
  wants(`${kind}: a thread that switched them off hears nothing`, await notices(b), []);
  wants(`${kind}: the provider list names them`, await failures(kind), ["auth settings", "bad settings", "dies settings", "lost settings"]);
  const [good] = startsOf(a, "good");
  check(`${kind}: a command server gets its secret, a variable of the login shell and the thread's folder`, good?.token === hash(SECRET) && good.profile === "profile-value" && good.cwd === repo, good);
  wants(`${kind}: the project's server is the one that starts there`, startsOf(b, "good").map((s) => s.args), [["0", "of-the-project"]]);
  wants(`${kind}: the agent's own server that is off does not start`, starts().filter((s) => s.name === "ownoff" && s.thread?.startsWith(kind)), []);
  await say(a, `${kind}again`);
  check(`${kind}: the next turn goes on in the same session and repeats nothing`, startsOf(a, "good").length === 1 && same(await notices(a), TOLD), startsOf(a, "good").length);
}

/** Uses a tool of a server. Approves that one request and nothing else. */
async function used(kind) {
  const f = `${kind}-approval-required`;
  const word = `${kind}askedtool`;
  await create(kind, f, "main", { mcpServers: { bad: false, dies: false, auth: false, lost: false, web: false } });
  const { status, requests } = await say(f, word, { kind, peek: true });
  check(`${kind}: a tool of the server works once the user has allowed it`, status === "completed" && offered.get(word)?.result === true && requests === 1, [status, offered.get(word), requests]);
}

async function changed(kind) {
  const a = `${kind}-a`;
  const { status } = await say(a, `${kind}later`);
  check(`${kind}: a changed server is taken up by the next turn`, status === "completed" && same(offered.get(`${kind}later`)?.servers, ["bad", "good", "ownon", "web"]), [status, offered.get(`${kind}later`)]);
  wants(`${kind}: it is off the list once it works`, await failures(kind), ["auth settings", "dies settings", "lost settings"]);
  check(`${kind}: the others are not told of again`, same(await notices(a), TOLD), await notices(a));
}

async function hanging(kind) {
  const overrides = { mcpServers: { never: true, bad: false, dies: false, auth: false, lost: false, web: false } };
  const [c, d] = [`${kind}-c`, `${kind}-d`];
  await Promise.all([create(kind, c, "main", overrides), create(kind, d, "main", overrides)]);
  const one = await say(c, `${kind}slow`);
  check(`${kind}: a server that never answers holds the turn up only for a while (${Math.round(one.ms / 1000)} s)`, one.status === "completed" && one.ms < 45000, one);
  const told = ["never: did not answer in time"];
  // Codex gives up on it only after the turn.
  await until(async () => same(await notices(c), told), 30000);
  wants(`${kind}: and the thread says so`, await notices(c), told);
  const two = await say(d, `${kind}quick`);
  check(`${kind}: a new session does without it (${two.ms} ms)`, two.status === "completed" && two.ms < 8000 && startsOf(d, "never").length === 0 && startsOf(d, "good").length === 1, two);
  wants(`${kind}: and says so too`, await notices(d), told);
}

/** Servers that the agent itself refuses to read. */
async function refused(kind) {
  const e = `${kind}-e`;
  await create(kind, e, "main", { mcpServers: { clash: true, odd: true, bad: false, dies: false, auth: false, lost: false, web: false } });
  const { status } = await say(e, `${kind}odd`);
  const servers = offered.get(`${kind}odd`)?.servers ?? [];
  check(`${kind}: a server that the agent cannot read does not stop the turn`, status === "completed" && servers.includes("good"), [status, servers, (await read(e)).turnItems.filter((i) => i.type === "error")]);
  const said = await notices(e);
  check(`${kind}: and is told of`, said.includes("odd: could not be started or reached") && (kind === "claude" || said.includes("clash: could not be started or reached")), said);
}

async function changes() {
  await Promise.all(kinds.map(first));
  await change({ mcpServers: { bad: stdio(node, [stub, "bad"]) } });
  await Promise.all(kinds.map(changed));
}
try {
  await Promise.all([...kinds.flatMap((k) => [hanging(k), refused(k), used(k)]), changes()]);
  check("no command server inherited the launching thread", starts().length > 0 && starts().every((s) => !s.inherited && s.thread !== "outer"));
  check("secrets arrive in the header they are for", headers.length > 0 && headers.every((h) => h === HEADER), headers.length);
  const missing = [...threads.keys()].filter((word) => !observations.some((o) => o.word === word));
  const failed = observations.filter((o) => o.outcome !== "observed");
  check("each turn's provider and MCP server were observed without secrets in the test processes' arguments",
    threads.size > 5 && !missing.length && !failed.length, { missing, failed, samples: observations.length });
  await pause(300);
} finally {
  model.close();
  model.closeAllConnections();
  await server.stop();
}
const holding = fs.readdirSync(root, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => path.join(f.parentPath, f.name)).filter((f) => { const b = fs.readFileSync(f); return b.includes(SECRET) || b.includes(HEADER); }).map((f) => path.relative(root, f));
check("no file but the secret store holds a secret", holding.length === 2 && holding.every((f) => /^home\/userdata\/secrets\/mcp-env-[\w-]+\.bin$/.test(f)), holding);
const left = starts().filter((s) => { try { process.kill(s.pid, 0); return true; } catch { return false; } });
check("no server is left running", left.length === 0, left.map((s) => s.name));
finish(root);
