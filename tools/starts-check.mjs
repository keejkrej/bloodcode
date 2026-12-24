// Starts projects the ways the command palette does, over the socket of a real server without a
// network or a model: by name, from a folder and by cloning. Then finds files, lines and messages.
// usage: node tools/starts-check.mjs BINARY PORT
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { check, finish, makeRoot, pause, startServer, until } from "./test-server.mjs";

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

const server = await startServer(binary, port, { root, home: path.join(root, "home"), settings: {}, extra: { ...env, SHELL: "/bin/sh", CODEX_HOME: "", HTTPS_PROXY: "http://127.0.0.1:1", HTTP_PROXY: "http://127.0.0.1:1" } });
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
await server.stop();
finish(root);
