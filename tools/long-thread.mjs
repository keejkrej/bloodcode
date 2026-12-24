// Makes a home with one very long thread, as an agent that has led a dozen others for days has it, by
// running every turn of it through a server with `stand-in-lead.mjs` as its agent. No model runs.
//
//   node tools/long-thread.mjs T3_BINARY PORT FOLDER [TURNS] [PIECES_OF_WORK] [TASKS]
//
// BURST=1 ends the final turn with sixty 320 KiB replies to exercise message pruning.
// FOLDER must not exist. It gets `home` (the server's), `repo`, `work` (the stand-in's) and `about.json`
// with the ids. The checks work on copies of it. 260 turns with 10,000 pieces take a few minutes.
// With TASKS it delegates that many instead of 12. They then also write to the thread while it works, commands in
// the background end some turns later, and a few outputs are over 100 KB.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { longHome, threadId } from "./long-home.mjs";
import { exportLongDb, longImage } from "./long-database.mjs";
import { finish, pause, startServer, until } from "./test-server.mjs";

const [binary, port, folder, turns = "260", pieces = "10000", tasks = ""] = process.argv.slice(2);
const crowd = Number(tasks), burst = process.env.BURST === "1";
assert([turns, pieces, tasks].every((v) => Number.isSafeInteger(Number(v)) && Number(v) >= 0) && Number(turns) > 0 && crowd <= Number(turns),
  "use a positive number of turns and at most one task per turn");
fs.mkdirSync(folder, { recursive: false });
const setup = longHome(fs.realpathSync(folder), true), { root, repo, work, files } = setup;
const home = fs.mkdtempSync(path.join(root, "generating-"));
let server;
try {
  server = await startServer(binary, port, { ...setup, home });
  let about;
  try { about = await makeThread(); } finally { await server.stop(); }
  const file = path.join(setup.home, "userdata", "statev2.sqlite");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  exportLongDb(path.join(home, "userdata", "statev2.sqlite"), file, { oldRepo: repo, repo, turns: about.turns, images: true });
  fs.writeFileSync(path.join(root, "about.json"), JSON.stringify(about, null, 1));
} finally { fs.rmSync(home, { recursive: true, force: true }); }

async function makeThread() {
  const id = (() => { let n = 0; return () => `long-${++n}`; })();
  const order = async (command) => { const got = await server.call("orchestration.dispatchCommand", { commandId: id(), ...command }); if (got._tag !== "Success") throw new Error(JSON.stringify(got).slice(0, 600)); return got.value; };
  assert.equal((await server.call("projects.mutate", { type: "project.create", commandId: "p", projectId: "p", title: "Rewrite", workspaceRoot: repo }))._tag, "Success");
  await order({ type: "thread.create", threadId, createdBy: "user", creationSource: "web", projectId: "p", title: "Rewrite it all", modelSelection: { instanceId: "claudeAgent", model: "claude-haiku-4-5" }, runtimeMode: "full-access", interactionMode: "default", branch: null, worktreePath: null });

  const list = server.stream("orchestration.subscribeShell", { requestCompletionMarker: true });
  // A short turn can start and finish between polls. Count every transition and
  // release the shell snapshots as we go, including the other threads' updates.
  const states = new Map(), working = ["running", "starting", "queued", "preparing", "waiting"];
  let started = 0;
  const update = () => {
    for (const v of list.got.splice(0)) {
      if (v.kind === "thread.removed") states.delete(v.threadId);
      for (const t of v.kind === "snapshot" ? v.snapshot.threads : v.thread ? [v.thread] : []) {
        if (t.id === threadId && working.includes(t.status)) started++;
        states.set(t.id, t.status);
      }
    }
    assert(!list.over, "the shell subscription ended");
  };
  const say = async (text, attachments = []) => {
    update();
    const before = started;
    await order({ type: "message.dispatch", threadId, messageId: id(), text, attachments, dispatchMode: { type: "start_immediately" }, createdBy: "user", creationSource: "web" });
    assert(await until(() => { update(); return started > before && !working.includes(states.get(threadId)); }, 300000), "a turn did not end");
    assert.equal(states.get(threadId), "completed");
  };

  const names = ["Server and sign-in", "Threads and storage", "Providers and Git", "Agent tools", "Connections", "Window and sidebar", "Chat and diffs", "Phone apps", "Relay", "Platforms", "Security review", "Release"];
  const every = crowd ? Math.max(1, Math.floor(Number(turns) / crowd)) : 21;
  if (crowd) names.splice(0, names.length, ...Array.from({ length: crowd }, (_, i) => `${names[i % names.length]} ${Math.floor(i / names.length) + 1}`));
  /** What a task does. A busy one tells the thread it came from how it goes, in the middle of its work. */
  const job = (name) => crowd
    ? `WORK 60\nCALL t3_thread_send ${JSON.stringify({ threadId, message: `News from ${name}.\nWORK 4\nSAY Noted, ${name}.` })}\nWORK 60\nREPORT`
    : `WORK 120\nSAY ${name} is done.`;
  const each = Math.floor(Number(pieces) / Number(turns)), from = Date.now();
  for (let n = 1; n <= Number(turns); n++) {
    const lines = [`Turn ${n}: go on with the next part, and say what is left.`];
    if (n % every === 5 % every && names.length) { const name = names.shift(); lines.push(`CALL delegate_task ${JSON.stringify({ title: name, task: job(name) })}`); }
    if (crowd && n % 9 === 2 && n + 3 <= Number(turns)) lines.push(`LATER wait-${n}`);
    if (crowd && n % 9 === 5) fs.writeFileSync(path.join(work, "go", `wait-${n - 3}`), "");
    if (crowd && n % 25 === 1) lines.push("BULK 150");
    // Most turns are short, every seventh is long, as work is.
    lines.push(`WORK ${n % 7 === 0 ? each * 4 : Math.ceil(each / 2)}`);
    if (n % 20 === 0) lines.push("COMPACT", "WORK 5");
    if (n % 3 === 0) lines.push("REPORT");
    if (burst && n === Number(turns)) lines.push("BURST");
    await say(lines.join("\n"), n % 40 === 3 ? [await server.upload("image", "shot.png", "image/png", longImage())] : []);
    if (n % 20 === 0) console.log(`     ${n} turns after ${Math.round((Date.now() - from) / 1000)} s`);
  }
  // News of a task can still come when the last turn is over: at rest means for five seconds, and all threads.
  for (let since = Date.now(); Date.now() - since < 5000; await pause(100)) {
    update();
    if ([...states.values()].some((s) => working.includes(s))) since = Date.now();
    if (Date.now() - from > 3600_000) throw new Error("not all tasks finished");
  }
  const environmentId = JSON.parse((await server.ask("GET", "/.well-known/t3/environment")).body).environmentId;
  const agents = fs.existsSync(path.join(work, "threads")) ? fs.readFileSync(path.join(work, "threads"), "utf8").trim().split("\n") : [];
  const db = new DatabaseSync(path.join(home, "userdata", "statev2.sqlite"), { readOnly: true });
  let completed;
  try {
    completed = db.prepare("SELECT COUNT(*) AS n FROM orchestration_v2_projection_subagents WHERE thread_id = ? AND status = 'completed'").get(threadId).n;
    if (burst) {
      const replies = db.prepare(`SELECT count(*) n FROM orchestration_v2_projection_messages WHERE thread_id=? AND role='assistant'
        AND octet_length(json_extract(payload_json,'$.text'))=327680 AND json_extract(payload_json,'$.text') LIKE 'Large reply %'`).get(threadId).n;
      assert.equal(replies, 60, "the stand-in did not finish its large replies");
    }
  } finally { db.close(); }
  if (crowd) assert.equal(completed, crowd, "not all requested tasks completed");
  console.log(`     ${completed} tasks, ${agents.length} links, ${Math.round((Date.now() - from) / 1000)} s`);
  return { threadId, environmentId, turns: Number(turns), tasks: completed, files, agents };
}
finish(path.join(root, "nothing"));
