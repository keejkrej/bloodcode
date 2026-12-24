// Compares what thread search stores for a message with the official rules, on made-up texts.
// usage: node search-text.mjs DRIVER [RELEASE] [COUNT] [SEED]. The source comes from ../release/source.mjs.
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { source } from "../release/source.mjs";

const [driver, release = "0.1.18-nightly.20261223.6701", count = "40000", seed = "1"] = process.argv.slice(2);
const dir = source(release);
const rules = await import(pathToFileURL(join(dir, "apps/server/src/orchestration-v2/messageSearchIndex.ts")).href);
let state = Number(seed) * 2654435761 >>> 0;
const random = (n) => {
  state = (Math.imul(state ^ (state >>> 15), 2246822519) + 0x9e3779b9) >>> 0;
  return ((state ^ (state >>> 13)) >>> 0) % n;
};
const pick = (list) => list[random(list.length)];
const quote = (extra = "") => {
  const q = new URLSearchParams({ text: pick(["said this", "a\\_b [x](y)", " ", "é部署"]), start: pick(["0", "5", "12345678901234567"]), end: pick(["9", "5"]), prefix: pick(["", "before"]), suffix: "" });
  if (random(2)) q.set("comment", pick(["", "why?", "why\\_"]));
  return `[Assistant quote](t3-citation://v1/env/${pick(["th", "a%2Fb", "%E0", "", "%20"])}/msg?${q}${extra})`;
};
const words = ["a", "word", "file.ts", "_x_", "é", "部署", "検索", "が", "ハ゛", "ペ", "각", "한글", "豈", "𝒳", "你", "部", "C:\\logs[old]\\.t3", "xC:/a", "C:/a b", "http://x/y", "|", "||", "1", "2"];
const signs = ["[", "]", "(", ")", "![", "](", "](u)", "](<a b>)", "](<>)", "](u \"t\")", "](u 't\\'')", "](u (t))", "](a(b)c)", "\\", "\\[", "\\]", "\\_", "\\\\", "\\(", "\\`", "&#91;", "&#93;", "&#92;", "&", "`", "``", "```", "~~~", "~~~~", "*", "-", "+", "1.", "2)", ">", "#", "---", "***", "===", "|--|--|", ":-:", "[^n]:", "[^a\\]b]: ", "\"", "'", "<", ">", "\u00a0", "\u3000", "\ufeff"];
const spaces = [" ", " ", " ", "  ", "    ", "     ", "\t", "\n", "\n", "\n\n", "\r\n", "\r", ""];
const lines = ["- item", "-     code", "-       deep", "1. one", "2. two", "> quote", ">     code", "    code \\_", "\tcode [a](b)", "```js", "```", "~~~", "text", "| a | b |", "|---|---|", "[a\\_b](c)", "", "***", "# h", "===", "[^1]: note", "-", "     x\\*y", "        z\\*"];
const text = () => {
  let out = "";
  if (random(3) === 0) {
    for (let n = 1 + random(9); n > 0; n--) out += " ".repeat(pick([0, 0, 0, 1, 2, 3, 4, 5, 6, 8])) + pick(["", "", "> ", "- ", "  "]) + pick(lines) + pick(["\n", "\n", "\n", "\r\n", "\r"]);
    return out + pick(["", "\\_end", "[l](m)"]);
  }
  for (let n = 1 + random(14); n > 0; n--) out += random(40) === 0 ? quote(pick(["", "", "&x=1", "#", "#h"])) : pick(pick([words, signs, signs, spaces]));
  return out;
};
const texts = [];
for (let c = 0xf900; c < 0x2fa20; c = c === 0xfaff ? 0x2f800 : c + 1) texts.push(`部${String.fromCodePoint(c)}署`);
for (let c = 0x3041; c < 0x3100; c++) texts.push(`部${String.fromCodePoint(c)}\u3099署`, `部${String.fromCodePoint(c)}\u309a署`);
for (let n = 0; n < 3000; n++) texts.push(String.fromCodePoint(0xac00 + random(11172), 0xac00 + random(11172)).normalize("NFD") + "가");
while (texts.length < Number(count)) texts.push(text());

const folder = mkdtempSync(join(tmpdir(), "search-text-"));
// Escaped, because the driver reads in chunks that could split a letter.
const line = (t) => JSON.stringify({ method: "SEARCHTEXT", input: t }).replace(/[\u007f-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
const run = spawnSync(driver, [join(folder, "empty.sqlite")], { input: texts.map(line).join("\n") + "\n", encoding: "utf8", maxBuffer: 1 << 30 });
if (run.status !== 0) {
  const done = run.stdout.split("\n").length - 1;
  console.log(`the driver stopped (${run.signal ?? run.status}) at ${JSON.stringify(texts[done])}\n${run.stderr.slice(-600)}`);
  process.exit(1);
}
const answers = run.stdout.trim().split("\n").map((l) => JSON.parse(l).output);
let differ = 0, changed = 0;
texts.forEach((t, i) => {
  const plain = rules.readableSearchText(t);
  const pairs = rules.cjkSearchPairs(plain ?? t);
  if (plain !== null) changed++;
  if (answers[i]?.plain === plain && answers[i]?.pairs === pairs) return;
  if (++differ <= 8) console.log(JSON.stringify({ text: t, official: [plain, pairs], ours: [answers[i]?.plain, answers[i]?.pairs] }));
});
console.log(`${texts.length} texts, ${changed} of them stored differently from the message, ${differ} differ`);
process.exitCode = differ ? 1 : 0;
