// A stand-in model for the real Codex program: no account, no network. Tests of both servers use it.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Answers of a model that started again have names of their own, too.
let answered = 0;

/** Starts the model and writes the home's settings, with the Codex instances `codex` and `second`. */
export async function startModel(root, home) {
  // Answers every message with its last words, and titles with TITLE=…. With ASK in it, and in plan
  // mode, it asks the user a question first.
  // With RUN in it, it wants to run a command that nobody allows.
  const asked = [];
  const said = (content) => (typeof content === "string" ? content : (content ?? []).map((c) => c.text ?? `[${c.type}]`).join(""));
  /** `slow` tells of which prompts to take long over, besides those with SLOW in them, `long` how long. */
  const out = { asked, slow: null, long: 4000, close: () => (model.close(), model.closeAllConnections()) };
  const model = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    if (request.method !== "POST" || !request.url.endsWith("/responses")) return void response.writeHead(404).end();
    const input = JSON.parse(body);
    const talk = input.input.filter((i) => i.role === "user" || i.role === "assistant").map((i) => `${i.role}: ${said(i.content)}`);
    const own = talk.filter((t) => !/^user: (<environment_context>|# AGENTS|<user_instructions>|<permissions)/.test(t));
    const last = own.at(-1) ?? "";
    // The official server also asks for the user's next words. Ours does not yet.
    const aside = Boolean(input.text?.format) || last.includes("Predict the human user's next message");
    const number = aside ? "aside" : ++answered;
    asked.push({ kind: input.text?.format ? "json" : aside ? "aside" : "turn", talk: own });
    if (last.includes("SLOW") || (!aside && out.slow?.test(last))) await wait(out.long);
    const text = input.text?.format
      ? JSON.stringify({ title: /TITLE=(\w+)/.exec(last)?.[1]?.replaceAll("_", " ") ?? "Stub title", needsRefinement: false })
      : `Answer to: ${last.split("User message:\n").at(-1).replace(/^user: /, "").slice(0, 40)}`;
    const asks = last.includes("ASK") && !input.input.slice(input.input.findLastIndex((i) => i.role === "user")).some((i) => i.type === "function_call_output");
    const runs = !aside && last.includes("RUN");
    const question = { questions: [{ id: "color", header: "Color", question: "Which color?", options: [{ label: "Red", description: "Warm" }, { label: "Blue", description: "Cold" }] }] };
    const item = runs ? { type: "function_call", id: `fc_${number}`, call_id: `call_${number}`, name: "exec_command", arguments: JSON.stringify({ cmd: "touch made.txt" }), status: "completed" } : !aside && asks ? { type: "function_call", id: `fc_${number}`, call_id: `call_${number}`, name: "request_user_input", arguments: JSON.stringify(question), status: "completed" } : { type: "message", id: `msg_${number}`, role: "assistant", status: "completed", content: [{ type: "output_text", text, annotations: [] }] };
    const usage = { input_tokens: 1000, input_tokens_details: { cached_tokens: 0 }, output_tokens: 10, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 1010 };
    const answer = { id: `resp_${number}`, object: "response", status: "completed", output: [item], usage };
    response.writeHead(200, { "content-type": "text/event-stream" });
    for (const event of [
      { type: "response.created", response: { ...answer, status: "in_progress", output: [] } },
      { type: "response.output_item.added", output_index: 0, item: { ...item, status: "in_progress", ...(item.content ? { content: [] } : { arguments: "" }) } },
      ...(item.content ? [{ type: "response.output_text.delta", item_id: item.id, output_index: 0, content_index: 0, delta: text }] : []),
      { type: "response.output_item.done", output_index: 0, item },
      { type: "response.completed", response: answer },
    ]) response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    response.end();
  });
  await new Promise((resolve) => model.listen(Number(process.env.MODEL_PORT ?? 0), "127.0.0.1", resolve));

  const program = process.env.CODEX ?? execFileSync("/bin/sh", ["-c", "command -v codex"], { encoding: "utf8" }).trim();
  for (const name of ["one", "two"]) {
    mkdirSync(join(root, name), { recursive: true });
    writeFileSync(join(root, name, "config.toml"), `model_provider = "stub"
  check_for_update_on_startup = false
  [analytics]
  enabled = false
  [model_providers.stub]
  name = "Stub"
  base_url = "http://127.0.0.1:${model.address().port}/v1"
  wire_api = "responses"
  request_max_retries = 0
  stream_max_retries = 0
  `);
  }
  const instance = (name) => ({ driver: "codex", enabled: true, config: { binaryPath: program, homePath: join(root, name) } });
  mkdirSync(join(home, "userdata"), { recursive: true });
  writeFileSync(join(home, "userdata/settings.json"), JSON.stringify({
    providerInstances: { codex: instance("one"), second: instance("two"), claudeAgent: { driver: "claudeAgent", enabled: false, config: { binaryPath: "/nowhere/claude" } } },
    textGenerationModelSelection: { instanceId: "codex", model: "gpt-6-luna" },
  }));
  await wait(3000);
  return out;
}
