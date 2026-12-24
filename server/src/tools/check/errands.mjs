// Work delegated to a linked machine: its result, failure, questions, cancel and follow-up, and what
// happens when either side restarts or the link ends. usage: node errands.mjs BLOODCODE [PORT] [--local]
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { comparePairs } from "./pairs.mjs";
import { check, pause, until } from "../../../../tools/test-server.mjs";

/** Both sides have the same repository, whose address leads to a folder here and to no host. */
const prepare = (place) => {
  const git = (...a) => execFileSync("git", a, { stdio: "ignore" });
  const bare = join(place.root, "origin.git");
  git("clone", "--bare", place.repo, bare);
  git("-C", place.repo, "config", `url.${bare}.insteadOf`, "https://gitlab.invalid/o/kitchen.git");
  git("-C", place.repo, "remote", "add", "origin", "https://gitlab.invalid/o/kitchen.git");
  git("-C", place.repo, "fetch", "origin");
  git("-C", place.repo, "remote", "set-head", "origin", "-a");
  return {};
};
const names = (o) => Object.keys(o ?? {}).sort();

await comparePairs("errands", "4531", async ({ name, near, keep, a, b, it, me, linked, local }) => {
  const parents = ["first", "asks", "stops", "away", "tells"];
  const agents = {};
  for (const p of parents) agents[p] = await a.agent(p);
  const target = { environmentId: it };
  const task = async (parent, id) => (await a.read(parent)).subagents.find((t) => t.id === id);
  const ended = (parent, id, ms = 25_000) => until(async () => { const t = await task(parent, id); return t?.result != null && t; }, ms);
  const brief = (t) => t && { status: t.status, result: t.result, delivery: t.completionDelivery?.state, wake: t.completionWake, stoppedThere: t.remoteChild?.stoppedThere, stopCount: t.remoteChild?.stopCount, ran: t.executedModel ?? t.model };
  const heard = (p, from = 1) => p.messages.filter((m) => m.role === "user").slice(from).map((m) => [m.text, m.notification, m.createdBy, m.creationSource]);

  keep("not linked", await agents.first.call("delegate_task", { task: "SAY x", target }));
  await linked("full-access");

  const first = async () => {
    const { call } = agents.first;
    const one = await call("delegate_task", { task: "SAY far result", title: "Errand", target });
    keep("async", { ...one, status: one.status === "starting" ? "running" : one.status });
    const there = await b.settled(one.remoteChild.threadId, (p) => p.runs.at(-1)?.status === "completed");
    // A field that is not set is null in one projection and missing in the other.
    keep("the child there", Object.fromEntries(Object.entries({ ...there.thread, id: 0, activeProviderThreadId: 0 }).filter(([k, v]) => v !== null && !k.startsWith("settled"))));
    keep("what it was asked", there.messages.map((m) => [m.role, m.text, m.linkedSender?.threadId, m.createdBy, m.creationSource]));
    keep("its record", brief(await ended("first", one.taskId)));
    keep("status", await call("task_status", { taskId: one.taskId }));
    keep("record once read", brief(await task("first", one.taskId)));
    keep("wait", await call("delegate_task", { task: "SAY soon", mode: "wait", target, role: "review" }));
    keep("a failure", await call("delegate_task", { task: "FAIL no flour", mode: "wait", target }));
    keep("too short a wait", await call("delegate_task", { task: "HOLD late", mode: "wait", timeoutMs: 1500, target }).then((r) => [r.status === "starting" ? "running" : r.status, r.workState, r.waitTimedOut, r.next]));
    b.go("late");
    const again = keep("more to do", await call("t3_thread_send", { threadId: one.remoteChild.threadId, environmentId: it, message: "SAY more" }));
    if (again.taskId) keep("more is done", brief(await ended("first", again.taskId)));
    const apart = keep("own checkout", await call("delegate_task", { task: "SAY apart", isolation: "worktree", mode: "wait", target }));
    if (apart.remoteChild) keep("checkout there", await b.read(apart.remoteChild.threadId).then(({ thread }) => [thread.worktreePath !== null, thread.branch !== null]));
    keep("driver", await call("delegate_task", { task: "SAY by claude", mode: "wait", target: { ...target, driverKind: "claudeAgent", model: "claude-haiku-5-5" } }));
    keep("no model", await call("delegate_task", { task: "x", target: { ...target, driverKind: "claudeAgent" } }));
    keep("no driver", await call("delegate_task", { task: "x", target: { ...target, driverKind: "cursor", model: "x" } }));
    keep("another driver", await call("delegate_task", { task: "x", target: { ...target, driverKind: "cursor", providerInstanceId: "codex" } }));
    keep("no such model", await call("delegate_task", { task: "x", target: { ...target, model: "nope" } }));
    keep("no such project", await call("delegate_task", { task: "x", target: { ...target, projectId: "nope" } }));
    keep("same key", (await call("delegate_task", { task: "SAY once", clientRequestId: "k", mode: "wait", target })).taskId === (await call("delegate_task", { task: "SAY once", clientRequestId: "k", mode: "wait", target })).taskId);
    const shy = await a.agent("shy", "codex", { runtimeMode: "approval-required" });
    const small = keep("narrow", await shy.call("delegate_task", { task: "SAY small", mode: "wait", target }));
    if (small.remoteChild) keep("narrow there", (await b.read(small.remoteChild.threadId)).thread.runtimeMode);
    keep("too wide", await shy.call("delegate_task", { task: "x", runtimeMode: "full-access", target }));
    // The original tells of each result by itself, into the running turn; ours tells of what came
    // together, and not of what its agent read meanwhile.
    keep("told in the end", (await a.read("first")).messages.filter((m) => m.text.startsWith("Delegated task")).flatMap((m) => m.text.split("\n\n")).filter((t) => !t.endsWith("far result")).sort());
  };
  const asks = async () => {
    const { call } = agents.asks;
    const one = await call("delegate_task", { task: "ASK Blue or red?", title: "Colour", target });
    const told = await a.settled("asks", (p) => p.messages.some((m) => m.text.includes("is blocked on a question")));
    keep("a question", heard(told));
    keep("status of a question", await call("task_status", { taskId: one.taskId }).then((s) => [s.status, s.workState, s.hasPendingQuestion]));
    const place = JSON.parse(told.messages.at(-1).text.match(/\{.*?\}/)[0]);
    const read = keep("read the question", await call("t3_pending_request", { ...place, action: "read" }));
    const question = read.questions?.[0];
    keep("answer", await call("t3_pending_request", { ...place, action: "respond", answers: { [question?.id ?? "q"]: "Blue" } }));
    keep("answered", brief(await ended("asks", one.taskId)));
    // The message about the question is answered, so it must not wake anyone any more.
    await pause(800);
    keep("what still waits", (await a.read("asks")).runs.filter((r) => r.status === "queued" && r.userMessageId.startsWith("message:remote-question")).length);
  };
  const stops = async () => {
    const { call } = agents.stops;
    const one = await call("delegate_task", { task: "HOLD never", target });
    await b.settled(one.remoteChild.threadId, (p) => p.runs.at(-1)?.status === "running");
    keep("cancel", await call("task_cancel", { taskId: one.taskId, reason: "enough" }));
    keep("cancelled", brief(await ended("stops", one.taskId)));
    keep("cancelled there", (await b.settled(one.remoteChild.threadId, (p) => p.runs.at(-1)?.status !== "running")).runs.map((r) => r.status));
    keep("cancel again", await call("task_cancel", { taskId: one.taskId }));
    keep("status of a cancelled one", await call("task_status", { taskId: one.taskId }));
    const two = await call("delegate_task", { task: "HOLD never", target });
    await b.settled(two.remoteChild.threadId, (p) => p.runs.at(-1)?.status === "running");
    // The user stops the parent, and its work there stops with it.
    await a.command("stops", "thread.stop", {});
    keep("stopped with its parent", { ...brief(await ended("stops", two.taskId)), stoppedThere: 0 });
    keep("stopped there", (await b.settled(two.remoteChild.threadId, (p) => p.runs.at(-1)?.status !== "running")).runs.map((r) => r.status));
    keep("nothing left to stop", (await until(async () => { const t = await task("stops", two.taskId); return t.remoteChild.stoppedThere === true && t; }, 10_000))?.remoteChild.stoppedThere);
  };
  const tells = async () => {
    const { call } = agents.tells;
    await call("t3_thread_launch", { projectId: "p", title: "Over there", message: "SAY hi", environmentId: it, notifyOnCompletion: true });
    keep("the end of a launch", heard(await a.settled("tells", (p) => p.messages.some((m) => m.text.includes("ended")))));
    a.go("end-tells");
    keep("told of it", (await a.settled("tells", (p) => p.runs.length === 2 && p.runs[1].status === "completed")).runs.map((r) => r.status));
  };
  if (local) { await first(); await asks(); await stops(); await tells(); }
  else await Promise.all([first(), asks(), stops(), tells()]);

  // This side restarts while work runs there.
  const held = await agents.away.call("delegate_task", { task: "HOLD back\nSAY after the restart", title: "Long", target });
  await b.settled(held.remoteChild.threadId, (p) => p.runs.at(-1)?.status === "running");
  await a.restart();
  b.go("back");
  keep("after a restart here", brief(await ended("away", held.taskId)));
  const woken = await a.settled("away", (p) => p.runs.length > 1 && p.runs.every((r) => r.status !== "running" && r.status !== "queued"));
  if (process.env.SHOW) console.log("AWAY", a.server.origin ?? "", JSON.stringify([woken.runs.map((r) => [r.id, r.status, r.userMessageId]), woken.messages.map((m) => [m.id, m.role, m.text]), woken.turnItems.map((i) => [i.type, i.summary ?? i.text ?? i.title, i.status])]));
  keep("the parent wakes", woken.runs.length > 1);

  // The other side restarts, and later the link ends.
  const parent = await a.agent("later");
  const cut = await parent.call("delegate_task", { task: "HOLD never", title: "Cut", target });
  await b.settled(cut.remoteChild.threadId, (p) => p.runs.at(-1)?.status === "running");
  // A run cut before its agent had the prompt is sent again only after a minute.
  if (!(await until(() => b.prompts().some((p) => p.thread === cut.remoteChild.threadId), 20_000))) throw new Error("no prompt came");
  await b.restart();
  keep("after a restart there", brief(await ended("later", cut.taskId, 45_000)));
  const last = await parent.call("delegate_task", { task: "HOLD never", title: "Last", target });
  await b.settled(last.remoteChild.threadId, (p) => p.runs.at(-1)?.status === "running");
  await a.rpc("peerLinks.unlink", { environmentId: it });
  // The official server notices when its wait there ends, which takes up to ten minutes.
  const gone = await ended("later", last.taskId, near === "ours" ? 8000 : 1);
  if (near === "ours") check(`${name}: a task ends with its link`, gone && gone.status === "failed" && /is not linked/.test(gone.result), JSON.stringify(brief(gone)));
  keep("task of a lost link", names(await parent.call("task_status", { taskId: last.taskId })));
}, { prepare, localCheck(got) {
  const completed = (key) => got[key]?.status === "completed";
  check("a remote result is delivered", completed("its record") && got["its record"].result?.includes("far result"));
  check("the wait and failure have distinct outcomes", completed("wait") && got["a failure"]?.status === "failed");
  check("a short wait times out", got["too short a wait"]?.[2] === true);
  check("a follow-up to completed work is recorded", completed("more is done"));
  check("a worktree belongs to the remote task", completed("own checkout") && got["checkout there"]?.every(Boolean));
  check("a different stand-in driver can take a task", completed("driver"));
  check("a retry creates just one task", got["same key"] === true);
  check("the calling agent's limits apply there", got["narrow there"] === "approval-required" && !!got["too wide"]?.failed);
  check("the child question can be answered", got["read the question"]?.questions?.length === 1 && !got.answer?.failed && completed("answered") && got["what still waits"] === 0);
  check("a cancelled child stops there", got.cancelled?.status === "cancelled" && got["cancelled there"]?.every((s) => s !== "running"));
  check("stopping the parent stops remote work", got["nothing left to stop"] === true);
  check("a remote launch wakes its caller", got["told of it"]?.join() === "completed,completed");
  check("a result survives the caller's restart", completed("after a restart here") && got["the parent wakes"] === true);
  check("a task reaches a result after the peer restarts", !!got["after a restart there"]?.result);
} });
