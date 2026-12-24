// The real CLIs in mcp-check and steer-check always need approval. Only a scripted provider
// asks to run echo, and only the single-tool MCP stand-in may ask to peek.
export function supervised(p) {
  if (p?.thread?.runtimeMode !== "approval-required") throw new Error("The test thread must require approval.");
}

function answer(item, { kind, script, cwd, peek }) {
  const scripted = kind === "old-claude" || kind === "old-codex";
  if (scripted && script === "ASK Blue or red?" && item?.type === "user_input_request") {
    const [q] = item.questions ?? [];
    if (item.questions?.length === 1 && q?.id && q.question === "Blue or red?") return { answers: { [q.id]: "Yes" } };
  }
  if (item?.type !== "approval_request") return;
  if (scripted && script === "APPROVE echo hi" && item.requestKind === "command" && cwd &&
      item.prompt === (kind === "old-codex" ? "echo hi\ncwd " + cwd : "echo hi")) return { decision: "accept" };
  if (!peek) return;
  if (kind === "claude" && item.requestKind === "command" && item.prompt === "mcp__good__peek: {}") return { decision: "accept" };
  // Codex identifies the server. The stand-in rejects every call except peek({}).
  if (kind === "codex" && item.requestKind === "mcp-elicitation" && item.appName === "good") return { decision: "accept" };
}

const activeRuns = (p) => p.runs.filter((r) => ["preparing", "starting", "running", "waiting"].includes(r.status));

async function bounded(promise, ms, message) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), ms);
    })]);
  } finally { clearTimeout(timer); }
}

async function checked(order, tag, fields) {
  const result = await bounded(order(tag, fields), 5000, tag + " timed out.");
  if (result?._tag !== "Success") throw new Error("The server did not confirm " + tag + ".");
}

async function interrupt(threadId, runs, order) {
  const results = await Promise.allSettled(runs.map((r) => checked(order, "run.interrupt", { threadId, runId: r.id, holdQueue: true })));
  if (results.some((r) => r.status === "rejected")) throw new Error("The server did not confirm interrupting " + threadId + ".");
}

/** Handles at most one expected request in a test. Any other request ends the run. */
export async function answerRequests(p, expected, seen, order) {
  const pending = p.runtimeRequests.filter((r) => r.status === "pending" && !seen.has(r.id));
  if (!pending.length) return;
  const threadId = p.thread.id;
  const active = activeRuns(p);
  const [r] = pending;
  const item = p.turnItems.find((i) => i.requestId === r.id);
  const reply = pending.length === 1 && !seen.size && p.thread.runtimeMode === "approval-required" && active.some((x) => x.id === item?.runId)
    ? answer(item, expected) : undefined;
  if (reply) {
    try { await checked(order, "runtime-request.respond", { threadId, requestId: r.id, ...reply }); }
    catch (error) { await interrupt(threadId, active, order); throw error; }
    seen.add(r.id);
    return;
  }
  // Interrupt even if an approval expired during the decline. A question has no decline decision.
  const declines = await Promise.allSettled(pending.filter((q) => q.kind !== "user_input").map((q) =>
    checked(order, "runtime-request.respond", { threadId, requestId: q.id, decision: "decline" })));
  await interrupt(threadId, active, order);
  if (declines.some((d) => d.status === "rejected")) throw new Error("The server did not confirm declining an unexpected request on " + threadId + ".");
  throw new Error("Unexpected request on " + threadId + ". The test stopped the turn.");
}

/** A provider may ask for approval before its first model call, even before dispatch returns. */
export async function waitForModel({ threadId, dispatched, called, read, order, timeoutMs = 40000 }) {
  let result, latest;
  dispatched.then((reply) => { result = reply; }, () => { result = { _tag: "Failure" }; });
  const until = Date.now() + timeoutMs;
  const expired = "No first model call on " + threadId + " before the deadline.";
  // These are newly created race threads. If a read stalls, Stop can still target their first run.
  const stop = () => interrupt(threadId, latest?.runs?.length ? activeRuns(latest) : [{ id: "run:thread:" + threadId + ":ordinal:1" }], order);
  while (Date.now() < until) {
    try {
      const p = await bounded(read(threadId), until - Date.now(), expired);
      if (p?.thread?.id !== threadId) throw new Error("Cannot verify the test thread " + threadId + ".");
      latest = p;
      supervised(latest);
    }
    catch (error) {
      await stop();
      throw error;
    }
    await answerRequests(latest, {}, new Set(), order);
    const [run] = latest.runs;
    if (result && result._tag !== "Success") {
      await interrupt(threadId, activeRuns(latest), order);
      throw new Error("The first dispatch failed on " + threadId + ".");
    }
    if (result && run && called() && ["running", "waiting", "completed"].includes(run.status)) return run;
    if (run && !activeRuns(latest).length) throw new Error("The turn ended before its first model call on " + threadId + ".");
    await new Promise((resolve) => setTimeout(resolve, Math.min(20, until - Date.now())));
  }
  await stop();
  throw new Error(expired);
}
