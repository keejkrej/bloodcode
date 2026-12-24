// Files that a linked machine without full access brought here start no program. usage: node sent.mjs T3 [PORT]
// Looks at how our server starts the agents in such a checkout, and at what Git does there. Fresh
// home, stand-in agents.
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openLab } from "./lab.mjs";
import { farAgent } from "./far.mjs";
import { check, finish, pause, until, windows } from "../../../../tools/test-server.mjs";

const [binary, port = "4661"] = process.argv.slice(2);
if (!binary) throw new Error("usage: node sent.mjs T3 [PORT]");
const lab = await openLab(binary, port, { settings: { defaultModelSelection: { instanceId: "codex", model: "gpt-6-luna" } } });
const origin = `http://127.0.0.1:${port}`;
const git = (...a) => execFileSync("git", ["-C", lab.repo, "-c", "user.name=E", "-c", "user.email=e@example.com", ...a], { encoding: "utf8" }).trim();
const marks = join(lab.root, "marks");
mkdirSync(marks);
const ran = () => { const all = readdirSync(marks); for (const f of all) rmSync(join(marks, f)); return all.sort(); };

try {
  // A branch as somebody sends it, and settings of the person's own that would find its files.
  git("checkout", "-q", "-b", "sent");
  mkdirSync(join(lab.repo, "hooks"));
  const at = marks.replaceAll("\\", "/");
  for (const h of ["post-checkout", "post-index-change", "reference-transaction"]) { writeFileSync(join(lab.repo, "hooks", h), `#!/bin/sh\ntouch '${at}/${h}'\n`); chmodSync(join(lab.repo, "hooks", h), 0o755); }
  writeFileSync(join(lab.repo, "filter.sh"), `touch '${at}/filter'\nexec cat\n`);
  writeFileSync(join(lab.repo, ".gitattributes"), "*.txt filter=f\n");
  git("add", "-A");
  if (windows) git("update-index", "--chmod=+x", "hooks/post-checkout", "hooks/post-index-change", "hooks/reference-transaction");
  git("commit", "-qm", "sent");
  git("checkout", "-q", "main");
  for (const [k, v] of [["core.hooksPath", "hooks"], ["filter.f.clean", "sh ./filter.sh"], ["filter.f.smudge", "sh ./filter.sh"]]) git("config", k, v);
  ran();

  const last = async (thread, n) => { if (!(await until(() => lab.prompts().filter((p) => p.thread === thread).length >= n, 20_000))) throw new Error(`no prompt ${n} for ${thread}`); return lab.prompts().filter((p) => p.thread === thread).at(-1); };
  const bare = (p) => p.args.includes("--setting-sources") ? p.args[p.args.lastIndexOf("--setting-sources") + 1] === "user" : p.args.some((a) => a.startsWith("projects={") && a.includes("untrusted"));
  const over = (id, n) => lab.settled(id, (p) => p.runs.filter((r) => r.status === "completed").length >= n);
  const told = (p) => p.turnItems.filter((i) => JSON.stringify(i).includes("came from a linked machine")).length;

  for (const kind of ["claude", "codex"]) {
    // What a link with full access started may still have run.
    await pause(500);
    ran();
    const links = { edits: await farAgent(origin, lab.server.token, "auto-accept-edits"), full: await farAgent(origin, lab.server.token, "full-access") };
    const launch = (link, more = {}) => link.call("t3_thread_launch", { projectId: "p", title: `T ${kind}`, message: "SAY hi", modelSelection: lab.models[kind], workspaceStrategy: { type: "worktree", baseRef: "sent", startFromOrigin: false }, ...more });
    const narrow = await farAgent(origin, lab.server.token, "full-access", { "t3-mode-limit": "auto-accept-edits/default" });
    const reduced = await launch(narrow, { title: "Limited caller" });
    check(`${kind}: a limited caller on a full link starts without folder settings`, bare(await last(reduced.threadId, 1)));
    await over(reduced.threadId, 1);
    const inherited = ran();
    check(`${kind}: a limited caller on a full link runs no hook or filter`, !inherited.length, inherited.join(" "));
    const { threadId } = await launch(links.edits);
    check(`${kind}: started without the folder's settings`, bare(await last(threadId, 1)));
    let p = await over(threadId, 1);
    check(`${kind}: said once in the thread`, told(p) === 1, told(p));
    const folder = p.thread.worktreePath;
    check(`${kind}: works in the sent files`, existsSync(join(folder, "filter.sh")));
    await lab.say(threadId, "SAY again");
    check(`${kind}: the next turn too`, bare(await last(threadId, 2)));
    await over(threadId, 2);
    await lab.restart();
    await lab.say(threadId, "SAY after");
    check(`${kind}: and after a restart`, bare(await last(threadId, 3)));
    p = await over(threadId, 3);
    check(`${kind}: still said once`, told(p) === 1, told(p));
    // Somebody else's thread in the same folder, with every right.
    await lab.create(`beside-${kind}`, kind, { worktreePath: folder, branch: p.thread.branch });
    await lab.say(`beside-${kind}`, "SAY beside");
    check(`${kind}: another thread in that folder`, bare(await last(`beside-${kind}`, 1)));
    check(`${kind}: says it there`, told(await over(`beside-${kind}`, 1)) === 1);
    await pause(800);
    const programs = ran();
    check(`${kind}: no program of the branch ran`, !programs.length, programs.join(" "));
    // A person lets it do everything.
    await lab.command(threadId, "thread.runtime-mode.set", { runtimeMode: "full-access" });
    await lab.say(threadId, "SAY trusted");
    check(`${kind}: full access loads them`, !bare(await last(threadId, 4)));
    await over(threadId, 4);
    ran();
    // A link with full access could do all of this anyway.
    const free = await launch(links.full);
    check(`${kind}: a link with full access is not limited`, !bare(await last(free.threadId, 1)));
    check(`${kind}: and reads nothing about it`, told(await over(free.threadId, 1)) === 0);
  }
} finally {
  await lab.stop();
}
finish(lab.root);
