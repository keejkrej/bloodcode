// Two isolated Bloodcode servers, stand-in agents and a loopback proxy that loses selected replies.
// usage: node remote-recovery.mjs BLOODCODE [PORT] (also uses PORT + 1)
import { createServer, request } from "node:http";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openLab } from "./lab.mjs";
import { linkCode } from "./far.mjs";
import { check, finish, pause, until } from "../../../../tools/test-server.mjs";

const [binary, port = "4781"] = process.argv.slice(2);
if (!binary) throw new Error("usage: node remote-recovery.mjs BLOODCODE [PORT]");
const settings = { defaultModelSelection: { instanceId: "codex", model: "gpt-6-luna" } };
const near = await openLab(binary, port, { settings });
const state = new DatabaseSync(["statev2.sqlite", "state.sqlite"].map((file) => join(near.home, "userdata", file)).find(existsSync));
state.exec("PRAGMA busy_timeout = 5000");
const reservation = state.prepare("SELECT subagent_id FROM orchestration_v2_projection_subagents WHERE thread_id = ? AND status = 'pending' AND json_extract(payload_json, '$.remoteLaunch.clientRequestId') = ?");
const there = "http://127.0.0.1:" + (+port + 1);
const calls = [];
const held = new Set();
const drop = new Set();
const loseReply = new Set();
const holdReply = new Set();
const malformedReply = new Set();
let refuseGreeting = false;
let stallGreeting = false;
let replyError;
let unfiltered;
const count = (name) => calls.filter((c) => c.name === name).length;
const last = (name) => calls.findLast((c) => c.name === name);
const launch = "t3_thread_launch", list = "t3_thread_list", read = "t3_thread_read", stop = "t3_thread_interrupt";
const proxy = createServer((incoming, outgoing) => {
  const chunks = [];
  incoming.on("data", (chunk) => chunks.push(chunk));
  incoming.on("end", () => {
    const body = Buffer.concat(chunks);
    const rpc = incoming.url === "/mcp" && JSON.parse(body);
    if (refuseGreeting && rpc?.method === "initialize") return outgoing.writeHead(503).end();
    if (stallGreeting && rpc?.method === "initialize") {
      stallGreeting = false;
      return;
    }
    const call = rpc?.params;
    const name = call?.name;
    if (name) calls.push(call);
    if (name === launch) call.reserved = reservation.get(call.arguments.delegatedFrom.threadId, call.arguments.clientRequestId)?.subagent_id;
    if (drop.has(name) && (name !== list || call.arguments.clientRequestId)) return incoming.socket.destroy();
    if (held.delete(name)) return;
    if (name === list && unfiltered !== undefined) {
      const threads = unfiltered ? [unfiltered] : [];
      const text = JSON.stringify({ threads, total: threads.length, nextCursor: null });
      return outgoing.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
        jsonrpc: "2.0", id: rpc.id, result: { content: [{ type: "text", text }] },
      }));
    }
    const forward = request(there + incoming.url, { method: incoming.method, headers: incoming.headers }, (reply) => {
      if (name === launch && replyError) {
        const text = JSON.stringify({ _tag: "OrchestratorMcpFailure", code: replyError, message: "Failed to read the committed launch." });
        replyError = undefined;
        reply.resume();
        reply.on("end", () => outgoing.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
          jsonrpc: "2.0", id: rpc.id, result: { isError: true, content: [{ type: "text", text }] },
        })));
        return;
      }
      if (malformedReply.delete(name)) {
        reply.resume();
        reply.on("end", () => outgoing.writeHead(200, { "content-type": "application/json" }).end('{"jsonrpc":"2.0","id":1,"result":'));
        return;
      }
      if (loseReply.has(name) || holdReply.has(name)) {
        const hold = holdReply.has(name);
        reply.resume();
        reply.on("end", () => {
          call.processed = true;
          if (!hold) incoming.socket.destroy();
        });
        return;
      }
      outgoing.writeHead(reply.statusCode, reply.headers);
      reply.pipe(outgoing);
    });
    outgoing.on("close", () => forward.destroy());
    forward.on("error", () => incoming.socket.destroy());
    forward.end(body);
  });
});

let far;
const required = (label, got) => {
  if (!got) throw new Error(label);
  check(label, true);
};
const within = (value, ms = 2000) => Promise.race([value, pause(ms).then(() => null)]);
const task = async (parent, id) => (await near.read(parent)).subagents.find((t) => t.id === id);
const settled = (parent, id, test) => until(async () => { const t = await task(parent, id); return t && test(t) && t; });
const finished = (parent, id) => settled(parent, id, (t) => t.result != null);
const stopped = (parent, id) => settled(parent, id, (t) => t.remoteChild?.stoppedThere === true);
const starts = (thread, index = 0) => far.settled(thread, (p) => p.runs[index]?.status === "running");
const ended = (thread, index = 0) => far.settled(thread, (p) => ["interrupted", "cancelled"].includes(p.runs[index]?.status));

async function notSent(target) {
  const agent = await near.agent("greeting");
  refuseGreeting = true;
  const result = await agent.call("delegate_task", { task: "SAY never sent", target });
  refuseGreeting = false;
  const tasks = (await near.read("greeting")).subagents;
  required("a failed handshake releases the reservation without launching or owing a stop",
    result.failed && !count(launch) && tasks.length === 1 && tasks[0].status === "failed" && tasks[0].remoteLaunch?.stoppedThere === true);
  stallGreeting = true;
  const timed = await within(agent.call("delegate_task", { task: "SAY never dispatched", target, mode: "wait", timeoutMs: 400 }));
  const after = (await near.read("greeting")).subagents;
  required("a deadline inside initialization closes the unsent intent and cannot launch later",
    !stallGreeting && timed?.failed && !count(launch) && after.length === 2 && after.every((t) => t.status === "failed" && t.remoteLaunch?.stoppedThere === true));
}

async function recovered(target) {
  const agent = await near.agent("recover");
  state.exec("CREATE TRIGGER reject_intent BEFORE INSERT ON orchestration_v2_projection_subagents WHEN json_type(new.payload_json, '$.remoteLaunch') = 'object' BEGIN SELECT RAISE(ABORT, 'out of space'); END");
  try {
    const refused = await agent.call("delegate_task", { task: "SAY must never run", target });
    required("a failed local commit sends no launch", refused.failed && !count(launch) && !(await near.read("recover")).subagents.length);
  } finally { state.exec("DROP TRIGGER reject_intent"); }
  const input = { task: "HOLD release\nSAY unique-reply", clientRequestId: "once", target };
  unfiltered = null;
  loseReply.add(launch);
  const a = agent.call("delegate_task", input);
  const pending = await within(a, 5000);
  required("a missing acknowledgement returns a cancellable task without an invented thread", pending?.taskId && pending.status === "queued" && pending.next && !pending.remoteChild && !pending.link && !pending.remoteLaunch);
  const original = last(launch);
  const reserved = await task("recover", pending.taskId);
  required("the durable intent exists before forwarding the exact launch key", original.reserved === pending.taskId && original.processed && reserved.remoteLaunch?.clientRequestId === original.arguments.clientRequestId && !reserved.remoteChild);
  required("an empty lookup, including archived threads, never replays a possibly in-flight launch",
    await until(() => calls.some((c) => c.name === list && c.arguments.archived)) && count(launch) === 1 && (await task("recover", pending.taskId)).status === "pending");
  const retry = await agent.call("delegate_task", input);
  required("a retry finds the reservation without a second launch", retry.taskId === pending.taskId && count(launch) === 1);
  await near.restart("KILL");
  const afterRestart = calls.length;
  unfiltered = undefined;
  loseReply.delete(launch);
  const found = await settled("recover", pending.taskId, (t) => !!t.remoteChild);
  required("after a crash the follower looks up the original key without relaunching", found?.remoteChild?.runId && calls.slice(afterRestart).some((c) => c.name === list && c.arguments.clientRequestId === original.arguments.clientRequestId) && count(launch) === 1);
  const thread = found.remoteChild.threadId;
  const child = await starts(thread);
  required("a recovered task is bound to the launch run", child.runs.length === 1 && child.runs[0].id === found.remoteChild.runId);
  far.go("release");
  const done = await finished("recover", pending.taskId);
  required("the recovered result reaches the parent", done?.status === "completed" && done.result === "unique-reply");
  const seen = await near.settled("recover", (p) => p.messages.some((m) => m.notification?.source?.taskIds?.includes(pending.taskId)));
  required("one launch makes one task, one transcript link and one completion", seen.subagents.length === 1 && seen.turnItems.filter((i) => i.remoteChild?.threadId === thread).length === 1 &&
    seen.messages.filter((m) => m.notification?.source?.taskIds?.includes(pending.taskId)).length === 1 && count(launch) === 1);
}

async function delayedReply(target) {
  const agent = await near.agent("delay");
  const input = { clientRequestId: "same", task: "HOLD delayed\nSAY delayed answer", target, mode: "wait", timeoutMs: 400 };
  await agent.open();
  const before = count(launch);
  holdReply.add(launch);
  drop.add(list);
  const both = await within(Promise.all([agent.call("delegate_task", input), agent.call("delegate_task", input)]));
  required("a stalled acknowledgement respects both callers' deadlines", both?.every((t) => t.taskId && t.waitTimedOut && !t.remoteChild));
  required("simultaneous callers share one committed claim and one launch", both[0].taskId === both[1].taskId && count(launch) === before + 1 && last(launch).processed);
  drop.delete(list);
  holdReply.delete(launch);
  far.go("delayed");
  const done = await finished("delay", both[0].taskId);
  required("a wait that expired during launch still delivers one result", done?.result === "delayed answer" && done.completionWake === "always" && count(launch) === before + 1);
}

async function postCommitError(target) {
  const agent = await near.agent("post-commit");
  for (const code of ["orchestration_error", "thread_not_found"]) {
    const before = count(launch);
    replyError = code;
    const result = await agent.call("delegate_task", { task: "SAY committed-" + code, target });
    const done = result.taskId && await finished("post-commit", result.taskId);
    required("a post-commit " + code + " recovers the original run by key", done?.remoteChild?.runId && done.result === "committed-" + code && count(launch) === before + 1);
  }
}

async function blockedWait(target) {
  const agent = await near.agent("blocked");
  const wait = (task) => within(agent.call("delegate_task", { task, target, runtimeMode: "approval-required", mode: "wait", timeoutMs: 15000 }), 9000);
  const asks = await wait("ASK Proceed?\nHOLD answered\nSAY answered");
  required("a linked question ends the active wait without a timeout", asks?.hasPendingQuestion && !asks.waitTimedOut && !asks.pendingApproval);
  const place = { environmentId: target.environmentId, threadId: asks.remoteChild.threadId };
  const request = (input) => agent.call("t3_pending_request", { ...place, ...input });
  const [requestId] = (await request({ action: "list" })).requestIds;
  await request({ action: "respond", requestId, answers: { q: "Yes" } });
  const cleared = await settled("blocked", asks.taskId, (t) => t.remoteChild.pendingQuestionRequestIds?.length === 0);
  required("answering a linked question clears the live status", cleared && !(await agent.call("task_status", { taskId: asks.taskId })).hasPendingQuestion);
  far.go("answered");
  await finished("blocked", asks.taskId);

  const needs = await wait("APPROVE echo stand-in");
  required("a linked approval ends the wait without an answerable question", needs?.pendingApproval?.kind === "command" && !needs.waitTimedOut && !needs.hasPendingQuestion);
  const threadId = needs.remoteChild.threadId;
  const child = await far.read(threadId);
  const pending = child.runtimeRequests.find((r) => r.status === "pending");
  const status = await agent.call("task_status", { taskId: needs.taskId });
  required("task_status reports only the approval identity, kind and run",
    status.pendingApproval?.requestId === pending.id && status.pendingApproval.runId === child.runs[0].id &&
    Object.keys(status.pendingApproval).sort().join() === "kind,requestId,runId");
  const refused = await request({ threadId, requestId: pending.id, action: "respond", answers: { decision: "accept" } });
  required("an agent cannot grant the approval", refused.failed && (await far.read(threadId)).runtimeRequests.some((r) => r.id === pending.id && r.status === "pending"));
  await agent.call("task_cancel", { taskId: needs.taskId });
  await stopped("blocked", needs.taskId);
}

async function restartedChild(target) {
  const agent = await near.agent("continued");
  const first = await agent.call("delegate_task", { task: "HOLD restart", target });
  const thread = first.remoteChild.threadId;
  const old = await far.settled(thread, (p) => p.providerTurns.some((t) => t.status === "running"));
  far.go("hold-continuation");
  await far.restart();
  const live = await far.settled(thread, (p) => p.runs.some((r) => r.restartContinuationOfRunId === old.runs[0].id && r.status === "running"));
  const continuation = live.runs.find((r) => r.restartContinuationOfRunId === old.runs[0].id);
  await agent.call("task_cancel", { taskId: first.taskId });
  const saved = await stopped("continued", first.taskId);
  const after = await far.settled(thread, (p) => p.runs.some((r) => r.id === continuation.id && ["cancelled", "interrupted"].includes(r.status)));
  required("interrupting the original run stops its restart continuation only",
    saved && after.runs.length === 2 && last(stop).arguments.runId === old.runs[0].id && !last(stop).arguments.stop);
  rmSync(join(far.work, "go", "hold-continuation"));
}

async function cancelledBeforeReply(target) {
  const agent = await near.agent("unconfirmed");
  const other = await agent.call("delegate_task", { task: "HOLD independent", target });
  await starts(other.remoteChild.threadId);
  drop.add(list);
  holdReply.add(launch);
  const before = count(launch);
  const pending = agent.call("delegate_task", { task: "HOLD never", target }).catch(() => null);
  required("the peer accepted the launch while the sender still waits", await until(() => count(launch) > before && last(launch).processed));
  const taskId = last(launch).reserved;
  required("even without a caller key the launch has a durable key", taskId && (await task("unconfirmed", taskId)).remoteLaunch?.clientRequestId === last(launch).arguments.clientRequestId);
  const cancel = await within(agent.call("task_cancel", { taskId, reason: "finished here" }));
  required("cancellation commits with the launch in flight and lookup unavailable", cancel?.status === "cancel_requested" && (await task("unconfirmed", taskId)).status === "cancelled");
  await near.restart("KILL");
  await pending;
  // An older machine could ignore clientRequestId, showing a sibling with the same parent and project.
  const lists = count(list);
  unfiltered = { threadId: other.remoteChild.threadId, projectId: target.projectId };
  drop.delete(list);
  holdReply.delete(launch);
  required("a peer ignoring the key cannot attach or stop another child of this parent",
    await until(() => count(list) >= lists + 2) && !(await task("unconfirmed", taskId)).remoteChild && !calls.some((c) => c.name === stop && c.arguments.threadId === unfiltered.threadId));
  unfiltered = undefined;
  const saved = await stopped("unconfirmed", taskId);
  required("a cancelled launch is found and stopped after a restart", saved?.status === "cancelled" && saved.result === "Cancelled: finished here" && count(launch) === before + 1);
  await ended(saved.remoteChild.threadId);
  const sent = last(stop).arguments;
  required("the recovered cancellation targets one run with its original reason", sent.runId === saved.remoteChild.runId && !sent.stop && sent.reason === "finished here");
  required("the unrelated child still runs", (await far.read(other.remoteChild.threadId)).runs[0].status === "running");
  far.go("independent");
  await finished("unconfirmed", other.taskId);
}

async function followUps(target) {
  const agent = await near.agent("more");
  const first = await agent.call("delegate_task", { task: "SAY first", target, mode: "wait" });
  required("the first remote run completed", first.status === "completed" && first.remoteChild?.threadId);
  const threadId = first.remoteChild.threadId;
  const send = (message) => agent.call("t3_thread_send", { threadId, environmentId: target.environmentId, mode: "queue", message });
  const active = await send("HOLD next");
  await starts(threadId, 1);
  const before = count(stop);
  const cancelled = await agent.call("task_cancel", { taskId: first.taskId });
  await pause(900);
  required("cancelling a completed task leaves a later follow-up running", cancelled.status === "completed" && (await far.read(threadId)).runs[1].status === "running" && count(stop) === before);
  const queued = await send("HOLD queued");
  const queue = () => agent.call("t3_queue", { threadId, environmentId: target.environmentId, action: "list" });
  required("another follow-up is queued behind the running one", active.taskId && queued.taskId && queued.delivery === "queued" && (await queue()).items?.[0]?.queuedRunId === queued.runId);
  await agent.call("task_cancel", { taskId: queued.taskId });
  const removed = await stopped("more", queued.taskId);
  required("a queued task is stopped by run id alone", removed && (await queue()).items?.length === 0 && (await far.read(threadId)).runs[1].status === "running" && last(stop).arguments.runId === queued.runId && !last(stop).arguments.stop);
  await near.command("more", "thread.stop");
  await ended(threadId, 1);
  required("explicit parent Stop still cascades", !!await stopped("more", active.taskId) && calls.some((c) => c.name === stop && c.arguments.threadId === threadId && c.arguments.stop));
}

// The task has a result on the peer, but the follower has not seen it. Simulate an owner starting
// another run there before the cancellation requested here reaches the other side.
async function lateCancel(target) {
  const agent = await near.agent("late");
  drop.add(list);
  malformedReply.add(launch);
  const first = await agent.call("delegate_task", { task: "SAY already done", target });
  required("a truncated reply leaves the launch available for recovery", first.taskId && !first.remoteChild);
  const all = await agent.call(list, { ...target, limit: 100 });
  const thread = all.threads.find((t) => t.delegatedFrom?.threadId === "late").threadId;
  const before = await far.settled(thread, (p) => p.runs[0]?.status === "completed");
  await far.say(thread, "HOLD owner");
  await starts(thread, 1);
  required("the parent still awaits the first run", (await task("late", first.taskId)).result == null);
  await agent.call("task_cancel", { taskId: first.taskId });
  drop.delete(list);
  const saved = await stopped("late", first.taskId);
  const runs = (await far.read(thread)).runs;
  required("a late stop addresses the recorded run and leaves the owner's next run intact",
    saved?.status === "cancelled" && last(stop).arguments.runId === before.runs[0].id && !last(stop).arguments.stop && runs[0].status === "completed" && runs[1].status === "running");
  far.go("owner");
}

async function deadlines(target) {
  const agent = await near.agent("deadline");
  const reads = count(read);
  held.add(read);
  const before = Date.now();
  const given = await within(agent.call("delegate_task", { task: "HOLD slow", mode: "wait", timeoutMs: 350, target }));
  required("a timed-out wait returns cached status without another peer read", given?.waitTimedOut && Date.now() - before < 1800 && count(read) === reads);
  held.delete(read);
  const thread = given.remoteChild.threadId;
  const child = await starts(thread);
  held.add(stop);
  const tries = count(stop);
  const cancelled = await within(agent.call("task_cancel", { taskId: given.taskId }));
  required("a stalled interrupt cannot delay local cancellation", cancelled?.status === "cancel_requested" && (await task("deadline", given.taskId)).status === "cancelled");
  required("the follower attempts the stop", await until(() => count(stop) > tries, 5000));
  const key = last(stop).arguments.clientRequestId;
  await near.restart("KILL");
  held.delete(stop);
  await ended(thread);
  const retried = last(stop).arguments;
  required("a stop owed across restart uses the same key and run", !!await stopped("deadline", given.taskId) && retried.clientRequestId === key && retried.runId === child.runs[0].id && !retried.stop);
}

try {
  far = await openLab(binary, String(+port + 1), { settings });
  await new Promise((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  const target = { environmentId: (await far.describe()).environmentId, projectId: "p" };
  await near.must("peerLinks.link", { url: "http://127.0.0.1:" + proxy.address().port, access: "full-access", pairingCode: await linkCode(there, far.server.token, "full-access") });
  await notSent(target);
  await recovered(target);
  await delayedReply(target);
  await postCommitError(target);
  await cancelledBeforeReply(target);
  await followUps(target);
  await lateCancel(target);
  await blockedWait(target);
  await restartedChild(target);
  await deadlines(target);
} catch (error) {
  check("remote recovery checks completed", false, error.stack);
} finally {
  proxy.close();
  proxy.closeAllConnections();
  state.close();
  await near.stop();
  if (far) {
    await far.stop();
    rmSync(far.root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  }
  finish(near.root);
}
