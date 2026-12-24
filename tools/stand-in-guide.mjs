// The part of a stand-in agent that is asked for a review guide. It reads the change in the folder it
// was started in, as an agent would, and notes what it saw in `prompts.ndjson`. `guide` in the state of
// tools/stand-in-api.mjs makes it wait (`slow`) until that word is gone, or answer nonsense (`bad`).
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const folder = process.env.T3_STAND_IN_GH;
export const note = (entry) => fs.appendFileSync(path.join(folder, "prompts.ndjson"), `${JSON.stringify({ ...entry, cwd: process.cwd() })}\n`);

export async function guide(prompt) {
  const how = () => JSON.parse(fs.readFileSync(path.join(folder, "state.json"), "utf8")).guide;
  while (how() === "slow") await new Promise((done) => setTimeout(done, 50));
  if (how() === "bad") return { tour: [] };
  const [, base] = prompt.match(/ at commit ([0-9a-f]+); /);
  const git = (...args) => execFileSync("/usr/bin/git", args, { encoding: "utf8" });
  const files = git("diff", "--name-only", `${base}...HEAD`).trim().split("\n");
  const [first, ...rest] = files;
  return { stops: [{
    title: ` ${git("log", "-1", "--format=%s").trim()} `, summary: `Changes ${files.length} files.`, attention: { kind: "risk", note: "Look here." },
    excerpts: [{ path: first, side: "new", start: 1, end: 900, caption: "All of it" }, { path: "nowhere", side: "new", start: 1, end: 2, caption: "" }],
    files: rest.slice(1).map((p) => ({ path: p, note: "" })), notes: [{ path: first, line: 1, title: "Why", body: "Because." }], questions: ["Why now?"],
  }] };
}
