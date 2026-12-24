// A headless Chrome of our own, driven over its debugging protocol. It is used by `check.mjs`.
import { spawn } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const MAC = process.platform === "darwin"
const CHROME = process.env.CHROME ?? (MAC ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : "google-chrome")

export async function open({ width = 1280, height = 860, scale = 2, args = [], env } = {}) {
  const profile = mkdtempSync(join(tmpdir(), "t3-web-chrome-"))
  const chrome = spawn(CHROME, [
    "--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check",
    "--use-mock-keychain", "--mute-audio", "--disable-background-networking", "--disable-component-update", "--disable-sync",
    `--window-size=${width},${height}`, ...args, "about:blank",
  ], { env, stdio: ["ignore", "ignore", "pipe"] })
  const gone = new Promise((r) => chrome.on("exit", r)), end = () => chrome.kill()
  process.on("exit", end)
  const close = async () => { chrome.kill(); await gone; process.off("exit", end); rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }) }
  try {
    const url = await new Promise((ok, no) => {
      let said = ""
      chrome.stderr.on("data", (d) => { said += d; const m = said.match(/ws:\/\/\S+/); if (m) ok(m[0]) })
      setTimeout(() => no(new Error("Chrome did not start")), 20000).unref()
    })
    const ws = new WebSocket(url)
    await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no })
    let n = 0
    const waiting = new Map(), errors = [], requests = [], heard = []
    const raw = (method, params = {}, sessionId) => new Promise((ok, no) => {
      const id = ++n
      // An answer can get lost, and a check must end all the same.
      const late = setTimeout(() => { waiting.delete(id); no(new Error(`Chrome did not answer ${method} ${JSON.stringify(params).slice(0, 200)}`)) }, 30000)
      waiting.set(id, [(r) => { clearTimeout(late); ok(r) }, (e) => { clearTimeout(late); no(e) }])
      ws.send(JSON.stringify({ id, method, params, sessionId }))
    })
    ws.onmessage = (m) => {
      const j = JSON.parse(m.data)
      if (j.id) { const w = waiting.get(j.id); waiting.delete(j.id); if (!w) return; if (j.error) w[1](new Error(j.error.message)); else w[0](j.result); return }
      const p = j.params
      for (const [what, f] of heard) if (what === j.method) f(p)
      if (j.method === "Network.requestWillBeSent") requests.push(p.request.url)
      if (j.method === "Network.webSocketCreated") requests.push(p.url)
      if (j.method === "Runtime.exceptionThrown") errors.push(p.exceptionDetails.exception?.description ?? p.exceptionDetails.text)
      if (j.method === "Runtime.consoleAPICalled" && p.type === "error") errors.push(p.args.map((a) => a.value ?? a.description).join(" "))
      if (j.method === "Log.entryAdded" && p.entry.level === "error") errors.push(`${p.entry.text} ${p.entry.url ?? ""}`)
    }
    const { targetId } = await raw("Target.createTarget", { url: "about:blank" })
    const { sessionId } = await raw("Target.attachToTarget", { targetId, flatten: true })
    const cdp = (method, params) => raw(method, params, sessionId)
    for (const d of ["Page", "Network", "Runtime", "Log"]) await cdp(`${d}.enable`)
    const size = (w, h, s = scale, mobile = false) => cdp("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: s, mobile })
    await size(width, height)
    const js = async (expression) => {
      const r = await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: true })
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text)
      return r.result.value
    }
    const mouse = async (x, y, button = "left") => {
      await cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x, y })
      for (const type of ["mousePressed", "mouseReleased"]) await cdp("Input.dispatchMouseEvent", { type, x, y, button, clickCount: 1 })
    }
    const CODES = { Enter: 13, Escape: 27, Tab: 9, Backspace: 8, ArrowDown: 40, ArrowUp: 38 }
    // 4 is Command. Elsewhere shortcuts have Control in its place.
    const key = async (name, wanted = 0) => {
      const modifiers = !MAC && wanted & 4 ? wanted - 4 | 2 : wanted
      const code = CODES[name] ?? name.toUpperCase().charCodeAt(0)
      const p = { key: name, code: CODES[name] ? name : `Key${name.toUpperCase()}`, windowsVirtualKeyCode: code, modifiers }
      await cdp("Input.dispatchKeyEvent", { type: "keyDown", ...p, text: name === "Enter" ? "\r" : undefined })
      await cdp("Input.dispatchKeyEvent", { type: "keyUp", ...p })
    }
    return {
      cdp, js, mouse, key, size, errors, requests, close,
      on: (what, f) => heard.push([what, f]),
      go: (url) => cdp("Page.navigate", { url }),
      type: (text) => cdp("Input.insertText", { text }),
      wheel: (x, y, deltaY) => cdp("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX: 0, deltaY }),
      shot: async (path) => writeFileSync(path, Buffer.from((await cdp("Page.captureScreenshot", { format: "png" })).data, "base64")),
    }
  } catch (e) { await close(); throw e }
}
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
