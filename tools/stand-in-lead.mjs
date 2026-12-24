// Plays `claude` for a very long thread, as one that leads other agents for days: no model, no network
// but T3's own tools. Started by the wrapper that `long-thread.mjs` writes: node stand-in-lead.mjs WORK ARGS…
//
// A prompt says what its turn does, one step a line:
//   WORK n          n pieces of work: thoughts, words, commands with their output, files read and changed
//   BULK n          a command that prints n KB
//   BURST           sixty large replies during generation
//   REPORT          a long answer with a table, code, and links to agents' threads and files
//   COMPACT         the context is compacted
//   LATER name      a command in the background that ends when the file WORK/go/name is there
//   HOLD name       goes on when that file is there
//   CALL tool {…}   only during generation, delegates or sends a message back to the lead
//   ASK question    asks which of two
//   COUNT n ms WHAT says n numbers, one every ms, as "WHAT 1." or "Number 1."
//   RUN touch approved   asks for permission, then writes a marker in this test's repository
//   SAY text        a last word
// A message that comes while a turn is at work is read between two steps, and said to be.
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { mcp } from "../server/src/tools/check/mcp.mjs";

const [work, ...args] = process.argv.slice(2);
const at = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const write = async (line) => { if (!process.stdout.write(`${JSON.stringify(line)}\n`)) await new Promise((done) => process.stdout.once("drain", done)); };
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
if (args.includes("--version")) { console.log("2.1.310 (Claude Code)"); process.exit(0); }
if (args[0] === "auth") { console.log(JSON.stringify({ loggedIn: true, authMethod: "claude.ai" })); process.exit(0); }
if (args[0] === "mcp" || args[0] === "plugin") { console.log("[]"); process.exit(0); }

/** The same words for the same turn, so that two builds of a thread are alike. */
let seed = 7;
const roll = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 8) % n; };
const WORDS = "the a one of to and in that it is for on with as was at by this from or had not but what all were when we there can an your which their said if do will each about how up out them then she many some so these would other into has more her two like him see time could no make than first been its who now people my made over did down only way find use may water long little very after words called just where most know get through back much before go good new write our used me man too any day same right look think also around another came come work three must because does part even place well such here take why things help put years different away again off went old number great tell men say small every found still between name should home big give air line set own under read last never us left end along while might next sound below saw something thought both few those always".split(" ");
const words = (n) => Array.from({ length: n }, () => WORDS[roll(WORDS.length)]).join(" ");
const sentence = () => { const s = words(6 + roll(14)); return `${s[0].toUpperCase()}${s.slice(1)}.`; };
const prose = (n) => Array.from({ length: n }, sentence).join(" ");
const code = (n) => Array.from({ length: n }, (_, i) => `${"    ".repeat(roll(3))}let ${WORDS[roll(150)]}_${i} = ${WORDS[roll(150)]}(${roll(900)}, "${words(2)}")`).join("\n");

const threads = () => { try { return fs.readFileSync(path.join(work, "threads"), "utf8").trim().split("\n"); } catch { return []; } };
const files = () => { try { return fs.readFileSync(path.join(work, "files"), "utf8").trim().split("\n"); } catch { return []; } };
const report = () => {
  const links = threads().map((l) => `- ${l}: ${sentence()}`), named = files().map((f) => `- [${path.basename(f)}](${f}) ${words(5)}`);
  return [`## ${sentence()}`, prose(6), `### ${words(3)}`, ...links, "", ...named, "", "| What | Before | After |", "| --- | --- | --- |", ...Array.from({ length: 5 }, () => `| ${words(4)} | ${roll(900)} ms | ${roll(90)} ms |`), "", `\`\`\`ts\n${code(18)}\n\`\`\``, prose(5), `1. **${words(3)}**: ${sentence()}`, `2. \`${words(1)}\`: ${sentence()}`, "", prose(4)].join("\n");
};

if (args.includes("-p")) {
  process.stdin.resume();
  process.stdin.on("end", () => write({ type: "result", subtype: "success", is_error: false, result: "", structured_output: { title: "Named by the stand-in", needsRefinement: false } }));
} else {
  const session_id = at("--resume") ?? at("--session-id") ?? randomUUID(), model = at("--model") ?? "claude-haiku-5-5";
  const usage = { input_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 1 };
  const emit = (line) => write({ ...line, session_id, uuid: line.uuid ?? randomUUID() });
  const speak = (content) => emit({ type: "assistant", parent_tool_use_id: null, message: { id: `msg_${randomUUID()}`, type: "message", model, role: "assistant", content, usage } });
  const answered = (tool_use_id, content, more = {}) => emit({ type: "user", parent_tool_use_id: null, message: { role: "user", content: [{ type: "tool_result", tool_use_id, content }] }, ...more });
  const beginTool = async (name, input) => {
    const id = `toolu_${randomUUID()}`;
    await speak([{ type: "tool_use", id, name, input }]);
    return id;
  };
  const tool = async (name, input, content, more) => answered(await beginTool(name, input), content, more);
  const waiting = new Map();
  let servers = {};
  const take = (config) => { servers = config ?? {}; };
  if (at("--mcp-config")) { const c = at("--mcp-config"); take(JSON.parse(c.startsWith("{") ? c : fs.readFileSync(c, "utf8")).mcpServers); }
  const permission = async (tool_name, input) => {
    const request_id = randomUUID(), tool_use_id = `toolu_${randomUUID()}`;
    await speak([{ type: "tool_use", id: tool_use_id, name: tool_name, input }]);
    const got = await new Promise((done) => { waiting.set(request_id, done); write({ type: "control_request", request_id, request: { subtype: "can_use_tool", tool_name, input, tool_use_id } }); });
    return { ...got, tool_use_id };
  };
  const gone = (name) => /^[a-zA-Z0-9_-]+$/.test(name) && fs.existsSync(path.join(work, "go", name));

  const piece = async () => {
    const what = roll(100), dir = process.cwd(), file = path.join(dir, "src", `${WORDS[roll(150)]}.blood`);
    if (what < 46) return speak([{ type: "thinking", thinking: prose(2 + roll(9)), signature: "x" }]);
    if (what < 56) return speak([{ type: "text", text: `${prose(1 + roll(4))} See \`${file}:${1 + roll(400)}\`.` }]);
    if (what < 87) { const lines = roll(100) < 4 ? 900 : 3 + roll(60); return tool("Bash", { command: `rg -n ${words(1)} src | head -${lines}`, description: words(5) }, Array.from({ length: lines }, () => words(9)).join("\n")); }
    if (what < 93) return tool("Read", { file_path: file }, code(60 + roll(120)));
    const was = code(3 + roll(12)), now = code(3 + roll(20));
    return tool("Edit", { file_path: file, old_string: was, new_string: now }, `The file ${file} has been updated.`, { tool_use_result: { filePath: file, oldString: was, newString: now, structuredPatch: [{ oldStart: 10, oldLines: was.split("\n").length, newStart: 10, newLines: now.split("\n").length, lines: [...was.split("\n").map((l) => `-${l}`), ...now.split("\n").map((l) => `+${l}`)] }] } });
  };
  const later = (name) => {
    const task_id = randomUUID().slice(0, 8), tool_use_id = `toolu_${randomUUID()}`, task = { type: "system", task_id, tool_use_id }, command = `until test -e ${name}; do sleep 1; done`;
    (async () => {
      await speak([{ type: "tool_use", id: tool_use_id, name: "Bash", input: { command, description: `Wait for ${name}`, run_in_background: true } }]);
      await emit({ ...task, subtype: "task_started", description: `Wait for ${name}`, task_type: "local_bash" });
      await answered(tool_use_id, `Command running in background with ID: ${task_id}.`, { tool_use_result: { backgroundTaskId: task_id, stdout: "", stderr: "" } });
      while (!gone(name)) await pause(200);
      await emit({ ...task, subtype: "task_notification", status: "completed", output_file: "", summary: `Wait for ${name}` });
    })();
  };

  let live;
  const queue = [], came = [];
  const read = async () => { while (came.length) { const m = came.shift(); await emit({ ...m, isReplay: true }); await speak([{ type: "text", text: `Read while at work: ${m.words.slice(0, 200)}` }]); } };
  const next = async () => {
    if (live || !queue.length) return;
    const mine = (live = { stopped: false }), { words: prompt } = queue.shift();
    seed = [...prompt].reduce((n, c) => (Math.imul(n, 31) + c.charCodeAt(0)) >>> 0, 7);
    // Claude announces each turn, even when it reuses the process and calls a tool first.
    await emit({ type: "system", subtype: "init", model, cwd: process.cwd(), tools: [], mcp_servers: Object.keys(servers).map((name) => ({ name, status: "connected" })), permissionMode: at("--permission-mode") ?? "default", slash_commands: [], skills: [], agents: [], plugins: [], output_style: "default", apiKeySource: "none", claude_code_version: "2.1.310" });
    let last = "Done.";
    for (const line of prompt.split("\n")) {
      if (mine.stopped) break;
      const [, step, rest = ""] = line.match(/^(?:Task: |Prompt: )?([A-Z]+) ?(.*)$/) ?? [];
      await read();
      if (step === "WORK") for (let i = 0; i < Number(rest) && !mine.stopped; i++) { await piece(); if (i % 5 === 0) { await read(); await pause(1); } }
      else if (step === "BULK") {
        const lines = [];
        for (let size = 0; size < Number(rest) * 1024;) {
          const line = words(12);
          lines.push(line);
          size += line.length + 1;
        }
        await tool("Bash", { command: `cat ${words(1)}.log`, description: words(4) }, lines.join("\n"));
      }
      else if (step === "BURST" && process.env.LONG_THREAD_GENERATING === "1") {
        for (let i = 1; i <= 60 && !mine.stopped; i++) {
          last = (`Large reply ${String(i).padStart(2, "0")}.\n\n` + "Synthetic reply with some words. ".repeat(10240)).slice(0, 320 * 1024);
          if (i < 60) { await speak([{ type: "text", text: last }]); await pause(25); }
        }
      }
      else if (step === "REPORT") last = report();
      else if (step === "SAY") last = rest;
      else if (step === "LATER") later(rest);
      else if (step === "HOLD") while (!mine.stopped && !gone(rest)) { await read(); await pause(100); }
      else if (step === "COMPACT") {
        await emit({ type: "system", subtype: "status", status: "compacting" });
        await pause(50);
        await emit({ type: "system", subtype: "compact_boundary", compact_metadata: { trigger: "auto", pre_tokens: 190000, post_tokens: 31000 } });
      } else if (step === "COUNT") {
        const [n, ms = 100, what = "Number"] = rest.split(" ");
        for (let i = 1; i <= Number(n) && !mine.stopped; i++) { await speak([{ type: "text", text: `${what} ${i}.` }]); await read(); await pause(Number(ms)); }
      } else if (step === "RUN" && rest === "touch approved" && process.env.LONG_THREAD_GENERATING === "0") {
        const got = await permission("Bash", { command: rest, description: "Asked for by the check" });
        const allowed = got.behavior === "allow";
        if (allowed) fs.writeFileSync(path.join(work, "..", "repo", "approved"), "", { flag: "wx" });
        await answered(got.tool_use_id, allowed ? "(no output)" : "no");
        last = allowed ? "It ran." : "It was not allowed.";
      } else if (step === "ASK") {
        const got = await permission("AskUserQuestion", { questions: [{ question: rest, header: "Which", multiSelect: false, options: [{ label: "The first", description: "One" }, { label: "The second", description: "Two" }] }] });
        await answered(got.tool_use_id, JSON.stringify(got.updatedInput?.answers ?? {}));
        last = `You chose ${Object.values(got.updatedInput?.answers ?? {}).join(", ") || "nothing"}.`;
      } else if (step === "CALL" && process.env.LONG_THREAD_GENERATING === "1") {
        const cut = rest.indexOf(" "), name = rest.slice(0, cut), input = JSON.parse(rest.slice(cut + 1));
        if (name !== "delegate_task" && !(name === "t3_thread_send" && input.threadId === "lead-of-many")) throw new Error("unexpected stand-in call");
        const id = await beginTool(`mcp__t3-code__${name}`, input);
        const got = servers["t3-code"] ? await mcp(servers["t3-code"]).ask("tools/call", { name, arguments: input }) : { error: { message: "no T3 tools were given" } };
        await answered(id, got.result?.content ?? [{ type: "text", text: got.error?.message ?? "failed" }]);
        fs.appendFileSync(path.join(work, "calls"), `${JSON.stringify({ name, got })}\n`);
        for (const [link] of JSON.stringify(got).matchAll(/\[[^\]"\\]+\]\(t3-thread:\/\/v2\/[^)]+\)/g)) if (!threads().includes(link)) fs.appendFileSync(path.join(work, "threads"), `${link}\n`);
      }
    }
    await read();
    if (!mine.stopped) { await speak([{ type: "text", text: last }]); await emit({ type: "result", subtype: "success", is_error: false, duration_ms: 1, duration_api_ms: 1, num_turns: 1, result: last, total_cost_usd: 0, usage, modelUsage: {}, permission_denials: [] }); }
    else await emit({ type: "result", subtype: "error_during_execution", is_error: true, duration_ms: 1, num_turns: 1, errors: ["interrupted"], terminal_reason: "aborted_streaming", total_cost_usd: 0, usage, modelUsage: {}, permission_denials: [] });
    live = undefined;
    // What came after the last look starts a turn of its own.
    queue.unshift(...came.splice(0));
    void next();
  };
  createInterface({ input: process.stdin }).on("line", (line) => {
    const m = JSON.parse(line);
    if (m.type === "control_response") { waiting.get(m.response.request_id)?.(m.response.response ?? {}); waiting.delete(m.response.request_id); }
    if (m.type === "control_request") {
      const r = m.request, about = { commands: [], agents: [], output_style: "default", available_output_styles: ["default"], models: [], account: { email: "nobody@example.com", subscriptionType: "max", tokenSource: "claude.ai" } };
      if (r.subtype === "mcp_set_servers") take(r.servers);
      if (r.subtype === "interrupt" && live) live.stopped = true;
      write({ type: "control_response", response: { subtype: "success", request_id: m.request_id, response: r.subtype === "initialize" ? about : r.subtype === "mcp_set_servers" ? { added: Object.keys(r.servers), removed: [], errors: {} } : r.subtype === "mcp_status" ? { mcpServers: Object.keys(servers).map((name) => ({ name, status: "connected", tools: [] })) } : {} } });
    }
    if (m.type === "user") {
      const said = m.message.content, message = { ...m, words: typeof said === "string" ? said : said.map((c) => c.text ?? "").join("\n") };
      if (live) came.push(message); else { queue.push(message); void next(); }
    }
  });
}
