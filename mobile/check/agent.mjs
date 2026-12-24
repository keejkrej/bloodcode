#!/usr/bin/env node
// Stands in for the `claude` program in check.sh, so that turns run without a model. It speaks as
// much of Claude Code's stream-json as the server listens to. No network, and the only file it
// writes is approved.txt in its folder, after a yes. A message with "approve" makes it ask for
// permission, one with "question" makes it ask a question, one with "wait" goes on until stopped,
// and one with "long" gets a long answer.
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

const args = process.argv.slice(2);
const after = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const say = (line) => process.stdout.write(`${JSON.stringify(line)}\n`);
if (args.includes("--version")) {
  console.log("2.1.300 (Claude Code)");
  process.exit(0);
}
if (args.includes("-p")) {
  // The server asks for a title.
  process.stdin.resume();
  process.stdin.on("end", () => say({ type: "result", subtype: "success", is_error: false, result: "", structured_output: { title: "Checked by phone", needsRefinement: false } }));
} else {
  const session_id = after("--resume") ?? randomUUID();
  const model = after("--model") ?? "claude-haiku-5-5";
  const asked = new Map();
  let begun = false;
  const message = (role, content) => ({ type: role, uuid: randomUUID(), session_id, parent_tool_use_id: null, message: { id: `msg_${randomUUID()}`, role, content, usage: { input_tokens: 1, output_tokens: 1 } } });
  const end = (words) => {
    say(message("assistant", [{ type: "text", text: words }]));
    say({ type: "result", subtype: "success", is_error: false, uuid: randomUUID(), session_id, result: words, num_turns: 1, usage: { input_tokens: 1, output_tokens: 1 }, modelUsage: {} });
  };
  const ask = (tool_name, input, then) => {
    const tool_use_id = `toolu_${randomUUID()}`;
    const request_id = randomUUID();
    say(message("assistant", [{ type: "tool_use", id: tool_use_id, name: tool_name, input }]));
    asked.set(request_id, (answer) => {
      const yes = answer.behavior === "allow";
      say(message("user", [{ type: "tool_result", tool_use_id, content: yes ? "Done" : "Declined", is_error: !yes }]));
      then(yes, answer);
    });
    say({ type: "control_request", request_id, request: { subtype: "can_use_tool", tool_name, input, tool_use_id } });
  };
  createInterface({ input: process.stdin }).on("line", (line) => {
    const m = JSON.parse(line);
    if (m.type === "control_response") {
      const then = asked.get(m.response.request_id);
      asked.delete(m.response.request_id);
      then?.(m.response.response ?? {});
    }
    if (m.type === "control_request") {
      const response = m.request.subtype === "initialize" ? { commands: [], models: [], account: { email: "stand-in@example.com", subscriptionType: "max", tokenSource: "claude.ai" } } : {};
      say({ type: "control_response", response: { subtype: "success", request_id: m.request_id, response } });
      if (m.request.subtype === "interrupt") say({ type: "result", subtype: "error_during_execution", is_error: true, uuid: randomUUID(), session_id, num_turns: 1, usage: { input_tokens: 1, output_tokens: 1 }, modelUsage: {} });
    }
    if (m.type !== "user") return;
    if (!begun) say({ type: "system", subtype: "init", uuid: randomUUID(), session_id, model, cwd: process.cwd(), tools: [] });
    begun = true;
    const text = (typeof m.message.content === "string" ? m.message.content : m.message.content.map((p) => p.text ?? "").join("\n")).toLowerCase();
    if (text.includes("approve")) ask("Bash", { command: "touch approved.txt", description: "Make a file" }, (yes) => {
      if (yes) writeFileSync(join(process.cwd(), "approved.txt"), "yes\n");
      end(yes ? "You said yes, so the file is there." : "You said no, so nothing happened.");
    });
    else if (text.includes("question")) ask("AskUserQuestion", { questions: [{ question: "Which colour?", header: "Colour", multiSelect: false, options: [{ label: "Green", description: "Like grass" }, { label: "Blue", description: "Like the sea" }] }] }, (yes, answer) => end(`You chose ${Object.values(answer.updatedInput?.answers ?? {}).join(", ") || "nothing"}.`));
    else if (text.includes("wait")) say(message("assistant", [{ type: "text", text: "Waiting until you stop me." }]));
    else if (text.includes("long")) end(Array.from({ length: 60 }, (_, i) => `Paragraph ${i + 1} of the long answer, with **some** \`code\` in it.`).join("\n\n"));
    else end(`Hello from the stand-in agent. You wrote: ${text}`);
  });
}
