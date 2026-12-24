// Adds a second and a third account of Codex and of Claude to a server that knows only the usual
// ones, with the very calls the app's dialog makes, signs each in through a stand-in, and checks
// that a thread of each runs as that account. No model, no network, no account of anyone.
// usage: node tools/accounts-add.mjs BINARY PORT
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
fs.writeFileSync(path.join(dir("user/.codex"), "auth.json"), JSON.stringify({ email: "c1@example.com", plan: "plus" }));
fs.writeFileSync(path.join(dir("user/.claude"), ".credentials.json"), JSON.stringify({ email: "a1@example.com", plan: "pro" }));
const server = await startServer(binary, port, { root, home: path.join(root, "home"), settings: {}, extra: { PATH, HOME: user, SHELL: "/bin/sh", CODEX_HOME: "", CLAUDE_CONFIG_DIR: "", HTTPS_PROXY: "http://127.0.0.1:1", HTTP_PROXY: "http://127.0.0.1:1" } });
const providers = async () => Object.fromEntries((await server.call("server.refreshProviders", { fresh: true })).value.providers.map((p) => [p.instanceId, p]));
const noted = (what) => fs.existsSync(path.join(notes, "accounts.ndjson")) ? fs.readFileSync(path.join(notes, "accounts.ndjson"), "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((n) => n.what === what) : [];

const usual = await until(async () => { const all = await providers(); return all.codex?.auth?.email && all.claudeAgent?.auth?.email ? all : pause(200); }, 20000);
check("the usual accounts are there by themselves", usual?.codex.auth.email === "c1@example.com" && usual.claudeAgent.auth.email === "a1@example.com", usual);

const approve = path.join(notes, "approve");
const added = [["codex_work", "codex", "Codex Work", ".codex-work", "auth.json"], ["codex_lab", "codex", "Codex Lab", ".codex-lab", "auth.json"], ["claudeAgent_work", "claudeAgent", "Claude Work", ".claude-work", ".credentials.json"], ["claudeAgent_lab", "claudeAgent", "Claude Lab", ".claude-lab", ".credentials.json"]];
for (const [id, driver, name, folder, login] of added) {
  const config = driver === "codex" ? { setupMode: "existing", homePath: `~/${folder}` } : { homePath: `~/${folder}` };
  const made = await server.call("server.updateSettings", { patch: {}, providerInstanceMutation: { operation: "create", instanceId: id, instance: { driver, displayName: name, enabled: true, config } } });
  const seen = await until(async () => { const p = (await providers())[id]; return p?.auth?.status === "unauthenticated" ? p : pause(200); }, 15000);
  check(`${name} appears signed out under its own name`, made._tag === "Success" && seen?.displayName === name && seen.setup.canAuthenticate, seen ?? made);
  const watched = server.stream("provider.auth.subscribe", { instanceId: id });
  const phase = (want) => until(() => watched.got.at(-1)?.phase === want && watched.got.at(-1), 15000);
  await until(() => watched.got.length > 0, 5000);
  const begun = await server.call("provider.auth.start", { instanceId: id, callbackMode: "server" });
  const waiting = await phase("waiting");
  check(`${name} opens a page to sign in`, begun._tag === "Success" && !!waiting?.interaction, waiting ?? begun);
  fs.writeFileSync(approve, "");
  const done = await phase("succeeded");
  fs.rmSync(approve);
  watched.stop?.();
  const ready = await until(async () => { const p = (await providers())[id]; return p.status === "ready" ? p : pause(200); }, 15000);
  check(`${name} is signed in, in its own folder`, !!done && ready?.auth.email === `new-${folder}@example.com` && fs.existsSync(path.join(user, folder, login)), ready ?? done);
}
const all = await providers();
check("six accounts, six people", new Set(["codex", "claudeAgent", ...added.map((a) => a[0])].map((id) => all[id].auth.email)).size === 6, Object.values(all).map((p) => p.auth?.email));

const by = { createdBy: "user", creationSource: "web" };
let count = 0;
const order = (type, more) => server.call("orchestration.dispatchCommand", { type, commandId: `c${++count}`, ...by, ...more });
await server.call("projects.mutate", { type: "project.create", commandId: "p", projectId: "p", title: "p", workspaceRoot: repo });
for (const [id, , name, folder] of added) {
  await order("thread.create", { threadId: `t-${id}`, projectId: "p", title: name, modelSelection: { instanceId: id, model: "m" }, runtimeMode: "full-access", interactionMode: "default", branch: null, worktreePath: null });
  await order("message.dispatch", { threadId: `t-${id}`, messageId: `m${++count}`, text: "Who are you?", attachments: [], dispatchMode: { type: "start_immediately" } });
  const turn = await until(() => noted("turn").find((t) => t.who === `new-${folder}@example.com`), 15000);
  check(`a thread of ${name} runs as it, from its folder`, turn?.home === path.join(user, folder), turn ?? noted("turn"));
}

// Removing one leaves its folder and everyone else alone.
const gone = await server.call("server.updateSettings", { patch: {}, providerInstanceMutation: { operation: "remove", instanceId: "codex_lab" } });
const left = await until(async () => { const now = await providers(); return now.codex_lab ? pause(200) : now; }, 10000);
check("one can be removed; its folder and the others stay", gone._tag === "Success" && left?.codex_work.status === "ready" && fs.existsSync(path.join(user, ".codex-lab", "auth.json")), gone);
await server.stop();
finish(root);
