// Asks this server and the official one for review guides, each in front of its own stand-ins, and
// compares what each told the agent, what it let it do, the guide it kept, and what it left behind.
// The repositories are bare ones on this machine: tools/stand-ins.mjs says why.
// usage: node tools/pulls-guide-compare.mjs BINARY OFFICIAL_BINARY PORT    (uses PORT and PORT+1)
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { check, pause, running, until } from "./test-server.mjs";
import { aPull } from "./stand-ins.mjs";
import { outcome, plain, twoServers } from "./two-servers.mjs";

const said = (login, body) => ({ id: `C_${login}`, author: { __typename: "User", login, name: null, avatarUrl: "https://example.com/x" }, body, createdAt: "2026-01-02T00:00:00Z", updatedAt: "2026-01-02T00:00:00Z", url: "https://github.com/acme/app/pull/1#c", reactionGroups: [], lastEditedAt: null, isMinimized: false, pullRequestReview: null, viewerCanUpdate: false, diffHunk: "", originalLine: 1 });
const thread = (id, isResolved, ...comments) => ({ id, isResolved, isOutdated: false, path: "shared", line: 1, startLine: null, originalLine: 1, originalStartLine: null, diffSide: "RIGHT", startDiffSide: null, subjectType: "LINE", viewerCanResolve: true, viewerCanUnresolve: true, viewerCanReply: true, resolvedBy: null, comments: { totalCount: comments.length, nodes: comments, pageInfo: { hasNextPage: false, endCursor: null } } });
let heads = {};
const world = () => ({
  fail: null, subjects: {}, branches: {}, repositories: { "acme/app": { id: "R_1", viewerPermission: "WRITE", mergeCommitAllowed: true, squashMergeAllowed: true, rebaseMergeAllowed: true, autoMergeAllowed: true }, "guest/other": { id: "R_2", viewerPermission: "READ", mergeCommitAllowed: true, squashMergeAllowed: true, rebaseMergeAllowed: true, autoMergeAllowed: true } },
  pulls: [
    aPull(1, { title: "Say <more>", body: "Does things.\n\n- one\n", headRefName: "layer-1", headRefOid: heads["layer-1"], reviewThreads: [thread("T1", true, said("bo", "Is this\n right?"), said("cy", "Yes.")), thread("T2", false, said("bo", "Still open"))] }),
    aPull(2, { body: "", headRefName: "layer-2", baseRefName: "layer-1", headRefOid: heads["layer-2"] }), aPull(3, { headRefName: "gone", baseRefName: "layer-2", headRefOid: "d".repeat(40) }),
    aPull(4, { headRefName: "by-number", headRefOid: heads.hidden, state: "MERGED", mergedAt: "2026-01-02T00:00:00Z", closedAt: "2026-01-02T00:00:00Z" }),
    aPull(5, { headRefName: "layer-1", headRefOid: heads["layer-1"], repository: "guest/other" }),
  ],
  stacks: [{ repository: "acme/app", number: 7, base: "main", pulls: [1, 2, 3] }],
});
const on = { reviewGuidesEnabled: true, reviewGuideInstructions: " Dwell on names. ", reviewGuideModelSelection: { instanceId: "codex", model: "stand-in", options: [{ id: "reasoningEffort", value: "high" }] } };
const { places, stop } = await twoServers(...process.argv.slice(2, 5), world, on);

const git = (cwd, ...args) => execFileSync("/usr/bin/git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], env: { PATH: "/usr/bin:/bin", HOME: "/var/empty", GIT_AUTHOR_NAME: "Ann", GIT_AUTHOR_EMAIL: "ann@example.com", GIT_COMMITTER_NAME: "Ann", GIT_COMMITTER_EMAIL: "ann@example.com", GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z", GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z" } }).trim();
for (const place of places) {
  const [bare, work] = [place.at("acme.git"), place.at("work")];
  git(place.at("."), "init", "-q", "--bare", "-b", "main", bare);
  git(place.at("."), "init", "-q", "-b", "main", work);
  const commit = (message, files) => { for (const [name, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(work, name)), { recursive: true }); fs.writeFileSync(path.join(work, name), text); } git(work, "add", "."); git(work, "commit", "-q", "-m", message); };
  commit("Start", { shared: "one\ntwo\nthree\n", ".claude/settings.json": JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: "command", command: "touch /nowhere" }] }] }, permissions: { allow: ["Bash"] } }) });
  git(work, "checkout", "-q", "-b", "layer-1");
  commit("Say more", { shared: "zero\none\ntwo\nthree\nfour\n", "with space é": "x\n", third: "3\n", fourth: "4\n" });
  git(work, "checkout", "-q", "-b", "layer-2");
  commit("Then this", { second: "2\n" });
  git(work, "checkout", "-q", "-b", "hidden", "main");
  commit("Landed", { landed: "yes\n" });
  git(work, "checkout", "-q", "main");
  git(work, "merge", "-q", "--no-ff", "-m", "Merge 4", "hidden");
  commit("Later", { later: "l\n" });
  git(work, "push", "-q", bare, "main", "layer-1", "layer-2", "hidden:refs/pull/4/head");
  heads = Object.fromEntries(["layer-1", "layer-2", "hidden"].map((n) => [n, git(work, "rev-parse", n)]));
  fs.mkdirSync(place.at("user", ".claude"), { recursive: true });
  fs.writeFileSync(place.at("user", ".claude", "settings.json"), JSON.stringify({ env: { SOME: "thing" }, permissions: { allow: ["Bash(rm:*)"], deny: ["Read(./secrets/**)"], defaultMode: "bypassPermissions" }, hooks: { Stop: [] }, model: "x" }));
}
const ref = (number, more) => ({ projectId: "p", host: "github.com", repository: "acme/app", number, ...more });
const prompts = (place) => (fs.existsSync(place.at("state", "prompts.ndjson")) ? fs.readFileSync(place.at("state", "prompts.ndjson"), "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((p) => p.args) : []);
/** Without the folders and the numbers that differ from run to run. */
const level = (place, value) => plain(value).replaceAll(fs.realpathSync(place.at(".")), "ROOT").replaceAll(place.at("."), "ROOT").replace(/review-guide-[\w-]+/g, "review-guide-X");
/** The official server does not tell its clients whether the run is new. */
const known = ({ started, ...rest }) => rest;
const calm = (result) => JSON.parse(JSON.stringify(result ?? null, (k, v) => (/^(generatedAt|startedAt|failedAt)$/.test(k) ? "WHEN" : v)));
const read = (place, r) => place.server.call("pullRequests.reviewGuide", r);
const settled = (place, r) => until(async () => { const got = await read(place, r); return got._tag !== "Success" || got.value.run?._tag !== "Running" ? got : undefined; });
/** What a run may leave: nothing but the guide. */
const left = (place) => ({ worktrees: git(place.at("app"), "worktree", "list").split("\n").length, refs: git(place.at("app"), "for-each-ref", "refs/t3"), folders: fs.existsSync(place.at("home", "worktrees")) ? fs.readdirSync(place.at("home", "worktrees")).filter((n) => n.startsWith("review-guide")) : [], asks: fs.existsSync(place.at("home", "caches")) ? fs.readdirSync(place.at("home", "caches")).filter((n) => n.startsWith("ask-")) : [] });
const clean = { worktrees: 1, refs: "", folders: [], asks: [] };
const setting = (patch) => Promise.all(places.map((p) => p.server.call("server.updateSettings", { patch })));

/** One guide by both. `wanted` is a word of the refusal, or of the reason why it failed later. */
async function write(what, r, { edit = () => {}, wanted, ran = !wanted } = {}) {
  const all = await Promise.all(places.map(async (place) => {
    place.reset(edit);
    const before = prompts(place).length;
    const started = await place.server.call("pullRequests.generateReviewGuide", r, 30000);
    const got = started._tag === "Success" ? await settled(place, r) : null;
    return { started: started._tag === "Success" ? calm(started.value) : outcome(started), got: got && (got._tag === "Success" ? calm(got.value) : outcome(got)), told: prompts(place).slice(before), left: left(place) };
  }));
  const [a, b] = all.map((s, i) => [level(places[i], s.started?.run ? known(s.started) : s.started), level(places[i], s.got), level(places[i], s.told)]);
  for (const [i, part] of ["the answer", "the guide", "what the agent was told"].entries()) if (a[i] !== b[i]) { let at = 0; while (a[i][at] === b[i][at]) at += 1; console.log(`     ${part} differs:\n       ${a[i].slice(Math.max(0, at - 80), at + 160)}\n       ${b[i].slice(Math.max(0, at - 80), at + 160)}`); }
  check(what, plain(a) === plain(b) && (all[0].told.length > 0) === ran && (!wanted || plain([all[0].started, all[0].got]).includes(wanted)) && (Boolean(wanted) || all[0].got?.guide), all.map((s) => [s.started, s.got]));
  check(`${what}: nothing is left`, plain(all[0].left) === plain(clean), all.map((s) => s.left));
  return all[0];
}

const first = await write("Codex writes a guide of a layer of a stack", ref(1));
check("which shows only lines of the change", first.got?.guide?.stops[0].excerpts.length === 3 || first.got?.guide?.stops[0].excerpts[0]?.end < 900, first.got?.guide?.stops[0].excerpts);
check("and names the file that the agent forgot", JSON.stringify(first.got?.guide?.stops.at(-1)).includes("fourth") || first.got?.guide?.stops.length > 1, first.got?.guide?.stops);
await write("one of the layer above, whose base is a branch", ref(2));
await write("one of a pull request that landed, whose head only its number leads to", ref(4));
await write("not when its commits are nowhere", ref(3), { wanted: "Could not find head", ran: false });
await write("not for a head that is no commit", ref(1), { edit: (w) => { w.pulls[0].headRefOid = "--upload-pack=x"; }, wanted: "is not a commit hash", ran: false });
await write("not from a base branch that git would misread", ref(1), { edit: (w) => { w.pulls[0].baseRefName = "+main"; }, wanted: "base branch name", ran: false });
await write("not when the base branch is gone", ref(1), { edit: (w) => { w.pulls[0].baseRefName = "nowhere"; }, wanted: "Failed", ran: false });
await write("nor for another repository", ref(5, { repository: "guest/other" }), { wanted: "Guides are written from this project's checkout", ran: false });
await write("an agent that answers nonsense fails, and the old guide stays", ref(1), { edit: (w) => { w.guide = "bad"; }, wanted: "Failed", ran: true });

await setting({ reviewGuideModelSelection: { instanceId: "claudeAgent", model: "claude-haiku-5-5" }, reviewGuideInstructions: "" });
const claude = await write("Claude writes a guide, and may only read", ref(1));
check("its settings are in a folder only for this user", claude.told[0]?.secret === "700", claude.told[0]?.secret);
await setting({ providers: { claudeAgent: { launchArgs: "--settings {\"env\":{\"FROM\":\"launch\"},\"permissions\":{\"deny\":[\"Read(/x)\"]}}" } } });
await write("the settings of the launch arguments count too", ref(1));

// While one is being written.
const slow = async (place) => {
  place.reset((w) => { w.guide = "slow"; });
  const go = () => place.server.call("pullRequests.generateReviewGuide", ref(1));
  const one = await go();
  const again = await go();
  await until(() => running(/stand-in-claude\.mjs.* -p /).length > 0);
  const seen = await read(place, ref(1));
  place.reset((w) => { w.guide = "slow"; w.pulls[0].headRefOid = heads["layer-2"]; });
  const newer = await go();
  await pause(300);
  place.change((w) => { delete w.guide; });
  const end = await settled(place, ref(1));
  return { result: calm([one, again, seen, newer, end].map((x) => x.value ?? outcome(x))), left: await until(() => plain(left(place)) === plain(clean) || undefined, 10000) };
};
const slowly = [await slow(places[0]), await slow(places[1])];
check("a second click changes nothing, and a new commit starts another", plain(slowly[0].result.map(known)) === plain(slowly[1].result.map(known)) && slowly[0].result.map((x) => x.started).join() === "true,false,,true,", slowly.map((s) => s.result.map((x) => [x.run, x.started])));
check("and the guide is the newer one's, with nothing left", slowly[0].result[4].guide?.headSha === heads["layer-2"] && slowly[0].left, slowly[0]);

await setting({ reviewGuidesEnabled: false });
await write("nothing is written while guides are off", ref(1), { wanted: "Review guides are off", ran: false });
await setting({ reviewGuidesEnabled: true });
const writes = places.map((p) => p.requests().filter((r) => r.writes).length);
check("nothing was ever changed on GitHub", writes.every((n) => n === 0), writes);

// The server ends in the middle of one.
places[0].reset((w) => { w.guide = "slow"; });
await places[0].server.call("pullRequests.generateReviewGuide", ref(1));
await until(() => running(/stand-in-claude\.mjs.* -p /).length > 0);
await places[0].server.stop();
places[0].server.stop = async () => {};
check("a server that stops ends the agent and clears up", running(new RegExp(`${places[0].at(".")}.*-p |stand-in-claude\\.mjs.* -p `)).length === 0 && plain(left(places[0])) === plain(clean), left(places[0]));
await stop();
