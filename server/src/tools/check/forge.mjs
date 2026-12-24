// A lab whose project is acme/app on "GitHub": `gh` and the remotes are stand-ins on this machine.
//
// No real account can be reached, even if a stand-in were missing. The server's home, its search
// path and its sign-in for `gh` are made up, and its way to the network leads nowhere. Before
// anything else the lab asks who is signed in, and gives up unless it is the stand-in.
//
// Our server runs `gh`, the official one asks `gh` for a socket and speaks HTTP through it itself.
// Both ways end at the stand-in in `github.mjs`.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { openLab } from "./lab.mjs";
import { issue, pull, startGitHub } from "./github.mjs";

const WHEN = "2026-01-02T00:00:00Z";

export async function openForge(binary, port) {
  const heads = {};
  let at, app, base, PATH;
  const git = (folder, ...args) => execFileSync("/usr/bin/git", ["-C", folder, ...args], { encoding: "utf8", env: { PATH, HOME: at("user"), GIT_ALLOW_PROTOCOL: "file", GIT_CONFIG_NOSYSTEM: "1" }, stdio: ["ignore", "pipe", "ignore"] }).trim();
  const commit = (folder, name, text, message) => { fs.writeFileSync(path.join(folder, name), text); git(folder, "add", "-A"); git(folder, "commit", "-q", "-m", message); return git(folder, "rev-parse", "HEAD"); };

  let hub;
  const prepare = ({ root, repo }) => {
    at = (...parts) => path.join(root, ...parts);
    app = repo;
    for (const folder of ["bin", "user", "gh-config", "tmp"]) fs.mkdirSync(at(folder));
    fs.writeFileSync(at("bin", "gh"), `#!/bin/sh\nexec '${process.execPath}' '${path.join(import.meta.dirname, "gh.mjs")}' '${at("gh.sock")}' "$@"\n`, { mode: 0o755 });
    PATH = `${at("bin")}:/usr/bin:/bin:/usr/sbin:/sbin`;
    // A login shell would otherwise put this machine's own programs first.
    for (const name of [".profile", ".zprofile", ".bash_profile"]) fs.writeFileSync(at("user", name), `PATH='${PATH}'\nexport PATH\n`);
    fs.writeFileSync(at("user", ".gitconfig"), `[user]\n\tname = T\n\temail = t@example.com\n[init]\n\tdefaultBranch = main\n[url "file://${at("acme")}.git"]\n\tpushInsteadOf = https://github.com/acme/app.git\n\tpushInsteadOf = https://github.com/acme/app\n`);
    git(root, "clone", "-q", "--bare", app, at("acme.git"));
    git(app, "remote", "add", "origin", "https://github.com/acme/app.git");
    git(app, "update-ref", "refs/remotes/origin/main", "HEAD");
    git(app, "branch", "--set-upstream-to=origin/main", "main");
    git(app, "remote", "set-head", "origin", "main");
    base = git(app, "rev-parse", "HEAD");
    git(app, "checkout", "-q", "--detach", base);
    heads.five = commit(app, "a.txt", "a\nfive\n", "Work on five");
    git(at("acme.git"), "fetch", "-q", app, "HEAD:refs/heads/fix-five");
    git(app, "update-ref", "refs/remotes/origin/fix-five", "HEAD");
    git(app, "checkout", "-q", "main");
    for (const branch of ["add-thing", "add-more"]) {
      git(app, "worktree", "add", "-q", "-b", branch, at(branch), "main");
      commit(at(branch), `${branch}.txt`, "thing\n", `Work on ${branch}`);
    }
    hub = startGitHub(at("gh.sock"), {
      pulls: [pull(5, { head: heads.five, base }), pull(7, { head: heads.five, base, headRefName: "gone", state: "MERGED", mergedAt: WHEN, closedAt: WHEN, headRef: null, title: "Merged long ago" })],
      issues: [issue(12), issue(13, { state: "CLOSED", stateReason: "COMPLETED", closedAt: WHEN, title: "Done long ago" })],
      patch: "diff --git a/a.txt b/a.txt\nindex 7898192..1111111 100644\n--- a/a.txt\n+++ b/a.txt\n@@ -1 +1,2 @@\n a\n+five\n",
      branches: (name) => { try { return git(at("acme.git"), "rev-parse", name); } catch { return undefined; } },
    });
    const nowhere = "http://127.0.0.1:1";
    return {
      PATH, HOME: at("user"), SHELL: "/bin/sh", TMPDIR: at("tmp"), CODEX_HOME: at("user", ".codex"), CLAUDE_CONFIG_DIR: at("user", ".claude"),
      GH_CONFIG_DIR: at("gh-config"), GH_TOKEN: "stand-in", GITHUB_TOKEN: "stand-in", HTTPS_PROXY: nowhere, HTTP_PROXY: nowhere, https_proxy: nowhere, http_proxy: nowhere, NO_PROXY: "127.0.0.1,localhost", no_proxy: "127.0.0.1,localhost", GIT_SSH_COMMAND: "/usr/bin/false",
    };
  };
  const lab = await openLab(binary, port, { prepare });
  const who = await lab.rpc("pullRequests.routingIdentity", { host: "github.com" });
  if (who.value?.viewer !== "stand-in" || hub.requests.length === 0) { await lab.stop(); throw new Error(`not the stand-in: ${JSON.stringify(who).slice(0, 300)}`); }
  return Object.assign(lab, {
    at, app, heads, base, hub,
    /** What a repository's own Git says, away from this machine's settings. */
    ask: (folder, ...args) => git(folder, ...args),
  });
}
