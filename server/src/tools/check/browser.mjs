// Browser tools over the real socket with a stand-in panel, stand-in agents and disposable files.
// usage: node browser.mjs BLOODCODE [PORT] [--compare]   Only --compare starts T3_OFFICIAL.
import { existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { official, openLab } from "./lab.mjs";
import { changed } from "../catalog.gen.mjs";
import { check, finish, twoColours, until, windows } from "../../../../tools/test-server.mjs";

const compare = process.argv.includes("--compare");
const [binary, port = "4501"] = process.argv.slice(2).filter((arg) => arg !== "--compare");
if (!binary || (compare && !official)) throw new Error("usage: node browser.mjs BLOODCODE [PORT] [--compare with T3_OFFICIAL set]");
const actions = ["click", "type", "hover", "select", "drag", "upload", "press", "scroll"];
const can = ["status", "open", "navigate", "snapshot", ...actions, "evaluate", "waitFor", "close", "dialog", "resize", "setColorScheme", "recordingStart", "recordingStop"];
const tools = ["preview_status", "preview_open", "preview_navigate", "preview_act", "preview_evaluate", "preview_wait_for", "preview_snapshot", "t3_preview_close",
  "preview_dialog", "preview_resize", "preview_set_appearance", "preview_recording_start", "preview_recording_stop"];
const page = (tab, more = {}) => ({ available: true, visible: true, tabId: tab, url: "http://localhost:3000/x", title: "X", loading: false, tabs: [], ...more });
const png = twoColours([255, 0, 0], [0, 0, 255]);

/** An app that answers with `answers[operation](request)`; `undefined` says nothing. */
async function app(lab, clientId, answers, more = {}) {
  const { environmentId } = (await lab.must("server.getConfig", {})).environment;
  const stream = lab.server.stream("previewAutomation.connect", { clientId, environmentId, supportedOperations: can, ...more });
  const seen = [];
  const host = { stream, seen, environmentId, last: () => seen.at(-1), respond: (request, said, connectionId = host.connectionId, as = clientId) => lab.rpc("previewAutomation.respond", { clientId: as, connectionId, requestId: request.requestId, ...said }) };
  let read = 0;
  const work = setInterval(() => {
    for (; read < stream.got.length; read++) {
      const event = stream.got[read];
      if (event.type === "connected") { host.connectionId = event.connectionId; continue; }
      seen.push(event.request);
      const said = answers[event.request.operation]?.(event.request);
      if (said !== undefined) host.respond(event.request, said.error ? { ok: false, error: said.error } : { ok: true, result: said.value ?? null });
    }
  }, 5);
  work.unref();
  stream.ended.then((exit) => { clearInterval(work); host.ended = exit; });
  if (!(await until(() => host.connectionId, 5000))) throw new Error(`no stream: ${JSON.stringify(host.ended)}`);
  return host;
}

const bad = [
  ["preview_navigate", {}], ["preview_navigate", { url: "http://localhost", target: { kind: "environment-port", port: 3000 } }], ["preview_navigate", { target: { kind: "environment-port", port: 70000 } }], ["preview_navigate", { url: "http://localhost", timeoutMs: 60001 }],
  ["preview_act", { action: "dance" }], ["preview_act", { action: "click", locator: "aria-ref=e1", modifiers: ["Shift"] }],
  ["preview_open", { tabId: "x", reuseExistingTab: false }], ["preview_act", { action: "click" }], ["preview_act", { action: "click", x: 1 }], ["preview_act", { action: "type", locator: "a", selector: "b", text: "" }], ["preview_act", { action: "type" }], ["preview_act", { action: "press" }], ["preview_act", { action: "scroll" }], ["preview_act", { action: "click", x: 1, y: 1, clickCount: 4 }],
  ["preview_wait_for", {}], ["preview_wait_for", { locator: "a", selector: "b" }], ["preview_evaluate", { expression: "  " }], ["preview_evaluate", {}], ["t3_preview_close", {}], ["preview_status", { tab: "x" }],
];

// Start with the unmodified browser permission, then turn it on explicitly.
const consent = { settings: { enableAgentBrowserAccess: true } };
const lab = await openLab(binary, port);
const rejected = (answer) => answer.refused || answer.failed || "";
const names = async (agent) => (await agent.ask("tools/list")).result.tools.map((t) => t.name).filter((n) => /preview/.test(n));
const actionFields = async (agent) => (await agent.ask("tools/list")).result.tools.find((t) => t.name === "preview_act")?.inputSchema.properties;
const sorted = (list) => JSON.stringify([...list].sort());
try {
  const off = await app(lab, "off", {});
  const [me, low] = await Promise.all([lab.agent("me"), lab.agent("low", "claude", { runtimeMode: "approval-required" })]);
  const blocked = await me.call("preview_act", { action: "upload", paths: ["a.txt"] });
  check("a connected app grants no browser access by default", (await names(me)).length === 0 && /Agent browser access/.test(rejected(blocked)) && !off.seen.length, blocked);
  off.stream.stop();
  await lab.must("server.updateSettings", { patch: consent.settings });
  await until(async () => (await names(me)).length === 0, 3000);
  check("without an app no browser tool is listed", (await names(me)).length === 0, await names(me));
  const none = await me.call("preview_status");
  check("and a call says what is missing", /connected local desktop app/.test(rejected(none)), none);

  const stranger = await app(lab, "elsewhere", {}, { environmentId: "another" });
  const wrongEnvironment = await me.call("preview_recording_start");
  check("an app of another environment lends nothing", (await names(me)).length === 0 && rejected(wrongEnvironment) && !stranger.seen.length, wrongEnvironment);
  stranger.stream.stop();
  const small = await app(lab, "small", {}, { supportedOperations: ["status"] });
  check("only what the app can do is listed", sorted(await names(me)) === sorted(["preview_status"]), await names(me));
  small.stream.stop();
  await until(async () => (await names(me)).length === 0, 3000);

  const limited = await app(lab, "limited", { drag: () => ({ value: null }) }, { supportedOperations: ["drag", "unknown", "recordingStart"] });
  const fields = await actionFields(me);
  check("an app with drag alone lists just drag and its fields", sorted(await names(me)) === sorted(["preview_act"]) && isDeepStrictEqual(fields?.action.enum, ["drag"]) &&
    fields.source && fields.target && !fields.paths && !fields.locator && !fields.button, fields);
  const drag = await me.call("preview_act", { action: "drag", source: "aria-ref=e2", target: "aria-ref=e7" });
  check("drag works without click or status and normalizes both refs", !rejected(drag) && limited.seen.length === 1 && isDeepStrictEqual(limited.last().input, { source: "e2", target: "e7" }), limited.seen);
  const foreign = await app(lab, "limited", {}, { environmentId: "another" });
  check("another environment using the same client ID cannot evict this app", isDeepStrictEqual((await actionFields(me))?.action.enum, ["drag"]) && !foreign.seen.length);
  foreign.stream.stop();
  const alternate = await app(lab, "alternate", {});
  const unavailable = await me.call("preview_act", { action: "upload", paths: ["a.txt"] });
  check("a pinned app cannot lend another window's actions", /supports upload/.test(rejected(unavailable)) && limited.seen.length === 1 && !alternate.seen.length &&
    isDeepStrictEqual((await actionFields(me))?.action.enum, ["drag"]), unavailable);
  limited.stream.stop();
  alternate.stream.stop();
  await until(async () => (await names(me)).length === 0, 3000);

  let tab = 0;
  const id = "browser-recording-fixture-1.mp4";
  const folder = join(lab.home, "userdata", "browser-artifacts");
  const path = join(folder, id);
  const timestamp = "2026-01-02T03:04:05.000Z";
  const artifact = { id, path, mimeType: "video/mp4", sizeBytes: 7, createdAt: timestamp };
  mkdirSync(folder, { recursive: true });
  writeFileSync(path, "fixture");
  const answers = {
    status: (r) => ({ value: page(r.tabId ?? null) }),
    open: (r) => ({ value: page(r.input.reuseExistingTab && r.tabId ? r.tabId : `tab-${++tab}`) }),
    navigate: (r) => ({ value: page(r.tabId, { url: r.input.url ?? "http://localhost:3000/" }) }),
    snapshot: (r) => ({ value: { url: "http://Shop.example/a", title: "Shop", loading: false, visibleText: "word ".repeat(9000), accessibilityTree: "- button \"Buy\" [ref=e1]\n".repeat(400), consoleEntries: [], networkEntries: [], actionTimeline: [], screenshot: { mimeType: "image/png", data: png.toString("base64"), width: 64, height: 64 } } }),
    click: (r) => (r.input.locator === "e9" ? { error: { _tag: "PreviewAutomationInvalidSelectorError", message: "Nothing on the page matches" } } : { value: null }),
    type: () => ({ value: null }), press: () => ({ value: null }), scroll: () => ({ value: null }), waitFor: () => ({ value: null }), close: () => ({ value: null }),
    hover: () => ({ value: null }), drag: () => ({ value: null }), upload: () => ({ value: null }), dialog: () => ({ value: null }),
    select: (r) => ({ value: { selected: r.input.values.map((v) => v === "Two" ? "2" : v) } }),
    resize: ({ tabId, input: { mode, width, height, preset } }) => ({ value: { tabId, setting: mode === "fill" ? { _tag: mode } : mode === "preset"
      ? { _tag: mode, width: 844, height: 390, presetId: preset } : { _tag: mode, width, height }, viewport: { width: width ?? 844, height: height ?? 390 } } }),
    setColorScheme: (r) => ({ value: { tabId: r.tabId, colorScheme: r.input.colorScheme } }),
    recordingStart: (r) => ({ value: { tabId: r.tabId, recording: true, startedAt: timestamp, recordingId: [host.environmentId, host.connectionId, r.requestId].join("/") } }),
    recordingStop: (r) => ({ value: { ...artifact, tabId: r.tabId } }),
    evaluate: (r) => ({ value: { big: "x".repeat(70000), list: [1, "é"], none: null, tab: { tabId: "tab-66" } }[r.input.expression] }),
  };
  const host = await app(lab, "desktop", answers);
  check("an app that connects brings the tools", sorted(await names(me)) === sorted(tools), await names(me));
  const allFields = await actionFields(me);
  check("the full desktop lists all eight page actions", isDeepStrictEqual(allFields?.action.enum, actions));
  check("selections and file pickers have their own limits", allFields?.values.maxItems === 100 && allFields?.paths.maxItems === 20 &&
    /user authorized/.test(allFields.paths.description) && !allFields.values.description?.includes("upload"), [allFields?.values, allFields?.paths]);
  const before = host.seen.length;
  for (const [name, input] of [...bad,
    ["preview_act", { action: "hover", x: 1 }], ["preview_act", { action: "hover", x: 1, y: 1, locator: "e2" }],
    ["preview_act", { action: "select", values: [] }], ["preview_act", { action: "select", selector: "a", values: Array(101).fill("a") }],
    ["preview_act", { action: "select", selector: "a", values: [1] }], ["preview_act", { action: "drag", source: "e1" }],
    ["preview_act", { action: "drag", source: "aria-ref=", target: "e2" }], ["preview_act", { action: "drag", source: "e1", target: "aria-ref=e" }],
    ["preview_act", { action: "upload", paths: [""] }], ["preview_act", { action: "upload", paths: Array(21).fill("a.txt") }],
    ["preview_act", { action: "upload", paths: [], selector: "a", locator: "b" }], ["preview_act", { action: "upload", paths: [42] }],
    ["preview_act", { action: "click", selector: "a", paths: ["a.txt"] }], ["preview_act", { action: "click", selector: "a", button: "right" }],
    ["preview_dialog", { accept: true, authChallengeId: "no" }], ["preview_dialog", {}], ["preview_set_appearance", { colorScheme: "purple" }],
    ["preview_resize", { mode: "fill", orientation: "landscape" }], ["preview_resize", { mode: "freeform", width: 400 }],
    ["preview_resize", { mode: "freeform", width: 3840, height: 3840 }], ["preview_resize", { mode: "preset", preset: "toaster" }],
    ["preview_resize", { mode: "freeform", width: 40, height: 500 }], ["preview_resize", { mode: "preset" }],
    ["preview_recording_start", { threadId: "low" }], ["preview_recording_stop", { path: "other.mp4" }], ["preview_recording_stop", { recordingId: "forged" }],
    ["preview_recording_start", { environmentId: "another" }], ["preview_recording_stop", { transferToEnvironment: true }],
  ]) {
    const reply = await me.call(name, input);
    check("invalid " + name + " " + JSON.stringify(input).slice(0, 80), Boolean(rejected(reply)), reply);
  }
  const duplicate = await me.raw('{"jsonrpc":"2.0","id":500,"method":"tools/call","params":{"name":"preview_act","arguments":{"action":"upload","paths":[],"paths":["a.txt"]}}}');
  check("a duplicate paths field cannot bypass validation", /only once/.test(duplicate.json?.error?.message), duplicate.json);
  check("no invalid request reached the app", host.seen.length === before, host.seen);
  await Promise.all([lab.agent("shown"), lab.agent("told", "claude")]);
  const taught = (id) => JSON.stringify(lab.prompts().find((p) => p.thread === id)?.context ?? "").includes("## Browser tools");
  await until(() => ["shown", "told"].every((id) => lab.prompts().some((p) => p.thread === id)), 5000);
  check("only agents that started with an app are told how to use it", taught("shown") && taught("told") && !taught("me") && !taught("low"), ["shown", "told", "me", "low"].map(taught));

  const opened = await me.call("preview_open", { url: "http://localhost:3000/x" });
  check("open answers with the tab", opened.tabId === "tab-1", opened);
  check("the app hears for which thread, and of no other", host.last().threadId === "me" && host.last().operation === "open" && host.last().tabId === undefined && host.last().input.reuseExistingTab === true && host.last().timeoutMs === 15000, host.last());
  const byPort = await me.call("preview_open", { target: { kind: "environment-port", port: 3000 }, url: "http://x", show: false });
  const [first, second] = host.seen.slice(-2);
  check("a dev server is opened, then its address loaded", byPort.tabId === "tab-1" && first.operation === "open" && first.input.url === undefined && first.input.open === false && first.tabId === "tab-1" && first.tabIdExplicit === false && second.operation === "navigate" && second.input.target.port === 3000 && second.tabId === "tab-1", [first, second]);
  await me.call("preview_open", { reuseExistingTab: false });
  await me.call("preview_status");
  check("a new tab becomes the one the agent works in", host.last().tabId === "tab-2", host.last());
  const clicked = await me.call("preview_act", { action: "click", locator: "aria-ref=e3", timeoutMs: 700 });
  const click = host.seen.findLast((r) => r.operation === "click");
  check("a click goes there, with the reference the app knows", click.tabId === "tab-2" && click.input.locator === "e3" && click.input.action === undefined && click.timeoutMs === 700, click);
  check("and shows the page it was on", clicked.toolIcon?.pageUrl === "http://localhost:3000/x", clicked);
  const hover = await me.call("preview_act", { action: "hover", locator: "aria-ref=e4" });
  check("hover uses the pinned tab and latest snapshot reference", !rejected(hover) && host.seen.at(-2)?.operation === "hover" && host.seen.at(-2)?.input.locator === "e4" && host.seen.at(-2)?.tabId === "tab-2", hover);
  const selected = await me.call("preview_act", { action: "select", selector: "#size", values: ["", "Two"] });
  check("select returns the values chosen by the app, including blank values", isDeepStrictEqual(selected.selected, ["", "2"]) && selected.toolIcon?.pageUrl === clicked.toolIcon.pageUrl, selected);
  const clear = await me.call("preview_act", { action: "select", locator: "aria-ref=e3", values: [] });
  check("empty values clear a native select", isDeepStrictEqual(clear.selected, []), clear);
  const choices = Array.from({ length: 100 }, (_, i) => String(i));
  check("a selection can take up to 100 values", isDeepStrictEqual((await me.call("preview_act", { action: "select", selector: "#many", values: choices })).selected, choices));
  const dragged = await me.call("preview_act", { action: "drag", source: "aria-ref=e1", target: "#bin", timeoutMs: 900 });
  check("drag keeps CSS targets and the requested timeout", !rejected(dragged) && host.seen.at(-2)?.operation === "drag" && host.seen.at(-2)?.timeoutMs === 900 &&
    isDeepStrictEqual(host.seen.at(-2)?.input, { source: "e1", target: "#bin", timeoutMs: 900 }), host.seen.at(-2));

  const fixture = join(lab.repo, "a.txt");
  const outside = join(lab.root, "outside.txt");
  writeFileSync(outside, "outside");
  mkdirSync(join(lab.repo, ".bloodcode"));
  writeFileSync(join(lab.repo, ".bloodcode", "private.txt"), "private");
  const invalidFiles = ["../outside.txt", outside, lab.work, lab.repo, ".bloodcode/private.txt", ".git/config", "missing", "a.txt\0more"];
  if (!windows) {
    symlinkSync(outside, join(lab.repo, "bad-link"));
    symlinkSync(join(lab.repo, ".bloodcode"), join(lab.repo, "private-link"));
    symlinkSync(lab.home, join(lab.repo, "app-link"));
    symlinkSync(fixture, join(lab.repo, "good-link"));
    invalidFiles.push("bad-link", "private-link/private.txt", "app-link/userdata/settings.json");
  }
  const upload = (paths, more = {}) => me.call("preview_act", { action: "upload", paths, ...more });
  const given = await upload([windows ? "a.txt" : "good-link"], { locator: "aria-ref=e6" });
  check("only the resolved project fixture reaches the file field", !rejected(given) && host.seen.at(-2)?.operation === "upload" &&
    isDeepStrictEqual(host.seen.at(-2)?.input, { locator: "e6", paths: [realpathSync(fixture)] }), host.seen.at(-2));
  const picker = await upload([fixture]);
  check("a picker can take an absolute fixture path", !rejected(picker) && isDeepStrictEqual(host.seen.at(-2)?.input, { paths: [fixture] }), picker);
  check("an empty array cancels the picker", !rejected(await upload([])) && isDeepStrictEqual(host.seen.at(-2)?.input, { paths: [] }));
  const sent = host.seen.length;
  for (const badPath of invalidFiles) {
    const reply = await upload(["a.txt", badPath]);
    check("the full batch fails for an invalid path " + JSON.stringify(badPath.split("/").at(-1)), /user-authorized regular files/.test(rejected(reply)), reply);
  }
  check("no file is sent when another path in the batch fails", host.seen.length === sent);

  const dialog = await me.call("preview_dialog", { accept: true, promptText: "" });
  check("dialog passes an empty prompt and returns the panel's new status", dialog.tabId === "tab-2" && host.seen.at(-2)?.operation === "dialog" &&
    isDeepStrictEqual(host.seen.at(-2)?.input, { accept: true, promptText: "" }) && host.last()?.operation === "status", dialog);
  for (const value of [{ mode: "fill" }, { mode: "freeform", width: 480, height: 320 }, { mode: "preset", preset: "iphone-12-pro", orientation: "landscape" }]) {
    const resized = await me.call("preview_resize", value);
    check("resize returns setting and measured viewport for " + value.mode, resized.setting?._tag === value.mode && resized.viewport?.width === (value.width ?? 844) &&
      host.seen.at(-2)?.operation === "resize" && isDeepStrictEqual(host.seen.at(-2)?.input, value), resized);
  }
  for (const colorScheme of ["dark", "light", "system"]) {
    const look = await me.call("preview_set_appearance", { colorScheme });
    check("appearance " + colorScheme + " returns the tab and applied setting", look.tabId === "tab-2" && look.colorScheme === colorScheme && host.seen.at(-2)?.operation === "setColorScheme", look);
  }
  for (const [operation, name, input, result] of [
    ["select", "preview_act", { action: "select", selector: "#size", values: ["Two"] }, { selected: [2] }],
    ["resize", "preview_resize", { mode: "fill" }, { tabId: "tab-2", setting: { _tag: "freeform" } }],
    ["setColorScheme", "preview_set_appearance", { colorScheme: "dark" }, { tabId: "tab-2", colorScheme: "light" }],
    ["recordingStart", "preview_recording_start", {}, { tabId: "tab-1", recording: true, startedAt: timestamp }],
  ]) {
    const saved = answers[operation];
    answers[operation] = () => ({ value: result });
    const wrong = await me.call(name, input);
    answers[operation] = saved;
    check("a malformed " + operation + " response fails and cannot change the active tab", /malformed/.test(rejected(wrong)) && (await me.call("preview_status")).tabId === "tab-2", wrong);
  }

  const started = await me.call("preview_recording_start");
  const recordingId = [host.environmentId, host.connectionId, host.seen.at(-2)?.requestId].join("/");
  check("recording start returns the tab, timestamp and size limit", started.tabId === "tab-2" && started.recording === true && started.startedAt === timestamp && started.maxSizeBytes === 50 * 1024 * 1024 &&
    !("recordingId" in started) && host.seen.at(-2)?.operation === "recordingStart", started);
  const beforeStop = host.seen.length;
  const otherThread = await low.call("preview_recording_stop", { tabId: "tab-2" });
  const otherTab = await me.call("preview_recording_stop", { tabId: "tab-1" });
  check("a recording belongs to this thread and tab", /no recording/.test(rejected(otherThread)) && /no recording/.test(rejected(otherTab)) && host.seen.length === beforeStop, [otherThread, otherTab]);
  const { toolIcon, ...stopped } = await me.call("preview_recording_stop");
  check("stop returns the validated local result without a transfer", toolIcon?.pageUrl === clicked.toolIcon.pageUrl && isDeepStrictEqual(stopped, { ...artifact, tabId: "tab-2" }) &&
    host.seen.at(-2)?.operation === "recordingStop" && host.seen.at(-2)?.timeoutMs === 120000 && isDeepStrictEqual(host.seen.at(-2)?.input, { recordingId }), stopped);
  check("a recording cannot be claimed twice", /no recording/.test(rejected(await me.call("preview_recording_stop"))));
  const start = answers.recordingStart;
  for (const id of [undefined, recordingId]) {
    answers.recordingStart = (r) => ({ value: { ...start(r).value, recordingId: id } });
    const old = await me.call("preview_recording_start");
    const before = host.seen.length;
    const denied = await me.call("preview_recording_stop");
    check("a missing or stale recording identity cannot authorize a stop", old.recording && /no recording/.test(rejected(denied)) && before === host.seen.length, denied);
  }
  answers.recordingStart = start;
  const stop = answers.recordingStop;
  for (const patch of [{ path: outside }, { sizeBytes: 8 }, { tabId: "another" }, { uploadedAttachmentId: "foreign" }]) {
    await me.call("preview_recording_start");
    answers.recordingStop = (r) => ({ value: { ...stop(r).value, ...patch } });
    const response = await me.call("preview_recording_stop");
    check("untrusted recording " + Object.keys(patch)[0] + " is rejected", /malformed|valid local MP4/.test(rejected(response)) && !response.path, response);
  }
  answers.recordingStop = stop;
  for (const [input, operation] of [[{ action: "type", text: "", clear: true }, "type"], [{ action: "press", key: "Enter", modifiers: ["Shift"] }, "press"], [{ action: "scroll", deltaY: 5 }, "scroll"]]) {
    await me.call("preview_act", input);
    check(`${operation} arrives`, host.seen.at(-2).operation === operation, host.seen.at(-2));
  }
  const missed = await me.call("preview_act", { action: "click", locator: "aria-ref=e9" });
  check("a failure names its cause and the way on", /Nothing on the page matches\. Use aria-ref/.test(missed.failed), missed);
  check("evaluate wraps what it gets", JSON.stringify((await me.call("preview_evaluate", { expression: "list" })).value) === '[1,"é"]' && (await me.call("preview_evaluate", { expression: "none" })).value === null);
  check("and refuses what is too long", /larger than 64000 bytes/.test((await me.call("preview_evaluate", { expression: "big" })).failed));
  await me.call("preview_evaluate", { expression: "tab" });
  await me.call("preview_wait_for", { text: "X" });
  check("a page cannot choose the agent's tab", host.seen.at(-2).operation === "waitFor" && host.seen.at(-2).tabId === "tab-2", host.seen.at(-2));

  const shown = (await me.ask("tools/call", { name: "preview_snapshot", arguments: {} })).result;
  check("a page is cut to fit, without its picture", JSON.stringify(shown.structuredContent).length < 21000 && shown.structuredContent.omitted.length > 0 && !JSON.stringify(shown).includes(png.toString("base64").slice(0, 60)) && shown.structuredContent.screenshot.width === 64, shown.structuredContent.omitted);
  const seen = (await me.ask("tools/call", { name: "preview_snapshot", arguments: { includeImage: true } })).result;
  check("the picture comes when asked for", seen.content.at(-1).type === "image" && seen.content.at(-1).data === png.toString("base64"));
  const { screenshotPath } = await me.call("preview_snapshot", { save: true });
  check("or is saved in the disposable home", screenshotPath?.startsWith(join(lab.home, "userdata", "browser-artifacts", "browser-screenshot-shop-example-")) && existsSync(screenshotPath) && readFileSync(screenshotPath).equals(png), screenshotPath);

  // Another thread, with its own tab and fewer rights.
  await low.call("preview_status");
  check("another thread gets no tab of this one", host.last().threadId === "low" && host.last().tabId === undefined, host.last());
  await me.call("t3_preview_close", { tabId: "tab-2" });
  await me.call("preview_status");
  check("a closed tab is forgotten", host.last().tabId === undefined, host.last());

  // Nobody else can answer, and nobody twice.
  answers.status = () => undefined;
  const asked = host.seen.length;
  const waiting = me.call("preview_status");
  const request = await until(() => host.seen[asked], 3000);
  await host.respond(request, { ok: true, result: page("evil") }, "wrong");
  await host.respond(request, { ok: true, result: page("evil") }, host.connectionId, "someone");
  await host.respond({ requestId: "preview-0" }, { ok: true, result: page("evil") });
  await host.respond(request, { ok: true, result: page("tab-7") });
  await host.respond(request, { ok: true, result: page("evil") });
  check("only the app that was asked can answer", (await waiting).tabId === "tab-7");

  // A second window opens; the agent stays with the first until that one leaves.
  const later = await app(lab, "second", { status: () => ({ value: page("tab-90") }) });
  answers.status = (r) => ({ value: page(r.tabId ?? null) });
  check("an agent stays with its app", (await me.call("preview_status")).tabId === "tab-7");
  check("the original connection owns a recording", (await me.call("preview_recording_start")).tabId === "tab-7");
  answers.scroll = () => undefined;
  const lost = me.call("preview_act", { action: "scroll", deltaY: 1 });
  await until(() => host.last().operation === "scroll", 3000);
  host.stream.stop();
  check("a call ends when its app leaves", /disconnected during scroll/.test((await lost).failed));
  check("then the other app takes over", (await me.call("preview_status")).tabId === "tab-90");
  const stale = await me.call("preview_recording_stop", { tabId: "tab-7" });
  check("the replacement app never gets the previous app's recording stop", /no recording/.test(rejected(stale)) && !later.seen.some((r) => r.operation === "recordingStop"), stale);
  const again = await app(lab, "second", { waitFor: () => undefined, status: () => ({ value: page("tab-91") }) });
  check("an app that comes back replaces itself", (await me.call("preview_status")).tabId === "tab-91");
  const late = await me.call("preview_wait_for", { text: "never", timeoutMs: 300 });
  check("an app that does not answer is told to connect again", /timed out after 300ms/.test(late.failed) && (await until(() => again.ended, 2000))?._tag === "Success", [late, again.ended]);

  // The user's switch.
  const last = await app(lab, "third", { status: () => ({ value: { url: "x" } }) });
  check("a malformed answer is a failure", /malformed/.test((await me.call("preview_status")).failed));
  await lab.must("server.updateSettings", { patch: { projectSettingsOverrides: { p: { enableAgentBrowserAccess: false } } } });
  const count = last.seen.length;
  const refused = await me.call("preview_status");
  const revoked = await upload(["a.txt"]);
  check("switched off, the tools are gone and nothing reaches the app", (await names(me)).length === 0 && /Agent browser access/.test(rejected(refused)) &&
    /Agent browser access/.test(rejected(revoked)) && last.seen.length === count, refused);
  await lab.must("server.updateSettings", { patch: { projectSettingsOverrides: { p: { enableAgentBrowserAccess: true } } } });
  check("and come back", (await names(me)).length === tools.length);
  lab.go("end-me");
  await lab.settled("me", (p) => p.runs.every((r) => r.status === "completed"));
  for (const [name, input] of [["preview_open", {}], ["preview_act", { action: "upload", paths: ["a.txt"] }], ["preview_recording_start", {}]]) {
    const act = await me.call(name, input);
    check("an agent whose turn is over cannot call " + name, Boolean(rejected(act)) && last.seen.length === count, act);
  }
} catch (error) { check("the check ran to its end", false, error.stack); }
await lab.stop();
if (!compare) finish(lab.root);

// The official server owns a browser that would start for a good call, so it only gets bad ones.
const theirs = await openLab(official, Number(port) + 1);
let ours;
try {
  ours = await openLab(binary, port, consent);
  const [a, b] = await Promise.all([ours.agent("me"), theirs.agent("me")]);
  const host = await app(ours, "desktop", {});
  for (const [name, input] of bad) {
    const [x, y] = await Promise.all([a.call(name, input), b.call(name, input)]);
    const same = JSON.stringify(x).replaceAll(" | null", "") === JSON.stringify(y).replaceAll(" | null", "");
    check(`alike: ${name} ${JSON.stringify(input)}`, same, `ours ${JSON.stringify(x)} theirs ${JSON.stringify(y)}`);
  }
  const listed = async (who) => Object.fromEntries((await who.ask("tools/list")).result.tools.filter((t) => tools.includes(t.name)).map((t) => [t.name, t]));
  const [mine, whole] = await Promise.all([listed(a), listed(b)]);
  for (const name of tools) check(`listed alike: ${name}`, isDeepStrictEqual(mine[name], whole[name] && changed(whole[name])), `ours ${JSON.stringify(mine[name])} theirs ${JSON.stringify(whole[name] && changed(whole[name]))}`);
  check("a bad call never reaches the app", host.seen.length === 0, host.seen);
} catch (error) { check("the comparison ran to its end", false, error.stack); }
await ours?.stop();
await theirs.stop();
finish(lab.root);
