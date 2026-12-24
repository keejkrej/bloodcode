// Merges, arms and rebases whole stacks and reads check artifacts through this server and the official
// one, each in front of its own stand-in for GitHub, and compares what each sent and pushed. The
// repositories behind the pushes are bare ones on this machine: tools/stand-ins.mjs says why.
// usage: node tools/pulls-stack-compare.mjs BINARY OFFICIAL_BINARY PORT    (uses PORT and PORT+1)
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { check } from "./test-server.mjs";
import { aPull } from "./stand-ins.mjs";
import { outcome, plain, twoServers } from "./two-servers.mjs";

const setting = { mergeCommitAllowed: false, squashMergeAllowed: true, rebaseMergeAllowed: true, autoMergeAllowed: true };
const oid = (c) => c.repeat(40);
const layer = (number, more) => aPull(number, { headRefName: `layer-${number}`, headRefOid: oid(String(number)), baseRefName: number === 1 ? "main" : `layer-${number - 1}`, ...more });
const report = (number, more) => ({ pull: 1, number, name: `Report ${number}`, type: "generic", body: `*${number}*`, commit_oid: oid("1"), updated_at: `2026-01-0${number}T00:00:00Z`, updated_by_actor: { login: "bot" }, ...more });
const world = () => ({
  fail: null, subjects: {}, branches: {}, repositories: { "acme/app": { id: "R_1", viewerPermission: "WRITE", ...setting }, "acme/readonly": { id: "R_4", viewerPermission: "READ", ...setting } },
  pulls: [layer(1), layer(2), layer(3), aPull(9, { headRefName: "alone", headRefOid: oid("9") }), ...[1, 2, 3].map((n) => ({ ...layer(n), repository: "acme/readonly", id: `PR_r${n}` }))],
  stacks: [{ repository: "acme/app", number: 7, base: "main", pulls: [1, 2, 3] }, { repository: "acme/readonly", number: 7, base: "main", pulls: [1, 2, 3] }],
  merges: ["merged"],
  artifacts: [report(1), report(2, { type: "embedded_html", body: "<p>Two</p>", updated_by_actor: null }), report(3, { commit_oid: null }), report(4, { type: "other" }), report(5, { body: "é".repeat(65537) }), report(6, { commit_oid: oid("2") }), report(7, { type: "embedded_html", body: "x".repeat(2097153) })],
});

const { places, stop } = await twoServers(...process.argv.slice(2, 5), world);
const git = (cwd, ...args) => execFileSync("/usr/bin/git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], env: { PATH: "/usr/bin:/bin", HOME: "/var/empty", GIT_AUTHOR_NAME: "Ann", GIT_AUTHOR_EMAIL: "ann@example.com", GIT_COMMITTER_NAME: "Ann", GIT_COMMITTER_EMAIL: "ann@example.com", GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z", GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z" } }).trim();

/** A bare repository with `main` and three layers, each two commits on the one below. `then` changes it further. Gives the heads. */
function repository(place, then = () => {}) {
  const bare = place.at("acme.git"), work = place.at("work");
  for (const dir of [bare, work]) fs.rmSync(dir, { recursive: true, force: true });
  git(place.at("."), "init", "-q", "--bare", "-b", "main", bare);
  git(place.at("."), "init", "-q", "-b", "main", work);
  const commit = (file, text) => { fs.writeFileSync(path.join(work, file), text); git(work, "add", "."); git(work, "commit", "-q", "-m", `${file} ${text.trim().split("\n").at(-1)}`); };
  commit("shared", "one\n");
  for (const n of [1, 2, 3]) { git(work, "checkout", "-q", "-b", `layer-${n}`); commit(`file-${n}`, "a\n"); commit(`file-${n}`, "a\nb\n"); }
  git(work, "checkout", "-q", "main");
  commit("news", "later\n");
  const heads = Object.fromEntries([1, 2, 3].map((n) => [n, git(work, "rev-parse", `layer-${n}`)]));
  then({ work, commit, git: (...args) => git(work, ...args), heads });
  git(work, "push", "-q", bare, "main", "layer-1", "layer-2", "layer-3");
  return heads;
}
/** What the branches hold, without the times that a rebase puts on commits. */
const pushed = (place) => ["main", "layer-1", "layer-2", "layer-3"].map((b) => [b, git(place.at("acme.git"), "log", "--format=%T %an %ae %cn %ce %s", b)]);

/** One action on the stack through both servers. `wanted` is what may be ordered from GitHub. */
async function act(what, action, number, wanted, more = {}) {
  const { edit = () => {}, repo, seen = [1, 2, 3], result = "ok", ...payload } = more;
  const all = await Promise.all(places.map(async (place) => {
    const heads = repo ? repository(place, repo === true ? undefined : repo) : { 1: oid("1"), 2: oid("2"), 3: oid("3") };
    place.reset((w) => { for (const p of w.pulls) if (heads[p.number] && repo) p.headRefOid = heads[p.number]; edit(w, heads); });
    const before = place.requests().length;
    const expectedStackHeads = seen?.map((n) => ({ number: n, headSha: heads[n] }));
    const got = await place.server.call("pullRequests.runAction", { projectId: "p", host: "github.com", repository: "acme/app", number, action, stackNumber: 7, ...(seen && { expectedStackHeads }), ...payload }, 60000);
    const said = place.requests().slice(before);
    return { sent: said.filter((r) => r.writes).map((r) => [r.name, r.variables]), polls: said.filter((r) => /GET .*merge-async/.test(r.name ?? "")).map((r) => r.name), git: repo ? pushed(place) : null, got: outcome(got) };
  }));
  const [a, b] = all.map((s) => plain([s.sent, s.polls, s.git]));
  check(what, a === b && all[0].got === all[1].got && (all[0].got === "ok") === (result === "ok") && (!wanted || plain(all[0].sent) === plain(wanted)), all.map((s) => [s.sent, s.polls, s.got, ...(a === b ? [] : [s.git])]));
  if (result !== "ok" && !all[0].got.includes(result)) check(`${what}: it says why`, false, all.map((s) => s.got));
  return all;
}

const merged = (number, method = "squash") => [`PUT repos/acme/app/pulls/${number}/merge-async`, { merge_method: method, merge_action: "default", sha: oid(String(number)) }];
const armed = (number, method = "SQUASH") => ["EnablePullRequestAutoMerge", { input: { pullRequestId: `PR_${number}`, mergeMethod: method, expectedHeadOid: oid(String(number)), includeStack: true } }];
await act("a stack is merged from its top", "merge", 3, [merged(3)]);
await act("or up to a layer in the middle", "merge", 2, [merged(2)], { seen: [1, 2] });
await act("with the wanted method", "merge", 3, [merged(3, "rebase")], { mergeMethod: "rebase" });
await act("not with one the branch forbids", "merge", 3, [], { mergeMethod: "merge", result: "unavailable for main" });
await act("the branch's own rule counts", "merge", 3, [merged(3, "rebase")], { edit: (w) => { w.rules = [{ type: "PULL_REQUEST", parameters: { __typename: "PullRequestParameters", allowedMergeMethods: ["REBASE"] } }]; } });
await act("one that takes a while is ordered once and then asked about", "merge", 3, [merged(3)], { edit: (w) => { w.merges = ["pending", "pending", "enqueued"]; } });
await act("one that GitHub refuses", "merge", 3, [merged(3)], { edit: (w) => { w.merges = ["failed"]; }, result: "GitHub refused the stack merge" });
await act("one that fails on the way is not ordered again", "merge", 3, [merged(3)], { edit: (w) => { w.fail = "PUT repos/acme/app/pulls/3/merge-async"; }, result: "Bad gateway" });
await act("not when a layer was not seen", "merge", 3, [], { seen: [2, 3], result: "The stack changed" });
await act("not when a layer has other commits", "merge", 3, [], { edit: (w) => { w.pulls[0].headRefOid = oid("e"); }, seen: [1, 2, 3], result: "The stack changed" });
await act("not another stack", "merge", 3, [], { stackNumber: 8, result: "The stack changed" });
await act("not one outside any stack", "merge", 9, [], { result: "The stack changed" });
await act("not without the heads", "merge", 3, [], { seen: null, result: "no expected head" });
await act("not with a draft below", "merge", 3, [], { edit: (w) => { w.pulls[1].isDraft = true; }, result: "not supported for this stack" });
await act("not with a closed layer below", "merge", 3, [], { edit: (w) => { w.pulls[1].state = "CLOSED"; }, result: "not supported for this stack" });
await act("a merged layer below is left out", "merge", 3, [merged(3)], { edit: (w) => { Object.assign(w.pulls[0], { state: "MERGED", mergedAt: "2026-01-02T00:00:00Z" }); }, seen: [2, 3] });
await act("not without write access", "merge", 3, [], { repository: "acme/readonly", result: "You need write access" });
for (const action of ["close", "revert", "delete-branch"]) await act(`no ${action} of a stack`, action, 3, [], { result: "This stack action is not supported" });
await act("a stack is armed to merge when it is ready", "enable-auto-merge", 3, [armed(3)]);
await act("one that is ready merges at once", "enable-auto-merge", 3, [armed(3), merged(3)], { edit: (w) => { w.mergeable = true; } });
await act("and is disarmed", "disable-auto-merge", 3, [["DisableStackAutoMerge", { pullRequestId: "PR_3" }]], { seen: null });

const rebase = { updateMethod: "rebase", repo: true };
const [rebased] = await act("every layer is rebased onto the one below", "update-branch", 3, [], rebase);
check("which put the base below them all", rebased.git[3][1].split("\n").length === 8 && rebased.git[3][1].includes("news later"), rebased.git);
await act("one that is up to date is left alone", "update-branch", 3, [], { ...rebase, repo: ({ git, heads }) => { git("reset", "-q", "--hard", "HEAD~1"); void heads; } });
await act("after a squash only the open layers' commits move", "update-branch", 3, [], { ...rebase, seen: [2, 3], repo: ({ git }) => { git("merge", "-q", "--squash", "layer-1"); git("commit", "-q", "-m", "Layer 1 (#1)"); }, edit: (w) => { Object.assign(w.pulls[0], { state: "MERGED", mergedAt: "2026-01-02T00:00:00Z" }); } });
await act("a conflict in the middle stops there and says so", "update-branch", 3, [], { ...rebase, repo: ({ commit }) => commit("file-2", "other\n"), result: "PR #2 conflicts with the layer below it. 1 layers were rebased" });
await act("a branch that somebody moved is not overwritten", "update-branch", 3, [], { ...rebase, repo: ({ git, commit }) => { git("checkout", "-q", "layer-2"); commit("mine", "new\n"); }, result: "stopped at PR #2 while pushing. 1 layers" });
await act("not from the middle", "update-branch", 2, [], { ...rebase, seen: [1, 2], result: "The stack changed" });
await act("not by merging", "update-branch", 3, [], { updateMethod: "merge", result: "This stack action is not supported" });
await act("not without write access to each branch", "update-branch", 3, [], { ...rebase, edit: (w) => { w.pulls[1].headRepository.viewerPermission = "READ"; }, result: "You cannot update every branch" });
await act("not without write access at all", "update-branch", 3, [], { updateMethod: "rebase", repository: "acme/readonly", result: "You need write access" });
check("no folder of a rebase is left", !fs.readdirSync(places[0].at("home", "caches")).some((n) => n.startsWith("stack-rebase")), fs.readdirSync(places[0].at("home", "caches")));

// The official server writes what is missing as null, which its clients read as missing.
const full = (value) => plain(JSON.parse(JSON.stringify(value, (k, x) => ((k === "html" || k === "htmlUpdatedAt") && x === null ? undefined : x))));
for (const [what, input] of [["the first page of reports", { page: 1 }], ["the second", { page: 2 }], ["those of one commit", { page: 1, headSha: oid("2") }], ["the HTML of one", { page: 1, html: { number: 2, updatedAt: "2026-01-02T00:00:00Z" } }], ["not HTML that was replaced", { page: 1, html: { number: 2, updatedAt: "2026-01-01T00:00:00Z" } }]]) {
  const [ours, theirs] = await Promise.all(places.map(async (place) => { place.reset(); return place.server.call("pullRequests.artifacts", { projectId: "p", host: "github.com", repository: "acme/app", number: 1, ...input }); }));
  check(what, ours._tag === "Success" && full(ours.value) === full(theirs.value), [ours, theirs].map((x) => JSON.stringify(x).slice(0, 600)));
}
await stop();
