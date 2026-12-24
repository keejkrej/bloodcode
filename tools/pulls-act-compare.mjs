// Reverts pull requests, deletes their branches and approves waiting workflows through this server and
// the official one, each in front of its own stand-in for GitHub, and compares what each sent.
// Nothing leaves this machine: tools/stand-ins.mjs says why.
// usage: node tools/pulls-act-compare.mjs BINARY OFFICIAL_BINARY PORT    (uses PORT and PORT+1)
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { check, finish, makeRoot, startServer } from "./test-server.mjs";
import { aPull, standIns } from "./stand-ins.mjs";

const [ours, theirs, port] = process.argv.slice(2);
const { root } = makeRoot();
process.once("SIGTERM", () => process.exit(143));

const oid = (c) => c.repeat(40);
const pull = (number, more) => aPull(number, { id: `PR_${number}`, headRefOid: oid(String(number % 10)), headRefName: `work-${number}`, state: "MERGED", mergedAt: "2026-01-02T00:00:00Z", closedAt: "2026-01-02T00:00:00Z", ...more });
const guest = (more) => ({ isCrossRepository: true, headRepository: { id: "R_2", name: "app", nameWithOwner: "guest/app", viewerPermission: "WRITE", ...more }, headRepositoryOwner: { __typename: "User", login: "guest" } });
const open = { state: "OPEN", mergedAt: null, closedAt: null };
const run = (id, number, more) => ({ repository: "acme/app", id, name: `Run ${id}`, html_url: `https://github.com/acme/app/actions/runs/${id}`, event: "pull_request", status: "completed", conclusion: "action_required", head_sha: oid(String(number % 10)), head_branch: `work-${number}`, pull_requests: [{ number }], ...more });
const setting = { mergeCommitAllowed: true, squashMergeAllowed: true, rebaseMergeAllowed: false, autoMergeAllowed: true };

/** GitHub before each case. The same branch name lives in two repositories, and one commit in two pull requests. */
const world = () => ({
  fail: null, subjects: {},
  repositories: { "acme/app": { id: "R_1", viewerPermission: "WRITE", ...setting }, "guest/app": { id: "R_2", viewerPermission: "WRITE", ...setting }, "acme/other": { id: "R_3", viewerPermission: "WRITE", ...setting }, "acme/readonly": { id: "R_4", viewerPermission: "READ", ...setting } },
  branches: {
    R_1: { usual: "main", heads: Object.fromEntries([[11, "1"], [12, "2"], [13, "3"], [15, "a"], [17, "7"], [18, "8"]].map(([n, c]) => [`refs/heads/work-${n}`, oid(c)]).concat([["refs/heads/main", oid("f")], ["refs/heads/release", oid("9")]])) },
    R_2: { usual: "main", heads: { "refs/heads/work-13": oid("3"), "refs/heads/work-14": oid("4"), "refs/heads/main": oid("6") } },
    R_3: { usual: "main", heads: { "refs/heads/work-11": oid("1") } },
    R_5: { usual: null, heads: { "refs/heads/work-21": oid("1") } },
  },
  pulls: [
    pull(11), pull(12, open), pull(13, guest()), pull(14, guest({ viewerPermission: "READ" })), pull(15),
    pull(16, { ...guest(), headRefName: "main", baseRefName: "release" }), pull(17, { baseRefName: "work-17" }), pull(18, { headRepository: null }),
    pull(19, { baseRefName: "main", headRefName: "gone-19" }), pull(20, { state: "CLOSED", mergedAt: null, headRefName: "work-11", headRefOid: oid("1") }),
    pull(21, { headRepository: { id: "R_5", name: "app", nameWithOwner: "acme/app", viewerPermission: "WRITE" } }),
    { ...pull(11), repository: "acme/other", id: "PR_other_11" }, { ...pull(11), repository: "acme/readonly", id: "PR_readonly_11", headRepository: { id: "R_4", name: "readonly", nameWithOwner: "acme/readonly", viewerPermission: "READ" } },
    // Open, with workflows that wait.
    pull(31, open), pull(32, { ...open, ...guest() }), pull(33, { ...open, ...guest() }), pull(34, { ...open, ...guest(), headRefName: "work-33", headRefOid: oid("3") }), pull(35, open), pull(36, open), pull(37, open), pull(38, { ...open, ...guest() }), pull(39, open),
  ],
  runs: [run(311, 31), run(312, 31), run(319, 31, { pull_requests: [{ number: 99 }] }), run(321, 32, { pull_requests: [] }), run(331, 33, { pull_requests: [] }), run(351, 35, { pull_requests: [] }), run(371, 37), run(372, 37), run(381, 38, { status: "action_required", conclusion: null }), run(391, 39, { repository: "acme/other" })],
});

const places = await Promise.all([ours, theirs].map(async (binary, i) => {
  const own = path.join(root, `server${i}`);
  fs.mkdirSync(own);
  const place = standIns(own);
  place.reset = (edit = () => {}) => { const w = world(); edit(w); fs.writeFileSync(place.stateFile, JSON.stringify(w)); };
  place.reset();
  await place.serve();
  const app = place.at("app");
  execFileSync("/usr/bin/git", ["init", "-q", "-b", "main", app]);
  execFileSync("/usr/bin/git", ["-C", app, "remote", "add", "origin", "https://github.com/acme/app.git"]);
  const server = await startServer(binary, String(Number(port) + i), { root: own, home: place.at("home"), extra: place.extra });
  await server.call("projects.mutate", { type: "project.create", commandId: "p", projectId: "p", title: "App", workspaceRoot: app });
  return { ...place, server };
}));
const stop = async () => { await Promise.all(places.map((p) => p.server.stop())); finish(root); process.exit(); };

// Nothing is changed unless both servers are seen to speak to their stand-in.
const who = await Promise.all(places.map((p) => p.server.call("pullRequests.routingIdentity", { host: "github.com" })));
const safe = who.every((w, i) => JSON.stringify(w.value ?? "").includes("stand-in") && places[i].requests().length > 0);
check("both servers speak to the stand-in", safe, who);
if (!safe) await stop();

/** One action through both servers. `wanted` is what may reach GitHub, each as `[name, its variables]`. */
async function act(what, action, number, wanted, more = {}) {
  const { edit, times = 1, ...payload } = more;
  const seen = await Promise.all(places.map(async (place) => {
    place.reset(edit);
    const before = place.requests().length;
    const input = { projectId: "p", host: "github.com", repository: "acme/app", number, action, ...payload };
    const got = [];
    for (let i = 0; i < times; i++) got.push(await place.server.call("pullRequests.runAction", input));
    const sent = place.requests().slice(before).filter((r) => r.writes).map((r) => [r.name, r.variables]);
    const left = JSON.parse(fs.readFileSync(place.stateFile, "utf8"));
    return { sent, branches: left.branches, runs: left.runs.map((r) => r.id), got: got.map((g) => (g._tag === "Success" ? "ok" : JSON.stringify(g.cause?.map?.((c) => c.error?.detail ?? c.error?._tag ?? c.defect ?? c._tag)))) };
  }));
  // The two write the members of an object in different orders.
  const plain = (v) => JSON.stringify(v, (_, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x));
  const [a, b] = seen.map((s) => plain([s.sent, s.branches, s.runs]));
  const same = seen[0].got.every((g, i) => (g === "ok") === (seen[1].got[i] === "ok"));
  check(what, a === b && same && plain(seen[0].sent) === plain(wanted), seen.map((s) => [s.sent, s.got]));
  const words = seen.map((s) => s.got.join(" "));
  if (words[0] !== words[1]) console.log(`       ours says ${words[0]}\n       official ${words[1]}`);
}

const reverted = (id) => ["RevertPullRequest", { pullRequestId: id }];
await act("a merged one is reverted by its own id", "revert", 11, [reverted("PR_11")]);
await act("the same number of another repository is another one", "revert", 11, [reverted("PR_other_11")], { repository: "acme/other" });
await act("no revert without write access", "revert", 11, [], { repository: "acme/readonly" });
await act("an open one", "revert", 12, [reverted("PR_12")]);
await act("no revert of a number that is not there", "revert", 99, []);
await act("no revert when the head is another", "revert", 11, [], { expectedHeadSha: oid("e") });
await act("a revert that GitHub fails on is sent once", "revert", 11, [reverted("PR_11")], { edit: (w) => { w.fail = "RevertPullRequest"; } });

const deleted = (repositoryId, branch, beforeOid) => ["DeletePullRequestBranch", { input: { repositoryId, refUpdates: [{ name: `refs/heads/${branch}`, beforeOid, afterOid: oid("0") }] } }];
await act("the branch of a merged one is deleted", "delete-branch", 11, [deleted("R_1", "work-11", oid("1"))]);
await act("a closed one's too", "delete-branch", 20, [deleted("R_1", "work-11", oid("1"))]);
await act("a fork's branch goes in the fork, not here", "delete-branch", 13, [deleted("R_2", "work-13", oid("3"))]);
await act("not in a fork one may not write to", "delete-branch", 14, []);
await act("not of an open one", "delete-branch", 12, []);
await act("not one with newer commits", "delete-branch", 15, []);
await act("not a default branch", "delete-branch", 16, []);
await act("not the branch it was merged into", "delete-branch", 17, []);
await act("not one whose repository is gone", "delete-branch", 18, []);
await act("not where the default branch is unknown", "delete-branch", 21, []);
await act("one that is gone already needs nothing", "delete-branch", 19, []);
await act("asked twice it goes once", "delete-branch", 11, [deleted("R_1", "work-11", oid("1"))], { times: 2 });
await act("not when the head is another", "delete-branch", 11, [], { expectedHeadSha: oid("e") });
await act("a deletion that GitHub fails on is sent once", "delete-branch", 11, [deleted("R_1", "work-11", oid("1"))], { edit: (w) => { w.fail = "DeletePullRequestBranch"; } });
await act("not without write access", "delete-branch", 11, [], { repository: "acme/readonly" });

const approved = (id) => [`POST repos/acme/app/actions/runs/${id}/approve`, undefined];
await act("the waiting runs of one are approved, and no other's", "approve-workflows", 31, [approved(311), approved(312)]);
await act("a fork's run without a number, when its head is the only one", "approve-workflows", 32, [approved(321)]);
await act("not when two have the same head", "approve-workflows", 33, []);
await act("not a run of ours without a number", "approve-workflows", 35, []);
await act("nothing waits", "approve-workflows", 36, []);
await act("commits pushed in between are not approved", "approve-workflows", 37, [approved(371)], { edit: (w) => { w.meanwhile = { number: 37, headRefOid: oid("d") }; } });
await act("nor the rest once another one has the same head", "approve-workflows", 32, [approved(321)], { edit: (w) => { w.runs.push(run(322, 32, { pull_requests: [] })); w.meanwhile = { number: 38, headRefName: "work-32", headRefOid: oid("2") }; } });
await act("one that waits without a conclusion", "approve-workflows", 38, [approved(381)]);
await act("not a run of another repository", "approve-workflows", 39, []);
await act("an approval that GitHub fails on is sent once", "approve-workflows", 31, [approved(311)], { edit: (w) => { w.fail = "POST repos/acme/app/actions/runs/311/approve"; } });
await act("not without write access", "approve-workflows", 11, [], { repository: "acme/readonly" });
for (const [i, place] of places.entries()) { const odd = [...new Set(place.requests().filter((r) => r.unknown).map((r) => r.unknown))]; if (i === 0) check("we asked nothing the stand-in does not know", odd.length === 0, odd); else if (odd.length) console.log(`--   the official server also asked: ${odd.join("; ").slice(0, 300)}`); }
await stop();
