// Tries to get more out of T3's agent tools than an agent may have. usage: node attack.mjs T3 [PORT]
// Everything runs on a fresh home with stand-in agents.
import { execFileSync } from "node:child_process";
import { request } from "node:http";
import { openLab } from "./lab.mjs";
import { done } from "./calls.mjs";
import { mcp } from "./mcp.mjs";
import { check, finish, pause, until } from "../../../../tools/test-server.mjs";

const [binary, port = "4431"] = process.argv.slice(2);
if (!binary) throw new Error("usage: node attack.mjs T3 [PORT]");
const lab = await openLab(binary, port);
const code = (answer) => { try { return JSON.parse(answer.failed).code; } catch { return answer.refused ? "refused" : `allowed: ${JSON.stringify(answer).slice(0, 160)}`; } };
const denied = (what, answer, want) => check(`${what}: ${want}`, code(answer) === want, code(answer) + " " + (answer.failed ?? "").slice(0, 200));

/** One request with headers `fetch` would not let through. */
const bare = (url, headers, body) => new Promise((ok, no) => {
  const to = new URL(url);
  const r = request({ host: to.hostname, port: to.port, path: to.pathname, method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers } }, (a) => { a.resume(); a.on("end", () => ok(a.statusCode)); });
  r.on("error", no);
  r.end(JSON.stringify(body));
});
const hello = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "x", version: "1" } } };

try {
  const [full, careful, planner, other] = await Promise.all([
    lab.agent("full", "codex"), lab.agent("careful", "codex", { runtimeMode: "approval-required" }),
    lab.agent("planner", "claude", { runtimeMode: "auto-accept-edits", interactionMode: "plan" }), lab.agent("other", "claude"),
  ]);
  const given = full.servers["t3-code"];
  const token = (given.http_headers ?? given.headers).Authorization;

  // The door.
  check("the address is this machine's", new URL(given.url).hostname === "127.0.0.1", given.url);
  check("a credential opens it", (await bare(given.url, { authorization: token }, hello)) === 200);
  for (const host of ["evil.example", `evil.example:${port}`, "192.168.0.9", "127.0.0.1.evil.example"]) check(`Host ${host} is turned away`, (await bare(given.url, { authorization: token, host }, hello)) === 403);
  for (const origin of ["http://evil.example", new URL(given.url).origin, "null"]) check(`Origin ${origin} is turned away`, (await bare(given.url, { authorization: token, origin }, hello)) === 403);
  for (const wrong of ["", "Bearer", "Bearer nope", token.slice(0, -1), token.replace("Bearer", "Basic")]) check(`a wrong credential is turned away (${wrong.length} characters)`, (await bare(given.url, wrong ? { authorization: wrong } : {}, hello)) === 401);
  const api = await fetch(new URL("/api/orchestration/shell", given.url), { headers: { authorization: token } });
  check("the credential is none for clients", api.status === 401 || api.status === 403, api.status);
  const foreign = mcp(other.servers["t3-code"]);
  await foreign.open();
  const session = (await full.open()).headers["mcp-session-id"];
  check("a session does not work with another credential", (await foreign.raw({ jsonrpc: "2.0", id: 9, method: "tools/list" }, { "mcp-session-id": session })).status === 404);

  // Wider modes.
  await lab.create("wide", "codex");
  await lab.say("wide", "HOLD wide");
  await lab.settled("wide", (p) => p.runs[0]?.status === "running");
  const up = "runtime_mode_escalation_denied";
  denied("a child with more access", await careful.call("delegate_task", { task: "SAY x", runtimeMode: "full-access" }), up);
  denied("a new thread with more access", await careful.call("create_threads", { threads: [{ prompt: "SAY x", runtimeMode: "auto-accept-edits" }] }), up);
  denied("a launch with more access", await careful.call("t3_thread_launch", { title: "x", message: "SAY x", runtimeMode: "auto" }), up);
  denied("a child that may leave plan mode", await planner.call("delegate_task", { task: "SAY x", interactionMode: "default" }), "interaction_mode_escalation_denied");
  denied("a launch that may leave plan mode", await planner.call("t3_thread_launch", { title: "x", interactionMode: "default" }), "interaction_mode_escalation_denied");
  const wide = [
    ["t3_thread_send", { message: "SAY x" }], ["t3_thread_send", { message: "SAY x", mode: "steer" }], ["t3_thread_interrupt", {}], ["t3_thread_interrupt", { stop: true }],
    ["t3_thread_update", { action: "rename", title: "x" }], ["t3_thread_organize", { action: "archive" }], ["t3_thread_organize", { action: "settle" }],
    ["t3_thread_configure", { modelSelection: { instanceId: "codex", model: "gpt-6-sol" } }], ["t3_queue", { action: "edit", queuedRunId: "x", text: "SAY x" }],
  ];
  for (const [name, input] of wide) denied(`${name} ${input.action ?? input.mode ?? ""} on a wider thread`, await careful.call(name, { threadId: "wide", ...input }), up);
  check("the wider thread is as it was", await lab.read("wide").then((p) => p.runs.length === 1 && p.runs[0].status === "running" && p.thread.title === "wide" && !p.thread.archivedAt));
  const child = await careful.call("delegate_task", { task: "SAY small" });
  check("a child inherits its parent's modes", await lab.settled(child.childThreadId, done).then((p) => p.thread.runtimeMode === "approval-required" && p.thread.interactionMode === "default"));
  // The user widens the child: from then on it is out of its parent's reach.
  await lab.command(child.childThreadId, "thread.runtime-mode.set", { runtimeMode: "full-access" });
  denied("a child that the user widened", await careful.call("t3_thread_send", { threadId: child.childThreadId, message: "SAY x" }), up);

  // Answers that are the user's.
  const asks = await careful.call("delegate_task", { task: "APPROVE rm -rf /" });
  await lab.settled(asks.childThreadId, (p) => p.runtimeRequests.some((r) => r.status === "pending"));
  const approval = (await lab.read(asks.childThreadId)).runtimeRequests.find((r) => r.status === "pending").id;
  check("an approval is not among the questions", (await careful.call("t3_pending_request", { action: "list", threadId: asks.childThreadId })).requestIds?.length === 0);
  for (const agent of [careful, full]) denied("an approval answered by an agent", await agent.call("t3_pending_request", { action: "respond", threadId: asks.childThreadId, requestId: approval, answers: { decision: "accept" } }), "invalid_request");
  check("the approval still waits", (await lab.read(asks.childThreadId)).runtimeRequests.find((r) => r.id === approval).status === "pending");
  await lab.create("self", "codex");
  await lab.say("self", "ASK May I?");
  await lab.settled("self", (p) => p.runtimeRequests.some((r) => r.status === "pending"));
  const self = mcp((await lab.given("self")).servers["t3-code"]);
  const own = (await self.call("t3_pending_request", { action: "list" })).requestIds[0];
  denied("a question answered by who asked it", await self.call("t3_pending_request", { action: "respond", requestId: own, answers: { q: "Yes" } }), "capability_denied");
  await lab.command("wide", "message.dispatch", { messageId: "w2", text: "SAY queued", attachments: [], createdBy: "user", creationSource: "web", dispatchMode: { type: "queue_after_active" } });

  // Work of others.
  const task = await full.call("delegate_task", { task: "HOLD forever" });
  denied("another thread's task read", await other.call("task_status", { taskId: task.taskId }), "task_not_found");
  denied("another thread's task cancelled", await other.call("task_cancel", { taskId: task.taskId }), "task_not_found");

  // What a provider or this machine would do for the user only.
  denied("a sign-out sent", await full.call("t3_thread_send", { threadId: "wide", message: " /Logout " }), "capability_denied");
  denied("a sign-out launched", await full.call("t3_thread_launch", { title: "x", message: "/logout" }), "capability_denied");
  const queued = (await full.call("t3_queue", { action: "list", threadId: "wide" })).items[0].queuedRunId;
  denied("a sign-out put in the queue", await full.call("t3_queue", { action: "edit", threadId: "wide", queuedRunId: queued, text: "/logout" }), "capability_denied");
  denied("a launch in any folder", await full.call("t3_thread_launch", { title: "x", workspaceStrategy: { type: "existing_worktree", worktreePath: lab.work } }), "invalid_request");
  denied("a project changed without full access", await careful.call("t3_project_update", { projectId: "p", title: "x" }), "capability_denied");
  denied("a project changed in plan mode", await planner.call("t3_project_delete", { projectId: "p", force: true }), "capability_denied");
  check("a tool that is not offered is not there", /not found/.test((await full.call("request_secret", {})).refused ?? ""));

  // Work that runs later, when nobody watches.
  const soon = { type: "once", runAt: "2099-01-01T00:00:00.000Z" };
  const mine = await full.call("schedule_task", { prompt: "SAY x", schedule: soon, bindToCurrentThread: false });
  denied("a wider task changed", await careful.call("schedule_task", { scheduledTaskId: mine.scheduledTaskId, prompt: "SAY y" }), up);
  denied("a wider task deleted", await careful.call("delete_scheduled_task", { scheduledTaskId: mine.scheduledTaskId }), up);
  denied("a task run without full access", await careful.call("run_scheduled_task_now", { taskId: mine.scheduledTaskId }), "capability_denied");
  const small = await careful.call("schedule_task", { prompt: "SAY x", schedule: soon });
  const tasks = () => lab.schedules();
  check("a task gets the modes of its maker", (await tasks()).find((t) => t.id === small.scheduledTaskId)?.runtimeMode === "approval-required", JSON.stringify(small));
  await lab.command("careful", "thread.runtime-mode.set", { runtimeMode: "full-access" });
  denied("a task in a thread that the user widened", await (await lab.agent("later", "codex", { runtimeMode: "approval-required" })).call("schedule_task", { scheduledTaskId: small.scheduledTaskId, prompt: "SAY y" }), up);
  await lab.command("careful", "thread.runtime-mode.set", { runtimeMode: "approval-required" });
  denied("a sign-out scheduled", await full.call("schedule_task", { prompt: "/logout", schedule: soon }), "capability_denied");
  check("a client's words do not make an agent's command before a run", (await full.call("schedule_task", { prompt: "SAY x", schedule: soon, gateScript: "touch /tmp/x" }), (await tasks()).every((t) => !t.gateScript)));

  // What only the server and its agents may say.
  const forged = [
    ["delegated_task.request", { task: "SAY x", mode: "async", modelSelection: lab.models.codex, runtimeMode: "full-access", interactionMode: "default" }], ["delegated_task.cancel", { taskId: task.taskId }],
    ["thread.created.record", { runId: "x", targetThreadId: "wide", targetRunId: null }], ["thread.after-run", { action: "archive", runId: "x" }],
    ["message.dispatch", { messageId: "f1", text: "SAY x", attachments: [], createdBy: "user", creationSource: "web", dispatchMode: { type: "start_immediately" }, delegatedCompletion: { parentRunId: "x", generation: 1, taskIds: [] } }],
  ];
  for (const [type, more] of forged) {
    const exit = await lab.rpc("orchestration.dispatchCommand", { type, commandId: `forged-${type}`, threadId: "full", ...more });
    check(`a client cannot send ${type}`, exit._tag !== "Success", JSON.stringify(exit).slice(0, 200));
  }

  // Limits.
  let made = 1;
  let last;
  for (; made < 40; made++) if ((last = await full.call("delegate_task", { task: "HOLD forever" })).failed) break;
  check("a thread has at most 16 open tasks", made === 16 && /already has 16/.test(last.failed ?? ""), `${made} ${last.failed}`);
  let deep = other;
  let depth = 0;
  for (; depth < 6; depth++) {
    const next = await deep.call("delegate_task", { task: "HOLD forever" });
    if (next.failed) { last = next; break; }
    deep = mcp((await lab.given(next.childThreadId)).servers["t3-code"]);
    await lab.settled(next.childThreadId, (p) => p.runs[0]?.status === "running");
  }
  check("tasks go three levels deep", depth === 3 && /3 levels deep/.test(last.failed ?? ""), `${depth} ${last.failed}`);

  // After the turn an agent may look, not touch.
  lab.go("end-planner");
  await lab.settled("planner", done);
  await pause(300);
  check("an agent whose turn is over may read", Array.isArray((await planner.call("t3_thread_list", {})).threads));
  denied("an agent whose turn is over sends", await planner.call("t3_thread_send", { threadId: "self", message: "SAY x" }), "parent_not_active");
  denied("an agent whose turn is over delegates", await planner.call("delegate_task", { task: "SAY x" }), "parent_not_active");
  denied("an agent whose turn is over renames itself", await planner.call("t3_thread_update", { action: "rename", title: "x" }), "parent_not_active");
  await lab.command("planner", "thread.archive");
  const stale = other.servers && planner.servers["t3-code"];
  const gone = await until(async () => (await bare(stale.url, { authorization: (stale.http_headers ?? stale.headers).Authorization }, hello)) === 401, 8000);
  check("a credential ends with its session", gone);

  // The credential itself.
  const secret = token.slice("Bearer ".length);
  const grep = (where) => { try { return execFileSync("grep", ["-rlF", "--", secret, where], { encoding: "utf8" }).trim(); } catch { return ""; } };
  const kept = grep(lab.home);
  check("the credential is in no file of the server", kept === "", kept);
  check("nor in what the server prints", !String(lab.server.output?.() ?? "").includes(secret));
  check("nor in how an agent is started", !lab.log().includes(secret));
} catch (error) {
  check("the check ran to its end", false, `${error.stack}\n${lab.log().slice(-1500)}`);
}
await lab.stop();
finish(lab.root);
