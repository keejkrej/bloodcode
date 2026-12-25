// Pull requests, on a server whose `gh`, `codex` and GitHub are stand-ins that live in the check's
// own folder: STEPS=…/steps_pulls.mjs. `tools/stand-ins.mjs` says why no real account can be
// reached. It counts what was written there: a pull request may be ordered only once.
import { execFileSync } from "node:child_process"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { aPull, standIns } from "../tools/stand-ins.mjs"

// Keep the patch tied to the commits it came from even when a step moves the branch.
export function pullFive(baseRefOid, headRefOid, patch) {
  return aPull(5, {
    title: "Teach it five", body: "It counts to **five** now.\n\n<!-- a note to the author -->\n[Why](https://github.com/acme/app/issues/4)",
    baseRefOid, headRefOid, patch, patchFor: `${baseRefOid}...${headRefOid}`,
  })
}

export function prepare({ root, home, agent }) {
  const base = join(root, "stand-ins")
  mkdirSync(base)
  const { at, extra, PATH, requests, stateFile, change } = standIns(base)
  const git = (folder, ...args) => execFileSync("/usr/bin/git", ["-C", folder, ...args], { encoding: "utf8", env: { PATH, HOME: extra.HOME }, stdio: ["ignore", "pipe", "ignore"] }).trim()
  const claude = at("bin", "claude")
  writeFileSync(claude, `#!/bin/sh\nexec '${process.execPath}' '${agent}' "$@"\n`, { mode: 0o755 })
  execFileSync("/usr/bin/git", ["init", "-q", "--bare", "-b", "main", at("acme.git")])
  const app = at("app")
  execFileSync("/usr/bin/git", ["clone", "-q", at("acme.git"), app], { stdio: "ignore" })
  git(app, "remote", "set-url", "origin", "https://github.com/acme/app.git")
  const commit = (name, text, message) => { writeFileSync(join(app, name), text); git(app, "add", "-A"); git(app, "commit", "-q", "-m", message); return git(app, "rev-parse", "HEAD") }
  const baseRefOid = commit("a.txt", "one\n", "Start here")
  git(app, "push", "-q", "-u", "origin", "HEAD:main")
  git(app, "remote", "set-head", "origin", "main")
  git(app, "checkout", "-q", "--detach")
  const head = commit("five.txt", "five\n", "Work on five")
  git(app, "push", "-q", at("acme.git"), "HEAD:refs/heads/fix-five", "HEAD:refs/pull/5/head")
  git(app, "checkout", "-q", "main")
  writeFileSync(stateFile, JSON.stringify({
    fail: null, subjects: {},
    repositories: { "acme/app": { viewerPermission: "WRITE", autoMergeAllowed: true, mergeCommitAllowed: true, squashMergeAllowed: true, rebaseMergeAllowed: false } },
    pulls: [pullFive(baseRefOid, head, `${git(app, "show", "--format=", head)}\n`)],
  }))
  const kept = Object.fromEntries(["USER", "LOGNAME", "LANG", "LC_ALL"].filter((n) => process.env[n]).map((n) => [n, process.env[n]]))
  return {
    repo: app,
    env: { ...kept, T3CODE_HOME: home, BLOODCODE_HOME: home, DO_NOT_TRACK: "1", T3CODE_TELEMETRY_ENABLED: "false", ...extra },
    settings: { textGenerationModelSelection: { instanceId: "codex", model: "stand-in" }, providerInstances: { codex: { driver: "codex", enabled: true }, claudeAgent: { driver: "claudeAgent", enabled: true, config: { binaryPath: claude } } } },
    more: { requests, git, change, baseRefOid, head },
  }
}

export default async (t) => {
  const { page, say, wait, seen, reads, press, shot, key, type, sleep, requests, git } = t
  const writes = () => requests().filter((r) => r.writes)
  // The palette waits for the server to tell about them; the bar itself has no button for it.
  const pulls = async () => { for (let i = 0; i < 40; i++) { await key("k", 4); await sleep(250); await type("linked items"); await sleep(250); const open = (await seen(/^Hide linked items/, "button")).length > 0; if (!open && (await seen(/^Show linked items/, "button")).length) { await press(/^Show linked items/, "button"); return await sleep(300) } await key("Escape"); if (open) return await sleep(300); await sleep(500) } }
  await page.go(`${t.origin}/pair#token=${t.code}`)
  if (!say(await wait("Add project", { role: "button" }), "the pairing link signs in and shows the app")) return
  if (!say(await t.addProject(), "a project is added")) return
  // The button of that name in the sidebar's foot is for the page of all of them.
  await key("k", 4); await sleep(250); await type("Show pull requests"); await sleep(600)
  say(await wait(/^Search commands, projects/) && (await seen(/^Show pull requests/, "button")).length === 0, "a thread that is not there yet has no pull requests")
  await key("Escape"); await sleep(300)
  await press("Message"); await type("WRITE one.txt first"); await key("Enter")
  say(await reads(/Wrote +one\.txt\./), "a turn changes a file")

  await pulls()
  say(await wait("No pull requests yet"), "the panel opens, with none")
  say(await wait(/Commits the changed file on a new branch/, { ms: 20000 }), "and says what making one would do")
  await shot("none")
  await press("Link a pull request", "button"); await wait(/^https:\/\/github.com\/owner/)
  await type("https://github.com/acme/app/pull/5"); await key("Enter")
  say(await wait(/^Teach it five, #5/, { ms: 20000 }), "one is linked by its address, and its title comes from the host")
  await shot("linked")
  // From here on it is certain that the stand-in answers for GitHub.
  if (!say(requests().length > 0 && requests().every((r) => !r.unknown) && writes().length === 0, "the stand-in was asked, and nothing was written")) return

  await press(/^Teach it five, #5/)
  say(await reads(/It +counts +to +five +now\./) && !(await reads(/a note to the author/, 200)), "it can be read")
  say(await wait("Checks: 2 of 3 failing", { role: "button" }), "its checks are summed up")
  await shot("page")
  await press("Code", "button")
  say(await reads(/five\.txt/, 20000), "its changes show in the same panel")
  await press("Expand diff of five.txt", "button")
  say(await wait("Collapse diff of five.txt", { role: "button" }) && await wait("Remark on line 1 of five.txt"), "with the lines of a file that is opened")
  const calls = requests().map((r) => r.name)
  const read = calls.indexOf("GET repos/acme/app/pulls/5")
  say(read >= 0 && calls.indexOf(`GET repos/acme/app/compare/${t.baseRefOid}...${t.head}`, read + 1) > read && requests().every((r) => !r.unknown), "the diff compares the exact base and head after checking both revisions")
  await shot("changes")
  await press("Summary", "button")
  say(await reads(/It +counts +to +five +now\./), "and its summary again")
  await press("Back to the list", "button")

  say(writes().length === 0, "looking around wrote nothing")
  await press("Commit and create pull request", "button")
  say(await wait(/^Created PR #6/, { ms: 40000 }), "one press commits, pushes and creates")
  await shot("created")
  const orders = () => writes().filter((r) => r.name === "POST repos/acme/app/pulls")
  say(orders().length === 1 && orders()[0].variables.base === "main" && writes().length === 1, "it was ordered once, and nothing else")
  say(git(t.repo, "rev-parse", "HEAD") === git(`${t.repo}/../acme.git`, "rev-parse", git(t.repo, "branch", "--show-current")) && git(t.repo, "rev-parse", "main") !== git(t.repo, "rev-parse", "HEAD"), "the work is on a branch of its own, which was pushed")
  say(await wait(/, #6, Open$/, { ms: 20000 }), "the new one is linked to the thread")
  say(await wait(/Everything here is in pull request #6 already|No local commits/, { ms: 20000 }) && (await seen("Commit and create pull request", "button")).length === 0, "and there is nothing left to make")
  await shot("list")

  await page.go(t.origin); await wait("Message")
  await pulls()
  say(await wait(/, #6, Open$/, { ms: 20000 }) && orders().length === 1, "after a reload it is there, and was not ordered again")
  await t.dump()
}
