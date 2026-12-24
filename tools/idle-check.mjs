// Lets idle agents reach the end of their two minutes in a running server, with stand-ins for `claude`
// and `codex`: messages sent just then must be answered by a process that resumes the conversation.
// It takes two and a half minutes, because it waits for the real time. No account, no network.
// usage: node tools/idle-check.mjs BINARY PORT
import fs from "node:fs";
import path from "node:path";
import { check, finish, makeRoot, pause, startServer, until } from "./test-server.mjs";

const [binary, port] = process.argv.slice(2);
const THREADS = 40;
const LIMIT_MS = 120000;
const { root, repo } = makeRoot();
process.once("SIGTERM", () => process.exit(143));
const dir = (name) => { const p = path.join(root, name); fs.mkdirSync(p, { recursive: true }); return p; };
const program = (name, text) => { const p = path.join(dir("bin"), name); fs.writeFileSync(p, text, { mode: 0o755 }); return p; };

// It keeps a conversation in a file, answers with all its words, and takes half a second to end.
const claude = program("claude", `#!/bin/sh
case "$*" in *--version*) echo '2.1.170 (Claude Code)'; exit ;; auth*) echo '{"loggedIn":true}'; exit ;; esac
session="s-$$"
while [ $# -gt 0 ]; do [ "$1" = --resume ] && session=$2; shift; done
[ -z "$BLOODCODE_THREAD_ID" ] || echo "$BLOODCODE_THREAD_ID $session" >> "$NOTES/launches"
while read -r line; do
  case "$line" in
    *'"type":"control_request"'*)
      id=$(printf '%s' "$line" | sed 's/.*"request_id":"\\([^"]*\\)".*/\\1/')
      echo '{"type":"control_response","response":{"subtype":"success","request_id":"'"$id"'","response":{}}}' ;;
    *'"type":"user"'*)
      echo "$line" | sed 's/.*say \\([a-z]*\\).*/\\1/' >> "$NOTES/$session"
      echo '{"type":"system","subtype":"init","session_id":"'"$session"'","model":"m"}'
      echo '{"type":"assistant","session_id":"'"$session"'","message":{"id":"m'$$'","content":[{"type":"text","text":"heard '"$(tr '\\n' ' ' < "$NOTES/$session")"'."}]}}'
      echo '{"type":"result","subtype":"success","is_error":false,"session_id":"'"$session"'"}' ;;
  esac
done
[ -z "$BLOODCODE_THREAD_ID" ] || echo "$BLOODCODE_THREAD_ID" >> "$NOTES/ends"
sleep 0.5
`);
const codex = program("codex", `#!/bin/sh\nexec '${process.execPath}' '${path.join(import.meta.dirname, "stand-in-codex.mjs")}' "$@"\n`);
const login = path.join(dir("codex"), "auth.json");
fs.writeFileSync(login, "{}");
const notes = dir("notes");
const server = await startServer(binary, port, {
  root, home: path.join(root, "home"),
  settings: { providers: { claudeAgent: { binaryPath: claude }, codex: { binaryPath: codex } } },
  extra: { HOME: dir("user"), CODEX_HOME: path.dirname(login), CLAUDE_CONFIG_DIR: dir("claude"), NOTES: notes, T3_STAND_IN_GH: notes, SHELL: "/bin/sh", HTTPS_PROXY: "http://127.0.0.1:1", HTTP_PROXY: "http://127.0.0.1:1" },
});
const by = { createdBy: "user", creationSource: "web" };
let count = 0;
const order = (type, more) => server.call("orchestration.dispatchCommand", { type, commandId: `c${++count}`, ...by, ...more });
const read = async (threadId) => (await server.call("orchestration.getThreadProjection", { threadId })).value;
const over = ["completed", "failed", "interrupted", "cancelled"];
const make = (threadId, instanceId, model) => order("thread.create", { threadId, projectId: "p", title: threadId, modelSelection: { instanceId, model }, runtimeMode: "approval-required", interactionMode: "default", branch: null, worktreePath: null });
const say = (threadId, word) => order("message.dispatch", { threadId, messageId: `m${++count}`, text: `say ${word}`, attachments: [], dispatchMode: { type: "start_immediately" } });
/** When the thread has `runs` runs that are over. */
const settled = (threadId, runs, ms) => until(async () => { const p = await read(threadId); return p.runs.length === runs && p.runs.every((r) => over.includes(r.status)) ? p : pause(200); }, ms);

await server.call("projects.mutate", { type: "project.create", commandId: "p", projectId: "p", title: "p", workspaceRoot: repo });
const names = Array.from({ length: THREADS }, (_, i) => `t${i}`);
await Promise.all([...names.map((n) => make(n, "claudeAgent", "claude-haiku-5-5")), make("open", "codex", "gpt-6-luna"), make("closed", "codex", "gpt-6-luna"), make("looked", "claudeAgent", "claude-haiku-5-5")]);
const views = ["open", "looked"].map((threadId) => server.stream("orchestration.subscribeThread", { threadId }));
await Promise.all([...names, "open", "closed", "looked"].map((n) => say(n, "one")));
const firsts = await Promise.all([...names, "open", "closed", "looked"].map((n) => settled(n, 1, 30000)));
const ended = Date.now();
check("every first turn ends well", firsts.every((p) => p?.runs[0].status === "completed"), firsts.map((p) => p?.runs[0].status));
const agents = () => server.family().filter((p) => p.command.includes(path.join(root, "bin")) || p.command.includes("stand-in-codex")).filter((p) => !/--version/.test(p.command));
const codexes = () => agents().filter((p) => p.command.includes("stand-in-codex") && p.command.includes("app-server")).length;
await pause(LIMIT_MS - 15000 - (Date.now() - ended));
check("nobody is closed before two minutes", agents().length >= THREADS + 3, agents().length);

// Each thread's own two minutes began with its answer, at most a few seconds before `ended`.
const born = Object.fromEntries(names.map((n, i) => [n, Date.parse(firsts[i].runs[0].completedAt)]));
const sent = await Promise.all(names.map(async (n, i) => {
  await pause(born[n] + LIMIT_MS - 1500 + i * 75 - Date.now());
  const from = Date.now();
  const answer = await say(n, "two");
  const p = await settled(n, 2, 30000);
  return { n, ok: answer._tag === "Success", runs: p?.runs.map((r) => r.status), words: JSON.stringify(p?.turnItems ?? p).match(/heard [a-z ]*\./g)?.at(-1), took: Date.now() - from };
}));
check(`all ${THREADS} messages sent around the end are answered in their conversation`, sent.every((s) => s.ok && s.runs?.join() === "completed,completed" && s.words === "heard one two ."), sent.filter((s) => s.words !== "heard one two ."));
const launches = fs.readFileSync(path.join(notes, "launches"), "utf8").trim().split("\n").map((l) => l.split(" "));
const again = names.filter((n) => launches.filter(([t]) => t === n).length === 2);
check("some went to the process they had, and some to one that resumed", again.length > 0 && again.length < THREADS, again.length);
check("a second process goes on in the session of the first", again.every((n) => new Set(launches.filter(([t]) => t === n).map(([, s]) => s)).size === 1));
console.log(`     ${THREADS - again.length} went to the process they had, ${again.length} to a new one; the slowest answer took ${Math.max(...sent.map((s) => s.took))} ms`);

check("a Claude that a client looks at is closed too", !!(await until(() => fs.readFileSync(path.join(notes, "ends"), "utf8").split("\n").includes("looked"), 5000)));
check("a Codex goes after two minutes, but not the one a client looks at", !!(await until(() => codexes() === 1, 5000)), codexes());
fs.writeFileSync(login, '{"changed":true}');
check("that one goes once its sign-in changes", !!(await until(() => codexes() === 0, 12000)), codexes());
for (const v of views) v.stop();
await server.stop();
finish(root);
