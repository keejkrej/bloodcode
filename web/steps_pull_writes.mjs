// What the pull request panel writes to the Git host: STEPS=…/steps_pull_writes.mjs. The server's
// `gh` is the stand-in of steps_pulls.mjs, so nothing can reach a real host. After every step it
// counts what the stand-in was told to write: nothing before the press, and once after it.
import { rollup } from "../tools/stand-ins.mjs"
export { prepare } from "./steps_pulls.mjs"

export default async (t) => {
  const { page, say, wait, seen, reads, press, shot, key, type, sleep, requests, change } = t
  const writes = () => requests().filter((r) => r.writes)
  let before = 0
  /** Exactly one more write, called `name`, about number 5. */
  const wrote = async (name, fits, what) => {
    for (let i = 0; i < 100 && writes().length === before; i++) await sleep(100)
    await sleep(400)
    const now = writes().slice(before)
    before = writes().length
    say(now.length === 1 && now[0].name === name && fits(now[0].variables), what)
    if (now.length !== 1 || now[0].name !== name || !fits(now[0].variables)) console.log(`     written: ${JSON.stringify(now)}`)
  }
  const still = async (what) => { await sleep(300); say(writes().length === before, what) }
  const edit = (more) => change((s) => Object.assign(s.pulls[0], more))
  const reviews = "POST repos/acme/app/pulls/5/reviews"

  await page.size(1300, 2000, 1)
  await page.go(`${t.origin}/pair#token=${t.code}`)
  if (!say(await wait("Add project", { role: "button" }), "the pairing link signs in and shows the app")) return
  await press("Add project", "button"); await wait("Project folder")
  await type(t.repo); await sleep(100); await key("Enter")
  await wait("Pick a thread to continue")
  await press("New thread", "button"); await wait("Message")
  await press("Message"); await type("Say hello"); await key("Enter")
  await wait("Open pull requests", { role: "button" })
  await press("Open pull requests", "button")
  await press("Link a pull request", "button"); await wait(/^https:\/\/github.com\/owner/)
  await type("https://github.com/acme/app/pull/5"); await key("Enter")
  await press(/^Teach it five, #5/)
  // From here on it is certain that the stand-in answers for GitHub.
  if (!say(await wait("Comment on #5", { ms: 20000 }) && requests().length > 0 && requests().every((r) => !r.unknown) && writes().length === 0, "it is open, it came from the stand-in, and nothing was written")) return
  await shot("before")

  const box = "Your comment or review"
  await press("Comment on #5", "button")
  await still("an empty comment is not sent")
  await press(box); await type("Looks `good`"); await key("Enter"); await type("so far")
  await still("typing and Enter send nothing")
  await press("Comment on #5", "button")
  await wrote("AddComment", (v) => JSON.stringify(v).includes(JSON.stringify("Looks `good`\nso far")) && JSON.stringify(v).includes("PR_5"), "a press posts the comment, once")
  say(await reads(/Comment +posted/), "and it says so")
  await shot("comment")


  await press("Request changes", "button")
  await press("Request changes on #5", "button")
  await still("asking for changes needs words")
  await press(box); await type("Please test it")
  await press("Request changes on #5", "button")
  await wrote(reviews, (v) => v.event === "REQUEST_CHANGES" && v.body === "Please test it" && v.commit_id === t.head, "a review that asks for changes goes to the commit that was read")
  await press("Approve", "button")
  await press("Approve #5", "button")
  await wrote(reviews, (v) => v.event === "APPROVE" && v.commit_id === t.head, "an approval needs no words")
  await shot("approved")

  await press("Run failed checks again…", "button")
  say(await wait("Run failed checks of acme/app #5 again?"), "running checks again asks first, by name")
  await still("and starts nothing yet")
  await press("Run again", "button")
  for (let i = 0; i < 100 && writes().length === before; i++) await sleep(100)
  await sleep(800)
  const now = writes().slice(before); before = writes().length
  say(now.length > 0 && now.every((r) => /^POST repos\/acme\/app\/actions\/(runs\/900\/rerun-failed-jobs|jobs\/1[12]\/rerun)$/.test(r.name)) && new Set(now.map((r) => r.name)).size === now.length, "only the failed checks run again, each once")
  say(await reads(/The +failed +checks +run +again/), "and it says so")

  // Its checks failed, so the host may only merge it later.
  await press("Auto-merge (merge)…", "button")
  say(await wait("Auto-merge acme/app #5?"), "merging later asks first, by name")
  await shot("auto")
  await press("Cancel", "button")
  await still("Cancel does nothing")
  await press("Choose how to merge", "button")
  say((await seen("Rebase and merge")).length === 0, "a way the repository does not allow is not there")
  await press("Squash and merge")
  await press("Auto-merge (squash and merge)…", "button"); await wait("Auto-merge acme/app #5?")
  // From here the host needs seconds for each answer, so the panel reads for a while after a write.
  change((s) => { s.slow = 1500 })
  await press("Auto-merge (squash and merge)", "button")
  await wrote("EnablePullRequestAutoMerge", (v) => JSON.stringify(v).includes("SQUASH") && JSON.stringify(v).includes("PR_5"), "a second press gives the host the order, with the chosen way")
  say(await reads(/The +Git +host +merges +it +once +its +rules +allow/), "and it says that the host will do it")
  say((await seen(/^Auto-merge .*…$/, "button")).length === 0, "until it was read again, the same order is not offered twice")
  await press("Pull request actions", "button")
  say(await wait("Reading it again…"), "and a menu says that it is being read"); await shot("reading")
  say(await wait(/^Disable auto-merge…/, { ms: 30000 }), "the open menu gets the new entries by itself")
  await press(/^Disable auto-merge…/); await wait("Disable auto-merge of acme/app #5?")
  await press("Disable auto-merge", "button")
  await wrote("DisablePullRequestAutoMerge", () => true, "and it can be taken back")
  say(await wait(/^Auto-merge .*…$/, { role: "button", ms: 30000 }), "then it is offered again")
  change((s) => { s.slow = 0 })

  // Everything is fine now, and then someone pushes.
  const checks = (c) => rollup([["unit", 11, c], ["lint", 12, c], ["build", 13, "SUCCESS"]])
  edit({ mergeStateStatus: "CLEAN", behindBy: 0, commits: checks("SUCCESS") })
  await press("Refresh", "button")
  say(await wait("Squash and merge…", { role: "button", ms: 20000 }), "with green checks it can be merged, in the way chosen before")
  const newer = "c0ffee".padEnd(40, "0")
  edit({ headRefOid: newer })
  await press("Squash and merge…", "button"); await wait("Squash and merge acme/app #5?")
  await shot("merge")
  say((await seen(/checks failed/)).length === 0, "the question knows that the checks passed")
  await still("the first press merges nothing")
  await press("Squash and merge", "button")
  say(await reads(/It +could +not +be +merged/, 20000), "commits nobody here has seen are not merged")
  await still("and nothing was written")
  say(await wait("Show them", { role: "button", ms: 20000 }) && (await seen("Squash and merge…", "button")).length === 0, "it says that new commits came, and offers no merge")
  await shot("moved")
  await press("Show them", "button")
  await sleep(1500)
  await press("Squash and merge…", "button"); await wait("Squash and merge acme/app #5?")
  await press("Squash and merge", "button")
  await wrote("MergePullRequest", (v) => JSON.stringify(v).includes("SQUASH") && JSON.stringify(v).includes(newer), "after a look at them it is merged, once, as that commit")
  say(await reads(/Merged +into +main/, 20000) && (await seen(/merge…$/, "button")).length === 0, "it shows as merged, and there is nothing to merge any more")
  await shot("merged")
  await page.go(t.origin); await wait("Message"); await sleep(1500)
  await still("a reload repeats nothing")
  say(requests().every((r) => !r.unknown), "the stand-in knew every request")
  await t.dump()
}
