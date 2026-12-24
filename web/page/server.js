// Talking to the T3 server this page came from. The browser holds the session in a cookie that no
// script can read; the pairing code is used once and never kept, shown or logged. Other machines
// are in `machines.js`; the sockets to all of them are here.
import { doorTo, renewing } from "./machines.js"
const NOT_THERE = "The T3 server is not answering."

/** Takes the pairing code out of the address, so it is in no history entry, bookmark or picture.
    With `host`, the link is about another machine: then it is an `offer`, and its code is not this
    server's. The program asks the user before anything is sent there. */
export function takeCode() {
  const link = location.search + location.hash, code = new URLSearchParams(location.hash.slice(1)).get("token") ?? ""
  const paired = location.pathname === "/pair", host = paired ? new URLSearchParams(location.search).get("host")?.trim() : ""
  if (code || paired) history.replaceState(null, "", "/")
  if (!host) return { code, offer: "" }
  try { if (new URL(host).origin === location.origin) return { code, offer: "" } } catch {}
  return { code: "", offer: link }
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

/** The sockets the app has open, by its number for each. `came(socket, kind, ...)` hears "open" with
    whether the session is only this tab's, "frame" and "closed" with how and why; nothing after `close`. */
export class Sockets {
  constructor(came, fleet) { this.came = came; this.fleet = fleet; this.all = new Map() }
  /** Without `id` the page's own server, which knows this browser by its cookie. */
  async open(n, id, url) {
    const mine = { ws: null, stop: () => {} }, here = () => this.all.get(n) === mine
    const gone = (how, why) => { if (here()) { mine.stop(); this.all.delete(n); this.came(n, "closed", how, why) } }
    this.all.set(n, mine)
    let brief = false, protocols = [], route, door = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws?orchestrationProtocol=2&frameParts=1`
    if (this.fleet || id) try {
      [door, brief, protocols = [], route] = await (this.fleet ? this.fleet.doorTo(id, url) : doorTo(id, url))
    } catch (e) { return gone(e.refused ? 2 : 1, e.message) }
    if (!here()) return
    if (route?.aborted) return gone(1, "This machine is offline.")
    let ws
    try { ws = new WebSocket(door, protocols) } catch { return gone(1, "This browser does not allow that connection.") }
    let up = false
    const slow = setTimeout(() => ws.close(), 15000)
    mine.ws = ws
    if (route) {
      const retire = () => { ws.close(); gone(1, "This machine is offline.") }
      route.addEventListener("abort", retire)
      mine.stop = () => route.removeEventListener("abort", retire)
    }
    ws.onopen = () => {
      clearTimeout(slow)
      if (!here()) return
      if (this.fleet && ws.protocol !== "bloodcode.rpc.v1") { ws.close(); return gone(1, "The machine did not accept the connection.") }
      up = true
      if (id && !this.fleet) mine.stop = renewing(id, url)
      this.came(n, "open", brief)
    }
    ws.onmessage = (m) => { if (here() && typeof m.data === "string" && (!this.fleet || this.fleet.active())) this.came(n, "frame", m.data) }
    ws.onclose = async () => {
      clearTimeout(slow)
      if (up) return gone(0, "")
      if (this.fleet || id) return gone(1, "It did not open the socket.")
      // A browser does not say why a socket was refused, so the server is asked.
      const state = await signedIn()
      if (state === "no") gone(2, "This browser is not paired with the T3 server any more.")
      else gone(1, state === "yes" ? "The T3 server did not open the socket." : NOT_THERE)
    }
  }
  send(n, text) { const ws = this.all.get(n)?.ws; if (ws?.readyState === WebSocket.OPEN && (!this.fleet || this.fleet.active())) ws.send(text) }
  close(n) { const s = this.all.get(n); this.all.delete(n); s?.stop(); s?.ws?.close() }
  closeAll() { for (const n of [...this.all.keys()]) this.close(n) }
}

/** One request for the app: `[status, text or Blob]`, with status 0 and the reason without an answer. */
export async function request(method, path, headers, body, keep) {
  if (!path.startsWith("/") || path.startsWith("//")) return [0, "The request is malformed."]
  try {
    const r = await fetch(path, { method, headers, body, redirect: "error", signal: AbortSignal.timeout(body ? 120000 : 60000) })
    return [r.status, r.ok && keep ? await r.blob() : await r.text()]
  } catch { return [0, NOT_THERE] }
}
