// Sends messages into turns around the moment they end. Each must be worked on in exactly one run that
// is active until its answer ends: none lost, none answered twice, none on a run that is over.
// Four agents: the real `claude` and `codex` in front of a stand-in model, and the scripted ones of
// server/src/tools/check, whose late answers also ask, want approval and call T3's tools.
// No account and no network: homes, keys and the models' address are made up.
// usage: node tools/steer-check.mjs BINARY PORT [claude|codex|old-claude|old-codex …]    (uses PORT and PORT+1)
import crypto from "node:crypto";
import { answerRequests, supervised, waitForModel } from "./check-requests.mjs";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { check, finish, makeRoot, pause, startServer, until } from "./test-server.mjs";

const [binary, port, ...chosen] = process.argv.slice(2);
const kinds = chosen.length ? chosen : ["claude", "codex", "old-claude", "old-codex"];
const { root, repo } = makeRoot();
process.once("SIGTERM", () => process.exit(143));
const dir = (...name) => { const p = path.join(root, ...name); fs.mkdirSync(p, { recursive: true }); return p; };

// The model answers after a while with every word it was told to say, and knows a thread by the first.
const THINKS_MS = 250;
const asked = new Set();
const calls = [];
const model = http.createServer((q, r) => {
  const parts = [];
  q.on("data", (d) => parts.push(d));
  q.on("end", async () => {
    const json = (v, status = 200) => { r.writeHead(status, { "content-type": "application/json" }); r.end(JSON.stringify(v)); };
    const claude = q.url.startsWith("/v1/messages") && !q.url.includes("count_tokens");
    if (!claude && !q.url.includes("/responses")) return json({ input_tokens: 1 }, claude || q.url.includes("count_tokens") ? 200 : 404);
    const body = JSON.parse(Buffer.concat(parts));
    const texts = (body.messages ?? body.input).filter((m) => m.role === "user").flatMap((m) => (typeof m.content === "string" ? [m.content] : m.content.map((c) => c.text ?? "")));
    const words = [...new Set(texts.flatMap((t) => [...t.matchAll(/\bsay (\w+)/g)].map((m) => m[1])))];
    const said = `heard ${words.join(",")}.`;
    calls.push(said);
    for (const word of words) asked.add(word);
    await pause(THINKS_MS);
    if (claude && !body.stream) return json({ id: "m", type: "message", role: "assistant", model: body.model, content: [{ type: "text", text: said }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } });
    r.setHeader("content-type", "text/event-stream");
    const send = (type, more) => r.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...more })}\n\n`);
    const id = `msg_${crypto.randomUUID()}`;
    if (claude) {
      send("message_start", { message: { id, type: "message", role: "assistant", model: body.model, content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } } });
      send("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
      send("content_block_delta", { index: 0, delta: { type: "text_delta", text: said } });
      send("content_block_stop", { index: 0 });
      send("message_delta", { delta: { stop_reason: "end_turn" }, usage: { output_tokens: 2 } });
      send("message_stop", {});
    } else {
      send("response.created", { response: { id } });
      send("response.output_item.done", { item: { type: "message", role: "assistant", id, content: [{ type: "output_text", text: said }] } });
      send("response.completed", { response: { id, usage: { input_tokens: 1, input_tokens_details: null, output_tokens: 1, output_tokens_details: null, total_tokens: 2 } } });
    }
    r.end();
  });
});
await new Promise((done) => model.listen(Number(port) + 1, "127.0.0.1", done));

const work = dir("work");
for (const name of ["go", "sessions", "prompts"]) dir("work", name);
const scripted = (name) => {
  const file = path.join(root, name);
  fs.writeFileSync(file, `#!/bin/sh\nexec '${process.execPath}' '${path.join(import.meta.dirname, "../server/src/tools/check/stand-in.mjs")}' '${work}' ${name} "$@"\n`, { mode: 0o755 });
  return file;
};
const found = (name) => (kinds.includes(name) ? execFileSync("/bin/sh", ["-c", `command -v ${name}`], { encoding: "utf8" }).trim() : "/usr/bin/false");
const address = `http://127.0.0.1:${Number(port) + 1}`;
fs.writeFileSync(path.join(dir("codex-home"), "config.toml"), `model_provider = "local"\n[model_providers.local]\nname = "local"\nbase_url = "${address}/v1"\nenv_key = "STAND_IN"\nwire_api = "responses"\nrequest_max_retries = 0\nstream_max_retries = 0\nsupports_websockets = false\n`);
const agent = (driver, binaryPath, homePath) => ({ driver, enabled: true, config: { binaryPath, homePath } });
const server = await startServer(binary, port, {
  root, home: path.join(root, "home"),
  settings: { providerInstances: {
    codex: agent("codex", found("codex"), dir("codex-home")), claudeAgent: agent("claudeAgent", found("claude"), dir("claude-home")),
    oldcodex: agent("codex", scripted("codex"), dir("old-codex-home")), oldclaude: agent("claudeAgent", scripted("claude"), dir("old-claude-home")),
  } },
  extra: { HOME: dir("user"), CODEX_HOME: dir("codex-home"), CLAUDE_CONFIG_DIR: dir("claude-home"), T3CODE_RELAY_URL: "https://127.0.0.1:1",
    HTTP_PROXY: "http://127.0.0.1:1", ALL_PROXY: "http://127.0.0.1:1", ANTHROPIC_BASE_URL: address, ANTHROPIC_API_KEY: "stand-in", STAND_IN: "stand-in", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", SHELL: "/bin/sh", HTTPS_PROXY: "http://127.0.0.1:1", NO_PROXY: "127.0.0.1" },
});
const about = {
  claude: { instanceId: "claudeAgent", model: "claude-haiku-5-5" }, codex: { instanceId: "codex", model: "gpt-6-luna" },
  "old-claude": { instanceId: "oldclaude", model: "claude-haiku-5-5" }, "old-codex": { instanceId: "oldcodex", model: "gpt-6-luna" },
};
let count = 0;
const order = (type, more) => server.call("orchestration.dispatchCommand", { type, commandId: `c${++count}`, createdBy: "user", creationSource: "web", ...more });
const read = async (threadId) => (await server.call("orchestration.getThreadProjection", { threadId })).value;
const over = (run) => ["completed", "failed", "interrupted", "cancelled"].includes(run.status);
const say = (threadId, messageId, text, dispatchMode) => order("message.dispatch", { threadId, messageId, text, attachments: [], dispatchMode });
// Checkpoints of one folder are made one after the other, so the threads get several.
const FOLDERS = 8;
for (let i = 0; i < FOLDERS; i++) {
  const workspaceRoot = path.join(root, `repo${i}`);
  fs.cpSync(repo, workspaceRoot, { recursive: true });
  await server.call("projects.mutate", { type: "project.create", commandId: `p${i}`, projectId: `p${i}`, title: `p${i}`, workspaceRoot });
}

/** What the late message makes a scripted agent do, and what its answer then says. */
const late = [
  () => ["SAY late", /^late$/],
  () => ["ASK Blue or red?", /^answered: .*Yes/],
  () => ["APPROVE echo hi", /^decided: .*(allow|accept)/],
  (word) => [`CALL create_threads ${JSON.stringify({ threads: [{ title: `made by ${word}`, prompt: "SAY made" }] })}\nSAY late`, /^late$/],
];
const settle = async (id, runs, expected, answered) => {
  return until(async () => {
    const p = await read(id);
    await answerRequests(p, expected, answered, order);
    return p.runs.length >= runs && p.runs.every(over) && !p.runtimeRequests.some((r) => r.status === "pending") ? p : pause(150);
  }, 40000);
};

/**
 * One turn, and a message for it `ms` after the moment that lets it end. With `then` "stop", Stop follows
 * at once. A "short" turn waits for nothing: it is over a few milliseconds after it began. An "early"
 * message comes before that turn has begun, so it waits and goes into it in the moment it begins.
 */
async function race(kind, i, ms, then = "") {
  const stop = then === "stop";
  const short = then === "short" || then === "early";
  const real = !kind.startsWith("old-");
  const word = `${kind.replace("-", "")}${then}${i}`;
  const id = `thread-${word}`;
  const made = await order("thread.create", { threadId: id, projectId: `p${i % FOLDERS}`, title: id, modelSelection: about[kind], runtimeMode: "approval-required", interactionMode: "default", branch: null, worktreePath: null });
  if (made._tag !== "Success") return { id, wrong: "no thread" };
  supervised(await read(id));
  const begun = say(id, `first-${word}`, real ? `say ${word}` : short ? "SAY first" : `HOLD ${word}\nSAY first`, { type: "start_immediately" });
  const firstCall = () => waitForModel({ threadId: id, dispatched: begun, called: () => !real || asked.has(word), read, order });
  let run;
  if (then === "early") run = { id: `run:thread:${id}:ordinal:1` };
  else if (short) {
    await begun;
    run = await until(async () => (await read(id)).runs[0]);
  } else {
    run = await firstCall();
    if (!real) fs.writeFileSync(path.join(work, "go", word), "");
  }
  if (!run) return { id, wrong: "no turn" };
  if (then !== "early") await pause(ms);
  const [text, answer] = real ? [`say late${word}`, new RegExp(`^heard ${word},late${word}\\.$`)] : late[i % late.length](word);
  const steer = say(id, `late-${word}`, text, { type: "steer_active", targetRunId: run.id });
  // For the early race put both messages on the wire before the first read.
  const [sent] = await Promise.all([steer, then === "early" && real ? firstCall() : undefined]);
  if (stop) await order("run.interrupt", { threadId: id, runId: run.id });
  if (sent._tag !== "Success") return { id, wrong: sent };
  const expected = { kind, script: text, cwd: path.join(root, `repo${i % FOLDERS}`) };
  const answered = new Set();
  await settle(id, 1, expected, answered);
  // Long enough for an answer that nobody wants any more.
  await pause(stop ? THINKS_MS + 900 : 500);
  const p = await settle(id, 1, expected, answered);
  if (!p) return { id, wrong: "no end", now: (await read(id)).runs.map((r) => r.status) };
  const home = p.runs.find((r) => r.id === p.messages.find((m) => m.id === `late-${word}`)?.runId);
  const answers = p.turnItems.filter((t) => t.type === "assistant_message" && answer.test((t.text ?? "").trim()));
  const outside = p.turnItems.filter((t) => t.type === "assistant_message" || t.type === "dynamic_tool").filter((t) => { const r = p.runs.find((x) => x.id === t.runId); return !r || Date.parse(t.startedAt) > Date.parse(r.completedAt); });
  const notes = p.turnItems.filter((t) => t.title === "Steer delivery not confirmed").length;
  const heard = real ? calls.filter((c) => c.endsWith(`,late${word}.`)).length : undefined;
  const own = home?.userMessageId === `late-${word}`;
  // A message that waited for the turn had a run of its own meanwhile, which is not listed any more.
  const waited = own ? home.ordinal > 2 : p.turnItems.some((t) => t.inputIntent === "promoted_queued_to_steer");
  const seen = { id, ms, own, waited, runs: p.runs.map((r) => r.status), answers: answers.length, notes, heard, outside: outside.length };
  const refused = JSON.stringify(p.turnItems).includes("parent_not_active");
  if (stop) return { ...seen, wrong: outside.length || refused || answers.length + notes > 1 || (!own && p.runs.length !== 1) ? "after a stop" : undefined };
  const fine = p.runs.every((r) => r.status === "completed") && answers.length === 1 && answers[0].runId === home?.id && !outside.length && !refused && !notes && (heard ?? 1) === 1 && p.runs.length === (own ? 2 : 1);
  return { ...seen, wrong: fine ? undefined : `not right: ${JSON.stringify(p.turnItems.filter((t) => t.type === "assistant_message").map((t) => t.text)).slice(0, 200)}` };
}

async function checkAgent(kind) {
  const real = !kind.startsWith("old-");
  // A scripted agent looks every 30 ms whether it may go on; the model takes its time and the rest a little more.
  const from = real ? THINKS_MS - 60 : 0;
  const [each, step] = real ? [18, 9] : [12, 6];
  const seen = await Promise.all([
    ...Array.from({ length: each }, (_, i) => race(kind, i, from + i * step)),
    ...Array.from({ length: 6 }, (_, i) => race(kind, i, real ? THINKS_MS - 200 + i * 45 : i * 10, "stop")),
    ...Array.from({ length: real ? 0 : 8 }, (_, i) => race(kind, i, i * 5, "short")),
    ...Array.from({ length: 6 }, (_, i) => race(kind, i, 0, "early")),
  ]);
  const sent = seen.filter((s) => !s.id.includes("stop"));
  const stops = seen.filter((s) => s.id.includes("stop"));
  check(`${kind}: ${sent.length} messages around the begin and the end of a turn are answered once, in a run that is active`, !sent.some((s) => s.wrong), sent.filter((s) => s.wrong));
  check(`${kind}: after a stop nothing is worked on`, !stops.some((s) => s.wrong), stops.filter((s) => s.wrong));
  check(`${kind}: some of them had waited for the turn to begin`, sent.some((s) => s.waited));
  console.log(`     ${sent.filter((s) => s.own === false).length} joined the turn, ${sent.filter((s) => s.own).length} got a run of their own; of 6 stopped ones ${stops.filter((s) => s.notes).length} were told as not delivered`);
}
try {
  for (const kind of kinds) await checkAgent(kind);
} finally {
  model.close();
  await server.stop();
}
finish(root);
