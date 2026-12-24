// Stands in for the Codex and Claude Code programs, so that a check needs no sign-in and reaches no
// provider. `node stand-in.mjs codex app-server` speaks enough of Codex's protocol for one kind of
// turn: it runs one harmless command, whose output arrives in pieces, and answers with a sentence.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { isAbsolute } from "node:path";
import readline from "node:readline";

const [who, first] = process.argv.slice(2);
if (first === "--version") {
  console.log(who === "codex" ? "codex-cli 0.157.0" : "2.1.0 (Claude Code)");
  process.exit(0);
}
// Titles and branch names come from other commands. The server does without them.
if (who !== "codex" || first !== "app-server") process.exit(1);
const codexHome = process.env.CODEX_HOME;
if (!codexHome || !isAbsolute(codexHome)) {
  console.error("Supply an absolute disposable CODEX_HOME for the stand-in");
  process.exit(1);
}

const send = (frame) => process.stdout.write(`${JSON.stringify(frame)}\n`);
const now = () => Date.now();
// Codex never gives an id twice, and the server tells threads and items apart by them.
const own = randomUUID();
let turns = 0;
// The official server validates both the session metadata and the enclosing thread reply.
const thread = (id, cwd) => ({
  thread: {
    id, sessionId: id, cwd, model: "stand-in", modelProvider: "openai", historyMode: "paginated", turns: [],
    cliVersion: "0.157.0", createdAt: 1, updatedAt: 1, ephemeral: false, preview: "", projectId: null,
    source: "appServer", status: { type: "idle" },
  },
  model: "stand-in", modelProvider: "openai", cwd, approvalPolicy: "on-request", approvalsReviewer: "user", sandbox: { type: "readOnly" },
});
const answers = {
  initialize: () => ({ codexHome, userAgent: "stand-in/0.157.0", platformFamily: "unix", platformOs: process.platform }),
  "account/read": () => ({ account: { type: "chatgpt", email: "check@example.invalid", planType: "plus" }, requiresOpenaiAuth: true }),
  "skills/list": () => ({ data: [] }),
  "account/rateLimits/read": () => ({ rateLimits: { primary: null, secondary: null } }),
  "model/list": () => ({
    data: [{
      id: "stand-in", model: "stand-in", displayName: "Stand-in", hidden: false, isDefault: true, inputModalities: ["text"],
      supportedReasoningEfforts: [{ reasoningEffort: "low", description: "" }], defaultReasoningEffort: "low",
    }],
    nextCursor: null,
  }),
  "config/read": () => ({ config: {}, origins: {} }),
  "thread/start": ({ cwd }) => thread(`stand-in-thread-${own}`, cwd),
  "thread/resume": ({ threadId, cwd }) => thread(threadId, cwd),
  "thread/backgroundTerminals/list": () => ({ data: [], nextCursor: null }),
  "turn/start": () => ({ turn: { id: `stand-in-turn-${own}-${++turns}`, items: [], status: "inProgress", error: null } }),
};

async function turn({ threadId, cwd }) {
  const turnId = `stand-in-turn-${own}-${turns}`;
  const tell = (method, params) => send({ method, params: { threadId, turnId, ...params }, emittedAtMs: now() });
  const [program, args] = process.platform === "win32" ? ["cmd.exe", ["/d", "/c", "echo one& echo two"]] : ["/bin/sh", ["-c", "echo one; sleep 1; echo two"]];
  const command = [program, ...args].join(" ");
  const run = { type: "commandExecution", id: `run-${own}-${turns}`, command, cwd, processId: null, source: "agent", commandActions: [{ type: "unknown", command }] };
  tell("turn/started", { turn: { id: turnId, items: [], status: "inProgress", error: null } });
  tell("item/started", { item: { ...run, status: "inProgress", aggregatedOutput: null, exitCode: null }, startedAtMs: now() });
  const child = spawn(program, args, { cwd, stdio: ["ignore", "pipe", "ignore"] });
  let output = "";
  child.stdout.on("data", (part) => {
    output += part;
    tell("item/commandExecution/outputDelta", { itemId: run.id, delta: String(part) });
  });
  const exitCode = await new Promise((done) => { child.on("close", done); child.on("error", () => done(-1)); });
  tell("item/completed", { item: { ...run, status: exitCode === 0 ? "completed" : "failed", aggregatedOutput: output, exitCode }, completedAtMs: now() });
  const said = { type: "agentMessage", id: `said-${own}-${turns}`, phase: "final_answer" };
  const text = `The stand-in ran its command (${output.trim().split(/\s+/).join(" ")}).`;
  tell("item/started", { item: { ...said, text: "" }, startedAtMs: now() });
  for (const part of text.match(/.{1,12}/g)) tell("item/agentMessage/delta", { itemId: said.id, delta: part });
  tell("item/completed", { item: { ...said, text }, completedAtMs: now() });
  tell("turn/completed", { turn: { id: turnId, items: [], status: "completed", error: null } });
}

readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params = {} } = JSON.parse(line);
  if (id === undefined || method === undefined) return;
  const answer = answers[method];
  if (!answer) return send({ id, error: { code: -32601, message: `the stand-in does not know ${method}` } });
  send({ id, result: answer(params ?? {}) });
  if (method === "turn/start") turn({ cwd: process.cwd(), ...params });
}).on("close", () => process.exit(0));
