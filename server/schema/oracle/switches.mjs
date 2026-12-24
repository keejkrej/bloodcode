// Goes back and forth between servers on one home, as a person who tries ours would: the older
// official release, ours, the newer official one, ours. At every switch work is left waiting: a turn
// that was cut, queued messages, an open question and a task that came due in between. The server
// that did not get its turn starts on a copy of the home, is told the same, and the answers of both
// are compared: when they come up, and after the same day's work.
// usage: node switches.mjs OUR_T3 OLD_OFFICIAL_T3 OFFICIAL_T3 WORK_DIR PORT
// PORT and the next are used, and both + 1000 for the stand-in models. Source tools/dev-env.sh first.
import { cpSync, existsSync, mkdirSync, readdirSync, realpathSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { compare, plant, Side } from "./sides.mjs";

const [ours, old, official, workDir, firstPort] = process.argv.slice(2);
mkdirSync(workDir, { recursive: true });
const work = realpathSync(resolve(workDir));
if (/\/\.t3\/userdata/.test(work) || existsSync(join(work, "0"))) throw new Error("wants a new folder");
const programs = { ours, old, official };
const make = (kind, dir, at) => new Side(programs, kind, dir, at, { continueThreadsAfterServerUpdate: false });
const MINUTE = 60_000;

const model = { instanceId: "codex", model: "gpt-6-luna" };
const task = (id, more = {}) => ({ id, title: `Task ${id}`, prompt: `Do ${id}`, enabled: true, schedule: { type: "interval", everyMs: 60 * MINUTE }, projectId: "p", workspaceStrategy: { type: "root" }, modelSelection: model, runtimeMode: "full-access", interactionMode: "default", ...more });
const threads = { talk: {}, queue: {}, asks: { interactionMode: "plan" }, tasks: {}, quiet: {} };

async function begin(s) {
  plant(s);
  await s.call("projects.mutate", { commandId: "project", projectId: "p", type: "project.create", title: "p", workspaceRoot: join(s.root, "p") });
  for (const [id, more] of Object.entries(threads)) await s.command("thread.create", id, `new-${id}`, { createdBy: "user", creationSource: "web", projectId: "p", title: id, modelSelection: model, runtimeMode: "full-access", interactionMode: "default", branch: null, worktreePath: null, ...more });
  await Promise.all(["talk", "queue", "quiet"].map((id) => s.say(id, `first-${id}`, `hello ${id}`)));
  await s.quiet();
  await s.call("scheduledTasks.upsert", task("hourly", { threadId: "tasks" }));
}
/** What a person does with what the last server left, then something new. */
async function goOn(s, day) {
  const open = s.questions();
  for (const q of open) await s.command("runtime-request.respond", "asks", `answer-${day}`, { requestId: q.id, answers: { color: "Blue" }, createdBy: "user", creationSource: "web" });
  await s.until("the question is answered", () => s.questions().length === 0);
  // Any message of the user lets the held ones go on after it.
  await Promise.all([s.say("talk", `talk-${day}`, `hello again ${day}`), s.say("queue", `queue-${day}`, `go on ${day}`)]);
  await s.command("thread.metadata.update", "quiet", `rename-${day}`, { title: `quiet ${day}` });
  await s.until("the queue is empty", () => s.runs("queue").every((r) => r !== "queued"));
  await s.until("the asking is over", () => s.runs("asks").every((r) => !["queued", "preparing", "starting", "running", "waiting"].includes(r)));
  await s.quiet();
}
/** Work in the middle of which the server stops. */
async function leave(s, day) {
  await s.say("asks", `ask-${day}`, `ASK ${day}`);
  await s.until("the question came", () => s.questions().length > 0);
  await s.say("queue", `slow-${day}`, `SLOW ${day}`);
  await s.until("a turn runs", () => s.rows("SELECT 1 FROM orchestration_v2_projection_provider_turns WHERE thread_id = 'queue' AND status = 'running'").length > 0);
  for (const n of [1, 2]) await s.say("queue", `wait-${day}-${n}`, `waiting ${day} ${n}`, { dispatchMode: { type: "queue_after_active" } });
}
/** The hourly task came due while no server ran. */
const pass = (s) => s.rows("UPDATE scheduled_tasks SET next_run_at = ? WHERE task_id = 'hourly'", new Date(Date.now() - 5 * MINUTE).toISOString());

let bad = 0;
const port = Number(firstPort);
let side = make("old", join(work, "0"), port);
await side.up();
await begin(side);
await leave(side, 0);
await side.down();
pass(side);
console.log("0: the older official release began");
const stops = [["ours", "official"], ["official", "ours"], ["ours", "official"]];
for (const [i, kinds] of stops.entries()) {
  const day = i + 1;
  const pair = kinds.map((kind, n) => make(kind, join(work, `${day}${n ? "-other" : ""}`), port + n));
  const known = side.ids();
  for (const s of pair) {
    cpSync(side.dir, s.dir, { recursive: true, filter: (f) => !/server-(owner|runtime)|\.sock$|\/log$|\/tmp\//.test(f) && (statSync(f).isFile() || statSync(f).isDirectory()) });
    // The home names its folders in full.
    s.known = known;
    // Codex notes the full path of each conversation's file: both would go on in the same one.
    const codex = join(s.root, "one");
    for (const file of [join(s.home, "userdata/statev2.sqlite"), ...readdirSync(codex).filter((f) => f.endsWith(".sqlite")).map((f) => join(codex, f))]) {
      const d = new DatabaseSync(file);
      for (const { name } of d.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND sql NOT LIKE '%VIRTUAL%' AND name NOT LIKE '%fts%' AND name NOT LIKE 'sqlite_%'").all()) {
        for (const c of d.prepare("SELECT name FROM pragma_table_info(?)").all(name).filter((c) => /json|root|path|cwd|folder/.test(c.name))) {
          d.prepare(`UPDATE "${name}" SET "${c.name}" = replace("${c.name}", ?, ?) WHERE instr("${c.name}", ?)`).run(`${side.dir}/`, `${s.dir}/`, `${side.dir}/`);
        }
      }
      d.close();
    }
  }
  const both = await Promise.all(pair.map(async (s) => {
    await s.up();
    await s.until("the late task ran", () => s.rows("SELECT run_count FROM scheduled_tasks WHERE task_id = 'hourly'")[0].run_count >= day);
    await s.quiet();
    await sleep(700);
    const came = await s.told();
    await goOn(s, day);
    await sleep(700);
    const after = await s.told();
    await leave(s, day);
    await s.down();
    return { came, after };
  }));
  const [o, u] = kinds[0] === "official" ? both : [both[1], both[0]];
  bad += compare(work, `${day}: ${kinds[0]} took over, on arrival`, o.came, u.came);
  bad += compare(work, `${day}: ${kinds[0]} took over, after the same work`, o.after, u.after);
  side = pair[0];
  pass(side);
}
process.exit(bad ? 1 : 0);
