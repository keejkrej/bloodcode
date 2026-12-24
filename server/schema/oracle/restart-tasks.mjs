// Tasks given to other threads across a restart: who goes on, who is told of what, and that a stopped
// one stays stopped. The same on the official server and on ours, with stand-in agents.
// usage: node restart-tasks.mjs OUR_T3 OFFICIAL_T3 PORT [TERM|KILL]. PORT and the next are used.
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { openLab } from "../../src/tools/check/lab.mjs";
import { done } from "../../src/tools/check/calls.mjs";
import { pause } from "../../../tools/test-server.mjs";
import { differences } from "./sides.mjs";

const [ours, official, port, signal = "TERM"] = process.argv.slice(2);

async function run(binary, at) {
  const lab = await openLab(binary, String(at));
  try {
    const names = new Map();
    const give = async (agent, title, task, more = {}) => {
      const t = await agent.call("delegate_task", { title, task, ...more });
      names.set(t.taskId, `TASK ${title}`).set(t.childThreadId, `CHILD ${title}`);
      return t;
    };
    const works = (t) => lab.settled(t.childThreadId, (p) => p.runs[0]?.status === "running");
    // At work itself; at rest, with a task that is not over; stopped with its task; and interrupted, which leaves its task running.
    const [boss, resting, halted, cut] = await Promise.all(["boss", "resting", "halted", "cut"].map((id) => lab.agent(id)));
    const given = [await give(boss, "Long", "HOLD long\nSAY long done"), await give(boss, "Curious", "ASK Sugar?"), await give(boss, "Quick", "SAY quick done")];
    given.push(await give(resting, "Slow", "HOLD slow\nSAY slow done"), await give(halted, "Dropped", "HOLD dropped"), await give(cut, "Kept", "HOLD kept"));
    await lab.settled(given[2].childThreadId, done);
    await lab.settled(given[1].childThreadId, (p) => p.runtimeRequests.some((r) => r.status === "pending"));
    for (const n of [0, 3, 4, 5]) await works(given[n]);
    // One that the parent's turn waits for.
    const waited = boss.call("delegate_task", { title: "Awaited", task: "HOLD awaited", mode: "wait", timeoutMs: 60_000 }).catch(() => {});
    for (let i = 0; i < 100 && given.length < 7; i++, await pause(100)) {
      const found = (await lab.read("boss")).subagents.find((s) => s.title === "Awaited");
      if (!found?.childThreadId) continue;
      names.set(found.id, "TASK Awaited").set(found.childThreadId, "CHILD Awaited");
      given.push({ taskId: found.id, childThreadId: found.childThreadId });
    }
    await works(given[6]);
    lab.go("end-resting");
    await lab.settled("resting", done);
    await lab.command("halted", "thread.stop");
    await lab.command("cut", "run.interrupt", { runId: (await lab.read("cut")).runs[0].id });
    // A stop the agent has not confirmed when the server is killed ends as a cut run, on both servers.
    for (const id of ["halted", "cut", given[4].childThreadId]) await lab.settled(id, done);
    await lab.restart(signal);
    void waited;
    const every = ["boss", "resting", "halted", "cut", ...given.map((t) => t.childThreadId)];
    // The agents answer what goes on with "done". Then nothing may be left.
    const rows = (sql) => { const d = new DatabaseSync(join(lab.home, "userdata/statev2.sqlite"), { timeout: 5000 }); try { return d.prepare(sql).all(); } finally { d.close(); } };
    let still = 0;
    for (let i = 0; i < 150 && still < 8; i++, await pause(200)) {
      const busy = rows("SELECT 1 FROM orchestration_v2_projection_runs WHERE status IN ('queued', 'preparing', 'starting', 'running', 'waiting') UNION ALL SELECT 1 FROM orchestration_v2_effect_outbox WHERE status IN ('pending', 'running')").length;
      still = busy ? 0 : still + 1;
    }
    const plain = (value) => {
      let text = JSON.stringify(value);
      for (const [id, name] of [...names].sort((a, b) => b[0].length - a[0].length)) text = text.replaceAll(id, name).replaceAll(encodeURIComponent(id), name);
      return JSON.parse(text.replace(/ordinal(%3A|:)\d+/g, "ordinal N").replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "ID"));
    };
    const out = {};
    for (const id of every) {
      const p = await lab.read(id);
      // How many results one message brings depends on who was faster, so each is compared by itself.
      const wakes = new Set(p.messages.filter((m) => m.delegatedCompletion).map((m) => m.id));
      out[names.get(id) ?? id] = plain({
        runs: p.runs.filter((r) => !wakes.has(r.userMessageId)).map((r) => [r.status, p.runs.find((o) => o.id === r.restartContinuationOfRunId)?.ordinal ?? null, Boolean(r.delegatedTaskId)]),
        tasks: Object.fromEntries(p.subagents.map((s) => [names.get(s.id), { status: s.status, result: s.result, wake: s.completionWake ?? null, told: s.completionDelivery?.state ?? null }]).sort()),
        questions: p.runtimeRequests.map((r) => [r.kind, r.status, r.responseCapability?.type]),
        messages: p.messages.filter((m) => m.role === "user" && !wakes.has(m.id)).map((m) => [m.createdBy, m.creationSource, m.notification?.summary ?? null, m.text]),
        results: p.messages.filter((m) => wakes.has(m.id)).flatMap((m) => m.text.split(/\n\n(?=Delegated task )/)).map((t) => t.replace(/\(…\w+\)/, "")).sort(),
      });
    }
    const given_out = lab.prompts().map((p) => `${names.get(p.thread) ?? p.thread}: ${p.prompt}`);
    const wake = /^(.*): Delegated tasks? finished\. .*?(\[.*\]|\{.*\})$/;
    // Known: the original adds a task's question to the parent's running turn, where a restart loses
    // it. Ours waits for the turn to end, so it arrives after the restart.
    out.prompts = plain(given_out.filter((p) => !wake.test(p) && !/ is blocked on a question/.test(p))).sort();
    out.woken = plain(given_out.flatMap((p) => { const m = wake.exec(p); return m ? [...m[2].matchAll(/"(node:[^"]+)"/g)].map((t) => `${m[1]}: ${names.get(t[1])}`) : []; })).sort();
    return out;
  } finally { await lab.stop(); }
}

const [a, b] = await Promise.all([run(official, Number(port)), run(ours, Number(port) + 1)]);
const found = differences(a, b);
for (const [path, theirs, mine] of found) console.log(`${path}\n  official ${JSON.stringify(theirs)?.slice(0, 700)}\n  ours     ${JSON.stringify(mine)?.slice(0, 700)}`);
console.log(`${signal}: ${Object.keys(a).length} things, ${found.length} differences; ${b.boss.runs.length} runs of the parent`);
process.exit(found.length ? 1 : 0);
