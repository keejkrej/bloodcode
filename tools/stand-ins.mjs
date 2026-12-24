// A place where a server meets stand-ins instead of `gh`, `codex`, `claude` and GitHub's repositories.
//
// No real account can be reached, even if a stand-in were missing. The server's home, its search
// path and its sign-in for `gh` are made up, and its way to the network leads nowhere.
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { headers, respond } from "./stand-in-api.mjs";

export function standIns(root) {
  const here = import.meta.dirname;
  const at = (...parts) => path.join(root, ...parts);
  for (const folder of ["bin", "user", "state", "gh-config", "tmp"]) fs.mkdirSync(at(folder));
  for (const [name, script] of [["gh", "stand-in-gh.mjs"], ["codex", "stand-in-codex.mjs"], ["claude", "stand-in-claude.mjs"]]) fs.writeFileSync(at("bin", name), `#!/bin/sh\nexec '${process.execPath}' '${path.join(here, script)}' "$@"\n`, { mode: 0o755 });
  const PATH = `${at("bin")}:/usr/bin:/bin:/usr/sbin:/sbin`;
  // A login shell would otherwise put this machine's own programs first.
  fs.writeFileSync(at("user", ".profile"), `PATH='${PATH}'\nexport PATH\n`);
  fs.writeFileSync(at("user", ".gitconfig"), `[user]\n\tname = T\n\temail = t@example.com\n[init]\n\tdefaultBranch = main\n${["acme", "guest"].map((o) => `[url "file://${at(o)}.git"]\n\tinsteadOf = https://github.com/${o}/app.git\n\tinsteadOf = https://github.com/${o}/app\n`).join("")}`);
  const extra = {
    PATH, HOME: at("user"), SHELL: "/bin/sh", TMPDIR: at("tmp"), CODEX_HOME: at("user", ".codex"), CLAUDE_CONFIG_DIR: at("user", ".claude"), T3_STAND_IN_GH: at("state"),
    GH_CONFIG_DIR: at("gh-config"), GH_TOKEN: "stand-in", GITHUB_TOKEN: "stand-in", HTTPS_PROXY: "http://127.0.0.1:1", HTTP_PROXY: "http://127.0.0.1:1", https_proxy: "http://127.0.0.1:1", http_proxy: "http://127.0.0.1:1", GIT_SSH_COMMAND: "/usr/bin/false",
  };
  const requests = () => fs.existsSync(at("state", "requests.ndjson")) ? fs.readFileSync(at("state", "requests.ndjson"), "utf8").trim().split("\n").map((line) => JSON.parse(line)) : [];
  const stateFile = at("state", "state.json");
  const change = (edit) => { const state = JSON.parse(fs.readFileSync(stateFile, "utf8")); edit(state); fs.writeFileSync(stateFile, JSON.stringify(state)); };
  /** Serves the stand-in on a socket, where `gh` sends the official server. Without it that server has no valid sign-in. */
  const serve = async () => {
    extra.T3_STAND_IN_SOCKET = at("api.sock");
    const server = http.createServer((q, r) => {
      let body = "";
      q.on("data", (d) => (body += d));
      q.on("end", () => {
        const { status, text, headers: more } = respond(at("state"), q.method, q.url.slice(1), body ? JSON.parse(body) : undefined, q.headers.accept);
        r.writeHead(status, { ...headers(), ...more }).end(text);
      });
    });
    await new Promise((done) => server.listen(extra.T3_STAND_IN_SOCKET, done));
    return server;
  };
  return { at, extra, PATH, requests, stateFile, change, serve };
}

/** Checks of a pull request, each as [name, job, conclusion], or without a conclusion while it runs. */
export const rollup = (checks) => ({ nodes: [{ commit: { statusCheckRollup: { state: "FAILURE", contexts: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: checks.map(([name, job, conclusion]) => ({ __typename: "CheckRun", id: `C_${job}`, name, status: conclusion ? "COMPLETED" : "IN_PROGRESS", conclusion: conclusion ?? null, detailsUrl: `https://github.com/acme/app/actions/runs/900/job/${job}`, isRequired: false, startedAt: null, completedAt: null, checkSuite: { workflowRun: null }, pendingDeploymentRequest: null })) } } } }] });

/** A pull request of acme/app under the names GitHub's queries use. */
export const aPull = (number, more) => ({
  repository: "acme/app", id: `PR_${number}`, number, title: `Pull ${number}`, body: "Body", url: `https://github.com/acme/app/pull/${number}`, state: "OPEN", isDraft: false, baseRefName: "main", headRefName: "fix-five",
  mergedAt: null, closedAt: null, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-02T00:00:00Z", isCrossRepository: false, headRepository: { id: "R_1", name: "app", nameWithOwner: "acme/app", viewerPermission: "WRITE" }, headRepositoryOwner: { __typename: "User", login: "acme" },
  mergeStateStatus: "BLOCKED", mergeable: "MERGEABLE", viewerCanUpdate: true, viewerCanUpdateBranch: true, viewerDidAuthor: false, author: { __typename: "User", login: "someone", avatarUrl: "https://example.com/a", id: "U_1", name: null }, autoMergeRequest: null, isInMergeQueue: false, isMergeQueueEnabled: false, behindBy: 2,
  reviewDecision: null, additions: 1, deletions: 1, changedFiles: 1, mergeCommit: null, mergedBy: null, maintainerCanModify: false, mergeQueueEntry: null, labels: { nodes: [] },
  reviewRequests: { nodes: [] }, commits: rollup([["unit", 11, "FAILURE"], ["lint", 12, "FAILURE"], ["build", 13, "SUCCESS"]]),
  ...more,
});
