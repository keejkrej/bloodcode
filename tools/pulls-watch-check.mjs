// Watched pull requests, against stand-ins for `gh` and `codex`: what wakes a thread, what does not,
// and how often GitHub is asked. Nothing leaves this machine, as tools/stand-ins.mjs explains.
// usage: node tools/pulls-watch-check.mjs BINARY PORT
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { check, finish, makeRoot, pause, startServer, until } from "./test-server.mjs";
import { aPull, rollup, standIns } from "./stand-ins.mjs";

const [binary, port] = process.argv.slice(2);
const { root } = makeRoot();
process.once("SIGTERM", () => process.exit(143));
const { at, extra, PATH, requests, stateFile, change } = standIns(root);
const app = at("app");
const git = (...args) => execFileSync("/usr/bin/git", ["-C", app, ...args], { encoding: "utf8", env: { PATH, HOME: extra.HOME } });
execFileSync("/usr/bin/git", ["init", "-q", "-b", "main", app]);
git("commit", "-q", "--allow-empty", "-m", "Start");
git("remote", "add", "origin", "https://github.com/acme/app.git");
const [one, two] = ["1".repeat(40), "2".repeat(40)];
const said = (id, login, body) => ({ __typename: "IssueComment", id, author: { __typename: "User", login }, body, createdAt: new Date().toISOString(), lastEditedAt: null, url: `https://github.com/acme/app/pull/5#${id}`, isMinimized: false });
fs.writeFileSync(stateFile, JSON.stringify({
  fail: null, repositories: { "acme/app": { viewerPermission: "WRITE", mergeCommitAllowed: true } }, subjects: {},
  pulls: [5, 6, 7, 8, 9].map((n) => aPull(n, { headRefOid: one, headRefName: `branch-${n}`, commits: rollup([["unit", 11], ["lint", 12, "SUCCESS"]]), comments: n === 5 ? [said("old", "ann", "Said before")] : [] })),
}));
const edit = (number, more) => change((s) => Object.assign(s.pulls.find((p) => p.number === number), typeof more === "function" ? more(s.pulls.find((p) => p.number === number)) : more));

const server = await startServer(binary, port, { root, home: at("home"), extra });
const ok = async (command) => { const exit = await server.call("orchestration.dispatchCommand", command); if (exit._tag !== "Success") check(`${command.type} is taken`, false, exit); return exit; };
await server.call("projects.mutate", { type: "project.create", commandId: "p", projectId: "p", title: "App", workspaceRoot: app });
const who = await server.call("pullRequests.routingIdentity", { host: "github.com" });
const safe = JSON.stringify(who.value ?? "").includes("stand-in");
check("the stand-in is signed in", safe, who);
if (!safe) { await server.stop(); finish(root); }

const rows = (sql) => JSON.parse(execFileSync("/usr/bin/sqlite3", ["-readonly", "-json", at("home/userdata/statev2.sqlite"), sql], { encoding: "utf8" }) || "[]").map((r) => JSON.parse(r.j));
const wakes = (thread) => rows(`SELECT payload_json j FROM orchestration_v2_projection_messages WHERE thread_id = '${thread}' ORDER BY created_at`).filter((m) => m.notification);
const link = (thread, number) => rows(`SELECT payload_json j FROM orchestration_v2_projection_threads WHERE thread_id = '${thread}'`)[0].pullRequests.find((l) => l.number === number);
const last = (thread) => rows(`SELECT payload_json j FROM orchestration_v2_projection_runs WHERE thread_id = '${thread}' ORDER BY ordinal DESC LIMIT 1`)[0];
let ids = 0;
const id = () => `c${++ids}`;
const about = (number) => ({ host: "github.com", repository: "acme/app", number });
const thread = (threadId) => ok({ type: "thread.create", commandId: id(), threadId, createdBy: "user", creationSource: "web", projectId: "p", title: threadId, modelSelection: { instanceId: "codex", model: "stand-in" }, runtimeMode: "approval-required", interactionMode: "default", branch: null, worktreePath: null, createdAt: new Date().toISOString() });
const watch = (threadId, number, more = {}) => ok({ type: "thread.pull-request.watch", commandId: id(), threadId, ...about(number), watching: true, checksPending: true, link: { url: `https://github.com/acme/app/pull/${number}`, source: "agent" }, ...more });
const say = (threadId, text) => ok({ type: "message.dispatch", commandId: id(), threadId, messageId: id(), text, attachments: [], dispatchMode: { type: "queue_after_active" }, createdBy: "user", creationSource: "web" });
/** Has the server read a pull request now, as when a client reloads it. */
const reload = (number) => server.call("pullRequests.invalidate", { reference: { projectId: "p", ...about(number) } });
const noted = (threadId, number) => until(() => link(threadId, number)?.watch?.headSha, 8000);

await Promise.all(["news", "merger", "stopped", "pusher", "loser"].map(thread));
await Promise.all([watch("news", 5), watch("news", 6), watch("merger", 6), watch("stopped", 7), watch("pusher", 8), watch("loser", 9)]);
await Promise.all([noted("news", 5), noted("news", 6), noted("merger", 6), noted("stopped", 7), noted("pusher", 8), noted("loser", 9)]);
await pause(1500);
check("what was there before the watch is noted, not told", ["news", "merger", "stopped", "pusher", "loser"].every((t) => wakes(t).length === 0) && link("news", 5).watch.checksPending === true, link("news", 5));

// Failed checks and a remark, seen by the regular look at running checks.
const started = Date.now();
edit(5, { commits: rollup([["unit", 11, "FAILURE"], ["lint", 12, "SUCCESS"]]) });
edit(8, { commits: rollup([["unit", 11, "SUCCESS"], ["lint", 12, "SUCCESS"]]) });

// Meanwhile: a thread whose agent merges, one whose agent is too late to merge, one that is stopped,
// and one that pushes.
await say("loser", "fail: gh pr merge 9 --squash");
await until(() => last("loser")?.status === "running", 8000);
await pause(700);
edit(9, { state: "MERGED", mergedAt: "2026-01-04T00:00:00Z", closedAt: "2026-01-04T00:00:00Z", mergeCommit: { oid: "abcdef0123" }, mergedBy: { __typename: "User", login: "bob" } });
await reload(9);
await pause(1300);
check("while an agent's own merge runs, its thread is not told of a merge", last("loser").status === "running" && link("loser", 9).watch && wakes("loser").length === 0, wakes("loser"));
await say("stopped", "wait");
await until(() => last("stopped")?.status === "running", 8000);
await ok({ type: "run.interrupt", commandId: id(), threadId: "stopped", runId: last("stopped").id, holdQueue: true });
const ended = await until(() => link("stopped", 7).endedWatch, 5000);
check("Stop ends the watch", !link("stopped", 7).watch && ended?.stoppedAt, link("stopped", 7));
edit(6, { state: "MERGED", mergedAt: "2026-01-04T00:00:00Z", closedAt: "2026-01-04T00:00:00Z", mergeCommit: { oid: "abcdef0123" }, mergedBy: { __typename: "User", login: "ann" } });
await say("merger", "run: gh pr merge 6 --squash");
const goodbye = await until(() => wakes("news")[0], 8000);
check("a merge is told, and ends the watch", goodbye?.text === "Pull request #6 (https://github.com/acme/app/pull/6) was merged into main by ann as abcdef0, so T3 Code stopped watching it." && goodbye.notification.outcome === "completed" && !link("news", 6).watch, goodbye);
const late = await until(() => wakes("loser")[0], 8000);
check("once its merge has failed, it is told who was first", late?.text.includes("#9 (https://github.com/acme/app/pull/9) was merged into main by bob") && !link("loser", 9).watch, late);
check("but not to the agent that merged it", await until(() => !link("merger", 6).watch, 5000) && wakes("merger").length === 0, wakes("merger"));

const failed = await until(() => wakes("news")[1], 40000);
check("failed checks wake the thread within half a minute", failed?.text.startsWith("Update on pull request #5 (https://github.com/acme/app/pull/5), which T3 Code is watching for you:\n- Checks failed on 1111111:\n  - unit https://github.com/acme/app/actions/runs/900/job/11\n") && failed.notification.source.kind === "monitor" && failed.notification.outcome === "failed" && Date.now() - started < 36000, failed);
const passed = await until(() => wakes("pusher")[0], 5000);
check("passed checks wake the other", passed?.text.includes("- All 2 checks passed on 1111111.") && passed.notification.outcome === "completed", passed);
check("the news starts a turn", await until(() => last("news")?.status === "completed", 8000) !== undefined && last("news").status === "completed", last("news"));

edit(5, (p) => ({ comments: [...p.comments, said("mine", "stand-in", "My own"), said("new", "ann", "Please <b>rename</b> this")] }));
await reload(5);
const remark = await until(() => wakes("news")[2], 8000);
check("a new comment is told, without one's own", remark?.text.includes("- 1 new comment:\n  - ann: \"Please rename this\" https://github.com/acme/app/pull/5#new\n\nLook into"), remark);
await reload(5);
await pause(2500);
check("nothing is told twice", wakes("news").length === 3, wakes("news").map((m) => m.text));

// After a push the old checks no longer count.
await say("pusher", "run: git push");
const reopened = await until(() => { const w = link("pusher", 8).watch; return w && w.pushedAt && w.checksPending === undefined && w; }, 6000);
check("a push has the checks read again", reopened, link("pusher", 8).watch);
edit(8, { headRefOid: two, commits: rollup([["unit", 21, "FAILURE"], ["lint", 22, "SUCCESS"]]) });
await reload(8);
const again = await until(() => wakes("pusher")[1], 8000);
check("the new commit's failure is told", again?.text.includes("- Checks failed on 2222222:"), again);

await ok({ type: "thread.pull-request.watch", commandId: id(), threadId: "news", ...about(5), watching: false });
const before = requests().length;
edit(5, (p) => ({ comments: [...p.comments, said("late", "ann", "Too late")] }));
edit(7, (p) => ({ comments: [...p.comments, said("late7", "ann", "Too late")] }));
await reload(5);
await reload(7);
await pause(3000);
check("nobody hears of what nobody watches", wakes("news").length === 3 && wakes("stopped").length === 0 && !requests().slice(before).some((r) => r.name === "PullRequestActivity"), requests().slice(before).map((r) => r.name));
const all = requests();
check("nothing was changed on GitHub, or asked that the stand-in does not know", all.every((r) => !r.writes && !r.unknown), all.filter((r) => r.writes || r.unknown));
check("quiet pull requests cost few requests", all.length < 160, all.length);
console.log(`${all.length} requests in all`);
await server.stop();
finish(root);
