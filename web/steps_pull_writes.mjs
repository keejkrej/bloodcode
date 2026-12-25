// What the pull request panel writes to the Git host: STEPS=…/steps_pull_writes.mjs. The server's
// `gh` is the stand-in of steps_pulls.mjs, so nothing can reach a real host. After every step it
// counts what the stand-in was told to write: nothing before the press, and once after it.
import { rollup } from "../tools/stand-ins.mjs"
export { prepare } from "./steps_pulls.mjs"

export default async (t) => {
  const { page, say, wait, seen, reads, press, shot, key, type, sleep, requests, change } = t
  const writes = () => requests().filter((r) => r.writes)
  let before = 0
  // The palette waits for the server to tell about them; the bar itself has no button for it.
  const pulls = async () => { for (let i = 0; i < 40; i++) { await key("k", 4); await sleep(250); await type("linked items"); await sleep(250); const open = (await seen(/^Hide linked items/, "button")).length > 0; if (!open && (await seen(/^Show linked items/, "button")).length) { await press(/^Show linked items/, "button"); return await sleep(300) } await key("Escape"); if (open) return await sleep(300); await sleep(500) } }
  /** Exactly one more write, called `name`, about number 5. */
  const wrote = async (name, fits, what) => {
    for (let i = 0; i < 100 && writes().length === before; i++) await sleep(100)
    await sleep(400)
    const now = writes().slice(before)
    before = writes().length
    say(now.length === 1 && now[0].name === name && fits(now[0].variables), what)
    if (now.length !== 1 || now[0].name !== name || !fits(now[0].variables)) console.log(`     written: ${JSON.stringify(now)}`)
  }
  const refresh = async () => { await press("Pull request actions", "button"); await press("Refresh") }
  const still = async (what) => { await sleep(300); say(writes().length === before, what) }
  const edit = (more) => change((s) => Object.assign(s.pulls[0], more))
  const reviews = "POST repos/acme/app/pulls/5/reviews"

  await page.size(1300, 2000, 1)
  await page.go(`${t.origin}/pair#token=${t.code}`)
  if (!say(await wait("Add project", { role: "button" }), "the pairing link signs in and shows the app")) return
  if (!say(await t.addProject(), "a project is added")) return
  await press("Message"); await type("Say hello"); await key("Enter")
  await pulls()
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

  // A text that was begun outlives the panel and the page.
  // The panel comes back as it was left: on this pull request, or on another tab beside the list.
  const open = async () => { await pulls(); if (await wait(/^Teach it five, #5/, { ms: 1500 })) await press(/^Teach it five, #5/); await wait(/#5( with 1 remark)?$/, { role: "button", ms: 20000 }) }
  await press(box); await type("Half a thought"); await sleep(600)
  await press("Close pull requests", "button")
  say(!/Half +a/.test(await t.words()), "closing the panel puts a begun comment away")
  await pulls()
  if (await wait(/^Teach it five, #5/, { ms: 1500 })) await press(/^Teach it five, #5/)
  say(await reads(/Half +a +thought/), "and it is there again when the panel opens")
  await page.go(t.origin); await wait("Message"); await open()
  say(await reads(/Half +a +thought/), "also after the app was closed"); await shot("kept")
  await still("and none of it went out")

  // A remark on a line waits for the review.
  const marked = async () => await wait("Finish review", { role: "button", ms: 20000 }) && await wait("Show the remarks on line 1 of five.txt")
  const submit = "Submit review of #5 with 1 remark"
  // As in the original, the files of a pull request are folded at first.
  const code = async () => await press("Code", "button") && await press("Expand diff of five.txt", "button")
  await code()
  await press("Remark on line 1 of five.txt", "button"); await shot("line")
  await type("Count to `six`"); await sleep(100)
  say(await reads(/Count +to +`six`/), "the number of a line opens a box for a remark on it, ready to write")
  await press("Add to review", "button")
  if (!say(await marked() && requests().some((r) => r.name === `GET repos/acme/app/compare/${t.baseRefOid}...${t.head}`), "the remark is marked on the exact base and head and waits for the review")) return
  await shot("waiting")
  await still("and nothing went out yet")
  await sleep(700); await page.go(t.origin); await wait("Message"); await open()
  say(await reads(/five\.txt:1/) && await reads(/Count +to +`six`/), "it is still there after a reload")
  await press("Review", "button")
  if (!say(await reads(/Open +the +changes +to +verify +this +commit +first\./) && !(await seen(submit, "button")).length, "the restored remark cannot be sent before checking the changes again")) return
  // The comparison may be cached, but both revisions must be checked again.
  const from = requests().length
  await code()
  if (!say(await marked() && requests().slice(from).some((r) => r.name === "GET repos/acme/app/pulls/5"), "reopening the changes checks both revisions and marks the saved line again")) return
  await press("Finish review", "button")
  if (!say(await wait(submit, { role: "button" }) && await reads(/Half +a +thought/) && await reads(/Count +to +`six`/), "the review has the saved text and one verified remark")) return
  await still("checking the line and finishing the review send nothing")
  await shot("review")
  await press(submit, "button")
  await wrote(reviews, (v) => v.event === "COMMENT" && v.body === "Half a thought" && v.commit_id === t.head && JSON.stringify(v.comments) === JSON.stringify([{ path: "five.txt", line: 1, side: "RIGHT", body: "Count to `six`" }]), "one press sends the review with its remark, in one piece")
  say(await reads(/Review +submitted/) && !/six/.test(await t.words()), "and then both are gone from here")

  // Someone answers on a line, and gets an answer.
  const person = { __typename: "User", login: "someone", avatarUrl: "https://example.com/a" }
  change((s) => { s.subjects.T_1 = { __typename: "PullRequestReviewThread", threadPullRequest: { id: "PR_5" } } })
  edit({ reviewThreads: [{ id: "T_1", isResolved: false, isOutdated: false, path: "five.txt", line: 1, diffSide: "RIGHT", comments: { totalCount: 1, pageInfo: { hasNextPage: false, endCursor: null }, nodes: [{ __typename: "PullRequestReviewComment", id: "RC_1", author: person, body: "Since when?", createdAt: "2026-01-03T00:00:00Z", lastEditedAt: null, url: "https://github.com/acme/app/pull/5#r1", isMinimized: false, pullRequestReview: null, reactionGroups: [] }] } }] })
  await refresh()
  // What came is read once more, and a line about that moves the button for a moment.
  for (let since = Date.now(), y = -1, end = since + 10000; Date.now() < end && Date.now() - since < 700; await sleep(50)) { const n = (await seen("Reply", "button"))[0]?.y ?? -1; if (n !== y || n < 0) { y = n; since = Date.now() } }
  await press("Reply", "button"); await sleep(200); await type("Since today"); await shot("reply")
  await still("a reply is not sent by writing it")
  await press("Reply on #5", "button")
  await wrote("AddReviewThreadReply", (v) => v.threadId === "T_1" && v.body === "Since today", "a press sends it to its conversation, once")
  say(await reads(/Reply +posted/), "and it says so"); await shot("replied")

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

  await press("Run failed checks again", "button")
  say(await wait("Run failed checks of acme/app #5 again?"), "running checks again asks first, by name")
  await still("and starts nothing yet")
  await press("Run again", "button")
  for (let i = 0; i < 100 && writes().length === before; i++) await sleep(100)
  await sleep(800)
  const now = writes().slice(before); before = writes().length
  say(now.length > 0 && now.every((r) => /^POST repos\/acme\/app\/actions\/(runs\/900\/rerun-failed-jobs|jobs\/1[12]\/rerun)$/.test(r.name)) && new Set(now.map((r) => r.name)).size === now.length, "only the failed checks run again, each once")
  say(await reads(/The +failed +checks +run +again/), "and it says so")

  // Its checks failed, so the host may only merge it later.
  await press("Auto-merge", "button")
  say(await wait("Auto-merge acme/app #5?"), "merging later asks first, by name")
  await shot("auto")
  await press("Cancel", "button")
  await still("Cancel does nothing")
  await press("Choose how to merge", "button")
  say((await seen("Rebase and merge")).length === 0, "a way the repository does not allow is not there")
  await press("Squash and merge")
  await press("Auto-merge", "button"); await wait("Auto-merge acme/app #5?")
  // From here the host needs seconds for each answer, so the panel reads for a while after a write.
  change((s) => { s.slow = 1500 })
  await press("Auto-merge (squash and merge)", "button")
  await wrote("EnablePullRequestAutoMerge", (v) => JSON.stringify(v).includes("SQUASH") && JSON.stringify(v).includes("PR_5"), "a second press gives the host the order, with the chosen way")
  say(await reads(/The +Git +host +merges +it +once +its +rules +allow/), "and it says that the host will do it")
  say((await seen("Auto-merge", "button")).length === 0, "until it was read again, the same order is not offered twice")
  await press("Pull request actions", "button")
  say(await wait("Reading it again…"), "and a menu says that it is being read"); await shot("reading")
  say(await wait(/^Disable auto-merge…/, { ms: 30000 }), "the open menu gets the new entries by itself")
  await press(/^Disable auto-merge…/); await wait("Disable auto-merge of acme/app #5?")
  await press("Disable auto-merge", "button")
  await wrote("DisablePullRequestAutoMerge", () => true, "and it can be taken back")
  say(await wait("Auto-merge", { role: "button", ms: 30000 }), "then it is offered again")
  change((s) => { s.slow = 0 })

  // Everything is fine now, and then someone pushes.
  const checks = (c) => rollup([["unit", 11, c], ["lint", 12, c], ["build", 13, "SUCCESS"]])
  edit({ mergeStateStatus: "CLEAN", behindBy: 0, commits: checks("SUCCESS") })
  await refresh()
  say(await wait("Squash and merge", { role: "button", ms: 20000 }), "with green checks it can be merged, in the way chosen before")
  const newer = "c0ffee".padEnd(40, "0")
  edit({ headRefOid: newer })
  await press("Squash and merge", "button"); await wait("Squash and merge acme/app #5?")
  await shot("merge")
  say((await seen(/checks failed/)).length === 0, "the question knows that the checks passed")
  await still("the first press merges nothing")
  await press("Squash and merge", "button")
  say(await reads(/It +could +not +be +merged/, 20000), "commits nobody here has seen are not merged")
  await still("and nothing was written")
  say(await wait("Load new commits", { role: "button", ms: 20000 }) && (await seen("Squash and merge", "button")).length === 0, "it says that new commits came, and offers no merge")
  await shot("moved")
  await press("Load new commits", "button")
  await sleep(1500)
  await press("Squash and merge", "button"); await wait("Squash and merge acme/app #5?")
  await press("Squash and merge", "button")
  await wrote("MergePullRequest", (v) => JSON.stringify(v).includes("SQUASH") && JSON.stringify(v).includes(newer), "after a look at them it is merged, once, as that commit")
  say(await reads(/Merged +into +main/, 20000) && (await seen(/^(Merge|Squash and merge|Auto-merge|Choose how to merge)$/, "button")).length === 0, "it shows as merged, and there is nothing to merge any more")
  await shot("merged")
  await page.go(t.origin); await wait("Message"); await sleep(1500)
  await still("a reload repeats nothing")
  say(requests().every((r) => !r.unknown), "the stand-in knew every request")
  await t.dump()
}
