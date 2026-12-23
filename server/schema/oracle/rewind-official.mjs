// Compares checkpoints, turn diffs and rewinds with the official server on the same repository.
// usage: node rewind-official.mjs record  ORIGIN TOKEN_FILE WORK_DIR   three short turns (real ones on a server); this script edits the files
//        node rewind-official.mjs answers ORIGIN TOKEN_FILE WORK_DIR OUT_FILE   every turn diff
//        node rewind-official.mjs rewind  ORIGIN TOKEN_FILE WORK_DIR OUT_FILE STEP   STEP: refused | files | start
// ORIGIN is a server, or engine:BINARY:DB_FILE for ours.
import { execFileSync } from "node:child_process";
import { chmodSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { bearer, connect } from "./client.mjs";

const [mode, origin, tokenFile, work, out, step] = process.argv.slice(2);
mkdirSync(work, { recursive: true });
const home = realpathSync(work);
const [repo, tree] = [join(home, "repo"), join(home, "tree")];
const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", ...args], { cwd, encoding: "utf8" });
const client = await connect(origin, await bearer(origin, tokenFile, process.env.PAIRING));
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const ok = (exit) => {
  if (exit._tag !== "Success") throw new Error(JSON.stringify(exit));
  return exit.value;
};
const dispatch = (threadId, commandId, command) => client.call("orchestration.dispatchCommand", { commandId, threadId, ...command });
const read = async (threadId) => ok(await client.call("orchestration.getThreadProjection", { threadId }));
const at = (name) => join(tree, name);
const bytes = (n, shift) => Buffer.from(Array.from({ length: n }, (_, i) => (i * 7 + shift) % 256));
const PDF = (word) => `%PDF-1.4\n1 0 obj\n${word}\nendobj\n`;

const edits = [
  () => {
    writeFileSync(at("a.txt"), "one\ntwo\n");
    mkdirSync(at("dir"), { recursive: true });
    writeFileSync(at("dir/ü new.txt"), "new\n");
    writeFileSync(at("paper.pdf"), PDF("first"));
    writeFileSync(at("pic.png"), bytes(400, 1));
    writeFileSync(at("ignored"), "mine\n");
    symlinkSync("a.txt", at("link.png"));
  },
  () => {
    rmSync(at("gone.txt"));
    writeFileSync(at("a.txt"), "one\ntwo\n  three\n");
    renameSync(at("moved.txt"), at("dir/Moved.txt"));
    writeFileSync(at("paper.pdf"), PDF("second"));
    writeFileSync(at("pic.png"), bytes(400, 2));
    chmodSync(at("run.sh"), 0o755);
    git(tree, "add", "a.txt");
  },
  () => {
    writeFileSync(at("a.txt"), "one\ntwo\n      three\n");
    writeFileSync(at("no-newline"), "x");
    git(tree, "add", ".");
    git(tree, "commit", "-qm", "the agent's own commit");
  },
];

if (mode === "record") {
  // With our engine alone, this answers as the provider once the files are edited.
  let edited = false;
  client.onProvider?.(async (c) => {
    if (c._tag !== "StartTurn") return;
    const say = (kind, more = {}) => client.event({ thread: c.thread, run: c.run, kind, ...more });
    say("SessionStarted", { id: "native" });
    say("TextDelta", { item: c.run, text: "ok" });
    while (!edited) await wait(20);
    say("Item", { item: c.run, type: "assistant_message", status: "completed", data: { text: "ok" } });
    say("TurnMark", { id: `mark-${c.run}` });
    say("TurnCompleted");
  });
  mkdirSync(repo, { recursive: true });
  git(repo, "init", "-q", "-b", "main");
  for (const [name, text] of [["a.txt", "one\n"], ["gone.txt", "bye\n"], ["moved.txt", "a\nb\nc\nd\ne\nf\n"], ["run.sh", "echo\n"], [".gitignore", "ignored\n"]]) writeFileSync(join(repo, name), text);
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "first");
  git(repo, "worktree", "add", "-q", "-b", "side", tree);
  ok(await client.call("projects.mutate", { commandId: "r-project", projectId: "r", type: "project.create", title: "R", workspaceRoot: repo }));
  const create = (id, more) => dispatch(id, `create-${id}`, { type: "thread.create", createdBy: "user", creationSource: "web", projectId: "r", title: id, modelSelection: { instanceId: "claudeAgent", model: "claude-haiku-5-5" }, runtimeMode: "approval-required", interactionMode: "default", branch: null, worktreePath: null, ...more });
  ok(await create("own", { branch: "side", worktreePath: tree }));
  for (const [i, edit] of edits.slice(0, Number(process.env.TURNS ?? 3)).entries()) {
    ok(await dispatch("own", `say-${i}`, { type: "message.dispatch", messageId: `m-${i}`, text: "Reply with the single word ok. Use no tools.", attachments: [], createdBy: "user", creationSource: "web", dispatchMode: { type: "start_immediately" } }));
    edited = false;
    for (let tries = 0; ; tries++) {
      const p = await read("own");
      const run = p.runs.at(-1);
      for (const r of p.runtimeRequests.filter((r) => r.status === "pending"))
        await dispatch("own", `no-${r.id}`, { type: "runtime-request.respond", requestId: r.id, decision: "decline" });
      // The snapshot before the run is there once the run is running.
      if (!edited && ["running", "completed"].includes(run.status)) {
        if (run.status === "completed") throw new Error("too late to edit");
        edit();
        edited = true;
      }
      if (run.ordinal === i + 1 && run.checkpointId) break;
      if (tries > 1200) throw new Error(`turn ${i + 1} is ${run.status}`);
      await wait(50);
    }
    console.log("turn", i + 1);
  }
  // Later commands need these; they never run anything.
  ok(await create("guest", { branch: "side", worktreePath: tree }));
}

if (mode === "answers") {
  const answers = [];
  const ask = async (tag, input) => answers.push({ tag, input, exit: await client.call(tag, input) });
  for (const threadId of ["own", "guest", "nobody"])
    for (const ignoreWhitespace of [undefined, true, false])
      for (const [from, to] of threadId === "own" ? [[0, 0], [0, 1], [0, 2], [0, 3], [1, 2], [1, 3], [2, 3], [3, 3], [0, 4], [4, 5]] : [[0, 1], [1, 1]])
        await ask("orchestration.getTurnDiff", { threadId, fromTurnCount: from, toTurnCount: to, ignoreWhitespace });
  for (const toTurnCount of [0, 1, 3, 4]) await ask("orchestration.getFullThreadDiff", { threadId: "own", toTurnCount });
  writeFileSync(out, answers.map((a) => JSON.stringify(a)).join("\n") + "\n");
}

/** The folder, what is staged and every ref, without the refs' commit ids: those contain the time. */
const state = () => ({
  files: Object.fromEntries(readdirSync(tree, { recursive: true }).filter((f) => !/^\.git(\/|$)/.test(f)).sort().map((f) => {
    const s = lstatSync(at(f));
    return [f, s.isSymbolicLink() ? `-> ${readlinkSync(at(f))}` : s.isDirectory() ? "folder" : `${s.mode.toString(8)} ${createHash("sha256").update(readFileSync(at(f))).digest("hex").slice(0, 16)}`];
  })),
  head: git(tree, "rev-parse", "HEAD"),
  status: git(tree, "status", "--porcelain=v2", "--branch"),
  staged: git(tree, "diff", "--cached"),
  refs: git(tree, "for-each-ref", "--format=%(refname) %(tree)"),
});

if (mode === "rewind") {
  const before = state();
  const p = await read("own");
  const target = (n) => p.checkpoints.find((c) => c.ordinalWithinScope === n);
  const back = (id, c, more = {}) => dispatch("own", id, { type: "checkpoint.rollback", checkpointId: c.id, scopeId: c.scopeId, ...more });
  const exits = [];
  if (step === "refused") {
    exits.push(await back("back-shared", target(1)));
    exits.push(await back("back-none", { id: "none", scopeId: "none" }));
    exits.push(await back("back-scope", { id: target(1).id, scopeId: "none" }));
    await wait(1500);
  } else {
    ok(await dispatch("guest", "bye", { type: "thread.delete" }));
    exits.push(await back(`back-${step}`, target(step === "files" ? 1 : 0), step === "files" ? {} : { restoreFiles: false }));
    for (let i = 0; i < 100; i++) {
      const now = await read("own");
      if (now.thread.rollbackFailure || now.runs.at(-1)?.status === "rolled_back") break;
      await wait(100);
    }
    await wait(1500);
  }
  const strip = (t) => JSON.parse(JSON.stringify(t));
  writeFileSync(out, JSON.stringify({ exits, before, after: strip(state()), projection: await read("own") }, null, 1));
}
await client.close();
process.exit(0);
