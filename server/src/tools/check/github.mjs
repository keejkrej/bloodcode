// A GitHub for checks, in the memory of this process and only on a Unix socket. It answers whatever
// GraphQL document it gets from the objects below, a few REST paths, and keeps every request. A path
// or field it does not know is noted in `unknown`, so that a check can fail on it.
import http from "node:http";

/** Reads a GraphQL document into its operation and fragments. */
function parse(text) {
  const tokens = text.match(/\.\.\.|"(?:[^"\\]|\\.)*"|[$@]?[A-Za-z_]\w*|-?\d+(?:\.\d+)?|[{}()[\]:!=|&]/g) ?? [];
  let at = 0;
  const next = () => tokens[at++];
  const take = (token) => (tokens[at] === token ? (at++, true) : false);
  const value = () => {
    const t = next();
    if (t === "[") { const out = []; while (!take("]")) out.push(value()); return (v) => out.map((x) => x(v)); }
    if (t === "{") { const out = []; while (!take("}")) { const key = next(); next(); out.push([key, value()]); } return (v) => Object.fromEntries(out.map(([k, x]) => [k, x(v)])); }
    if (t[0] === "$") return (v) => v[t.slice(1)];
    const plain = t[0] === '"' || /^-?\d/.test(t) ? JSON.parse(t) : { true: true, false: false, null: null }[t] ?? t;
    return () => plain;
  };
  const args = () => { const out = []; if (take("(")) while (!take(")")) { const key = next(); next(); out.push([key, value()]); } return (v) => Object.fromEntries(out.map(([k, x]) => [k, x(v)])); };
  const directives = () => { const out = []; while (tokens[at]?.[0] === "@") { const name = next(); const given = args(); out.push((v) => given(v).if === (name === "@include")); } return (v) => out.every((d) => d(v)); };
  const selection = () => {
    const out = [];
    next();
    while (!take("}")) {
      if (take("...")) {
        if (tokens[at] !== "on" && tokens[at] !== "{" && tokens[at][0] !== "@") { const spread = next(); out.push({ spread, when: directives() }); continue; }
        const on = take("on") ? next() : undefined;
        const when = directives();
        out.push({ on, when, inner: selection() });
        continue;
      }
      let name = next(), alias = name;
      if (take(":")) name = next();
      const given = args(), when = directives();
      out.push({ name, alias, args: given, when, inner: tokens[at] === "{" ? selection() : undefined });
    }
    return out;
  };
  const doc = { fragments: {} };
  while (at < tokens.length) {
    const kind = next(), name = next();
    if (kind === "fragment") { next(); const on = next(); directives(); doc.fragments[name] = { on, inner: selection() }; continue; }
    if (take("(")) for (let depth = 1; depth; ) { const t = next(); depth += t === "(" ? 1 : t === ")" ? -1 : 0; }
    Object.assign(doc, { kind, name, inner: selection() });
  }
  return doc;
}

const WHEN = "2026-01-02T00:00:00Z";
export const person = (login) => ({ __typename: "User", id: `U_${login}`, databaseId: login.length, login, avatarUrl: `https://example.com/${login}`, name: null });
const page = (nodes) => ({ totalCount: nodes.length, filteredCount: 0, pageInfo: { hasNextPage: false, hasPreviousPage: false, endCursor: null, startCursor: null }, nodes });

export function pull(number, { head, base, ...more }) {
  const url = `https://github.com/acme/app/pull/${number}`;
  const comment = (id, login, body, extra) => ({ __typename: "IssueComment", id, databaseId: Number(id.replace(/\D/g, "")), author: person(login), body, createdAt: WHEN, updatedAt: WHEN, lastEditedAt: null, url: `${url}#${id}`, isMinimized: false, viewerCanUpdate: false, viewerDidAuthor: false, reactionGroups: [], ...extra });
  const talk = (id, isResolved, bodies) => ({
    __typename: "PullRequestReviewThread", id, path: "a.txt", line: 2, originalLine: 2, startLine: null, originalStartLine: null, diffSide: "RIGHT", startDiffSide: null, isResolved, isOutdated: false, subjectType: "LINE", viewerCanResolve: true, viewerCanUnresolve: true, viewerCanReply: true, resolvedBy: null,
    comments: page(bodies.map((body, i) => comment(`${id}${i}`, i ? "bob" : "ann", body, { __typename: "PullRequestReviewComment", diffHunk: "@@ -1 +1,2 @@\n a\n+five", path: "a.txt", replyTo: null, pullRequestReview: { id: "PRR_1", databaseId: 1, url: `${url}#PRR_1` } }))),
  });
  const checks = [["unit", 11, "FAILURE"], ["lint", 12, "FAILURE"], ["build", 13, "SUCCESS"], ["docs", 14, "SKIPPED"]].map(([name, job, conclusion]) => ({
    __typename: "CheckRun", id: `C_${job}`, databaseId: job, name, status: "COMPLETED", conclusion, startedAt: WHEN, completedAt: WHEN, title: null, summary: null, detailsUrl: `https://github.com/acme/app/actions/runs/900/job/${job}`, isRequired: false, pendingDeploymentRequest: null, checkSuite: { id: "CS_1", app: { slug: "github-actions", name: "GitHub Actions", databaseId: 15368 }, workflowRun: { id: "WR_1", databaseId: 900, runNumber: 1, url: "https://github.com/acme/app/actions/runs/900", event: "push", workflow: { id: "W_1", name: "CI" } } },
  }));
  const commit = { __typename: "Commit", id: `C_${head}`, parents: { ...page([{ oid: base }]) }, oid: head, messageHeadline: "Work on five", messageBody: "", committedDate: WHEN, authoredDate: WHEN, additions: 1, deletions: 0, changedFilesIfAvailable: 1, authors: page([{ name: "T", email: "t@example.com", avatarUrl: "https://example.com/t", user: person("someone") }]), statusCheckRollup: { state: "FAILURE", contexts: { ...page(checks), checkRunCount: 4, statusContextCount: 0, checkRunCountsByState: [], statusContextCountsByState: [] } } };
  const p = {
    __typename: "PullRequest", id: `PR_${number}`, databaseId: number, number, title: `Pull ${number}`, body: `Body ${number}`, url, state: "OPEN", isDraft: false, baseRefName: "main", baseRefOid: base, headRefName: "fix-five", headRefOid: head, createdAt: "2026-01-01T00:00:00Z", updatedAt: WHEN, mergedAt: null, closedAt: null, lastEditedAt: null,
    isCrossRepository: false, headRepositoryOwner: { __typename: "User", login: "acme" }, additions: 1, deletions: 0, changedFiles: 1, mergeStateStatus: "CLEAN", mergeable: "MERGEABLE", viewerCanUpdate: true, viewerCanUpdateBranch: true, viewerCanEnableAutoMerge: true, viewerCanDisableAutoMerge: false, viewerDidAuthor: false, viewerMergeBodyText: "", viewerMergeHeadlineText: "",
    author: person("someone"), authorAssociation: "MEMBER", autoMergeRequest: null, isInMergeQueue: false, isMergeQueueEnabled: false, mergeQueueEntry: null, reviewDecision: "REVIEW_REQUIRED", maintainerCanModify: true, locked: false, stack: null, stackEntry: null, reactionGroups: [], mergedBy: null, mergeCommit: null, milestone: null,
    comments: page([comment("IC_1", "ann", "Looks *fine*"), comment("IC_2", "bob", "Second")]), reviewThreads: page([talk("RT_1", false, ["Why five?", "Because"]), talk("RT_2", true, ["Done"])]), commits: page([{ commit }]), files: page([{ path: "a.txt", additions: 1, deletions: 0, changeType: "MODIFIED", viewerViewedState: "UNVIEWED" }]),
    statusCheckRollup: commit.statusCheckRollup,
    baseRef: { id: "REF_0", name: "main", refUpdateRule: null, compare: { behindBy: 2, aheadBy: 0, status: "BEHIND" }, rules: page([]), branchProtectionRule: null, target: { oid: base } }, headRef: { id: "REF_1", name: "fix-five", refUpdateRule: null, target: { __typename: "Commit", oid: head }, compare: { behindBy: 0, aheadBy: 1 } },
    ...Object.fromEntries(["labels", "assignees", "closingIssuesReferences", "reviewRequests", "latestReviews", "latestOpinionatedReviews", "reviews", "timelineItems", "suggestedReviewerActors", "participants"].map((k) => [k, page([])])), suggestedReviewers: [],
    ...more,
  };
  return p;
}

export function issue(number, more = {}) {
  const url = `https://github.com/acme/app/issues/${number}`;
  return {
    __typename: "Issue", id: `I_${number}`, databaseId: number, number, title: `Issue ${number}`, body: `About ${number}`, url, state: "OPEN", stateReason: null, createdAt: "2026-01-01T00:00:00Z", updatedAt: WHEN, closedAt: null, author: person("ann"), viewerCanUpdate: true, viewerCanClose: true, viewerCanReopen: true, viewerDidAuthor: false, viewerCanSetStatus: false, status: null, reactionGroups: [], locked: false, isPinned: false,
    assignees: page([person("bob")]), labels: page([{ name: "bug", color: "ff0000", description: null }]), comments: page([{ __typename: "IssueComment", id: "IC_9", author: person("bob"), body: "Me too", createdAt: WHEN, updatedAt: WHEN, url: `${url}#c`, reactionGroups: [], viewerCanUpdate: false, isMinimized: false }]),
    closedByPullRequestsReferences: page([{ __typename: "PullRequest", number: 5, title: "Pull 5", url: "https://github.com/acme/app/pull/5", state: "OPEN", isDraft: false, repository: { nameWithOwner: "acme/app" } }]), timelineItems: page([]), ...more,
  };
}

/** Listens on `socket`. `state` can be changed while it runs; `fail` names one request to refuse. */
export function startGitHub(socket, state) {
  const requests = [], unknown = new Set();
  const repository = (p) => ({
    __typename: "Repository", id: "R_1", databaseId: 10, name: "app", nameWithOwner: "acme/app", owner: { __typename: "Organization", login: "acme" }, url: "https://github.com/acme/app", isPrivate: false, isArchived: false, isFork: false, parent: null, viewerPermission: "WRITE", viewerDefaultMergeMethod: "MERGE", autoMergeAllowed: true, mergeCommitAllowed: true, squashMergeAllowed: true, rebaseMergeAllowed: false, deleteBranchOnMerge: false,
    defaultBranchRef: { name: "main" }, ref: () => ({ ...state.pulls[0].baseRef, requiresLinearHistory: false }), assignableUsers: () => page([person("ann"), person("bob")]), mentionableUsers: () => page([person("ann")]), labels: () => page([{ name: "bug", color: "ff0000", description: null }]),
    issue: ({ number }) => state.issues?.find((x) => x.number === number) ?? null, planningStatuses: () => page([]),
    pullRequest: ({ number }) => state.pulls.find((x) => x.number === number) ?? null,
    pullRequests: ({ states, headRefName }) => page(state.pulls.filter((x) => (!states || states.includes(x.state)) && (!headRefName || x.headRefName === headRefName)).map(linked)),
    ...p,
  });
  const linked = (p) => p && { ...p, repository: repository({}), headRepository: repository(), baseRepository: repository() };
  const byId = (id) => {
    for (const p of state.pulls) {
      if (p.id === id) return linked(p);
      const found = [...p.comments.nodes, ...p.reviewThreads.nodes].find((x) => x.id === id);
      if (found) return { ...found, pullRequest: { id: p.id }, issue: null };
    }
    return id === "R_1" ? repository() : null;
  };
  const search = ({ query }) => {
    const wanted = /is:(open|merged|closed)/.exec(query)?.[1]?.toUpperCase();
    const words = query.replace(/\S+:\S+/g, "").trim().toLowerCase();
    if (/is:issue/.test(query)) return page((state.issues ?? []).filter((p) => (!wanted || p.state === wanted) && p.title.toLowerCase().includes(words.replaceAll('"', ""))));
    return page(state.pulls.filter((p) => (!wanted || p.state === wanted || (wanted === "CLOSED" && p.state === "MERGED")) && p.title.toLowerCase().includes(words.replaceAll('"', ""))).map(linked));
  };
  const changes = {
    MarkPullRequestReadyForReview: { isDraft: false }, ConvertPullRequestToDraft: { isDraft: true }, ClosePullRequest: { state: "CLOSED", closedAt: WHEN }, ReopenPullRequest: { state: "OPEN", closedAt: null }, MergePullRequest: { state: "MERGED", mergedAt: WHEN, closedAt: WHEN },
    EnablePullRequestAutoMerge: { autoMergeRequest: { mergeMethod: "SQUASH", enabledAt: WHEN, enabledBy: person("stand-in") } }, DisablePullRequestAutoMerge: { autoMergeRequest: null }, UpdatePullRequest: {}, AddComment: {}, AddReviewThreadReply: {}, ResolveReviewThread: {}, UnresolveReviewThread: {},
  };
  const root = {
    viewer: person("stand-in"), search, node: ({ id }) => byId(id), nodes: ({ ids }) => ids.map(byId), rateLimit: { cost: 1, limit: 5000, remaining: 4900, resetAt: "2099-01-01T00:00:00Z" },
    repository: ({ owner, name }) => (`${owner}/${name}`.toLowerCase() === "acme/app" ? repository() : null),
  };
  const run = (doc, inner, source, v) => {
    const out = {};
    for (const s of inner) {
      if (!s.when(v)) continue;
      if (!s.name) {
        const part = s.spread ? doc.fragments[s.spread] : s;
        const concrete = ["PullRequest", "Issue", "User", "Bot", "Team", "Mannequin", "Organization", "EnterpriseUserAccount", "CheckRun", "StatusContext", "Commit", "IssueComment", "PullRequestReview", "PullRequestReviewComment", "PullRequestReviewThread", "Repository"];
        if (!part.on || !source.__typename || source.__typename === part.on || !concrete.includes(part.on)) for (const [k, x] of Object.entries(run(doc, part.inner, source, v))) out[k] = x && typeof x === "object" && !Array.isArray(x) && out[k] ? { ...out[k], ...x } : x;
        continue;
      }
      let x = source[s.name];
      if (typeof x === "function") x = x(s.args(v));
      if (x === undefined) { unknown.add(`${doc.name}: ${source.__typename ?? "?"}.${s.name}`); x = null; }
      if (s.name === "pullRequest" && x) x = linked(x);
      if (s.inner && x) x = Array.isArray(x) ? x.map((y) => y && run(doc, s.inner, y, v)) : run(doc, s.inner, x, v);
      out[s.alias] = x && typeof x === "object" && !Array.isArray(x) && out[s.alias] ? { ...out[s.alias], ...x } : x;
    }
    return out;
  };
  const graphql = ({ query, variables: v = {} }) => {
    const doc = parse(query);
    const writes = doc.kind === "mutation";
    requests.push({ name: doc.name, variables: v, writes });
    if (state.fail === doc.name) return [502, { message: "Bad gateway" }];
    if (!writes) {
      const data = run(doc, doc.inner, root, v);
      return [200, { data, ...(data.repository === null && { errors: [{ type: "NOT_FOUND", path: ["repository"], message: `Could not resolve to a Repository with the name '${v.owner}/${v.name}'.` }] }) }];
    }
    if (!changes[doc.name]) { unknown.add(`mutation ${doc.name}`); return [500, { message: "unknown to the stand-in" }]; }
    const id = v.pullRequestId ?? v.subjectId ?? v.input?.pullRequestId;
    const p = state.pulls.find((x) => x.id === id);
    if (p) Object.assign(p, changes[doc.name], doc.name === "UpdatePullRequest" && Object.fromEntries(["title", "body"].filter((k) => v[k] !== undefined && v[k] !== null).map((k) => [k, v[k]])));
    const thread = state.pulls.flatMap((x) => x.reviewThreads.nodes).find((x) => x.id === v.threadId);
    if (thread && doc.name.endsWith("solveReviewThread")) thread.isResolved = doc.name.startsWith("Resolve");
    const done = { clientMutationId: null, pullRequest: p ?? null, thread, comment: { id: "NEW" }, commentEdge: { node: { id: "NEW" } } };
    return [200, { data: run(doc, doc.inner, Object.fromEntries(doc.inner.map((s) => [s.name, done])), v) }];
  };
  const rest = (method, where, body, accept) => {
    requests.push({ name: `${method} ${where}`, variables: body, writes: method !== "GET" });
    if (state.fail === `${method} ${where}`) return [502, { message: "Bad gateway" }];
    if (`${method} ${where}` === "GET user") return [200, { id: 1, login: "stand-in" }];
    const part = where.replace(/^repos\/acme\/app\/?/i, "");
    const [, number] = part.match(/^(?:pulls|issues)\/(\d+)/) ?? [];
    const p = state.pulls.find((x) => x.number === Number(number));
    const shown = (x) => ({ id: x.databaseId, node_id: x.id, number: x.number, html_url: x.url, title: x.title, body: x.body, draft: x.isDraft, state: x.state === "OPEN" ? "open" : "closed", changed_files: 1, additions: 1, deletions: 0, base: { ref: x.baseRefName, sha: x.baseRefOid }, head: { ref: x.headRefName, sha: x.headRefOid } });
    if (part !== where) {
      if (method === "GET" && part === "") return [200, { id: 10, node_id: "R_1", full_name: "acme/app", default_branch: "main", html_url: "https://github.com/acme/app", permissions: { push: true } }];
      if (method === "GET" && p && /^pulls\/\d+$/.test(part)) return [200, accept.includes("diff") ? state.patch : shown(p)];
      if (method === "GET" && accept.includes("diff") && state.pulls.some((x) => part === `compare/${x.baseRefOid}...${x.headRefOid}`)) return [200, state.patch];
      if (method === "GET" && p && part.startsWith(`pulls/${number}/files`)) return [200, /[?&]page=([2-9])/.test(part) ? [] : [{ sha: "1", filename: "a.txt", status: "modified", additions: 1, deletions: 0, changes: 1, patch: state.patch.slice(state.patch.indexOf("@@")).trimEnd() }]];
      if (method === "GET" && /^actions\/jobs\/\d+$/.test(part)) return [200, { id: Number(part.slice(13)), run_id: 900, status: "completed", conclusion: "failure" }];
      if (method === "GET" && /^actions\/jobs\/\d+\/logs$/.test(part)) return [200, "2026-01-02T00:00:00.0000000Z one\n2026-01-02T00:00:01.0000000Z two\n2026-01-02T00:00:02.0000000Z three\n"];
      if (method === "GET" && part.startsWith("actions/runs/900/jobs")) return [200, { total_count: 3, jobs: [["unit", 11, "failure"], ["lint", 12, "failure"], ["build", 13, "success"]].map(([name, id, conclusion]) => ({ id, name, conclusion, status: "completed", run_id: 900 })) }];
      if (method === "GET" && part.startsWith("actions/runs?")) return [200, { total_count: 0, workflow_runs: [] }];
      if (method === "GET" && part.startsWith("stacks")) return [404, { message: "Not Found" }]; // a host without stacks
      if (method === "POST" && part === "pulls") {
        if (body.head === body.base) return [422, { message: "Validation Failed", errors: [{ message: `No commits between ${body.base} and ${body.head}` }] }];
        const made = pull(Math.max(...state.pulls.map((x) => x.number)) + 1, { head: state.branches?.(body.head) ?? state.pulls[0].headRefOid, base: state.pulls[0].baseRefOid, title: body.title, body: body.body, isDraft: body.draft === true, headRefName: body.head, baseRefName: body.base });
        state.pulls.push(made);
        return [201, shown(made)];
      }
      if (method === "POST" && p && /\/(reviews|requested_reviewers)$/.test(part)) return [201, { id: 1, ...shown(p) }];
      if (method === "POST" && p && part.endsWith("/labels")) return [200, body.labels.map((name) => ({ name }))];
      if (method === "DELETE" && p && /\/labels\/|requested_reviewers$/.test(part)) return [200, []];
      if (method === "POST" && /^actions\/(runs\/\d+\/rerun-failed-jobs|jobs\/\d+\/rerun)$/.test(part)) return [201, {}];
    }
    unknown.add(`${method} ${where}`);
    return [404, { message: "Not Found" }];
  };
  const server = http.createServer((req, res) => {
    const parts = [];
    req.on("data", (part) => parts.push(part));
    req.on("end", () => {
      const text = Buffer.concat(parts).toString();
      let said;
      try {
        const body = text ? JSON.parse(text) : undefined;
        const where = req.url.replace(/^\//, "");
        said = where === "graphql" ? graphql(body) : rest(req.method, where, body, String(req.headers.accept ?? ""));
      } catch (error) { unknown.add(error.stack); said = [500, { message: "the stand-in failed" }]; }
      res.writeHead(said[0], { "content-type": typeof said[1] === "string" ? "text/plain" : "application/json", "x-ratelimit-limit": "5000", "x-ratelimit-remaining": "4900", "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + 3000) });
      res.end(typeof said[1] === "string" ? said[1] : JSON.stringify(said[1]));
    });
  });
  server.listen(socket);
  server.unref();
  return { state, requests, unknown, sent: () => requests.filter((r) => r.writes).map((r) => [r.name, r.variables]) };
}
