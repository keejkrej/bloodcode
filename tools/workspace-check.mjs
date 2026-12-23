// Checks terminals, files, git and the provider list of a server over its real socket, then stops
// the server and looks for processes it left behind.
//
//   node tools/workspace-check.mjs PATH/TO/t3 PORT [TERM|KILL]
//
// It makes its own home and repository in a temporary folder and removes them at the end. Provider
// CLIs are started to read their version and account, but no turn runs.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { check, finish, makeRoot, pause, running, startServer, until } from "./test-server.mjs";

const [binary, port, signal = "TERM"] = process.argv.slice(2);
const place = makeRoot();
const { root, repo } = place;
const git = (...args) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" });
// Distinct for each port, so that two runs side by side do not see each other's programs.
const nap = (n) => `9${port}${n}`;
const sleeper = (n) => running(new RegExp(`^sleep ${nap(n)}$`)).length > 0;

fs.writeFileSync(path.join(repo, "a.txt"), "one\n");
fs.writeFileSync(path.join(root, "secret.txt"), "outside\n");
fs.symlinkSync(path.join(root, "secret.txt"), path.join(repo, "link.txt"));
git("add", "a.txt");
git("-c", "user.name=Check", "-c", "user.email=check@example.invalid", "commit", "-qm", "first");

const server = await startServer(binary, port, place);
const { call, stream } = server;
const reason = (exit) => exit.cause?.[0]?.error ?? exit.cause?.[0]?.defect;
// Only a registered project may be written to.
const project = await call("projects.mutate", { type: "project.create", commandId: "p", projectId: "p", title: "Check", workspaceRoot: repo });
check("the repository becomes a project", project._tag === "Success", project);

// Providers
const config = (await call("server.getConfig")).value;
check("server.getConfig lists providers", config.providers.some((p) => p.driver === "codex") && config.providers.some((p) => p.driver === "claudeAgent"), config.providers);
const refreshed = (await call("server.refreshProviders", {})).value.providers;
console.log("     " + refreshed.map((p) => `${p.instanceId} ${p.status} ${p.version ?? "-"} (${p.models.length} models)`).join(", "));
check("server.refreshProviders reports versions", refreshed.some((p) => p.version), refreshed);

// Terminals
const at = { threadId: "t", terminalId: "one" };
const typed = (data, terminalId = "one") => call("terminal.write", { ...at, terminalId, data });
const opened = await call("terminal.open", { ...at, cwd: repo, cols: 80, rows: 24 });
check("terminal.open runs a shell", opened.value?.status === "running" && opened.value.pid > 0, opened);
const view = stream("terminal.attach", { ...at, cols: 80, rows: 24 });
const screen = () => view.got.map((v) => v.data ?? v.snapshot?.history ?? "").join("");
await typed("echo made-$((6*7))\r");
check("typed input runs and its output arrives", await until(() => screen().includes("made-42")), screen());
await call("terminal.resize", { ...at, cols: 101, rows: 33 });
await typed("stty size\r");
check("terminal.resize reaches the shell", await until(() => screen().includes("33 101")), screen());
await typed("pwd -P\r");
check("the shell starts in the asked folder", await until(() => screen().includes(`${repo}\r\n`)), screen());
await typed(`sleep ${nap(1)}\r`);
check("a program runs in the terminal", await until(() => sleeper(1)));
await call("terminal.close", { ...at, deleteHistory: true });
check("terminal.close ends the shell and its program", await until(() => !sleeper(1)));

// Files
const file = { cwd: repo, relativePath: "notes/new.txt" };
const wrote = await call("projects.writeFile", { ...file, contents: "hello\n" });
check("projects.writeFile creates a file", wrote._tag === "Success" && fs.readFileSync(path.join(repo, file.relativePath), "utf8") === "hello\n", wrote);
const read = await call("projects.readFile", file);
check("projects.readFile returns it", read.value?.contents === "hello\n", read);
for (const relativePath of ["../secret.txt", path.join(root, "secret.txt"), "link.txt"]) {
  const name = relativePath.replace(root, "ROOT");
  const seen = await call("projects.readFile", { cwd: repo, relativePath });
  check(`reading ${name} is refused`, seen._tag === "Failure" && reason(seen)._tag === "ProjectReadFileError", seen);
  const put = await call("projects.writeFile", { cwd: repo, relativePath, contents: "x" });
  check(`writing ${name} is refused`, put._tag === "Failure" && fs.readFileSync(path.join(root, "secret.txt"), "utf8") === "outside\n", put);
}

// Git
const watch = stream("subscribeVcsStatus", { cwd: repo });
const first = await until(() => watch.got[0]);
const listed = first?.local?.workingTree?.files?.map((f) => f.path) ?? [];
check("subscribeVcsStatus sends the changes", first?.local?.refName === "main" && listed.includes("notes/"), first);
const status = await call("vcs.refreshStatus", { cwd: repo });
check("vcs.refreshStatus agrees", status.value?.refName === "main" && status.value.hasWorkingTreeChanges, status);
git("switch", "-qc", "other");
check("a switch made outside is noticed", await until(() => watch.got.some((v) => v.local?.refName === "other")), watch.got);
watch.stop();
await watch.ended;
const count = watch.got.length;
git("switch", "-q", "main");
await pause(1500);
check("a dropped subscription goes quiet", watch.got.length === count, watch.got.slice(count));

// Stopping, with programs running and a fetch that never gets an answer
const silent = net.createServer(() => {}).listen(0, "127.0.0.1");
await new Promise((done) => silent.on("listening", done));
const stalled = path.join(root, "stalled");
execFileSync("git", ["clone", "-q", repo, stalled]);
execFileSync("git", ["-C", stalled, "remote", "set-url", "origin", `git://127.0.0.1:${silent.address().port}/x`]);
stream("subscribeVcsStatus", { cwd: stalled });
check("a fetch waits for its server", await until(() => server.family().some((p) => / fetch /.test(p.command))));
for (const [n, line] of [["two", `sleep ${nap(2)}\r`], ["three", `sleep ${nap(3)} &\r`]]) {
  await call("terminal.open", { ...at, terminalId: n, cwd: repo, cols: 80, rows: 24 });
  await typed(line, n);
}
check("programs run in two terminals", await until(() => sleeper(2) && sleeper(3)));
await server.stop(signal);
finish(place.root);
