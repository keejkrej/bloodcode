// Asks the official server and ours the same things at the same time, each on a fresh home with
// stand-in agents, and prints where the answers differ beyond what differs on purpose.
// usage: node compare.mjs T3 [PORT]            ours on PORT (4471), the official server on the next
//        node compare.mjs --tools CAPTURE.json  keeps the official tool list, for catalog.gen.mjs
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openLab, official } from "./lab.mjs";
import { callEverything } from "./calls.mjs";
import { askEndpoint } from "./protocol.mjs";
import { delegateEverything } from "./tasks.mjs";
import { changed, offered } from "../catalog.gen.mjs";
import { check, finish } from "../../../../tools/test-server.mjs";

const [binary, given = "4471"] = process.argv.slice(2);
if (!binary) throw new Error("usage: node compare.mjs T3 [PORT] | --tools CAPTURE.json");

/** What differs on purpose or belongs to another part: a pattern for `answer path` and the reason. */
const known = [
  [/\.(sequence|updatedAt|createdAt|completedAt|startedAt|at|date)$/, "counts and times"],
  [/capabilities\.providers\.(?!codex|claudeAgent)/, "providers that do not work here"],
  [/capabilities\.providers\.\w+\.(models|omittedModels)/, "which models a provider counts as current"],
  [/capabilities\.features\.scheduledTasks$/, "tools that are not offered"],
  [/^tasks: (wait|worktree).*\.(resultContextTransferId|summary|latestTerminal\w+)$/, "the official server answers a wait before it has stored the result"],
  [/^calls: environment\.(machine|platform\.machine)/, "how busy the machine is"],
  [/^calls: (configure a missing provider|project create nowhere)\.failed$/, "clearer words for a failure"],
  // What providers and threads say of themselves is the matter of other parts; `docs/status` has it.
  [/^calls: read.*\.(executedModel|title|itemId|messageId)$|RequestIds?\.\d+$|^calls: request.*\.requestIds?(\.\d+)?$/, "names of provider items"],
  [/^tasks: child.*\.(linkedPullRequest|issues|guestShare|autoSettleDisabledAt|titleRegeneration|titleRenamed|unsettledAt|activeOrderKey|activeOrderAt|worktreePath)$/, "fields of a thread"],
  [/^calls: thread /, "the stored records of a thread"],
];

async function ask(t3, port, parts) {
  const lab = await openLab(t3, port);
  const got = {};
  await Promise.all(parts.map(async ([name, run, ...more]) => {
    const keep = (key, answer) => { got[`${name}: ${key}`] = JSON.parse(JSON.stringify(answer ?? null).replaceAll(lab.root, "ROOT")); return answer; };
    try { await run(lab, keep, ...more); } catch (error) { check(`${name} against ${t3} ran to its end`, false, `${error.stack.slice(0, 1200)}\n${lab.log().slice(-600)}`); }
  }));
  await lab.stop();
  rmSync(lab.root, { recursive: true, force: true });
  return got;
}

const list = async (lab, keep) => keep("tools", (await (await lab.agent("lists", "codex")).ask("tools/list")).result.tools);
if (binary === "--tools") {
  writeFileSync(given, JSON.stringify((await ask(official, "4473", [["list", list]]))["list: tools"], null, 1));
  finish(mkdtempSync(join(tmpdir(), "t3-check-")));
}

// Lists show every thread, so the calls have a server of their own.
const all = async (t3, port) => {
  const sides = await Promise.all([
    ask(t3, port, [["list", list], ["codex", askEndpoint, "codex"], ["claude", askEndpoint, "claude"], ["tasks", delegateEverything]]),
    ask(t3, port + 1, [["calls", callEverything]]),
  ]);
  return Object.assign({}, ...sides);
};
const [ours, theirs] = await Promise.all([all(binary, Number(given)), all(official, Number(given) + 2)]);
// Without an app there are no browser tools here, and without a host none for its issues; browser.mjs
// and pulls.mjs compare those.
theirs["list: tools"] = theirs["list: tools"].filter((t) => offered.includes(t.name) && !/preview|^(list_issues|(read|link|unlink)_issue)$/.test(t.name)).map(changed);
if (process.env.KEEP) for (const [name, got] of [["ours", ours], ["theirs", theirs]]) writeFileSync(`${process.env.KEEP}-${name}.json`, JSON.stringify(got, null, 1));

/** Ids without what is random in them, and the words our endpoint leaves out on purpose. */
function plain(text) {
  // Ids hold other ids, encoded once more on every level.
  for (let i = 0; i < 6 && /%[0-9A-F]{2}/.test(text); i++) text = text.replace(/%(25|3A|2F|5B|5D|20)/g, (part) => decodeURIComponent(part));
  return text
    .replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "UUID").replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "TIME").replace(/127\.0\.0\.1:\d+/g, "HOST")
    .replace(/[0-9a-f]{64}|side-[0-9a-f]{16}|\bt3\/[0-9a-f]{8}\b/g, "HASH").replace(/(provider-thread|run-attempt|node:run|run|checkpoint):[\w-]{22}(?![\w-])/g, "$1:HASH").replace(/\(….{4}\)/g, "(…ID)")
    .replace(/command:mcp:[\w-]+:/g, "command:mcp:CALLER:").replace(/((?:message|thread):mcp:)[\w-]+:/g, "$1CALLER:")
    .replace(/^starting$/, "running").replace(/ Thread ids belong to one environment.*?takes one\./g, "").replace(/ through an authorized client/g, "").replace(/ For linked calls, this limit[^.]*\./g, "").replace(',"extensions":{"io.modelcontextprotocol/events":{}},"events":{}', "").replace('"completions":{},', "")
    .replace(/ resource_metadata="[^"]*",?/, "").replace('"logging":{},', "").replace(',"completions":{}', "");
}
let same = 0;
const used = new Set();
function compare(path, x, y, out) {
  if (x && y && typeof x === "object" && typeof y === "object") {
    for (const key of new Set([...Object.keys(x), ...Object.keys(y)])) compare(`${path}.${key}`, x[key], y[key], out);
    return;
  }
  const [a, b] = [x, y].map((v) => (typeof v === "string" ? plain(v) : v));
  if (a === b) { same++; return; }
  const why = known.find(([pattern]) => pattern.test(path));
  if (why) used.add(why[1]); else out.push(`${path}\n     theirs ${String(JSON.stringify(a)).slice(0, 400)}\n     ours   ${String(JSON.stringify(b)).slice(0, 400)}`);
}
const lines = (told) => (typeof told === "string" ? [told] : Object.values(told).map((part) => part.value ?? part)).flatMap((text) => String(text).split("\n")).map((line) => plain(line).replace(/ with \w+ reasoning effort/, ""));
for (const key of Object.keys(theirs)) {
  const out = [];
  if (key.endsWith("instructions")) {
    const said = lines(theirs[key]);
    check(`${key}: every line is one of T3's own`, lines(ours[key]).every((line) => said.some((l) => l.startsWith(line))), lines(ours[key]).filter((line) => !said.some((l) => l.startsWith(line))));
    continue;
  }
  if (key.endsWith("capabilities")) for (const side of [theirs, ours]) side[key].providers = Object.fromEntries(side[key].providers.map((p) => [p.providerInstanceId, p]));
  compare(key, theirs[key], ours[key], out);
  check(key, out.length === 0, `${out.length} differ\n   ${out.slice(0, 8).join("\n   ")}`);
}
console.log(`${Object.keys(theirs).length} answers, ${same} values alike. Different on purpose or elsewhere: ${[...used].join("; ")}`);
finish(mkdtempSync(join(tmpdir(), "t3-check-")));
