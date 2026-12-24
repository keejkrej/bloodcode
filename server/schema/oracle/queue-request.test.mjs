import assert from "node:assert/strict";
import test from "node:test";
import { COMMAND, countRequest } from "./queue-request.mjs";

function projection() {
  const ref = { runId: "run", providerTurnId: "turn", nativeItemRef: { nativeId: "cmd" } };
  return {
    thread: { runtimeMode: "approval-required" },
    runtimeRequests: [{ id: "request", kind: "command", status: "pending", providerTurnId: "turn" }],
    turnItems: [
      { ...ref, type: "command_execution", input: COMMAND },
      { ...ref, type: "approval_request", requestId: "request", requestKind: "command", prompt: COMMAND },
    ],
  };
}

test("the queue check requires the exact approval and its own command on the supervised turn", async () => {
  const good = projection();
  assert.equal((await countRequest(good, "run", assert.fail)).request.id, "request");
  for (const change of [
    (p) => { p.turnItems[1].prompt = COMMAND + " && echo extra"; },
    (p) => { p.turnItems[1].nativeItemRef = { nativeId: "other" }; },
    (p) => { p.turnItems[1].requestKind = "file-change"; },
    (p) => { p.turnItems[0].input = COMMAND + " "; },
    (p) => { p.runtimeRequests[0].providerTurnId = "other"; },
    (p) => { p.thread.runtimeMode = "full-access"; },
    (p) => { p.runtimeRequests.push({ id: "two", kind: "command", status: "pending" }); },
    (p) => { p.runtimeRequests[0].id = p.turnItems[1].requestId = "changed"; },
  ]) {
    const p = projection(), sent = [];
    change(p);
    await assert.rejects(countRequest(p, "run", async (_, c) => { sent.push(c); return { _tag: "Success" }; }, "request"),
      /did not match/);
    assert.deepEqual(sent.pop(), { type: "run.interrupt", runId: "run", holdQueue: true });
    assert.deepEqual(sent.map((c) => c.decision), p.runtimeRequests.map(() => "decline"));
  }
});
