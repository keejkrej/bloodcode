// Force stop on the official server and on ours: a turn that is well, one whose agent has stopped
// reacting (its process is suspended), a thread at rest, a turn that is not the newest any more.
// usage: node force-stop.mjs OUR_T3 OFFICIAL_T3 WORK_DIR PORT. PORT and the next are used, and both + 1000.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { compare, plant, Side } from "./sides.mjs";

const [ours, official, workDir, firstPort] = process.argv.slice(2);
mkdirSync(workDir, { recursive: true });
const work = realpathSync(resolve(workDir));
if (/\/\.t3\/userdata/.test(work) || existsSync(join(work, "ours"))) throw new Error("wants a new folder");
const model = { instanceId: "codex", model: "gpt-6-luna" };
const threads = ["well", "deaf", "rests", "newer"];

/** The Codex processes below a server of this run. */
function agents(s) {
  const all = execFileSync("ps", ["-axo", "pid=,ppid=,command="], { encoding: "utf8", maxBuffer: 1 << 26 }).split("\n").map((l) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l)).filter(Boolean);
  const below = new Set([String(s.child.pid)]);
  for (let grew = true; grew; ) { grew = false; for (const [, pid, parent] of all) if (below.has(parent) && !below.has(pid)) grew = Boolean(below.add(pid)); }
  return all.filter(([, pid, , command]) => below.has(pid) && /codex.*app-server/.test(command)).map(([, pid]) => Number(pid));
}

async function run(s) {
  const last = (id) => s.rows("SELECT run_id, status FROM orchestration_v2_projection_runs WHERE thread_id = ? AND status <> 'queued' ORDER BY ordinal DESC LIMIT 1", id)[0];
  const force = async (threadId, runId) => {
    const began = Date.now();
    const exit = await s.client.call("orchestration.forceStopThread", { threadId, ...(runId ? { runId } : {}) });
    return { quick: Date.now() - began < 9000, answer: exit.value ?? JSON.parse(JSON.stringify(exit.cause ?? exit).replace(/"(stack|cause)":("(?:[^"\\]|\\.)*"|\{[^{}]*\})/g, '"$1":"…"')) };
  };
  const slow = async (id, name) => {
    await s.say(id, name, `SLOW ${name}`);
    await s.until(`${name} runs`, () => s.model.asked.some((a) => a.kind === "turn" && a.talk.at(-1).includes(`SLOW ${name}`)));
  };
  const out = {};
  plant(s);
  await s.call("projects.mutate", { commandId: "project-p", projectId: "p", type: "project.create", title: "p", workspaceRoot: join(s.root, "p") });
  for (const id of threads) await s.command("thread.create", id, `new-${id}`, { createdBy: "user", creationSource: "web", projectId: "p", title: id, modelSelection: model, runtimeMode: "full-access", interactionMode: "default", branch: null, worktreePath: null });
  s.model.long = 40_000;
  const unknown = await force("nowhere");
  out.unknown = unknown.answer[0]?.error?._tag ?? unknown;
  out.untouched = await force("newer");
  await s.say("rests", "first-rests", "hello rests");
  await s.until("it rests", () => s.runs("rests")[0] === "completed");
  await sleep(500);
  out.rests = await force("rests", last("rests").run_id);
  // One that is well, with a message that waits.
  await slow("well", "one");
  await s.say("well", "next-well", "then this", { dispatchMode: { type: "queue_after_active" } });
  out.well = await force("well");
  await s.until("what waited has run", () => s.runs("well").join() === "interrupted,completed");
  // One that does not hear Stop.
  await slow("deaf", "two");
  const pids = agents(s);
  for (const pid of pids) process.kill(pid, "SIGSTOP");
  await s.say("deaf", "next-deaf", "waits for the user", { dispatchMode: { type: "queue_after_active" } });
  const heard = last("deaf").run_id;
  await s.command("run.interrupt", "deaf", "stop-deaf", { runId: heard, holdQueue: true });
  await sleep(1500);
  out.ignored = last("deaf").status;
  out.deaf = await force("deaf", heard);
  out.over = s.runs("deaf");
  await sleep(1500);
  out.gone = pids.length > 0 && pids.every((pid) => { try { process.kill(pid, 0); return false; } catch { return true; } });
  if (!out.gone) for (const pid of pids) try { process.kill(pid, "SIGKILL"); } catch { /* It is gone. */ }
  await s.say("deaf", "again-deaf", "hello again");
  await s.until("it works again", () => s.runs("deaf").includes("completed"));
  // The user saw the first turn hang; a second one runs by now.
  await s.say("newer", "first-newer", "hello newer");
  await s.until("the first is over", () => s.runs("newer")[0] === "completed");
  const old = last("newer").run_id;
  await slow("newer", "three");
  out.newer = await force("newer", old);
  out.untouchedTurn = s.runs("newer");
  await force("newer");
  for (const id of threads) {
    const runs = s.rows("SELECT run_id, payload_json FROM orchestration_v2_projection_runs WHERE thread_id = ? ORDER BY ordinal", id).map((r) => JSON.parse(r.payload_json));
    out[`thread ${id}`] = {
      runs: runs.map((r) => [r.status, r.queueHeld ?? null]),
      items: s.rows("SELECT payload_json FROM orchestration_v2_projection_turn_items WHERE thread_id = ? AND type <> 'reasoning' ORDER BY ordinal", id).map((r) => JSON.parse(r.payload_json))
        .map((i) => [runs.find((r) => r.id === i.runId)?.ordinal ?? null, i.type, i.status, i.title, i.text ?? i.message ?? null]),
    };
  }
  return s.plain(out);
}

const programs = { ours: resolve(ours), official: resolve(official) };
const sides = [new Side(programs, "official", join(work, "official"), Number(firstPort)), new Side(programs, "ours", join(work, "ours"), Number(firstPort) + 1)];
for (const s of sides) await s.up();
const ends = await Promise.allSettled(sides.map(run));
for (const s of sides) await s.down();
for (const e of ends) if (e.status === "rejected") throw e.reason;
// The models still count down the answers that nobody waits for.
process.exit(compare(work, "force stop", ends[0].value, ends[1].value) ? 1 : 0);
