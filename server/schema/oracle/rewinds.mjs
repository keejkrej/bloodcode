// Checkpoints, turn diffs and rewinds with a scripted provider, in Git repositories of its own.
// Run by turns.mjs with its helpers.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function rewinds({ client, file, work, restart, next, quiet, ok, refused, thread, send, read, create, voice, settled, statuses, last, passed }) {
  const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", ...args], { cwd, encoding: "utf8" });
  // Beside the other threads' folder: a project around a worktree also counts as sharing it.
  const home = `${realpathSync(work)}-git`;
  const repo = join(home, "repo");
  mkdirSync(repo, { recursive: true });
  git(repo, "init", "-q", "-b", "main");
  writeFileSync(join(repo, "a.txt"), "one\n");
  writeFileSync(join(repo, "gone.txt"), "bye\n");
  writeFileSync(join(repo, ".gitignore"), "ignored\n");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "first");
  ok(await client().call("projects.mutate", { commandId: "repo-project", projectId: "repo", type: "project.create", title: "Repo", workspaceRoot: repo }));
  const worktree = (name) => (git(repo, "worktree", "add", "-q", "-b", name, join(home, name)), realpathSync(join(home, name)));
  const files = (dir) => Object.fromEntries(readdirSync(dir, { recursive: true }).filter((f) => !/^\.git(\/|$)/.test(f) && statSync(join(dir, f)).isFile()).sort().map((f) => [f, readFileSync(join(dir, f), "utf8")]));
  const refs = (dir) => git(dir, "for-each-ref", "--format=%(refname) %(objectname)");
  const rows = (sql, ...args) => {
    const db = new DatabaseSync(file, { readOnly: true, timeout: 5000 });
    try { return db.prepare(sql).all(...args); } finally { db.close(); }
  };
  const tables = rows("SELECT name FROM sqlite_schema WHERE type = 'table' AND name LIKE 'orchestration_%' AND name NOT LIKE '%search%'").map((r) => r.name);
  /** Everything a refused rewind must leave alone. */
  const everything = (dir, id) => JSON.stringify([files(dir), refs(dir), git(dir, "status", "--porcelain=v2"), git(dir, "diff", "--cached"),
    tables.filter((t) => !t.includes("receipt")).map((t) => [t, rows(`SELECT * FROM ${t}`)])]);
  /** One whole turn whose agent does `act` in the folder. */
  const turn = async (id, text, act, mark, fields = {}) => {
    ok(await send(id, text));
    const c = await next("StartTurn", { thread: id, prompt: text, ...fields });
    voice(c).started();
    act();
    if (mark) voice(c).say("TurnMark", { id: mark });
    voice(c).say("TurnCompleted");
    const p = await settled(id, (x) => x.runs.find((r) => r.id === c.run).checkpointId);
    return p;
  };
  const rewind = (id, p, ordinal, more = {}) => {
    const c = p.checkpoints.find((x) => x.ordinalWithinScope === ordinal);
    return thread(id, { type: "checkpoint.rollback", checkpointId: c.id, scopeId: c.scopeId, ...more });
  };
  const diff = (id, from, to, more = {}) => client().call("orchestration.getTurnDiff", { threadId: id, fromTurnCount: from, toTurnCount: to, ...more });
  // An answer names only the newest of the runs that were dropped.
  const stored = (id) => rows("SELECT status FROM orchestration_v2_projection_runs WHERE thread_id = ? ORDER BY ordinal", id).map((r) => r.status);
  const rewound = (id, count) => settled(id, () => stored(id).filter((s) => s === "rolled_back").length === count);

  const dir = worktree("own");
  const at = (name) => join(dir, name);
  await create("own", { projectId: "repo", branch: "own", worktreePath: dir });
  let p = await turn("own", "first", () => {
    writeFileSync(at("a.txt"), "one\ntwo\n");
    mkdirSync(at("dir"));
    writeFileSync(at("dir/new.txt"), "new\n");
    writeFileSync(at("ignored"), "mine\n");
  }, "mark-1", { resume: null, at: null });
  assert.deepEqual(p.checkpoints.map((c) => [c.ordinalWithinScope, c.appRunOrdinal, c.status, c.files.map((f) => [f.path, f.additions, f.deletions])]),
    [[0, null, "ready", []], [1, 1, "ready", [["a.txt", 1, 0], ["dir/new.txt", 1, 0]]]]);
  assert.equal(p.runs[0].checkpointId, p.checkpoints[1].id);
  const first = files(dir);

  ok(await send("own", "second"));
  const second = await next("StartTurn", { resume: "native-own" });
  ok(await send("own", "third"));
  rmSync(at("gone.txt"));
  writeFileSync(at("a.txt"), "one\ntwo\n  three\n");
  voice(second).say("TurnMark", { id: "mark-2" });
  voice(second).say("TurnCompleted");
  const third = await next("StartTurn", { prompt: "third" });
  assert((await read("own")).runs[1].checkpointId, "the next run waits for the snapshot after the last one");
  writeFileSync(at("a.txt"), "one\ntwo\n    three\n");
  voice(third).say("TurnMark", { id: "mark-3" });
  voice(third).say("TurnCompleted");
  p = await settled("own", (x) => x.runs.length === 3 && x.runs[2].checkpointId);
  passed("a snapshot around each run, also of a queued one");

  assert.match(ok(await diff("own", 0, 1)).diff, /a\.txt[\s\S]*\+two[\s\S]*dir\/new\.txt/);
  const change = ok(await diff("own", 1, 2)).diff;
  assert(/deleted file[\s\S]*-bye/.test(change) && !change.includes("dir/new.txt"));
  assert.equal(ok(await diff("own", 2, 3)).diff, "", "only spaces changed");
  assert.match(ok(await diff("own", 2, 3, { ignoreWhitespace: false })).diff, /\+    three/);
  assert.equal(ok(await client().call("orchestration.getFullThreadDiff", { threadId: "own", toTurnCount: 2 })).diff, ok(await diff("own", 0, 2)).diff);
  assert.equal(ok(await diff("own", 2, 2)).diff, "");
  refused(await diff("own", 0, 9), /requested 9, current 3/);
  refused(await diff("nobody", 0, 1), /not found/);
  passed("the patches between turns");

  // Refused: another thread uses the folder, or the thread has none of its own.
  await create("guest", { projectId: "repo", branch: "own", worktreePath: dir });
  writeFileSync(at("loose.txt"), "not committed\n");
  git(dir, "add", "a.txt");
  let before = everything(dir);
  refused(await rewind("own", p, 1), /requires an isolated worktree/);
  refused(await thread("own", { type: "checkpoint.rollback", checkpointId: "none", scopeId: "none" }), /was not found/);
  await wait(200);
  assert.equal(everything(dir), before, "a refused rewind changes nothing");
  ok(await thread("guest", { type: "thread.delete" }));
  await turn("own", "fourth", () => {}, "mark-4").then((x) => (p = x));
  await create("root", { projectId: "repo" });
  const bare = await turn("root", "x", () => writeFileSync(join(repo, "a.txt"), "changed\n"), "m");
  before = everything(repo);
  refused(await rewind("root", bare, 0), /requires an isolated worktree/);
  await wait(200);
  assert.equal(everything(repo), before);
  passed("a refused rewind changes no file, no staged change, no ref and no record");

  // Taken, but git cannot do it: the thread is told, and everything stays.
  const lock = join(git(dir, "rev-parse", "--absolute-git-dir").trim(), "index.lock");
  const held = [files(dir), refs(dir), git(dir, "diff", "--cached")];
  writeFileSync(lock, "");
  ok(await rewind("own", p, 1));
  p = await settled("own", (x) => x.thread.rollbackFailure);
  assert.match(p.thread.rollbackFailure.message, /index is locked/);
  rmSync(lock);
  assert.deepEqual([files(dir), refs(dir), git(dir, "diff", "--cached")], held);
  assert.deepEqual(statuses(p), ["completed", "completed", "completed", "completed"]);
  await quiet();
  passed("a rewind git cannot finish leaves the folder as it was");

  // To an earlier message, with files.
  ok(await rewind("own", p, 1));
  p = await rewound("own", 3);
  await next("Stop", { thread: "own" });
  assert.deepEqual(files(dir), first);
  assert.deepEqual(stored("own"), ["completed", "rolled_back", "rolled_back", "rolled_back"]);
  const snapshots = rows("SELECT payload_json FROM orchestration_v2_projection_checkpoints WHERE thread_id = 'own' ORDER BY ordinal_within_scope").map((r) => JSON.parse(r.payload_json));
  assert.deepEqual(snapshots.map((c) => c.status), ["ready", "ready", "stale", "stale", "stale"]);
  assert.equal(p.thread.rollbackFailure ?? null, null);
  await wait(200);
  assert.deepEqual(snapshots.map((c) => refs(dir).includes(`${c.ref} `)), [true, true, false, false, false], "snapshots of dropped runs are deleted");
  refused(await diff("own", 0, 2), /requested 2, current 1/);
  p = await turn("own", "other way", () => writeFileSync(at("a.txt"), "other\n"), "mark-5", { resume: "native-own", at: "mark-1" });
  assert.match(ok(await diff("own", 1, 5)).diff, /\+other/);
  passed("going back to a message with its files, and on from there");

  // To the start, keeping files.
  const kept = files(dir);
  ok(await rewind("own", p, 0, { restoreFiles: false }));
  p = await rewound("own", 5);
  await next("Stop", { thread: "own" });
  assert.deepEqual(files(dir), kept);
  p = await turn("own", "afresh", () => {}, "mark-6", { resume: null, at: null });
  assert.equal(last(p.runs).status, "completed");
  passed("going back to the start without the files");

  // Codex is asked how it keeps the conversation before any file changes. This one only says that.
  const mode = join(home, "codex-mode");
  const fake = join(home, "codex-cli");
  writeFileSync(fake, `#!${process.execPath}
const mode = require("fs").readFileSync(${JSON.stringify(mode)}, "utf8");
require("readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params } = JSON.parse(line);
  if (method === "initialize") console.log(JSON.stringify({ id, result: {} }));
  if (method === "thread/read" && mode === "unknown") console.log(JSON.stringify({ id, error: { code: -1, message: "thread not loaded" } }));
  else if (method === "thread/read") console.log(JSON.stringify({ id, result: { thread: { id: params.threadId, historyMode: mode } } }));
}).on("close", () => process.exit(0));
`, { mode: 0o755 });
  mkdirSync(`${file}.home/userdata`, { recursive: true });
  writeFileSync(`${file}.home/userdata/settings.json`, JSON.stringify({ providers: { codex: { binaryPath: fake } } }));
  const codex = worktree("codex");
  await create("codex", { projectId: "repo", branch: "codex", worktreePath: codex, modelSelection: { instanceId: "codex", model: "gpt-test" } });
  p = await turn("codex", "go", () => writeFileSync(join(codex, "a.txt"), "by codex\n"), "mark-c");
  const untouched = [files(codex), refs(codex), git(codex, "status", "--porcelain=v2")];
  for (const how of ["legacy", "unknown"]) {
    writeFileSync(mode, how);
    ok(await rewind("codex", p, 0));
    p = await settled("codex", (x) => x.thread.rollbackFailure && x.thread.rollbackFailure.requestId === x.thread.rollbackRequestId && rows("SELECT 1 FROM orchestration_v2_effect_outbox WHERE thread_id = 'codex' AND effect_type = 'provider-thread.rollback' AND status = 'failed'").length === ["legacy", "unknown"].indexOf(how) + 1, 200);
    assert.deepEqual([files(codex), refs(codex), git(codex, "status", "--porcelain=v2")], untouched, "nothing changed");
    assert.deepEqual(stored("codex"), ["completed"]);
    await quiet();
  }
  assert.match(rows("SELECT last_error FROM orchestration_v2_effect_outbox WHERE thread_id = 'codex' AND status = 'failed' ORDER BY rowid")[0].last_error, /uses legacy history/);
  writeFileSync(mode, "paginated");
  ok(await rewind("codex", p, 0));
  p = await rewound("codex", 1);
  await next("Stop", { thread: "codex" });
  assert.equal(readFileSync(join(codex, "a.txt"), "utf8"), "one\n");
  passed("a Codex conversation that cannot go back keeps its files too");

  // A slow filter shows that nobody waits for git but the thread itself.
  const slow = worktree("slow");
  git(repo, "config", "filter.slow.clean", "sh -c 'sleep 1.5; cat'");
  writeFileSync(join(slow, ".gitattributes"), "*.slow filter=slow\n");
  await create("slow", { projectId: "repo", branch: "slow", worktreePath: slow });
  writeFileSync(join(slow, "x.slow"), "x\n");
  ok(await send("slow", "stopped early"));
  const asked = Date.now();
  await create("other");
  ok(await send("other", "beside"));
  voice(await next("StartTurn", { thread: "other" })).say("TurnCompleted");
  assert(Date.now() - asked < 1000, `others waited ${Date.now() - asked} ms`);
  p = await read("slow");
  assert.equal(p.runs[0].status, "starting");
  ok(await thread("slow", { type: "run.interrupt", runId: p.runs[0].id }));
  p = await settled("slow", (x) => x.runs[0].status === "interrupted" && x.runs[0].checkpointId, 200);
  await quiet();
  passed("a slow snapshot holds up only its own thread, and a stopped run never reaches the provider");

  writeFileSync(join(slow, "y.slow"), "y\n");
  ok(await send("slow", "cut off"));
  const cut = await next("StartTurn", { prompt: "cut off" });
  writeFileSync(join(slow, "z.slow"), "z\n");
  voice(cut).say("TurnCompleted");
  await settled("slow", (x) => x.runs[1].status === "completed");
  await wait(100);
  assert.equal((await read("slow")).runs[1].checkpointId ?? null, null);
  await restart();
  p = await settled("slow", (x) => x.runs[1].checkpointId, 200);
  // What changed between two turns counts for the second, as in the original.
  assert.deepEqual(last(p.checkpoints).files.map((f) => f.path), ["y.slow", "z.slow"]);
  git(repo, "config", "--unset", "filter.slow.clean");
  passed("a killed server's missing snapshot is taken by the next one");
}
