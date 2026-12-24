// What a linked machine may do here. usage: node links.mjs T3 [PORT]
// The same calls go to the official server on the next port, and the answers are compared. Both run
// on fresh homes with stand-in agents.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openLab, official } from "./lab.mjs";
import { farAgent } from "./far.mjs";
import { check, finish, pause, until } from "../../../../tools/test-server.mjs";

const [binary, given = "4491"] = process.argv.slice(2);
if (!binary) throw new Error("usage: node links.mjs T3 [PORT]");

async function run(t3, port) {
  const lab = await openLab(t3, port, { settings: { defaultModelSelection: { instanceId: "codex", model: "gpt-6-luna" } } });
  const origin = `http://127.0.0.1:${port}`;
  const got = {};
  const keep = (key, answer) => { got[key] = answer; return answer; };
  try {
    const [full, edits, reader, narrowed] = await Promise.all([
      farAgent(origin, lab.server.token, "full-access"), farAgent(origin, lab.server.token, "auto-accept-edits"), farAgent(origin, lab.server.token, "read-only"),
      farAgent(origin, lab.server.token, "full-access", { "t3-mode-limit": "approval-required/plan" }),
    ]);
    const opened = await full.open();
    keep("expires", !Number.isNaN(Date.parse(opened.headers["t3-link-expires-at"])));
    await lab.create("own", "codex");
    await lab.create("careful", "codex", { runtimeMode: "approval-required" });

    // The door.
    const hello = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "x", version: "1" } } };
    const door = async (what, headers) => { const a = await full.raw(hello, headers); keep(`door ${what}`, [a.status, a.json?.error]); };
    await door("bad limit", { "t3-mode-limit": "root/default", "mcp-session-id": "" });
    await door("page", { origin });
    await door("wrong token", { authorization: `Bearer ${full.token}x` });
    for (const where of ["/api/orchestration/shell", "/api/auth/session"]) { const a = await fetch(`${origin}${where}`, { headers: { authorization: `Bearer ${full.token}` } }); keep(`other route ${where}`, where.endsWith("session") ? (await a.json()).authenticated : a.status); }
    keep("socket", (await fetch(`${origin}/api/auth/websocket-ticket/rpc`, { method: "POST", headers: { authorization: `Bearer ${full.token}` } })).status);
    const names = (await full.ask("tools/list")).result.tools.map((t) => t.name);
    for (const name of ["delegate_task", "task_status", "create_threads", "send_to_user", "t3_worktree_status", "preview_open", "t3_thread_launch", "t3_thread_read"]) keep(`listed ${name}`, names.includes(name));
    keep("a hidden tool", !!(await full.call("delegate_task", { task: "SAY x" })).refused);

    // Every tool that would take the calling thread or its project.
    const open = [["t3_thread_list"], ["t3_thread_launch", { title: "x" }], ["list_scheduled_tasks"], ["schedule_task", { prompt: "x", schedule: { type: "interval", everyMs: 3_600_000 } }], ["t3_thread_update", { action: "rename", title: "x" }], ["t3_thread_organize", { action: "settle" }],
      ["t3_thread_configure"], ["t3_queue", { action: "list" }], ["t3_pending_request", { action: "list" }], ["t3_worktree_list"], ["list_thread_pull_requests"], ["link_pull_request", { url: "https://github.com/a/b/pull/1" }], ["watch_pull_request", { url: "https://github.com/a/b/pull/1" }]];
    for (const [name, input] of open) keep(`no target ${name}`, await full.call(name, input));

    // Reading.
    for (const [who, far] of [["full", full], ["reader", reader]]) {
      const all = await far.call("t3_thread_list", { allProjects: true });
      keep(`${who} lists`, [all.projectId, all.currentThreadId, all.threads?.map((t) => t.threadId).sort()]);
      const able = await far.call("orchestrator_capabilities");
      keep(`${who} capabilities`, [able.parentThreadId, able.inheritedModel, able.runtimeMode, able.interactionMode]);
      keep(`${who} searches`, (await far.call("t3_thread_search", { query: "careful" })).matches?.map((m) => m.threadId));
      keep(`${who} projects`, (await far.call("t3_project_list")).projects?.map((p) => p.id ?? p.projectId));
    }
    keep("narrowed capabilities", await narrowed.call("orchestrator_capabilities").then((c) => [c.runtimeMode, c.interactionMode]));

    // Changing.
    const changes = [["t3_thread_send", { threadId: "careful", message: "SAY x" }], ["t3_thread_update", { threadId: "careful", action: "rename", title: "Taken" }], ["t3_thread_organize", { threadId: "careful", action: "settle" }],
      ["t3_thread_interrupt", { threadId: "careful" }], ["t3_thread_launch", { projectId: "p", title: "x", runtimeMode: "full-access" }], ["schedule_task", { projectId: "p", prompt: "x", schedule: { type: "interval", everyMs: 3_600_000 } }],
      ["t3_project_update", { projectId: "p", title: "Taken" }], ["t3_project_delete", { projectId: "p" }], ["t3_thread_send", { threadId: "own", message: "SAY x" }]];
    for (const [who, far] of [["reader", reader], ["edits", edits], ["narrowed", narrowed]]) for (const [i, [name, input]] of changes.entries()) keep(`${who} ${i} ${name}`, await far.call(name, input));

    // What a link starts is its own.
    const launch = { projectId: "p", title: "Far work", message: "SAY done-far", clientRequestId: "k", delegatedFrom: { environmentId: "far-env", threadId: "far:thread", title: "Parent" }, notifyOnCompletion: true };
    const made = await edits.call("t3_thread_launch", launch);
    keep("launch", [typeof made.threadId, made.projectId, made.modelSelection, made.status !== undefined, made.failed]);
    keep("launch again", (await edits.call("t3_thread_launch", launch)).threadId === made.threadId);
    keep("another machine's same key", (await full.call("t3_thread_launch", { ...launch, runtimeMode: "approval-required" })).threadId !== made.threadId);
    const waited = await until(async () => { const w = await edits.call("t3_thread_wait", { threadId: made.threadId, timeoutMs: 50_000, untilDelegatedWorkSettled: true }); return !w.timedOut && w; }, 20_000);
    keep("wait", [waited.status, waited.timedOut, waited.resultRun?.status]);
    const thread = (await lab.read(made.threadId)).thread;
    keep("the thread", { runtimeMode: thread.runtimeMode, interactionMode: thread.interactionMode, delegatedFrom: thread.delegatedFrom, label: thread.linkOrigin?.label, access: thread.linkOrigin?.access, launchedFrom: thread.launchedFrom });
    const said = await edits.call("t3_thread_read", { threadId: made.threadId });
    keep("read", [said.items?.map((i) => i.text), said.thread?.delegatedFrom, said.thread?.status]);
    keep("send", await edits.call("t3_thread_send", { threadId: made.threadId, message: "SAY more" }).then((s) => [/^(started|queued)$/.test(s.delivery), s.failed]));
    await until(async () => (await lab.read(made.threadId)).runs.length > 1, 8000);
    keep("who sent it", (await lab.read(made.threadId)).messages.filter((m) => m.role === "user").map((m) => [m.senderThreadId, m.linkedSender, m.createdBy, m.creationSource]));
    keep("rename its own", (await edits.call("t3_thread_update", { threadId: made.threadId, action: "rename", title: "Mine" })).title);
    // Another link with the same access may not touch it.
    const second = await farAgent(origin, lab.server.token, "auto-accept-edits");
    keep("another link", await second.call("t3_thread_update", { threadId: made.threadId, action: "rename", title: "Taken" }));

    // A question ends a wait when the other side does not know it.
    const asked = await edits.call("t3_thread_launch", { projectId: "p", title: "Asks", message: "ASK which?", clientRequestId: "q" });
    const none = "ec35c3659743dc6b";
    const cursor = farAgentWait(origin, edits.token);
    const news = await until(async () => { const w = await cursor(asked.threadId, none); return w.pendingQuestionRequestIds && w; }, 15_000);
    keep("a question comes", [news && news.pendingQuestionRequestIds.length, news?.timedOut, news?.status]);

    // A thread that moves here, and every way to get more by it.
    const source = { environmentId: "far-env", threadId: "far:thread", handoffId: "m1" };
    const move = { source, projectId: "p", title: "Moved", modelSelection: { instanceId: "codex", model: "gpt-6-luna" }, messages: [{ role: "user", text: "Hello", createdAt: "2026-01-01T10:00:00+02:00" }, { role: "assistant", text: "Hi", createdAt: "2026-01-01T08:00:01Z" }] };
    const bundle = (attachmentId) => ({ attachmentId, branch: null, tip: "a".repeat(40), snapshot: "b".repeat(40) });
    const bring = (far, more = {}) => far.call("t3_thread_import", { ...move, ...more });
    const upload = (far, size = 4) => far.call("t3_attachment_prepare_upload", { upload: { type: "file", name: "x.bundle", mimeType: "application/x-git-bundle", sizeBytes: size } });
    const own = await lab.agent("asker");
    keep("an agent here has no import", [(await own.ask("tools/list")).result.tools.some((t) => t.name === "t3_thread_import"), !!(await bring(own)).refused]);
    keep("a link lists it", (await full.ask("tools/list")).result.tools.some((t) => t.name === "t3_thread_import"));
    keep("a reader brings nothing", await bring(reader));
    keep("a reader uploads nothing", await upload(reader).then((u) => u.failed ?? Object.keys(u).sort()));
    keep("a date that is none", await bring(edits, { messages: [{ role: "user", text: "x", createdAt: "soon" }] }));
    keep("no project", await bring(edits, { projectId: undefined }));
    keep("no such project", await bring(edits, { projectId: "nope" }));
    keep("no such provider", await bring(edits, { modelSelection: { instanceId: "nope", model: "x" } }));
    keep("wider than its link", await bring(edits, { runtimeMode: "full-access" }));
    keep("branches without files", await bring(edits, { subagentBranches: [{ branch: "t3code/moved/x/1-y", commit: "a".repeat(40) }] }));
    keep("files that are no upload", await bring(edits, { bundle: bundle("../../etc/passwd") }));
    keep("files nobody announced", await bring(edits, { bundle: bundle("pending-0f8fad5b-d9cb-469f-a165-70867728950e-bundle") }));
    const mine = await upload(edits);
    keep("an address to upload to", [Object.keys(mine).sort(), /^\/api\/attachments\/upload\//.test(mine.relativeUrl)]);
    keep("not uploaded yet", await bring(edits, { bundle: bundle(mine.attachmentId) }));
    keep("another link's upload", [await bring(full, { bundle: bundle(mine.attachmentId) }), await full.call("t3_attachment_discard", { attachmentId: mine.attachmentId })]);
    const sent = await upload(edits);
    keep("uploaded", (await fetch(`${origin}${sent.relativeUrl}`, { method: "POST", headers: { "content-type": "application/x-git-bundle" }, body: "nope" })).status);
    keep("no bundle at all", JSON.parse((await bring(edits, { bundle: bundle(sent.attachmentId) })).failed ?? "{}").code);
    keep("its upload is gone", await bring(edits, { bundle: bundle(sent.attachmentId) }));
    const spare = await upload(edits);
    keep("discarded", [await edits.call("t3_attachment_discard", { attachmentId: spare.attachmentId }), await edits.call("t3_attachment_discard", { attachmentId: spare.attachmentId })]);
    const came = keep("it arrives", await bring(edits));
    keep("it arrives once", await bring(edits, { continuationPrompt: "SAY on" }));
    keep("over another link", await bring(full));
    const guest = await lab.settled(came.threadId, (p) => p.runs.at(-1)?.status === "completed");
    keep("what arrived", [guest.thread.runtimeMode, guest.thread.linkOrigin?.access, guest.thread.worktreePath, guest.messages.map((m) => [m.role, m.text, m.createdBy, m.runId !== null, m.runId === null && m.createdAt])]);
    await lab.command(came.threadId, "thread.runtime-mode.set", { runtimeMode: "full-access" });
    keep("made wider here since", await bring(edits, { continuationPrompt: "SAY more" }).then((r) => [r.created, r.threadId === came.threadId, r.failed]));
    await pause(300);
    keep("nothing more ran", (await lab.read(came.threadId)).runs.length);

    // After the owner ends its session, nothing works any more.
    const revoke = await fetch(`${origin}/oauth/mcp/revoke`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: `token=${encodeURIComponent(edits.token)}` });
    keep("revoked", revoke.status);
    keep("after revoking", (await edits.raw({ jsonrpc: "2.0", id: 5, method: "tools/list" })).status);
  } catch (error) { check(`${t3} ran to its end`, false, error.stack.slice(0, 1500)); }
  await lab.stop();
  rmSync(lab.root, { recursive: true, force: true });
  return got;
}

/** Waits as the original does, naming the questions it knows. */
function farAgentWait(origin, token) {
  let id = 100;
  return async (threadId, known) => {
    const headers = { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}`, "mcp-protocol-version": "2025-06-18", "t3-question-cursor": known };
    const post = (body, more = {}) => fetch(`${origin}/mcp`, { method: "POST", headers: { ...headers, ...more }, body: JSON.stringify({ jsonrpc: "2.0", ...body }) });
    const session = (await post({ id: ++id, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t3code-peer", version: "1" } } })).headers.get("mcp-session-id");
    const said = await (await post({ id: ++id, method: "tools/call", params: { name: "t3_thread_wait", arguments: { threadId, timeoutMs: 5000 } } }, { "mcp-session-id": session })).text();
    return JSON.parse(/^\{/.test(said) ? said : said.match(/^data: (.*)$/m)[1]).result?.structuredContent ?? {};
  };
}

const [ours, theirs] = await Promise.all([run(binary, given), run(official, String(Number(given) + 1))]);
const plain = (x) => JSON.stringify(x ?? null).replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "UUID").replace(/ Thread ids belong to one environment.*?takes one\./g, "").replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "TIME").replace(/(thread|message|run):[^" ]*/g, "$1:ID");
for (const key of new Set([...Object.keys(ours), ...Object.keys(theirs)])) check(key, plain(ours[key]) === plain(theirs[key]), `\n     ours   ${plain(ours[key]).slice(0, 700)}\n     theirs ${plain(theirs[key]).slice(0, 700)}`);
finish(mkdtempSync(join(tmpdir(), "t3-check-")));
