// Shows that Bloodcode leaves T3 Code alone: started with nothing but its name, in a terminal of a running
// official server and then beside it, it finds a home, port and names of its own, and T3 Code's home stays as it is.
// Both live in the usual places of a user folder that is made here. Only stand-ins answer provider and service-manager requests.
// usage: node beside-check.mjs OUR_SERVER OFFICIAL_T3 PORT WORK_DIR [OUR_APP]
// OFFICIAL_T3 is what `server/schema/release/follow.mjs official VERSION` prints. PORT is for the official server; ours
// must find 4773 free. OUR_APP is the desktop program with `bloodcode` beside it; its window stays unseen. Under a minute.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { basename, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { connect, bearer } from "../../server/schema/oracle/client.mjs";

const [oursAt, official, port, workDir, app] = process.argv.slice(2);
if (!workDir) throw new Error("usage: beside-check.mjs OUR_SERVER OFFICIAL_T3 PORT WORK_DIR [OUR_APP]");
const OURS = 4773;
if (!/^[1-9]\d{3,4}$/.test(port) || Number(port) < 1024 || Number(port) > 65535 || [3773, OURS].includes(Number(port))) throw new Error("name an unused test port, distinct from either server's default");
// Binding proves availability without sending anything to a listener, even a non-HTTP one.
const isFree = (p) => new Promise((done) => {
  const probe = createServer().once("error", () => done(false));
  probe.listen(Number(p), "127.0.0.1", () => probe.close((error) => done(!error)));
});
async function requireFree(p) {
  if (!(await isFree(p))) throw new Error(`port ${p} must be free`);
}
await requireFree(OURS);
await requireFree(port);
mkdirSync(workDir, { recursive: true });
if (readdirSync(workDir).length) throw new Error(`${workDir} is not empty`);
const work = mkdtempSync(join(realpathSync(resolve(workDir)), "beside-")), ours = realpathSync(oursAt);
const standIn = fileURLToPath(new URL("./stand-in.mjs", import.meta.url));
if (work.includes(":") || [work, ours, standIn, process.execPath].some((s) => /['\r\n]/.test(s))) throw new Error("use paths without quotes, colons or newlines for the test terminal");
let bad = 0;
const check = (what, ok, seen) => { if (!ok) bad++; console.log(`${ok ? "ok  " : "FAIL"} ${what}${ok || seen === undefined ? "" : `: ${JSON.stringify(seen).slice(0, 600)}`}`); };
const until = async (test, ms = 30000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) { const got = await test(); if (got) return got; } };
const mine = new Set();
process.on("exit", () => mine.forEach((c) => c.kill("SIGKILL")));

const user = join(work, "user"), theirs = join(user, ".t3"), home = join(user, ".bloodcode"), repo = join(work, "repo");
const bin = join(work, "bin"), tmp = join(work, "tmp"), nowhere = join(work, "no-bus");
const CODEX_HOME = join(user, ".codex"), CLAUDE_CONFIG_DIR = join(user, ".claude");
for (const d of [theirs, repo, bin, tmp, CODEX_HOME, CLAUDE_CONFIG_DIR]) mkdirSync(d, { recursive: true });
// A login shell can replace PATH. Restore just the fixture, with no system fallback for a missing stand-in.
for (const profile of [".zprofile", ".zshrc", ".zlogin", ".profile"]) writeFileSync(join(user, profile), `export PATH='${bin}'\n`);
for (const program of ["/usr/bin/git", "/usr/bin/env", "/bin/sh", "/bin/zsh", "/bin/sleep"]) {
  if (existsSync(program)) symlinkSync(program, join(bin, basename(program)));
}
symlinkSync(process.execPath, join(bin, "node"));
const stub = (name, body) => {
  const file = join(bin, name);
  writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o700 });
  return file;
};
const asked = join(work, "manager.called");
stub("launchctl", `[ "$1" = print ] || exit 1\necho launchctl > '${asked}'\nexit 113`);
stub("systemctl", `[ "$1 $2" = "--user show" ] || exit 1\necho systemctl > '${asked}'\necho LoadState=not-found`);
// An unconfigured first launch (including the desktop welcome screen) must stay signed out.
for (const name of ["codex", "claude"]) stub(name, "exit 1");
const codex = stub("test-codex", `exec '${process.execPath}' '${standIn}' codex "$@"`);
const base = {
  HOME: user, USER: "fixture", SHELL: "/bin/zsh", TMPDIR: tmp, PATH: bin, CODEX_HOME, CLAUDE_CONFIG_DIR,
  XDG_RUNTIME_DIR: nowhere, DBUS_SESSION_BUS_ADDRESS: `unix:path=${nowhere}/bus`, DBUS_SYSTEM_BUS_ADDRESS: `unix:path=${nowhere}/system`,
  GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0", T3CODE_RELAY_URL: "https://127.0.0.1:1",
  T3CODE_TELEMETRY_ENABLED: "false", DO_NOT_TRACK: "1", OTEL_SDK_DISABLED: "true",
};
execFileSync("/usr/bin/git", ["init", "-q", "-b", "main", repo], { env: base });

const about = async (p) => { const r = await fetch(`http://127.0.0.1:${p}/.well-known/t3/environment`).catch(() => null); return r?.ok ? r.json() : null; };
const ok = (exit) => { if (exit._tag !== "Success") throw new Error(JSON.stringify(exit).slice(0, 600)); return exit.value; };

/** Everything in a folder: each file's place, content, mode and time. `live` leaves out what a running server writes. */
const contents = (dir, live) => {
  const out = {};
  for (const e of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    const full = join(e.parentPath, e.name), at = relative(dir, full);
    if (live && /statev2|\/logs\/|server-|provider-status|^caches|resource/.test(at)) continue;
    const s = statSync(full, { throwIfNoEntry: false });
    if (e.isFile()) out[at] = `${createHash("sha256").update(readFileSync(full)).digest("hex").slice(0, 16)} ${s.mode} ${s.mtimeMs}`;
    else out[at] = `${s?.mode}`;
  }
  return out;
};
const differ = (a, b) => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => a[k] !== b[k]);

/** T3 Code's own server, as its desktop app starts it, on the home that a user has. */
async function startOfficial() {
  await requireFree(port);
  const file = openSync(join(work, "official.log"), "a", 0o600), secret = randomBytes(32).toString("hex");
  const token = createHmac("sha256", secret).update(`t3-desktop-bootstrap:${Math.floor(Date.now() / 43_200_000)}`).digest("hex");
  const child = spawn(official, ["--bootstrap-fd", "0"], { cwd: user, env: { ...base, T3CODE_HOME: theirs }, stdio: ["pipe", file, file] });
  closeSync(file); mine.add(child);
  const gone = new Promise((done) => child.on("exit", (code) => (mine.delete(child), done(code))));
  child.stdin.end(`${JSON.stringify({ mode: "desktop", noBrowser: true, port: Number(port), t3Home: theirs, host: "127.0.0.1", desktopBootstrapToken: token, desktopBootstrapSecret: secret, tailscaleServeEnabled: false, tailscaleServePort: 443 })}\n`);
  if (!(await until(() => about(port)))) throw new Error("the official server did not start");
  const client = await connect(`http://127.0.0.1:${port}`, await bearer(`http://127.0.0.1:${port}`, join(work, "bearer"), token));
  return { client, stop: async () => { client.close(); child.kill("SIGTERM"); return gone; } };
}

/** A terminal of a server. `run` types a line and returns what came until `mark` shows. */
async function terminal(client, thread) {
  const at = { threadId: thread, terminalId: "one" };
  ok(await client.call("terminal.open", { ...at, cwd: repo, cols: 200, rows: 24 }));
  const view = client.stream("terminal.attach", { ...at, cols: 200, rows: 24 });
  const text = () => view.items.map((v) => v.data ?? v.snapshot?.history ?? "").join("");
  await until(() => /[%$#] /.test(text()));
  return async (line, mark) => {
    const from = text().length;
    await client.call("terminal.write", { ...at, data: `${line}\r` });
    await until(() => mark.test(text().slice(from)));
    return text().slice(from);
  };
}

const make = async (client, id, title) => {
  const by = { createdBy: "user", creationSource: "web" };
  const order = (type, commandId, more) => client.call("orchestration.dispatchCommand", { type, commandId, threadId: id, ...more });
  ok(await client.call("projects.mutate", { commandId: `project-${id}`, projectId: "p", type: "project.create", title: "p", workspaceRoot: repo }));
  ok(await order("thread.create", `new-${id}`, { ...by, projectId: "p", title, modelSelection: { instanceId: "codex", model: "stand-in" }, runtimeMode: "approval-required", interactionMode: "default", branch: null, worktreePath: null }));
  ok(await order("message.dispatch", `say-${id}`, { ...by, messageId: `say-${id}`, text: `TITLE=${title} hello`, attachments: [], dispatchMode: { type: "start_immediately" } }));
  return until(async () => {
    const t = (await client.call("orchestration.getThreadProjection", { threadId: id })).value;
    return t?.runs?.[0]?.status === "completed" && t.turnItems?.some((i) => i.type === "assistant_message" && i.text === "The stand-in ran its command (one two).");
  });
};
const words = async (client, id) => { const t = (await client.call("orchestration.getThreadProjection", { threadId: id })).value; return JSON.stringify([t.thread, t.runs, t.messages]); };

// Include a model preference so the import exclusion below exercises a present field.
const fake = {
  providerInstances: {
    codex: { driver: "codex", enabled: true, usageAccess: "denied", config: { binaryPath: codex, homePath: CODEX_HOME } },
    claudeAgent: { driver: "claudeAgent", enabled: false, config: { binaryPath: join(bin, "claude") } },
  },
  textGenerationModelSelection: { instanceId: "codex", model: "stand-in" },
};
const read = (file) => JSON.parse(readFileSync(join(home, "userdata", file), "utf8"));
const env2 = { ...base, T3CODE_HOME: theirs, T3CODE_PORT: port, T3CODE_THREAD_ID: "theirs" };
mkdirSync(join(theirs, "userdata"), { mode: 0o700 });
writeFileSync(join(theirs, "userdata/settings.json"), JSON.stringify({ ...fake, defaultAppearance: "dark", enableProviderUpdateChecks: false }), { mode: 0o600 });
writeFileSync(join(theirs, "userdata/client-settings.json"), '{"wordWrap":false,"unknown":"omit me"}', { mode: 0o600 });
{
  let their = await startOfficial();
  check("T3 Code answers in its own home", await make(their.client, "theirs", "Theirs"));
  await sleep(1500);
  const said = await words(their.client, "theirs"), who = await about(port);
  const live = contents(theirs, true);

  // As a person or an agent would do it there. Of T3 Code's variables the desktop app hands on the thread, and its
  // background service the home too.
  const type = await terminal(their.client, "theirs");
  await type(`export T3CODE_HOME='${theirs}'; echo end-$((1+0))`, /end-1/);
  const inside = await type("echo \"[$T3CODE_HOME]\" \"[$T3CODE_THREAD_ID]\" end-$((1+1))", /end-2/);
  check("a terminal of T3 Code names its home and thread", inside.includes(`[${theirs}] [theirs]`), inside);
  // Keep the process in the foreground so Ctrl+C can stop only the server in this test's terminal.
  await requireFree(OURS);
  await type(`echo begin-$((1+2)); '${ours}' serve > '${work}/ours.log' 2>&1`, /begin-3/);
  const own = await until(() => about(OURS));
  check("Bloodcode started there listens on its own port", own && own.environmentId !== who.environmentId);
  check("and works in its own home", read("server-runtime.json").port === OURS);
  const preferences = read("settings.json"), clientPreferences = read("client-settings.json");
  check("only known preferences arrived", preferences.defaultAppearance === "dark" && !Object.hasOwn(preferences, "enableProviderUpdateChecks")
    && !preferences.providerInstances && !preferences.textGenerationModelSelection && clientPreferences.wordWrap === false && !("unknown" in clientPreferences));
  check("the first window gets a receipt", readFileSync(join(home, "userdata/preferences-imported"), "utf8") === "1\n");
  const issued = spawnSync(ours, ["auth", "session", "issue", "--token-only"], { cwd: repo, env: env2, encoding: "utf8", timeout: 20000 });
  if (issued.status !== 0 || !issued.stdout.trim()) throw new Error("could not authenticate to our test server");
  const we = await connect(`http://127.0.0.1:${OURS}`, issued.stdout.trim());
  check("Bloodcode did not import T3 Code's thread", !(await we.call("orchestration.getThreadProjection", { threadId: "theirs" })).value);
  ok(await we.call("server.updateSettings", { patch: { ...fake, defaultAppearance: "light" } }));
  check("an agent answers in Bloodcode", await make(we, "ours", "Ours"));
  const shell = await terminal(we, "ours");
  const env = await shell("echo \"[$BLOODCODE_HOME]\" \"[$BLOODCODE_THREAD_ID]\" \"[$T3CODE_HOME]\" end-$((2+2))", /end-4/);
  check("its terminals name its home and leave the user's T3 Code variables as they were", env.includes(`[${home}] [ours] [${theirs}]`), env);
  const list = async (c) => JSON.stringify((await c.call("orchestration.getThreadProjection", { threadId: "ours" }))._tag);
  check("T3 Code knows nothing of the new thread", !(await list(their.client)).includes("Success") || !(await their.client.call("orchestration.getThreadProjection", { threadId: "ours" })).value);
  const cookies = await Promise.all([port, OURS].map(async (p) => (await (await fetch(`http://127.0.0.1:${p}/api/auth/session`)).json()).auth.sessionCookieName));
  check("their session cookies have different names", cookies[1].startsWith("bloodcode_session") && !cookies[0].includes("bloodcode"), cookies);
  const title = /<title>([^<]*)/.exec(await (await fetch(`http://127.0.0.1:${OURS}/`)).text())?.[1];
  if (title !== undefined) check("the web page has its own title", title === "Bloodcode", title);
  const later = await words(their.client, "theirs");
  check("meanwhile T3 Code said and lost nothing", later === said && (await about(port)).environmentId === who.environmentId);
  check("and its files are as they were", differ(live, contents(theirs, true)).length === 0, differ(live, contents(theirs, true)));

  // With T3 Code closed not one byte may move, whichever of our commands runs.
  we.close();
  ok(await their.client.call("terminal.write", { threadId: "theirs", terminalId: "one", data: "\x03" }));
  check("Bloodcode ends on Ctrl+C", await until(() => isFree(OURS)));
  await their.stop();
  const still = contents(theirs);
  const log = openSync(join(work, "ours.log"), "a", 0o600);
  await requireFree(OURS);
  const again = spawn(ours, ["serve"], { cwd: repo, env: env2, stdio: ["ignore", log, log] });
  mine.add(again);
  closeSync(log);
  const stopped = new Promise((done) => again.on("exit", (code) => (mine.delete(again), done(code))));
  check("Bloodcode reopens without T3 Code", (await until(() => about(OURS)))?.environmentId === own.environmentId);
  check("later edits survive a restart", read("settings.json").defaultAppearance === "light");
  // Keep command output private. A failure report must never print the pairing URL
  // or a session credential, and a spawn error or timeout is not a CLI refusal.
  const run = (words, refusal) => {
    const r = spawnSync(ours, words, { cwd: repo, env: env2, encoding: "utf8", timeout: 20000 });
    const expected = refusal ? 1 : 0;
    if (r.error || r.signal || r.status !== expected || (refusal && !r.stderr.includes(refusal))) {
      throw new Error(`unexpected result from ${words[0]} (expected exit ${expected}, got ${r.error?.code ?? r.signal ?? r.status})`);
    }
    return r.stdout + r.stderr;
  };
  rmSync(asked, { force: true });
  const spoken = run(["status"]) + run(["doctor"]);
  check("service status used the fixture manager", existsSync(asked) && readFileSync(asked, "utf8").trim() === (process.platform === "darwin" ? "launchctl" : "systemctl"));
  check("`status` and `doctor` do not speak of T3 Code's home", !spoken.includes(theirs) && spoken.includes("Nothing to repair"));
  run(["pair", "--json"], "Unrecognized flag: --json");
  check("pair produces a local link", run(["pair"]).includes("App link: bloodcode://"));
  run(["auth", "session", "list"]);
  run(["project", "add", join(work, "nothing")], "Workspace root does not exist:");
  again.kill("SIGTERM");
  check("Bloodcode ends when asked", (await Promise.race([stopped, sleep(25000)])) === 0 && await isFree(OURS));
  check("closed, T3 Code's home has not changed by a byte", differ(still, contents(theirs)).length === 0, differ(still, contents(theirs)));

  if (app) {
    // Use a new, empty Bloodcode home and the original synthetic T3 Code home. No draft or
    // unsubmitted turn is needed for startup. Keep the fixture PATH for this login shell too.
    if (!readFileSync(app).includes("--startup-test")) throw new Error("rebuild the desktop with --startup-test support");
    renameSync(home, join(work, "earlier-bloodcode"));
    await requireFree(OURS);
    const shots = join(work, "shots"); mkdirSync(shots);
    const log = openSync(join(work, "app.log"), "w", 0o600);
    const child = spawn(realpathSync(app), ["--startup-test", shots], { cwd: repo, env: { ...env2, CFFIXED_USER_HOME: user }, stdio: ["ignore", log, log] });
    closeSync(log);
    mine.add(child);
    const gone = new Promise((done) => child.on("exit", (code) => (mine.delete(child), done(code))));
    const fresh = await until(() => about(OURS));
    if ((await Promise.race([gone, sleep(40000)])) === undefined) child.kill("SIGTERM");
    const result = await gone, report = readFileSync(join(work, "app.log"), "utf8");
    check("our app starts a new server in our home, on our port", fresh && fresh.environmentId !== own.environmentId && fresh.environmentId === readFileSync(join(home, "userdata/environment-id"), "utf8").trim());
    check("our app opens the signed-out welcome screen out of sight", result === 0 && report.includes("ok   the window is out of sight") && report.includes("ok   a fresh local server opened the welcome screen") && existsSync(join(shots, "startup.png")));
    check("our app acknowledges the selected preferences", report.includes("ok   selected preferences were imported") && read("settings.json").defaultAppearance === "dark");
    check("and ends its own server", await until(() => isFree(OURS), 10000));
    check("T3 Code's home still has not changed by a byte", differ(still, contents(theirs)).length === 0, differ(still, contents(theirs)));
  }
  their = await startOfficial();
  check("T3 Code opens as before", (await words(their.client, "theirs")) === said && (await about(port)).environmentId === who.environmentId);
  await their.stop();
  check("nothing else of ours lies in the user's folder", readdirSync(user).filter((f) => /blood/i.test(f)).join() === ".bloodcode" && !existsSync(join(user, "Library/LaunchAgents")), readdirSync(user));
}
console.log(bad ? `${bad} failed, look at ${work}` : "all right");
if (!bad) rmSync(work, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
