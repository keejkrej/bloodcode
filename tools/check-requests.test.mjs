// No server, provider or shell is started here.
import assert from "node:assert/strict";
import test from "node:test";
import { answerRequests, supervised } from "./check-requests.mjs";

const echo = { kind: "old-codex", script: "APPROVE echo hi", cwd: "/test" };
const card = { type: "approval_request", requestKind: "command", prompt: "echo hi\ncwd /test" };
function trial(item = card, mode = "approval-required") {
  const p = {
    thread: { id: "th", runtimeMode: mode }, runs: [{ id: "run", status: "running" }],
    runtimeRequests: [{ id: "r", status: "pending", kind: item.requestKind }],
    turnItems: [{ requestId: "r", runId: "run", ...item }],
  };
  const sent = [];
  const ask = (expected, seen = new Set()) => answerRequests(p, expected, seen, (tag, fields) => sent.push([tag, fields]));
  return { p, sent, ask };
}

test("only the prescribed scripted command and the one local MCP tool may be approved", async () => {
  for (const [expected, item] of [
    [echo, card],
    [{ ...echo, kind: "old-claude" }, { ...card, prompt: "echo hi" }],
    [{ kind: "claude", peek: true }, { ...card, prompt: "mcp__good__peek: {}" }],
    [{ kind: "codex", peek: true }, { ...card, requestKind: "mcp-elicitation", appName: "good" }],
  ]) {
    const t = trial(item);
    supervised(t.p);
    const seen = new Set();
    await t.ask(expected, seen);
    await t.ask(expected, seen);
    assert.deepEqual(t.sent, [["runtime-request.respond", { threadId: "th", requestId: "r", decision: "accept" }]]);
  }
});

test("reject other commands, folders, agents, tools, modes and repeat approvals and stop", async () => {
  for (const [expected, item, mode, seen] of [
    [echo, { ...card, prompt: "echo hi && echo extra\ncwd /test" }],
    [echo, { ...card, prompt: "echo hi\ncwd /elsewhere" }],
    [echo, { ...card, prompt: card.prompt + "\nnetwork https elsewhere" }],
    [echo, { ...card, requestKind: "file-change" }],
    [{ ...echo, script: "SAY late" }, card],
    [{ ...echo, kind: "codex" }, card],
    [{ kind: "claude", peek: true }, { ...card, prompt: "mcp__other__peek: {}" }],
    [{ kind: "codex", peek: true }, { ...card, requestKind: "mcp-elicitation", appName: "other" }],
    [echo, card, "full-access"],
    [echo, card, "approval-required", new Set(["earlier"])],
  ]) {
    const t = trial(item, mode);
    if (mode === "full-access") assert.throws(() => supervised(t.p));
    await assert.rejects(t.ask(expected, seen), /Unexpected request/);
    assert.deepEqual(t.sent.map(([tag, r]) => [tag, r.decision ?? r.holdQueue]), [["runtime-request.respond", "decline"], ["run.interrupt", true]]);
  }
  assert.throws(() => supervised({}));
});
