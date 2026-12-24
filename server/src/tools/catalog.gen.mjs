// Writes catalog.blood: the tools as the official server lists them, but only those that work here
// and only what they can do here.
// usage: node catalog.gen.mjs CAPTURE.json
// CAPTURE.json is the official answer to `tools/list`: `check/pulls.mjs --tools CAPTURE.json` writes one.
// `t3_thread_import` is listed only to a linked machine and has to be added from its list.
import { readFileSync, writeFileSync } from "node:fs";

/** The tools that work here. One that does not must not be listed: an agent would rely on it. */
export const offered = [
  "orchestrator_capabilities", "delegate_task", "task_status", "task_cancel", "create_threads",
  "t3_thread_list", "t3_thread_read", "t3_thread_update", "t3_thread_send", "t3_thread_wait", "t3_thread_interrupt",
  "t3_thread_search", "t3_thread_configure", "t3_thread_organize", "t3_pending_request", "t3_queue", "t3_thread_launch",
  "t3_project_list", "t3_project_read", "t3_project_create", "t3_project_update", "t3_project_delete",
  "schedule_task", "list_scheduled_tasks", "delete_scheduled_task", "run_scheduled_task_now",
  "link_pull_request", "link_pull_requests", "unlink_pull_request", "unlink_pull_requests", "list_thread_pull_requests", "watch_pull_request", "unwatch_pull_request",
  "list_issues", "read_issue", "link_issue", "unlink_issue", "list_thread_issues",
  "pull_request_read", "pull_request_list", "pull_request_create", "pull_request_update", "pull_request_respond", "pull_request_review", "pull_request_merge", "ci_logs", "ci_rerun",
  "t3_environment_read", "t3_environment_links", "t3_environment_unlink", "t3_environment_link", "t3_environment_preferences_update", "t3_worktree_status", "t3_worktree_list", "send_to_user",
  "t3_thread_handoff", "t3_thread_import", "t3_attachment_prepare_upload", "t3_attachment_discard",
  "preview_dialog", "preview_status", "preview_open", "preview_navigate", "preview_resize", "preview_set_appearance",
  "preview_snapshot", "preview_act", "preview_evaluate", "preview_wait_for", "preview_recording_start", "preview_recording_stop", "t3_preview_close",
];

/** What this server cannot do for a tool: arguments it leaves out, and words that promise them. */
export const changes = {
  t3_thread_send: { without: ["outputSchema"] },
  // A webhook needs an address on the internet, which only T3 Connect gives.
  schedule_task: {
    without: ["schedule.signature", "schedule.maxDeliveryAgeMinutes", "schedule.dedupe", "schedule.filters"],
    choices: { "schedule.type": ["interval", "fixed_time", "once"] },
    words: [[/ or `webhookUrl` \(creation only.*$/, "."], [", {type:'once',runAt}, or {type:'webhook'}.", ", or {type:'once',runAt}."]],
  },
  // Unknown to this server, so the other machine says what to do about them.
  t3_thread_import: { without: ["scratch", "worktreePath", "branch"] },
  t3_thread_wait: { without: ["untilOutput"] },
  t3_thread_launch: {
    without: ["scratch", "reviewPullRequest", "attachments", "outputSchema", "workflowRun", "workspaceStrategy.repositories"],
    words: [[" Outside a thread: `projectId` or `scratch`.", ""], ["Omit it and `attachments` for idle.", "Omit it for idle."]],
  },
  // Stacks, private pull requests and reports on them are not there yet.
  pull_request_read: { without: ["artifact"], choices: { "include.items": ["body", "checks", "threads", "comments", "diff"] }, words: [["threads: unresolved. artifacts: GitHub metadata.", "threads: unresolved. Include diff to get the patch and its headSha and baseSha."]] },
  pull_request_review: { needs: ["expectedHeadSha"] },
  pull_request_create: { without: ["private", "stack"] },
  pull_request_merge: { without: ["stack"] },
  // The browser is the panel of a connected app, which cannot do everything the original's own browser can.
  preview_status: { words: [["owner, dialog, URL, title, loading and viewport.", "dialog, file picker, URL, title, loading and viewport."], [" `tabs`: thread tabs; `profiles`: logins. Read any tab; act on yours or unclaimed tabs without human control.", " `tabs`: thread tabs."]] },
  preview_dialog: { without: ["authChallengeId"], words: [[" HTTP sign-in is user-only. Dismiss it with its `authChallengeId`.", " HTTP sign-in is user-only."]] },
  preview_open: { without: ["profileId"] },
  preview_act: {
    choices: { button: ["left"] },
    words: [["`button`, `clickCount` 1 to 3", "left `button`, `clickCount` 1 to 3"], ["absolute `paths`", "user-authorized project `paths`"]],
  },
  preview_recording_start: { words: [["Start recording the chosen tab.", "Start recording the chosen tab on this machine only when the user asks."]] },
  preview_recording_stop: { words: [["Stop recording the chosen tab. Returns a local path to the recording file (max 50 MiB).", "Stop this thread's recording on the chosen tab. Return its local MP4 path and metadata for files up to 50 MiB."]] },
  preview_evaluate: { words: [[" Needs your tab, or an unclaimed one. To read a tab the user drives, use `preview_snapshot`.", ""], [" Show results with `html_render`, never page tools.", ""]] },
  preview_snapshot: { words: [["Returns page state, elements, diagnostics, and screenshot size.", "Returns page text, elements, and screenshot size."], [", even in frames", ""], ["on your own or an unclaimed tab, `preview_evaluate`", "`preview_evaluate`"]] },
  t3_project_create: { needs: ["workspaceRoot"], words: [[/ No `workspaceRoot`: makes .*$/, ""]] },
  t3_environment_read: { words: [["identity, preferences and current machine load. To pick the least loaded machine, read each linked environment and compare `machine`.", "identity and preferences."]] },
};

/** A tool of the official server as this one lists it. */
export function changed(tool) {
  const change = changes[tool.name];
  if (!change) return tool;
  const next = structuredClone(tool);
  if (tool.name === "pull_request_read") {
    next.outputSchema.properties.baseSha = { type: "string", description: "Base commit of the returned diff. Use it as expectedBaseSha for line comments." };
  }
  if (tool.name === "pull_request_review") {
    next.description = "Submit a review with optional line comments. Every verdict requires expectedHeadSha from pull_request_read. For line comments, include diff in that read and also pass its baseSha as expectedBaseSha.";
    const schema = next.inputSchema;
    schema.properties.expectedBaseSha = { type: "string", description: "Required for line comments. Use the exact baseSha of the diff you reviewed." };
    schema.if = { required: ["comments"], properties: { comments: { type: "array", minItems: 1 } } };
    schema.then = { required: ["expectedBaseSha"] };
  }
  if (tool.name === "preview_act") {
    const fields = next.inputSchema.properties;
    fields.values.maxItems = 100;
    fields.paths.maxItems = 20;
    fields.paths.description = "Only files the user authorized for this upload. Use paths inside the thread's project folder. An empty array cancels the picker or clears the field.";
  }
  for (const path of change.without ?? []) {
    const parts = path.split(".");
    const name = parts.pop();
    const schema = parts.reduce((at, part) => at.properties[part], next.inputSchema);
    if (!schema.properties[name] || schema.required?.includes(name)) throw new Error(`${tool.name} cannot go without ${path}`);
    delete schema.properties[name];
  }
  for (const [path, left] of Object.entries(change.choices ?? {})) path.split(".").reduce((at, part) => (part === "items" ? at.items : at.properties[part]), next.inputSchema).enum = left;
  if (change.needs) next.inputSchema.required = [...(next.inputSchema.required ?? []), ...change.needs];
  for (const [from, to] of change.words ?? []) {
    let done = false;
    const swap = (text) => { const out = text.replace(from, to); done ||= out !== text; return out; };
    next.description = swap(next.description);
    for (const p of Object.values(next.inputSchema.properties)) if (p.description) p.description = swap(p.description);
    if (!done) throw new Error(`${tool.name} no longer says ${from}`);
  }
  return next;
}

if (import.meta.main) {
  const tools = JSON.parse(readFileSync(process.argv[2], "utf8"));
  const wanted = tools.filter((t) => offered.includes(t.name)).map(changed);
  const lost = offered.filter((name) => !wanted.some((t) => t.name === name));
  if (lost.length) throw new Error(`the capture does not list ${lost.join(", ")}`);
  const raw = (text) => {
    if (text.includes('"##')) throw new Error("a listing would end its own literal");
    return `r##"${text}"##`;
  };
  writeFileSync(
    new URL("./catalog.blood", import.meta.url),
    `/// Generated by catalog.gen.mjs from the official server's \`tools/list\`. Do not edit.
namespace t3.tools

/// Every tool that works here, in the official order.
pub const TOOL_NAMES: [str; ${wanted.length}] = [${wanted.map((t) => JSON.stringify(t.name)).join(", ")}]

/// A tool as \`tools/list\` shows it, as raw JSON.
pub fn listing(name: str) -> Option<str> {
    match name {
${wanted.map((t) => `        ${JSON.stringify(t.name)} => .Some(${raw(JSON.stringify(t))})`).join("\n")}
        _ => .None
    }
}
`,
  );
}
