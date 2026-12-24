// Takes delegated work from the task to its result with stand-in agents, also across a restart of
// the server. usage: node work.mjs T3 [PORT]
import { openLab } from "./lab.mjs";
import { done } from "./calls.mjs";
import { mcp } from "./mcp.mjs";
import { check, finish, pause, until } from "../../../../tools/test-server.mjs";

const [binary, port = "4441"] = process.argv.slice(2);
if (!binary) throw new Error("usage: node work.mjs T3 [PORT]");
const lab = await openLab(binary, port);
const texts = (p) => p.messages.map((m) => m.text);
/** What a thread's agent was told by the server, since clients only get the rows about it. */
const told = (id, what) => lab.prompts().filter((p) => p.thread === id && !p.prompt.startsWith("HOLD") && p.prompt.includes(what));
/** How a thread's agent was told that a task is over: Claude gets the result, Codex where to read it. */
const brought = (id, task) => told(id, "Delegated task").filter((p) => !p.prompt.includes(" question") && (p.prompt.includes(task.taskId) || p.prompt.includes(`in child thread ${task.childThreadId}`)));
/** The tools of an agent whose turn goes on until `go(hold)`. */
const again = async (id, hold) => {
  const before = (await lab.read(id)).runs.length;
  await lab.say(id, `HOLD ${hold}`);
  await lab.settled(id, (p) => p.runs.length > before && p.runs.at(-1).status === "running");
  return mcp((await lab.given(id)).servers["t3-code"]);
};

async function questionAndAnswer(kind, childKind) {
  const id = `asker-${kind}`;
  const parent = await lab.agent(id, kind);
  const task = await parent.call("delegate_task", { title: "Paint", task: "ASK Blue or red?", target: { providerInstanceId: lab.models[childKind].instanceId, model: lab.models[childKind].model } });
  check(`${kind}: a ${childKind} child starts`, ["starting", "running"].includes(task.status) && task.childThreadId && task.next, JSON.stringify(task).slice(0, 300));
  await lab.settled(task.childThreadId, (p) => p.runtimeRequests.some((r) => r.status === "pending"));
  lab.go(`end-${id}`);
  await lab.settled(id, (p) => told(id, "blocked on a question").length === 1 && done(p));
  check(`${kind}: the child's question wakes its parent`, told(id, task.taskId).length === 1);
  const agent = await again(id, `answer-${kind}`);
  check(`${kind}: the task says that it asks`, (await agent.call("task_status", { taskId: task.taskId })).hasPendingQuestion === true);
  const [requestId] = (await agent.call("t3_pending_request", { action: "list", threadId: task.childThreadId })).requestIds;
  const { questions } = await agent.call("t3_pending_request", { action: "read", threadId: task.childThreadId, requestId });
  const answered = await agent.call("t3_pending_request", { action: "respond", threadId: task.childThreadId, requestId, answers: { [questions[0].id]: "Blue" } });
  check(`${kind}: the parent answers`, answered.sequence > 0, JSON.stringify(answered).slice(0, 300));
  const child = await lab.settled(task.childThreadId, done);
  check(`${kind}: the child reads the answer`, texts(child).some((t) => /answered: .*Blue/.test(t)), JSON.stringify(texts(child)));
  check(`${kind}: the answer names who gave it`, child.turnItems.some((i) => i.type === "user_input_request" && i.answeredBy?.threadId === id));
  lab.go(`answer-${kind}`);
  await lab.settled(id, (p) => brought(id, task).length === 1 && done(p));
  const later = mcp((await lab.given(id)).servers["t3-code"]);
  const result = kind === "codex" ? JSON.stringify(await (await again(id, `read-${kind}`)).call("task_status", { taskId: task.taskId })) : brought(id, task)[0].prompt;
  lab.go(`read-${kind}`);
  check(`${kind}: the result comes back once`, result.includes("Blue"), result.slice(0, 300));
  check(`${kind}: a finished parent may still look`, (await later.call("t3_thread_read", { threadId: task.childThreadId })).thread?.status === "completed");
}

async function restart() {
  const parent = await lab.agent("boss", "codex");
  const works = await parent.call("delegate_task", { title: "Long", task: "HOLD long\nSAY long done" });
  const asks = await parent.call("delegate_task", { title: "Curious", task: "ASK Sugar?" });
  const over = await parent.call("delegate_task", { title: "Quick", task: "SAY quick done" });
  await lab.settled(over.childThreadId, done);
  await lab.settled(works.childThreadId, (p) => p.runs[0]?.status === "running");
  await lab.settled(asks.childThreadId, (p) => p.runtimeRequests.some((r) => r.status === "pending"));
  return { works, asks, over, old: parent };
}

async function afterRestart({ works, asks, over, old }) {
  lab.go("end-boss");
  lab.go("long");
  const boss = await lab.settled("boss", (p) => brought("boss", over).length > 0 && [works, over].every((t) => p.subagents.find((s) => s.id === t.taskId).status !== "running") && done(p), 25000);
  check("a result from before the restart arrives once", brought("boss", over).length === 1, JSON.stringify(told("boss", "")));
  const kept = (p, t) => p.subagents.find((s) => s.id === t.taskId).status;
  check("the running task went on and came to its end", kept(boss, works) === "completed" && brought("boss", works).length === 1, `${kept(boss, works)} ${JSON.stringify(told("boss", ""))}`);
  check("the asking task still waits for its answer", kept(boss, asks) === "running" && brought("boss", asks).length === 0, kept(boss, asks));
  check("a credential from before the restart is worth nothing", (await old.raw({ jsonrpc: "2.0", id: 1, method: "ping" })).status === 401);
  const agent = await again("boss", "boss-2");
  const seen = await agent.call("task_status", { taskId: works.taskId });
  check("the parent knows its tasks after the restart", seen.workState === "result_available", JSON.stringify(seen).slice(0, 300));
  const next = await agent.call("delegate_task", { task: "SAY after", mode: "wait" });
  check("and gives out new ones", next.summary === "after" && next.status === "completed", JSON.stringify(next).slice(0, 300));
  const [requestId] = (await agent.call("t3_pending_request", { action: "list", threadId: asks.childThreadId })).requestIds;
  const { questions } = await agent.call("t3_pending_request", { action: "read", threadId: asks.childThreadId, requestId });
  await agent.call("t3_pending_request", { action: "respond", threadId: asks.childThreadId, requestId, answers: { [questions[0].id]: "Two" } });
  lab.go("boss-2");
  const at_last = await lab.settled("boss", (p) => brought("boss", asks).length === 1 && done(p));
  check("the answer after the restart ends the asking task", kept(at_last, asks) === "completed", kept(at_last, asks));
}

async function stopping() {
  const parent = await lab.agent("stopper", "claude");
  const one = await parent.call("delegate_task", { task: "HOLD never" });
  await lab.settled(one.childThreadId, (p) => p.runs[0]?.status === "running");
  const cancel = await parent.call("task_cancel", { taskId: one.taskId, reason: "not needed" });
  check("a task can be cancelled", cancel.status === "cancel_requested", JSON.stringify(cancel));
  const ended = await lab.settled(one.childThreadId, done);
  check("its child stops", ended.runs[0].status === "interrupted");
  check("and the parent sees it", ["interrupted", "cancelled"].includes((await parent.call("task_status", { taskId: one.taskId })).status));
  const slow = await parent.call("delegate_task", { task: "HOLD slow\nSAY slow done", mode: "wait", timeoutMs: 300 });
  check("a wait that runs out says so", slow.waitTimedOut === true && ["starting", "running"].includes(slow.status) && !!slow.next, JSON.stringify(slow).slice(0, 300));
  const tree = await parent.call("delegate_task", { task: `CALL delegate_task {"task":"HOLD never"}\nHOLD never` });
  const [below] = (await lab.settled(tree.childThreadId, (p) => p.subagents.length === 1)).subagents;
  await lab.settled(below.childThreadId, (p) => p.runs[0]?.status === "running");
  await lab.command("stopper", "run.interrupt", { runId: (await lab.read("stopper")).runs[0].id, holdQueue: true });
  for (const [name, id] of [["child", tree.childThreadId], ["grandchild", below.childThreadId], ["other child", slow.childThreadId]]) check(`stopping a parent stops its ${name}`, (await lab.settled(id, done)).runs[0].status === "interrupted");
  await pause(500);
  check("and wakes nobody", told("stopper", "Delegated").length === 0);
}

async function later() {
  const agent = await lab.agent("later", "codex");
  const launched = await agent.call("t3_thread_launch", { title: "Errand", message: "HOLD errand\nSAY errand done", notifyOnCompletion: true });
  check("a launch is a thread of its own", launched.runId && (await lab.read(launched.threadId)).thread.lineage.relationshipToParent === null, JSON.stringify(launched));
  check("an agent settles itself later", (await agent.call("t3_thread_organize", { action: "settle" })).settlesWhenTurnEnds === true);
  check("not at once", (await lab.read("later")).thread.settledOverride !== "settled");
  lab.go("end-later");
  await lab.settled("later", (p) => p.thread.settledOverride === "settled" && done(p));
  check("but once its turn has ended", true);
  lab.go("errand");
  await lab.settled("later", (p) => told("later", "The thread you launched").length === 1 && done(p));
  check("the end of a launch is told once", told("later", "ended: completed").length === 1);
}

try {
  for (const part of await Promise.allSettled([questionAndAnswer("codex", "claude"), questionAndAnswer("claude", "codex"), stopping(), later()])) {
    if (part.status === "rejected") check("this part ran to its end", false, part.reason.stack);
  }
  const before = await restart();
  await lab.restart();
  await afterRestart(before);
} catch (error) {
  check("the check ran to its end", false, `${error.stack}\n${lab.log().slice(-1500)}`);
}
await lab.stop();
finish(lab.root);
