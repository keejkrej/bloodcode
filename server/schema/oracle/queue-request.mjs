export const COMMAND = "sh count.sh";

/** Match the approval to its own command. Another command in the same transcript proves nothing. */
export async function countRequest(p, runId, command, expectedId) {
  const pending = p.runtimeRequests.filter((r) => r.status === "pending");
  const [request] = pending;
  const card = p.turnItems.find((i) => request?.id && i.requestId === request.id);
  const item = p.turnItems.find((i) => i.type === "command_execution" && i.runId === runId &&
    i.nativeItemRef?.nativeId && i.nativeItemRef.nativeId === card?.nativeItemRef?.nativeId);
  if (p.thread.runtimeMode === "approval-required" && pending.length === 1 && request.kind === "command" &&
      (!expectedId || request.id === expectedId) && card?.type === "approval_request" && card.requestKind === "command" &&
      card.runId === runId && card.providerTurnId && card.providerTurnId === request.providerTurnId &&
      item?.providerTurnId === card.providerTurnId && card.prompt === COMMAND && item.input === COMMAND) return { request, item };
  const declined = await Promise.allSettled(pending.filter((r) => r.kind !== "user_input").map((r, i) =>
    command("decline-stray-" + i, { type: "runtime-request.respond", requestId: r.id, decision: "decline" })));
  const stop = await command("stop-stray", { type: "run.interrupt", runId, holdQueue: true });
  if (stop?._tag !== "Success" || declined.some((d) => d.value?._tag !== "Success"))
    throw new Error("The queue check could not confirm declining and stopping an unexpected request.");
  throw new Error("The queue check stopped a request that did not match the scripted command.");
}
