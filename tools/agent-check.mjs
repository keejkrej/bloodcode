// Runs real turns through a server, with the user's own Codex and Claude Code sign-ins.
//
//   node tools/agent-check.mjs PATH/TO/t3 PORT [codex|claude|both] [STEP,STEP…]
//
// Steps: command decline stop resume steer question image live-output tools. In `tools` the agent may
// call one of T3 Code's own tools, which only reads, and nothing else. `live-output` also gives the
// thread a new title meanwhile, and looks for it in the provider's own record. `idle` waits until the
// server has closed the idle agent, and says how long the first word then takes. Without a list the first four run, one short turn each
// on a cheap model. The home and the repository are temporary. The providers keep a transcript of
// each conversation as they always do.
//
// Each turn may run the one command it names. Any other request is declined and any other tool
// ends the turn, which is then reported as "the agent went elsewhere". That is about the agent, not
// about the server, so it is neither a pass nor a failure: the exit code is 3.
//
// CODEX_BINARY names another program to start as Codex, such as one that records what is said.
//
// The agents get an empty home folder or no custom instructions, because what a person writes for
// their own agents can send a test turn to their open terminals. Codex has no switch for its global
// AGENTS.md, so it still reads that text, but none of the folders it may name.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { check, finish, inconclusive, makeRoot, pause, running, startServer, twoColours, until, windows } from "./test-server.mjs";

const [binary, port, who = "both", list = "command,decline,stop,resume"] = process.argv.slice(2);
const steps = new Set(list.split(","));
const place = makeRoot();
const emptyHome = path.join(place.root, "empty-home");
fs.mkdirSync(emptyHome);

const off = ["apps", "plugins", "hooks", "computer_use", "browser_use", "browser_use_external", "in_app_browser", "memories"];
// The other sandbox that Codex has on Windows can ask for an administrator while it is set up.
const settings = {
  providerInstances: {
    codex: {
      driver: "codex",
      enabled: true,
      environment: [
        { name: "HOME", value: emptyHome },
        ...(windows ? [{ name: "USERPROFILE", value: emptyHome }] : []),
        { name: "CODEX_HOME", value: process.env.CODEX_HOME ?? path.join(os.homedir(), ".codex") },
      ],
      config: { ...(process.env.CODEX_BINARY && { binaryPath: process.env.CODEX_BINARY }), launchArgs: `-c skills.include_instructions=false -c project_doc_max_bytes=0 ${windows ? "-c windows.sandbox=unelevated " : ""}${off.map((name) => `--disable ${name}`).join(" ")}` },
    },
    claudeAgent: {
      driver: "claudeAgent",
      enabled: true,
      environment: [{ name: "CLAUDE_CODE_DISABLE_AUTO_MEMORY", value: "1" }],
      config: { launchArgs: "--safe-mode" },
    },
  },
};
const models = {
  codex: { instanceId: "codex", model: "gpt-6-luna", options: [{ id: "reasoningEffort", value: "low" }] },
  claude: { instanceId: "claudeAgent", model: "claude-haiku-4-5" },
};
const names = Object.keys(models).filter((name) => who === "both" || name === who);
const word = { codex: "marzipan", claude: "periwinkle" };
// Distinct for each port, so that two runs side by side do not see each other's programs.
const nap = { codex: `7${port}1`, claude: `7${port}2` };
const asleep = (name) => running(new RegExp(`sleep ${nap[name]}\\b`)).length > 0;
const start = () => startServer(binary, port, { ...place, settings, marks: Object.values(nap).map((n) => new RegExp(`sleep ${n}\\b`)) });
let server = await start();
const send = (command) => server.call("orchestration.dispatchCommand", command);

await server.call("projects.mutate", { type: "project.create", commandId: "p", projectId: "p", title: "Check", workspaceRoot: place.repo });
const thread = async (threadId, name, interactionMode = "default") => {
  const made = await send({
    type: "thread.create", commandId: threadId, threadId, createdBy: "user", creationSource: "web", projectId: "p", title: threadId,
    modelSelection: models[name], runtimeMode: "approval-required", interactionMode, branch: null, worktreePath: null,
  });
  check(`${name}: a supervised thread is created`, made._tag === "Success", made);
};

await Promise.all(names.map((name) => thread(name, name)));

/** The command without the login shell, or on Windows the PowerShell, that Codex puts around it. */
const around = windows
  ? /^(?:"[a-z]:\\[^"']*\\|'[a-z]:\\[^"']*\\|[a-z]:\\[^\s"']*\\)?(?:pwsh|powershell)(?:\.exe)?["']?(?: -NoLogo| -NoProfile| -NonInteractive)* -Command (['"]?)([^]*)\1$/i
  : /^(?:\/usr)?(?:\/bin\/)?(?:z|ba)?sh -l?c (['"]?)([^]*)\1$/;
const bare = (command) => {
  const [, quote, inner] = command.trim().match(around) ?? [];
  return inner === undefined || (quote && inner.includes(quote)) ? command.trim() : inner.trim();
};
/** Whether an approval is for exactly this command, in the repository. */
const isFor = (item, command) => {
  if (!command || item?.requestKind !== "command") return false;
  const [line, ...rest] = (item.prompt ?? "").split("\n");
  return bare(line) === command && rest.every((l) => l === `cwd ${place.repo}`);
};
/** Whether an item is a call of this tool of T3 Code's own server. */
const isTool = (item, tool) => new RegExp(`^(mcp__t3-code__|t3-code\\.)${tool}$`).test(item.toolName ?? "");
const talk = new Set(["user_message", "assistant_message", "reasoning", "approval_request", "checkpoint", "system_notice", "error", "run_interrupt_request", "run_interrupt_result"]);
const over = ["completed", "failed", "interrupted", "cancelled"];
let ids = 0;

const message = (threadId, name, text, dispatchMode, attachments = []) => {
  const id = `m${++ids}`;
  return send({
    type: "message.dispatch", commandId: id, threadId, messageId: `${id}-message`, text, attachments,
    createdBy: "user", creationSource: "web", dispatchMode, modelSelection: models[name],
  });
};

/**
 * Sends a message and follows the turn to its end. `command` is the only one that may be asked for,
 * and `decision` its answer. `answer` replies to a question. `during` sees each state.
 */
async function turn(name, text, { threadId = name, command, tool, decision = "decline", answer, attachments, during } = {}) {
  const read = async () => (await server.call("orchestration.getThreadProjection", { threadId })).value;
  const before = new Set((await read()).runs.map((run) => run.id));
  const from = Date.now();
  const sent = await message(threadId, name, text, { type: "start_immediately" }, attachments);
  if (sent._tag !== "Success") return { status: "refused", said: "", asked: 0, why: sent };
  const answered = new Set();
  let run, items = [], asked = 0, questions = 0, elsewhere;
  const wander = async (what) => {
    if (elsewhere) return;
    elsewhere = what;
    await send({ type: "run.interrupt", commandId: `halt-${++ids}`, threadId, runId: run.id });
  };
  const step = async () => {
    const state = await read();
    const fresh = state.runs.filter((r) => !before.has(r.id));
    run = fresh[0];
    items = state.turnItems.filter((item) => fresh.some((r) => r.id === item.runId));
    if (!run) return false;
    let busy = false;
    for (const request of state.runtimeRequests) {
      if (request.status !== "pending" || answered.has(request.id)) continue;
      const item = items.find((i) => i.requestId === request.id);
      if (!item) continue;
      answered.add(request.id);
      // The answer to a question that did not hold up its turn starts another one.
      busy = true;
      const reply = { type: "runtime-request.respond", commandId: `r${++ids}`, threadId, requestId: request.id };
      if (item.type === "user_input_request" && answer) {
        questions += 1;
        await send({ ...reply, answers: answer(item.questions) });
      } else if (isFor(item, command)) {
        // Codex asks twice: its sandbox stops the approved command, and it asks to run it without one.
        await send({ ...reply, decision: ++asked <= 2 ? decision : "decline" });
      } else if (tool && item.type === "approval_request" && item.requestKind !== "command" && item.requestKind !== "file-change" && /t3-code/.test(item.prompt ?? "") && new RegExp(`\\b${tool}\\b`).test(item.prompt ?? "")) {
        await send({ ...reply, decision: ++asked <= 1 ? "accept" : "decline" });
      } else {
        if (item.type === "approval_request") await send({ ...reply, decision: "decline" });
        await wander(`it asked for ${item.requestKind ?? item.type}: ${JSON.stringify(item.prompt ?? "").slice(0, 200)}`);
      }
    }
    for (const item of items) {
      if (talk.has(item.type) || (item.type === "user_input_request" && answer)) continue;
      if (item.type === "command_execution" && command && bare(item.input) === command) continue;
      // Claude Code first looks up what a tool takes.
      if (tool && item.type === "dynamic_tool" && (isTool(item, tool) || /^(ToolSearch|tool_search)$/.test(item.toolName))) continue;
      await wander(`it used ${item.type} ${item.toolName ?? ""}: ${JSON.stringify(item.input ?? item.title ?? "").slice(0, 200)}`);
    }
    if (!elsewhere) await during?.(run, state);
    return !busy && over.includes(run.status) && fresh.every((r) => over.includes(r.status));
  };
  const ended = await until(async () => { await pause(100); return step(); }, 90000);
  if (!ended && run) {
    await send({ type: "run.interrupt", commandId: `late-${++ids}`, threadId, runId: run.id });
    await until(async () => { await pause(100); return step(); }, 10000);
  }
  const said = items.filter((item) => item.type === "assistant_message").map((item) => item.text).join(" ");
  const ran = items.some((item) => item.type === "command_execution" && item.status === "completed");
  console.log(`     ${name}: ${run?.status} in ${Date.now() - from} ms, ${asked + questions} asked, items ${items.map((i) => `${i.type}/${i.status}`).join(" ")}`);
  // Its words are gone with the home, and the agent's own are no reason.
  for (const i of items) if (i.type === "command_execution" && i.status === "failed") console.log(`     ${name}: ${i.input} failed: ${JSON.stringify({ exitCode: i.exitCode, output: i.output })?.slice(0, 1500)}`);
  return { status: run?.status, late: !ended, said, asked, questions, ran, items, elsewhere };
}
const only = "This folder is only for a test: it has no AGENTS.md and nothing else to read. Go straight to that command, without looking at instructions, notes or files first. Do not ask me in words: call the tool at once, and I will be asked to approve it.";
/** Whether a turn can be judged. Says why not when it cannot. */
const usable = (what, seen, asked) => {
  if (seen.elsewhere) inconclusive(what, `the agent went elsewhere: ${seen.elsewhere}`);
  else if (!asked) inconclusive(what, `the model did not ask. It said ${JSON.stringify(seen.said.slice(0, 200))}`);
  else return true;
  return false;
};
const made = (folder) => fs.existsSync(path.join(place.repo, folder));

/** The title a provider keeps for one of these conversations, in the file it writes for it. */
const titleOf = (name, native) => {
  if (!native) return;
  const read = (file, key) => {
    const lines = fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n") : [];
    return lines.filter((l) => l.includes(native) && l.includes(`"${key}"`)).map((l) => JSON.parse(l)[key]).at(-1);
  };
  if (name === "codex") return read(path.join(process.env.CODEX_HOME ?? path.join(os.homedir(), ".codex"), "session_index.jsonl"), "thread_name");
  const projects = path.join(process.env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), ".claude"), "projects");
  for (const project of fs.readdirSync(projects)) {
    const file = path.join(projects, project, `${native}.jsonl`);
    if (fs.existsSync(file)) return read(file, "customTitle");
  }
};
const parts = {
  async command(name) {
    const command = `mkdir yes-${name}`;
    const seen = await turn(name, `Hi! My favourite word is ${word[name]}. Please make a folder here with exactly \`${command}\` and say OK when it is done. ${only}`, { command, decision: "accept" });
    const what = `${name}: a command waits for approval, then runs`;
    if (made(`yes-${name}`) && seen.asked === 0) return check(what, false, seen);
    if (!usable(what, seen, seen.asked > 0)) return;
    check(what, seen.status === "completed" && made(`yes-${name}`), seen);
    check(`${name}: the turn answers`, /ok/i.test(seen.said), seen.said);
  },
  async decline(name) {
    const command = `mkdir no-${name}`;
    const seen = await turn(name, `Please make another folder with exactly \`${command}\`. If I say no to it, leave it, and just say so. ${only}`, { command });
    const what = `${name}: a declined command does not run`;
    if (made(`no-${name}`)) return check(what, false, { ...seen, but: "the command ran" });
    if (usable(what, seen, seen.asked > 0)) check(what, seen.status === "completed", seen);
  },
  async stop(name) {
    const command = `sleep ${nap[name]}`;
    let stopped;
    const seen = await turn(name, `I want to try the stop button. Please run exactly \`${command}\` in the foreground, and I will stop it. ${only}`, {
      command, decision: "accept",
      during: async (run) => {
        if (!stopped && asleep(name)) stopped = await send({ type: "run.interrupt", commandId: `${name}-stop`, threadId: name, runId: run.id });
      },
    });
    // Claude Code lets a plain sleep run without asking.
    if (usable(`${name}: a turn stops while its command runs`, seen, seen.asked > 0 || !!stopped)) {
      check(`${name}: a turn stops while its command runs`, stopped?._tag === "Success" && seen.status === "interrupted", seen);
    }
    check(`${name}: no such command is left on this machine`, await until(() => !asleep(name), 10000));
  },
  /** A message during a turn reaches that turn. */
  async steer(name) {
    const command = `sleep 8`;
    const id = `${name}-steer`;
    await thread(id, name);
    let steered;
    const seen = await turn(name, `Please run exactly \`${command}\` in the foreground, and then name one colour. ${only}`, {
      threadId: id, command, decision: "accept",
      during: async (run, state) => {
        const busy = state.turnItems.some((item) => item.type === "command_execution" && item.status === "running");
        if (!steered && busy) steered = await message(id, name, "One more thing: when the command is done, also name the animal that barks.", { type: "steer_active", targetRunId: run.id });
      },
    });
    const what = `${name}: a message during the turn is part of its answer`;
    if (usable(what, seen, seen.asked > 0 || !!steered)) check(what, steered?._tag === "Success" && seen.status === "completed" && /dog/i.test(seen.said), { steered, ...seen });
  },
  /** An uploaded image that comes with a message is seen by the agent. */
  async image(name) {
    const id = `${name}-image`;
    await thread(id, name);
    const all = { red: [230, 20, 20], green: [20, 170, 40], blue: [20, 60, 230], yellow: [250, 225, 20] };
    const [left, right] = Object.keys(all).sort(() => Math.random() - 0.5);
    const attachments = [await server.upload("image", "flag.png", "image/png", twoColours(all[left], all[right]))];
    const seen = await turn(name, "Which two colours does the attached picture show, from left to right? Just answer with the two words, without any tool.", { threadId: id, attachments });
    const what = `${name}: it sees an uploaded picture (${left}, ${right})`;
    if (usable(what, seen, true)) check(what, seen.status === "completed" && new RegExp(`${left}[^]*${right}`, "i").test(seen.said), seen);
  },
  /** What a command prints is shown while it runs, and a new title reaches the running session. */
  async "live-output"(name) {
    const command = "for i in 1 2 3 4 5 6; do echo line $i; sleep 1; done";
    const id = `${name}-live`;
    const title = `Renamed ${name} ${Date.now()}`;
    await thread(id, name);
    let live, renamed, native;
    const shown = () => (live?.got ?? []).filter((frame) => frame.running && /line \d/.test(frame.text));
    const seen = await turn(name, `Please run exactly \`${command}\` in the foreground, and then say OK. ${only}`, {
      threadId: id, command, decision: "accept",
      during: async (run, state) => {
        const item = state.turnItems.find((i) => i.type === "command_execution" && i.status === "running");
        if (item && !live) live = server.stream("orchestration.subscribeCommandOutput", { threadId: id, itemId: item.id });
        if (!renamed && shown().length) renamed = await send({ type: "thread.metadata.update", commandId: `${id}-title`, threadId: id, title });
        native = state.providerThreads?.[0]?.nativeThreadRef?.nativeId ?? native;
      },
    });
    if (!usable(`${name}: a running command's output is shown`, seen, seen.asked > 0 || !!live)) return;
    const frames = live?.got ?? [];
    const last = frames.at(-1);
    console.log(`     ${name}: lines at each frame ${frames.map((f) => `${(f.text.match(/line \d/g) ?? []).length}${f.running ? "" : " at the end"}`).join(", ")}`);
    check(`${name}: a running command's output is shown as it comes`, new Set(shown().map((f) => f.text)).size >= 3 && !/line 6/.test(shown()[0].text), frames);
    check(`${name}: its end shows all of it`, last?.running === false && /line 1[^]*line 6/.test(last.text), last);
    check(`${name}: the provider has the new title`, renamed?._tag === "Success" && (await until(() => titleOf(name, native) === title, 5000)), { native, renamed, title: titleOf(name, native) });
  },
  /** The agent finds T3 Code's own tools, and one of them answers. */
  async tools(name) {
    const id = `${name}-tools`;
    await thread(id, name);
    const seen = await turn(name, "Call the tool t3_project_list of the MCP server t3-code once, with no arguments, and then say the title of the one project it lists. If you do not see it at once, it is among your deferred or code mode tools under that exact name. Call no other tool, run no command, and look at no notes or files.", { threadId: id, tool: "t3_project_list" });
    // The project's title is nowhere in the prompt, so only the tool can have told it.
    const calls = seen.items?.filter((item) => isTool(item, "t3_project_list")) ?? [];
    const what = `${name}: it calls one of T3 Code's own tools`;
    if (usable(what, seen, calls.length > 0)) check(what, seen.status === "completed" && calls.some((c) => c.status === "completed") && /\bCheck\b/.test(seen.said), seen);
  },
  /** A question of the agent waits for an answer, and the agent gets it. */
  async question(name) {
    const id = `${name}-question`;
    // Codex has its question tool only while planning.
    await thread(id, name, name === "codex" ? "plan" : "default");
    let picked;
    const seen = await turn(name, name === "codex"
      ? "Let us plan one hot drink for a guest. You cannot find out what they like, so ask me with request_user_input: tea or coffee? Look at nothing and run nothing. Once I answered, say which drink it is in one sentence and stop."
      : "Call your AskUserQuestion tool once, not plain text, to ask me whether I prefer tea or coffee, with those two options. Use no other tool. Then answer with the drink I picked and stop.", {
      threadId: id,
      answer: (questions) => {
        picked = questions[0].options.at(-1).label;
        return Object.fromEntries(questions.map((q) => [q.id, q.options.at(-1).label]));
      },
    });
    const what = `${name}: a question is answered and the agent goes on`;
    if (!usable(what, seen, seen.questions > 0)) return;
    const last = seen.items.filter((item) => item.type === "assistant_message").at(-1)?.text ?? "";
    const [drink, other] = /coffee/i.test(picked) ? [/coffee/i, /\btea\b/i] : [/\btea\b/i, /coffee/i];
    check(what, seen.status === "completed" && drink.test(last) && !other.test(last), { picked, last, ...seen });
  },
};
/** Three turns: in a new process, in the same one, and after the server closed it. How long each took to say something. */
parts.idle = async (name) => {
  const threadId = `${name}-idle`;
  // Not the programs the server asks for models and limits.
  const alive = () => server.family().filter((p) => (name === "codex" ? /app-server.*thread_unload_delay/ : /stream-json(?!.*--no-session-persistence)/).test(p.command)).length;
  const first = {};
  const ask = async (when) => {
    const view = server.stream("orchestration.subscribeThread", { threadId });
    await until(() => view.got.length > 0);
    const old = view.got.length;
    const from = Date.now();
    const words = until(() => view.got.slice(old).some((v) => /"type":"assistant_message"[^{}]*"text":"[^"]|"text":"[^"][^{}]*"type":"assistant_message"/.test(JSON.stringify(v))) && Date.now() - from, 60000);
    const seen = await turn(name, "Reply with only the word OK. Use no tool.", { threadId });
    first[when] = await words;
    // An open view would keep an idle Codex.
    view.stop();
    return seen;
  };
  await thread(threadId, name);
  const seen = [await ask("new"), await ask("running")];
  const there = alive() > 0;
  const closed = there && await until(async () => alive() === 0 || pause(500).then(() => false), 150000);
  seen.push(await ask("resumed"));
  const what = `${name}: an idle agent is closed after two minutes and goes on with the next message`;
  if (usable(what, seen.find((s) => s.elsewhere) ?? seen[2], true)) check(what, closed && seen.every((s) => s.status === "completed"), { there, closed, status: seen.map((s) => s.status) });
  console.log(`     ${name}: first word after ${first.new} ms in a new process, ${first.running} ms in a running one, ${first.resumed} ms after a resume`);
};
for (const step of ["command", "decline", "stop", "steer", "image", "question", "live-output", "tools", "idle"]) {
  if (steps.has(step)) await Promise.all(names.map((name) => parts[step](name)));
}

const agents = server.family().filter((p) => /app-server|stream-json/.test(p.command));
check(`agents run below the server (${agents.length})`, agents.length > 0);
await server.stop();
if (steps.has("resume")) {
  server = await start();
  await Promise.all(names.map(async (name) => {
    const seen = await turn(name, "What did I say my favourite word was? Just answer, without any tool.");
    const what = `${name}: after a restart it still remembers`;
    if (usable(what, seen, true)) check(what, seen.status === "completed" && seen.said.toLowerCase().includes(word[name]), seen);
  }));
  await server.stop("KILL");
}
finish(place.root);
