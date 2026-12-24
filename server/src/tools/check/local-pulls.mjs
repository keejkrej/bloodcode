// Pull request tools on a single server with an in-memory forge on a Unix socket.
// No comparison binary, remote account, network Git transport or push is needed.
// usage: node local-pulls.mjs BLOODCODE [PORT]
import { openForge } from "./forge.mjs";
import { check, finish } from "../../../../tools/test-server.mjs";

const [binary, port = "4481"] = process.argv.slice(2);
if (!binary) throw new Error("usage: node local-pulls.mjs BLOODCODE [PORT]");
const lab = await openForge(binary, port);
try {
  const me = await lab.agent("reader");
  const list = await me.call("pull_request_list");
  check("the stand-in lists the open pull request", list.pullRequests?.some((p) => p.number === 5 && p.title === "Pull 5"), list);
  const read = await me.call("pull_request_read", { number: 5, include: ["body", "comments", "threads", "checks", "diff"] });
  check("the stand-in gives the body and both revisions of the patch", read.body === "Body 5" && read.headSha === lab.heads.five && read.baseSha === lab.base && read.diff?.patch.includes("+five"), read);
  check("read calls changed nothing", lab.hub.sent().length === 0);
  const edit = await me.call("pull_request_update", { number: 5, title: "New title" });
  check("the in-memory title changed once", !edit.failed && !edit.refused && lab.hub.state.pulls[0].title === "New title" && lab.hub.sent().length === 1, edit);
  const note = { number: 5, verdict: "comment", comments: [{ path: "a.txt", line: 2, body: "Why?" }] };
  const unpinned = await me.call("pull_request_review", note);
  check("comments need the reviewed head", unpinned.refused?.includes("expectedHeadSha"), unpinned);
  const head = { ...note, expectedHeadSha: read.headSha };
  const missing = await me.call("pull_request_review", head);
  check("line comments need the reviewed base", missing.refused?.includes("expectedBaseSha"), missing);
  const stale = await me.call("pull_request_review", { ...head, expectedBaseSha: read.headSha });
  check("a changed base prevents the host write", !!stale.failed && lab.hub.sent().length === 1, stale);
  const review = await me.call("pull_request_review", { ...head, expectedBaseSha: read.baseSha });
  const writes = lab.hub.sent();
  const [where, body] = writes[1] ?? [];
  check("one inline review goes to the commit and line shown", review.number === 5 && writes.length === 2 && where === "POST repos/acme/app/pulls/5/reviews" && body.commit_id === read.headSha && body.comments?.[0]?.line === 2 && body.comments[0].side === "RIGHT", { review, writes });
  check("the stand-in understood every request", lab.hub.unknown.size === 0, [...lab.hub.unknown]);
} catch (error) {
  check("the stand-in completed the pull request checks", false, error.message);
} finally {
  await lab.stop();
  finish(lab.root);
}
