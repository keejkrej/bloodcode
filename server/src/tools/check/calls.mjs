// Calls the thread, project and worktree tools in one fixed order and keeps every answer.
// `compare.mjs` runs it against the official server and ours.
import { pause, until } from "../../../../tools/test-server.mjs";

const over = (run) => ["completed", "failed", "interrupted", "cancelled"].includes(run.status);
export const done = (p) => p.runs.length > 0 && p.runs.every(over);

/** `keep(name, answer)` stores an answer and returns it. */
export async function callEverything(lab, keep) {
  const call = async (agent, name, input, as = name) => keep(as, await agent.call(name, input));
  // A finished thread to look at, one below the caller's modes, one with a question, one at work.
  await lab.create("two", "claude", { title: "Fix the [oven] door" });
  await lab.say("two", "SAY The hinge was loose.");
  await lab.settled("two", done);
  await lab.say("two", "FAIL out of flour");
  await lab.settled("two", (p) => p.runs.length === 2 && done(p));
  await lab.create("low", "codex", { runtimeMode: "approval-required", title: "Careful" });
  await lab.say("low", "SAY careful answer");
  await lab.settled("low", done);
  await lab.create("asks", "codex", { title: "Asks" });
  await lab.say("asks", "ASK Blue or red?");
  await lab.settled("asks", (p) => p.runtimeRequests.some((r) => r.status === "pending"));
  await lab.create("busy", "codex", { title: "Busy" });
  await lab.say("busy", "HOLD busy");
  await lab.settled("busy", (p) => p.runs[0]?.status === "running");
  // Lists are in the order of the last change, and a turn that begins still changes its thread.
  await pause(800);
  await lab.create("idle", "codex", { title: "Idle" });
  await lab.command("idle", "thread.snooze", { snoozedUntil: "2099-01-01T00:00:00.000Z" });
  await lab.create("old", "codex", { title: "Old" });
  await lab.command("old", "thread.archive");
  const me = await lab.agent("me", "codex", { title: "Caller" });
  await pause(400);
  const careful = await lab.agent("careful", "codex", { runtimeMode: "approval-required", title: "Careful caller" });

  // Reading.
  await call(me, "t3_thread_list", {}, "list");
  await call(me, "t3_thread_list", { limit: 2, cursor: 1 }, "list page");
  await call(me, "t3_thread_list", { statuses: ["failed", "running"] }, "list by status");
  await call(me, "t3_thread_list", { titleContains: "OVEN", allProjects: true }, "list by title");
  await call(me, "t3_thread_list", { snoozed: true }, "list snoozed");
  await call(me, "t3_thread_list", { archived: true }, "list archived");
  await call(me, "t3_thread_list", { settled: true }, "list settled");
  await call(me, "t3_thread_list", { projectId: "none" }, "list of no project");
  await call(me, "t3_thread_list", { clientRequestId: "none" }, "list by key");
  await call(me, "t3_thread_read", { threadId: "two" }, "read");
  await call(me, "t3_thread_read", { threadId: "two", view: "activity", limit: 3, runLimit: 5 }, "read activity");
  await call(me, "t3_thread_read", { threadId: "two", view: "activity", afterPosition: 0, limit: 2 }, "read after");
  await call(me, "t3_thread_read", { threadId: "two", view: "activity", beforePosition: 3, limit: 2 }, "read before");
  const said = await call(me, "t3_thread_read", { threadId: "two", maxCharsPerItem: 5 }, "read short");
  const item = said.items?.at(-1);
  await call(me, "t3_thread_read", { threadId: "two", itemId: item?.itemId ?? "x", textOffset: 5, maxCharsPerItem: 6 }, "read one item");
  await call(me, "t3_thread_read", { threadId: "two", itemId: "nothing" }, "read a missing item");
  await call(me, "t3_thread_read", { threadId: "asks", view: "activity" }, "read a question");
  await call(me, "t3_thread_read", { threadId: "nobody" }, "read nobody");
  await call(me, "t3_thread_read", { threadId: "t3-thread://v1/two" }, "read a link");
  await call(careful, "t3_thread_read", { threadId: "two" }, "read from below");
  await call(me, "t3_thread_search", { query: "hinge" }, "search");
  await call(me, "t3_thread_search", { query: "zzz" }, "search nothing");
  await call(me, "t3_project_list", {}, "projects");
  await call(me, "t3_project_read", { projectId: "p" }, "project");
  await call(me, "t3_project_read", { projectId: "none" }, "no project");
  await call(me, "t3_environment_read", {}, "environment");
  await call(me, "t3_worktree_status", {}, "worktree status");
  await call(me, "t3_worktree_list", {}, "worktree list");
  await call(me, "t3_worktree_list", { threadId: "nobody" }, "worktree list of nobody");
  await call(me, "send_to_user", { message: "Look at **this**." }, "send to user");

  // Changing threads.
  await call(me, "t3_thread_update", { action: "rename", title: "Caller, renamed\nsecond line" }, "rename");
  await call(me, "t3_thread_update", { action: "rename", threadId: "two" }, "rename without a title");
  await call(me, "t3_thread_update", { action: "rename", threadId: "nobody", title: "x" }, "rename nobody");
  await call(careful, "t3_thread_update", { action: "rename", threadId: "two", title: "x" }, "rename from below");
  await call(me, "t3_thread_update", { action: "regenerate_title", threadId: "two" }, "new title");
  for (const action of ["pin", "unpin", "snooze", "unsnooze", "settle", "unsettle", "archive", "unarchive", "mark_unread"])
    await call(me, "t3_thread_organize", { threadId: "low", action }, `organize ${action}`);
  await call(me, "t3_thread_organize", { action: "settle" }, "organize settle itself");
  await call(me, "t3_thread_configure", {}, "configure read");
  await call(me, "t3_thread_configure", { threadId: "low", modelSelection: { instanceId: "codex", model: "gpt-6-luna" } }, "configure");
  await call(me, "t3_thread_configure", { threadId: "low", modelSelection: { instanceId: "none", model: "x" } }, "configure a missing provider");
  await call(careful, "t3_thread_configure", { threadId: "two", modelSelection: { instanceId: "codex", model: "gpt-6-luna" } }, "configure from below");

  // Sending, waiting, stopping.
  await call(me, "t3_thread_send", { threadId: "low", message: "SAY sent", clientRequestId: "s1" }, "send");
  await call(me, "t3_thread_send", { threadId: "low", message: "SAY sent", clientRequestId: "s1" }, "send again");
  await call(me, "t3_thread_send", { threadId: "low", message: "SAY other", clientRequestId: "s1" }, "send another with the same key");
  await call(me, "t3_thread_wait", { threadId: "low" }, "wait");
  await call(me, "t3_thread_wait", { threadId: "busy", timeoutMs: 200 }, "wait in vain");
  await call(me, "t3_thread_wait", { threadId: "idle" }, "wait for nothing");
  await call(me, "t3_thread_wait", { threadId: "busy", timeoutMs: 90000 }, "wait too long");
  await call(me, "t3_thread_wait", { threadId: "busy", runId: "none" }, "wait for no run");
  await call(me, "t3_thread_wait", { threadId: "asks", timeoutMs: 300 }, "wait for a question");
  await call(me, "t3_thread_send", { threadId: "busy", message: "SAY queued one", mode: "queue" }, "queue");
  await call(me, "t3_thread_send", { threadId: "busy", message: "SAY queued two", mode: "queue" }, "queue two");
  const queue = await call(me, "t3_queue", { action: "list", threadId: "busy" }, "queue list");
  const [first, second] = (queue.items ?? []).map((i) => i.queuedRunId);
  await call(me, "t3_queue", { action: "read", threadId: "busy", queuedRunId: first ?? "x" }, "queue read");
  await call(me, "t3_queue", { action: "read", threadId: "busy", queuedRunId: "none" }, "queue read nothing");
  await call(me, "t3_queue", { action: "edit", threadId: "busy", queuedRunId: first ?? "x", text: "SAY edited" }, "queue edit");
  await call(me, "t3_queue", { action: "reorder", threadId: "busy", queuedRunId: second ?? "x", beforeRunId: first ?? "x" }, "queue reorder");
  await call(me, "t3_queue", { action: "edit", threadId: "busy" }, "queue edit without a run");
  await call(careful, "t3_queue", { action: "cancel", threadId: "busy", queuedRunId: second ?? "x" }, "queue cancel from below");
  await call(me, "t3_queue", { action: "cancel", threadId: "busy", queuedRunId: second ?? "x" }, "queue cancel");
  await call(me, "t3_queue", { action: "list", threadId: "busy" }, "queue list after");
  await call(careful, "t3_thread_send", { threadId: "busy", message: "SAY no" }, "send from below");
  await call(me, "t3_thread_send", { threadId: "nobody", message: "x" }, "send to nobody");
  const asked = await call(me, "t3_pending_request", { action: "list", threadId: "asks" }, "requests");
  const requestId = asked.requestIds?.[0] ?? "x";
  await call(me, "t3_pending_request", { action: "read", threadId: "asks" }, "request read without an id");
  const question = await call(me, "t3_pending_request", { action: "read", threadId: "asks", requestId }, "request read");
  await call(careful, "t3_pending_request", { action: "respond", threadId: "asks", requestId, answers: {} }, "answer from below");
  await call(me, "t3_pending_request", { action: "respond", threadId: "asks", requestId: "none", answers: {} }, "answer nothing");
  await call(me, "t3_pending_request", { action: "respond", threadId: "asks", requestId, answers: { [question.questions?.[0]?.id ?? "x"]: "Blue" } }, "answer");
  await lab.settled("asks", done);
  await call(me, "t3_pending_request", { action: "read", threadId: "asks", requestId }, "request read later");
  await call(me, "t3_thread_interrupt", { threadId: "idle" }, "interrupt nothing");
  await call(careful, "t3_thread_interrupt", { threadId: "busy" }, "interrupt from below");
  await call(me, "t3_thread_interrupt", { threadId: "busy", reason: "enough" }, "interrupt");
  await until(async () => (await lab.read("busy")).runs[0].status === "interrupted", 5000);
  await pause(800);
  await call(me, "t3_thread_interrupt", { threadId: "busy", stop: true }, "stop");

  // New threads.
  const made = await call(me, "create_threads", { threads: [{ title: "Child A", prompt: "SAY a" }, { prompt: "SAY a much longer prompt line which goes on and on until it is well past the eighty characters" }, {}], clientRequestId: "c1" }, "create");
  await lab.settled(made.threads[0].threadId, (p) => p.runs[0]?.status === "completed");
  await call(me, "create_threads", { threads: [{ title: "Child A", prompt: "SAY a" }], clientRequestId: "c1" }, "create again");
  await call(careful, "create_threads", { threads: [{ prompt: "SAY a", runtimeMode: "full-access" }] }, "create wider");
  await call(me, "create_threads", { threads: [{ prompt: "SAY a", target: { model: "nope" } }] }, "create with no such model");
  for (const t of made.threads ?? []) if (t.runId) await lab.settled(t.threadId, done);
  const launched = await call(me, "t3_thread_launch", { title: "Launched", message: "SAY launched", clientRequestId: "l1" }, "launch");
  await lab.settled(launched.threadId, (p) => p.runs[0]?.status !== "preparing");
  await call(me, "t3_thread_launch", { title: "Launched", message: "SAY launched", clientRequestId: "l1" }, "launch again");
  await call(me, "t3_thread_list", { clientRequestId: "l1" }, "list the launched");
  await call(me, "t3_thread_launch", { title: "In a worktree", workspaceStrategy: { type: "worktree", branch: "side" } }, "launch in a worktree");
  await call(me, "t3_thread_launch", { title: "x", workspaceStrategy: { type: "worktree", baseRef: "nope" } }, "launch from nowhere");
  await call(me, "t3_thread_launch", { title: "x", workspaceStrategy: { type: "existing_worktree", worktreePath: "/tmp" } }, "launch elsewhere");
  await call(me, "t3_thread_launch", { title: "x", projectId: "none" }, "launch in no project");
  await call(me, "t3_thread_launch", { title: "x", generateTitle: true }, "launch without a message");
  await call(careful, "t3_thread_launch", { title: "x", message: "SAY x", runtimeMode: "full-access" }, "launch wider");
  await call(careful, "t3_thread_launch", { title: "x", modelSelection: { instanceId: "claudeAgent", model: "claude-haiku-5-5" } }, "launch with a model");
  await call(me, "t3_thread_launch", { title: "x", modelSelection: { instanceId: "codex", model: "nope" } }, "launch with no such model");
  if (launched.threadId) await lab.settled(launched.threadId, done);
  await pause(500);
  await call(me, "t3_worktree_list", { refKind: "local" }, "worktree list local");

  // Work that runs later.
  const daily = { type: "fixed_time", timeOfDay: "09:30", weekdays: [1] };
  await call(me, "schedule_task", { prompt: "SAY x" }, "schedule without a time");
  await call(me, "schedule_task", { prompt: "SAY x", schedule: { type: "once", runAt: "2001-01-01T00:00:00.000Z" } }, "schedule in the past");
  const bound = await call(me, "schedule_task", { prompt: "SAY by itself\nmore", schedule: { type: "interval", everyMs: 86400000 }, sendMode: "auto" }, "schedule here");
  const apart = await call(me, "schedule_task", { prompt: "SAY apart", title: "Daily\nx", schedule: daily, bindToCurrentThread: false, enabled: false, clientRequestId: "s1" }, "schedule apart");
  await call(me, "schedule_task", { prompt: "SAY apart", title: "Daily", schedule: daily, bindToCurrentThread: false, enabled: false, clientRequestId: "s1" }, "schedule again");
  const id = apart.scheduledTaskId ?? "x";
  await call(me, "list_scheduled_tasks", {}, "schedules");
  await call(me, "list_scheduled_tasks", { scheduledTaskId: id }, "schedules one");
  await call(me, "list_scheduled_tasks", { projectId: "none" }, "schedules of no project");
  await call(me, "schedule_task", { scheduledTaskId: id, freshSession: true, enabled: true }, "schedule fresh");
  await call(me, "schedule_task", { scheduledTaskId: id, bindToCurrentThread: true, title: " " }, "schedule bound");
  await call(me, "schedule_task", { scheduledTaskId: id, bindToCurrentThread: false, freshSession: true }, "schedule both ways");
  await call(me, "schedule_task", { scheduledTaskId: id, bindToCurrentThread: false, prompt: "SAY elsewhere" }, "schedule unbound");
  await call(me, "schedule_task", { scheduledTaskId: "none", enabled: false }, "schedule nothing");
  await call(careful, "schedule_task", { scheduledTaskId: id, enabled: false }, "schedule from below");
  const stored = (await lab.schedules()).map(({ id, ...t }) => t).sort((a, b) => (a.title < b.title ? -1 : 1));
  keep("schedules stored", stored);
  await call(me, "run_scheduled_task_now", { taskId: "none" }, "schedule run nothing");
  const ran = await call(me, "run_scheduled_task_now", { taskId: id }, "schedule run");
  if (ran.threadId) await lab.settled(ran.threadId, done);
  await call(me, "delete_scheduled_task", { scheduledTaskId: id }, "schedule delete");
  await call(me, "delete_scheduled_task", { scheduledTaskId: id }, "schedule delete again");
  await call(me, "delete_scheduled_task", { scheduledTaskId: bound.scheduledTaskId ?? "x" }, "schedule delete bound");
  await call(me, "t3_thread_send", { threadId: "low", message: "SAY afresh", freshContext: true }, "send afresh");
  await lab.settled("low", done);

  // Projects, which only a full-access caller may change.
  await call(careful, "t3_project_create", { title: "x", workspaceRoot: lab.work }, "project from below");
  const project = await call(me, "t3_project_create", { title: "Pantry", workspaceRoot: lab.work }, "project create");
  await call(me, "t3_project_create", { title: "Pantry", workspaceRoot: lab.work }, "project create again");
  await call(me, "t3_project_create", { title: "x", workspaceRoot: `${lab.work}/missing` }, "project create nowhere");
  await call(me, "t3_project_update", { projectId: project.id ?? "x", title: "Larder" }, "project update");
  await call(me, "t3_project_update", { projectId: "none", title: "Larder" }, "project update nothing");
  await call(careful, "t3_project_delete", { projectId: project.id ?? "x" }, "project delete from below");
  await call(me, "t3_project_delete", { projectId: "p" }, "project delete with threads");
  await call(me, "t3_project_delete", { projectId: project.id ?? "x" }, "project delete");
  // Ids that name no thread, but nearly do.
  const here = (await lab.describe()).environmentId;
  const hash = "0f".repeat(32);
  for (const id of ["mcp:pie", `mcp:launch:${hash}`, "thread:delegated-task:command%3Amcp%3Atart", "th:in%20link"]) await lab.create(id, "codex", { title: "Near" });
  const near = { gone: "nobody", bare: "pie", hash, context: "thread_mcp:pie", "context bare": "thread_pie", child: "thread:delegated-task:command:mcp:tart", "child none": "thread:delegated-task:command:mcp:none",
    link: `t3-thread://v2/${here}/mcp:pie`, markdown: `[Near](t3-thread://v2/${here}/th:in%2520link)`, "old link": "t3-thread://v1/two", hosted: `https://app.t3.codes/threads/${here}/mcp%3Apie`, "link elsewhere": "t3-thread://v2/other/two", "this machine": here };
  for (const [name, id] of Object.entries(near)) {
    await call(me, "t3_thread_read", { threadId: id }, `near read ${name}`);
    await call(me, "t3_thread_send", { threadId: id, message: "SAY x" }, `near send ${name}`);
    await call(me, "t3_pending_request", { action: "list", threadId: id }, `near request ${name}`);
  }
  const [child] = made.threads ?? [];
  for (const [name, id] of [["me", "me"], ["low", "low"], ["asks", "asks"], ["busy", "busy"], ["child", child?.threadId], ["launched", launched.threadId]]) if (id) keep(`thread ${name}`, await lab.read(id));
}
