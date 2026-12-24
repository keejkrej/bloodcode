// The tools for pull requests, against a stand-in GitHub: the official server and ours are asked the
// same at the same time, and must answer alike and send the same changes to GitHub, each once.
// usage: node pulls.mjs T3 [PORT]              ours on PORT (4481), the official server on the next
//        node pulls.mjs --tools CAPTURE.json   keeps the official tool list, for catalog.gen.mjs
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { official, openLab } from "./lab.mjs";
import { openForge } from "./forge.mjs";
import { mcp } from "./mcp.mjs";
import { changed, offered } from "../catalog.gen.mjs";
import { check, finish, pause } from "../../../../tools/test-server.mjs";

const [binary, given = "4481"] = process.argv.slice(2);
if (!binary) throw new Error("usage: node pulls.mjs T3 [PORT] | --tools CAPTURE.json");
const scratch = () => mkdtempSync(join(tmpdir(), "t3-check-"));

async function ask(t3, port) {
  const lab = await openForge(t3, port);
  const got = {};
  try {
    const [me, maker, careful] = await Promise.all([
      lab.agent("me"), lab.agent("maker", "claude", { branch: "add-thing", worktreePath: lab.at("add-thing") }),
      lab.agent("careful", "codex", { runtimeMode: "approval-required", branch: "add-more", worktreePath: lab.at("add-more") }),
    ]);
    got.tools = (await me.ask("tools/list")).result.tools;
    if (binary === "--tools") return got;
    /** One call, with what it sent to GitHub. */
    const call = async (who, name, input, as) => {
      const before = lab.hub.sent().length;
      const r = await who.ask("tools/call", { name, arguments: input });
      const answer = r.result?.isError ? { failed: r.result.content[0].text, as: r.result._meta?.["website.effect/toolError"]?.tag } : r.result?.structuredContent ?? { refused: r.error?.message };
      got[as] = JSON.parse(JSON.stringify({ answer, sent: lab.hub.sent().slice(before).map(([what, given]) => [what, given ?? null]) }).replaceAll(lab.root, "ROOT").replace(/("headSha":")[0-9a-f]{40}/g, (all, key) => (all.includes(lab.heads.five) ? all : `${key}OTHER`)).replaceAll(lab.heads.five, "HEAD").replaceAll(lab.base, "BASE"));
      return answer;
    };
    const link = (input, as) => call(me, "link_pull_request", input, `link ${as}`);
    await link({}, "nothing");
    await link({ url: "https://github.com/acme/app/issues/5" }, "an issue");
    await link({ url: "https://code.example.org/x" }, "a page");
    await link({ url: "https://code.example.org/x", repository: "a/b", number: 3 }, "a page with a number");
    await pause(20);
    await link({ url: "https://github.com/Acme/App/pull/7/files" }, "an address");
    await link({ url: " " }, "a blank address");
    await link({ repository: "app", number: 5 }, "half a repository");
    await link({ host: "gitlab.com", repository: "other/repo", number: 5 }, "another host");
    await link({ host: "code.example.org", number: 5 }, "an unknown host");
    await link({ host: "code.example.org", repository: "a/b", number: 5 }, "a repository on an unknown host");
    await link({ threadId: "nope", number: 5 }, "to no thread");
    await call(careful, "link_pull_request", { threadId: "me", number: 5 }, "link to a wider thread");
    await call(careful, "unlink_pull_requests", { threadId: "me", states: ["open"] }, "unlink in a wider thread");
    await pause(20);
    await call(me, "link_pull_requests", { urls: ["https://github.com/acme/app/pull/5", "https://github.com/acme/app/pull/5", "https://gitlab.com/a/b/-/merge_requests/4", "x", "https://github.com/acme/app/pull/7", "https://bitbucket.org/a/b/pull-requests/4", "https://codeberg.org/a/b/pulls/4"] }, "link several");
    const known = async () => (await lab.read("me")).thread.pullRequests.filter((l) => l.snapshot).length;
    for (let i = 0; i < 60 && (await known()) < 2; i++) await pause(250);
    const own = (l) => l.repository === "acme/app";
    const all = await call(me, "list_thread_pull_requests", {}, "links");
    // Links made in one call share their moment only by chance, so their order is not compared.
    got.links.answer = { rows: all.pullRequests.map((l) => JSON.stringify(l)).sort(), chains: all.chains.length, next: all.nextCursor };
    await call(me, "list_thread_pull_requests", { states: ["merged"] }, "links by state");
    const watch = (who, input, as, name = "watch") => call(who, `${name}_pull_request`, input, `${name} ${as}`);
    await watch(me, { number: 7 }, "a merged one");
    await watch(me, { number: 5 }, "one");
    await watch(me, { number: 5, until: "merged" }, "longer");
    await watch(me, { number: 5, until: "never" }, "for no reason");
    got["what is watched"] = (await lab.read("me")).thread.pullRequests.filter((l) => l.watch).map((l) => [l.number, l.watch.until]);
    await call(me, "t3_thread_organize", { action: "snooze", snoozedUntil: "2099-01-02T03:04:05.000Z" }, "snooze");
    await watch(me, { number: 5 }, "while snoozed", "unwatch");
    await call(me, "t3_thread_organize", { action: "unsnooze" }, "unsnooze");
    await watch(me, { number: 5 }, "again", "unwatch");
    await watch(me, { number: 99 }, "a missing one", "unwatch");
    await watch(me, {}, "nothing");
    await watch(careful, { threadId: "me", number: 5 }, "for a wider thread");
    await watch(me, { threadId: "nope", number: 5 }, "for no thread");
    await call(me, "unlink_pull_requests", { states: ["merged"] }, "unlink by state");
    await call(me, "unlink_pull_request", { number: 5 }, "unlink");
    await call(me, "unlink_pull_request", { number: 5 }, "unlink again");

    const read = (input, as) => call(me, "pull_request_read", input, `read ${as}`);
    await call(me, "pull_request_list", {}, "list");
    await call(me, "pull_request_list", { state: "all", query: "merged", limit: 5 }, "list by words");
    await call(me, "pull_request_list", { cursor: "zz" }, "list from nowhere");
    await read({ number: 5 }, "short");
    const shown = await read({ number: 5, include: ["body", "checks", "threads", "comments", "diff"] }, "all");
    const revisions = t3 === binary ? { expectedHeadSha: shown.headSha, expectedBaseSha: shown.baseSha } : {};
    if (t3 === binary) check("the diff reports both revisions", shown.baseSha === lab.base && shown.headSha === lab.heads.five, shown);
    await read({ number: 5, include: ["threads"], includeResolved: true }, "resolved");
    await read({}, "of a branch without one");
    await read({ number: 5, cursor: "zz" }, "from nowhere");
    await read({ number: 99 }, "a missing one");
    await call(me, "ci_logs", { number: 5 }, "logs");
    await call(me, "ci_logs", { number: 5, check: "nope" }, "logs of no check");
    await call(me, "ci_logs", { number: 5, check: "docs", tailLines: 1 }, "logs of one check");

    const about = (name, input, as) => call(me, `${name}${/s$/.test(name) ? "" : "_issue"}`, input, `issue: ${name} ${as}`);
    await about("list_issues", {}, "open");
    await about("list_issues", { state: "closed", limit: 1 }, "closed");
    await about("list_issues", { query: "nothing like it" }, "by words");
    await about("list_issues", { projectId: "nope" }, "of no project");
    await about("read", { key: "12" }, "by key");
    await about("read", { url: "https://github.com/Acme/App/issues/13" }, "by address");
    await about("read", { url: "https://github.com/acme/app/pull/5" }, "that is none");
    await about("read", { key: "ENG-7" }, "of another tracker");
    await about("read", {}, "nothing");
    await about("read", { key: "99" }, "missing");
    await about("link", { key: "12" }, "by key");
    await about("link", { url: "https://github.com/acme/app/issues/12" }, "again");
    await about("link", { url: "https://github.com/Acme/app/issues/13" }, "by address");
    await about("link", { key: "99" }, "missing");
    await about("link", { key: "12", threadId: "nope" }, "to no thread");
    await about("list_thread_issues", {}, "linked");
    await about("list_thread_issues", { threadId: "nope" }, "of no thread");
    await about("unlink", { key: "12" }, "by key");
    await about("unlink", { key: "12" }, "again");
    await about("unlink", { url: "https://github.com/acme/app/issues/13" }, "by address");
    await call(careful, "link_issue", { threadId: "me", key: "12" }, "issue: link to a wider thread");

    // Each of these changes something, and sends it once.
    const act = (name, input, as) => call(me, `pull_request_${name}`, { number: 5, ...input }, `${name} ${as}`);
    await act("update", {}, "nothing");
    await act("update", { title: "New", body: "" }, "words");
    await act("update", { addLabels: ["bug"], removeLabels: ["old one"], requestReviewers: ["Ann"], ready: false }, "more");
    await act("update", { requestReviewers: ["zoe"] }, "nobody");
    await act("update", { ready: true, state: "closed" }, "closed");
    await act("update", { state: "open" }, "open");
    await act("respond", {}, "nothing");
    await act("respond", { body: "x", resolved: true }, "without a thread");
    await act("respond", { body: "Hello" }, "a comment");
    await act("respond", { reviewThreadId: "RT_1", body: "ok", resolved: true }, "and resolve");
    lab.hub.state.fail = "UnresolveReviewThread";
    await act("respond", { reviewThreadId: "RT_1", body: "wait", resolved: false }, "and fail to reopen");
    lab.hub.state.fail = "AddComment";
    await act("respond", { body: "Lost" }, "and fail");
    lab.hub.state.fail = undefined;
    const blind = await act("review", { verdict: "approve" }, "blindly");
    // The local schema rejects this before the tool runs. Both servers must refuse without writing.
    check("approving without a head is refused", /expectedHeadSha/.test(blind.refused ?? blind.failed) && !got["review blindly"].sent.length, blind);
    got["review blindly"].answer = { missing: "expectedHeadSha" };
    await act("review", { ...revisions, verdict: "comment", body: "x", comments: [{ path: "a.txt", line: 2, body: "Why?" }, { path: "a.txt", line: 1, side: "old", body: "Old" }, { path: "a.txt", startLine: 1, line: 2, body: "Both" }] }, "lines");
    await act("review", { ...revisions, verdict: "comment", comments: [{ path: "a.txt", line: 9, body: "Why?" }] }, "a line that is not there");
    await act("review", { verdict: "approve", expectedHeadSha: lab.base }, "an older head");
    await act("review", { verdict: "approve", expectedHeadSha: lab.heads.five }, "approve");
    await call(me, "ci_rerun", { number: 5 }, "rerun");
    await call(me, "ci_rerun", { number: 5, check: "lint" }, "rerun one");
    await act("merge", {}, "blindly");
    await act("merge", { expectedHeadSha: lab.base }, "an older head");
    await act("merge", { expectedHeadSha: lab.heads.five, method: "rebase" }, "a way that is off");
    lab.hub.state.fail = "MergePullRequest";
    await act("merge", { expectedHeadSha: lab.heads.five, method: "squash" }, "and fail");
    lab.hub.state.fail = undefined;
    await act("merge", { expectedHeadSha: lab.heads.five, method: "squash" }, "done");

    // One that works for another thread hands its pull request back, so it cannot watch.
    const task = await me.call("delegate_task", { title: "Child", task: "HOLD child" });
    const child = mcp((await lab.given(task.childThreadId)).servers["t3-code"]);
    got["tools of a child"] = (await child.ask("tools/list")).result.tools.map((t) => t.name).filter((n) => offered.includes(n));
    await call(child, "watch_pull_request", { number: 5 }, "watch as a child");
    await call(me, "watch_pull_request", { threadId: task.childThreadId, number: 5 }, "watch for a child");
    await call(child, "link_pull_request", { number: 5 }, "link as a child");
    lab.go("child");

    // From a branch to a pull request.
    const create = (who, input, as) => call(who, "pull_request_create", input, `create ${as}`);
    await create(me, { title: "Other", body: "", head: "nope" }, "from no branch");
    await create(me, { title: "Main", body: "" }, "from the base branch");
    await create(maker, { title: "Add a thing", body: "Why", labels: ["bug"], draft: true }, "a draft");
    await create(maker, { title: "Add a thing", body: "Why" }, "again");
    await call(maker, "pull_request_read", {}, "read the branch's own");
    writeFileSync(join(lab.app, ".git", "hooks", "pre-push"), `#!/bin/sh\ntouch '${lab.at("hook-ran")}'\n`, { mode: 0o755 });
    await create(careful, { title: "Add more", body: "" }, "past a hook");
    got["the hook of a supervised thread"] = { ran: existsSync(lab.at("hook-ran")) };
    got["pushed"] = ["add-thing", "add-more"].map((b) => lab.ask(lab.at("acme.git"), "rev-parse", b) === lab.ask(lab.at(b), "rev-parse", "HEAD"));
    got["links of a maker"] = (await lab.read("maker")).thread.pullRequests.map((l) => [l.number, l.source, l.url]);
    const total = lab.hub.sent().length;
    await pause(1500);
    check(`${port}: nothing was sent again afterwards`, lab.hub.sent().length === total, lab.hub.sent().slice(total));
    check(`${port}: the stand-in knew everything that was asked`, lab.hub.unknown.size === 0, [...lab.hub.unknown]);
  } catch (error) { check(`${t3} ran to its end`, false, error.stack.slice(0, 1200)); }
  await lab.stop();
  rmSync(lab.root, { recursive: true, force: true });
  return got;
}

/** Without a remote there is nothing to ask, so the tools stay away. */
async function without() {
  const lab = await openLab(binary, Number(given) + 2);
  const me = await lab.agent("me");
  const names = (await me.ask("tools/list")).result.tools.map((t) => t.name);
  check("a project without a host lists no tool that needs one", names.includes("link_pull_request") && !names.some((n) => /^(pull_request|ci)_/.test(n)), names);
  check("and does not run one either", /not found/.test((await me.call("pull_request_list", {})).refused ?? ""));
  await lab.stop();
  rmSync(lab.root, { recursive: true, force: true });
}

if (binary === "--tools") {
  writeFileSync(given, JSON.stringify((await ask(official, 4483)).tools, null, 1));
  finish(scratch());
}
const known = [
  [/^read all\.answer\.baseSha$/, "the local diff supplies the verified base for line comments"],
  [/^review an older head\.answer\.failed$/, "wording when a review no longer matches the head"],
  [/^(snooze|unsnooze)\.answer\.sequence$/, "how many events came before"],
  [/^watch for no reason\.answer\.refused$/, "whether an optional choice may be null"],
  [/^(read a missing one|respond and fail to reopen|respond and fail|merge and fail)\.answer\.failed$/, "the words for a failure of GitHub"],
  [/^create from the base branch\.answer\.failed$/, "refused here before GitHub refuses it"],
  [/^create from the base branch\.sent\.0$/, "so nothing is sent"],
  [/^issue: read by (key|address)\.answer\.capabilities\./, "issues are only read here"],
  [/^links\.answer\.rows/, "address of a link that is made again"],
];
const [ours, theirs] = await Promise.all([ask(binary, Number(given)), ask(official, Number(given) + 1), without()]);
// Theirs lists the browser tools without an app; browser.mjs compares those.
theirs.tools = theirs.tools.filter((t) => offered.includes(t.name) && !/preview/.test(t.name)).map(changed);
theirs["tools of a child"] = theirs["tools of a child"].filter((n) => !/preview/.test(n));
if (process.env.KEEP) for (const [name, got] of [["ours", ours], ["theirs", theirs]]) writeFileSync(`${process.env.KEEP}-${name}.json`, JSON.stringify(got, null, 1));
const plain = (v) => (typeof v === "string" ? v.replace(/ Thread ids belong to one environment.*?takes one\./g, "").replace(/ through an authorized client/g, "").replace(/ For linked calls, this limit[^.]*\./g, "") : v);
function compare(path, x, y, out) {
  if (x && y && typeof x === "object" && typeof y === "object") { for (const key of new Set([...Object.keys(x), ...Object.keys(y)])) compare(`${path}.${key}`, x[key], y[key], out); return; }
  if (plain(x) !== plain(y) && !known.some(([pattern]) => pattern.test(path))) out.push(`${path}\n     theirs ${JSON.stringify(x)?.slice(0, 500)}\n     ours   ${JSON.stringify(y)?.slice(0, 500)}`);
}
for (const key of new Set([...Object.keys(theirs), ...Object.keys(ours)])) {
  const out = [];
  compare(key, theirs[key], ours[key], out);
  if (out.length) console.log(out.slice(0, 6).join("\n"));
  check(key, out.length === 0);
}
finish(scratch());
