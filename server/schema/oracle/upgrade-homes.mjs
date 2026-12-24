// Starts the official server and ours on copies of an older home, then each on the home the other
// one upgraded, and compares what all four say about its threads.
// usage: node upgrade-homes.mjs OUR_T3 OFFICIAL_T3 WORK_DIR PORT HOME…
// HOME is an isolated test home whose server is stopped, with nothing in it that would start work
// by itself: no schedules, no waiting messages. PORT and the next three are used, home by home.
// `follow.mjs official VERSION` fetches OFFICIAL_T3; its folder also holds the web client ours serves.
import { spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { bearer, connect } from "./client.mjs";

const [ours, official, workDir, firstPort, ...homes] = process.argv.slice(2);
const work = resolve(workDir);
if (work.includes("/.t3/userdata") || homes.some((h) => /\/\.t3\/?$/.test(resolve(h)))) throw new Error("refusing the live home");
mkdirSync(work, { recursive: true });
const running = new Set();
process.on("exit", () => running.forEach((child) => child.kill("SIGTERM")));

async function up(kind, home, port) {
  const log = `${home}.${kind}.log`;
  rmSync(log, { force: true });
  const { PATH, USER, TMPDIR = "/tmp", HOME, T3CODE_HOME } = process.env;
  if (!T3CODE_HOME || /\/\.t3\/?$/.test(T3CODE_HOME)) throw new Error("source tools/dev-env.sh first");
  const env = { HOME, PATH, USER, TMPDIR, SHELL: "/bin/zsh", T3CODE_HOME: home, T3CODE_TELEMETRY_ENABLED: "false", DO_NOT_TRACK: "1", OTEL_SDK_DISABLED: "true" };
  if (kind === "ours") env.T3CODE_CLIENT_DIR = join(dirname(official), "client");
  const folder = join(home, "empty");
  mkdirSync(folder, { recursive: true });
  const file = openSync(log, "w", 0o600);
  const child = spawn(kind === "ours" ? ours : official, ["serve", "--host", "127.0.0.1", "--port", String(port), "--base-dir", home, "--no-browser", folder], { env, stdio: ["ignore", file, file] });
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
async function told(server) {
  const client = await connect(server.origin, server.token);
  const get = async (path) => {
    const answer = await fetch(server.origin + path, { headers: { authorization: `Bearer ${server.token}`, "x-t3-orchestration-protocol": "2" } });
    return { status: answer.status, body: answer.headers.get("content-type")?.includes("json") ? await answer.json() : await answer.text() };
  };
  const out = {};
  const shell = await get("/api/orchestration/shell");
  if (!/^[0-9a-f]{16}$/.test(shell.body.eventLogId)) throw new Error(`no name for the log: ${JSON.stringify(shell).slice(0, 300)}`);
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
    cpSync(home, both[kind], { recursive: true, filter: (f) => !/server-(owner|runtime)|\.sock$/.test(f) && (statSync(f).isFile() || statSync(f).isDirectory()) });
  }
  // A command that only reads must leave an old home as it is.
  const db = join(both.ours, "userdata/statev2.sqlite");
  const before = [readFileSync(db), existsSync(`${db}-wal`) ? readFileSync(`${db}-wal`) : ""].map(String).join();
  const refused = spawnSync(ours, ["project", "list", "--base-dir", both.ours], { encoding: "utf8", env: { ...process.env, T3CODE_HOME: both.ours } });
  const same = [readFileSync(db), existsSync(`${db}-wal`) ? readFileSync(`${db}-wal`) : ""].map(String).join() === before;
  lines.push(`a command that only reads: exit ${refused.status}, the database ${same ? "unchanged" : "CHANGED"}`);
  if (!same) bad++;

  const [a, b] = await Promise.all([one("ours", both.ours, at), one("official", both.official, at + 1)]);
  lines.push(`copies beside ours: ${readdirSync(join(both.ours, "userdata")).filter((f) => f.includes("migration-")).join(", ")}`);
  const [c, d] = await Promise.all([one("ours", both.official, at), one("official", both.ours, at + 1)]);
  for (const [what, x, y] of [["each on its own upgrade", b, a], ["ours after the official", b, c], ["the official after ours", b, d]]) {
    const found = differences(x, y);
    bad += found.length;
    lines.push(`${what}: ${Object.keys(x).length} answers, ${found.length} differences`, ...found.slice(0, 12).map((l) => `  ${l}`));
  }
  console.log(`== ${name}\n${lines.join("\n")}`);
}
const queue = homes.map((h) => resolve(h));
await Promise.all([0, 2].map(async (offset) => {
  for (let home; (home = queue.shift()); ) await check(home, Number(firstPort) + offset);
}));
process.exitCode = bad ? 1 : 0;
