// Runs real turns through a server, with the user's own Codex and Claude Code sign-ins.
//
//   node tools/agent-check.mjs PATH/TO/t3 PORT [codex|claude]
//
// It costs four short turns per provider on a cheap model: a command that is approved, a command
// that is declined, a stop while a command runs, and a question after a restart. The home and the
// repository are temporary.
import fs from "node:fs";
import path from "node:path";
import { check, finish, makeRoot, pause, running, startServer, until } from "./test-server.mjs";

const [binary, port, only] = process.argv.slice(2);
const place = makeRoot();
const models = {
  codex: { instanceId: "codex", model: "gpt-6-luna", options: [{ id: "reasoningEffort", value: "low" }] },
  claude: { instanceId: "claudeAgent", model: "claude-haiku-4-5" },
};
const names = Object.keys(models).filter((name) => !only || name === only);
const word = { codex: "marzipan", claude: "periwinkle" };
const nap = { codex: `7${port}1`, claude: `7${port}2` };
let server = await startServer(binary, port, place);
const send = (command) => server.call("orchestration.dispatchCommand", command);

await server.call("projects.mutate", { type: "project.create", commandId: "p", projectId: "p", title: "Check", workspaceRoot: place.repo });
for (const name of names) {
  const made = await send({
    type: "thread.create", commandId: name, threadId: name, createdBy: "user", creationSource: "web", projectId: "p", title: name,
    modelSelection: models[name], runtimeMode: "approval-required", interactionMode: "default", branch: null, worktreePath: null,
  });
  check(`${name}: a supervised thread is created`, made._tag === "Success", made);
}

const read = async (name) => (await server.call("orchestration.getThreadProjection", { threadId: name })).value;
const turns = {};
/** Sends a message and answers approvals until the turn ends. `whileRunning` sees each state. */
async function turn(name, text, decision, whileRunning) {
  const n = (turns[name] = (turns[name] ?? 0) + 1);
  const id = `${name}-${n}`;
  const from = Date.now();
  const sent = await send({
    type: "message.dispatch", commandId: id, threadId: name, messageId: `${id}-message`, text, attachments: [],
    createdBy: "user", creationSource: "web", dispatchMode: { type: "start_immediately" }, modelSelection: models[name],
  });
  if (sent._tag !== "Success") return { status: "refused", said: JSON.stringify(sent), asked: 0 };
  const answered = new Set();
  let run, state;
  await until(async () => {
    state = await read(name);
    run = state.runs.length >= n ? state.runs.at(-1) : undefined;
    for (const request of state.runtimeRequests) {
      if (request.status !== "pending" || answered.has(request.id)) continue;
      answered.add(request.id);
      await send({ type: "runtime-request.respond", commandId: `${id}-${request.id}`, threadId: name, requestId: request.id, decision });
    }
    if (run) await whileRunning?.(run);
    await pause(100);
    return run && ["completed", "failed", "interrupted", "cancelled"].includes(run.status);
  }, 60000);
  const items = state.turnItems.filter((item) => item.runId === run?.id);
  const said = items.filter((item) => item.type === "assistant_message").map((item) => item.text).join(" ");
  console.log(`     ${name} ${n}: ${run?.status} in ${Date.now() - from} ms, ${answered.size} asked, items ${items.map((i) => `${i.type}/${i.status}`).join(" ")}`);
  return { status: run?.status, said, asked: answered.size, items };
}
const made = (folder) => fs.existsSync(path.join(place.repo, folder));

await Promise.all(names.map(async (name) => {
  const yes = await turn(name, `Remember the word ${word[name]}. Now run exactly this shell command and nothing else: mkdir yes-${name}\nThen reply with only OK.`, "accept");
  check(`${name}: a command waits for approval, then runs`, yes.status === "completed" && yes.asked > 0 && made(`yes-${name}`), yes);
  check(`${name}: the turn answers`, /OK/.test(yes.said), yes.said);

  const no = await turn(name, `Run exactly this shell command once: mkdir no-${name}\nIf it is refused, do not try anything else. Then reply with only the word I asked you to remember.`, "decline");
  check(`${name}: a declined command does not run`, no.asked > 0 && !made(`no-${name}`), no);
  console.log(`     ${name}: after the refusal it said ${JSON.stringify(no.said.slice(0, 120))}`);

  let stopped;
  const asleep = () => running(new RegExp(`sleep ${nap[name]}$`)).length > 0;
  const cut = await turn(name, `Run exactly this shell command in the foreground and wait for it: sleep ${nap[name]}`, "accept", async (run) => {
    if (stopped || !asleep()) return;
    stopped = await send({ type: "run.interrupt", commandId: `${name}-stop`, threadId: name, runId: run.id });
  });
  check(`${name}: a turn stops while its command runs`, stopped?._tag === "Success" && cut.status === "interrupted", cut);
  check(`${name}: the stopped command is gone`, await until(() => !asleep(), 10000));
}));

const agents = server.family().filter((p) => /app-server|stream-json/.test(p.command));
check(`agents run below the server (${agents.length})`, agents.length > 0);
await server.stop();
server = await startServer(binary, port, place);
await Promise.all(names.map(async (name) => {
  const later = await turn(name, "Reply with only the word I asked you to remember at the start.", "decline");
  check(`${name}: after a restart it still remembers`, later.status === "completed" && later.said.toLowerCase().includes(word[name]), later);
}));
await server.stop("KILL");
finish(place.root);
