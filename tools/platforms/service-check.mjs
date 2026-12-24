// Tries what runs the background service on Windows. check.mjs starts the first part.
//
//   service-check.mjs T3_BINARY PORT [--register-a-task]
//
// The first part registers nothing and asks no service manager: it starts the launcher by hand, as the
// scheduled task would, and tells it to restart and to stop. It works on macOS and Linux as well.
//
// `--register-a-task` works only on Windows, and ONLY AFTER THE USER HAS SAID YES to a scheduled task for
// about two minutes. The task is named `bloodcode-check-` and twelve letters, never `t3code-...`, and is
// removed at the end. The user's own task is read before and after, to see that it is the same.
//
// Everything else is in one new temporary folder. Only processes that this script started are ended.
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { check, finish, makeRoot, pause, stageServiceBuild, stageServiceLauncher, until, windows, WINDOWS_NEEDS } from "../test-server.mjs";

const refuse = (why) => { console.error(`service-check: ${why}`); process.exit(2); };
const [given, wanted, flag] = process.argv.slice(2);
const port = Number(wanted);
if (!given || !fs.existsSync(given) || !Number.isInteger(port) || port < 1024 || port > 65535 || port === 3773) refuse("usage: service-check.mjs T3_BINARY PORT [--register-a-task]");
if (flag !== undefined && flag !== "--register-a-task") refuse(`what is ${flag}?`);
if (flag && !windows) refuse("only Windows has scheduled tasks");
const answers = () => new Promise((done) => {
  const socket = net.connect({ port, host: "127.0.0.1" });
  const end = (value) => { socket.destroy(); done(value); };
  socket.on("connect", () => end(true));
  socket.on("error", () => end(false));
  socket.setTimeout(2000, () => end(false));
});
if (await answers()) refuse(`something answers on port ${port}`);

const binary = fs.realpathSync(given);
const beside = path.join(path.dirname(binary), "client");
// Only the packaged Mac helper points to a sibling resource. The synthetic
// release must contain a real client directory, never a link back into the app.
if (fs.lstatSync(beside, { throwIfNoEntry: false })?.isSymbolicLink()) {
  const resources = path.join(path.dirname(binary), "../Resources/client");
  if (path.basename(path.dirname(binary)) !== "Helpers" || fs.readlinkSync(beside) !== "../Resources/client" ||
      fs.realpathSync.native(beside) !== resources) refuse("unexpected client link");
}
const hasClient = fs.existsSync(path.join(beside, "index.html"));
const { root } = makeRoot();
const user = path.join(root, "user");
const local = path.join(user, "AppData", "Local");
fs.mkdirSync(local, { recursive: true });
const hidden = { encoding: "utf8", windowsHide: true, timeout: 180000 };
const kept = ["LANG", "TERM", ...(windows ? ["PATH", ...WINDOWS_NEEDS] : [])].filter((name) => process.env[name]).map((name) => [name, process.env[name]]);
const env = {
  ...Object.fromEntries(kept), DO_NOT_TRACK: "1", T3CODE_TELEMETRY_ENABLED: "false",
  ...(windows ? { USERPROFILE: user, APPDATA: path.join(user, "AppData", "Roaming"), LOCALAPPDATA: local, TEMP: root, TMP: root } : { PATH: "/usr/bin:/bin", HOME: user, TMPDIR: root }),
};
if (!windows) {
  // Answer the server's login-shell PATH probe without loading any shell profiles.
  env.SHELL = path.join(root, "test-shell");
  fs.writeFileSync(env.SHELL, "#!/bin/sh\nprintf '%s' '__T3_PATH_START__/usr/bin:/bin__T3_PATH_END____T3_JAVA_HOME_END__'\n", { mode: 0o700, flag: "wx" });
}
const client = hasClient ? fs.realpathSync.native(beside) : path.join(root, "client");
if (!hasClient) {
  fs.mkdirSync(client);
  fs.writeFileSync(path.join(client, "index.html"), "<!doctype html><title>stand-in client</title>");
}
env.BLOODCODE_CLIENT_DIR = env.T3CODE_CLIENT_DIR = client;

/** A Bloodcode home whose service listens on this port only and starts no agent. */
function makeHome(name) {
  const home = path.join(root, name);
  const state = path.join(home, "userdata");
  fs.mkdirSync(state, { recursive: true });
  const off = (driver) => ({ driver, enabled: false });
  fs.writeFileSync(path.join(state, "settings.json"), JSON.stringify({ providerInstances: { codex: off("codex"), claudeAgent: off("claudeAgent") } }));
  // With the mark that Windows' own editors put first.
  fs.writeFileSync(path.join(home, "service.env"), `\ufeffBLOODCODE_PORT=${port}\r\nBLOODCODE_HOST=127.0.0.1\r\n`);
  return { home, runtime: path.join(home, "runtime"), log: path.join(state, "logs", "boot-service.log") };
}
const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "");
/** The number of the server that owns a home, once it answers and is not `other`. */
const served = (at, other, ms = 30000) => until(async () => {
  let pid = 0;
  try { pid = JSON.parse(read(path.join(at.home, "userdata", "server-runtime.json"))).pid; } catch {}
  return pid && pid !== other && (await answers()) ? pid : undefined;
}, ms);
const silent = (ms = 25000) => until(async () => !(await answers()), ms);

// On Unix every launcher owns a separate process group containing its server.
// Keep the group until its last member is gone, including after a launcher crash.
const running = new Set();
function signal(child, how) {
  if (!child.pid) return false;
  if (windows) return child.exitCode === null && child.signalCode === null && child.kill(how);
  try { return process.kill(-child.pid, how); }
  catch (error) {
    if (error.code !== "ESRCH") throw error;
    running.delete(child);
    return false;
  }
}
const stopAll = (how) => { for (const child of running) signal(child, how); };
const onExit = () => stopAll("SIGKILL");
process.once("exit", onExit);
let stopping = false, rejectRun;
const interrupted = new Promise((_, reject) => { rejectRun = reject; });
const abort = () => rejectRun(new Error("Service check interrupted"));
const signals = ["SIGINT", "SIGTERM", "SIGHUP"];
for (const name of signals) process.on(name, abort);
const stopped = () => until(async () => ![...running].some((child) => signal(child, 0)) && !(await answers()), 4000);
try {
  await Promise.race([byHand(), interrupted]);
} catch (error) {
  check("manual service check finished", false, error.message);
  stopping = true;
} finally {
  stopAll("SIGTERM");
  if (!(await stopped())) {
    stopAll("SIGKILL");
    if (!(await stopped())) throw new Error(`The test has not stopped. Retained ${root}`);
  }
  for (const name of signals) process.off(name, abort);
  process.off("exit", onExit);
}
if (!stopping && flag) await asTask();
finish(root);

/** The launcher as the task starts it, without a task. */
async function byHand() {
  const at = makeHome("bloodcode home");
  const unit = `bloodcode-check-${randomBytes(6).toString("hex")}.xml`;
  const builds = [1, 2].map((n) => stageServiceBuild(at.runtime, `0.0.${n}`, binary, client));
  const launcher = stageServiceLauncher(at.runtime, binary);
  const select = (build) => fs.writeFileSync(path.join(at.runtime, "service-state.json"), JSON.stringify({ protocol: 4, activeVersion: build.version }));
  const ask = (wish) => fs.writeFileSync(path.join(at.runtime, ".service-request"), wish);
  const words = ["__service-launcher", "--base-dir", at.home, "--log-file", at.log, "--service-unit", unit];
  const start = (program, args, more = {}) => {
    if (stopping) throw new Error("Service check is stopping");
    const child = spawn(program, args, { env, cwd: user, stdio: "ignore", windowsHide: true, detached: !windows, ...more });
    running.add(child);
    child.once("error", rejectRun);
    const end = () => running.has(child) && signal(child, "SIGKILL");
    const gone = new Promise((ended) => child.once("exit", (code, how) => {
      if (windows || !signal(child, 0)) running.delete(child);
      ended(how ?? code);
    }));
    return { child, end, gone };
  };
  const within = (gone, ms) => Promise.race([gone, pause(ms).then(() => "still running")]);
  // Windows can take minutes to start a newly staged executable for the first time.
  const startupMs = windows ? 600000 : 30000;

  select(builds[0]);
  const first = start(launcher, words);
  const one = await served(at, undefined, startupMs);
  check("the launcher starts the selected build, with service.env", one, read(at.log));
  check("and its log has what the server says", read(at.log).includes("Bloodcode server is ready."), read(at.log));
  const second = start(launcher, words);
  check("a second launcher waits for the first", (await within(second.gone, 2500)) === "still running" && (await served(at)) === one, read(at.log));
  second.end();
  await second.gone;

  select(builds[1]);
  ask("restart");
  const two = await served(at, one, startupMs);
  check("asked to restart, it starts the build that is selected now", two && read(at.log).includes(`Restarting with bloodcode@${builds[1].version}`), read(at.log));
  ask("stop");
  const how = await within(first.gone, 25000);
  check(`asked to stop, it ends the server and itself (${how})`, how === 0 && (await silent(2000)), read(at.log));
  check("the server had time to finish", !read(at.log).includes("did not stop in time"), read(at.log));

  if (windows) {
    // The task's own command. Ending the task ends only this console host.
    const before = read(at.log).length;
    const line = ["--headless", ...[launcher, ...words].map((word) => `"${word}"`)].join(" ");
    // Headless conhost can exit successfully before launching anything if it sees EOF on stdin.
    const host = start(path.join(process.env.SystemRoot, "System32", "conhost.exe"), [line], {
      windowsVerbatimArguments: true, stdio: ["pipe", "ignore", "ignore"],
    });
    try {
      check("the task's own command starts it as well", await served(at, two, startupMs), read(at.log).slice(before));
    } finally {
      host.end();
      host.child.stdin?.destroy();
    }
    check("without its console the launcher ends the server", await silent(), read(at.log).slice(before));
  }
  first.end();
}

/** The real thing, under a name that only a check can have. */
async function asTask() {
  const at = makeHome("task home");
  const id = randomBytes(6).toString("hex");
  const name = `bloodcode-check-${id}`;
  const schtasks = (...args) => spawnSync(path.join(process.env.SystemRoot, "System32", "schtasks.exe"), args, hidden);
  const xml = (task) => { const said = schtasks("/Query", "/TN", task, "/XML"); return said.status === 0 ? said.stdout : ""; };
  const theirs = `t3code-${process.env.USERDOMAIN}-${process.env.USERNAME}`;
  const own = xml(theirs);
  const t3 = (more, action, timeout = hidden.timeout) => {
    const from = Date.now();
    const said = spawnSync(binary, ["service", action, "--base-dir", at.home], { ...hidden, timeout, env: { ...env, ...more } });
    return { status: said.status, elapsedMs: Date.now() - from, error: said.error?.message, said: `${said.stdout ?? ""}${said.stderr ?? ""}` };
  };
  const on = { T3CODE_CHECK_TASK: id, BLOODCODE_CHECK_TASK: id };
  const mark = path.join(at.home, "check-task");

  const unmarked = t3(on, "install");
  check("the check's name is refused for a home that is not a check's", unmarked.status === 1 && unmarked.said.includes("is not a check's"), unmarked);
  fs.writeFileSync(mark, id);
  // With a made-up domain, so that even a wrong answer could not lead to the user's own task.
  const unset = t3({ USERDOMAIN: "T3CHECK" }, "install");
  check("and a check's home is refused without the name", unset.status === 1 && unset.said.includes("belongs to a check"), unset);
  // Nothing may be registered under any other name.
  if (unmarked.status !== 1 || unset.status !== 1 || xml(theirs) !== own) return check("the user's own task is as before", xml(theirs) === own);
  try {
    // Leave room for stopping, a five-minute launch and recovery. Install also probes a fresh copy.
    const restartMs = 20 * 60000;
    const installMs = restartMs + 10 * 60000;
    const made = t3(on, "install", installMs);
    check("install registers the task with its stable launcher", made.status === 0 && xml(name).includes("Bloodcode server (bloodcode ")
      && xml(name).includes(path.join(at.runtime, "launcher-blood", "bloodcode.exe")), made);
    const one = await served(at);
    check("and the task starts the server", one, read(at.log));
    const status = t3(on, "status");
    check("status finds it", /Status: installed/.test(status.said) && !status.said.includes("["), status);
    const repeated = t3(on, "install", installMs);
    check("a second install changes nothing", repeated.status === 0 && repeated.said.includes("already"), repeated);
    const again = t3(on, "restart", restartMs);
    const two = await served(at, one);
    check("restart starts another server", again.status === 0 && two, { ...again, log: read(at.log) });
    // What a terminal of the service's own has.
    const inside = t3({ ...on, BLOODCODE_BOOT_SERVICE_UNIT: `${name}.xml` }, "restart", restartMs);
    const three = await served(at, two);
    check("restart from inside is left to the launcher", inside.status === 0 && inside.said.includes("Queued") && three, { ...inside, log: read(at.log) });
    schtasks("/End", "/TN", name);
    check("ending the task ends the server", await silent(), read(at.log));
    check("and within a minute Windows starts it again", await served(at, three, 80000), read(at.log));
    const removed = t3(on, "uninstall");
    check("uninstall stops the server and removes the task", removed.status === 0 && (await silent()) && xml(name) === "", removed);
  } finally {
    if (xml(name) !== "") {
      for (const args of [["/Change", "/TN", name, "/DISABLE"], ["/End", "/TN", name], ["/Delete", "/TN", name, "/F"]]) schtasks(...args);
      check(`the task ${name} was left and is removed now`, xml(name) === "" && (await silent()));
    }
  }
  check("the user's own task is as before", xml(theirs) === own);
}
