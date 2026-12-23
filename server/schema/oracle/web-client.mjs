// Drives the official web client in a private headless Chrome against any server, as a user would.
// usage: node web-client.mjs ORIGIN PAIRING_TOKEN_FILE OUT_DIR [ACTION ...]
// Actions: go=PATH, tap=LABEL, type=TEXT, key=Enter|Escape, wait=MS, look=NAME (page text and a screenshot).
// Ends with the calls the client made and how each went, HTTP answers, and page errors.
// CHROME names the browser when it is not Google Chrome in /Applications.
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
const [origin, tok, out, ...acts] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const profile = mkdtempSync(join(out, "profile-"));
const chrome = spawn(process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "--use-mock-keychain", "--window-size=1400,900", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
const url = await new Promise((ok, no) => { let s = ""; chrome.stderr.on("data", (d) => { s += d; const m = s.match(/ws:\/\/\S+/); if (m) ok(m[0]); }); setTimeout(() => no(new Error("chrome did not start " + s.slice(0, 300))), 15000); });
const ws = new WebSocket(url); await new Promise((r) => (ws.onopen = r));
let n = 0; const wait = new Map(); const sockets = []; const errors = []; const http = [];
ws.onmessage = (m) => { const j = JSON.parse(m.data); if (j.id) { wait.get(j.id)?.(j); return; }
  if (j.method === "Network.webSocketFrameSent") sockets.push(["out", j.params.response.payloadData]);
  if (j.method === "Network.webSocketFrameReceived") sockets.push(["in", j.params.response.payloadData]);
  if (j.method === "Network.responseReceived" && j.params.response.url.includes("/api/")) http.push([j.params.response.status, j.params.response.url.replace(origin, "")]);
  if (j.method === "Runtime.exceptionThrown") errors.push(j.params.exceptionDetails.exception?.description ?? j.params.exceptionDetails.text);
  if (j.method === "Runtime.consoleAPICalled" && j.params.type === "error") errors.push(j.params.args.map((a) => a.value ?? a.description).join(" ")); };
const raw = (method, params = {}, sessionId) => new Promise((r) => { const id = ++n; wait.set(id, r); ws.send(JSON.stringify({ id, method, params, sessionId })); });
const { result: { targetId } } = await raw("Target.createTarget", { url: "about:blank" });
const { result: { sessionId } } = await raw("Target.attachToTarget", { targetId, flatten: true });
const cdp = (m, p) => raw(m, p, sessionId);
for (const d of ["Page", "Network", "Runtime"]) await cdp(`${d}.enable`);
const js = async (e) => (await cdp("Runtime.evaluate", { expression: e, awaitPromise: true, returnByValue: true })).result?.result?.value;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let shot = 0;
const look = async (name) => { const r = await cdp("Page.captureScreenshot", { format: "png" }); writeFileSync(join(out, `${++shot}-${name}.png`), Buffer.from(r.result.data, "base64")); console.log(`--- ${shot}-${name}: ${await js("location.pathname")}\n${(await js("document.body.innerText") ?? "").split("Settled\n").pop().slice(0, 1500)}`); };
await cdp("Page.navigate", { url: `${origin}/pair#token=${readFileSync(tok, "utf8").trim()}` });
await sleep(6000); await look("start");
for (const a of acts) {
  const [kind, ...rest] = a.split("="); const v = rest.join("=");
  if (kind === "go") await cdp("Page.navigate", { url: origin + v });
  if (kind === "type") { await js(`(()=>{const e=document.querySelector('[contenteditable=true],textarea,input[type=text]');e?.focus()})()`); await cdp("Input.insertText", { text: v }); }
  if (kind === "key") { const code = { Enter: 13, Escape: 27 }[v]; for (const type of ["keyDown", "keyUp"]) await cdp("Input.dispatchKeyEvent", { type, key: v, code: v, windowsVirtualKeyCode: code, text: type === "keyDown" && v === "Enter" ? "\r" : undefined }); }
  if (kind === "tap") {
    const find = (want) => {
      const all = [...document.querySelectorAll("[data-thread-item],button,a,[role=button],[role=menuitem],[role=option]")].filter((x) => x.offsetParent);
      const hits = all.filter((x) => (x.innerText || "").split("\n").some((l) => l.trim() === want) || (x.getAttribute("aria-label") || "").startsWith(want));
      const e = hits.sort((a, b) => a.innerText.length - b.innerText.length)[0];
      if (!e) return null;
      e.scrollIntoView({ block: "nearest" });
      const b = e.getBoundingClientRect();
      return [b.x + b.width / 2, b.y + b.height / 2];
    };
    const at = await js(`(${find})(${JSON.stringify(v)})`);
    console.log("tap", v, JSON.stringify(at));
    if (at) for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await cdp("Input.dispatchMouseEvent", { type, x: at[0], y: at[1], button: type === "mouseMoved" ? "none" : "left", clickCount: 1 });
  }
  if (kind === "wait") await sleep(Number(v)); else await sleep(1000);
  if (kind === "look") await look(v);
}
await look("end");
const calls = new Map(); const names = new Map();
for (const [dir, text] of sockets) for (const m of [].concat((() => { try { return JSON.parse(text); } catch { return []; } })())) {
  if (dir === "out" && m._tag === "Request") { names.set(String(m.id), m.tag); calls.set(m.tag, calls.get(m.tag) ?? "open"); }
  if (dir === "in" && m._tag === "Exit") { const t = names.get(String(m.requestId)); calls.set(t, m.exit?._tag === "Success" ? "ok" : "FAILED " + JSON.stringify(m.exit).slice(0, 160)); }
  if (dir === "in" && m._tag === "Chunk") { const t = names.get(String(m.requestId)); if (calls.get(t) === "open") calls.set(t, "streaming"); } }
console.log("RPC"); for (const [k, v] of calls) console.log("  ", k, v);
console.log("HTTP"); for (const h of new Set(http.map((h) => h.join(" ")))) console.log("  ", h.slice(0, 160));
console.log("ERRORS", errors.length); for (const e of new Set(errors)) console.log("  ", e.slice(0, 300));
chrome.kill(); await new Promise((r) => chrome.on("exit", r)); process.exit(0);
