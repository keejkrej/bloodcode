// Runs a server with two accounts of Codex and two of Claude, as stand-ins without a model or a
// network, and checks that nothing of one reaches the other: status, models, limits, sessions,
// threads, delegated agents, scheduled tasks and writing. Then signs in and out, and takes over the
// accounts of an invented T3 Code.
// usage: node tools/accounts-check.mjs BINARY PORT
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { check, finish, makeRoot, pause, startServer, until } from "./test-server.mjs";

const [binary, port] = process.argv.slice(2);
const { root, repo } = makeRoot();
process.once("SIGTERM", () => process.exit(143));
const dir = (name) => { const p = path.join(root, name); fs.mkdirSync(p, { recursive: true }); return p; };
const user = dir("user"), notes = dir("notes"), bin = dir("bin");
for (const kind of ["codex", "claude"]) fs.writeFileSync(path.join(bin, kind), `#!/bin/sh\nexec '${process.execPath}' '${path.join(import.meta.dirname, "stand-in-account.mjs")}' ${kind} '${notes}' "$@"\n`, { mode: 0o755 });
const PATH = `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`;
fs.writeFileSync(path.join(user, ".profile"), `PATH='${PATH}'\nexport PATH\n`);
const git = (...args) => execFileSync("/usr/bin/git", args, { cwd: repo, encoding: "utf8", env: { PATH, HOME: user } });
fs.writeFileSync(path.join(user, ".gitconfig"), "[user]\n\tname = T\n\temail = t@example.com\n");
fs.writeFileSync(path.join(repo, "a"), "1\n");
git("add", "."); git("commit", "-q", "-m", "Start");

const HOMES = { codex: [".codex", "auth.json"], codex_2: [".codex-two", "auth.json"], claudeAgent: [".claude", ".credentials.json"], claudeAgent_2: [".claude-two", ".credentials.json"] };
const mail = { codex: "c1@example.com", codex_2: "c2@example.com", claudeAgent: "a1@example.com", claudeAgent_2: "a2@example.com" };
const plans = { codex: "plus", codex_2: "pro", claudeAgent: "pro", claudeAgent_2: "max" };
const ids = Object.keys(HOMES);
for (const id of ids) fs.writeFileSync(path.join(dir(path.join("user", HOMES[id][0])), HOMES[id][1]), JSON.stringify({ email: mail[id], plan: plans[id], used: id === "codex" ? 10 : 70 }));
const MARK = [{ name: "MARK", value: "two", sensitive: false }];
const server = await startServer(binary, port, {
  root, home: path.join(root, "home"),
  settings: {
    providerInstances: {
      codex_2: { driver: "codex", displayName: "Second", enabled: true, environment: MARK, config: { setupMode: "existing", homePath: "~/.codex-two" } },
      claudeAgent_2: { driver: "claudeAgent", displayName: "Other", enabled: true, config: { homePath: "~/.claude-two" } },
    },
    textGenerationModelSelection: { instanceId: "codex_2", model: "gpt-codex-two" },
    sourceControlWriterModelSelection: { instanceId: "claudeAgent_2", model: "claude-haiku-5-5" },
  },
  extra: { PATH, HOME: user, SHELL: "/bin/sh", CODEX_HOME: "", CLAUDE_CONFIG_DIR: "", HTTPS_PROXY: "http://127.0.0.1:1", HTTP_PROXY: "http://127.0.0.1:1" },
});
const noted = (what) => fs.existsSync(path.join(notes, "accounts.ndjson")) ? fs.readFileSync(path.join(notes, "accounts.ndjson"), "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((n) => !what || n.what === what) : [];

// ---- what each account is
const providers = async (fresh = true) => Object.fromEntries((await server.call("server.refreshProviders", { fresh })).value.providers.map((p) => [p.instanceId, p]));
let all = await providers();
check("all four are ready, each as its own account", ids.every((id) => all[id]?.status === "ready" && all[id].auth.email === mail[id]), ids.map((id) => [id, all[id]?.status, all[id]?.auth, all[id]?.message]));
check("each has its own plan", new Set(ids.map((id) => all[id].auth.label)).size === 4, ids.map((id) => all[id].auth.label));
check("and its own name", all.codex_2.displayName === "Second" && all.claudeAgent_2.displayName === "Other" && all.codex.displayName === "Codex");
check("and its own models", ids.every((id) => all[id].models.some((m) => m.name === `Only ${mail[id]}`) && !all[id].models.some((m) => m.name.startsWith("Only") && m.name !== `Only ${mail[id]}`)), ids.map((id) => all[id].models.map((m) => m.name)));
check("and its own limits", all.codex.usageLimits?.windows[0].usedPercent === 10 && all.codex_2.usageLimits?.windows[0].usedPercent === 70, [all.codex.usageLimits, all.codex_2.usageLimits]);
check("and continues only its own conversations", new Set(ids.map((id) => all[id].continuation.groupKey)).size === 4 && all.codex_2.continuation.groupKey === `codex:home:${path.join(user, ".codex-two")}`, ids.map((id) => all[id].continuation));

// ---- threads
const by = { createdBy: "user", creationSource: "web" };
let count = 0;
const order = (type, more) => server.call("orchestration.dispatchCommand", { type, commandId: `c${++count}`, ...by, ...more });
const read = async (threadId) => (await server.call("orchestration.getThreadProjection", { threadId })).value;
const over = ["completed", "failed", "interrupted", "cancelled"];
const make = (threadId, instanceId) => order("thread.create", { threadId, projectId: "p", title: threadId, modelSelection: { instanceId, model: "m" }, runtimeMode: "full-access", interactionMode: "default", branch: null, worktreePath: null });
const settled = (threadId, runs) => until(async () => { const p = await read(threadId); return p.runs.length === runs && p.runs.every((r) => over.includes(r.status)) ? p : pause(100); }, 20000);
const said = (p) => JSON.stringify(p?.turnItems ?? p ?? null).match(/(?:I am|Called as) [\w.-]+(?:@example\.com)?\./g) ?? [];
const say = async (threadId, runs, text = "Who are you?", more = {}) => { const sent = await order("message.dispatch", { threadId, messageId: `m${++count}`, text, attachments: [], dispatchMode: { type: "start_immediately" }, ...more }); if (sent._tag !== "Success") console.log(JSON.stringify(sent)); return settled(threadId, runs); };
await server.call("projects.mutate", { type: "project.create", commandId: "p", projectId: "p", title: "p", workspaceRoot: repo });
await Promise.all(ids.map((id) => make(`t-${id}`, id)));
let answers = await Promise.all(ids.map((id) => say(`t-${id}`, 1)));
check("a thread runs as the account it names", ids.every((id, i) => said(answers[i]).join() === `I am ${mail[id]}.`), answers.map(said));
const turns = noted("turn");
check("with that account's home and variables", turns.length === 4 && turns.every((t) => t.home === path.join(user, HOMES[ids.find((id) => mail[id] === t.who)][0])) && turns.filter((t) => t.env.includes("MARK=two")).map((t) => t.who).join() === mail.codex_2, turns);
const moved = await say("t-codex", 2, "And now?", { modelSelection: { instanceId: "codex_2", model: "gpt-codex-two" } });
check("a thread moves to another account, in a conversation of its own there", said(moved).at(-1) === `I am ${mail.codex_2}.` && noted("session").filter((s) => s.who === mail.codex_2).every((s) => !s.resumed), noted("session"));
const back = await say("t-codex", 3, "And back?", { modelSelection: { instanceId: "codex", model: "gpt-codex" } });
check("and back", said(back).at(-1) === `I am ${mail.codex}.`, said(back));

// ---- writing
const launched = await server.call("orchestration.launchThread", { commandId: "launch", ...by, threadId: "t-named", projectId: "p", title: "Say who you are", generateTitle: true, modelSelection: { instanceId: "claudeAgent", model: "m" }, runtimeMode: "full-access", interactionMode: "default", workspaceStrategy: { type: "root" }, initialMessage: { messageId: "first", text: "Say who you are", attachments: [] } });
const named = await until(async () => { const p = await read("t-named"); return p?.thread?.title?.startsWith("Named by") ? p : pause(100); }, 20000);
check("titles are written by the account chosen for them", named?.thread.title === `Named by ${mail.codex_2}`, [(await read("t-named"))?.thread?.title, noted("write")]);
fs.writeFileSync(path.join(repo, "a"), "2\n");
const work = server.stream("git.runStackedAction", { actionId: "act", cwd: repo, action: "commit" });
await work.ended;
check("commit messages by the one chosen for those", git("log", "-1", "--format=%s").trim() === `Written by ${mail.claudeAgent_2}`, [git("log", "-1", "--format=%s"), work.got.at(-1)]);

// ---- delegated agents
for (const [from, to] of [["t-claudeAgent", "codex_2"], ["t-codex_2", "claudeAgent_2"]]) {
  const model = to === "codex_2" ? "gpt-codex-two" : "claude-haiku-5-5";
  await say(from, 2, `CALL delegate_task ${JSON.stringify({ task: `Who are you, for ${to}?`, target: { type: "provider", providerInstanceId: to, model }, mode: "async" })}`);
  const agent = await until(() => noted("turn").find((t) => t.text.includes(`Who are you, for ${to}?`) && !t.text.startsWith("CALL")), 15000);
  check(`an agent that ${from} delegates to ${to} runs as that account`, agent?.who === mail[to], agent ?? noted("call").at(-1));
}

// ---- scheduled tasks
const saved = await server.call("scheduledTasks.upsert", { id: "task", title: "Task", prompt: "Who runs the task?", enabled: true, schedule: { type: "interval", everyMs: 86400000 }, projectId: "p", threadId: null, workspaceStrategy: { type: "root" }, modelSelection: { instanceId: "claudeAgent_2", model: "claude-haiku-5-5" }, runtimeMode: "full-access", interactionMode: "default", creationSource: "web" });
await server.call("scheduledTasks.runNow", { id: "task", taskId: "task" });
const ran = await until(() => noted("turn").find((t) => t.text.includes("Who runs the task?")), 15000);
check("a scheduled task runs as the account it names", ran?.who === mail.claudeAgent_2, ran ?? saved);

if (process.argv[4] !== "separate") {
  const { signIn } = await import("./accounts-sign-in.mjs");
  await signIn({ server, providers, noted, say, said, mail, HOMES, user, notes, root, port, binary });
}
await server.stop();
finish(root);
