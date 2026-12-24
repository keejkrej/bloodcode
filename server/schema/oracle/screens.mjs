// Compares how we show a command's output with the original's code, on random terminal output.
// usage: node screens.mjs DRIVER DB_FILE TERMINAL_OUTPUT_TS [ROUNDS] [SEED]
// TERMINAL_OUTPUT_TS is packages/shared/src/terminalOutput.ts of the reference, in a folder where
// Node finds its one dependency, get-east-asian-width.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

const [driver, file, source, rounds = "20000", seed = "1"] = process.argv.slice(2);
const { normalizeTerminalOutput } = await import(pathToFileURL(resolve(source)).href);
let state = Number(seed) >>> 0;
const random = (n) => {
  state = (state + 0x6d2b79f5) >>> 0;
  let t = Math.imul(state ^ (state >>> 15), 1 | state);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) % n;
};
const pick = (list) => list[random(list.length)];
const number = () => pick(["", "0", "1", "2", "3", "5", "12", "80", "999"]);
const parts = [
  () => pick(["a", "word", "hello world", "0123456789", "x".repeat(1 + random(90)), "  ", "日本", "é", "🙂"]),
  () => pick(["\n", "\n", "\r\n", "\r", "\b", "\t", "\x07", "\x00", "\x7f", "\n".repeat(random(70))]),
  () => `\x1b[${number()}${pick("ABCDEFGHJKLMPSTXdsu@`aefr")}`,
  () => `\x1b[${number()};${number()}${pick("Hfr")}`,
  () => `\x1b[${Array.from({ length: random(4) }, () => pick(["", "0", "1", "2", "3", "4", "7", "9", "22", "24", "31", "39", "42", "49", "91", "38;5;9", "48;2;1;2;3", "38;5", "4:3", "999"])).join(";")}m`,
  () => `\x1b[?${pick(["25", "1049", "2004", "7", "47"])}${pick("hl")}`,
  () => pick(["\x1b7", "\x1b8", "\x1bM", "\x1bD", "\x1bE", "\x1bc", "\x1b(B", "\x1b=", "\x1b>", "\x1b", "\x1b[", "\x1b[3", "\x1b[ q", "\x1b[>c"]),
  () => `\x1b]${pick(["0;title", "8;;http://x", "8;;", "2;t", "133;A"])}${pick(["\x07", "\x1b\\", ""])}`,
  () => pick(["\x9b2K", "\x9b1;31m", "\x9d0;t\x9c", "\x90q\x9c", "\x84", "\x85", "\x8d", "\x1b\rM", "\x1b[3\n1m", "\x1b[\x18", "\x1b#8", "\x1b(\n"]),
  () => pick(["\x1bPq#0\x1b\\", "\x1b_x\x1b\\", "\x1b^x\x1b\\", "\x1bXx\x1b\\"]),
];
const child = spawn(driver, [file], { stdio: ["pipe", "pipe", "inherit"] });
const cases = Array.from({ length: Number(rounds) }, (_, i) =>
  i % 400 === 399 ? Array.from({ length: 9000 }, () => `${pick(["", "\x1b[31m"])}line ${random(99999)} ${"y".repeat(random(40))}\n`).join("") : Array.from({ length: 1 + random(25) }, () => pick(parts)()).join(""));
let at = 0;
setTimeout(() => {
  console.log(`no answer within a minute after ${at} outputs: ${JSON.stringify(cases[at]).slice(0, 1500)}`);
  child.kill();
  process.exit(1);
}, 60000);
let wrong = 0;
const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
for (let from = 0; from < cases.length; from += 200) {
  const batch = cases.slice(from, from + 200);
  // Only ASCII, as the driver reads its input in pieces that may cut a longer character.
  child.stdin.write(batch.map((input) => `${JSON.stringify({ method: "SCREEN", input }).replace(/[^ -~]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`)}\n`).join(""));
  for (const input of batch) {
    const line = (await lines.next()).value;
    const ours = JSON.parse(line).output ?? { text: `no answer: ${line}` };
    const theirs = normalizeTerminalOutput(input);
    at++;
    if (ours.text === theirs.text && ours.truncated === theirs.truncated) continue;
    if (wrong++ < 8 && input.length < 2000) console.log(JSON.stringify({ input, ours, theirs }));
    else if (input.length >= 2000) console.log(`long output ${at}: ${ours.text.length} and ${theirs.text.length} characters, cut ${ours.truncated} and ${theirs.truncated}`);
  }
}
child.kill();
console.log(`${at} outputs, ${wrong} differ`);
process.exit(wrong === 0 ? 0 : 1);
