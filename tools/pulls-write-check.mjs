// Everything this server changes on GitHub and in branches, against stand-ins: `gh`, `codex` and
// the remotes are local, and nothing leaves this machine. It counts what was sent, since each
// change may happen only once.
// usage: node tools/pulls-write-check.mjs BINARY PORT
// tools/stand-ins.mjs says why no real account can be reached. Before the first change the check also
// asks who is signed in, and gives up unless it is the stand-in.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { check, finish, makeRoot, pause, startServer, until } from "./test-server.mjs";
import { aPull, standIns } from "./stand-ins.mjs";

const [binary, port] = process.argv.slice(2);
const { root } = makeRoot();
process.once("SIGTERM", () => process.exit(143));
const { at, extra, PATH, requests, stateFile, change } = standIns(root);
const git = (folder, ...args) => execFileSync("/usr/bin/git", ["-C", folder, ...args], { encoding: "utf8", env: { PATH, HOME: extra.HOME }, stdio: ["ignore", "pipe", "ignore"] }).trim();
const put = (folder, name, text) => { fs.mkdirSync(path.dirname(path.join(folder, name)), { recursive: true }); fs.writeFileSync(path.join(folder, name), text); };
const commit = (folder, name, text, message) => { put(folder, name, text); git(folder, "add", "-A"); git(folder, "commit", "-q", "-m", message); return git(folder, "rev-parse", "HEAD"); };

// Two repositories on "GitHub": acme/app, and guest/app, a fork of it.
for (const name of ["acme", "guest"]) execFileSync("/usr/bin/git", ["init", "-q", "--bare", "-b", "main", at(`${name}.git`)]);
const app = at("app");
execFileSync("/usr/bin/git", ["clone", "-q", at("acme.git"), app], { stdio: "ignore" });
git(app, "remote", "set-url", "origin", "https://github.com/acme/app.git");
put(app, ".github/PULL_REQUEST_TEMPLATE.md", "## Why\n<!-- say it -->\n");
commit(app, "a.txt", "one\n", "Start here");
git(app, "push", "-q", "-u", "origin", "HEAD:main");
git(app, "remote", "set-head", "origin", "main");
const base = git(app, "rev-parse", "HEAD");
const heads = {};
for (const [branch, to, ref] of [["fix-five", "acme", "refs/heads/fix-five"], ["main", "guest", "refs/heads/main"], ["gone", "acme", "refs/pull/7/head"]]) {
  git(app, "checkout", "-q", "--detach", base);
  heads[`${to} ${branch}`] = commit(app, `${to}-${branch}.txt`, "x\n", `Work on ${branch}`);
  git(app, "push", "-q", at(`${to}.git`), `HEAD:${ref}`);
  if (to === "guest") git(app, "push", "-q", at("acme.git"), "HEAD:refs/pull/6/head");
}
git(app, "checkout", "-q", "main");

const sent = () => requests().filter((r) => r.writes);
const head = heads["acme fix-five"];
const patchFor = `${base}...${head}`;
const patch = `${git(app, "diff", "--no-ext-diff", "--no-color", patchFor)}\n`;
const pull = (number, more) => aPull(number, { baseRefOid: base, headRefOid: head, ...more });
fs.writeFileSync(stateFile, JSON.stringify({
  fail: null,
  repositories: Object.fromEntries(["acme/app", "guest/app", "acme/readonly"].map((name) => [name, { viewerPermission: name === "acme/readonly" ? "READ" : "WRITE", autoMergeAllowed: true, mergeCommitAllowed: true, squashMergeAllowed: true, rebaseMergeAllowed: false }])),
  subjects: { IC_1: { __typename: "IssueComment", issue: null, pullRequest: { id: "PR_5" } }, RC_1: { __typename: "PullRequestReviewComment", reviewCommentPullRequest: { id: "PR_5" } }, RT_1: { __typename: "PullRequestReviewThread", threadPullRequest: { id: "PR_5" } }, IC_9: { __typename: "IssueComment", pullRequest: { id: "PR_7" } } },
  pulls: [
    pull(5, { patchFor, patch, deletions: 0 }),
    pull(6, { headRefName: "main", headRefOid: heads["guest main"], isCrossRepository: true, headRepository: { id: "R_2", name: "app", nameWithOwner: "guest/app", viewerPermission: "READ" }, headRepositoryOwner: { __typename: "User", login: "guest" } }),
    { ...pull(5), repository: "acme/readonly", id: "PR_readonly_5" },
    pull(7, { headRefName: "gone", headRefOid: heads["acme gone"], state: "MERGED", mergedAt: "2026-01-02T00:00:00Z", closedAt: "2026-01-02T00:00:00Z", headGone: true }),
  ],
}));

const server = await startServer(binary, port, { root, home: at("home"), extra, settings: { textGenerationModelSelection: { instanceId: "codex", model: "stand-in" } } });
const call = (tag, payload) => server.call(tag, payload);
const why = (exit) => JSON.stringify(exit).slice(0, 300);
const order = (command) => call("orchestration.dispatchCommand", command);
await call("projects.mutate", { type: "project.create", commandId: "p", projectId: "p", title: "App", workspaceRoot: app });
const thread = (threadId, branch, worktreePath) => order({ type: "thread.create", commandId: threadId, threadId, createdBy: "user", creationSource: "web", projectId: "p", title: threadId, modelSelection: { instanceId: "codex", model: "none" }, runtimeMode: "approval-required", interactionMode: "default", branch, worktreePath, createdAt: new Date().toISOString() });
const who = await call("pullRequests.routingIdentity", { host: "github.com" });
const safe = who.value?.viewer === "stand-in" || JSON.stringify(who.value ?? "").includes("stand-in");
check("the stand-in is signed in", safe, who);
if (!safe || requests().length === 0) { await server.stop(); finish(root); }

// Changes to one pull request.
const ref = { projectId: "p", host: "github.com", repository: "acme/app", number: 5 };
/** Makes one change and compares what was sent with `wanted`, each as `[name, its variables]`. */
async function write(what, tag, payload, wanted, refused) {
  const before = sent().length;
  const got = await call(`pullRequests.${tag}`, { ...ref, ...payload });
  const now = sent().slice(before).map((r) => [r.name, r.variables]);
  const same = JSON.stringify(now) === JSON.stringify(wanted.map(([name, variables]) => [name, variables]));
  check(what, same && (refused ? got._tag === "Failure" && why(got).includes(refused) : got._tag === "Success"), [now, why(got)]);
}
// Starting failed checks again is a method of our own.
const startAgain = async (check) => {
  const before = sent().length;
  const got = await call("pullRequests.rerunChecks", { ...ref, ...(check !== undefined && { check }) });
  return { names: got.value?.map((c) => `${c.name} ${c.rerun}`).join(", "), sent: sent().slice(before).map((r) => r.name).join(", "), got };
};
const offered = async (repository) => (await call("pullRequests.detail", { ...ref, repository })).value?.capabilities?.rerunChecks;
check("starting checks again is offered to who may write, and to nobody else", (await offered("acme/app")) === true && (await offered("acme/readonly")) === undefined);
const both = await startAgain();
check("the failed checks start again together, with one request", both.names === "unit true, lint true" && both.sent === "POST repos/acme/app/actions/runs/900/rerun-failed-jobs", both);
const single = await startAgain("lint");
check("a named check starts again alone", single.names === "lint true" && single.sent === "POST repos/acme/app/actions/jobs/12/rerun", single);
const blank = await startAgain(" ");
check("a blank name starts nothing", blank.sent === "" && blank.got._tag === "Failure", blank);
await write("a comment", "comment", { body: "Hello \"there\" $x" }, [["AddComment", { subjectId: "PR_5", body: "Hello \"there\" $x" }]]);
await write("an empty comment sends nothing", "comment", { body: " \n" }, [], "A comment cannot be empty.");
await write("a new title and body", "update", { title: "New title", body: "" }, [["UpdatePullRequest", { pullRequestId: "PR_5", title: "New title", body: "" }]]);
await write("an edited comment", "updateComment", { commentId: "IC_1", kind: "issue-comment", body: "Edited" }, [["UpdateIssueComment", { commentId: "IC_1", body: "Edited" }]]);
await write("a comment of another pull request is refused", "updateComment", { commentId: "IC_9", kind: "issue-comment", body: "Edited" }, [], "did not belong");
const reviews = "POST repos/acme/app/pulls/5/reviews";
const wrongHead = "Review the current head commit before submitting this review.";
const wrongBase = "Refresh the changed files and check the base revision before submitting line remarks.";
const approval = { verdict: "approve", body: "", comments: [] };
await write("a review without a head is refused", "submitReview", approval, [], wrongHead);
await write("a review of an older head is refused", "submitReview", { ...approval, expectedHeadSha: base }, [], wrongHead);
await write("a matching head prefix is refused", "submitReview", { ...approval, expectedHeadSha: head.slice(0, 7) }, [], wrongHead);
await write("an approval uses the exact head", "submitReview", { ...approval, expectedHeadSha: head }, [[reviews, { commit_id: head, event: "APPROVE", body: "", comments: [] }]]);
const line = { verdict: "request-changes", body: "No", comments: [{ path: "acme-fix-five.txt", position: { kind: "added", newLine: 1 }, body: "Why?" }], expectedHeadSha: head };
const reviewed = { ...line, expectedBaseSha: base };
await write("a line review without a base is refused", "submitReview", line, [], wrongBase);
await write("a matching base prefix is refused", "submitReview", { ...line, expectedBaseSha: base.slice(0, 7) }, [], wrongBase);
await write("the current base cannot authorize an older head", "submitReview", { ...reviewed, expectedHeadSha: base }, [], wrongHead);
// Retarget just the base, then put it back. The same review must be refused before it can succeed.
change((s) => { s.pulls[0].baseRefOid = heads["guest main"]; });
await write("a line review of an older base is refused even with the current head", "submitReview", reviewed, [], wrongBase);
change((s) => { s.pulls[0].baseRefOid = base; });
await write("a review on the line added by fix-five", "submitReview", reviewed, [[reviews, { commit_id: head, event: "REQUEST_CHANGES", body: "No", comments: [{ path: "acme-fix-five.txt", line: 1, side: "RIGHT", body: "Why?" }] }]]);
await write("a reply", "replyToThread", { threadId: "RT_1", body: "Because" }, [["AddReviewThreadReply", { threadId: "RT_1", body: "Because" }]]);
await write("a resolved conversation", "setThreadResolution", { threadId: "RT_1", resolved: true }, [["ResolveReviewThread", { threadId: "RT_1" }]]);
await write("a reopened conversation", "setThreadResolution", { threadId: "RT_1", resolved: false }, [["UnresolveReviewThread", { threadId: "RT_1" }]]);
await write("a reaction", "setReaction", { subjectId: "RC_1", content: "heart", reacted: true }, [["AddReaction", { subjectId: "RC_1", content: "HEART" }]]);
await write("reviewers", "requestReviewers", { reviewers: [{ id: "ann", kind: "user" }, { id: "core", kind: "team" }], requested: true }, [["POST repos/acme/app/pulls/5/requested_reviewers", { reviewers: ["ann"], team_reviewers: ["core"] }]]);
await write("labels", "setLabels", { labels: ["bug", "a b"], applied: true }, [["POST repos/acme/app/issues/5/labels", { labels: ["bug", "a b"] }]]);
await write("a removed label", "setLabels", { labels: ["a b"], applied: false }, [["DELETE repos/acme/app/issues/5/labels/a%20b", undefined]]);
await write("a viewed file", "setFilesViewed", { files: [{ path: "a.txt", viewed: true }] }, [["SetFilesViewed", { p: "PR_5", f0: "a.txt" }]]);
await write("back to a draft", "runAction", { action: "draft" }, [["ConvertPullRequestToDraft", { pullRequestId: "PR_5" }]]);
await write("ready for review", "runAction", { action: "ready" }, [["MarkPullRequestReadyForReview", { pullRequestId: "PR_5" }]]);
await write("closed", "runAction", { action: "close" }, [["ClosePullRequest", { pullRequestId: "PR_5" }]]);
await write("opened again", "runAction", { action: "reopen" }, [["ReopenPullRequest", { pullRequestId: "PR_5" }]]);
await write("its branch updated", "runAction", { action: "update-branch" }, [["UpdatePullRequestBranch", { pullRequestId: "PR_5", expectedHeadOid: head, updateMethod: "MERGE" }]]);
await write("a branch that is up to date is left alone", "runAction", { action: "update-branch" }, []);
await write("merged once it is ready", "runAction", { action: "enable-auto-merge", mergeMethod: "squash" }, [["EnablePullRequestAutoMerge", { input: { pullRequestId: "PR_5", mergeMethod: "SQUASH" } }]]);
await write("not merged once it is ready", "runAction", { action: "disable-auto-merge" }, [["DisablePullRequestAutoMerge", { pullRequestId: "PR_5" }]]);
await write("a method the repository forbids is refused", "runAction", { action: "merge", mergeMethod: "rebase" }, [], "rebase merge method is unavailable");
await write("a merge of an older head is refused", "runAction", { action: "merge", expectedHeadSha: base }, [], "Review the new commits first.");
change((s) => { s.fail = "AddComment"; });
await write("a comment that GitHub fails on is sent once", "comment", { body: "Lost" }, [["AddComment", { subjectId: "PR_5", body: "Lost" }]], "PullRequestOperationError");
change((s) => { s.fail = "MergePullRequest"; });
await write("a merge that GitHub fails on is sent once", "runAction", { action: "merge", mergeMethod: "squash" }, [["MergePullRequest", { input: { pullRequestId: "PR_5", mergeMethod: "SQUASH" } }]], "PullRequestOperationError");
change((s) => { s.fail = null; });

// Checking out. Nothing here may change anything on GitHub.
const beforeCheckout = sent().length;
const prepare = (reference, mode) => call("git.preparePullRequestThread", { cwd: app, reference, mode });
const seen = await call("git.resolvePullRequest", { cwd: app, reference: "#5" });
check("a pull request is found by its number", JSON.stringify(seen.value) === JSON.stringify({ pullRequest: { number: 5, title: "New title", url: "https://github.com/acme/app/pull/5", baseBranch: "main", headBranch: "fix-five", state: "open" } }), seen);
const five = (await prepare("5", "worktree")).value;
check("its branch gets a worktree", five?.branch === "fix-five" && five.isOnPullRequestHead && five.worktreePath?.startsWith(at("home")) && git(five.worktreePath, "rev-parse", "HEAD") === head && git(app, "rev-parse", "--abbrev-ref", "fix-five@{upstream}") === "origin/fix-five", five);
const more = commit(app, "five.txt", "2\n", "More for five");
git(app, "push", "-q", at("acme.git"), `${more}:refs/heads/fix-five`, `${more}:refs/pull/5/head`, "--force");
git(app, "reset", "-q", "--hard", base);
change((s) => { s.pulls[0].headRefOid = more; });
const again = (await prepare("https://github.com/acme/app/pull/5", "worktree")).value;
check("the same worktree is used again, and follows a rewritten branch", again?.worktreePath === five?.worktreePath && again.isOnPullRequestHead && git(five.worktreePath, "rev-parse", "HEAD") === more, again);
const own = commit(five.worktreePath, "mine.txt", "mine\n", "My own work");
const kept = (await prepare("5", "worktree")).value;
check("a commit made there stays", kept?.isOnPullRequestHead === false && git(five.worktreePath, "rev-parse", "HEAD") === own, kept);
git(five.worktreePath, "reset", "-q", "--hard", more);
const fork = (await prepare("6", "worktree")).value;
check("a fork's branch gets a name and a remote of its own", fork?.branch === "t3code/pr-6/main" && fork.isOnPullRequestHead && git(app, "remote", "get-url", "guest") === `file://${at("guest.git")}` && git(app, "config", `branch.${fork.branch}.t3-pull-request`) === "https://github.com/acme/app/pull/6", fork);
const over = (await prepare("7", "worktree")).value;
check("a merged one whose branch is gone starts at its last commit", over?.branch === "gone" && over.isOnPullRequestHead && git(over.worktreePath, "rev-parse", "HEAD") === heads["acme gone"], over);
put(app, "a.txt", "edited\n");
const dirty = await prepare("6", "local");
check("edits in the project's folder are not touched", why(dirty).includes("uncommitted changes") && fs.readFileSync(path.join(app, "a.txt"), "utf8") === "edited\n" && git(app, "branch", "--show-current") === "main", dirty);
git(app, "checkout", "-q", "--", "a.txt");
const local = (await prepare("6", "local")).value;
check("a fork's main does not take the place of ours", local?.branch === "guest/main" && local.worktreePath === null && local.isOnPullRequestHead && git(app, "branch", "--show-current") === "guest/main" && git(app, "rev-parse", "main") === base, local);
git(app, "checkout", "-q", "main");
const missing = await prepare("99", "worktree");
check("an unknown number is a typed failure", missing._tag === "Failure" && why(missing).includes("SourceControlProviderError"), missing);
check("checking out sent nothing to GitHub", sent().length === beforeCheckout);

// From a thread's folder to a pull request.
const act = async (cwd, action, more = {}) => {
  const run = server.stream("git.runStackedAction", { actionId: `${action}-${Math.random()}`, cwd, action, projectId: "p", ...more });
  const exit = await run.ended;
  return { exit, events: run.got, labels: run.got.filter((e) => e.kind === "phase_started").map((e) => e.label), result: run.got.at(-1)?.result, failed: run.got.find((e) => e.kind === "action_failed")?.message };
};
const tree = at("tree");
git(app, "worktree", "add", "-q", "-b", "add-thing", tree, "main");
git(app, "config", "branch.add-thing.t3-merge-base", "main");
await thread("maker", "add-thing", tree);
put(tree, "thing.txt", "thing\n");
const posts = () => sent().filter((r) => r.name === "POST repos/acme/app/pulls");
const made = await act(tree, "commit_push_pr", { threadId: "maker" });
check("commit, push and pull request tell each step", JSON.stringify([made.events[0]?.phases, made.labels]) === JSON.stringify([["commit", "push", "pr"], ["Generating commit message...", "Committing...", "Pushing...", "Preparing PR...", "Generating PR content...", "Creating pull request..."]]), [made.labels, made.failed]);
const body = "## Summary\n- It \"works\"\n\n## Testing\n- Not run";
check("the pull request is ordered once, with the written words", posts().length === 1 && JSON.stringify(posts()[0].variables) === JSON.stringify({ base: "main", head: "add-thing", title: "Add the written thing", body, maintainer_can_modify: true }), posts());
check("the result names it", JSON.stringify(made.result?.pr) === JSON.stringify({ status: "created", url: "https://github.com/acme/app/pull/8", number: 8, baseBranch: "main", headBranch: "add-thing", title: "Add the written thing", isDraft: false }) && made.result.toast.title === "Created PR #8" && made.result.toast.cta.kind === "open_pr", made.result);
check("the commit has the written message", git(tree, "log", "-1", "--format=%s") === "Write the thing" && git(tree, "rev-parse", "HEAD") === git(at("acme.git"), "rev-parse", "add-thing"));
const prompts = fs.readFileSync(at("state", "prompts.ndjson"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
const asked = prompts.find((p) => p.source === "pr_content")?.prompt ?? "";
check("the writer sees the change, the commits and the repository's form", ["Base branch: main\nHead branch: add-thing", "Write the thing", "+thing", "Repository change request template:\n## Why", "Recent commit subjects from this repository:"].every((part) => asked.includes(part)), asked.slice(0, 400));
const threads = async () => { const got = server.stream("orchestration.subscribeShell", {}); await until(() => got.got.length > 0, 3000); got.stop(); return got.got[0]?.snapshot?.threads ?? []; };
const linked = await until(async () => (await threads()).find((t) => t.id === "maker")?.pullRequests?.find((l) => l.number === 8 && l.snapshot), 8000);
check("the thread links it and knows its state", linked?.source === "created" && linked.snapshot.state === "open", linked);
const second = await act(tree, "create_pr", { threadId: "maker" });
check("asking again finds the open one", second.result?.pr.status === "opened_existing" && second.result.pr.number === 8 && posts().length === 1, second.result ?? second.failed);
put(tree, "thing.txt", "thing two\n");
const pushed = await act(tree, "commit_push", { commitMessage: "Two" });
check("a later push offers the open pull request", pushed.result?.toast.cta.url === "https://github.com/acme/app/pull/8", pushed.result ?? pushed.failed);
const onBase = await act(app, "create_pr");
check("no pull request from the base branch", onBase.failed?.includes("main is the base branch. Check out a feature branch to create a PR.") && posts().length === 1, onBase.failed);
put(app, "new.txt", "new\n");
change((s) => { s.fail = "POST repos/acme/app/pulls"; });
const broken = await act(app, "commit_push_pr", { featureBranch: true });
check("a pull request that GitHub fails on is ordered once", posts().length === 2 && broken.failed?.includes("createChangeRequest") && broken.exit._tag === "Failure", [broken.failed, posts().length]);
check("the feature branch has the written name", git(app, "branch", "--show-current") === "feature/written-thing" && broken.events.at(-1)?.createdBranch === "feature/written-thing", broken.events.at(-1));
change((s) => { s.fail = null; });
git(app, "config", "remote.pushDefault", "guest");
const viaFork = await act(app, "create_pr");
check("a branch pushed to a fork names the fork", posts().length === 3 && posts()[2].variables.head === "guest:feature/written-thing" && git(at("guest.git"), "rev-parse", "feature/written-thing") === git(app, "rev-parse", "HEAD"), [viaFork.failed, posts().at(-1)?.variables]);

// Merging comes last, since it ends the pull request.
change((s) => { s.pulls[0].mergeStateStatus = "CLEAN"; });
await write("a merge", "runAction", { action: "merge", mergeMethod: "squash", expectedHeadSha: more }, [["MergePullRequest", { input: { pullRequestId: "PR_5", mergeMethod: "SQUASH", expectedHeadOid: more } }]]);
const total = sent().length;
await pause(6000);
check("nothing was sent again afterwards", sent().length === total, sent().slice(total));
check("nothing was asked that the stand-in does not know", requests().every((r) => !r.unknown), requests().filter((r) => r.unknown));
await server.stop();
finish(root);
