#!/usr/bin/env node
// Stands in for the `claude` program in past_check.sh, so that turns can run without a model. It
// speaks as much of Claude Code's stream-json as the server listens to, and does one thing: the
// message "WRITE name words" puts the words into that file of its folder. No network, no other files.
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { basename, join } from "node:path";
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
  process.stdin.on("end", () => say({ type: "result", subtype: "success", is_error: false, result: "", structured_output: { title: `Named at ${Date.now()}`, needsRefinement: false } }));
} else {
  const session_id = after("--resume") ?? randomUUID();
  const model = after("--model") ?? "claude-haiku-5-5";
  let begun = false;
  const message = (role, content) => ({ type: role, uuid: randomUUID(), session_id, parent_tool_use_id: null, message: { id: `msg_${randomUUID()}`, role, content, usage: { input_tokens: 1, output_tokens: 1 } } });
  createInterface({ input: process.stdin }).on("line", (line) => {
    const m = JSON.parse(line);
    if (m.type === "control_request") {
      const response = m.request.subtype === "initialize" ? { commands: [], models: [], account: { email: "stand-in@example.com", subscriptionType: "max", tokenSource: "claude.ai" } } : {};
      say({ type: "control_response", response: { subtype: "success", request_id: m.request_id, response } });
    }
    if (m.type !== "user") return;
    if (!begun) say({ type: "system", subtype: "init", uuid: randomUUID(), session_id, model, cwd: process.cwd(), tools: [] });
    begun = true;
    const parts = typeof m.message.content === "string" ? [{ type: "text", text: m.message.content }] : m.message.content;
    const text = parts.filter((p) => p.type === "text").map((p) => p.text).join("\n");
    const pictures = parts.filter((p) => p.type === "image").length;
    const order = text.match(/WRITE (\S+) (\S+)/);
    if (order) {
      const file_path = join(process.cwd(), basename(order[1]));
      const id = `toolu_${randomUUID()}`;
      say(message("assistant", [{ type: "tool_use", id, name: "Write", input: { file_path, content: `${order[2]}\n` } }]));
      writeFileSync(file_path, `${order[2]}\n`);
      say(message("user", [{ type: "tool_result", tool_use_id: id, content: "File written" }]));
    }
    const words = order ? `Wrote ${basename(order[1])}.` : `Saw ${pictures} picture${pictures === 1 ? "" : "s"}.`;
    say(message("assistant", [{ type: "text", text: words }]));
    say({ type: "result", subtype: "success", is_error: false, uuid: randomUUID(), session_id, result: words, num_turns: 1, usage: { input_tokens: 1, output_tokens: 1 }, modelUsage: {} });
  });
}
