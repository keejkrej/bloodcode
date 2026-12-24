// Shows that Bloodcode leaves T3 Code alone: started with nothing but its name, in a terminal of a running
// official server and then beside it, it finds a home, port and names of its own, and T3 Code's home stays as it is.
// Both live in the usual places of a user folder that is made here. Codex runs with a stand-in model.
// usage: node beside-check.mjs OUR_SERVER OFFICIAL_T3 PORT WORK_DIR [OUR_APP]
// OFFICIAL_T3 is what `server/schema/release/follow.mjs official VERSION` prints. PORT is for the official server; ours
// must find 4773 free. OUR_APP is the desktop program with `bloodcode` beside it; its window stays unseen. Under a minute.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { connect, bearer } from "../../server/schema/oracle/client.mjs";
import { startModel } from "../../server/schema/oracle/stand-in.mjs";

const [oursAt, official, port, workDir, app] = process.argv.slice(2);
if (!workDir) throw new Error("usage: beside-check.mjs OUR_SERVER OFFICIAL_T3 PORT WORK_DIR [OUR_APP]");
const OURS = 4773;
mkdirSync(workDir, { recursive: true });
if (readdirSync(workDir).length) throw new Error(`${workDir} is not empty`);
const work = realpathSync(resolve(workDir)), ours = realpathSync(oursAt);
const codex = process.env.CODEX ?? execFileSync("/bin/sh", ["-c", "command -v codex"], { encoding: "utf8" }).trim();
let bad = 0;
const check = (what, ok, seen) => { if (!ok) bad++; console.log(`${ok ? "ok  " : "FAIL"} ${what}${ok || seen === undefined ? "" : `: ${JSON.stringify(seen).slice(0, 600)}`}`); };
const until = async (test, ms = 30000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) { const got = await test(); if (got) return got; } };
const mine = new Set();
process.on("exit", () => mine.forEach((c) => c.kill("SIGKILL")));

const user = join(work, "user"), theirs = join(user, ".t3"), home = join(user, ".bloodcode"), repo = join(work, "repo");
for (const d of [user, theirs, repo]) mkdirSync(d, { recursive: true });
writeFileSync(join(user, ".zprofile"), `export PATH='${dirname(codex)}:${dirname(process.execPath)}':"$PATH"\n`);
const base = { HOME: user, USER: process.env.USER, SHELL: "/bin/zsh", TMPDIR: process.env.TMPDIR ?? "/tmp", PATH: "/usr/bin:/bin:/usr/sbin:/sbin", T3CODE_TELEMETRY_ENABLED: "false", DO_NOT_TRACK: "1", OTEL_SDK_DISABLED: "true" };
execFileSync("/usr/bin/git", ["init", "-q", "-b", "main", repo], { env: base });
const isFree = async (p) => !(await fetch(`http://127.0.0.1:${p}/`).then(() => true, (e) => e.cause?.code !== "ECONNREFUSED"));
if (!(await isFree(OURS)) || !(await isFree(port))) throw new Error(`ports ${OURS} and ${port} must be free`);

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
  ok(await order("thread.create", `new-${id}`, { ...by, projectId: "p", title, modelSelection: { instanceId: "codex", model: "gpt-6-luna" }, runtimeMode: "full-access", interactionMode: "default", branch: null, worktreePath: null }));
  ok(await order("message.dispatch", `say-${id}`, { ...by, messageId: `say-${id}`, text: `TITLE=${title} hello`, attachments: [], dispatchMode: { type: "start_immediately" } }));
  return until(async () => { const t = (await client.call("orchestration.getThreadProjection", { threadId: id })).value; return t?.runs?.[0]?.status === "completed" && t; });
};
const words = async (client, id) => { const t = (await client.call("orchestration.getThreadProjection", { threadId: id })).value; return JSON.stringify([t.thread, t.runs, t.messages]); };

const model = await startModel(work, theirs);
try {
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
  mkdirSync(join(home, "userdata"), { recursive: true });
  writeFileSync(join(home, "userdata/settings.json"), readFileSync(join(theirs, "userdata/settings.json")), { mode: 0o600 });
  await type(`'${ours}' serve > '${work}/ours.log' 2>&1 &`, /\[1\]/);
  const own = await until(() => about(OURS));
  check("Bloodcode started there listens on its own port", own && own.environmentId !== who.environmentId, own);
  check("and works in its own home", JSON.parse(readFileSync(join(home, "userdata/server-runtime.json"), "utf8")).port === OURS);
  const token = (await type(`'${ours}' auth session issue --token-only > '${work}/token'; echo end-$((2+1))`, /end-3/)) && readFileSync(join(work, "token"), "utf8").trim();
  const we = await connect(`http://127.0.0.1:${OURS}`, token);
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
  if (later !== said) console.log(`${said}\n${later}`);
  check("meanwhile T3 Code said and lost nothing", later === said && (await about(port)).environmentId === who.environmentId);
  check("and its files are as they were", differ(live, contents(theirs, true)).length === 0, differ(live, contents(theirs, true)));

  // With T3 Code closed not one byte may move, whichever of our commands runs.
  await their.stop();
  const still = contents(theirs), env2 = { ...base, T3CODE_HOME: theirs, T3CODE_PORT: port, T3CODE_THREAD_ID: "theirs" };
  const run = (...words) => { const r = spawnSync(ours, words, { cwd: repo, env: env2, encoding: "utf8", timeout: 20000 }); return `${r.stdout}${r.stderr}`; };
  const spoken = run("status") + run("doctor");
  check("`status` and `doctor` do not speak of T3 Code's home", !spoken.includes(theirs) && spoken.includes("Nothing to repair"), spoken);
  run("pair", "--json"); run("auth", "session", "list"); run("project", "add", join(work, "nothing"));
  we.close();
  const pid = JSON.parse(readFileSync(join(home, "userdata/server-runtime.json"), "utf8")).pid;
  // Read from our own server's note a moment ago, and it still answers under that number.
  if ((await about(OURS))?.environmentId === own.environmentId) process.kill(pid, "SIGTERM");
  check("Bloodcode ends when asked", await until(() => isFree(OURS)));
  check("closed, T3 Code's home has not changed by a byte", differ(still, contents(theirs)).length === 0, differ(still, contents(theirs)));

  if (app) {
    const shots = join(work, "shots"); mkdirSync(shots);
    const child = spawn(realpathSync(app), ["--draft-test", shots], { cwd: repo, env: env2, stdio: ["ignore", openSync(join(work, "app.log"), "w"), openSync(join(work, "app.err"), "w")] });
    mine.add(child);
    const gone = new Promise((done) => child.on("exit", (code) => (mine.delete(child), done(code))));
    check("our app starts its server in our home, on our port", (await until(() => about(OURS)))?.environmentId === own.environmentId);
    if ((await Promise.race([gone, sleep(25000)])) === undefined) child.kill("SIGTERM");
    await gone;
    check("and ends it", await until(() => isFree(OURS), 10000));
    check("T3 Code's home still has not changed by a byte", differ(still, contents(theirs)).length === 0, differ(still, contents(theirs)));
  }
  their = await startOfficial();
  check("T3 Code opens as before", (await words(their.client, "theirs")) === said && (await about(port)).environmentId === who.environmentId);
  await their.stop();
  check("nothing else of ours lies in the user's folder", readdirSync(user).filter((f) => /blood/i.test(f)).join() === ".bloodcode" && !existsSync(join(user, "Library/LaunchAgents")), readdirSync(user));
} finally { model.close(); }
console.log(bad ? `${bad} failed, look at ${work}` : "all right");
if (!bad) rmSync(work, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
