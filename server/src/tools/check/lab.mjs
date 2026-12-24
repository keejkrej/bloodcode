// A server on a fresh home whose agents are all stand-ins, for the checks beside this file.
// No real provider can start: both instances point at the stand-in, every other one is off.
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { execFileSync } from "node:child_process";
import { mcp } from "./mcp.mjs";
import { makeRoot, pause, startServer, until, windows } from "../../../../tools/test-server.mjs";

const here = dirname(fileURLToPath(import.meta.url));
/** Another version is named by T3_OFFICIAL, as for `tools/oracle.sh`. */
export const official = process.env.T3_OFFICIAL ?? "/Volumes/SSD/mac-offload/.t3/runtime/versions/0.1.18-nightly.20261222.6627/t3";

/** `prepare` gets the folders before the server starts and answers with what its environment needs. */
export async function openLab(binary, port, { files = { "a.txt": "a\n" }, settings = {}, prepare = () => ({}) } = {}) {
  const place = makeRoot();
  const work = join(place.root, "work");
  for (const name of ["", "go", "sessions", "prompts", "codex-home", "claude-home"]) mkdirSync(join(work, name), { recursive: true });
  const program = (kind) => join(work, windows ? `${kind}.cmd` : kind);
  for (const kind of ["codex", "claude"]) {
    if (windows) {
      // As npm's batch files, which the server reads to start their script itself.
      writeFileSync(join(work, `${kind}.mjs`), `process.argv.splice(2, 0, ${JSON.stringify(work)}, "${kind}");\nawait import(${JSON.stringify(pathToFileURL(join(here, "stand-in.mjs")).href)});\n`);
      writeFileSync(program(kind), `@echo off\r\nnode "%~dp0\\${kind}.mjs" %*\r\n`);
      continue;
    }
    writeFileSync(join(work, kind), `#!/bin/sh\nexec ${process.execPath} ${join(here, "stand-in.mjs")} ${work} ${kind} "$@"\n`);
    chmodSync(join(work, kind), 0o755);
  }
  const git = (...a) => execFileSync("git", ["-C", place.repo, "-c", "user.name=Check", "-c", "user.email=check@example.com", "-c", "commit.gpgsign=false", ...a], { encoding: "utf8" });
  for (const [name, text] of Object.entries(files)) writeFileSync(join(place.repo, name), text);
  git("add", "-A");
  git("commit", "-qm", "first");
  const off = Object.fromEntries(["cursor", "opencode", "antigravity", "kiro", "muse", "pi", "fx", "grok"].map((d) => [d, { driver: d, enabled: false, config: {} }]));
  const all = {
    providerInstances: {
      ...off,
      codex: { driver: "codex", enabled: true, config: { binaryPath: program("codex"), homePath: join(work, "codex-home") } },
      claudeAgent: { driver: "claudeAgent", enabled: true, config: { binaryPath: program("claude"), homePath: join(work, "claude-home") } },
    },
    textGenerationModelSelection: { instanceId: "codex", model: "gpt-6-luna" },
    ...settings,
  };
  const extra = prepare(place);
  const marks = [new RegExp(work.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&"))];
  let server = await startServer(binary, port, { ...place, settings: all, marks, extra });
  let step = 0;
  const lab = {
    ...place, work, git,
    get server() { return server; },
    /** What the server says of itself to anybody. */
    describe: async () => (await fetch(`http://127.0.0.1:${port}/.well-known/t3/environment`)).json(),
    rpc: (tag, payload) => server.call(tag, payload),
    async must(tag, payload) {
      const exit = await server.call(tag, payload);
      if (exit._tag !== "Success") throw new Error(`${tag} ${payload?.type ?? ""}: ${JSON.stringify(exit).slice(0, 600)}`);
      return exit.value;
    },
    command: (threadId, type, more = {}) => lab.must("orchestration.dispatchCommand", { type, commandId: `lab-${++step}`, threadId, ...more }),
    models: { codex: { instanceId: "codex", model: "gpt-6-luna" }, claude: { instanceId: "claudeAgent", model: "claude-haiku-5-5" } },
    create: (threadId, kind = "codex", more = {}) => lab.command(threadId, "thread.create", { createdBy: "user", creationSource: "web", projectId: "p", title: threadId, modelSelection: lab.models[kind], runtimeMode: "full-access", interactionMode: "default", branch: null, worktreePath: null, ...more }),
    say: (threadId, text) => lab.command(threadId, "message.dispatch", { messageId: `m-${step}`, text, attachments: [], createdBy: "user", creationSource: "web", dispatchMode: { type: "start_immediately" } }),
    read: (threadId) => lab.must("orchestration.getThreadProjection", { threadId }),
    async settled(threadId, test, ms = 20000) {
      let seen;
      const found = await until(async () => { seen = await lab.read(threadId); return test(seen) && seen; }, ms);
      if (!found) throw new Error(`${threadId} did not get there: ${JSON.stringify([seen.runs.map((r) => [r.id, r.status]), seen.messages.map((m) => [m.role, m.text, m.notification?.summary])])}`);
      return found;
    },
    go: (name) => writeFileSync(join(work, "go", name), ""),
    /** What a thread's agent was given, once it was given something newer than `after`. */
    async given(threadId, after = 0) {
      const file = join(work, "sessions", `${encodeURIComponent(threadId)}.json`);
      const found = await until(() => existsSync(file) && (() => { try { const s = JSON.parse(readFileSync(file, "utf8")); return s.at > after && s; } catch { return false; } })(), 20000);
      if (!found) throw new Error(`the agent of ${threadId} was given nothing: ${lab.log().slice(-1500)}`);
      return found;
    },
    /** A thread whose turn stays open, and the tools its agent has. */
    async agent(threadId, kind = "codex", more = {}) {
      await lab.create(threadId, kind, more);
      await lab.say(threadId, `HOLD end-${threadId}`);
      const { servers } = await lab.given(threadId);
      await lab.settled(threadId, (p) => p.runs.at(-1)?.status === "running");
      return { ...mcp(servers["t3-code"]), servers };
    },
    prompts: () => readdirSync(join(work, "prompts")).sort().map((f) => JSON.parse(readFileSync(join(work, "prompts", f), "utf8"))),
    log: () => (existsSync(join(work, "stand-in.log")) ? readFileSync(join(work, "stand-in.log"), "utf8") : ""),
    async restart(signal = "TERM") {
      await server.stop(signal);
      server = await startServer(binary, port, { ...place, settings: all, marks, extra });
    },
    /** The scheduled tasks as a client sees them. */
    async schedules() {
      const lists = server.stream("scheduledTasks.subscribe");
      if (!(await until(() => lists.got.length, 5000))) throw new Error("no list of scheduled tasks came");
      lists.stop();
      return lists.got.at(-1).tasks;
    },
    stop: (signal) => server.stop(signal),
  };
  await lab.must("projects.mutate", { type: "project.create", commandId: "p", projectId: "p", title: "Kitchen", workspaceRoot: place.repo });
  await pause(500);
  return lab;
}
