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

/** Handles at most one expected request in a test. Any other request ends the run. */
export async function answerRequests(p, expected, seen, order) {
  const threadId = p.thread.id;
  for (const r of p.runtimeRequests) {
    if (r.status !== "pending" || seen.has(r.id)) continue;
    const item = p.turnItems.find((i) => i.requestId === r.id);
    const active = p.runs.filter((x) => ["starting", "running", "waiting"].includes(x.status));
    const reply = !seen.size && p.thread.runtimeMode === "approval-required" && active.some((x) => x.id === item?.runId)
      ? answer(item, expected) : undefined;
    seen.add(r.id);
    if (reply) {
      await order("runtime-request.respond", { threadId, requestId: r.id, ...reply });
      continue;
    }
    try {
      if (r.kind !== "user_input") await order("runtime-request.respond", { threadId, requestId: r.id, decision: "decline" });
    } finally {
      for (const x of active) await order("run.interrupt", { threadId, runId: x.id, holdQueue: true });
    }
    throw new Error("Unexpected request on " + threadId + ". The test stopped the turn.");
  }
}
