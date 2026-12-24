// A very long and busy thread at the far end of a slow line, as one uses T3 Code from another place:
// what it costs to open it, to read all of it back, to go on with it while it works, to follow its
// links, and to copy files from there. The thread is one that `long-thread.mjs` made.
// usage: node tools/long-check.mjs PROBE LOCAL_BINARY REMOTE_BINARY FIRST_PORT FOLDER [open|work|files|burst] [MS EACH WAY] [MBIT]
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fleet, startProbe } from "./fleet-machines.mjs";
import { copyLongHome, threadId } from "./long-home.mjs";
import { check, finish, startServer, until } from "./test-server.mjs";

const [probe, ours, official, first, folder, part = "open", ms = "50", mbit = "10"] = process.argv.slice(2);
const base = Number(first);
assert(["open", "work", "files", "burst"].includes(part) && Number.isInteger(base) && base > 0 && base < 65534);
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `t3-long-${part}-`)));
const { children, environment, homeOf, slow } = fleet(root);

const setup = copyLongHome(root, folder);
console.log("     synthetic fixture", setup.stats);
const expected = [];
if (part === "burst") {
  const db = new DatabaseSync(path.join(setup.home, "userdata", "statev2.sqlite"), { readOnly: true });
  try {
    const query = db.prepare(`SELECT message_id, json_extract(payload_json, '$.text') AS body
      FROM orchestration_v2_projection_messages WHERE thread_id=? AND message_id GLOB 'message:burst-[0-9][0-9]' ORDER BY message_id`);
    for (const { message_id, body } of query.iterate(threadId)) {
      expected.push(`${message_id.slice(8)} ${Buffer.byteLength(body)} ${createHash("sha256").update(body).digest("hex")}`);
    }
    assert.equal(expected.length, 60, "burst needs a synthetic 60-message run");
  } finally { db.close(); }
}
const far = await startServer(official, base + 1, {
  ...setup, extra: { ...environment(setup.home), ...setup.extra, T3CODE_NO_BROWSER: "1", BLOODCODE_NO_BROWSER: "1" },
});
const line = await slow(base + 2, base + 1, Number(ms), Number(mbit));
const pair = JSON.parse(execFileSync(official, ["auth", "pairing", "create", "--base-dir", setup.home, "--json"],
  { env: { ...environment(setup.home), ...setup.extra }, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }));

async function drive(steps, on = {}) {
  const home = homeOf("local");
  const child = startProbe(probe, ours, home, base, steps, root, { ...environment(home), ...setup.extra });
  children.add(child);
  const run = { lines: [], most: 0 };
  drive.child = child;
  let rest = "";
  child.stderr.setEncoding("utf8").on("data", (d) => { const l = (rest + d).split("\n"); rest = l.pop(); for (const x of l) { run.lines.push(x); for (const [mark, act] of Object.entries(on)) if (x.endsWith(`> ${mark}`)) act(); } });
  run.code = await new Promise((done) => child.on("exit", done));
  children.delete(child);
  assert(!run.lines.some((l) => l.includes(pair.credential ?? pair.token ?? pair.code)), "pairing credential reached the probe log");
  fs.writeFileSync(path.join(root, "probe.log"), run.lines.join("\n"), { mode: 0o600 });
  if (run.code !== 0) console.log(run.lines.slice(-12).map((l) => l.slice(0, 300)).join("\n"));
  return run;
}
const said = (r, words) => r.lines.filter((l) => l.startsWith(`  ${words}`)).map((l) => l.trim());
const start = ["count:1", "is:online", `pair:http://127.0.0.1:${base + 2} ${pair.credential ?? pair.token ?? pair.code}`, "job", "count:2", "on:1", "is:online", "wait:2500"];

if (part === "open") {
  const marks = {};
  const r = await drive([...start, `thread:${threadId}`, "shown", "wait:1500", "back-to-start", "wait:300"], { [`thread:${threadId}`]: () => { marks.open = line.bytes; }, "back-to-start": () => { marks.back = line.bytes; } });
  console.log(`     ${said(r, "shown").join()}; ${Math.round((marks.back - marks.open) / 1024)} KB; then ${said(r, "all of it").join()}; ${Math.round((line.bytes - marks.back) / 1024)} KB`);
  const pages = said(r, "page ").map((l) => Number(l.match(/after (\d+) ms/)[1]));
  console.log(`     pages: ${pages.join(" ")} ms`);
  check("the thread opens and all of it can be read back", r.code === 0 && pages.length > 3);
  check("it is there in two seconds", Number(said(r, "shown")[0]?.match(/after (\d+) ms/)?.[1]) < 2000, said(r, "shown"));
}
if (part === "burst") {
  const marks = {};
  const r = await drive([...start, `thread:${threadId}`, "shown", "burst:open", "back-to-start", "burst:all"], {
    [`thread:${threadId}`]: () => { marks.open = line.bytes; }, "back-to-start": () => { marks.back = line.bytes; },
  });
  const replies = (when) => said(r, "burst " + when + " ").map((l) => l.slice(7 + when.length));
  const bytes = marks.back - marks.open;
  console.log(`     ${said(r, "shown").join()}; ${Math.round(bytes / 1024)} KB; then ${said(r, "all of it").join()}`);
  check("the newest reply is complete before paging", r.code === 0 && replies("open").at(-1) === expected.at(-1), replies("open").length);
  check("opening skips off-screen message bodies", bytes > 0 && bytes < 2 * 1024 * 1024, bytes);
  check("paging returns every complete reply exactly once in order", JSON.stringify(replies("all")) === JSON.stringify(expected), replies("all").length);
}
if (part === "work") {
  // What the client costs while the thread talks: with what it opens with, and with all of it loaded.
  const spent = () => { const [m, s] = execFileSync("ps", ["-o", "time=", "-p", drive.child.pid], { encoding: "utf8" }).trim().split(":").slice(-2); return Number(m) * 60000 + Number(s) * 1000; };
  const memory = () => Math.round(Number(execFileSync("ps", ["-o", "rss=", "-p", drive.child.pid], { encoding: "utf8" })) / 1024);
  const at = [], mark = () => {
    at.push({ cpu: spent(), when: Date.now(), mb: memory() });
  };
  // A message sent before the turn has really begun becomes a turn of its own, at both servers.
  const talk = (n) => [`wait:${1000 + n}`, `send:COUNT 60 100 Talk${n}`, `says:Talk${n} 60.`, `wait:${1010 + n}`, "wait:1500"];
  const r = await drive([...start, `thread:${threadId}`, "shown", "wait:3000", ...talk(1),
    "send:COUNT 40 100 Steer", "says:Steer 3.", "send:Also look at the tests", "says:Read while at work: Also look", "says:Steer 40.", "wait:1500",
    "send:COUNT 400 100 Stop", "says:Stop 5.", "interrupt", "wait:2500", "runtime:approval-required", "wait:800",
    "send:RUN touch approved", "approve:accept", "says:It ran.", "wait:800", "send:ASK Which of these?", "answer:The second", "says:You chose The second", "wait:800",
    "back-to-start", "wait:1500", ...talk(2)], { "wait:1001": mark, "wait:1011": mark, "wait:1002": mark, "wait:1012": mark });
  const took = said(r, "says").map((l) => Number(l.match(/(\d+)/)[1]));
  check("a message is read while it works, a turn is stopped, an approval and a question are answered", r.code === 0 && fs.existsSync(path.join(setup.repo, "approved")));
  if (at.length === 4) for (const [i, what] of [[0, "with what it opens with"], [2, "with all of it loaded"]]) console.log(`     streaming ${what}: ${((at[i + 1].cpu - at[i].cpu) * 100 / (at[i + 1].when - at[i].when)).toFixed(0)} % of a core, ${at[i + 1].mb} MB`);
  console.log(`     says after ${took.join(" ")} ms`);
}
if (part === "files") {
  // As large as what people really copy.
  const big = path.join(setup.repo, "large.dmg"), size = 60 * 1024 * 1024, to = path.join(root, "large.dmg"), small = path.join(root, "notes.md");
  if (!fs.existsSync(big) || fs.statSync(big).size !== size) { const f = fs.openSync(big, "w"); for (let i = 0; i < 60; i++) { const b = Buffer.alloc(1024 * 1024); for (let k = 0; k < b.length; k += 4) b.writeUInt32LE((i * 1048576 + k) * 2654435761 % 4294967296, k); fs.writeSync(f, b); } fs.closeSync(f); }
  const hash = (f) => createHash("sha256").update(fs.readFileSync(f)).digest("hex");
  const r = await drive([...start, `thread:${threadId}`, "shown", `download:${big} ${to}`, "wait:1000", `download:${setup.files[0]} ${small}`, `picture:${setup.files[1]}`, "pictured", "send:SAY still here", "wait:3000", "downloaded", `download:${path.join(setup.repo, "nothing.bin")} ${path.join(root, "nothing.bin")}`, "wait:600", "downloaded"]);
  const got = said(r, "download");
  check("a file of 60 MB comes whole", fs.existsSync(to) && hash(to) === hash(big), got);
  check("a small one and a picture do not wait for it", fs.existsSync(small) && hash(small) === hash(setup.files[0]) && said(r, "picture ").some((l) => fs.existsSync(l.split(" ").at(-1))), said(r, "picture "));
  const progress = r.lines.findIndex((l) => l.endsWith("> downloaded")), answered = r.lines.findIndex((l) => /last=.*still here/.test(l));
  check("the conversation goes on meanwhile", answered > 0 && answered < r.lines.findIndex((l, i) => i > progress && l.startsWith("  download")), [answered, progress]);
  check("a file that is not there says so", got.some((l) => /nothing\.bin.*done=false .+/.test(l)) && !fs.existsSync(path.join(root, "nothing.bin")), got.at(-1));
  check("nothing half is left", fs.readdirSync(root).every((f) => !f.includes("blood-tmp")), fs.readdirSync(root));
}
line.close();
await far.stop();
await until(() => children.size === 0, 3000);
if (process.env.KEEP) console.log(`left to look at: ${root}`);
finish(process.env.KEEP ? path.join(root, "nothing") : root);
