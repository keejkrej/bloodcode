// Starts the official server and ours on copies of an older home, then each on the home the other
// one upgraded, and compares what all four say about its threads.
// usage: node upgrade-homes.mjs OUR_T3 OFFICIAL_T3 WORK_DIR PORT HOME…
// HOME is an isolated test home whose server is stopped, with nothing in it that would start work
// by itself: no schedules, no waiting messages. PORT and the next three are used, home by home.
// T3_BEFORE=PROGRAM, the release the homes come from, also goes back: it starts again on the copy that
// ours kept beside the database, after work ours did, and must say what it said before.
// `follow.mjs official VERSION` fetches OFFICIAL_T3; its folder also holds the web client ours serves.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { bearer, connect } from "./client.mjs";

const [ours, official, workDir, firstPort, ...homes] = process.argv.slice(2);
const work = resolve(workDir);
if (work.includes("/.t3/userdata") || homes.some((h) => /\/\.t3\/?$/.test(resolve(h)))) throw new Error("refusing the live home");
mkdirSync(work, { recursive: true });
const older = process.env.T3_BEFORE;
const isPlain = (f) => !/server-(owner|runtime)|\.sock$/.test(f) && (statSync(f).isFile() || statSync(f).isDirectory());
const running = new Set();
process.on("exit", () => running.forEach((child) => child.kill("SIGTERM")));

async function up(kind, home, port) {
  const log = `${home}.${kind}.log`;
  rmSync(log, { force: true });
  const { PATH, USER, TMPDIR = "/tmp", HOME, T3CODE_HOME } = process.env;
  if (!T3CODE_HOME || /\/\.t3\/?$/.test(T3CODE_HOME)) throw new Error("source tools/dev-env.sh first");
  const env = { HOME, PATH, USER, TMPDIR, SHELL: "/bin/zsh", T3CODE_HOME: home, BLOODCODE_HOME: home, T3CODE_TELEMETRY_ENABLED: "false", DO_NOT_TRACK: "1", OTEL_SDK_DISABLED: "true" };
  if (kind === "ours") env.BLOODCODE_CLIENT_DIR = env.T3CODE_CLIENT_DIR = join(dirname(official), "client");
  const folder = join(home, "empty");
  mkdirSync(folder, { recursive: true });
  const file = openSync(log, "w", 0o600);
  const child = spawn({ ours, official, before: older }[kind], ["serve", "--host", "127.0.0.1", "--port", String(port), "--base-dir", home, "--no-browser", folder], { env, stdio: ["ignore", file, file] });
  running.add(child);
  const gone = new Promise((done) => child.on("exit", () => (running.delete(child), done())));
  const origin = `http://127.0.0.1:${port}`;
  for (let i = 0; ; i++) {
    const token = /(?:token=|Token: )([A-Za-z0-9]+)/.exec(readFileSync(log, "utf8"))?.[1];
    if (token) return { origin, token: await bearer(origin, `${home}.${kind}.bearer`, token), stop: () => (child.kill("SIGTERM"), gone), log };
    if (i > 300 || child.exitCode !== null) throw new Error(`${kind} did not start on ${home}, see ${log}`);
    await sleep(100);
  }
}

/** All a client can read about the threads, without what differs from run to run. */
async function told(server, namesLog = true) {
  const client = await connect(server.origin, server.token);
  const get = async (path) => {
    const answer = await fetch(server.origin + path, { headers: { authorization: `Bearer ${server.token}`, "x-t3-orchestration-protocol": "2" } });
    return { status: answer.status, body: answer.headers.get("content-type")?.includes("json") ? await answer.json() : await answer.text() };
  };
  const out = {};
  const shell = await get("/api/orchestration/shell");
  if (namesLog && !/^[0-9a-f]{16}$/.test(shell.body.eventLogId)) throw new Error(`no name for the log: ${JSON.stringify(shell).slice(0, 300)}`);
  out.shell = shell;
  out.archived = await client.call("orchestration.getArchivedShellSnapshot", {});
  const all = [...shell.body.threads, ...(out.archived.value?.threads ?? [])].map((t) => t.id).sort();
  for (const id of all) {
    out[`thread ${id}`] = await client.call("orchestration.getThreadProjection", { threadId: id });
    out[`bounded ${id}`] = await get(`/api/orchestration/threads/${encodeURIComponent(id)}/bounded?historyGap=1`);
    out[`family ${id}`] = await client.call("orchestration.getThreadFamily", { threadId: id });
  }
  for (const query of ["the", "ok", "reply"]) out[`search ${query}`] = await client.call("orchestration.searchThreads", { query });
  client.close();
  // Two known differences: how equally good search matches rank, and the row number that a cursor
  // into a fork's inherited history carries as a hint.
  for (const [key, answer] of Object.entries(out)) {
    if (key.startsWith("search ")) answer.value?.matches?.forEach((m) => delete m.quality), answer.value?.matches?.sort((x, y) => (x.messageId < y.messageId ? -1 : 1));
    if (key.startsWith("bounded ") && answer.body.historyCursor) {
      const { p, ...cursor } = JSON.parse(Buffer.from(answer.body.historyCursor, "base64url"));
      answer.body.historyCursor = cursor;
    }
  }
  return JSON.parse(JSON.stringify(out, (key, value) => (["eventLogId", "snapshotSequence"].includes(key) ? undefined : value)));
}

const differences = (a, b, path = "", found = []) => {
  if (a === b || JSON.stringify(a) === JSON.stringify(b)) return found;
  if (a && b && typeof a === "object" && typeof b === "object" && Array.isArray(a) === Array.isArray(b)) {
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) differences(a[key], b[key], `${path}.${key}`, found);
  } else found.push(`${path}: ${JSON.stringify(a)?.slice(0, 120)} | ${JSON.stringify(b)?.slice(0, 120)}`);
  return found;
};

/** Every file of the server's folder but the database, its copies and the logs, by content. */
function filesIn(dir) {
  const files = readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => relative(dir, join(e.parentPath, e.name)));
  return Object.fromEntries(files.filter((f) => !/^statev2|^logs\/|^server-(owner|runtime)/.test(f)).sort().map((f) => [f, createHash("sha256").update(readFileSync(join(dir, f))).digest("hex")]));
}

/** What the older release says before ours was there, and after ours was there and the copy is back. */
async function goBack(home, port) {
  const state = join(home, "userdata");
  const during = async (kind, work) => {
    const server = await up(kind, home, port);
    try {
      return await work(server);
    } finally {
      await server.stop();
      rmSync(`${home}.${kind}.bearer`, { force: true });
    }
  };
  const first = await during("before", (server) => told(server, false));
  const files = filesIn(state);
  await during("ours", async (server) => {
    const client = await connect(server.origin, server.token);
    const [thread] = first.shell.body.threads;
    const sent = await client.call("orchestration.dispatchCommand", { type: "thread.metadata.update", commandId: "going-back", threadId: thread.id, title: "Renamed by ours" });
    if (sent._tag !== "Success") throw new Error(`ours did not rename: ${JSON.stringify(sent).slice(0, 300)}`);
    client.close();
  });
  const changed = Object.entries(filesIn(state)).filter(([f, hash]) => files[f] !== hash).map(([f]) => f);
  const lost = Object.keys(files).filter((f) => !existsSync(join(state, f)));
  // As `server/schema/release/README.md` tells the user.
  mkdirSync(join(home, "aside"));
  for (const end of ["", "-wal", "-shm"]) if (existsSync(join(state, `statev2.sqlite${end}`))) renameSync(join(state, `statev2.sqlite${end}`), join(home, "aside", `statev2.sqlite${end}`));
  const copy = readdirSync(state).find((f) => /migration-\d+\.backup\.sqlite$/.test(f));
  cpSync(join(state, copy), join(state, "statev2.sqlite"));
  return { first, again: await during("before", (server) => told(server, false)), changed, lost };
}

let bad = 0;
async function check(home, at) {
  const name = basename(home);
  const lines = [];
  const both = {};
  const one = async (kind, copy, port) => {
    const server = await up(kind, copy, port);
    try {
      return await told(server);
    } finally {
      await server.stop();
      rmSync(`${copy}.${kind}.bearer`, { force: true });
    }
  };
  for (const kind of ["ours", "official"]) {
    both[kind] = join(work, `${name}.${kind}`);
    rmSync(both[kind], { recursive: true, force: true });
    cpSync(home, both[kind], { recursive: true, filter: isPlain });
  }
  // Any other command refuses an old home and leaves it as it is.
  const db = join(both.ours, "userdata/statev2.sqlite");
  const before = [readFileSync(db), existsSync(`${db}-wal`) ? readFileSync(`${db}-wal`) : ""].map(String).join();
  const refused = spawnSync(ours, ["auth", "session", "list", "--base-dir", both.ours], { encoding: "utf8", env: { ...process.env, T3CODE_HOME: both.ours, BLOODCODE_HOME: both.ours } });
  const same = [readFileSync(db), existsSync(`${db}-wal`) ? readFileSync(`${db}-wal`) : ""].map(String).join() === before;
  lines.push(`another command: exit ${refused.status}, the database ${same ? "unchanged" : "CHANGED"}`);
  if (!same || refused.status !== 76) bad++;

  const [a, b] = await Promise.all([one("ours", both.ours, at), one("official", both.official, at + 1)]);
  lines.push(`copies beside ours: ${readdirSync(join(both.ours, "userdata")).filter((f) => f.includes("migration-")).join(", ")}`);
  const [c, d] = await Promise.all([one("ours", both.official, at), one("official", both.ours, at + 1)]);
  for (const [what, x, y] of [["each on its own upgrade", b, a], ["ours after the official", b, c], ["the official after ours", b, d]]) {
    const found = differences(x, y);
    bad += found.length;
    lines.push(`${what}: ${Object.keys(x).length} answers, ${found.length} differences`, ...found.slice(0, 12).map((l) => `  ${l}`));
  }
  if (older) {
    const copy = join(work, `${name}.back`);
    rmSync(copy, { recursive: true, force: true });
    cpSync(home, copy, { recursive: true, filter: isPlain });
    const { first, again, changed, lost } = await goBack(copy, at);
    const found = differences(first, again);
    bad += found.length + lost.length;
    lines.push(`going back: ${Object.keys(first).length} answers, ${found.length} differences`, ...found.slice(0, 12).map((l) => `  ${l}`));
    lines.push(`other files ours changed or made: ${changed.join(", ") || "none"}; removed: ${lost.join(", ") || "none"}`);
  }
  console.log(`== ${name}\n${lines.join("\n")}`);
}
const queue = homes.map((h) => resolve(h));
await Promise.all([0, 2].map(async (offset) => {
  for (let home; (home = queue.shift()); ) await check(home, Number(firstPort) + offset);
}));
process.exitCode = bad ? 1 : 0;
