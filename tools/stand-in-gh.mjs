// Answers `gh api` from a file instead of GitHub, for tools/pulls-write-check.mjs
// and tools/pulls-watch-check.mjs. It never opens a
// connection. Every request is written to a log, and one it does not know is refused and marked
// there, so that a check can fail on it.
// T3_STAND_IN_GH names the folder with `state.json` and `requests.ndjson`.
import fs from "node:fs";
import path from "node:path";

const folder = process.env.T3_STAND_IN_GH;
if (!folder) { process.stderr.write("no stand-in state\n"); process.exit(1); }
const file = path.join(folder, "state.json");
const state = JSON.parse(fs.readFileSync(file, "utf8"));
const args = process.argv.slice(2);
const after = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const input = args.includes("--input") ? fs.readFileSync(0, "utf8") : "";
const body = input ? JSON.parse(input) : undefined;

function save() {
  fs.writeFileSync(`${file}.${process.pid}`, JSON.stringify(state));
  fs.renameSync(`${file}.${process.pid}`, file);
}
const note = (entry) => fs.appendFileSync(path.join(folder, "requests.ndjson"), `${JSON.stringify(entry)}\n`);
function answer(status, value) {
  const text = value === undefined ? "" : typeof value === "string" ? value : JSON.stringify(value);
  process.stdout.write(`HTTP/2.0 ${status} Stand-In\r\nContent-Type: application/json\r\nX-Ratelimit-Limit: 5000\r\nX-Ratelimit-Remaining: 4900\r\nX-Ratelimit-Reset: ${Math.floor(Date.now() / 1000) + 3000}\r\n\r\n${text}`);
  process.exit(status < 300 ? 0 : 1);
}
const find = (repository, number) => state.pulls.find((p) => p.repository === repository && p.number === Number(number));
const known = (owner, name) => (state.repositories[`${owner}/${name}`] ? { nameWithOwner: `${owner}/${name}`, ...state.repositories[`${owner}/${name}`] } : null);
const totals = (nodes, key) => Object.entries(Object.groupBy(nodes, (n) => n[key] ?? n.status)).map(([state, all]) => ({ state, count: all.length }));
const counted = (commits) => ({ nodes: commits.nodes.map(({ commit: { statusCheckRollup: { state, contexts } } }) => ({ commit: { statusCheckRollup: { state, contexts: { ...contexts, checkRunCountsByState: totals(contexts.nodes, "conclusion"), statusContextCountsByState: [] } } } })) });
const list = (nodes = []) => ({ totalCount: nodes.length, nodes, pageInfo: { hasNextPage: false } });
/** The pull request under the names that all queries use together. */
const shown = (p) => ({ __typename: "PullRequest", ...p, commits: counted(p.commits), comments: list(p.comments), reviews: list(p.reviews), reviewThreads: list(), mergeQueueRemovals: { filteredCount: 0, nodes: [] }, repository: undefined, compare: undefined, baseRef: { compare: { behindBy: p.behindBy ?? 0 }, rules: { nodes: [], pageInfo: { hasNextPage: false } } }, headRef: p.headGone ? null : { target: { oid: p.headRefOid } } });

if (args[0] !== "api" || after("--hostname") !== "github.com" || !args.includes("--include")) {
  note({ unknown: args.join(" ") });
  process.stderr.write("the stand-in knows only gh api\n");
  process.exit(1);
}

if (args.includes("graphql")) {
  const { query, variables: v } = body;
  const [, kind, name] = query.match(/^\s*(query|mutation)\s+(\w+)/) ?? [];
  const writes = kind === "mutation";
  note({ kind, name, variables: v, writes });
  if (state.fail === name) answer(502, { message: "Bad gateway" });
  if (writes) {
    const [, field] = query.match(/\)\s*\{\s*(?:\w+:)?(\w+)\(/) ?? [];
    const known = ["AddComment", "UpdatePullRequest", "UpdateIssueComment", "UpdateReviewComment", "AddPullRequestReviewThreadReply", "AddReviewThreadReply", "ResolveReviewThread", "UnresolveReviewThread", "AddReaction", "RemoveReaction", "SetFilesViewed", "RevertPullRequest", "MarkPullRequestReadyForReview", "ConvertPullRequestToDraft", "ClosePullRequest", "ReopenPullRequest", "UpdatePullRequestBranch", "EnqueuePullRequest", "DequeuePullRequest", "MergePullRequest", "EnablePullRequestAutoMerge", "DisablePullRequestAutoMerge", "DeletePullRequestBranch"];
    if (!known.includes(name)) { note({ unknown: `mutation ${name}` }); answer(500, { message: "unknown to the stand-in" }); }
    const p = state.pulls.find((x) => x.id === (v.pullRequestId ?? v.input?.pullRequestId));
    const change = {
      MarkPullRequestReadyForReview: { isDraft: false }, ConvertPullRequestToDraft: { isDraft: true }, ClosePullRequest: { state: "CLOSED", closedAt: "2026-01-03T00:00:00Z" }, ReopenPullRequest: { state: "OPEN", closedAt: null },
      MergePullRequest: { state: "MERGED", mergedAt: "2026-01-04T00:00:00Z", closedAt: "2026-01-04T00:00:00Z" }, EnablePullRequestAutoMerge: { autoMergeRequest: { mergeMethod: v.input?.mergeMethod, enabledAt: "2026-01-03T00:00:00Z" } }, DisablePullRequestAutoMerge: { autoMergeRequest: null },
      UpdatePullRequestBranch: { behindBy: 0 }, UpdatePullRequest: { ...(v.title && { title: v.title }), ...(v.body !== undefined && { body: v.body }) },
    }[name];
    if (p && change) { Object.assign(p, change); save(); }
    answer(200, { data: { [field]: { clientMutationId: null, pullRequest: p ? shown(p) : null } } });
  }
  if (name === "Many") {
    const data = {};
    for (const [, i, field] of query.matchAll(/a(\d+):repository\(owner:\$owner\d+,name:\$name\d+\)\{(\w+)/g)) {
      const repository = known(v[`owner${i}`], v[`name${i}`]);
      const all = state.pulls.filter((p) => p.repository === repository?.nameWithOwner);
      data[`a${i}`] = repository && { ...repository, pullRequests: { nodes: all.filter((p) => p.headRefName === v[`head${i}`]).map(shown) }, pullRequest: field === "pullRequest" ? all.filter((p) => p.number === v[`number${i}`]).map(shown)[0] ?? null : undefined };
    }
    answer(200, { data });
  }
  const repository = v.owner ? known(v.owner, v.name) : undefined;
  if (v.owner && !repository) answer(200, { data: { repository: null }, errors: [{ type: "NOT_FOUND", path: ["repository"], message: `Could not resolve to a Repository with the name '${v.owner}/${v.name}'.` }] });
  const all = repository ? state.pulls.filter((p) => p.repository === repository.nameWithOwner) : [];
  const pull = v.number ? all.find((p) => p.number === v.number) : undefined;
  const node = v.subjectId ? { id: v.subjectId, ...state.subjects[v.subjectId] } : v.repositoryId ? { ref: { target: { oid: state.pulls.find((p) => `refs/heads/${p.headRefName}` === v.ref)?.headRefOid } }, defaultBranchRef: { name: "main" } } : null;
  answer(200, { data: {
    viewer: { login: "stand-in", databaseId: 1 }, node,
    repository: repository && { ...repository, pullRequest: pull ? shown(pull) : null, pullRequests: { nodes: all.filter((p) => p.headRefName === v.head && (!v.states || v.states.includes(p.state))).map(shown) } },
  } });
}

const method = after("--method") ?? "GET";
const where = args[args.indexOf("--method") + 2];
const writes = method !== "GET";
note({ kind: "rest", name: `${method} ${where}`, variables: body, writes });
if (state.fail === `${method} ${where}`) answer(502, { message: "Bad gateway" });
if (method === "GET" && where === "user") answer(200, { id: 1, login: "stand-in" });
const [, owner, name, rest = ""] = where.match(/^repos\/([^/?]+)\/([^/?]+)\/?(.*)$/) ?? [];
const repository = owner && known(owner, name);
if (repository) {
  const id = `${owner}/${name}`;
  if (method === "GET" && rest === "") answer(200, { id: 10, full_name: id, default_branch: "main", html_url: `https://github.com/${id}`, permissions: { push: true } });
  if (method === "GET" && /^actions\/jobs\/\d+$/.test(rest)) answer(200, { id: Number(rest.slice(13)), run_id: 900 });
  if (method === "GET" && rest.startsWith("actions/runs/900/jobs")) answer(200, { total_count: 3, jobs: [{ id: 11, conclusion: "failure" }, { id: 12, conclusion: "failure" }, { id: 13, conclusion: "success" }] });
  if (method === "GET" && /^actions\/jobs\/\d+\/logs$/.test(rest)) answer(200, "one\ntwo\nthree\n");
  // `patch` of a pull request in the state is its whole diff.
  const patch = method === "GET" && args.includes("Accept: application/vnd.github.diff") && find(id, rest.match(/^pulls\/(\d+)$/)?.[1])?.patch;
  if (patch) answer(200, patch);
  if (method === "GET" && rest.startsWith("actions/runs?")) answer(200, { total_count: 0, workflow_runs: [] });
  if (method === "POST" && rest === "pulls") {
    const [from, head] = body.head.includes(":") ? body.head.split(":") : [owner, body.head];
    const number = Math.max(...state.pulls.map((p) => p.number)) + 1;
    const pull = { ...state.pulls[0], repository: id, id: `PR_${number}`, number, title: body.title, body: body.body, isDraft: body.draft === true, url: `https://github.com/${id}/pull/${number}`, state: "OPEN", baseRefName: body.base, headRefName: head, isCrossRepository: from !== owner, headRepository: { id: "R_1", name, nameWithOwner: `${from}/${name}`, viewerPermission: "WRITE" }, headRepositoryOwner: { __typename: "User", login: from } };
    state.pulls.push(pull);
    save();
    answer(201, { number, html_url: pull.url, title: pull.title, draft: pull.isDraft, state: "open", base: { ref: pull.baseRefName }, head: { ref: pull.headRefName } });
  }
  if (method === "POST" && /^pulls\/\d+\/(reviews|requested_reviewers)$/.test(rest)) answer(201, { id: 1 });
  if (method === "DELETE" && /^pulls\/\d+\/requested_reviewers$/.test(rest)) answer(200, { id: 1 });
  if ((method === "POST" || method === "DELETE") && /^issues\/\d+\/labels/.test(rest) && find(id, rest.split("/")[1])) answer(200, []);
  if (method === "POST" && /^actions\/(runs\/\d+\/rerun-failed-jobs|jobs\/\d+\/rerun)$/.test(rest)) answer(201, {});
}
note({ unknown: `${method} ${where}` });
answer(500, { message: "unknown to the stand-in" });
