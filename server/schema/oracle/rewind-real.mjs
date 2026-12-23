// Rewinds a real conversation: the agent hears one word, then a second one, goes back to the first,
// and says which words it knows. The files of the second turn must be gone too.
// usage: node rewind-real.mjs PATH/TO/t3 PORT [codex|claude|both]
// Three short turns for each provider on a cheap model, with the user's own sign-ins. It declines
// every request, and stops a turn that uses any tool (rule 6 in docs/PLAN.md). This script itself
// changes the files. The agents get no custom instructions, as in tools/agent-check.mjs.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { check, finish, inconclusive, makeRoot, startServer, until } from "../../../tools/test-server.mjs";

const [binary, port, who = "both"] = process.argv.slice(2);
const place = makeRoot();
const emptyHome = path.join(place.root, "empty-home");
fs.mkdirSync(emptyHome);
const off = ["apps", "plugins", "hooks", "computer_use", "browser_use", "browser_use_external", "in_app_browser", "memories"];
const settings = { providerInstances: {
  codex: { driver: "codex", enabled: true,
    environment: [{ name: "HOME", value: emptyHome }, { name: "CODEX_HOME", value: process.env.CODEX_HOME ?? path.join(os.homedir(), ".codex") }],
    config: { launchArgs: `-c skills.include_instructions=false -c project_doc_max_bytes=0 ${off.map((name) => `--disable ${name}`).join(" ")}` } },
  claudeAgent: { driver: "claudeAgent", enabled: true, environment: [{ name: "CLAUDE_CODE_DISABLE_AUTO_MEMORY", value: "1" }], config: { launchArgs: "--safe-mode" } },
} };
const models = {
  codex: { instanceId: "codex", model: "gpt-6-luna", options: [{ id: "reasoningEffort", value: "low" }] },
  claude: { instanceId: "claudeAgent", model: "claude-haiku-4-5" },
};
const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", ...args], { cwd, encoding: "utf8" });
fs.writeFileSync(path.join(place.repo, "note.txt"), "start\n");
git(place.repo, "add", ".");
git(place.repo, "commit", "-qm", "first");
const server = await startServer(binary, port, { ...place, settings });
let ids = 0;
const send = (command) => server.call("orchestration.dispatchCommand", { commandId: `c${++ids}`, ...command });
const read = async (threadId) => (await server.call("orchestration.getThreadProjection", { threadId })).value;
await server.call("projects.mutate", { type: "project.create", commandId: "p", projectId: "p", title: "Check", workspaceRoot: place.repo });

const talk = ["user_message", "assistant_message", "reasoning", "checkpoint", "system_notice", "run_interrupt_request", "run_interrupt_result"];
/** One turn that may only talk. Gives what the agent said, or nothing when it did anything else. */
async function turn(id, text, during = () => {}) {
  const count = (await read(id)).runs.length;
  await send({ type: "message.dispatch", threadId: id, messageId: `m${++ids}`, text, attachments: [], createdBy: "user", creationSource: "web", dispatchMode: { type: "start_immediately" }, modelSelection: models[id] });
  let changed = false, strayed;
  const done = await until(async () => {
    const p = await read(id);
    // Every earlier run may be missing after a rewind, so the newest one counts.
    const run = p.runs.filter((r) => r.status !== "rolled_back").at(-1);
    if (!run || (p.runs.length <= count && run.status !== "running" && !changed)) return false;
    if (run.status === "running" && !changed) (during(), (changed = true));
    const items = p.turnItems.filter((i) => i.runId === run.id);
    const other = items.find((i) => !talk.includes(i.type));
    if (other && !strayed) {
      strayed = other;
      for (const r of p.runtimeRequests.filter((x) => x.status === "pending")) await send({ type: "runtime-request.respond", threadId: id, requestId: r.id, decision: "decline" });
      await send({ type: "run.interrupt", threadId: id, runId: run.id });
    }
    return ["completed", "failed", "interrupted", "cancelled"].includes(run.status) && run.checkpointId && { run, items };
  }, 90000);
  if (strayed || done?.run.status !== "completed") {
    const p = await read(id);
    return void inconclusive(`${id}: a turn that only talks`, JSON.stringify(strayed ?? p.turnItems.at(-1)).slice(0, 500));
  }
  return done.items.filter((i) => i.type === "assistant_message").map((i) => i.text).join(" ").toLowerCase();
}

const rules = "Use no tools and do nothing else.";
await Promise.all(Object.keys(models).filter((id) => who === "both" || who === id).map(async (id) => {
  const dir = path.join(place.root, `tree-${id}`);
  git(place.repo, "worktree", "add", "-q", "-b", id, dir);
  await send({ type: "thread.create", threadId: id, createdBy: "user", creationSource: "web", projectId: "p", title: id, modelSelection: models[id], runtimeMode: "approval-required", interactionMode: "default", branch: id, worktreePath: dir });
  const files = () => fs.readdirSync(dir).filter((f) => f !== ".git").map((f) => `${f}=${fs.readFileSync(path.join(dir, f), "utf8")}`).join("");
  if (await turn(id, `The first word is marzipan. Reply with the single word ok. ${rules}`, () => fs.appendFileSync(path.join(dir, "note.txt"), "one\n")) === undefined) return;
  const first = files();
  if (await turn(id, `The second word is periwinkle. Reply with the single word ok. ${rules}`, () => {
    fs.appendFileSync(path.join(dir, "note.txt"), "two\n");
    fs.writeFileSync(path.join(dir, "extra.txt"), "two\n");
  }) === undefined) return;
  check(`${id}: the second turn changed files`, files() !== first);
  const p = await read(id);
  const target = p.checkpoints.find((c) => c.appRunOrdinal === 1);
  const taken = await send({ type: "checkpoint.rollback", threadId: id, checkpointId: target.id, scopeId: target.scopeId });
  check(`${id}: the rewind is taken`, taken._tag === "Success", taken);
  const back = await until(async () => {
    const q = await read(id);
    return (q.thread.rollbackFailure || q.runs.some((r) => r.status === "rolled_back")) && q;
  });
  check(`${id}: the thread is back at the first turn`, back && !back.thread.rollbackFailure, back?.thread);
  check(`${id}: so are the files`, files() === first, files());
  const said = await turn(id, `Which words did I tell you in this conversation? Reply with those words only. ${rules}`);
  if (said === undefined) return;
  console.log(`     ${id} said: ${said.trim().slice(0, 100)}`);
  check(`${id}: the agent knows the first word and not the second`, said.includes("marzipan") && !said.includes("periwinkle"), said);
}));
await server.stop();
finish(place.root);
