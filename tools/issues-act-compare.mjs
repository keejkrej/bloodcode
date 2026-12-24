// Files, edits, comments, closes and reopens issues through this server and the official one, each in
// front of its own stand-in for GitHub, and compares what each sent, left behind and told.
// Nothing leaves this machine: tools/stand-ins.mjs says why.
// usage: node tools/issues-act-compare.mjs BINARY OFFICIAL_BINARY PORT    (uses PORT and PORT+1)
import { check } from "./test-server.mjs";
import { outcome, plain, twoServers } from "./two-servers.mjs";

const issue = (number, more) => ({ repository: "acme/app", id: `I_${number}`, number, title: `Issue ${number}`, body: "As it was", state: "OPEN", labels: ["bug"], assignees: ["ann"], comments: [{ id: `IC_${number}`, body: "First" }], ...more });
const closed = { state: "CLOSED", stateReason: "COMPLETED" };
const status = (id, name, key, state, stateReason = null) => ({ __typename: "PlanningStatus", id, name, category: { key, state, stateReason } });
const form = (name, text) => ({ name, object: { __typename: "Blob", text, isTruncated: false } });
const world = () => ({
  fail: null, subjects: {}, branches: {}, runs: [], pulls: [],
  repositories: {
    "acme/app": {
      id: "R_1", viewerPermission: "TRIAGE",
      issueTemplates: [{ filename: "plain.md", name: "Plain", about: "A plain one", title: "[P] ", body: "Say it", assignees: { nodes: [{ login: "ann" }] }, labels: { nodes: [{ name: "bug" }] } }],
      templateDirectory: { __typename: "Tree", entries: [form("bug.yml", "name: Bug\ndescription: Broke\ntitle: \"[Bug]: \"\nlabels: [bug, triage]\nbody:\n  - type: textarea\n    attributes:\n      label: What?\n      description: |\n        Tell\n        all\n    validations:\n      required: true\n"), form("bad.yml", "a: b: c"), form("config.yml", "blank_issues_enabled: false\n"), { name: "plain.md", object: { __typename: "Blob", text: "x", isTruncated: false } }] },
    },
    "acme/other": { id: "R_3", viewerPermission: "WRITE" },
  },
  issues: [issue(5), issue(6, closed), issue(7, { state: "CLOSED", stateReason: "NOT_PLANNED" }), { ...issue(5), repository: "acme/other", id: "I_other_5", comments: [{ id: "IC_other", body: "There" }] }],
});
const reader = (w) => { w.repositories["acme/app"].viewerPermission = "READ"; };
const planned = (w) => { w.repositories["acme/app"].planningStatuses = { nodes: [status("S_1", "Todo", "todo", "OPEN"), status("S_2", "Shipped", "done", "CLOSED", "COMPLETED"), status("S_3", "Double", "duplicate", "CLOSED", "DUPLICATE")] }; w.issues[0].status = "S_1"; };

const { places, stop } = await twoServers(...process.argv.slice(2, 5), world);

/** One order through both servers. `wanted` is what may reach GitHub, each as `[name, its variables]`. */
async function act(what, kind, key, input, wanted, edit) {
  const seen = await Promise.all(places.map(async (place) => {
    place.reset(edit);
    const about = { projectId: "p", tracker: "github", host: "github.com", scope: "acme/app", ...(key && { key }) };
    // Read before, so that a server which holds on to it is found out below.
    if (key) await place.server.call("issues.detail", { ...about, refresh: true });
    const before = place.requests().length;
    const got = await place.server.call(`issues.${kind}`, { ...about, ...input });
    const sent = place.requests().slice(before).filter((r) => r.writes).map((r) => [r.name, r.variables]);
    const after = key && !input?.scope ? (await place.server.call("issues.detail", about)).value : undefined;
    return { sent, left: place.state().issues, got: outcome(got), value: got.value ?? null, after };
  }));
  const same = (seen[0].got === "ok") === (seen[1].got === "ok") && ["sent", "left", "value", "after"].every((part) => plain(seen[0][part]) === plain(seen[1][part]));
  const part = ["sent", "left", "value", "after"].find((k) => plain(seen[0][k]) !== plain(seen[1][k]));
  check(what, same && plain(seen[0].sent) === plain(wanted), { part, seen: seen.map((s) => [s.got, s.sent, part && s[part]]) });
  if (seen[0].got !== seen[1].got) console.log(`       ours says ${seen[0].got}\n       official ${seen[1].got}`);
}
const rest = (method, path) => `${method} repos/acme/app/issues${path}`;

const words = { title: "  It breaks \"here\" ", body: "    code\n\nÄ `x` ${HOME} \\n", labels: ["bug", "help wanted"], assignees: ["ann"] };
await act("an issue is filed", "create", null, words, [[rest("POST", ""), { ...words, title: words.title.trim() }]]);
await act("one with a title alone", "create", null, { title: "T", body: "", labels: [], assignees: [] }, [[rest("POST", ""), { title: "T", body: "", labels: [], assignees: [] }]]);
await act("none without a title", "create", null, { ...words, title: "  " }, []);
await act("none in a repository that is not the project's", "create", null, { ...words, scope: "acme/other" }, []);
await act("a failure is not sent again", "create", null, words, [[rest("POST", ""), { ...words, title: words.title.trim() }]], (w) => { w.fail = rest("POST", ""); });

await act("a comment", "comment", "5", { body: "  Thanks\n" }, [[rest("POST", "/5/comments"), { body: "  Thanks\n" }]]);
await act("no comment without words", "comment", "5", { body: " \n" }, []);
await act("nor an internal one", "comment", "5", { body: "x", audience: "internal" }, []);
await act("nor on a number that is no issue", "comment", "99", { body: "x" }, []);
await act("nor on the same number elsewhere", "comment", "5", { body: "x", scope: "acme/other" }, []);
await act("a comment that GitHub fails on is sent once", "comment", "5", { body: "x" }, [[rest("POST", "/5/comments"), { body: "x" }]], (w) => { w.fail = rest("POST", "/5/comments"); });

await act("a new title", "update", "5", { title: " Better " }, [[rest("PATCH", "/5"), { title: "Better" }]]);
await act("an empty body", "update", "5", { body: "" }, [[rest("PATCH", "/5"), { body: "" }]]);
await act("labels and assignees as a whole", "update", "5", { labels: ["Docs", "docs"], assignees: [] }, [[rest("PATCH", "/5"), { labels: ["Docs", "docs"], assignees: [] }]]);
await act("labels that GitHub ignores are told", "update", "5", { labels: ["docs"] }, [[rest("PATCH", "/5"), { labels: ["docs"] }]], reader);
await act("nothing to change", "update", "5", {}, []);
await act("no edit elsewhere", "update", "5", { title: "x", scope: "acme/other" }, []);

await act("closed as completed", "setState", "5", { state: "Completed" }, [[rest("PATCH", "/5"), { state: "closed", state_reason: "completed" }]]);
await act("closed as not planned", "setState", "5", { state: "Not planned" }, [[rest("PATCH", "/5"), { state: "closed", state_reason: "not_planned" }]]);
await act("reopened", "setState", "6", { state: "Open" }, [[rest("PATCH", "/6"), { state: "open" }]]);
await act("closed again for the same reason", "setState", "7", { state: "Not planned" }, [[rest("PATCH", "/7"), { state: "closed", state_reason: "not_planned" }]]);
await act("the reason of a closed one stays", "setState", "6", { state: "Not planned" }, []);
await act("no such state", "setState", "5", { state: "Elsewhere" }, []);
await act("not elsewhere", "setState", "5", { state: "Completed", scope: "acme/other" }, []);
await act("a status of the repository's own", "setState", "5", { state: "Shipped" }, [["SetIssueStatus", { issueId: "I_5", statusId: "S_2" }]], planned);
await act("a duplicate goes the plain way", "setState", "5", { state: "Double" }, [[rest("PATCH", "/5"), { state: "closed", state_reason: "duplicate" }]], planned);
await act("GitHub's own state where the repository has others", "setState", "5", { state: "Completed" }, [], planned);
await act("an account that may not see statuses", "setState", "5", { state: "Completed" }, [[rest("PATCH", "/5"), { state: "closed", state_reason: "completed" }]], (w) => { w.statusesRefused = true; });

await act("a reaction to the issue", "react", "5", { content: "heart", reacted: true }, [["AddReaction", { subjectId: "I_5", content: "HEART" }]]);
await act("one taken back from a comment", "react", "5", { content: "eyes", reacted: false, subjectId: "IC_5" }, [["RemoveReaction", { subjectId: "IC_5", content: "EYES" }]], (w) => { w.issues[0].comments[0].reactions = ["EYES"]; });
await act("not to a comment of another issue", "react", "5", { content: "eyes", reacted: true, subjectId: "IC_6" }, []);
await act("nor of another repository", "react", "5", { content: "eyes", reacted: true, subjectId: "IC_other" }, []);
await act("the templates", "templates", null, {}, []);
await act("templates with a broken configuration", "templates", null, {}, [], (w) => { w.repositories["acme/app"].templateDirectory.entries[2].object.text = "blank_issues_enabled: often\n"; });
await stop();
