// Builds the same state on any server: projects, threads, and every command that needs no
// provider. usage: node scenario.mjs ORIGIN TOKEN_FILE WORK_DIR [PREFIX]
// Prints one JSON line per command with its exit.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { bearer, connect } from "./client.mjs";

const [origin, tokenFile, work, prefix = "s"] = process.argv.slice(2);
const client = await connect(origin, await bearer(origin, tokenFile));
let step = 0;
const commandId = () => `${prefix}-command-${++step}`;
const print = (name, exit) => console.log(JSON.stringify({ name, exit }));

const project = (n, mutation) =>
  client
    .call("projects.mutate", { commandId: commandId(), projectId: `${prefix}-project-${n}`, ...mutation })
    .then((exit) => print(mutation.type, exit));
const thread = (n, command) =>
  client
    .call("orchestration.dispatchCommand", {
      commandId: commandId(),
      threadId: `${prefix}-thread-${n}`,
      ...command,
    })
    .then((exit) => print(command.type, exit));

for (const n of [1, 2]) {
  mkdirSync(join(work, `${prefix}-p${n}`), { recursive: true });
  await project(n, { type: "project.create", title: `Project ${n}`, workspaceRoot: join(work, `${prefix}-p${n}`) });
}
await project(1, { type: "project.update", title: "Renamed", scripts: [] });

const modelSelection = { instanceId: "codex", model: "gpt-5.4-mini" };
for (let n = 1; n <= 12; n++) {
  await thread(n, {
    type: "thread.create",
    createdBy: "user",
    creationSource: "web",
    projectId: `${prefix}-project-${n % 2 ? 1 : 2}`,
    title: `Thread ${n}`,
    modelSelection,
    runtimeMode: n % 3 ? "full-access" : "approval-required",
    interactionMode: n === 4 ? "plan" : "default",
    branch: n === 5 ? "feature" : null,
    worktreePath: null,
  });
}
await thread(1, { type: "thread.metadata.update", title: "Renamed thread" });
await thread(1, { type: "thread.metadata.update", branch: "topic/x" });
await thread(2, { type: "thread.archive" });
await thread(3, { type: "thread.archive" });
await thread(3, { type: "thread.unarchive" });
await thread(4, { type: "thread.delete" });
await thread(5, { type: "thread.pin", orderKey: "a0" });
await thread(6, { type: "thread.pin" });
await thread(6, { type: "thread.unpin" });
await thread(7, { type: "thread.settle" });
await thread(8, { type: "thread.settle" });
await thread(8, { type: "thread.unsettle", reason: "user" });
await thread(9, { type: "thread.snooze", snoozedUntil: "2099-01-01T00:00:00.000Z" });
await thread(10, { type: "thread.snooze", snoozedUntil: "2099-01-01T00:00:00.000Z" });
await thread(10, { type: "thread.unsnooze", reason: "user" });
await thread(1, { type: "thread.visit", visitedAt: "2099-01-01T00:00:00.000Z", opened: true });
await thread(5, { type: "thread.visit", visitedAt: "2026-12-01T00:00:00.000Z" });
await thread(11, { type: "thread.model-selection.set", modelSelection: { instanceId: "codex", model: "gpt-5.4", options: [{ id: "reasoningEffort", value: "low" }] } });
await thread(11, { type: "thread.runtime-mode.set", runtimeMode: "auto-accept-edits" });
await thread(11, { type: "thread.interaction-mode.set", interactionMode: "plan" });
// Repeats and refusals.
await thread(11, { type: "thread.interaction-mode.set", interactionMode: "plan" });
await thread(2, { type: "thread.archive" });
await thread(4, { type: "thread.pin" });
await thread(99, { type: "thread.pin" });
await thread(1, { type: "thread.snooze", snoozedUntil: "2020-01-01T00:00:00.000Z" });
await thread(1, { type: "run.interrupt", runId: "no-such-run" });
step -= 1;
await thread(1, { type: "thread.pin" });
await project(3, { type: "project.delete" });
await project(3, { type: "project.create", title: "Clash", workspaceRoot: join(work, `${prefix}-p1`) });
client.close();
