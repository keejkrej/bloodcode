// A very long and busy thread at the far end of a slow line, as one uses T3 Code from another place:
// what it costs to open it, to read all of it back, to go on with it while it works, to follow its
// links, and to copy files from there. The thread is one that `long-thread.mjs` made.
// usage: node tools/long-check.mjs PROBE OUR_T3 OFFICIAL_T3 FIRST_PORT FOLDER [open|work|files] [MS EACH WAY] [MBIT]
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fleet } from "./fleet-machines.mjs";
import { check, finish, until } from "./test-server.mjs";

const [probe, ours, official, first, folder, part = "open", ms = "50", mbit = "10"] = process.argv.slice(2);
const base = Number(first), from = path.resolve(folder), about = JSON.parse(fs.readFileSync(path.join(from, "about.json"), "utf8"));
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `t3-long-${part}-`)));
const { children, environment, homeOf, machine, slow } = fleet(root);

// A copy of its own: its paths keep pointing to the folder it was made in, which only its agent uses.
const far = machine("far", official, base + 1);
fs.rmSync(far.home, { recursive: true });
fs.cpSync(path.join(from, "home"), far.home, { recursive: true, mode: fs.constants.COPYFILE_FICLONE });
await far.start();
const line = await slow(base + 2, far.port, Number(ms), Number(mbit));

async function drive(steps, on = {}) {
  const home = homeOf("local");
  const child = spawn(probe, [ours, home, base, ...steps], { cwd: root, env: environment(home), stdio: ["ignore", "ignore", "pipe"] });
  children.add(child);
  const run = { lines: [], most: 0 };
  let rest = "";
  child.stderr.setEncoding("utf8").on("data", (d) => { const l = (rest + d).split("\n"); rest = l.pop(); for (const x of l) { run.lines.push(x); for (const [mark, act] of Object.entries(on)) if (x.endsWith(`> ${mark}`)) act(); } });
  run.code = await new Promise((done) => child.on("exit", done));
  children.delete(child);
  fs.writeFileSync(path.join(root, "probe.log"), run.lines.join("\n"));
  if (run.code !== 0) console.log(run.lines.slice(-12).map((l) => l.slice(0, 300)).join("\n"));
  return run;
}
const said = (r, words) => r.lines.filter((l) => l.startsWith(`  ${words}`)).map((l) => l.trim());
const start = ["count:1", "is:online", `pair:http://127.0.0.1:${base + 2} ${await far.code()}`, "job", "count:2", "on:1", "is:online", "wait:2500"];

if (part === "open") {
  const marks = {};
  const r = await drive([...start, `thread:${about.threadId}`, "shown", "wait:1500", "back-to-start", "wait:300"], { [`thread:${about.threadId}`]: () => { marks.open = line.bytes; }, "back-to-start": () => { marks.back = line.bytes; } });
  console.log(`     ${said(r, "shown").join()}; ${Math.round((marks.back - marks.open) / 1024)} KB; then ${said(r, "all of it").join()}; ${Math.round((line.bytes - marks.back) / 1024)} KB`);
  const pages = said(r, "page ").map((l) => Number(l.match(/after (\d+) ms/)[1]));
  console.log(`     pages: ${pages.join(" ")} ms`);
  check("the thread opens and all of it can be read back", r.code === 0 && pages.length > 3);
  check("it is there in two seconds", Number(said(r, "shown")[0]?.match(/after (\d+) ms/)?.[1]) < 2000, said(r, "shown"));
}
if (part === "files") {
  // As large as what people really copy.
  const big = path.join(from, "repo", "large.dmg"), size = 60 * 1024 * 1024, to = path.join(root, "large.dmg"), small = path.join(root, "notes.md");
  if (!fs.existsSync(big) || fs.statSync(big).size !== size) { const f = fs.openSync(big, "w"); for (let i = 0; i < 60; i++) { const b = Buffer.alloc(1024 * 1024); for (let k = 0; k < b.length; k += 4) b.writeUInt32LE((i * 1048576 + k) * 2654435761 % 4294967296, k); fs.writeSync(f, b); } fs.closeSync(f); }
  const hash = (f) => createHash("sha256").update(fs.readFileSync(f)).digest("hex");
  const r = await drive([...start, `thread:${about.threadId}`, "shown", `download:${big} ${to}`, "wait:1000", `download:${about.files[0]} ${small}`, `picture:${about.files[1]}`, "pictured", "send:SAY still here", "wait:3000", "downloaded", `download:${path.join(from, "nothing.bin")} ${path.join(root, "nothing.bin")}`, "wait:600", "downloaded"]);
  const got = said(r, "download");
  check("a file of 60 MB comes whole", fs.existsSync(to) && hash(to) === hash(big), got);
  check("a small one and a picture do not wait for it", fs.existsSync(small) && hash(small) === hash(about.files[0]) && said(r, "picture ").some((l) => fs.existsSync(l.split(" ").at(-1))), said(r, "picture "));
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
