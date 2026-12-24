// What `t3_thread_wait` says while a turn that a restart cut is to go on: at once, or a minute later
// when no agent takes the prompt. The official server and ours are asked the same.
// usage: node waits.mjs T3 [PORT]        ours on PORT (4651), the official server on the next. 90 s.
import { rmSync } from "node:fs";
import { join } from "node:path";
import { openLab, official } from "./lab.mjs";
import { check, finish, pause, until } from "../../../../tools/test-server.mjs";

const [binary, given = "4651"] = process.argv.slice(2);

async function ask(t3, port) {
  const lab = await openLab(t3, port);
  const got = {};
  try {
    for (const name of ["cut", "late"]) {
      await lab.create(name, "codex");
      await lab.say(name, `HOLD ${name}`);
      // A turn is only cut when the agent had taken its prompt.
      if (!(await until(() => lab.prompts().some((p) => p.thread === name), 20_000))) throw new Error("no prompt came");
      await pause(500);
    }
    const run = async (name) => (await lab.read(name)).runs[0].id;
    const [cut, late] = [await run("cut"), await run("late")];
    lab.go("refuse");
    await lab.restart();
    const asker = await lab.agent("asker", "claude");
    await lab.settled("late", (p) => p.runs.at(-1)?.status === "failed");
    const wait = async (threadId, runId, more = {}) => {
      const said = await asker.call("t3_thread_wait", { threadId, runId, timeoutMs: 1500, ...more });
      return [said.timedOut, said.status, said.resultRun?.status, said.runId !== runId];
    };
    got["before the next try"] = await wait("late", late);
    got["before the next try, with its work"] = await wait("late", late, { untilDelegatedWorkSettled: true });
    got["without a run"] = await wait("late", undefined);
    rmSync(join(lab.work, "go", "refuse"));
    const over = (name) => until(async () => (await lab.read(name)).runs.at(-1).status === "completed", 75_000);
    const waited = (async () => { for (let i = 0; ; i++) { const said = await wait("late", late, { timeoutMs: 20_000, untilDelegatedWorkSettled: true }); if (said[0] !== true || i > 3) return said; } })();
    got["both went on"] = await Promise.all([over("cut"), over("late")]).then((all) => all.map(Boolean));
    got["the wait ends with it"] = await waited;
    got["a run that went on"] = await wait("cut", cut);
    got["runs"] = (await lab.read("late")).runs.map((r) => [r.status, r.restartContinuationOfRunId !== undefined]);
  } catch (error) { check(`${t3} ran to its end`, false, `${error.stack}\n${lab.log().slice(-900)}`); }
  if (process.env.SHOW) { const p = await lab.read("late"); console.log(t3, JSON.stringify([p.providerTurns, p.turnItems.filter((i) => i.type === "error"), p.runs.at(-1)], null, 1)); }
  await lab.stop();
  return [got, lab.root];
}

const [[ours, mine], [theirs, root]] = await Promise.all([ask(binary, given), ask(official, String(Number(given) + 1))]);
for (const key of new Set([...Object.keys(ours), ...Object.keys(theirs)])) check(key, JSON.stringify(ours[key]) === JSON.stringify(theirs[key]), `ours ${JSON.stringify(ours[key])}, theirs ${JSON.stringify(theirs[key])}`);
if (process.env.SHOW) console.log(theirs);
rmSync(mine, { recursive: true, force: true });
finish(root);
