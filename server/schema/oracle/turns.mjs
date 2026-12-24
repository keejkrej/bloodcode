// Runs whole turns through our engine with a scripted provider and checks what clients see.
// usage: node turns.mjs BINARY DB_FILE WORK_DIR [rewinds|carries]    (DB_FILE: a T3 database without threads)
// With `rewinds` or `carries` it runs the checks of that file instead.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { connect } from "./client.mjs";
import { reviewedQueue } from "./reviewed-queue.mjs";
import { carries } from "./carries.mjs";
import { rewinds } from "./rewinds.mjs";

const [binary, file, work, part] = process.argv.slice(2);
const origin = `engine:${binary}:${file}`;
let client;
let commands = [];
const wake = new Set();
const start = async () => {
  client = await connect(origin, "");
  client.onProvider((c) => (commands.push(c), wake.forEach((f) => f())));
};
/** The next provider command, which must be of this kind. */
const next = async (tag, fields = {}) => {
  const end = Date.now() + 8000;
  while (commands.length === 0) {
    assert(Date.now() < end, `no ${tag} for the provider`);
    await new Promise((resolve) => (wake.add(resolve), setTimeout(resolve, 200)));
    wake.clear();
  }
  const c = commands.shift();
  assert.equal(c._tag, tag);
  for (const [k, v] of Object.entries(fields)) assert.deepEqual(c[k], v, `${tag}.${k}`);
  return c;
};
const quiet = async () => {
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.deepEqual(commands, []);
};
const ok = (exit) => {
  assert.equal(exit._tag, "Success", JSON.stringify(exit));
  return exit.value;
};
const refused = (exit, words) => {
  assert.equal(exit._tag, "Failure");
  assert.match(JSON.stringify(exit), words);
};
let step = 0;
const thread = (id, command) => client.call("orchestration.dispatchCommand", { commandId: `t-${++step}`, threadId: id, ...command });
const model = { instanceId: "claudeAgent", model: "claude-haiku-5-5" };
const send = (id, text, more = {}) =>
  thread(id, { type: "message.dispatch", messageId: `m-${step + 1}`, text, attachments: [], createdBy: "user", creationSource: "web", dispatchMode: { type: "start_immediately" }, ...more });
const read = async (id) => ok(await client.call("orchestration.getThreadProjection", { threadId: id }));
const resume = async (id) => thread(id, { type: "queue.resume", ...await reviewedQueue(client, id) });
const create = async (id, more = {}) =>
  ok(await thread(id, { type: "thread.create", createdBy: "user", creationSource: "web", projectId: "turns", title: id, modelSelection: model, runtimeMode: "approval-required", interactionMode: "default", branch: null, worktreePath: null, ...more }));
/** Speaks for the provider about one run. */
const voice = (c) => {
  const say = (kind, more = {}) => client.event({ thread: c.thread, run: c.run, kind, ...more });
  return {
    say,
    started: (id = `native-${c.thread}`) => say("SessionStarted", { id }),
    text: (item, ...parts) => parts.forEach((text) => say("TextDelta", { item, text })),
    message: (item, text) => say("Item", { item, type: "assistant_message", status: "completed", data: { text } }),
    item: (item, type, status, data, title = "") => say("Item", { item, type, status, title, data }),
  };
};
const settled = async (id, check, tries = 50) => {
  for (let i = 0; ; i++) {
    const p = await read(id);
    if (check(p)) return p;
    assert(i < tries, `the thread did not settle: ${JSON.stringify(p.runs.map((r) => [r.id, r.status, r.queueHeld]))}`);
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
};
const statuses = (p) => p.runs.map((r) => r.status);
const last = (list) => list[list.length - 1];
/** Nothing of an ended run may still look busy. */
const calm = async (before) => {
  const id = before.thread.id;
  const p = await settled(id, (x) => x.runs.every((r) => !["completed", "failed", "interrupted"].includes(r.status) || r.checkpointId));
  const busy = (r) => ["pending", "running", "waiting", "starting", "preparing"].includes(r.status);
  for (const key of ["runs", "attempts", "nodes", "subagents", "providerTurns", "turnItems"]) assert.deepEqual(p[key].filter(busy).map((r) => r.id), [], `${key} still busy`);
  assert.deepEqual(p.messages.filter((m) => m.streaming), []);
  assert.deepEqual(p.runtimeRequests.filter((r) => r.status === "pending"), []);
  for (const t of p.providerThreads) assert.notEqual(t.status, "active");
  return p;
};
const restart = async () => {
  await client.kill();
  commands = [];
  await start();
};
const passed = (what) => console.log(`ok: ${what}`);

await start();
mkdirSync(work, { recursive: true });
ok(await client.call("projects.mutate", { commandId: "turns-project", projectId: "turns", type: "project.create", title: "Turns", workspaceRoot: work }));

async function turns() {
  {
    await create("plain");
    const list = client.stream("orchestration.subscribeShell", { requestCompletionMarker: true });
    const live = client.stream("orchestration.subscribeThread", { threadId: "plain", requestCompletionMarker: true });
    ok(await send("plain", "hello"));
    const c = await next("StartTurn", { thread: "plain", prompt: "hello", cwd: work, model: model.model, runtime: "approval-required", resume: null });
    const v = voice(c);
    v.started("native-1");
    v.say("ReasoningDelta", { item: "r1", text: "think" });
    v.item("r1", "reasoning", "completed", { text: "thinking" });
    v.text("a1", "Hel", "lo ");
    await new Promise((resolve) => setTimeout(resolve, 600));
    let p = await read("plain");
    assert.deepEqual(last(p.messages).text, "Hello ", "text shows while it is written");
    assert.equal(last(p.messages).streaming, true);
    assert.equal(p.runs[0].status, "running");
    v.text("a1", "there");
    v.message("a1", "Hello there");
    v.item("c1", "command_execution", "in_progress", { input: "echo hi" }, "echo hi");
    v.item("c1", "command_execution", "completed", { input: "echo hi", output: "hi", exitCode: 0 }, "echo hi");
    v.item("s1", "subagent", "in_progress", { prompt: "look", result: null }, "Look");
    v.item("s1", "subagent", "completed", { prompt: "look", result: "seen" }, "Look");
    v.item("t1", "todo_list", "completed", { steps: [{ id: "1", text: "one", status: "completed" }] });
    v.item("p1", "proposed_plan", "completed", { markdown: "# Plan" });
    v.say("Usage", { data: { usedTokens: 10, maxTokens: 100, updatedAt: "2026-12-23T00:00:00.000Z", turnTokenUsage: { usageScope: "main_agent", usageStatus: "complete", hasSubagents: true, models: ["claude-haiku-5-5"], inputTokens: 9, cachedInputTokens: 5, cacheCreationTokens: 2, outputTokens: 1, reasoningTokens: 0 } } });
    v.say("TurnCompleted");
    p = await settled("plain", (x) => x.runs[0].status === "completed");
    p = await calm(p);
    assert.deepEqual(p.turnItems.map((i) => i.type), ["user_message", "reasoning", "assistant_message", "command_execution", "subagent", "todo_list", "proposed_plan", "checkpoint"]);
    assert.equal(p.turnItems[1].text, "thinking");
    assert.equal(last(p.messages).text, "Hello there");
    assert.equal(p.plans.length, 2);
    assert.equal(p.subagents[0].result, "seen");
    assert.equal(p.providerTurns[0].tokenUsage.usedTokens, 10);
    assert.equal(p.providerThreads[0].nativeThreadRef.nativeId, "native-1");
    await quiet();
    // The live stream must add up to what a fresh read gives, in order.
    const events = live.items.filter((i) => i.kind === "event");
    assert(events.every((e, i) => i === 0 || e.sequence > events[i - 1].sequence));
    const newest = new Map(events.filter((e) => e.event.type.startsWith("turn-item.")).map((e) => [e.event.payload.id, e.event.payload]));
    assert.deepEqual([...newest.values()].map((i) => [i.id, i.status, i.ordinal]), p.turnItems.map((i) => [i.id, i.status, i.ordinal]));
    assert.equal(live.items[0].kind, "snapshot");
    assert(list.items.some((i) => i.kind === "thread.updated" && i.thread.id === "plain" && i.thread.status !== undefined));
    client.interrupt(live);
    client.interrupt(list);
    const seen = live.items.length;

    ok(await send("plain", "again"));
    const again = await next("StartTurn", { resume: "native-1" });
    voice(again).message("a2", "Second");
    voice(again).say("TurnCompleted");
    p = await settled("plain", (x) => x.runs.length === 2 && x.runs[1].status === "completed");
    p = await calm(p);
    assert.equal(p.providerSessions.length, 1, "the second turn uses the first one's session");
    assert.equal(live.items.length, seen, "a cancelled stream stays silent");
    passed("a plain turn, its live stream and a follow-up in the same conversation");
  }

  {
    await create("busy");
    ok(await send("busy", "one"));
    const one = await next("StartTurn");
    const v = voice(one);
    v.started();
    v.text("a1", "work");
    await settled("busy", (p) => p.runs[0].status === "running");
    ok(await send("busy", "two"));
    await quiet();
    ok(await send("busy", "aside", { deliveryIntent: "auto", messageId: "aside" }));
    await next("StartTurn", { run: one.run, prompt: "aside" });
    assert.deepEqual(statuses(await read("busy")), ["running", "queued"]);
    v.say("MessageRead", { id: "aside" });
    v.message("a1", "worked");
    v.say("TurnCompleted");
    const two = await next("StartTurn", { prompt: "two" });
    assert.notEqual(two.run, one.run);
    voice(two).say("TurnCompleted");
    await calm(await settled("busy", (p) => p.runs[1].status === "completed"));
    passed("queueing, steering, and the queue moving on");

    ok(await send("busy", "three"));
    const three = await next("StartTurn");
    voice(three).text("a3", "slow");
    await settled("busy", (p) => p.runs[2].status === "running");
    ok(await send("busy", "four", { deliveryIntent: "restart" }));
    await next("Interrupt", { thread: "busy" });
    await quiet();
    voice(three).say("TurnInterrupted");
    const four = await next("StartTurn", { prompt: "four" });
    voice(four).say("TurnCompleted");
    let p = await settled("busy", (x) => x.runs[3].status === "completed");
    p = await calm(p);
    assert.deepEqual(statuses(p), ["completed", "completed", "interrupted", "completed"]);
    passed("a message that replaces the running turn");
  }

  {
    await create("stop");
    ok(await send("stop", "early"));
    const early = await next("StartTurn");
    ok(await thread("stop", { type: "run.interrupt", runId: early.run }));
    await next("Interrupt");
    voice(early).say("TurnInterrupted");
    await calm(await settled("stop", (p) => p.runs[0].status === "interrupted"));
    ok(await send("stop", "late"));
    const late = await next("StartTurn");
    const v = voice(late);
    v.started();
    v.item("c1", "command_execution", "in_progress", { input: "sleep 9" });
    v.text("a1", "half");
    await settled("stop", (p) => p.runs[1].status === "running" && p.turnItems.some((i) => i.type === "command_execution"));
    ok(await send("stop", "waiting"));
    ok(await thread("stop", { type: "run.interrupt", runId: late.run, holdQueue: true }));
    await next("Interrupt");
    assert.equal((await read("stop")).runs[1].status, "running", "the run ends when the provider says so");
    v.say("TurnInterrupted");
    const p = await settled("stop", (x) => x.runs[1].status === "interrupted");
    await quiet();
    assert.equal(p.runs[2].queueHeld, true);
    assert.equal(p.messages.find((m) => m.role === "assistant").text, "half", "what was written is kept");
    assert.equal(last(p.turnItems.filter((i) => i.runId === late.run && i.type !== "checkpoint")).type, "run_interrupt_result");
    ok(await thread("stop", { type: "queued-run.cancel", runId: p.runs[2].id }));
    await calm(await read("stop"));
    refused(await thread("stop", { type: "run.interrupt", runId: late.run }), /not interruptible/);
    passed("stopping a turn before and after it begins, with a held queue");
  }

  {
    await create("ask");
    ok(await send("ask", "do it"));
    const c = await next("StartTurn");
    const v = voice(c);
    v.started();
    v.item("tool-1", "command_execution", "in_progress", { input: "rm x" });
    v.say("Request", { item: "tool-1", type: "approval_request", data: { requestKind: "command", prompt: "rm x", nativeItemId: "tool-1" } });
    let p = await settled("ask", (x) => x.runtimeRequests.length === 1);
    const card = last(p.turnItems);
    assert.equal(card.type, "approval_request");
    assert.equal(card.status, "waiting");
    assert.equal(card.nativeItemId, undefined);
    const again = `t-${step + 1}`;
    const accept = { type: "runtime-request.respond", requestId: card.requestId, decision: "accept" };
    const first = ok(await thread("ask", accept));
    await next("Respond", { thread: "ask", request: "tool-1", decision: { decision: "accept" } });
    assert.deepEqual(ok(await thread("ask", { ...accept, commandId: again })), first, "a repeated command answers as before");
    await quiet();
    refused(await thread("ask", accept), /is resolved/);
    v.say("RequestResolved", { item: "tool-1" });
    v.say("Request", { item: "q-1", type: "user_input_request", data: { questions: [{ id: "Color?", header: "Color", question: "Color?", options: [], multiSelect: false }] } });
    p = await settled("ask", (x) => x.runtimeRequests.length === 2);
    ok(await thread("ask", { type: "runtime-request.respond", requestId: p.runtimeRequests[1].id, answers: { "Color?": "blue" } }));
    await next("Respond", { request: "q-1", decision: { answers: { "Color?": "blue" } } });
    v.say("Request", { item: "tool-2", type: "approval_request", data: { requestKind: "command", prompt: "gone" } });
    await settled("ask", (x) => x.runtimeRequests.length === 3);
    v.item("tool-1", "command_execution", "completed", { input: "rm x", output: "" });
    v.say("TurnCompleted");
    p = await settled("ask", (x) => x.runs[0].status === "completed");
    p = await calm(p);
    assert.deepEqual(p.runtimeRequests.map((r) => r.status), ["resolved", "resolved", "cancelled"]);
    passed("approvals, questions, repeats and requests nobody answered");
  }

  {
    // Codex can ask in a message: the turn does not wait, so the question outlives it.
    await create("later");
    ok(await send("later", "do it"));
    const c = await next("StartTurn");
    const v = voice(c);
    v.started();
    const question = (item) => v.say("Request", { item, type: "user_input_request", data: { responseMode: "message", questions: [{ id: "a", header: "A", question: `${item}?`, options: [], multiSelect: false }] } });
    question("Tea");
    question("Cake");
    question("Milk");
    let p = await settled("later", (x) => x.runtimeRequests.length === 3);
    assert.deepEqual(p.runtimeRequests.map((r) => r.responseCapability), [{ type: "message" }, { type: "message" }, { type: "message" }]);
    assert.equal(last(p.turnItems).responseMode, "message");
    const respond = (n, more) => thread("later", { type: "runtime-request.respond", requestId: p.turnItems.filter((i) => i.type === "user_input_request")[n].requestId, createdBy: "user", creationSource: "web", ...more });
    ok(await respond(0, { answers: { a: "yes" } }));
    await next("StartTurn", { run: c.run, prompt: "Tea?\nyes" });
    ok(await thread("later", { type: "run.interrupt", runId: c.run }));
    await next("Interrupt");
    v.say("TurnInterrupted");
    p = await settled("later", (x) => x.runs[0].status === "interrupted");
    assert.deepEqual(p.runtimeRequests.map((r) => r.status).sort(), ["pending", "pending", "resolved"]);
    assert.deepEqual(p.turnItems.filter((i) => i.type === "user_input_request").map((i) => i.status), ["completed", "waiting", "waiting"]);
    ok(await respond(1, { answers: { a: "two" } }));
    voice(await next("StartTurn", { prompt: "Cake?\ntwo", resume: "native-later" })).say("TurnCompleted");
    await settled("later", (x) => x.runs[1].status === "completed");
    ok(await respond(2, { decision: "cancel" }));
    await quiet();
    await calm(await read("later"));
    passed("questions in a message, answered during the turn, after it, and not at all");
  }

  {
    await create("fail");
    ok(await send("fail", "break"));
    const c = await next("StartTurn");
    voice(c).started();
    await settled("fail", (p) => p.runs[0].status === "running");
    ok(await send("fail", "next"));
    voice(c).say("TurnFailed", { text: "out of luck" });
    let p = await settled("fail", (x) => x.runs[0].status === "failed");
    await quiet();
    assert.equal(p.runs[1].queueHeld, true, "a failure holds what waits");
    assert.equal(p.turnItems.find((i) => i.type === "error").failure.message, "out of luck");
    ok(await send("fail", "go on"));
    const on = await next("StartTurn", { prompt: "go on" });
    voice(on).started();
    voice(on).say("Exited", { code: 3 });
    p = await settled("fail", (x) => x.runs[2].status === "failed");
    assert.equal(p.providerSessions[0].status, "stopped");
    passed("a failed turn, and a provider that dies");
  }

  {
    await create("cut");
    await create("unsent");
    ok(await send("cut", "long"));
    const c = await next("StartTurn");
    const v = voice(c);
    v.started();
    v.item("c1", "command_execution", "in_progress", { input: "make" });
    v.item("s1", "subagent", "in_progress", { prompt: "dig", result: null });
    v.text("a1", "so far");
    v.say("Request", { item: "tool-9", type: "approval_request", data: { requestKind: "command", prompt: "make" } });
    v.say("Request", { item: "q-9", type: "user_input_request", data: { questions: [{ id: "Go?", header: "Go", question: "Go?", options: [], multiSelect: false }] } });
    ok(await send("cut", "after"));
    ok(await send("unsent", "never read"));
    await next("StartTurn", { thread: "unsent" });
    await settled("cut", (p) => p.runtimeRequests.length === 2 && p.messages.some((m) => m.role === "assistant"));
    await client.kill();
    commands = [];
    await start();
    let p = await read("cut");
    await quiet();
    assert.deepEqual(p.runs.map((r) => [r.status, r.queueHeld]), [["cancelled", undefined], ["queued", true]], "nothing is sent again");
    assert.equal(p.turnItems.find((i) => i.type === "system_notice").title, "Server restarted");
    const question = p.runtimeRequests.find((r) => r.kind === "user_input");
    assert.equal(p.runtimeRequests.find((r) => r.kind === "command").status, "expired");
    assert.deepEqual([question.status, question.responseCapability.type], ["pending", "message"]);
    assert.equal(p.messages.find((m) => m.role === "assistant").streaming, false);
    assert(p.turnItems.filter((i) => ["command_execution", "subagent"].includes(i.type)).every((i) => i.status === "cancelled"));
    assert.equal(p.subagents[0].status, "cancelled");
    assert(p.providerSessions.every((s) => s.status === "stopped"));
    const waiting = await read("unsent");
    assert.deepEqual(waiting.runs.map((r) => [r.status, r.queueHeld, r.queuePosition]), [["queued", true, 1]]);
    passed("a server that was killed: nothing replayed, everything settled");

    ok(await thread("cut", { type: "runtime-request.respond", requestId: question.id, answers: { "Go?": "yes" }, createdBy: "user", creationSource: "web" }));
    const answer = await next("StartTurn", { thread: "cut", prompt: "Go?\nyes", resume: "native-cut" });
    voice(answer).started();
    voice(answer).say("TurnCompleted");
    await settled("cut", (x) => x.runs.some((r) => r.id === answer.run && r.status === "completed"));
    await quiet();
    assert.equal((await read("cut")).runs.find((r) => r.status === "queued").queueHeld, true, "an answer frees nothing the user holds back");
    ok(await send("cut", "go on"));
    voice(await next("StartTurn", { thread: "cut", prompt: "go on" })).say("TurnCompleted");
    // The official server implicitly releases the queue on the next ordinary message. Bloodcode
    // deliberately requires an explicit resume, since a lost receipt can hide an action already taken.
    await settled("cut", (x) => x.runs.filter((r) => r.status === "completed").length === 2);
    await quiet();
    assert.equal((await read("cut")).runs.find((r) => r.status === "queued").queueHeld, true);
    ok(await resume("cut"));
    voice(await next("StartTurn", { thread: "cut", prompt: "after" })).say("TurnCompleted");
    await calm(await settled("cut", (x) => x.runs.every((r) => ["cancelled", "completed"].includes(r.status))));
    ok(await send("unsent", "read this"));
    const c1 = await next("StartTurn", { thread: "unsent", prompt: "read this" });
    voice(c1).say("TurnCompleted");
    await settled("unsent", (x) => x.runs.some((r) => r.status === "completed"));
    await quiet();
    assert.equal((await read("unsent")).runs.find((r) => r.status === "queued").queueHeld, true);
    ok(await resume("unsent"));
    const c2 = await next("StartTurn", { thread: "unsent", prompt: "never read" });
    voice(c2).say("TurnCompleted");
    await calm(await settled("unsent", (x) => x.runs.every((r) => r.status === "completed")));
    passed("answering an old question by message, and sending what was held");
  }

  {
    await create("late");
    ok(await send("late", "first"));
    const first = await next("StartTurn", { thread: "late" });
    voice(first).started();
    await settled("late", (p) => p.runs[0].status === "running");
    for (const id of ["seen", "unconfirmed"]) {
      ok(await send("late", id, { messageId: id, deliveryIntent: "auto" }));
      await next("StartTurn", { run: first.run, prompt: id });
      if (id === "seen") voice(first).say("MessageRead", { id });
    }
    await settled("late", (p) => p.turnItems.some((i) => i.messageId === "seen" && i.status === "completed"));
    await restart();
    await quiet();
    const held = await read("late");
    assert.deepEqual(held.runs.map((r) => [r.status, r.userMessageId, r.queueHeld]).slice(1), [["queued", "unconfirmed", true]]);
    assert.equal(held.messages.filter((m) => m.id === "unconfirmed").length, 1);
    assert(held.turnItems.some((i) => i.title === "Message delivery not confirmed" && i.level === "warning"));
    refused(await thread("late", { type: "queue.resume" }), /paused queue changed/);
    ok(await resume("late"));
    const second = await next("StartTurn", { thread: "late", prompt: "unconfirmed" });
    voice(second).started();
    await settled("late", (p) => p.runs.some((r) => r.id === second.run && r.status === "running"));
    // The queued prompt is still unconfirmed even though the session opened.
    await restart();
    await quiet();
    const again = await read("late");
    const [waiting] = again.runs.filter((r) => r.status === "queued");
    assert.deepEqual(again.runs.map((r) => r.status), ["cancelled", "cancelled", "queued"]);
    assert.equal(waiting.queueHeld, true);
    assert.equal(again.messages.find((m) => m.id === "unconfirmed").runId, waiting.id);
    const stale = await reviewedQueue(client, "late");
    ok(await thread("late", { type: "queued-run.edit", runId: waiting.id, text: "checked" }));
    refused(await thread("late", { type: "queue.resume", ...stale }), /paused queue changed/);
    await quiet();
    assert.equal((await read("late")).runs.find((r) => r.id === waiting.id).queueHeld, true);
    ok(await resume("late"));
    const third = await next("StartTurn", { thread: "late", prompt: "checked" });
    voice(third).say("MessageRead", { id: "unconfirmed" });
    voice(third).say("TurnCompleted");
    await calm(await settled("late", (p) => p.runs.some((r) => r.id === third.run && r.status === "completed")));
    await quiet();
    passed("lost steer and queued prompt receipts survive two process restarts without automatic replay");
  }

  {
    // Only a schedule's own conversation knows what its question is about, so the answer goes there.
    await create("asked");
    ok(await send("asked", "talk"));
    const c = await next("StartTurn");
    voice(c).started("native-talk");
    voice(c).say("TurnCompleted");
    await settled("asked", (x) => x.runs[0].status === "completed");
    ok(await send("asked", "scheduled", { createdBy: "agent", creationSource: "server", scheduledTaskId: "task-1", freshContext: true }));
    const s = await next("StartTurn", { resume: null });
    voice(s).started("native-beside");
    voice(s).say("Request", { item: "Later", type: "user_input_request", data: { responseMode: "message", questions: [{ id: "a", header: "A", question: "Later?", options: [], multiSelect: false }] } });
    voice(s).say("TurnCompleted");
    let p = await settled("asked", (x) => x.runs[1].status === "completed" && x.runtimeRequests.length === 1);
    const beside = p.runs[1].providerThreadId;
    assert.notEqual(beside, p.runs[0].providerThreadId);
    ok(await send("asked", "back in the talk"));
    const t = await next("StartTurn", { resume: "native-talk" });
    voice(t).started("native-talk");
    await settled("asked", (x) => x.runs[2].status === "running");
    ok(await thread("asked", { type: "runtime-request.respond", requestId: p.runtimeRequests[0].id, answers: { a: "yes" }, createdBy: "user", creationSource: "web" }));
    await quiet();
    voice(t).say("TurnCompleted");
    voice(await next("StartTurn", { prompt: "Later?\nyes", resume: "native-beside" })).say("TurnCompleted");
    p = await calm(await settled("asked", (x) => x.runs.length === 4 && x.runs[3].status === "completed"));
    assert.equal(p.runs[3].providerThreadId, beside);
    assert.equal(p.messages.find((m) => m.text === "Later?\nyes").askingProviderThreadId, beside);
    passed("an answer goes back to the schedule's conversation that asked");
  }

  {
    // A client names the server run its place in the log is from.
    await create("place");
    const open = async (input) => {
      const s = client.stream("orchestration.subscribeThread", { threadId: "place", requestCompletionMarker: true, ...input });
      for (let i = 0; !s.items.some((x) => x.kind === "synchronized"); i++) {
        assert(i < 200, "the stream never caught up");
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
      return s.items;
    };
    const [snapshot, marker] = await open({});
    const at = { afterSequence: snapshot.snapshotSequence, eventLogId: marker.eventLogId };
    assert.match(marker.eventLogId, /^[0-9a-f]{16}$/);
    assert.deepEqual(await open(at), [{ kind: "synchronized" }], "the same run goes on");
    assert.equal((await open({ ...at, eventLogId: "0123456789abcdef" }))[0].kind, "snapshot", "another history starts again");
    assert.equal((await open({ afterSequence: at.afterSequence })).length, 1, "an older client is believed");
    await restart();
    const [again] = await open(at);
    assert.equal(again.kind, "synchronized", "what the run before wrote is still there");
    assert.notEqual(again.eventLogId, marker.eventLogId);
    ok(await thread("place", { type: "thread.metadata.update", title: "new" }));
    await next("Rename", { thread: "place" });
    const changed = (await open({}))[0].snapshotSequence;
    assert.equal((await open({ afterSequence: changed, eventLogId: marker.eventLogId }))[0].kind, "snapshot", "the run before cannot have seen this");
    assert.equal((await open(at))[0].kind, "event");
    passed("places in the log, across a restart");
  }

  {
    await create("gone");
    ok(await send("gone", "x"));
    const c = await next("StartTurn");
    voice(c).started();
    await settled("gone", (p) => p.runs[0].status === "running");
    ok(await thread("gone", { type: "thread.delete" }));
    await next("Stop", { thread: "gone" });
    voice(c).message("a1", "too late");
    voice(c).say("Exited", { code: 0 });
    await new Promise((resolve) => setTimeout(resolve, 100));
    refused(await client.call("orchestration.getThreadProjection", { threadId: "gone" }), /OrchestrationV2GetThreadProjectionError/);
    const db = new DatabaseSync(file, { readOnly: true, timeout: 5000 });
    for (const [table, busy] of [["threads", "active"], ["sessions", "running"], ["turns", "running"]])
      assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM orchestration_v2_projection_provider_${table} WHERE thread_id = 'gone' AND status = ?`).get(busy).n, 0, `a deleted thread's provider ${table} stay open`);
    for (const table of ["messages", "turn_items", "runs"])
      assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM orchestration_v2_projection_${table} WHERE thread_id = 'gone'`).get().n, 0, `a deleted thread keeps ${table}`);
    db.close();
    const shell = client.stream("orchestration.subscribeShell", {});
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert(!shell.items[0].snapshot.threads.some((t) => t.id === "gone"));
    passed("deleting a thread while it runs");
  }

  {
    // Uploads as they wait in the server's folder until a message takes them.
    const store = `${file}.attachments`;
    mkdirSync(store, { recursive: true });
    const upload = (n) => {
      const id = `pending-00000000-0000-4000-8000-00000000000${n}`;
      writeFileSync(join(store, `${id}.txt`), `file ${n}`);
      return { type: "file", id, name: `${n}.txt`, mimeType: "text/plain", sizeBytes: 6 };
    };
    const own = () => readdirSync(store).filter((f) => f.startsWith("files-")).sort();
    const names = (p, id) => p.messages.find((m) => m.id === id).attachments.map((a) => a.name);
    await create("files");
    ok(await send("files", "one"));
    const c = await next("StartTurn", { thread: "files" });
    voice(c).started();
    await settled("files", (p) => p.runs[0].status === "running");
    const message = `m-${step + 1}`;
    ok(await send("files", "with files", { attachments: [upload(1), upload(2)] }));
    let p = await read("files");
    const waiting = p.messages.find((m) => m.id === message);
    assert.equal(own().length, 2);
    const change = (text, more) => thread("files", { type: "queued-run.edit", runId: waiting.runId, text, ...more });
    ok(await change("only words"));
    assert.deepEqual(names(await read("files"), message), ["1.txt", "2.txt"], "an edit that names no files keeps them");
    const kept = waiting.attachments[1];
    ok(await change("other files", { attachments: [kept, upload(3)] }));
    assert.deepEqual(names(await read("files"), message), ["2.txt", "3.txt"]);
    await settled("files", () => own().length === 2);
    assert(existsSync(join(store, `${kept.id}.txt`)), "a kept file stays");
    const before = own();
    refused(await change("", { attachments: [upload(4)], runId: "nope" }), /OrchestratorCommandRejectedError/);
    refused(await change("gone", { attachments: [{ ...upload(5), sizeBytes: 9 }] }), /stored size does not match/);
    assert.deepEqual(own(), before, "a refused edit leaves no copies behind");
    ok(await change("no files", { attachments: [] }));
    await settled("files", () => own().length === 0);
    voice(c).say("TurnCompleted");
    voice(await next("StartTurn", { thread: "files", prompt: "no files" })).say("TurnCompleted");
    await calm(await settled("files", (x) => x.runs.every((r) => r.status === "completed")));
    passed("editing a waiting message's files");
  }

  {
    // Whoever opens a thread or the list while a provider writes must miss nothing and see nothing twice.
    await create("crowd");
    const watch = (threadId) => client.stream("orchestration.subscribeThread", { threadId, requestCompletionMarker: true });
    const first = watch("crowd");
    ok(await send("crowd", "write a lot"));
    const v = voice(await next("StartTurn", { thread: "crowd" }));
    const threads = [], lists = [];
    for (let i = 0; i < 400; i++) {
      v.item(`c${i}`, "command_execution", "completed", { input: "seq", output: "line ".repeat(400), exitCode: 0 }, "seq");
      if (i % 10 === 0) threads.push(watch("crowd")), lists.push(client.stream("orchestration.subscribeShell", {}));
      if (i % 5 === 0) await new Promise((resolve) => setTimeout(resolve, 2));
    }
    v.say("TurnCompleted");
    await calm(await settled("crowd", (x) => x.runs[0].status === "completed", 400));
    await new Promise((resolve) => setTimeout(resolve, 500));
    const all = first.items.filter((i) => i.kind === "event").map((i) => i.sequence);
    const newest = last(all);
    let between = 0;
    for (const one of threads) {
      const [snapshot, marker, ...rest] = one.items;
      assert.equal(snapshot.kind, "snapshot");
      assert.equal(marker.kind, "synchronized");
      assert.deepEqual(rest.map((i) => i.sequence), all.filter((n) => n > snapshot.snapshotSequence));
      const shown = new Set(snapshot.projection.turnItems.map((i) => i.id));
      rest.forEach((e) => e.event.type.startsWith("turn-item.") && shown.add(e.event.payload.id));
      assert.equal(shown.size, 402); // the message, its commands and the checkpoint
      if (rest.length > 0) between++;
    }
    assert(between > 20, `only ${between} threads were opened while events came`);
    for (const one of lists) {
      assert.equal(one.items[0].kind, "snapshot");
      const later = one.items.filter((i) => i.kind === "thread.updated").map((i) => i.sequence);
      assert(later.every((n, i) => n > (i === 0 ? one.items[0].snapshot.snapshotSequence : later[i - 1])));
      if (one.items[0].snapshot.snapshotSequence < newest) assert.equal(last(later), newest);
    }
    [first, ...threads, ...lists].forEach((one) => client.interrupt(one));
    passed("opening threads and lists while events come");
  }
}

const helpers = { client: () => client, file, work, restart, next, quiet, ok, refused, thread, send, read, create, voice, settled, statuses, last, passed };
if (part === "rewinds") await rewinds(helpers);
else if (part === "carries") await carries(helpers);
else await turns();
await client.close();
