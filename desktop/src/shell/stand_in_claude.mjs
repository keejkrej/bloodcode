#!/usr/bin/env node
// Stands in for the `claude` program in past_check.sh and web/check.sh, so that turns can run
// without a model. It speaks as much of Claude Code's stream-json as the server listens to, and
// takes four orders: "WRITE name word" puts the word into that file of its folder, "ASK name word"
// does so once it is allowed, "QUESTION" asks which color, "COUNT n" says n numbers, ten a second,
// and "AGENT word" has an agent look for the word for two seconds. No network, no other files.
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { createInterface } from "node:readline";

const args = process.argv.slice(2);
const after = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const say = (line) => process.stdout.write(`${JSON.stringify(line)}\n`);
if (args.includes("--version")) {
  // With --stand-in a version no real program has, for a check that must not reach one by mistake.
  console.log(`${args.includes("--stand-in") ? "2.1.99999" : "2.1.300"} (Claude Code)`);
  process.exit(0);
}
if (args.includes("-p")) {
  // The server asks for a title.
  process.stdin.resume();
  process.stdin.on("end", () => say({ type: "result", subtype: "success", is_error: false, result: "", structured_output: { title: `Named at ${Date.now()}`, needsRefinement: false } }));
} else {
  const session_id = after("--resume") ?? randomUUID();
  const model = after("--model") ?? "claude-haiku-5-5";
  let begun = false;
  const waiting = new Map();
  const permission = (tool_name, input) => new Promise((done) => {
    const request_id = randomUUID();
    waiting.set(request_id, done);
    say({ type: "control_request", request_id, request: { subtype: "can_use_tool", tool_name, input, tool_use_id: `toolu_${randomUUID()}` } });
  });
  const message = (role, content) => ({ type: role, uuid: randomUUID(), session_id, parent_tool_use_id: null, message: { id: `msg_${randomUUID()}`, role, content, usage: { input_tokens: 1, output_tokens: 1 } } });
  createInterface({ input: process.stdin }).on("line", async (line) => {
    const m = JSON.parse(line);
    if (m.type === "control_response") {
      waiting.get(m.response.request_id)?.(m.response.response ?? {});
      waiting.delete(m.response.request_id);
    }
    if (m.type === "control_request") {
      const response = m.request.subtype === "initialize" ? { commands: [], models: [], account: { email: "stand-in@example.com", subscriptionType: "max", tokenSource: "claude.ai" } } : m.request.subtype === "mcp_set_servers" ? { added: [], removed: [], errors: {} } : {};
      say({ type: "control_response", response: { subtype: "success", request_id: m.request_id, response } });
    }
    if (m.type !== "user") return;
    if (!begun) say({ type: "system", subtype: "init", uuid: randomUUID(), session_id, model, cwd: process.cwd(), tools: [] });
    begun = true;
    const parts = typeof m.message.content === "string" ? [{ type: "text", text: m.message.content }] : m.message.content;
    const text = parts.filter((p) => p.type === "text").map((p) => p.text).join("\n");
    const pictures = parts.filter((p) => p.type === "image").length;
    // The last one: a server that starts a new session puts the earlier messages in front.
    const order = [...text.matchAll(/WRITE (\S+) (\S+)/g)].at(-1);
    if (order) {
      const file_path = join(process.cwd(), basename(order[1]));
      const id = `toolu_${randomUUID()}`;
      say(message("assistant", [{ type: "tool_use", id, name: "Write", input: { file_path, content: `${order[2]}\n` } }]));
      writeFileSync(file_path, `${order[2]}\n`);
      say(message("user", [{ type: "tool_result", tool_use_id: id, content: "File written" }]));
    }
    const ask = text.match(/ASK (\S+) (\S+)/);
    let answer = "";
    if (ask) {
      const got = await permission("Bash", { command: `echo ${ask[2]} > ${basename(ask[1])}`, description: "Write a word to a file" });
      if (got.behavior === "allow") writeFileSync(join(process.cwd(), basename(ask[1])), `${ask[2]}\n`);
      answer = got.behavior === "allow" ? `Allowed to write ${basename(ask[1])}.` : `Not allowed to write ${basename(ask[1])}.`;
    }
    if (/QUESTION/.test(text)) {
      const got = await permission("AskUserQuestion", { questions: [{ question: "Which color?", header: "Color", multiSelect: false, options: [{ label: "Red", description: "Warm" }, { label: "Blue", description: "Cool" }] }] });
      answer = `You chose ${Object.values(got.updatedInput?.answers ?? {}).join(", ") || "nothing"}.`;
    }
    const count = text.match(/COUNT (\d+)/);
    for (let n = 1; count && n <= Number(count[1]); n++) {
      say(message("assistant", [{ type: "text", text: `Number ${n}.` }]));
      await new Promise((done) => setTimeout(done, 100));
    }
    const agent = text.match(/AGENT (\S+)/);
    if (agent) {
      const tool_use_id = `toolu_${randomUUID()}`;
      const task = { type: "system", task_id: randomUUID(), tool_use_id, session_id };
      const prompt = `Look for the word ${agent[1]}.`;
      say(message("assistant", [{ type: "tool_use", id: tool_use_id, name: "Agent", input: { description: `Look for ${agent[1]}`, prompt } }]));
      say({ ...task, subtype: "task_started", uuid: randomUUID(), description: `Look for ${agent[1]}`, task_type: "local_agent", prompt });
      say({ ...task, subtype: "task_progress", uuid: randomUUID(), description: "Reading note.txt", usage: { total_tokens: 1, tool_uses: 1, duration_ms: 1 }, last_tool_name: "Read" });
      await new Promise((done) => setTimeout(done, 2000));
      say({ ...task, subtype: "task_notification", uuid: randomUUID(), status: "completed", output_file: "", summary: `Look for ${agent[1]}`, usage: { total_tokens: 1, tool_uses: 1, duration_ms: 2000 } });
      say(message("user", [{ type: "tool_result", tool_use_id, content: [{ type: "text", text: `Found ${agent[1]} once.` }] }]));
      answer = "The agent is back.";
    }
    const words = answer ? answer : order ? `Wrote ${basename(order[1])}.` : `Saw ${pictures} picture${pictures === 1 ? "" : "s"}.`;
    say(message("assistant", [{ type: "text", text: words }]));
    say({ type: "result", subtype: "success", is_error: false, uuid: randomUUID(), session_id, result: words, num_turns: 1, usage: { input_tokens: 1, output_tokens: 1 }, modelUsage: {} });
  });
}
