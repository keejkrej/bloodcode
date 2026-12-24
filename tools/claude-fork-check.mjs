// Forks a conversation with the real Claude program through a server, in front of a stand-in model:
// no account, no network. The model answers with the words it was given, so a fork shows what it holds.
// usage: node tools/claude-fork-check.mjs BINARY PORT    (uses PORT and PORT+1; `claude` is on the PATH)
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { check, finish, makeRoot, startServer, until } from "./test-server.mjs";

const [binary, port] = process.argv.slice(2);
const { root } = makeRoot();
process.once("SIGTERM", () => process.exit(143));
const dir = (name) => { const p = path.join(root, name); fs.mkdirSync(p, { recursive: true }); return p; };

const model = http.createServer((q, r) => {
  let body = "";
  q.on("data", (d) => (body += d));
  q.on("end", () => {
    const json = (v) => { r.setHeader("content-type", "application/json"); r.end(JSON.stringify(v)); };
    if (!q.url.startsWith("/v1/messages") || q.url.includes("count_tokens")) return json({ input_tokens: 1 });
    const asked = JSON.parse(body);
    const texts = asked.messages.filter((m) => m.role === "user").flatMap((m) => (typeof m.content === "string" ? [m.content] : m.content.filter((c) => c.type === "text").map((c) => c.text)));
    const said = `heard ${[...new Set(texts.flatMap((t) => [...t.matchAll(/\bsay (\w+)/g)].map((m) => m[1])))].join(",")}`;
    const message = { id: `msg_${crypto.randomUUID()}`, type: "message", role: "assistant", model: asked.model, content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } };
    if (!asked.stream) return json({ ...message, content: [{ type: "text", text: said }], stop_reason: "end_turn" });
    r.setHeader("content-type", "text/event-stream");
    const send = (type, more) => r.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...more })}\n\n`);
    send("message_start", { message });
    send("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
    send("content_block_delta", { index: 0, delta: { type: "text_delta", text: said } });
    send("content_block_stop", { index: 0 });
    send("message_delta", { delta: { stop_reason: "end_turn" }, usage: { output_tokens: 2 } });
    send("message_stop", {});
    r.end();
  });
});
await new Promise((done) => model.listen(Number(port) + 1, "127.0.0.1", done));

const claude = execFileSync("/bin/sh", ["-c", "command -v claude"], { encoding: "utf8" }).trim();
const project = dir("project");
execFileSync("git", ["init", "-q", "-b", "main", project]);
const sessions = dir("claude");
const server = await startServer(binary, port, {
  root, home: path.join(root, "home"),
  settings: { providers: { claudeAgent: { binaryPath: claude } } },
  // Its own home and a key for nobody: a stand-in that is missing leaves Claude without an answer.
  extra: { HOME: dir("user"), CLAUDE_CONFIG_DIR: sessions, ANTHROPIC_BASE_URL: `http://127.0.0.1:${Number(port) + 1}`, ANTHROPIC_API_KEY: "stand-in", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", SHELL: "/bin/sh" },
});
const by = { createdBy: "user", creationSource: "web" };
let count = 0;
const order = (type, more) => server.call("orchestration.dispatchCommand", { type, commandId: `c${++count}`, ...by, ...more });
const read = async (threadId) => (await server.call("orchestration.getThreadProjection", { threadId })).value;
const over = ["completed", "failed", "interrupted", "cancelled"];
const say = async (threadId, word) => {
  const before = (await read(threadId))?.runs?.length ?? 0;
  const sent = await order("message.dispatch", { threadId, messageId: `m${++count}`, text: `say ${word}`, attachments: [], dispatchMode: { type: "start_immediately" } });
  if (sent._tag !== "Success") return JSON.stringify(sent).slice(0, 300);
  const p = await until(async () => { const p = await read(threadId); return p.runs.length > before && p.runs.every((r) => over.includes(r.status)) ? p : undefined; }, 30000);
  if (!p) return "no end";
  const words = JSON.stringify(p.turnItems ?? p).match(/heard [\w,]*/g) ?? [];
  return `${p.runs.at(-1).status}: ${words.at(-1)}`;
};
const files = () => Object.fromEntries(fs.readdirSync(sessions, { recursive: true }).filter((f) => f.endsWith(".jsonl") && !f.includes("subagents")).map((f) => [path.basename(f, ".jsonl"), crypto.createHash("sha1").update(fs.readFileSync(path.join(sessions, f))).digest("hex")]));

await server.call("projects.mutate", { type: "project.create", commandId: "p", projectId: "p", title: "p", workspaceRoot: project });
await order("thread.create", { threadId: "source", projectId: "p", title: "source", modelSelection: { instanceId: "claudeAgent", model: "claude-haiku-5-5" }, runtimeMode: "approval-required", interactionMode: "default", branch: null, worktreePath: null });
const told = async (what, threadId, word, want) => { const got = await say(threadId, word); check(what, got === `completed: heard ${want}`, got); };
await told("a first turn", "source", "one", "one");
await told("a second turn", "source", "two", "one,two");
const before = files();
const [kept] = Object.keys(before);
const runs = (await read("source")).runs;
const fork = async (name, sourcePoint) => { const r = await order("thread.fork", { sourceThreadId: "source", targetThreadId: name, sourcePoint }); check(`${name} is made`, r._tag === "Success", r); };
await fork("whole", { type: "latest_stable" });
await fork("early", { type: "run", runId: runs[0].id });
await Promise.all([told("a fork of the end holds both turns", "whole", "three", "one,two,three"), told("a fork of the first turn holds only that", "early", "four", "one,four")]);
const after = files();
check("each fork has a session of its own", Object.keys(after).length === 3, Object.keys(after));
check("the source's session did not change", after[kept] === before[kept]);
await told("a fork goes on", "early", "five", "one,four,five");
await told("the source goes on without its forks", "source", "six", "one,two,six");
await fork("text", { type: "latest_stable" });
for (const f of fs.readdirSync(sessions, { recursive: true })) if (path.basename(f) === `${kept}.jsonl`) fs.rmSync(path.join(sessions, f));
await told("a fork of a session Claude lost starts from the written conversation", "text", "seven", "one,two,six,seven");
await server.stop();
model.close();
finish(root);
