// GitHub's API as far as the checks need it, answered from a file. It never opens a connection.
// Every request is written to a log, and one it does not know is refused and marked there, so that a
// check can fail on it. The folder holds `state.json` and `requests.ndjson`.
import fs from "node:fs";
import path from "node:path";

class Answer { constructor(status, value, more = {}) { this.status = status; this.headers = more; this.text = value === undefined ? "" : typeof value === "string" ? value : JSON.stringify(value); } }

export const headers = () => ({ "Content-Type": "application/json", "X-Ratelimit-Limit": "5000", "X-Ratelimit-Remaining": "4900", "X-Ratelimit-Reset": String(Math.floor(Date.now() / 1000) + 3000) });

const revisions = (p) => `${p.baseRefOid}...${p.headRefOid}`;

function validReviewLines(pull, { commit_id, comments = [] }) {
  if (!Array.isArray(comments)) return false;
  if (!comments.length) return true;
  if (commit_id !== pull.headRefOid || pull.patchFor !== revisions(pull) || typeof pull.patch !== "string") return false;
  // Both inline review fixtures add a single file with one line. Get its name from the actual patch.
  const file = pull.patch.match(/^--- \/dev\/null\n\+\+\+ b\/(.+)\n@@ -0,0 \+1 @@\n\+/m)?.[1];
  return file && comments.every((c) => c?.path === file && c.side === "RIGHT" && c.line === 1 && c.start_line === undefined && c.start_side === undefined);
}

/** Answers one request as `{status, text, headers}`. `where` is a path without its leading slash. */
export function respond(folder, method, where, body, accept = "") {
  try { answerOne(folder, method, where, body, accept); } catch (e) { if (e instanceof Answer) return e; throw e; }
}

function answerOne(folder, method, where, body, accept) {
  const file = path.join(folder, "state.json");
  const state = JSON.parse(fs.readFileSync(file, "utf8"));
  function save() {
    fs.writeFileSync(`${file}.${process.pid}`, JSON.stringify(state));
    fs.renameSync(`${file}.${process.pid}`, file);
  }
  const note = (entry) => fs.appendFileSync(path.join(folder, "requests.ndjson"), `${JSON.stringify(entry)}\n`);
  // Ends the request, wherever it stands.
  const answer = (status, value, more) => { throw new Answer(status, value, more); };
  const find = (repository, number) => state.pulls.find((p) => p.repository === repository && p.number === Number(number));
  const known = (owner, name) => (state.repositories[`${owner}/${name}`] ? { nameWithOwner: `${owner}/${name}`, ...state.repositories[`${owner}/${name}`] } : null);
  const totals = (nodes, key) => Object.entries(Object.groupBy(nodes, (n) => n[key] ?? n.status)).map(([state, all]) => ({ state, count: all.length }));
  const list = (nodes = []) => ({ totalCount: nodes.length, nodes, pageInfo: { hasNextPage: false, endCursor: null } });
  const counted = (commits) => ({ nodes: commits.nodes.map(({ commit: { statusCheckRollup: { state, contexts } } }) => ({ commit: { id: "CM_1", oid: "c".repeat(40), messageHeadline: "Work", committedDate: "2026-01-01T00:00:00Z", parents: { totalCount: 1 }, authors: list(), statusCheckRollup: { state, contexts: { ...contexts, checkRunCountsByState: totals(contexts.nodes, "conclusion"), statusContextCountsByState: [] } } } })) });
  /** The pull request under the names that all queries use together. */
  const shown = (p) => ({ __typename: "PullRequest", reactionGroups: [], latestReviews: list(), reviewDismissals: list(), ...p, commits: counted(p.commits), comments: list(p.comments), reviews: list(p.reviews), reviewThreads: list(p.reviewThreads), mergeQueueRemovals: { filteredCount: 0, nodes: [] }, repository: undefined, compare: undefined, baseRef: { refUpdateRule: null, compare: { behindBy: p.behindBy ?? 0 }, rules: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } }, headRef: p.headGone ? null : { id: `REF_${p.number}`, target: { oid: p.headRefOid } }, stack: null });

  const issues = (repository) => (state.issues ?? []).filter((i) => i.repository === repository);
  /** An issue under the names that all queries use together. */
  const issue = (i, r) => i && {
    __typename: "Issue", id: i.id, number: i.number, title: i.title, body: i.body, url: `https://github.com/${i.repository}/issues/${i.number}`, state: i.state, stateReason: i.stateReason ?? null,
    createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-02T00:00:00Z", closedAt: i.state === "CLOSED" ? "2026-01-02T00:00:00Z" : null, author: { __typename: "User", login: "ann", name: "Ann", avatarUrl: "https://example.com/ann" },
    assignees: list(i.assignees.map((login) => ({ login, name: null, avatarUrl: `https://example.com/${login}` }))), labels: list(i.labels.map((name) => ({ name, color: "ededed" }))),
    viewerCanUpdate: i.may !== false, viewerCanClose: i.may !== false, viewerCanReopen: i.may !== false, reactionGroups: groups(i.reactions),
    comments: { totalCount: i.comments.length, pageInfo: { hasPreviousPage: false, startCursor: null }, nodes: i.comments.map((c) => ({ id: c.id, author: { __typename: "User", login: "stand-in", avatarUrl: "https://example.com/s" }, body: c.body, createdAt: "2026-01-02T00:00:00Z", url: `https://github.com/${i.repository}/issues/${i.number}#${c.id}`, reactionGroups: groups(c.reactions) })) },
    closedByPullRequestsReferences: list(), timelineItems: { nodes: [] },
    ...(r.planningStatuses && { viewerCanSetStatus: i.may !== false, status: r.planningStatuses.nodes.find((x) => x.id === i.status) ?? null }),
  };
  const groups = (all = []) => all.map((content) => ({ content, viewerHasReacted: true, reactors: { totalCount: 1 }, named: { nodes: [{ __typename: "User", login: "stand-in" }] } }));

  if (where === "graphql") {
    const { query, variables: v } = body;
    const [, kind, name] = query.match(/^\s*(query|mutation)\s+(\w+)/) ?? [];
    const writes = kind === "mutation";
    note({ kind, name, variables: v, writes });
    if (state.fail === name) answer(502, { message: "Bad gateway" });
    if (writes) {
      const [, field] = query.match(/\)\s*\{\s*(?:\w+:)?(\w+)\(/) ?? [];
      const known = ["AddComment", "UpdatePullRequest", "UpdateIssueComment", "UpdateReviewComment", "AddPullRequestReviewThreadReply", "AddReviewThreadReply", "ResolveReviewThread", "UnresolveReviewThread", "SetIssueStatus", "AddReaction", "RemoveReaction", "SetFilesViewed", "RevertPullRequest", "MarkPullRequestReadyForReview", "ConvertPullRequestToDraft", "ClosePullRequest", "ReopenPullRequest", "UpdatePullRequestBranch", "EnqueuePullRequest", "DequeuePullRequest", "MergePullRequest", "EnablePullRequestAutoMerge", "DisablePullRequestAutoMerge", "DisableStackAutoMerge", "DeletePullRequestBranch"];
      if (!known.includes(name)) { note({ unknown: `mutation ${name}` }); answer(500, { message: "unknown to the stand-in" }); }
      if (name === "EnablePullRequestAutoMerge" && state.mergeable) answer(200, { data: { enablePullRequestAutoMerge: null }, errors: [{ type: "UNPROCESSABLE", path: ["enablePullRequestAutoMerge"], message: "Pull request Pull request is already mergeable" }] });
      const p = state.pulls.find((x) => x.id === (v.pullRequestId ?? v.input?.pullRequestId));
      const change = {
        MarkPullRequestReadyForReview: { isDraft: false }, ConvertPullRequestToDraft: { isDraft: true }, ClosePullRequest: { state: "CLOSED", closedAt: "2026-01-03T00:00:00Z" }, ReopenPullRequest: { state: "OPEN", closedAt: null },
        MergePullRequest: { state: "MERGED", mergedAt: "2026-01-04T00:00:00Z", closedAt: "2026-01-04T00:00:00Z" }, EnablePullRequestAutoMerge: { autoMergeRequest: { mergeMethod: v.input?.mergeMethod, enabledAt: "2026-01-03T00:00:00Z" } }, DisablePullRequestAutoMerge: { autoMergeRequest: null },
        UpdatePullRequestBranch: { behindBy: 0 }, UpdatePullRequest: { ...(v.title && { title: v.title }), ...(v.body !== undefined && { body: v.body }) },
      }[name];
      if (p && change) { Object.assign(p, change); save(); }
      if (name === "SetIssueStatus") { Object.assign(state.issues.find((i) => i.id === v.issueId), { status: v.statusId }); save(); }
      if (name === "AddReaction" || name === "RemoveReaction") {
        const subject = (state.issues ?? []).flatMap((i) => [i, ...i.comments]).find((x) => x.id === v.subjectId);
        if (subject) { subject.reactions = (subject.reactions ?? []).filter((c) => c !== v.content).concat(name === "AddReaction" ? [v.content] : []); save(); }
      }
      // GitHub refuses the whole order when a branch is not where the order says.
      if (name === "DeletePullRequestBranch") {
        const { heads } = state.branches[v.input.repositoryId];
        for (const u of v.input.refUpdates) if (heads[u.name] !== u.beforeOid) answer(200, { data: { updateRefs: null }, errors: [{ type: "UNPROCESSABLE", path: ["updateRefs"], message: "The branch moved." }] });
        for (const u of v.input.refUpdates) delete heads[u.name];
        save();
        answer(200, { data: { updateRefs: { clientMutationId: null } } });
      }
      if (name === "RevertPullRequest") answer(200, { data: { revertPullRequest: { revertPullRequest: { id: "PR_reverting" } } } });
      answer(200, { data: { [field]: { clientMutationId: null, reaction: { content: v.content }, pullRequest: p ? shown(p) : null } } });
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
    // The official server's way to ask the same of several at once.
    const same = [...query.matchAll(/_(\d+)_repository:/g)].map(([, i]) => i);
    if (same.length) answer(200, { data: Object.fromEntries(same.map((i) => {
      const repository = known(v[`_${i}_owner`], v[`_${i}_name`]);
      const p = find(repository?.nameWithOwner, v[`_${i}_number`]);
      return [`_${i}_repository`, repository && { ...repository, pullRequest: p ? shown(p) : null }];
    })) });
    const repository = v.owner ? known(v.owner, v.name) : undefined;
    if (v.owner && !repository) answer(200, { data: { repository: null }, errors: [{ type: "NOT_FOUND", path: ["repository"], message: `Could not resolve to a Repository with the name '${v.owner}/${v.name}'.` }] });
    const all = repository ? state.pulls.filter((p) => p.repository === repository.nameWithOwner) : [];
    const pull = v.number ? all.find((p) => p.number === v.number) : undefined;
    const found = v.number && repository ? issue(issues(repository.nameWithOwner).find((i) => i.number === v.number), repository) : undefined;
    // Some accounts may not ask for the statuses that a repository gave its issues.
    if (/Status/.test(name) && repository && /planningStatuses/.test(query)) {
      if (state.statusesRefused) answer(200, { data: { repository: null }, errors: [{ type: "undefinedField", path: ["query"], message: "Field 'planningStatuses' doesn't exist on type 'Repository'" }] });
      repository.planningStatuses ??= { nodes: [] };
      if (found) { found.status ??= null; found.viewerCanSetStatus ??= true; }
    }
    if (/^Issue/.test(name) && v.number && !found) answer(200, { data: { viewer: { login: "stand-in" }, repository: { ...repository, issue: null } }, errors: [{ type: "NOT_FOUND", path: ["repository", "issue"], message: `Could not resolve to an Issue with the number of ${v.number}.` }] });
    const owner = v.commentId && (state.issues ?? []).find((i) => i.comments.some((c) => c.id === v.commentId));
    const node = v.commentId ? (owner ? { __typename: "IssueComment", issue: { id: owner.id } } : null) : v.subjectId ? { id: v.subjectId, ...state.subjects[v.subjectId] } : v.repositoryId && state.branches[v.repositoryId] ? { __typename: "Repository", ref: state.branches[v.repositoryId].heads[v.ref] ? { target: { __typename: "Commit", oid: state.branches[v.repositoryId].heads[v.ref] } } : null, defaultBranchRef: state.branches[v.repositoryId].usual && { name: state.branches[v.repositoryId].usual } } : null;
    answer(200, { data: {
      viewer: { login: "stand-in", databaseId: 1 }, node,
      repository: repository && { ...repository, ref: { refUpdateRule: null, rules: { nodes: state.rules ?? [], pageInfo: { hasNextPage: false, endCursor: null } } }, issue: found, issueTemplates: repository.issueTemplates ?? [], templateDirectory: repository.templateDirectory ?? null, pullRequest: pull ? shown(pull) : null, pullRequests: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: all.filter((p) => p.headRefName === v.head && (!v.states || v.states.includes(p.state))).map(shown) } },
    } });
  }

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
    // A verified diff reads the two commits by number, then compares them by exact SHA.
    // Older clients request the patch itself by number.
    if (method === "GET") {
      const diff = accept.includes("application/vnd.github.diff");
      const number = rest.match(/^pulls\/(\d+)$/)?.[1];
      const pair = diff && rest.match(/^compare\/([a-f0-9]{7,64}\.\.\.[a-f0-9]{7,64})$/i)?.[1];
      if (number || pair) {
        const pull = number ? find(id, number) : state.pulls.find((p) => p.repository === id && revisions(p) === pair);
        if (!pull) answer(404, { message: "Not Found" });
        if (!diff) answer(200, { base: { ref: pull.baseRefName, sha: pull.baseRefOid }, head: { ref: pull.headRefName, sha: pull.headRefOid }, changed_files: pull.changedFiles });
        if (typeof pull.patch !== "string" || (pull.patchFor !== undefined && pull.patchFor !== revisions(pull))) answer(404, { message: "No patch for these revisions" });
        answer(200, pull.patch);
      }
    }
    if (method === "GET" && /^stacks(\/\d+$|\?pull_request=)/.test(rest)) {
      const [, by, number] = rest.match(/^stacks(\/|\?pull_request=)(\d+)/);
      const one = (state.stacks ?? []).find((x) => x.repository === id && (by === "/" ? x.number === Number(number) : x.pulls.includes(Number(number))));
      const layer = (p) => ({ number: p.number, title: p.title, draft: p.isDraft, state: p.state === "OPEN" ? "open" : "closed", merged_at: p.mergedAt, head: { ref: p.headRefName, sha: p.headRefOid } });
      const whole = one && { id: 70 + one.number, number: one.number, url: `https://api.github.com/repos/${id}/stacks/${one.number}`, html_url: `https://github.com/${id}/stacks/${one.number}`, base: { ref: one.base }, pull_requests: one.pulls.map((n) => layer(find(id, n))) };
      if (by !== "/") answer(200, whole ? [whole] : []);
      answer(whole ? 200 : 404, whole ?? { message: "Not Found" });
    }
    // `merges` in the state is how a merge goes on: the answer to the order, and then to each question.
    if (/^pulls\/\d+\/merge-async(\/|$)/.test(rest) && (method === "PUT" || method === "GET")) {
      const status = state.merges.shift();
      save();
      answer(method === "PUT" ? 202 : 200, { status, details: { uuid: "a/b", message: `It is ${status}.` } });
    }
    const [, reported, page] = (method === "GET" && rest.match(/^pulls\/(\d+)\/artifacts\?per_page=5&page=(\d+)/)) || [];
    if (reported) {
      const sha = new URLSearchParams(rest.split("?")[1]).get("commit_oid");
      const all = (state.artifacts ?? []).filter((a) => a.pull === Number(reported) && (!sha || a.commit_oid === sha)).map(({ pull, ...a }) => a);
      answer(200, all.slice(5 * (page - 1), 5 * page), all.length > 5 * page ? { Link: `<https://api.github.com/x?page=${Number(page) + 1}>; rel="next"` } : {});
    }
    if (method === "GET" && rest.startsWith("actions/runs?")) {
      const ask = new URLSearchParams(rest.slice(13));
      const runs = (state.runs ?? []).filter((r) => r.repository === id && r.head_sha === ask.get("head_sha") && (!ask.get("branch") || r.head_branch === ask.get("branch")) && (!ask.get("status") || [r.status, r.conclusion].includes(ask.get("status"))));
      answer(200, { total_count: runs.length, workflow_runs: ask.get("page") > 1 ? [] : runs });
    }
    if (method === "POST" && /^actions\/runs\/\d+\/approve$/.test(rest)) {
      state.runs = state.runs.filter((r) => r.id !== Number(rest.split("/")[2]));
      // What somebody else does in the meantime.
      if (state.meanwhile) { Object.assign(state.pulls.find((p) => p.number === state.meanwhile.number), state.meanwhile); delete state.meanwhile; }
      save();
      answer(201, {});
    }
    if (method === "POST" && rest === "pulls") {
      const [from, head] = body.head.includes(":") ? body.head.split(":") : [owner, body.head];
      const number = Math.max(...state.pulls.map((p) => p.number)) + 1;
      const pull = { ...state.pulls[0], repository: id, id: `PR_${number}`, number, title: body.title, body: body.body, isDraft: body.draft === true, url: `https://github.com/${id}/pull/${number}`, state: "OPEN", baseRefName: body.base, headRefName: head, isCrossRepository: from !== owner, headRepository: { id: "R_1", name, nameWithOwner: `${from}/${name}`, viewerPermission: "WRITE" }, headRepositoryOwner: { __typename: "User", login: from } };
      state.pulls.push(pull);
      save();
      answer(201, { number, html_url: pull.url, title: pull.title, draft: pull.isDraft, state: "open", base: { ref: pull.baseRefName }, head: { ref: pull.headRefName } });
    }
    if (method === "POST" && /^pulls\/\d+\/reviews$/.test(rest)) {
      const pull = find(id, rest.split("/")[1]);
      if (!pull) answer(404, { message: "Not Found" });
      if (!validReviewLines(pull, body ?? {})) answer(422, { message: "The comment is not on the current diff." });
      answer(201, { id: 1 });
    }
    if (method === "POST" && /^pulls\/\d+\/requested_reviewers$/.test(rest)) answer(201, { id: 1 });
    if (method === "DELETE" && /^pulls\/\d+\/requested_reviewers$/.test(rest)) answer(200, { id: 1 });
    if ((method === "POST" || method === "DELETE") && /^issues\/\d+\/labels/.test(rest) && find(id, rest.split("/")[1])) answer(200, []);
    const said = (i) => ({ number: i.number, html_url: `https://github.com/${id}/issues/${i.number}`, state: i.state.toLowerCase(), labels: i.labels.map((name) => ({ name })), assignees: i.assignees.map((login) => ({ login })) });
    // Without triage access GitHub leaves labels and assignees out, and says all is well.
    const allowed = ["ADMIN", "MAINTAIN", "WRITE", "TRIAGE"].includes(repository.viewerPermission);
    if (method === "POST" && rest === "issues") {
      const number = Math.max(0, ...(state.issues ?? []).map((i) => i.number)) + 1;
      const made = { repository: id, id: `I_${number}`, number, title: body.title, body: body.body, state: "OPEN", stateReason: null, labels: allowed ? body.labels : [], assignees: allowed ? body.assignees : [], comments: [] };
      state.issues.push(made);
      save();
      answer(201, said(made));
    }
    const [, which, more] = rest.match(/^issues\/(\d+)(\/comments)?$/) ?? [];
    const one = which && issues(id).find((i) => i.number === Number(which));
    if (one && method === "POST" && more) { one.comments.push({ id: `IC_${one.number}_${one.comments.length + 1}`, body: body.body }); save(); answer(201, { id: 1 }); }
    if (one && method === "PATCH" && !more) {
      if (body.state && body.state.toUpperCase() !== one.state) Object.assign(one, { state: body.state.toUpperCase(), stateReason: body.state === "open" ? "REOPENED" : (body.state_reason ?? "completed").toUpperCase() });
      for (const key of ["title", "body"]) if (key in body) one[key] = body[key];
      if (allowed) for (const key of ["labels", "assignees"]) if (key in body) one[key] = [...new Set(body[key].map((name) => (key === "labels" ? name : name.toLowerCase())))];
      save();
      answer(200, said(one));
    }
    if (method === "POST" && /^actions\/(runs\/\d+\/rerun-failed-jobs|jobs\/\d+\/rerun)$/.test(rest)) answer(201, {});
  }
  note({ unknown: `${method} ${where}` });
  answer(500, { message: "unknown to the stand-in" });
}
