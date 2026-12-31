// node tools/claude-workflow-check.mjs BINARY PORT
// A local stand-in for Claude Code. The parent answers twice while its workflow is still busy.
import fs from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { check, finish, makeRoot, startServer, until, windows } from "./test-server.mjs";

const session_id = "session-1", task_id = "w1", tool_use_id = "launch-1";
const runId = "wf_abcd-123", workflowName = "check-port";
const dir = (config) => path.join(config, "projects", "-repo", session_id, "subagents", "workflows", runId);

async function standIn(args) {
  if (args.includes("--version")) return console.log("2.1.358 (Claude Code)");
  if (args[0] === "auth") return console.log('{"loggedIn":true}');
  if (!args.includes("--input-format")) return;
  const send = (frame) => console.log(JSON.stringify({ session_id, ...frame }));
  const transcriptDir = dir(process.env.CLAUDE_CONFIG_DIR);
  let turn = 0;
  for await (const line of createInterface({ input: process.stdin })) {
    const { type, request_id } = JSON.parse(line);
    if (type === "control_request") send({ type: "control_response", response: { subtype: "success", request_id, response: {} } });
    if (type !== "user") continue;
    turn++;
    send({ type: "system", subtype: "init", model: "claude-haiku-4-5" });
    if (turn === 1) {
      send({ type: "assistant", message: { id: "call", content: [{ type: "tool_use", id: tool_use_id, name: "Workflow", input: { script: "phase('Survey')" } }] } });
      send({ type: "system", subtype: "task_started", task_id, tool_use_id, task_type: "local_workflow", workflow_name: workflowName });
      send({ type: "user", message: { content: [{ type: "tool_result", tool_use_id, content: "Launched" }] },
        tool_use_result: { status: "async_launched", taskId: task_id, taskType: "local_workflow", workflowName, runId, transcriptDir } });
    }
    if (turn === 3) send({ type: "system", subtype: "task_notification", task_id, status: "completed", summary: "Survey complete" });
    send({ type: "assistant", message: { id: "answer-" + turn, content: [{ type: "text", text: "Reply " + turn }] } });
    send({ type: "result", subtype: "success", is_error: false });
  }
}

async function run(binary, port) {
  const { root, repo, home } = makeRoot();
  const user = path.join(root, "user"), config = path.join(root, "claude");
  fs.mkdirSync(user);
  fs.mkdirSync(dir(config), { recursive: true });
  const journal = (row) => fs.appendFileSync(path.join(dir(config), "journal.jsonl"), JSON.stringify(row) + "\n");
  const program = path.join(root, windows ? "claude.cmd" : "claude");
  fs.writeFileSync(program, windows
    ? `@echo off\r\n"${process.execPath}" "${import.meta.filename}" --stand-in %*\r\n`
    : `#!/bin/sh\nexec '${process.execPath}' '${import.meta.filename}' --stand-in "$@"\n`, { mode: 0o755 });
  const settings = { providerInstances: { claudeAgent: { driver: "claudeAgent", enabled: true,
    config: { binaryPath: program }, environment: [{ name: "CLAUDE_CONFIG_DIR", value: config }] }, codex: { driver: "codex", enabled: false } } };
  const start = () => startServer(binary, port, { root, home, settings, extra: { HOME: user, USERPROFILE: user, CLAUDE_CONFIG_DIR: config, CODEX_HOME: path.join(user, ".codex") }, callTimeoutMs: 15000 });
  let server = await start();
  try {
    const threadId = "workflow";
    let n = 0;
    const order = async (type, options) => {
      const exit = await server.call("orchestration.dispatchCommand", { type, commandId: "c" + ++n, threadId, createdBy: "user", creationSource: "web", ...options });
      if (exit._tag !== "Success") throw Error(JSON.stringify(exit));
    };
    const read = async () => (await server.call("orchestration.getThreadProjection", { threadId })).value;
    const reopen = async () => {
      const stream = server.stream("orchestration.subscribeThread", { threadId, acceptBoundedSnapshot: true, acceptPrunedOffWindowMessages: true });
      try { return await until(() => stream.got[0]?.projection, 5000); }
      finally { stream.stop(); }
    };
    const say = async (turn) => {
      await order("message.dispatch", { messageId: "m" + turn, text: "Step " + turn, dispatchMode: { type: "start_immediately" }, attachments: [] });
      const state = await until(async () => { const p = await read(); return p.runs[turn - 1]?.status === "completed" && p; });
      if (!state) throw Error("The stand-in did not finish turn " + turn);
      return state;
    };
    await server.call("projects.mutate", { type: "project.create", projectId: "p", commandId: "p", title: "Test", workspaceRoot: repo });
    await order("thread.create", { projectId: "p", title: "Workflow", modelSelection: { instanceId: "claudeAgent", model: "claude-haiku-4-5" },
      runtimeMode: "approval-required", interactionMode: "default", branch: null, worktreePath: null });
    const shell = server.stream("orchestration.subscribeShell", { requestCompletionMarker: true });
    const latest = () => shell.got.flatMap((v) => v.snapshot?.threads ?? (v.thread ? [v.thread] : [])).findLast((t) => t.id === threadId);
    const first = await say(1);
    const launch = first.turnItems.find((i) => i.toolName === "Workflow");
    check("the launch stays open after the parent replies", launch?.status === "running", launch?.status);
    journal({ type: "started", agentId: "a1", label: "editor", phase: "Survey" });
    journal({ type: "started", agentId: "a2", label: "keys", phase: "Survey" });
    const activity = (id, name, file) => fs.appendFileSync(path.join(dir(config), "agent-a1.jsonl"), JSON.stringify({
      type: "assistant", sessionId: session_id, agentId: "a1", message: { role: "assistant", model: "worker-model",
        content: [{ type: "thinking", thinking: "hidden" }, { type: "tool_use", id, name, input: { file_path: "/private/" + file } }] }
    }) + "\n");
    activity("r1", "Read", "main.ts");
    check("the sidebar counts two workers while the parent is idle", await until(() => latest()?.runningSubagentCount === 2, 5000), latest()?.runningSubagentCount ?? 0);
    check("the agent gets a scoped preview", await until(async () => (await read()).subagents.some((a) => a.title === "editor" && a.activity?.[0].text === "Read main.ts"), 5000));
    const open = await reopen();
    check("reopening the thread restores the two active agents", open?.subagents.length === 2 && open.subagents.some((a) => a.model === "worker-model" && a.progress.includes("Survey"))
      && !/private|hidden/.test(JSON.stringify(open.subagents)));
    activity("e2", "Edit", "main.ts");
    check("a second tool appears once", await until(async () => (await read()).subagents.some((a) => a.activity?.length === 2 && a.activity[1].text === "Edit main.ts"), 5000));
    const second = await say(2);
    check("the second turn sees both agents from the first", second.subagents.length === 2 && second.subagents.every((a) => a.runId === first.runs[0].id && a.status === "running"));
    journal({ type: "result", agentId: "a1", result: { found: 4 } });
    journal({ type: "started", agentId: "a3", label: "verify", phase: "Verify" });
    journal({ type: "result", agentId: "a2", result: "Checked keys" });
    check("the sidebar follows phase changes between messages", await until(() => latest()?.runningSubagentCount === 1, 5000));
    journal({ type: "result", agentId: "a3", result: "Verified" });
    await say(3);
    const last = await until(async () => {
      const state = await read();
      return state.turnItems.some((i) => i.id === launch?.id && i.status === "completed") && state;
    }, 5000) || await read();
    const agents = last.subagents;
    check("all results remain attached to the launch turn", agents.length === 3 && agents.every((a) => a.runId === first.runs[0].id && a.status === "completed")
      && agents.some((a) => a.title.includes("editor") && a.result.includes('"found":4')) && agents.some((a) => a.title.includes("verify") && a.result === "Verified"));
    check("each worker has one timeline entry", last.turnItems.filter((i) => i.type === "subagent").length === 3);
    const item = (await server.call("orchestration.getTurnItem", { threadId, itemId: launch.id })).value.item;
    check("workflow details preserve the script, receipt and outcome", item.title === "Workflow · check-port" && item.input.script === "phase('Survey')"
      && item.output.taskId === task_id && item.output.workflowStatus === "completed" && item.output.agents === 3 && item.output.progress === "Survey complete");
    check("the workflow closes and releases background work", last.turnItems.some((i) => i.id === launch?.id && i.runId === first.runs[0].id && i.status === "completed")
      && await until(() => latest()?.status === "completed" && !latest().pendingBackgroundTasks?.length && !latest().runningSubagentCount, 5000));
    shell.stop();
    await server.stop();
    server = await start();
    const saved = await reopen();
    check("results and activity survive a server restart", saved?.subagents.length === 3 && saved.subagents.every((a) => a.status === "completed")
      && saved.subagents.some((a) => a.title === "editor" && a.activity?.length === 2 && a.activity[1].text === "Edit main.ts"));
  } finally { await server.stop(); }
  finish(root);
}
if (process.argv[2] === "--stand-in") await standIn(process.argv.slice(3));
else await run(...process.argv.slice(2));
