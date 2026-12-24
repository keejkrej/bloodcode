// Reads pull requests of public repositories through our server and the official one, and shows
// where the answers differ. Both read through this machine's own `gh`; nothing is written.
// usage: node tools/pulls-compare.mjs BINARY OFFICIAL_BINARY PORT [NAME...]
// NAMEs pick questions by the start of their name.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { check, finish, makeRoot, startServer, until } from "./test-server.mjs";

const [ours, theirs, port, ...only] = process.argv.slice(2);
const place = makeRoot();
const repositories = { t3: "pingdotgg/t3code", blood: "anomalyco/blood" };
for (const [name, repository] of Object.entries(repositories)) {
  const folder = path.join(place.root, name);
  execFileSync("git", ["init", "-q", "-b", "main", folder]);
  execFileSync("git", ["-C", folder, "remote", "add", "origin", `https://github.com/${repository}.git`]);
  // Only `gh` is to reach GitHub: fetching this repository would take minutes.
  execFileSync("git", ["-C", folder, "config", "http.proxy", "http://127.0.0.1:1"]);
}

process.once("SIGTERM", () => process.exit(143));
const servers = await Promise.all([ours, theirs].map((binary, i) => {
  const root = path.join(place.root, `server${i}`);
  fs.mkdirSync(root);
  return startServer(binary, String(Number(port) + i), { root, home: path.join(root, "home") });
}));
for (const server of servers) {
  for (const name of Object.keys(repositories)) {
    await server.call("projects.mutate", { type: "project.create", commandId: name, projectId: name, title: name, workspaceRoot: path.join(place.root, name) });
  }
}

// Differences with a known reason. They are shown, but do not fail.
const KNOWN = [
  [/^detail/, /capabilities\.(artifacts|stackActions|stackAutoMerge)$/, "not built here yet"],
  [/^summary/, /\.checksState$/, "the official server answers from the detail it read before"],
  [/^changeBreakdown/, /\.(code|tests|mocks)\./, "the official build knows fewer kinds of test file than its current source"],
  [/^issue /, /\.(capabilities|permissions|viewerPermissions)\.\w+$/, "issues are only read here"],
  [/^another host/, /\.(reason|host)$/, "another word for the same refusal"],
];

/** Every place where two answers differ. Times of reading and orders without a meaning do not count. */
function differences(a, b, at = "") {
  if (/\.(observedAt|streamId)$/.test(at)) return [];
  if (/\.stats$/.test(at) && a && b) [a, b] = [a, b].map((all) => [...all].sort((x, y) => x.number - y.number));
  if (a && b && typeof a === "object" && typeof b === "object" && Array.isArray(a) === Array.isArray(b)) {
    if (Array.isArray(a) && a.length !== b.length) return [`${at}: ${a.length} items, official ${b.length}`];
    return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap((key) => differences(a[key], b[key], `${at}.${key}`));
  }
  return (a ?? null) === (b ?? null) ? [] : [`${at}: ${JSON.stringify(a)?.slice(0, 160)}, official ${JSON.stringify(b)?.slice(0, 160)}`];
}

const answers = new Map();
async function ask(name, tag, payload) {
  if (only.length > 0 && !only.some((start) => name.startsWith(start))) return undefined;
  const from = Date.now();
  const both = await Promise.all(servers.map(async (server, i) => {
    if (tag !== "diff") return server.call(tag.includes(".") ? tag : `pullRequests.${tag}`, typeof payload === "function" ? payload(i) : payload);
    const answer = await server.ask("POST", "/api/pull-requests/diff", { headers: { authorization: `Bearer ${server.token}`, "content-type": "application/json" }, body: Buffer.from(JSON.stringify(payload)) });
    return { status: answer.status, value: JSON.parse(answer.body) };
  }));
  const strip = (exit) => JSON.parse(JSON.stringify(exit, (key, value) => (key === "cause" && value?._tag === undefined && !Array.isArray(value) ? undefined : value)));
  const all = differences(strip(both[0]), strip(both[1]));
  const reason = (line) => KNOWN.find(([asked, where]) => asked.test(name) && where.test(line.split(": ")[0]))?.[2];
  const found = all.filter((line) => !reason(line));
  for (const why of new Set(all.map(reason).filter(Boolean))) console.log(`--   ${name}: ${why}`);
  check(`${name} (${Date.now() - from} ms)`, found.length === 0);
  for (const line of found.slice(0, 12)) console.log(`       ${line}`);
  if (found.length > 12) console.log(`       and ${found.length - 12} more`);
  answers.set(name, both);
  return both[0].value;
}

const shell = (server) => until(async () => {
  const got = server.stream("orchestration.subscribeShell", {});
  await until(() => got.got.length > 0, 3000);
  got.stop();
  const projects = got.got[0]?.snapshot?.projects ?? [];
  return projects.length === 2 && projects.every((p) => p.repositoryIdentity) ? projects : undefined;
}, 15000);
const shells = await Promise.all(servers.map(shell));
const bare = (projects) => projects?.map(({ id, repositoryIdentity }) => ({ id, repositoryIdentity }));
const said = differences(bare(shells[0]), bare(shells[1]));
check("projects carry their repository", shells[0] !== undefined && said.length === 0, said);

await ask("list open", "list", { state: "open", projectId: "t3", limit: 12 });
await ask("list merged of all", "list", { state: "merged", limit: 5 });
await ask("list with filters", "list", { state: "all", projectId: "t3", limit: 5, query: "terminal", filters: { draft: "hide" } });
const pages = answers.get("list open");
if (pages?.every((page) => Object.keys(page.value.nextCursors).length > 0)) {
  // A cursor belongs to the server that gave it.
  await ask("list next page", "list", (i) => ({ state: "open", projectId: "t3", limit: 5, cursors: pages[i].value.nextCursors }));
}
const pulls = JSON.parse(execFileSync("gh", ["pr", "list", "-R", repositories.t3, "--state", "all", "--limit", "60", "--json", "number,state,changedFiles,comments"], { encoding: "utf8" }));
const settled = JSON.parse(execFileSync("gh", ["pr", "list", "-R", repositories.t3, "--state", "merged", "--limit", "30", "--json", "number,changedFiles,comments"], { encoding: "utf8" }));
const merged = settled.filter((p) => p.changedFiles < 60).sort((a, b) => b.comments.length - a.comments.length)[0];
const live = pulls.filter((p) => p.state === "OPEN" && p.changedFiles < 60).sort((a, b) => b.comments.length - a.comments.length)[0];
for (const [what, pull] of [["open", live], ["merged", merged]]) {
  if (!pull) continue;
  const ref = { projectId: "t3", host: "github.com", repository: repositories.t3, number: pull.number };
  console.log(`--   ${what}: #${pull.number}`);
  for (const tag of ["detail", "checks", "activity", "summary", "preview", "stack", "filesViewed", "changeBreakdown", "routing"]) await ask(`${tag} ${what}`, tag, ref);
  const diff = await ask(`diff ${what}`, "diff", ref);
  const file = /^diff --git a\/(\S+) b\/\1\nindex/m.exec(diff?.patch ?? "")?.[1];
  if (file) await ask(`contents ${what}`, "diffFileContents", { ...ref, changeType: "change", oldPath: file, newPath: file });
}
const ref = { projectId: "t3", host: "github.com", repository: repositories.t3, number: merged?.number ?? 1 };
await ask("stats", "listStats", { refs: pulls.slice(0, 5).map((p) => ({ ...ref, number: p.number })) });
for (const [kind, query] of [["labels", "bug"], ["authors", "a"], ["references", "terminal"], ["references", "100"]]) await ask(`options ${kind} ${query}`, "filterOptions", { kind, query, projectId: "t3" });
// Branches and threads. A thread learns of the pull request of its branch, and of one it links.
const named = JSON.parse(execFileSync("gh", ["pr", "list", "-R", repositories.t3, "--state", "open", "--limit", "60", "--json", "number,url,headRefName,isCrossRepository"], { encoding: "utf8" }));
const branches = [named.findLast((p) => !p.isCrossRepository), JSON.parse(execFileSync("gh", ["pr", "list", "-R", repositories.t3, "--state", "merged", "--limit", "30", "--json", "number,url,headRefName,isCrossRepository"], { encoding: "utf8" })).find((p) => !p.isCrossRepository)].filter(Boolean);
if (only.length === 0 || only.some((start) => "branch".startsWith(start) || start.startsWith("branch"))) {
  const git = (...args) => execFileSync("git", ["-C", path.join(place.root, "t3"), "-c", "user.name=T", "-c", "user.email=t@example.com", ...args], { encoding: "utf8" });
  git("commit", "-q", "--allow-empty", "-m", "Start");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
  for (const [i, pull] of branches.entries()) {
    console.log(`--   branch ${pull.headRefName} of #${pull.number}`);
    git("update-ref", `refs/remotes/origin/${pull.headRefName}`, "HEAD");
    git("branch", "--track", pull.headRefName, `origin/${pull.headRefName}`);
    git("worktree", "add", "-q", path.join(place.root, `tree${i}`), pull.headRefName);
    const pr = await Promise.all(servers.map(async (server) => (await server.call("vcs.refreshStatus", { cwd: path.join(place.root, `tree${i}`) })).value?.pr));
    check(`status of its folder names it`, pr[0]?.number === pull.number && differences(pr[0], pr[1]).length === 0, differences(pr[0], pr[1]));
  }
  const at = new Date().toISOString();
  const thread = (server, threadId, branch, worktreePath) => server.call("orchestration.dispatchCommand", {
    type: "thread.create", commandId: threadId, threadId, createdBy: "user", creationSource: "web", projectId: "t3", title: threadId,
    modelSelection: { instanceId: "codex", model: "none" }, runtimeMode: "approval-required", interactionMode: "default", branch, worktreePath, createdAt: at,
  });
  const linked = settled[1];
  const learned = await Promise.all(servers.map(async (server) => {
    for (const [i, pull] of branches.entries()) await thread(server, `branch${i}`, pull.headRefName, path.join(place.root, `tree${i}`));
    await thread(server, "linker", null, null);
    const link = await server.call("orchestration.dispatchCommand", { type: "thread.pull-request.link", commandId: "link", threadId: "linker", host: "github.com", repository: repositories.t3, number: linked.number, url: `https://github.com/${repositories.t3}/pull/${linked.number}`, source: "manual" });
    if (link._tag !== "Success") console.log(JSON.stringify(link).slice(0, 300));
    const shown = async () => {
      const got = server.stream("orchestration.subscribeShell", {});
      await until(() => got.got.length > 0, 3000);
      got.stop();
      return Object.fromEntries((got.got[0]?.snapshot?.threads ?? []).map((t) => [t.id, { branch: t.branchPullRequest ?? null, links: (t.pullRequests ?? []).map(({ linkedAt, ...rest }) => ({ ...rest, snapshot: rest.snapshot && { ...rest.snapshot, syncedAt: "" } })) }]));
    };
    await until(async () => { const s = await shown(); return s.branch0?.branch && s.linker?.links[0]?.snapshot; }, 15000);
    return shown();
  }));
  check("a thread learns the open pull request of its branch", learned[0].branch0?.branch?.number === branches[0]?.number, learned[0].branch0);
  for (const name of ["branch0", "branch1", "linker"]) check(`thread ${name} as in the official server`, differences(learned[0][name], learned[1][name]).length === 0, [differences(learned[0][name], learned[1][name]), learned[1][name]]);
  check("a link learns its state", learned[0].linker?.links[0]?.snapshot?.state === "merged", learned[0].linker);
}
await ask("linked threads", "linkedThreads", ref);
await ask("routing identity", "routingIdentity", { host: "github.com" });
await ask("missing pull request", "detail", { ...ref, number: 999999999 });
await ask("foreign repository", "summary", { ...ref, host: undefined, repository: "nobody/nothing" });
await ask("another host", "summary", { ...ref, host: "gitlab.com" });
await ask("another account", "summary", { ...ref, expectedAccountId: "1" });

// Issues: read and searched, never changed.
if (only.length === 0 || only.some((start) => start.startsWith("issue"))) {
  const tracker = { projectId: "t3", tracker: "github", host: "github.com", scope: repositories.t3 };
  const listed = (state) => JSON.parse(execFileSync("gh", ["search", "issues", "--repo", repositories.t3, "--state", state, "--sort", "comments", "--limit", "1", "--json", "number,commentsCount"], { encoding: "utf8" }));
  for (const [name, input] of [
    ["open", { state: "open", projectId: "t3", limit: 12 }],
    ["closed of all", { state: "closed", limit: 5 }],
    ["search", { state: "all", projectId: "t3", limit: 5, query: "terminal" }],
    ["a page back", { state: "open", projectId: "t3", limit: 30, involvement: "assigned" }],
  ]) await ask(`issue list ${name}`, "issues.list", input);
  for (const [what, issue] of [["open", listed("open")[0]], ["closed", listed("closed")[0]]]) {
    if (!issue) continue;
    console.log(`--   ${what} issue: #${issue.number}, ${issue.commentsCount} comments`);
    const place = { ...tracker, key: String(issue.number) };
    const read = await ask(`issue detail ${what}`, "issues.detail", place);
    check(`it shows its ${read?.comments?.length} newest comments`, read?.comments?.length > 0);
    if (read?.commentsCursor) await ask(`issue comments ${what}`, "issues.comments", { ...place, cursor: read.commentsCursor });
    await ask(`issue threads ${what}`, "issues.linkedThreads", place);
  }
  await ask("issue candidates", "issues.candidates", tracker);
  await ask("issue missing", "issues.detail", { ...tracker, key: "999999999" });
  await ask("issue key of no issue", "issues.detail", { ...tracker, key: "abc" });
  await ask("issue of no project", "issues.detail", { ...tracker, projectId: "nothing", key: "1" });
}

await Promise.all(servers.map((server) => server.stop()));
finish(place.root);
