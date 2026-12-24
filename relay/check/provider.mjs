// Stands in for the `codex` program: needs no sign-in, reaches no provider, runs nothing. Its answer
// is a long one that arrives in small pieces, each with the time it left.
import readline from "node:readline";

if (process.argv[2] === "--version") { console.log("codex-cli 0.157.0"); process.exit(0); }
if (process.argv[2] !== "app-server") process.exit(1);
const send = (frame) => process.stdout.write(`${JSON.stringify(frame)}\n`);
const PIECES = Number(process.env.PIECES ?? 300);
let turns = 0;
// The official server refuses an answer that lacks any of these.
const thread = (id, cwd) => ({
  thread: { id, sessionId: id, cwd, model: "stand-in", modelProvider: "openai", historyMode: "paginated", turns: [], cliVersion: "0.157.0", createdAt: 1, updatedAt: 1, ephemeral: false, preview: "", projectId: null, source: "appServer", status: { type: "idle" } },
  model: "stand-in", modelProvider: "openai", cwd, approvalPolicy: "never", approvalsReviewer: "user", sandbox: { type: "dangerFullAccess" },
});
const answers = {
  initialize: () => ({ codexHome: process.env.CODEX_HOME ?? "/nowhere", userAgent: "stand-in/0.157.0", platformFamily: "unix", platformOs: process.platform }),
  "account/read": () => ({ account: { type: "chatgpt", email: "check@example.invalid", planType: "plus" }, requiresOpenaiAuth: true }),
  "skills/list": () => ({ data: [] }),
  "account/rateLimits/read": () => ({ rateLimits: { primary: null, secondary: null } }),
  "model/list": () => ({ data: [{ id: "stand-in", model: "stand-in", displayName: "Stand-in", hidden: false, isDefault: true, inputModalities: ["text"], supportedReasoningEfforts: [{ reasoningEffort: "low", description: "" }], defaultReasoningEffort: "low" }], nextCursor: null }),
  "config/read": () => ({ config: {}, origins: {} }),
  "thread/start": ({ cwd }) => thread("stand-in-thread", cwd),
  "thread/resume": ({ threadId, cwd }) => thread(threadId, cwd),
  "thread/backgroundTerminals/list": () => ({ data: [], nextCursor: null }),
  "turn/start": () => ({ turn: { id: `turn-${++turns}`, items: [], status: "inProgress", error: null } }),
};
async function turn({ threadId }) {
  const turnId = `turn-${turns}`;
  const tell = (method, params) => send({ method, params: { threadId, turnId, ...params }, emittedAtMs: Date.now() });
  tell("turn/started", { turn: { id: turnId, items: [], status: "inProgress", error: null } });
  const said = { type: "agentMessage", id: `said-${turns}`, phase: "final_answer" };
  tell("item/started", { item: { ...said, text: "" }, startedAtMs: Date.now() });
  let text = "";
  for (let i = 0; i < PIECES; i += 1) {
    // Paragraphs, because the official server passes on whole ones.
    const part = `${i}@${Date.now()} ${i % 5 === 4 ? "\n\n" : ""}`;
    text += part;
    tell("item/agentMessage/delta", { itemId: said.id, delta: part });
    await new Promise((done) => setTimeout(done, 40));
  }
  tell("item/completed", { item: { ...said, text }, completedAtMs: Date.now() });
  tell("turn/completed", { turn: { id: turnId, items: [], status: "completed", error: null } });
}
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params = {} } = JSON.parse(line);
  if (id === undefined || method === undefined) return;
  if (!answers[method]) return send({ id, error: { code: -32601, message: `the stand-in does not know ${method}` } });
  send({ id, result: answers[method](params ?? {}) });
  if (method === "turn/start") turn(params);
}).on("close", () => process.exit(0));
