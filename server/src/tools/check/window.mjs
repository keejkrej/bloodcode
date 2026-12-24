// An agent of our server uses the browser panel of our own app, in a window nobody sees: both halves
// of the browser tools at once. Only on a Mac, with the app built from this checkout.
// The panel advertises the same tools and actions as the full stand-in in browser.mjs.
// This smoke test drives a local page. The stand-in tests uploads and recordings with disposable fixtures.
// usage: node window.mjs T3 APP [PORT]
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { openLab } from "./lab.mjs";
import { offered } from "../catalog.gen.mjs";
import { check, finish, until } from "../../../../tools/test-server.mjs";

const [binary, app, port = "4521"] = process.argv.slice(2);
if (!app) throw new Error("usage: node window.mjs T3 APP [PORT]");
const html = `<!doctype html><title>Shop</title><h1>Shop</h1><button id=buy onclick="document.title='Bought';this.textContent='Done'">Buy</button><input id=name aria-label=Name onkeydown="if(event.key==='Enter')document.body.dataset.sent=this.value">`;
const site = createServer((_, r) => r.end(html)).listen(0, "127.0.0.1");
await until(() => site.address());
const url = `http://127.0.0.1:${site.address().port}/`;
const lab = await openLab(binary, port, { settings: { enableAgentBrowserAccess: true } });
const preview = (name) => name.startsWith("preview_") || name === "t3_preview_close";
const expected = offered.filter(preview).sort();
const actions = ["click", "type", "hover", "select", "drag", "upload", "press", "scroll"];
let shown;
try {
  const me = await lab.agent("me");
  const out = join(lab.root, "window");
  mkdirSync(join(out, "project"), { recursive: true });
  shown = spawn(app, ["--base-dir", lab.home, "--t3", binary, "--port", port, "--server-test", out, "--project", join(out, "project")], { env: { ...process.env, T3CODE_HOME: lab.home, BLOODCODE_HOME: lab.home } });
  let said = "";
  for (const s of [shown.stdout, shown.stderr]) s.on("data", (d) => (said += d));
  shown.on("exit", (code) => (said += `\nexit ${code}`));
  const listed = async () => (await me.ask("tools/list")).result.tools.filter((t) => preview(t.name));
  const ready = await until(async () => {
    const tools = await listed();
    const act = tools.find((t) => t.name === "preview_act");
    return isDeepStrictEqual(tools.map((t) => t.name).sort(), expected) && isDeepStrictEqual(act?.inputSchema.properties.action.enum, actions);
  }, 15000);
  check("the app lends its panel with all supported tools and actions", ready, [(await listed()).map((t) => t.name), said]);
  const step = async (name, input, test, as) => { const got = await me.call(name, input); check(as, test(got), got); return got; };
  const succeeded = (g) => !g.failed && !g.refused;
  await step("preview_status", {}, (g) => g.available === true && g.tabId === null, "no tab yet");
  const { tabId } = await step("preview_open", { url }, (g) => g.tabId, "a page opens");
  await step("preview_wait_for", { selector: "#buy" }, succeeded, "waits for the button");
  const shot = await step("preview_snapshot", {}, (g) => /Buy/.test(JSON.stringify(g)), "the snapshot has the button");
  const ref = /Buy[^\n]*?\[ref=(e\d+)\]/.exec(JSON.stringify(shot).replaceAll("\\n", "\n"))?.[1];
  await step("preview_act", { action: "click", locator: `aria-ref=${ref}` }, succeeded, `clicks ${ref}`);
  await step("preview_evaluate", { expression: "document.title" }, (g) => JSON.stringify(g).includes("Bought"), "the click arrived");
  await step("preview_act", { action: "type", selector: "#name", text: "Ann" }, succeeded, "types");
  await step("preview_act", { action: "press", key: "Enter" }, succeeded, "presses Enter");
  await step("preview_evaluate", { expression: "document.body.dataset.sent" }, (g) => JSON.stringify(g).includes("Ann"), "both arrived");
  await step("preview_act", { action: "click", selector: "#nope", timeoutMs: 1500 }, (g) => g.failed, "a click on nothing fails");
  await step("t3_preview_close", { tabId }, succeeded, "closes the tab");
  await step("preview_status", {}, (g) => g.tabId === null, "and it is gone");
  shown.kill();
  check("the tools leave with the app", await until(async () => (await listed()).length === 0, 8000), said);
} catch (error) { check("the check ran to its end", false, error.stack); }
if (shown && shown.exitCode === null) shown.kill();
site.close();
await lab.stop();
finish(lab.root);
