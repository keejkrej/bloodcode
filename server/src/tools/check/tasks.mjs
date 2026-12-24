// Delegates in every way and keeps the answers. `compare.mjs` runs it against the official server
// and ours; `work.mjs` checks what follows from them.
import { pause } from "../../../../tools/test-server.mjs";
import { done } from "./calls.mjs";

/** `keep(name, answer)` stores an answer and returns it. */
export async function delegateEverything(lab, keep) {
  const parent = await lab.agent("parent", "codex");
  const over = async (task) => { await lab.settled(task.childThreadId, done); await pause(500); };
  const first = keep("async", await parent.call("delegate_task", { task: "SAY first result", title: "First" }));
  await over(first);
  keep("status of a finished task", await parent.call("task_status", { taskId: first.taskId }));
  keep("wait", await parent.call("delegate_task", { task: "SAY second result", mode: "wait", role: "review" }));
  keep("wait for a failure", await parent.call("delegate_task", { task: "FAIL no flour", mode: "wait" }));
  const slow = keep("wait too short", await parent.call("delegate_task", { task: "HOLD never", mode: "wait", timeoutMs: 2000 }));
  keep("cancel", await parent.call("task_cancel", { taskId: slow.taskId }));
  await over(slow);
  keep("status of a cancelled task", await parent.call("task_status", { taskId: slow.taskId }));
  keep("cancel again", await parent.call("task_cancel", { taskId: slow.taskId }));
  const asks = await parent.call("delegate_task", { task: "ASK Blue or red?" });
  await lab.settled(asks.childThreadId, (p) => p.runtimeRequests.some((r) => r.status === "pending"));
  keep("status of a task that asks", await parent.call("task_status", { taskId: asks.taskId }));
  const apart = keep("worktree", await parent.call("delegate_task", { task: "SAY apart", isolation: "worktree", mode: "wait" }));
  await over(apart);
  const child = await lab.read(first.childThreadId);
  keep("child", { thread: child.thread, runs: child.runs, messages: child.messages.map((m) => [m.role, m.text, m.createdBy, m.creationSource]) });
  keep("child apart", { ...(await lab.read(apart.childThreadId)).thread });
  keep("no such model", await parent.call("delegate_task", { task: "x", target: { providerInstanceId: "codex", model: "nope" } }));
  keep("no such provider", await parent.call("delegate_task", { task: "x", target: { providerInstanceId: "nope" } }));
  keep("wider", await (await lab.agent("small", "codex", { runtimeMode: "approval-required" })).call("delegate_task", { task: "x", runtimeMode: "full-access" }));
  keep("same key twice", (await parent.call("delegate_task", { task: "SAY once", clientRequestId: "k", mode: "wait" })).taskId === (await parent.call("delegate_task", { task: "SAY once", clientRequestId: "k", mode: "wait" })).taskId);
}
