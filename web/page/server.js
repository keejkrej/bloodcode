// Talking to the T3 server this page came from. The browser holds the session in a cookie that no
// script can read; the pairing code is used once and never kept, shown or logged.
const NOT_THERE = "The T3 server is not answering."

/** Takes the pairing code out of the address, so it is in no history entry, bookmark or picture. */
export function takeCode() {
  const code = new URLSearchParams(location.hash.slice(1)).get("token") ?? ""
  if (code || location.pathname === "/pair") history.replaceState(null, "", "/")
  return code
}

/** "yes" with a session, "no" without one, "gone" when nothing answers. */
export async function signedIn() {
  try {
    const r = await fetch("/api/auth/session", { cache: "no-store", signal: AbortSignal.timeout(10000) })
    return r.ok ? ((await r.json()).authenticated ? "yes" : "no") : "gone"
  } catch { return "gone" }
}

/** Trades a pairing code for a session; the reason in words when that fails. */
export async function pair(code) {
  try {
    const r = await fetch("/api/auth/browser-session", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ credential: code }), signal: AbortSignal.timeout(15000) })
    if (r.ok) return ""
    return r.status === 400 || r.status === 401 || r.status === 403 ? "This pairing code is wrong, used or too old. Make a new one with: t3 auth pairing create" : `The server answered ${r.status}.`
  } catch { return NOT_THERE }
}

/** One socket at a time; `came(kind, ...)` hears "open", "frame" and "closed" with how and why. */
export class Socket {
  constructor(came) { this.came = came; this.ws = null }
  open() {
    this.close()
    const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws?orchestrationProtocol=2&frameParts=1`)
    let up = false
    const slow = setTimeout(() => ws.close(), 15000)
    this.ws = ws
    ws.onopen = () => { clearTimeout(slow); if (this.ws === ws) { up = true; this.came("open") } }
    ws.onmessage = (m) => { if (this.ws === ws && typeof m.data === "string") this.came("frame", m.data) }
    ws.onclose = async () => {
      clearTimeout(slow)
      if (this.ws !== ws) return
      // A browser does not say why a socket was refused, so the server is asked.
      const state = up ? "" : await signedIn()
      if (this.ws !== ws) return
      this.ws = null
      if (up) this.came("closed", 0, "")
      else if (state === "no") this.came("closed", 2, "This browser is not paired with the T3 server any more.")
      else this.came("closed", 1, state === "yes" ? "The T3 server did not open the socket." : NOT_THERE)
    }
  }
  send(text) { if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(text) }
  close() { const ws = this.ws; this.ws = null; ws?.close() }
}

/** One request for the app: `[status, text or Blob]`, with status 0 and the reason without an answer. */
export async function request(method, path, headers, body, keep) {
  if (!path.startsWith("/") || path.startsWith("//")) return [0, "The request is malformed."]
  try {
    const r = await fetch(path, { method, headers, body, redirect: "error", signal: AbortSignal.timeout(body ? 120000 : 60000) })
    return [r.status, r.ok && keep ? await r.blob() : await r.text()]
  } catch { return [0, NOT_THERE] }
}
