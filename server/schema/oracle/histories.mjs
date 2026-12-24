// Compares how we pick and word the history another provider is told with the original's code, on
// random transcripts. usage: node histories.mjs DRIVER DB_FILE REFERENCE_DIR WORK_DIR [ROUNDS] [SEED]
// REFERENCE_DIR is the original's repository; its two source files are copied to WORK_DIR without
// their imports, so nothing needs installing.
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [driver, file, reference, work, rounds = "4000", seed = "1"] = process.argv.slice(2);
const budgets = readFileSync(join(reference, "packages/provider-core/src/server/handoffBudget.ts"), "utf8");
const contracts = readFileSync(join(reference, "packages/contracts/src/orchestrationV2.ts"), "utf8");
const cut = (from, to) => {
  const at = contracts.indexOf(from);
  if (at < 0) throw new Error(`the original has no ${from}`);
  return contracts.slice(at, contracts.indexOf(to, at) + to.length);
};
mkdirSync(work, { recursive: true });
const copy = resolve(work, "handoffBudget.ts");
writeFileSync(copy, [
  /(export )?const IDLE_COMPACTION_TEXT = .*;/.exec(contracts)[0],
  cut("export function isCompactionCommandMessage", "\n}\n"),
  cut("const LEADING_COMMAND", ";\n"),
  cut("export function withMessageSenderNote", "\n}\n"),
  "const Config: any = { Int: () => ({ pipe: () => null }), withDefault: () => null, map: () => null };",
  budgets.replace(/^import [\s\S]*? from "[^"]+";$/gm, ""),
].join("\n"));
const { historicalMessage, limitCommandOutput, selectHistory, renderHistory } = await import(pathToFileURL(copy).href);

let state = Number(seed) >>> 0;
const random = (n) => {
  state = (state + 0x6d2b79f5) >>> 0;
  let t = state;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) % n;
};
const pick = (list) => list[random(list.length)];
const words = ["apple", "/compact", "é", "🍐", "\"", "\\", "\n", " ", "$deploy", "日本", "a\tb", "\u0001", "/clear"];
const text = () => (random(12) === 0 ? pick(["/compact", " /COMPACT ", "", "/review it", "$deploy now", "$5 more"]) : Array.from({ length: random(pick([3, 12, 40, 900])) }, () => pick(words)).join(pick(["", " "])));
const item = (i) => {
  const type = pick(["user_message", "user_message", "assistant_message", "assistant_message", "command_execution", "dynamic_tool", "web_search", "error", "run_interrupt_result", "file_change", "proposed_plan", "reasoning"]);
  const run = random(8) === 0 ? null : `run:${random(3)}`;
  return {
    id: `turn-item:${"x".repeat(random(60))}${i}`, threadId: pick(["t", "u"]), runId: run, providerThreadId: pick([null, "p", "q"]), status: pick(["completed", "failed"]), type, title: pick([null, "T"]),
    ...{
      user_message: { text: text(), attachments: random(4) === 0 ? [{ id: "a" }] : [], createdBy: pick(["user", "agent"]), creationSource: pick(["web", "mcp"]), ...(random(6) === 0 ? { senderThreadId: "s\"1" } : {}), ...(random(6) === 0 ? { scheduledTaskId: "task" } : {}), ...(random(9) === 0 ? { linkedSender: { threadId: "l", environmentId: "e" } } : {}) },
      assistant_message: { text: text() }, proposed_plan: { markdown: text() }, run_interrupt_result: { message: "Stopped by user" },
      command_execution: { input: text().slice(0, 1500), ...(random(4) ? { output: text() } : {}), ...(random(3) ? { exitCode: random(3) } : {}) },
      dynamic_tool: random(3) ? { toolName: "look" } : {},
      web_search: { ...(random(2) ? { patterns: ["one", "two", "one"] } : {}), ...(random(2) ? { results: [{ url: `https://e.com/${"z".repeat(random(400))}` }, {}] } : {}) },
      error: { failure: { message: "it broke" } },
      file_change: random(2) ? { fileName: "a.txt", changes: [{ path: "b" }, { path: "c" }] } : { fileName: "a.txt" },
    }[type],
  };
};
const child = spawn(driver, [file], { stdio: ["pipe", "pipe", "inherit"] });
const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
const stop = setTimeout(() => (console.log("no answer within a minute"), child.kill(), process.exit(1)), 60000);
let wrong = 0, trimmed = 0;
for (let n = 0; n < Number(rounds); n++) {
  // A lone half of a character cannot come from a stored row.
  const items = JSON.parse(JSON.stringify(Array.from({ length: random(pick([4, 30])) }, (_, i) => item(i))).replace(/\\ud[89a-f][0-9a-f]{2}/g, ""));
  const budget = pick([600, 1200, 4000, 16000, 64000]) + random(500);
  const omittedItemIds = Array.from({ length: random(pick([1, 30])) }, (_, i) => `old:${i}`);
  const input = { items, coverage: "Coverage of \"it\".", budget, omittedItemIds, omittedItems: omittedItemIds.length + random(3) };
  child.stdin.write(`${JSON.stringify({ method: "HISTORY", input }).replace(/[^ -~]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`)}\n`);
  const ours = JSON.parse((await lines.next()).value).output;
  const messages = items.map((i) => historicalMessage(limitCommandOutput(i))).filter((m) => m !== null);
  const theirs = selectHistory({ ...input, messages });
  if (theirs.messages.length < messages.length) trimmed++;
  const expected = { ids: theirs.messages.map((m) => m.itemId), text: renderHistory(theirs.messages, theirs.context), omittedItems: theirs.omittedItems };
  if (JSON.stringify(ours) === JSON.stringify(expected)) continue;
  if (wrong++ < 4) console.log(JSON.stringify({ budget, items: items.map((i) => i.type), ours, expected }).slice(0, 3000));
}
clearTimeout(stop);
child.kill();
console.log(`${rounds} transcripts, ${trimmed} did not fit whole, ${wrong} differ`);
process.exit(wrong === 0 ? 0 : 1);
