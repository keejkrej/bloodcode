// No server, provider or shell is started here.
import assert from "node:assert/strict";
import test from "node:test";
import { answerRequests, supervised, waitForModel } from "./check-requests.mjs";

const echo = { kind: "old-codex", script: "APPROVE echo hi", cwd: "/test" };
const card = { type: "approval_request", requestKind: "command", prompt: "echo hi\ncwd /test" };
function trial(item = card, mode = "approval-required") {
  const p = {
    thread: { id: "th", runtimeMode: mode }, runs: [{ id: "run", status: "running" }],
    runtimeRequests: [{ id: "r", status: "pending", kind: item.requestKind }],
    turnItems: [{ requestId: "r", runId: "run", ...item }],
  };
  const sent = [];
  const order = (tag, fields) => { sent.push([tag, fields]); return { _tag: "Success" }; };
  const ask = (expected, seen = new Set()) => answerRequests(p, expected, seen, order);
  return { p, sent, ask, order };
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

const stalled = new Promise(() => {});
function start(t, opts = {}) {
  return waitForModel({
    threadId: "th", dispatched: Promise.resolve({ _tag: "Success" }), called: () => false,
    read: () => t.p, order: t.order, timeoutMs: 500, ...opts,
  });
}

test("even a matching command before the first model call is declined while dispatch is pending", async () => {
  const t = trial();
  await assert.rejects(start(t, { dispatched: stalled }), /Unexpected request/);
  assert.deepEqual(t.sent, [
    ["runtime-request.respond", { threadId: "th", requestId: "r", decision: "decline" }],
    ["run.interrupt", { threadId: "th", runId: "run", holdQueue: true }],
  ]);
});

test("decline every concurrent approval and verify both decline and interrupt replies", async () => {
  for (const fail of ["runtime-request.respond", "run.interrupt", ""]) {
    const t = trial();
    t.p.runtimeRequests.push({ id: "extra", status: "pending", kind: "command" });
    const order = (tag, fields) => {
      const result = t.order(tag, fields);
      return fail === tag ? { _tag: "Failure" } : result;
    };
    await assert.rejects(answerRequests(t.p, echo, new Set(), order),
      fail === "run.interrupt" ? /did not confirm interrupting/ : fail ? /did not confirm declining/ : /Unexpected request/);
    assert.deepEqual(t.sent.map(([tag, r]) => [tag, r.decision ?? r.holdQueue]),
      [["runtime-request.respond", "decline"], ["runtime-request.respond", "decline"], ["run.interrupt", true]]);
  }
});

test("an unconfirmed expected response still stops the turn", async () => {
  const t = trial();
  const seen = new Set();
  await assert.rejects(answerRequests(t.p, echo, seen, (tag, fields) => {
    if (tag === "runtime-request.respond") throw new Error("no reply");
    return t.order(tag, fields);
  }), /no reply/);
  assert.equal(seen.size, 0);
  assert.equal(t.sent.at(-1)[0], "run.interrupt");
});

test("missing first call, dispatch or projection is bounded and interrupts the test run", async () => {
  for (const opts of [{}, { dispatched: stalled, called: () => true }, { read: () => stalled }]) {
    const t = trial();
    t.p.runtimeRequests = [];
    await assert.rejects(start(t, { timeoutMs: 20, ...opts }), /before the deadline/);
    assert.deepEqual(t.sent, [["run.interrupt", { threadId: "th", runId: opts.read ? "run:thread:th:ordinal:1" : "run", holdQueue: true }]]);
  }
});

test("monitoring ends after the model call and a successful dispatch on the supervised thread", async () => {
  const t = trial();
  t.p.runtimeRequests = [];
  assert.equal(await start(t, { called: () => true }), t.p.runs[0]);
  assert.deepEqual(t.sent, []);
  await assert.rejects(start(t, { read: () => ({ ...t.p, thread: { id: "elsewhere" } }) }), /Cannot verify/);
  assert.equal(t.sent[0][1].threadId, "th");
});
