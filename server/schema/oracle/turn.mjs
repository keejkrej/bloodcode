// Runs one real turn and records every frame both streams send while it runs.
// usage: node turn.mjs ORIGIN TOKEN_FILE THREAD_ID OUT_FILE PROMPT [COMMAND_JSON_OVERRIDES] [interrupt]
// It approves only the command in ALLOW, word for word, and declines everything else.
import { writeFileSync } from "node:fs";
import { bearer, connect } from "./client.mjs";

const [origin, tokenFile, threadId, out, text, overrides = "{}", mode] = process.argv.slice(2);
const client = await connect(origin, await bearer(origin, tokenFile));
const frames = [];
const t0 = Date.now();
const record = (from) => (items) => {
  for (const item of items) frames.push({ at: Date.now() - t0, from, item });
};
const thread = client.stream("orchestration.subscribeThread", { threadId }, record("thread"));
const shell = client.stream("orchestration.subscribeShell", {}, record("shell"));
await new Promise((r) => setTimeout(r, 1500));
const id = `${threadId}-turn-${t0}`;
const exit = await client.call("orchestration.dispatchCommand", {
  type: "message.dispatch", commandId: id, threadId, messageId: `${id}-message`, text,
  attachments: [], createdBy: "user", creationSource: "web",
  dispatchMode: { type: "start_immediately" }, ...JSON.parse(overrides),
});
frames.push({ at: Date.now() - t0, from: "dispatch", item: exit });
let projection;
for (let i = 0; i < 60; i++) {
  await new Promise((r) => setTimeout(r, 1000));
  const read = await client.call("orchestration.getThreadProjection", { threadId });
  projection = read.value;
  const run = projection?.runs.at(-1);
  if (mode === "interrupt" && i === 4 && run) {
    const stop = await client.call("orchestration.dispatchCommand", {
      type: "run.interrupt", commandId: `${id}-stop`, threadId, runId: run.id,
    });
    frames.push({ at: Date.now() - t0, from: "interrupt", item: stop });
  }
  for (const request of projection?.runtimeRequests ?? []) {
    if (request.status !== "pending") continue;
    const answer = await client.call("orchestration.dispatchCommand", {
      type: "runtime-request.respond", commandId: `${id}-${request.id}`, threadId,
      requestId: request.id, decision: process.env.ALLOW && projection.turnItems.find((i) => i.requestId === request.id)?.prompt === process.env.ALLOW ? "accept" : "decline",
    });
    frames.push({ at: Date.now() - t0, from: "respond", item: answer });
  }
  if (run && ["completed", "failed", "interrupted", "cancelled"].includes(run.status) && i > 2) break;
}
await new Promise((r) => setTimeout(r, 4000));
frames.push({ at: Date.now() - t0, from: "projection", item: projection });
writeFileSync(out, frames.map((f) => JSON.stringify(f)).join("\n") + "\n");
console.log(frames.length, projection?.runs.at(-1)?.status);
process.exit(0);
