// Exercise the web fixture directly, without a browser, a server or a forge process.
import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { respond } from "../tools/stand-in-api.mjs"
import { pullFive } from "./steps_pulls.mjs"

const base = "a".repeat(40), head = "b".repeat(40), moved = "c".repeat(40)
const patch = "diff --git a/five.txt b/five.txt\n--- /dev/null\n+++ b/five.txt\n@@ -0,0 +1 @@\n+five\n"
const diff = "application/vnd.github.diff"

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "web-pull-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const put = (pull) => writeFileSync(join(dir, "state.json"), JSON.stringify({ repositories: { "acme/app": {}, "other/app": {} }, pulls: [pull] }))
  const get = (path, accept) => respond(dir, "GET", `repos/acme/app/${path}`, undefined, accept)
  const calls = () => readFileSync(join(dir, "requests.ndjson"), "utf8").trim().split("\n").map((line) => JSON.parse(line))
  put(pullFive(base, head, patch))
  return { dir, get, put, calls }
}

test("the web diff and inline review see the same base and head", (t) => {
  const { dir, get, calls } = fixture(t)
  const metadata = get("pulls/5", "Accept: application/vnd.github+json")
  assert.equal(metadata.status, 200)
  const pr = JSON.parse(metadata.text)
  assert.deepEqual([pr.base.sha, pr.head.sha, pr.changed_files], [base, head, 1])
  const comparison = get(`compare/${pr.base.sha}...${pr.head.sha}`, `Accept: ${diff}`)
  assert.equal(comparison.status, 200)
  assert.equal(comparison.text, patch)
  assert.equal(get("pulls/5", diff).text, patch)
  const query = "query ViewerPermissions { repository { pullRequest { baseRefOid headRefOid } } }"
  const access = respond(dir, "POST", "graphql", { query, variables: { owner: "acme", name: "app", number: 5 } })
  const reviewed = JSON.parse(access.text).data.repository.pullRequest
  assert.deepEqual([reviewed.baseRefOid, reviewed.headRefOid], [base, head])
  assert.ok(calls().every((r) => !r.unknown && !r.writes))
})

test("a comparison requires the right repository, full revisions and diff media type", (t) => {
  const { dir, get, calls } = fixture(t)
  const path = `compare/${base}...${head}`
  assert.equal(respond(dir, "GET", `repos/other/app/${path}`, undefined, diff).status, 404)
  assert.equal(get(`compare/${base}...${head.slice(0, 7)}`, diff).status, 404)
  assert.equal(get(`compare/${head}...${base}`, diff).status, 404)
  assert.equal(get(path, "application/vnd.github+json").status, 500)
  assert.deepEqual(calls().filter((r) => r.unknown), [{ unknown: `GET repos/acme/app/${path}` }])
})

test("a moved head or retargeted base cannot reuse a stale web diff", (t) => {
  const { get, put, calls } = fixture(t)
  for (const [nextBase, nextHead] of [[moved, head], [base, moved]]) {
    put({ ...pullFive(base, head, patch), baseRefOid: nextBase, headRefOid: nextHead })
    const now = JSON.parse(get("pulls/5").text)
    assert.deepEqual([now.base.sha, now.head.sha], [nextBase, nextHead])
    assert.equal(get(`compare/${base}...${head}`, diff).status, 404)
    assert.equal(get(`compare/${nextBase}...${nextHead}`, diff).status, 404)
    assert.equal(get("pulls/5", diff).status, 404)
    put(pullFive(nextBase, nextHead, "updated patch"))
    assert.equal(get(`compare/${nextBase}...${nextHead}`, diff).text, "updated patch")
  }
  assert.ok(calls().every((r) => !r.unknown && !r.writes))
})

test("the stand-in accepts inline reviews only on the added line of the pinned patch", (t) => {
  const { dir, put } = fixture(t)
  const remark = { path: "five.txt", line: 1, side: "RIGHT", body: "Why?" }
  const submit = (comments, commit_id = head) => respond(dir, "POST", "repos/acme/app/pulls/5/reviews", { commit_id, event: "COMMENT", comments }).status
  assert.equal(submit([remark]), 201)
  for (const change of [{ path: "a.txt" }, { line: 0 }, { line: 2 }, { side: "LEFT" }, { start_line: 2, start_side: "RIGHT" }]) {
    assert.equal(submit([{ ...remark, ...change }]), 422)
  }
  assert.equal(submit([remark, { ...remark, line: 2 }]), 422)
  assert.equal(submit([remark], moved), 422)
  for (const [nextBase, nextHead] of [[moved, head], [base, moved]]) {
    put({ ...pullFive(base, head, patch), baseRefOid: nextBase, headRefOid: nextHead })
    assert.equal(submit([remark], nextHead), 422)
  }
  put(pullFive(base, head, patch.replaceAll("five.txt", "acme-fix-five.txt")))
  assert.equal(submit([remark]), 422)
  assert.equal(submit([{ ...remark, path: "acme-fix-five.txt" }]), 201)
})
