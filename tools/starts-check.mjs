// Starts projects the ways the command palette does, over the socket of a real server without a
// network or a model: by name, from a folder and by cloning, also side by side, cancelled, failed and without the client. Then finds files, lines and messages.
// usage: node tools/starts-check.mjs BINARY PORT
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { check, finish, makeRoot, pause, running, startServer, until } from "./test-server.mjs";

const [binary, port] = process.argv.slice(2);
const { root, repo } = makeRoot();
process.once("SIGTERM", () => process.exit(143));
const user = path.join(root, "user"), notes = path.join(root, "notes"), bin = path.join(root, "bin");
for (const d of [user, notes, bin]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(bin, "codex"), `#!/bin/sh\nexec '${process.execPath}' '${path.join(import.meta.dirname, "stand-in-account.mjs")}' codex '${notes}' "$@"\n`, { mode: 0o755 });
fs.mkdirSync(path.join(user, ".codex"));
fs.writeFileSync(path.join(user, ".codex/auth.json"), JSON.stringify({ email: "a@example.com", plan: "plus", used: 10 }));
const PATH = `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`;
const env = { PATH, HOME: user };
const git = (cwd, ...args) => execFileSync("/usr/bin/git", args, { cwd, encoding: "utf8", env, stdio: "pipe" });
fs.writeFileSync(path.join(user, ".gitconfig"), "[user]\n\tname = T\n\temail = t@example.com\n[protocol \"file\"]\n\tallow = always\n");
fs.mkdirSync(path.join(repo, "src"), { recursive: true });
fs.writeFileSync(path.join(repo, "src/lamp.ts"), "export const lamp = 1;\nlamp + lamp;\n");
git(repo, "add", "."); git(repo, "commit", "-q", "-m", "Start");
const bare = path.join(root, "origin.git");
git(root, "clone", "-q", "--bare", repo, bare);

const extra = { ...env, SHELL: "/bin/sh", CODEX_HOME: "", HTTPS_PROXY: "http://127.0.0.1:1", HTTP_PROXY: "http://127.0.0.1:1" };
const server = await startServer(binary, port, { root, home: path.join(root, "home"), settings: {}, extra });
const call = (tag, input) => server.call(tag, input);
const config = (await call("server.getConfig", {})).value;
check("the server says where new projects go", typeof config.newProjectsRoot === "string" && config.newProjectsRoot !== "", config.newProjectsRoot);

const made = await call("projects.createNew", { name: "My lamp" });
check("a project is made from its name", typeof made.value?.projectId === "string", made);
const folder = path.join(config.newProjectsRoot.replace(/^~/, user), "my-lamp");
check("in a folder with a repository and a first commit", fs.existsSync(path.join(folder, ".git")) && git(folder, "log", "--oneline").trim() !== "", folder);

const near = await call("filesystem.browse", { partialPath: `${root}/` });
check("folders are listed", near.value?.entries.some((e) => e.name === "user"), near);

const target = path.join(root, "clones/lamp");
const clone = await call("sourceControl.cloneRepository", { remoteUrl: `file://${bare}`, destinationPath: target });
check("a repository is cloned", clone.value?.cwd && fs.existsSync(path.join(target, "src/lamp.ts")), clone);
const again = await call("sourceControl.cloneRepository", { remoteUrl: `file://${bare}`, destinationPath: target });
check("but not over a folder with something in it", again._tag !== "Success" && again.value === undefined, again);
const project = (type, more) => call("projects.mutate", { type, commandId: `c-${type}-${JSON.stringify(more).length}`, projectId: "lamp", ...more });
const added = await project("project.create", { title: "lamp", workspaceRoot: target });
check("and added", added._tag === "Success", added);
const pinned = await project("project.meta.update", { pinned: true });
check("a project is pinned", pinned._tag === "Success", pinned);

// The user's own ssh command, which reaches a server that answers once `gate` is there.
const gate = path.join(root, "gate"), ssh = path.join(bin, "slow-ssh");
fs.writeFileSync(ssh, `#!/bin/sh\nwhile [ ! -e '${gate}' ]; do sleep 0.1; done\nfor last; do :; done\nexec sh -c "$last"\n`, { mode: 0o755 });
git(root, "config", "--global", "core.sshCommand", ssh);
const remoteUrl = `ssh://git@example.invalid${bare}`;
/** A client of its own that starts a clone and is gone once that is answered. */
async function passing(projectId) {
  const origin = `http://127.0.0.1:${port}`;
  const { ticket } = await (await fetch(`${origin}/api/auth/websocket-ticket/rpc`, { method: "POST", headers: { authorization: `Bearer ${server.token}` } })).json();
  const socket = new WebSocket(`${origin.replace("http", "ws")}/ws?orchestrationProtocol=2&wsTicket=${encodeURIComponent(ticket)}`);
  await new Promise((done) => { socket.onopen = done; });
  const exit = new Promise((done) => { socket.onmessage = ({ data }) => { for (const m of [JSON.parse(data)].flat()) if (m._tag === "Exit") done(m.exit); }; });
  const payload = { projectId, title: projectId, createdAt: new Date().toISOString(), remoteUrl, destinationPath: path.join(root, "clones", projectId) };
  socket.send(JSON.stringify({ _tag: "Request", id: "1", tag: "projectClone.start", payload, headers: [] }));
  const answer = await exit;
  socket.close();
  return answer;
}
const clones = server.stream("subscribeProjectClones");
const seen = (id) => clones.got.at(-1)?.find((c) => c.projectId === id);
const phase = (id, word) => until(() => seen(id)?.phase === word, 15000);
const started = [];
for (const id of ["one", "two", "three"]) started.push(await passing(id));
check("clones are answered before git is done", started.every((a) => a.value?.projectId) && started[0].value.cwd === path.join(root, "clones/one"), started);
check("and go on without the client that asked", (await phase("one", "running")) && seen("two") && seen("three"), clones.got.at(-1));
check("a second clone into one folder is refused", (await call("projectClone.start", { projectId: "four", title: "x", createdAt: "x", remoteUrl, destinationPath: path.join(root, "clones/one") })).value === undefined);
const early = await call("orchestration.launchThread", { commandId: "early", ...{ createdBy: "user", creationSource: "web" }, threadId: "early", projectId: "one", title: "x", modelSelection: { instanceId: "codex", model: "m" }, runtimeMode: "full-access", interactionMode: "default", workspaceStrategy: { type: "root" }, initialMessage: { messageId: "early", text: "x", attachments: [] } });
check("no thread starts in a folder that is still empty", JSON.stringify(early).includes("still being cloned"), early);
const tasks = server.stream("scheduledTasks.subscribe");
await call("scheduledTasks.upsert", { id: "task", title: "Task", prompt: "x", enabled: true, schedule: { type: "interval", everyMs: 86400000 }, projectId: "one", threadId: null, workspaceStrategy: { type: "root" }, modelSelection: { instanceId: "codex", model: "m" }, runtimeMode: "full-access", interactionMode: "default", creationSource: "web" });
await call("scheduledTasks.runNow", { id: "task", taskId: "task" });
const task = () => tasks.got.at(-1)?.tasks.find((t) => t.id === "task");
check("not by a schedule either", await until(() => task()?.lastRunError?.includes("still being cloned"), 10000), task());
tasks.stop();
// An agent asks for a worktree, which that folder cannot give either: the clone is the reason it hears.
await call("orchestration.dispatchCommand", { type: "thread.create", commandId: "asks", createdBy: "user", creationSource: "web", threadId: "asks", projectId: "lamp", title: "Asks", modelSelection: { instanceId: "codex", model: "m" }, runtimeMode: "full-access", interactionMode: "default", branch: null, worktreePath: null });
await call("orchestration.dispatchCommand", { type: "message.dispatch", commandId: "asks-now", createdBy: "user", creationSource: "web", threadId: "asks", messageId: "asks", text: `CALL t3_thread_launch ${JSON.stringify({ projectId: "one", title: "x", workspaceStrategy: { type: "worktree" } })}`, attachments: [], dispatchMode: { type: "start-immediately" } });
const told = await until(() => { const file = path.join(notes, "accounts.ndjson"); return (fs.existsSync(file) && fs.readFileSync(file, "utf8").split("\n").find((l) => l.includes('"what":"call"'))) || pause(100); }, 20000);
check("nor by an agent, who hears why", told?.includes("still being cloned"), told);
/** Whether git, or the ssh it started, still works for one of the clones. */
const works = (id) => running(new RegExp(`git.* clone .*/clones/${id}/`)).length > 0;
const deleted = (projectId) => call("projects.mutate", { type: "project.delete", commandId: `delete-${projectId}`, projectId, force: true });
await passing("gone");
await until(() => fs.existsSync(path.join(root, "clones/gone/.cloning")), 15000);
const removed = await deleted("gone");
check("a clone ends with its project", removed._tag === "Success" && (await until(() => !seen("gone"), 1000)) && (await until(() => fs.readdirSync(path.join(root, "clones/gone")).length === 0, 15000)), removed);
const cancelled = await call("projectClone.cancel", { projectId: "two" });
check("git ends with the clone that is cancelled, and only that one", (await until(() => !works("two"), 5000)) && works("one"), running(/ clone /));
check("one is cancelled and leaves nothing", cancelled.value?.applied === true && (await phase("two", "cancelled")) && fs.readdirSync(path.join(root, "clones/two")).length === 0 && seen("one").phase === "running", cancelled);
const long = server.stream("sourceControl.cloneRepository", { remoteUrl, destinationPath: path.join(root, "clones/old") });
await until(() => fs.existsSync(path.join(root, "clones/old")), 15000);
long.stop();
check("a clone that only its client waits for ends with it", await until(() => !fs.existsSync(path.join(root, "clones/old")), 15000));
fs.writeFileSync(gate, "");
check("the others are done", (await phase("one", "done")) && (await phase("three", "done")) && fs.existsSync(path.join(root, "clones/one/src/lamp.ts")), clones.got.at(-1));
check("a cancelled one is tried again", (await call("projectClone.retry", { projectId: "two" })).value?.applied === true && (await phase("two", "done")) && fs.existsSync(path.join(root, "clones/two/src/lamp.ts")), clones.got.at(-1));
// A clone that failed, and what the user did in its folder then.
const start = (projectId, url, destinationPath) => call("projectClone.start", { projectId, title: projectId, createdAt: new Date().toISOString(), remoteUrl: url, destinationPath });
for (const id of ["own", "kept"]) {
  await start(id, `file://${root}/nothing.git`, path.join(root, "clones", id));
  check(`the clone "${id}" fails and leaves its folder empty`, (await phase(id, "failed")) && fs.readdirSync(path.join(root, "clones", id)).length === 0, seen(id));
  git(root, "clone", "-q", bare, path.join(root, "clones", id));
  fs.writeFileSync(path.join(root, "clones", id, "work.txt"), "mine\n");
}
check("trying again takes a repository that is there by now", (await call("projectClone.retry", { projectId: "own" })).value?.applied === true && (await phase("own", "done")), seen("own"));
await deleted("kept");
await until(() => !seen("kept"), 5000);
await pause(1500);
check("and nothing the user put there is removed", ["own", "kept"].every((id) => fs.existsSync(path.join(root, "clones", id, "work.txt")) && fs.existsSync(path.join(root, "clones", id, ".git"))));
clones.stop();

const files = await until(async () => { const r = await call("projects.searchEntries", { cwd: target, query: "lamp", limit: 60 }); return r.value?.entries.length ? r : pause(100); }, 5000);
check("files are found", files?.value.entries.some((e) => e.path === "src/lamp.ts"), files);
const lines = await call("projects.searchContents", { cwd: target, query: "lamp +", limit: 100, caseSensitive: false, wholeWord: false, useRegex: false });
check("lines are found", lines.value?.matches[0]?.lineNumber === 2, lines);

const by = { createdBy: "user", creationSource: "web" };
await call("orchestration.dispatchCommand", { type: "thread.create", commandId: "t", ...by, threadId: "t", projectId: "lamp", title: "Untold", modelSelection: { instanceId: "codex", model: "m" }, runtimeMode: "full-access", interactionMode: "default", branch: null, worktreePath: null });
await call("orchestration.dispatchCommand", { type: "message.dispatch", commandId: "m", ...by, threadId: "t", messageId: "m", text: "Why does the lighthouse blink?", attachments: [], dispatchMode: { type: "start-immediately" } });
const found = await until(async () => { const r = await call("orchestration.searchThreads", { query: "lighthouse", limit: 20 }); return r.value?.matches.length ? r : pause(100); }, 10000);
const hit = found?.value.matches[0];
check("a thread is found by what was said in it", hit?.threadId === "t" && hit.source === "user" && hit.snippet.includes("lighthouse"), found);

// The server ends while git works. What is left of a clone goes, and nothing else does.
fs.rmSync(gate);
await passing("cut");
await until(() => fs.existsSync(path.join(root, "clones/cut/.cloning")), 15000);
fs.writeFileSync(path.join(root, "clones/cut/work.txt"), "mine\n");
check("git works when the server is to end", works("cut"), running(/ clone /));
await server.stop();
check("the clone ends with the server and leaves what is not its own", fs.readdirSync(path.join(root, "clones/cut")).join() === "work.txt", fs.readdirSync(path.join(root, "clones/cut")));
const next = await startServer(binary, port, { root, home: path.join(root, "home"), extra });
const tried = await next.call("projectClone.start", { projectId: "cut-again", title: "cut", createdAt: new Date().toISOString(), remoteUrl: `file://${bare}`, destinationPath: path.join(root, "clones/cut") });
check("a server that starts again does not clone over that", tried.value === undefined && JSON.stringify(tried).includes("not empty"), tried);
await next.call("projects.mutate", { type: "project.delete", commandId: "delete-cut", projectId: "cut", force: true });
await pause(1500);
check("nor removes it with the project", fs.readFileSync(path.join(root, "clones/cut/work.txt"), "utf8") === "mine\n" && ["own", "kept"].every((id) => fs.existsSync(path.join(root, "clones", id, "work.txt"))));
await next.stop();
finish(root);
