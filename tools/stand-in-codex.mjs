// Stands in for `codex` without a model. As `codex exec` it writes commit messages, titles and
// descriptions. As an app-server it says OK to every message, and pretends to have run the commands
// that a message orders with lines such as `run: git push`, or, after three seconds and in vain,
// `fail: git push`; after `wait` it goes on until it is stopped. It writes review guides too. It runs nothing. What it was asked goes to `prompts.ndjson`.
import fs from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { guide, note } from "./stand-in-guide.mjs";

const args = process.argv.slice(2);
const after = (name) => args[args.indexOf(name) + 1];
if (args.includes("--version")) { console.log("codex-cli 0.180.0"); process.exit(0); }
if (args.includes("mcp") && args.includes("list")) { console.log("[]"); process.exit(0); }
if (args.includes("app-server")) await serve();
if (args[0] !== "exec") process.exit(1);
const prompt = fs.readFileSync(0, "utf8");
fs.appendFileSync(path.join(process.env.T3_STAND_IN_GH, "prompts.ndjson"), `${JSON.stringify({ prompt, source: after("--thread-source") })}\n`);
const asks = JSON.parse(fs.readFileSync(after("--output-schema"), "utf8"));
if (asks.properties.stops) {
  note({ args: args.map((a, i) => (["--output-schema", "--output-last-message"].includes(args[i - 1]) ? "FILE" : a)), schema: asks, prompt });
  fs.writeFileSync(after("--output-last-message"), JSON.stringify(await guide(prompt)));
  process.exit(0);
}
const wanted = Object.keys(asks.properties);
const words = { title: "Add the written thing", body: "## Summary\n- It \"works\"\n\n## Testing\n- Not run", subject: "Write the thing.", branch: "written thing", needsRefinement: false };
fs.writeFileSync(after("--output-last-message"), JSON.stringify(Object.fromEntries(wanted.map((key) => [key, words[key]]))));

async function serve() {
  const say = (message) => console.log(JSON.stringify(message));
  const [thread, turns] = [{ id: `native-${process.pid}`, historyMode: "paginated" }, { n: 0 }];
  const tell = (method, params) => say({ method, params: { threadId: thread.id, turnId: turns.now, ...params } });
  const over = (status) => { tell("turn/completed", { turn: { id: turns.now, status } }); turns.now = undefined; };
  for await (const line of createInterface({ input: process.stdin })) {
    const { id, method, params } = JSON.parse(line);
    if (id === undefined || !method) continue;
    if (method === "turn/start") {
      const text = params.input.map((part) => part.text ?? "").join("\n");
      turns.now = `${thread.id}-turn-${++turns.n}`;
      say({ id, result: { turn: { id: turns.now, status: "inProgress" } } });
      tell("turn/started", { turn: { id: turns.now, status: "inProgress" } });
      for (const [i, [, how, command]] of [...text.matchAll(/^(run|fail): (.+)$/gm)].entries()) {
        const item = { type: "commandExecution", id: `${turns.now}-${i}`, command, processId: null, status: "inProgress" };
        tell("item/started", { item });
        if (how === "fail") await new Promise((done) => setTimeout(done, 3000));
        tell("item/completed", { item: { ...item, status: "completed", exitCode: how === "fail" ? 1 : 0, aggregatedOutput: "" } });
      }
      if (/^wait$/m.test(text)) continue;
      tell("item/completed", { item: { type: "agentMessage", id: `${turns.now}-said`, text: "OK" } });
      over("completed");
    } else if (method === "turn/interrupt") {
      say({ id, result: {} });
      if (turns.now) over("interrupted");
    } else if (/^thread\/(start|resume)$/.test(method)) say({ id, result: { thread, model: "stand-in" } });
    else say({ id, result: method === "config/read" ? { config: {} } : method === "account/read" ? { account: { type: "apiKey" } } : { data: [] } });
  }
  process.exit(0);
}
