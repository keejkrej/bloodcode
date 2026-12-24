// Forks threads, asks beside them, merges back and changes the provider, and writes down what each
// server stored and what the model was asked, to compare the official server with ours.
// The real Codex program runs, but its model is a stand-in in this script: no account, no network.
// usage: node forks.mjs ORIGIN TOKEN_FILE HOME_DIR WORK_DIR OUT_FILE PART    (PAIRING: a pairing token)
// PART is forks, sides, or switch; each wants a server with a fresh home, so they can run side by side.
// PART stay makes one thread and keeps the model up until it is killed, for the web client.
// CODEX names the program when it is not `codex` on the PATH. This script writes the home's settings.json.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { bearer, connect } from "./client.mjs";

const [origin, tokenFile, homeDir, work, out, part] = process.argv.slice(2);
mkdirSync(work, { recursive: true });
const root = realpathSync(work);
const home = realpathSync(homeDir);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The model: answers every message with a number and its last words, and titles with TITLE=….
const asked = [];
let answered = 0;
const said = (content) => (typeof content === "string" ? content : (content ?? []).map((c) => c.text ?? `[${c.type}]`).join(""));
const model = createServer(async (request, response) => {
  let body = "";
  for await (const chunk of request) body += chunk;
  if (request.method !== "POST" || !request.url.endsWith("/responses")) return void response.writeHead(404).end();
  const input = JSON.parse(body);
  const talk = input.input.filter((i) => i.role === "user" || i.role === "assistant").map((i) => `${i.role}: ${said(i.content)}`);
  const own = talk.filter((t) => !/^user: (<environment_context>|# AGENTS|<user_instructions>|<permissions)/.test(t));
  const last = own.at(-1) ?? "";
  // The official server also asks for the user's next words. Ours does not yet.
  const aside = Boolean(input.text?.format) || last.includes("Predict the human user's next message");
  const number = aside ? "aside" : ++answered;
  asked.push({ kind: input.text?.format ? "json" : aside ? "aside" : "turn", talk: own });
  if (last.includes("SLOW")) await wait(4000);
  const text = input.text?.format
    ? JSON.stringify({ title: /TITLE=(\w+)/.exec(last)?.[1]?.replaceAll("_", " ") ?? "Stub title", needsRefinement: false })
    : `Answer to: ${last.split("User message:\n").at(-1).replace(/^user: /, "").slice(0, 40)}`;
  const item = { type: "message", id: `msg_${number}`, role: "assistant", status: "completed", content: [{ type: "output_text", text, annotations: [] }] };
  const usage = { input_tokens: 1000, input_tokens_details: { cached_tokens: 0 }, output_tokens: 10, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 1010 };
  const answer = { id: `resp_${number}`, object: "response", status: "completed", output: [item], usage };
  response.writeHead(200, { "content-type": "text/event-stream" });
  for (const event of [
    { type: "response.created", response: { ...answer, status: "in_progress", output: [] } },
    { type: "response.output_item.added", output_index: 0, item: { ...item, status: "in_progress", content: [] } },
    { type: "response.output_text.delta", item_id: item.id, output_index: 0, content_index: 0, delta: text },
    { type: "response.output_item.done", output_index: 0, item },
    { type: "response.completed", response: answer },
  ]) response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
  response.end();
});
await new Promise((resolve) => model.listen(0, "127.0.0.1", resolve));

const program = process.env.CODEX ?? execFileSync("/bin/sh", ["-c", "command -v codex"], { encoding: "utf8" }).trim();
for (const name of ["one", "two"]) {
  mkdirSync(join(root, name));
  writeFileSync(join(root, name, "config.toml"), `model_provider = "stub"
check_for_update_on_startup = false
[analytics]
enabled = false
[model_providers.stub]
name = "Stub"
base_url = "http://127.0.0.1:${model.address().port}/v1"
wire_api = "responses"
request_max_retries = 0
stream_max_retries = 0
`);
}
const instance = (name) => ({ driver: "codex", enabled: true, config: { binaryPath: program, homePath: join(root, name) } });
mkdirSync(join(home, "userdata"), { recursive: true });
writeFileSync(join(home, "userdata/settings.json"), JSON.stringify({
  providerInstances: { codex: instance("one"), second: instance("two"), claudeAgent: { driver: "claudeAgent", enabled: false, config: { binaryPath: "/nowhere/claude" } } },
  textGenerationModelSelection: { instanceId: "codex", model: "gpt-6-luna" },
}));
await wait(3000);

const client = await connect(origin, await bearer(origin, tokenFile, process.env.PAIRING));
const ok = (exit) => {
  if (exit._tag !== "Success") throw new Error(JSON.stringify(exit));
  return exit.value;
};
const one = { instanceId: "codex", model: "gpt-6-luna" };
const two = { instanceId: "second", model: "gpt-6-luna" };
const answers = [];
const command = async (type, id, name, more = {}) => {
  const exit = await client.call("orchestration.dispatchCommand", { type, commandId: name, ...(id ? { threadId: id } : {}), ...more });
  answers.push({ name, exit: exit._tag === "Success" ? "ok" : exit });
  return exit;
};
const by = { createdBy: "user", creationSource: "web" };
const create = async (id, more = {}) =>
  ok(await command("thread.create", id, `new-${id}`, { ...by, projectId: "p", title: id, modelSelection: one, runtimeMode: "approval-required", interactionMode: "default", branch: null, worktreePath: null, ...more }));
let count = 0;
const say = (id, text, more = {}) => {
  const name = `say-${++count}`;
  return command("message.dispatch", id, name, { ...by, messageId: name, text, attachments: [], dispatchMode: { type: "start_immediately" }, ...more });
};
const read = async (id) => ok(await client.call("orchestration.getThreadProjection", { threadId: id }));
const database = join(home, "userdata/statev2.sqlite");
const rows = (sql, ...args) => {
  const d = new DatabaseSync(database, { timeout: 5000 });
  try { return d.prepare(sql).all(...args); } finally { d.close(); }
};
const over = ["completed", "failed", "interrupted", "cancelled"];
/** Waits until a thread's runs are over, their checkpoints made and no title is on its way. */
const settled = async (id) => {
  for (let i = 0; i < 400; i++) {
    const p = await read(id);
    const owed = rows("SELECT 1 FROM orchestration_v2_effect_outbox WHERE thread_id = ? AND status IN ('pending', 'running')", id);
    if (p.runs.every((r) => over.includes(r.status) && r.checkpointId) && owed.length === 0) return p;
    await wait(100);
  }
  throw new Error(`${id} did not settle: ${JSON.stringify((await read(id)).runs.map((r) => [r.status, r.checkpointId]))}`);
};
const turn = async (id, text, more) => (ok(await say(id, text, more)), settled(id));
const fork = (from, id, sourcePoint = { type: "latest_stable" }, more = {}) =>
  command("thread.fork", undefined, `fork-${id}`, { ...by, sourceThreadId: from, targetThreadId: id, sourcePoint, ...more });
const at = async (id, n) => ({ type: "run", runId: (await read(id)).runs[n].id });
const back = (from, to, sourcePoint = { type: "latest_stable" }) =>
  command("thread.merge_back", undefined, `back-${from}-${++count}`, { ...by, sourceThreadId: from, targetThreadId: to, sourcePoint });
/** Sessions Codex kept of a home. */
const sessions = (name) => readdirSync(join(root, name, "sessions"), { recursive: true }).filter((f) => f.endsWith(".jsonl"));

mkdirSync(join(root, "project"));
ok(await client.call("projects.mutate", { commandId: "p", projectId: "p", type: "project.create", title: "Kitchen", workspaceRoot: join(root, "project") }));

const parts = {
  async forks() {
    await create("src");
    await fork("src", "none");
    for (const words of ["first apple", "second pear", "third plum"]) await turn("src", words);
    await fork("src", "whole");
    await fork("src", "early", await at("src", 1), { title: "Early one" });
    await fork("early", "unsent");
    await fork("src", "odd", { type: "run", runId: "run:nothing" });
    await fork("nowhere", "lost");
    await fork("src", "whole", undefined, {});
    await turn("whole", "go on whole");
    await turn("early", "go on early");
    await fork("early", "nested", await at("early", 0));
    await turn("nested", "go on nested");
    await turn("whole", "again whole");
    await fork("whole", "third");
    await turn("third", "go on third TITLE=Third_one");
    // A session Codex no longer has cannot be copied.
    await fork("src", "text");
    const native = (await read("src")).providerThreads[0].nativeThreadRef.nativeId;
    for (const f of sessions("one")) if (f.includes(native)) rmSync(join(root, "one", "sessions", f));
    await turn("text", "go on as text");
    await turn("text", "and again");
    ok(await say("src", "busy SLOW"));
    await fork("src", "running", { type: "run", runId: (await read("src")).runs.at(-1).id });
    await settled("src").catch(() => {});
    ok(await command("thread.delete", "src", "delete-src"));
    await turn("early", "after the source is gone");
    await fork("src", "from-gone", { type: "latest_stable" });
    return ["whole", "early", "nested", "third", "text", "from-gone"];
  },
  async sides() {
    await create("src");
    await fork("src", "early-side", undefined, { sideChat: true });
    await turn("early-side", "nothing there yet?");
    await turn("src", "first apple");
    await turn("src", "second pear");
    await fork("src", "side", undefined, { sideChat: true });
    await fork("side", "side-side", undefined, { sideChat: true });
    await turn("side", "what was the fruit?");
    await turn("src", "third plum");
    await fork("src", "past", await at("src", 0), { sideChat: true });
    await turn("past", "/compact");
    await turn("past", "beside an earlier turn");
    await fork("side", "kept", { type: "latest_stable" });
    await turn("kept", "a fork of a side chat");
    await fork("src", "other", undefined, { sideChat: true });
    await turn("other", "with another provider", { modelSelection: two });
    ok(await command("thread.archive", "src", "archive-src"));
    return ["src", "early-side", "side", "past", "kept", "other"];
  },
  async stay() {
    await create("src", { title: "Fruit" });
    await turn("src", "first apple");
    await turn("src", "second pear");
    console.log("ready");
    await new Promise(() => setInterval(() => {}, 1000));
  },
  async switch() {
    await create("src");
    await turn("src", "first apple");
    await turn("src", "second pear", { modelSelection: two });
    await turn("src", "third plum", { modelSelection: one });
    await turn("src", "/etc/hosts is a file, see /help too");
    await turn("src", "fourth fig", { modelSelection: two });
    await create("base");
    await turn("base", "base one");
    await fork("base", "branch", undefined, { modelSelection: two });
    await turn("branch", "on the other provider", { modelSelection: two });
    await turn("branch", "found a lime", { modelSelection: two });
    await turn("base", "base two");
    await back("branch", "base");
    await back("branch", "base");
    await back("base", "branch");
    await turn("base", "what came back?");
    await turn("base", "and now?");
    return ["src", "base", "branch"];
  },
};
const ids = await parts[part]().catch((why) => {
  console.log(JSON.stringify(answers.filter((a) => a.exit !== "ok"), null, 1));
  throw why;
});
await wait(500);
const threads = {};
for (const id of ids) threads[id] = await client.call("orchestration.getThreadProjection", { threadId: id });
const payloads = (table) => rows(`SELECT thread_id AS thread, payload_json AS payload FROM orchestration_v2_projection_${table} ORDER BY rowid`).map((r) => ({ thread: r.thread, ...JSON.parse(r.payload) }));
const record = {
  root, answers, asked, threads,
  events: rows("SELECT stream_id AS stream, event_type AS type, payload_json AS payload FROM orchestration_events WHERE application_event_version = 2 AND aggregate_kind = 'thread' ORDER BY sequence").map((r) => ({ ...r, payload: JSON.parse(r.payload) })),
  handoffs: payloads("context_handoffs"),
  transfers: rows("SELECT * FROM orchestration_v2_projection_context_transfers ORDER BY rowid"),
  forks: rows("SELECT thread_id, fork_run_ids_json FROM orchestration_v2_projection_threads ORDER BY rowid"),
  families: Object.fromEntries(await Promise.all([...ids, "nobody"].map(async (id) => [id, await client.call("orchestration.getThreadFamily", { threadId: id })]))),
  links: await client.call("orchestration.getThreadLinkMetadata", { threadIds: [...ids, "nobody"] }),
  folder: await client.call("orchestration.getWorktreeThreadIds", { worktreePath: root }),
};
writeFileSync(out, JSON.stringify(record));
console.log(`${part}: ${answers.length} commands, ${asked.length} prompts`);
client.close();
model.close();
model.closeAllConnections();
