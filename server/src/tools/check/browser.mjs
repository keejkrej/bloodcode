// The browser tools, with a stand-in for the app that lends its panel over the real socket, and what
// both servers say to a call that no browser is needed for.
// usage: node browser.mjs T3 [PORT]     ours on PORT (4501), the official server on the next
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { official, openLab } from "./lab.mjs";
import { mcp } from "./mcp.mjs";
import { changed } from "../catalog.gen.mjs";
import { check, finish, pause, twoColours, until } from "../../../../tools/test-server.mjs";

const [binary, port = "4501"] = process.argv.slice(2);
if (!binary) throw new Error("usage: node browser.mjs T3 [PORT]");
const can = ["status", "open", "navigate", "snapshot", "click", "type", "press", "scroll", "evaluate", "waitFor", "close"];
const tools = ["preview_status", "preview_open", "preview_navigate", "preview_act", "preview_evaluate", "preview_wait_for", "preview_snapshot", "t3_preview_close"];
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
  stream.ended.then((exit) => { host.ended = exit; });
  if (!(await until(() => host.connectionId, 5000))) throw new Error(`no stream: ${JSON.stringify(host.ended)}`);
  return host;
}

const bad = [
  ["preview_navigate", {}], ["preview_navigate", { url: "http://localhost", target: { kind: "environment-port", port: 3000 } }], ["preview_navigate", { target: { kind: "environment-port", port: 70000 } }], ["preview_navigate", { url: "http://localhost", timeoutMs: 60001 }],
  ["preview_act", { action: "dance" }], ["preview_act", { action: "click", locator: "aria-ref=e1", modifiers: ["Shift"] }],
  ["preview_open", { tabId: "x", reuseExistingTab: false }], ["preview_act", { action: "click" }], ["preview_act", { action: "click", x: 1 }], ["preview_act", { action: "type", locator: "a", selector: "b", text: "" }], ["preview_act", { action: "type" }], ["preview_act", { action: "press" }], ["preview_act", { action: "scroll" }], ["preview_act", { action: "click", x: 1, y: 1, clickCount: 4 }],
  ["preview_wait_for", {}], ["preview_wait_for", { locator: "a", selector: "b" }], ["preview_evaluate", { expression: "  " }], ["preview_evaluate", {}], ["t3_preview_close", {}], ["preview_status", { tab: "x" }],
];

// The checks below exercise browser controls with explicit consent in a disposable home.
const consent = { settings: { enableAgentBrowserAccess: true } };
const lab = await openLab(binary, port, consent);
const other = openLab(official, Number(port) + 1);
const names = async (agent) => (await agent.ask("tools/list")).result.tools.map((t) => t.name).filter((n) => /preview/.test(n));
const sorted = (list) => JSON.stringify([...list].sort());
try {
  const [me, low] = await Promise.all([lab.agent("me"), lab.agent("low", "claude", { runtimeMode: "approval-required" })]);
  check("without an app no browser tool is listed", (await names(me)).length === 0, await names(me));
  const none = await me.call("preview_status");
  check("and a call says what is missing", /No connected T3 Code app/.test(none.failed), none);

  const stranger = await app(lab, "elsewhere", {}, { environmentId: "another" });
  check("an app of another environment lends nothing", (await names(me)).length === 0);
  stranger.stream.stop();
  const small = await app(lab, "small", {}, { supportedOperations: ["status"] });
  check("only what the app can do is listed", sorted(await names(me)) === sorted(["preview_status"]), await names(me));
  small.stream.stop();
  await until(async () => (await names(me)).length === 0, 3000);

  let tab = 0;
  const answers = {
    status: (r) => ({ value: page(r.tabId ?? null) }),
    open: (r) => ({ value: page(r.input.reuseExistingTab && r.tabId ? r.tabId : `tab-${++tab}`) }),
    navigate: (r) => ({ value: page(r.tabId, { url: r.input.url ?? "http://localhost:3000/" }) }),
    snapshot: (r) => ({ value: { url: "http://Shop.example/a", title: "Shop", loading: false, visibleText: "word ".repeat(9000), accessibilityTree: "- button \"Buy\" [ref=e1]\n".repeat(400), consoleEntries: [], networkEntries: [], actionTimeline: [], screenshot: { mimeType: "image/png", data: png.toString("base64"), width: 64, height: 64 } } }),
    click: (r) => (r.input.locator === "e9" ? { error: { _tag: "PreviewAutomationInvalidSelectorError", message: "Nothing on the page matches" } } : { value: null }),
    type: () => ({ value: null }), press: () => ({ value: null }), scroll: () => ({ value: null }), waitFor: () => ({ value: null }), close: () => ({ value: null }),
    evaluate: (r) => ({ value: { big: "x".repeat(70000), list: [1, "é"], none: null, tab: { tabId: "tab-66" } }[r.input.expression] }),
  };
  const host = await app(lab, "desktop", answers);
  check("an app that connects brings the tools", sorted(await names(me)) === sorted(tools), await names(me));
  await Promise.all([lab.agent("shown"), lab.agent("told", "claude")]);
  const taught = (id) => JSON.stringify(lab.prompts().find((p) => p.thread === id)?.context ?? "").includes("## T3 Code browser");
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
  check("or is saved in T3's own folder", screenshotPath?.startsWith(join(lab.home, "userdata", "browser-artifacts", "browser-screenshot-shop-example-")) && existsSync(screenshotPath) && readFileSync(screenshotPath).equals(png), screenshotPath);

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
  answers.scroll = () => undefined;
  const lost = me.call("preview_act", { action: "scroll", deltaY: 1 });
  await until(() => host.last().operation === "scroll", 3000);
  host.stream.stop();
  check("a call ends when its app leaves", /disconnected during scroll/.test((await lost).failed));
  check("then the other app takes over", (await me.call("preview_status")).tabId === "tab-90");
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
  check("switched off, the tools are gone and nothing reaches the app", (await names(me)).length === 0 && /browser preview tools are off/.test(refused.failed) && last.seen.length === count, refused);
  await lab.must("server.updateSettings", { patch: { projectSettingsOverrides: { p: { enableAgentBrowserAccess: true } } } });
  check("and come back", (await names(me)).length === tools.length);
  lab.go("end-me");
  await lab.settled("me", (p) => p.runs.every((r) => r.status === "completed"));
  const act = await me.call("preview_open", {});
  check("an agent whose turn is over opens nothing", act.failed && last.seen.every((r) => r.operation !== "open"), act);
} catch (error) { check("the check ran to its end", false, error.stack); }
await lab.stop();

// The official server owns a browser that would start for a good call, so it only gets bad ones.
const theirs = await other;
try {
  const ours = await openLab(binary, port, consent);
  const [a, b] = await Promise.all([ours.agent("me"), theirs.agent("me")]);
  const host = await app(ours, "desktop", {});
  for (const [name, input] of bad) {
    const [x, y] = await Promise.all([a.call(name, input), b.call(name, input)]);
    const same = JSON.stringify(x).replaceAll(" | null", "") === JSON.stringify(y).replaceAll(" | null", "").replace(/\\*"(hover|select|drag|upload)\\*" \| /g, "");
    check(`alike: ${name} ${JSON.stringify(input)}`, same, `ours ${JSON.stringify(x)} theirs ${JSON.stringify(y)}`);
  }
  const listed = async (who) => Object.fromEntries((await who.ask("tools/list")).result.tools.filter((t) => tools.includes(t.name)).map((t) => [t.name, t]));
  const [mine, whole] = await Promise.all([listed(a), listed(b)]);
  for (const name of tools) check(`listed alike: ${name}`, isDeepStrictEqual(mine[name], whole[name] && changed(whole[name])), `ours ${JSON.stringify(mine[name])} theirs ${JSON.stringify(whole[name] && changed(whole[name]))}`);
  check("a bad call never reaches the app", host.seen.length === 0, host.seen);
  await ours.stop();
} catch (error) { check("the comparison ran to its end", false, error.stack); }
await theirs.stop();
finish(lab.root);
