// Tries a built `bloodcode` on the machine it is meant for. Start it with check.sh, or check.ps1 on Windows,
// which find Node.
//
//   check.sh T3_BINARY [PORT] [--without-service]
//
// `--without-service` runs no `bloodcode service` command and no launcher, for a machine whose user has not agreed to these.
//
// It can run beside a T3 Code that is in use. It:
//   - keeps everything in one new temporary folder, the home folder and the T3 home included, and
//     removes only that folder. There is no option to use another home;
//   - refuses port 3773 and any port that is taken;
//   - runs no real Codex or Claude Code: settings name stand-ins by their full path (stand-in.mjs);
//   - never reaches systemd: for the part about the service, the only programs to be found are
//     stand-ins of its commands, and the addresses of its buses lead nowhere;
//   - on Windows: the PowerShell that the server finds is one made for the check (own-shell.ps1), which
//     leaves out the user's profile and typing history. no scheduled task is registered: `bloodcode service` is only
//     asked to refuse, and service-check.mjs starts the launcher by hand;
//   - stops only processes it started;
//   - connects to port 3773 before and after, only to see that what answered there still does.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { check, finish, makeRoot, pause, powershell, startServer, until, windows, WINDOWS_NEEDS } from "../test-server.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const linux = process.platform === "linux";
const USUAL = 3773;
const refuse = (why) => { console.error(`check: ${why}`); process.exit(2); };

const WITHOUT = "--without-service";
const words = process.argv.slice(2);
const [given, wanted] = words.filter((word) => word !== WITHOUT);
const strange = words.find((word) => word.startsWith("-") && word !== WITHOUT);
if (!given || strange) refuse(`usage: ${windows ? "check.ps1" : "check.sh"} T3_BINARY [PORT] [${WITHOUT}]`);
const services = !words.includes(WITHOUT);
if (process.getuid?.() === 0) refuse("run this as an ordinary user, not as root");
if (!fs.existsSync(given)) refuse(`there is no ${given}`);
const binary = fs.realpathSync(given);

const answers = (port) => new Promise((done) => {
  const socket = net.connect({ port, host: "127.0.0.1" });
  const end = (value) => { socket.destroy(); done(value); };
  socket.on("connect", () => end(true));
  socket.on("error", () => end(false));
  socket.setTimeout(2000, () => end(false));
});
const isFree = (port) => new Promise((done) => {
  const server = net.createServer();
  server.on("error", () => done(false));
  // On Windows a program that listens on all addresses makes the firewall ask the user.
  server.listen(port, windows ? "127.0.0.1" : "0.0.0.0", () => server.close(() => done(true)));
});
/** Three free ports in a row, none of them the usual one. */
const threeFrom = async (port) => {
  for (const p of [port, port + 1, port + 2]) if (p === USUAL || p < 1024 || p > 65535 || !(await isFree(p))) return false;
  return true;
};
let port = Number(wanted ?? 0);
if (wanted !== undefined) {
  if (!Number.isInteger(port) || !(await threeFrom(port))) refuse(`ports ${wanted} and the two after it must be free, 1024 or higher, and not ${USUAL}`);
} else {
  do port = 20000 + Math.floor(Math.random() * 12000); while (!(await threeFrom(port)));
}

const realHome = os.userInfo().homedir;
const usualBefore = await answers(USUAL);
const place = makeRoot();
const { root, repo, home } = place;
for (const own of [".t3", ".bloodcode", ".codex", ".claude"].map((name) => path.join(realHome, name))) {
  if (!path.relative(own, root).startsWith("..") && !path.isAbsolute(path.relative(own, root))) refuse(`the temporary folder ${root} is inside ${own}`);
}
console.log(`${binary}\nports ${port} to ${port + 2}, everything else in ${root}`);

// What the servers get: nothing that leads to the user's own files, programs or sessions.
const user = path.join(root, "user");
const temp = path.join(root, "tmp");
fs.mkdirSync(user);
fs.mkdirSync(temp);
const keep = Object.fromEntries(["PATH", "USER", "LOGNAME", "SHELL", "LANG", "LC_ALL", ...(windows ? WINDOWS_NEEDS : [])].filter((name) => process.env[name]).map((name) => [name, process.env[name]]));
for (const name of Object.keys(process.env)) delete process.env[name];
const roaming = path.join(user, "AppData", "Roaming");
const local = path.join(user, "AppData", "Local");
if (windows) for (const dir of [roaming, local]) fs.mkdirSync(dir, { recursive: true });
Object.assign(process.env, keep, windows ? { USERPROFILE: user, APPDATA: roaming, LOCALAPPDATA: local, TEMP: temp, TMP: temp } : { HOME: user, TMPDIR: temp });
Object.assign(process.env, { TERM: "xterm-256color", GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" });
// A shell of the test's own: the user's start files could start anything.
if (!windows) for (const file of [".zshrc", ".bashrc", ".profile"]) fs.writeFileSync(path.join(user, file), "");

const stand = {};
if (windows) {
  // Codex as npm installs it, whose batch file names a script for Node that the server starts
  // directly. Claude as a batch file of no known kind, which has to go through cmd.exe.
  const npm = path.join(root, "npm folder");
  const script = path.join(npm, "node_modules", "@openai", "codex", "bin", "codex.js");
  fs.mkdirSync(path.dirname(script), { recursive: true });
  fs.writeFileSync(script, `process.argv.splice(2, 0, "codex");\nimport(${JSON.stringify(pathToFileURL(path.join(here, "stand-in.mjs")).href)});\n`);
  stand.codex = path.join(npm, "codex.cmd");
  fs.writeFileSync(stand.codex, ["@ECHO off", "GOTO start", ":find_dp0", "SET dp0=%~dp0", "EXIT /b", ":start", "SETLOCAL", "CALL :find_dp0", "", 'IF EXIST "%dp0%\\node.exe" (',
    '  SET "_prog=%dp0%\\node.exe"', ") ELSE (", '  SET "_prog=node"', "  SET PATHEXT=%PATHEXT:;.JS;=;%", ")", "",
    'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*', ""].join("\r\n"));
  stand.claude = path.join(root, "stand-in & claude.cmd");
  fs.writeFileSync(stand.claude, `@echo off\r\nchcp 65001 >nul\r\n"${process.execPath}" "${path.join(here, "stand-in.mjs")}" claude %*\r\n`);
  const shells = path.join(root, "own shell");
  fs.mkdirSync(shells);
  const own = path.join(shells, "pwsh.exe");
  const plain = ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", path.join(here, "own-shell.ps1"), shells];
  const made = spawnSync(powershell, plain, { encoding: "utf8", windowsHide: true, timeout: 60000 });
  const tried = spawnSync(own, ["-NoLogo", "-NonInteractive", "-Command", "[Environment]::GetCommandLineArgs() -contains '-NoProfile'"], { encoding: "utf8", windowsHide: true, timeout: 60000 });
  check("a PowerShell without the user's profile can be made", tried.stdout?.trim() === "True", { said: made.stderr, error: tried.error?.message, answer: tried.stdout });
  // Without it the server would start the user's.
  if (tried.stdout?.trim() !== "True") finish(root);
  // That one and Node are found through PATH, as for a user.
  process.env.PATH = [shells, path.dirname(process.execPath), process.env.PATH].join(path.delimiter);
} else for (const who of ["codex", "claude"]) {
  stand[who] = path.join(root, `stand-in-${who}`);
  fs.writeFileSync(stand[who], `#!/bin/sh\nexec '${process.execPath}' '${path.join(here, "stand-in.mjs")}' ${who} "$@"\n`, { mode: 0o755 });
}
// Typed into the user's kind of shell when a worktree is new. Its quote and its two lines must arrive whole.
// No `exit` in it: the server runs such a script in a second PowerShell, which would be the user's.
const setup = windows ? "$said = \"it's made\"\nSet-Content -Path made.txt -Value $said -Encoding ascii" : "said=\"it's made\"\necho \"$said\" > made.txt";
const settings = {
  defaultProjectScripts: [{ id: "make", name: "Make", command: setup, icon: "play", runOnWorktreeCreate: true, async: false }],
  providerInstances: {
    codex: { driver: "codex", enabled: true, environment: [{ name: "CODEX_HOME", value: path.join(user, ".codex") }], config: { binaryPath: stand.codex } },
    claudeAgent: { driver: "claudeAgent", enabled: true, environment: [{ name: "CLAUDE_CONFIG_DIR", value: path.join(user, ".claude") }], config: { binaryPath: stand.claude } },
  },
};
process.env.T3_CHECK_SETTINGS = path.join(root, "settings.json");
fs.writeFileSync(process.env.T3_CHECK_SETTINGS, JSON.stringify(settings));

// The web client: the one beside the binary, else a page that stands in for it.
const beside = path.join(path.dirname(binary), "client");
const client = fs.existsSync(path.join(beside, "index.html")) ? beside : path.join(root, "client");
if (client !== beside) {
  fs.mkdirSync(client);
  fs.writeFileSync(path.join(client, "index.html"), "<!doctype html><title>stand-in client</title>");
  console.log(`     no web client in ${beside}: a page stands in for it`);
}
process.env.BLOODCODE_CLIENT_DIR = process.env.T3CODE_CLIENT_DIR = client;

// The program itself
const hidden = { encoding: "utf8", windowsHide: true };
const versionAt = Date.now();
const version = spawnSync(binary, ["--version"], { ...hidden, timeout: windows ? 600000 : 20000 });
if (windows) console.log(`     --version took ${Date.now() - versionAt} ms`);
check(`it starts: ${version.stdout?.trim()}`, version.status === 0 && version.stdout.startsWith("bloodcode v"), { status: version.status, signal: version.signal, error: version.error?.message, said: version.stderr });
if (version.status !== 0) finish(root);
if (linux) {
  const elf = fs.readFileSync(binary);
  const headers = elf.readUInt16LE(56);
  const at = Number(elf.readBigUInt64LE(32));
  const kinds = Array.from({ length: headers }, (_, i) => elf.readUInt32LE(at + i * elf.readUInt16LE(54)));
  check("it needs no library of this machine", !kinds.includes(3) && !kinds.includes(2));
}

let server = await startServer(binary, port, { ...place, settings });
const { call, stream, ask } = server;

const page = await ask("GET", "/");
check("it serves the web client", page.status === 200 && page.body.equals(fs.readFileSync(path.join(client, "index.html"))), { status: page.status });
const script = fs.readFileSync(path.join(client, "index.html"), "utf8").match(/src="(\/[^"]+\.js)"/)?.[1];
if (script) check(`and its program ${script}`, (await ask("GET", script)).body.equals(fs.readFileSync(path.join(client, script))));

const config = (await call("server.getConfig")).value;
const platform = config.environment?.platform;
const arch = { x64: "x64", arm64: "arm64" }[process.arch];
check(`it knows this machine: ${JSON.stringify(platform)}, called ${JSON.stringify(config.environment?.label)}`, platform?.os === (windows ? "windows" : process.platform) && platform?.arch === arch && config.environment.label !== "", config.environment);

const providers = (await call("server.refreshProviders", {})).value.providers;
const codex = providers.find((p) => p.instanceId === "codex");
check("it finds, starts and asks a provider's program", codex?.status === "ready" && codex.version === "0.157.0" && codex.models.some((m) => m.slug === "stand-in"), codex);
if (windows) {
  const claude = providers.find((p) => p.instanceId === "claudeAgent");
  check("it also runs one that is only a batch file", claude?.version === "2.1.0", claude);
}

// A turn
await call("projects.mutate", { type: "project.create", commandId: "p", projectId: "p", title: "Check", workspaceRoot: repo });
fs.writeFileSync(path.join(repo, "a.txt"), "one\n");
execFileSync("git", ["-C", repo, "add", "."]);
execFileSync("git", ["-C", repo, "-c", "user.name=Check", "-c", "user.email=check@example.invalid", "commit", "-qm", "first"]);
const modelSelection = { instanceId: "codex", model: "stand-in", options: [{ id: "reasoningEffort", value: "low" }] };
const dispatch = (command) => call("orchestration.dispatchCommand", command);
const thread = (from) => from.call("orchestration.getThreadProjection", { threadId: "t" }).then((exit) => exit.value);
const created = await dispatch({
  type: "thread.create", commandId: "t", threadId: "t", createdBy: "user", creationSource: "web", projectId: "p", title: "Check",
  modelSelection, runtimeMode: "full-access", interactionMode: "default", branch: null, worktreePath: null,
});
check("a thread is created", created._tag === "Success", created);
const sent = await dispatch({
  type: "message.dispatch", commandId: "m", threadId: "t", messageId: "m-message", text: "Run your command.", attachments: [],
  createdBy: "user", creationSource: "web", dispatchMode: { type: "start_immediately" }, modelSelection,
});
check("a message is taken", sent._tag === "Success", sent);
const done = await until(async () => { const t = await thread(server); return ["completed", "failed", "interrupted"].includes(t?.runs[0]?.status) && t; }, 30000);
const items = (done || (await thread(server)))?.turnItems ?? [];
const said = items.filter((i) => i.type === "assistant_message").map((i) => i.text).join("");
check("the turn runs a command and is answered", done?.runs?.[0]?.status === "completed" && said === "The stand-in ran its command (one two)." && items.some((i) => i.type === "command_execution" && i.status === "completed"), { run: done?.runs?.[0], items });

// A thread in a new worktree, whose setup script runs before the turn
const launched = await call("orchestration.launchThread", {
  commandId: "w", threadId: "w", creationSource: "web", projectId: "p", title: "Worktree", modelSelection, runtimeMode: "full-access", interactionMode: "default",
  workspaceStrategy: { type: "worktree", baseRef: "main", branch: "check-worktree" }, initialMessage: { text: "Run your command.", attachments: [] },
});
const branched = await until(async () => { const t = (await call("orchestration.getThreadProjection", { threadId: "w" })).value; return ["completed", "failed", "interrupted"].includes(t?.runs[0]?.status) && t; }, 60000);
const tree = branched?.thread?.worktreePath;
check("a thread gets a worktree and runs there", branched?.runs?.[0]?.status === "completed" && !!tree && fs.existsSync(path.join(tree, "a.txt")), launched._tag === "Success" ? branched?.runs : launched);
const made = tree && fs.existsSync(path.join(tree, "made.txt")) ? fs.readFileSync(path.join(tree, "made.txt"), "utf8").trim() : "";
check("the project's setup script ran in it", made === "it's made", made);

// Terminals: the server reads from the system which program runs in one.
const at = { threadId: "t", terminalId: "one" };
await call("terminal.open", { ...at, cwd: repo, cols: 80, rows: 24 });
const view = stream("terminal.attach", { ...at, cols: 80, rows: 24 });
const screen = () => view.got.map((v) => v.data ?? v.snapshot?.history ?? "").join("");
await call("terminal.write", { ...at, data: windows ? "\"made-$(6*7) piped-$([Console]::IsOutputRedirected) bare-$([Environment]::GetCommandLineArgs() -contains '-NoProfile')\"\r" : "echo made-$((6*7)); tty\r" });
check(windows ? "a terminal runs PowerShell on a console" : "a terminal runs a shell on a tty", await until(() => /made-42/.test(screen()) && /\/dev\/(pts\/|tty)|piped-False bare-True/.test(screen())), screen());
if (!windows) await noticed(server, at, `sleep 8${port}`);

// Most people start a server from a terminal, which stops a program behind it that reaches for it: the shell asked for PATH.
const inner = { ...at, terminalId: "two" };
await call("terminal.open", { ...inner, cwd: repo, cols: 80, rows: 24 });
await call("terminal.write", { ...inner, data: `${windows ? "& " : ""}'${binary}' serve --host 127.0.0.1 --port ${port + 1} --base-dir '${path.join(root, "inner")}'\r` });
const from = Date.now();
check("a server started in a terminal answers", await until(() => answers(port + 1), 20000));
console.log(`     after ${Date.now() - from} ms`);
await call("terminal.write", { ...inner, data: "\x03" });
check("and ends on Ctrl+C", await until(async () => !(await answers(port + 1))));

// Names that differ only in case are two files on most Linux file systems.
if (linux) {
  const names = ["Case.txt", "case.txt"];
  for (const name of names) await call("projects.writeFile", { cwd: repo, relativePath: name, contents: name });
  const read = await Promise.all(names.map((name) => call("projects.readFile", { cwd: repo, relativePath: name })));
  check("names that differ in case are different files", read.every((r, i) => r.value?.contents === names[i]), read);
}

// One home, one server
const second = spawnSync(binary, ["serve", "--host", "127.0.0.1", "--port", String(port + 1), "--base-dir", home], { ...hidden, timeout: 20000, cwd: root });
check("a second server on the same home is refused", second.status === 78, { status: second.status, signal: second.signal, said: second.stderr });
await server.stop("TERM");

// On Windows whatever a shell started counts as running in it, and the check's PowerShell starts the real one.
if (windows) process.env.BLOODCODE_TERMINAL_SHELL = process.env.T3CODE_TERMINAL_SHELL = "cmd";
server = await startServer(binary, port, place);
const kept = await thread(server);
check("after a restart the conversation is still there", kept?.runs?.[0]?.status === "completed" && kept.turnItems.some((i) => i.text === said), { status: kept?.runs?.[0]?.status, items: kept?.turnItems?.map((i) => [i.type, i.text]), said });
if (windows) {
  await server.call("terminal.open", { ...at, terminalId: "three", cwd: repo, cols: 80, rows: 24 });
  await noticed(server, { ...at, terminalId: "three" }, `ping -n 8${port} 127.0.0.1`);
}
await server.stop("TERM");

// Terminals, files, attachments, Git and stopping, in both ways a server can end.
const workspace = (how, on) => new Promise((ended) => {
  const child = spawn(process.execPath, [path.join(here, "../workspace-check.mjs"), binary, String(on), how], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  process.once("exit", () => child.kill("SIGTERM"));
  let out = "";
  for (const s of [child.stdout, child.stderr]) s.on("data", (part) => (out += part));
  child.on("exit", (code) => ended({ how, code, out }));
});
for (const { how, code, out } of await Promise.all([workspace("TERM", port + 1), workspace("KILL", port + 2)])) {
  check(`workspace-check ${how}`, code === 0);
  console.log((code === 0 ? out.split("\n").filter((l) => /^all passed/.test(l)).join("\n") : out).replace(/^/gm, "       "));
}

if (!services) console.log("     the service was left out");
if (linux && services) await service();
if (windows && services) {
  // The name of a check's task for a home that is not a check's: it stops before it asks the Task Scheduler.
  const asked = spawnSync(binary, ["service", "install", "--base-dir", path.join(root, "service home")], { ...hidden, timeout: 60000, env: { ...process.env, T3CODE_CHECK_TASK: "0123456789ab", BLOODCODE_CHECK_TASK: "0123456789ab" } });
  check("a service under a check's name is refused outside a check", asked.status === 1 && asked.stderr.includes("is not a check's"), asked.stderr || asked.stdout);
}
if (!linux && services) {
  // Allow three ten-minute Windows startup checks, the initial process creation and cleanup.
  const serviceAt = Date.now();
  const tried = spawnSync(process.execPath, [path.join(here, "service-check.mjs"), binary, String(port + 1)], { ...hidden, timeout: windows ? 45 * 60000 : 180000 });
  check("service-check", tried.status === 0, { elapsedMs: Date.now() - serviceAt, status: tried.status, error: tried.error?.message });
  const report = tried.status === 0 ? tried.stdout.split("\n").at(-2) : (tried.stdout ?? "") + (tried.stderr ?? "");
  console.log((report ?? "").replace(/^/gm, "       "));
}
check(`port ${USUAL} answers as before (${usualBefore ? "something is there" : "nothing is there"})`, (await answers(USUAL)) === usualBefore);
finish(root);

/** Whether the server learns from the system which program runs in a terminal. */
async function noticed(from, terminal, line) {
  const metadata = from.stream("subscribeTerminalMetadata", {});
  await from.call("terminal.write", { ...terminal, data: `${line}\r` });
  check("the program in a terminal is noticed", await until(() => JSON.stringify(metadata.got).toLowerCase().includes(`"${line.split(" ")[0]}"`)), metadata.got);
}

/** The systemd service without systemd: what the server would ask of it, and the unit it would write. */
async function service() {
  const bin = path.join(root, "fake-bin");
  const asked = path.join(root, "asked.log");
  const base = path.join(root, "service home");
  const nowhere = path.join(root, "nowhere");
  const configHome = path.join(user, ".config");
  fs.mkdirSync(bin);
  // PATH holds only this folder, so a command without a stand-in is not found instead of being the real one.
  for (const name of ["systemctl", "loginctl", "busctl", "systemd-run"]) {
    const say = name === "loginctl" ? "echo yes" : name === "systemctl" ? 'case "$*" in *" show "*) echo LoadState=not-found ;; *is-enabled*) echo enabled ;; *is-active*) echo active ;; esac' : name === "busctl" ? "exit 1" : ":";
    fs.writeFileSync(path.join(bin, name), `#!/bin/sh\necho "${name} $*" >> '${asked}'\n${say}\n`, { mode: 0o755 });
  }
  const env = {
    PATH: bin, HOME: user, XDG_CONFIG_HOME: configHome, XDG_RUNTIME_DIR: nowhere, T3CODE_HOME: base, BLOODCODE_HOME: base, T3CODE_CLIENT_DIR: client, BLOODCODE_CLIENT_DIR: client, T3CODE_NO_BROWSER: "1", BLOODCODE_NO_BROWSER: "1",
    DBUS_SESSION_BUS_ADDRESS: `unix:path=${nowhere}/bus`, DBUS_SYSTEM_BUS_ADDRESS: `unix:path=${nowhere}/system`,
  };
  const t3 = (...args) => spawnSync(binary, args, { env, cwd: root, encoding: "utf8", timeout: 60000 });
  const made = t3("service", "install", "--base-dir", base);
  const unit = path.join(configHome, "systemd/user/bloodcode.service");
  const text = fs.existsSync(unit) ? fs.readFileSync(unit, "utf8") : "";
  const log = fs.existsSync(asked) ? fs.readFileSync(asked, "utf8") : "";
  check("rehearsed: the service's unit is written", made.status === 0 && text.includes("__service-launcher"), { status: made.status, said: made.stderr + made.stdout, log });
  check("rehearsed: systemd would be told to load, enable and start it", ["daemon-reload", "enable bloodcode.service", "restart bloodcode.service"].every((what) => log.includes(`systemctl --user ${what}`)), log);
  const analyze = ["/usr/bin/systemd-analyze", "/bin/systemd-analyze"].find((f) => fs.existsSync(f));
  if (text && analyze) {
    // Only reads the file. `--man=no` keeps it from looking for manual pages.
    const seen = spawnSync(analyze, ["--user", "--man=no", "verify", unit], { env: { ...env, PATH: "/usr/bin:/bin" }, encoding: "utf8", timeout: 20000 });
    const about = seen.stderr.split("\n").filter((line) => line.includes("bloodcode.service"));
    check("this machine's systemd-analyze finds nothing wrong with the unit", about.length === 0, about);
  } else console.log("     no systemd-analyze here: the unit was not checked");
  if (!text) return;

  // What the unit starts, started by hand.
  fs.appendFileSync(path.join(base, "service.env"), `\nBLOODCODE_PORT=${port}\nBLOODCODE_HOST=127.0.0.1\n`);
  const entry = text.match(/^ExecStart=(?:"([^"]+)"|(\S+)) __service-launcher$/m);
  const launcher = path.join(base, "runtime", "launcher-blood", "bloodcode");
  const verified = (entry?.[1] ?? entry?.[2]) === launcher;
  check("the unit uses the verified stable launcher", verified);
  if (!verified) return;
  const child = spawn(launcher, ["__service-launcher"], { env: { ...env, PATH: `${bin}:${keep.PATH}` }, cwd: user, stdio: ["ignore", "pipe", "pipe"] });
  process.once("exit", () => child.kill("SIGTERM"));
  let out = "";
  for (const s of [child.stdout, child.stderr]) s.on("data", (part) => (out += part));
  const gone = new Promise((ended) => child.on("exit", (code, signal) => ended(signal ?? code)));
  const up = await until(() => fetch(`http://127.0.0.1:${port}/`).then((r) => r.ok, () => false));
  check("the installed copy starts the way the service starts it, with service.env", up, out);
  child.kill("SIGTERM");
  const how = await Promise.race([gone, pause(20000).then(() => "still running")]);
  check(`and stops when told to (${how})`, how === 0 && !(await answers(port)), out);
  if (how === "still running") child.kill("SIGKILL");
}
