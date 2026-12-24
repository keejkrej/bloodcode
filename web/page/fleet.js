// Only the dashboard build imports this module. The signed-in relay is the page's own
// origin. A machine has its own origin, proof key, session and lifetime, all in memory.
import { ACCESS, BOOTSTRAP, GRANT, base64, proof, proofKey } from "./machines.js"

const ROOT = "/-relay/fleet/"
const utf8 = new TextEncoder()
const OFFLINE = "This machine is offline."
const WRONG = "The machine's identity changed. Waiting for the dashboard to update."
const REFUSED = "The machine did not accept this connection. Trying again."
const WAITING = "Waiting for approval on this machine."
class Trouble extends Error {}
const word = (s, max = 8192) => typeof s === "string" && s.length <= max && /^[A-Za-z0-9._~-]+$/.test(s)
const nameOf = (s) => typeof s === "string" ? s.replace(/[\x00-\x1f\x7f]/g, " ").trim().slice(0, 512) : ""

// Validate the entire answer before changing the current list. A DNS label from the
// dashboard can only select that exact HTTPS subdomain, on the dashboard's own port.
function directory(doc) {
  if (!word(doc.csrf, 256) || !Array.isArray(doc.machines) || doc.machines.length > 256) throw new Trouble(WRONG)
  const ids = new Set(), labels = new Set()
  for (const { id, environmentId: env, online, url } of doc.machines) {
    if (typeof id !== "string" || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(id) || labels.has(id)
      || typeof env !== "string" || !/^[A-Za-z0-9._-]{0,128}$/.test(env) || env.endsWith(".") || env.toLowerCase() === "relay-account"
      || (env && ids.has(env)) || typeof online !== "boolean" || url !== `https://${id}.${location.host}` || new URL(url).origin !== url) throw new Trouble(WRONG)
    if (env) ids.add(env)
    labels.add(id)
  }
  return doc.machines
}

async function dashboard(path, signal, csrf, form) {
  const headers = { "X-Bloodcode-Fleet": "1" }
  if (form) {
    headers["X-Bloodcode-CSRF"] = csrf
    headers["content-type"] = "application/x-www-form-urlencoded"
  }
  const r = await fetch(ROOT + path, {
    method: form ? "POST" : "GET", headers, body: form, credentials: "same-origin", mode: "same-origin",
    // Same-origin POSTs need their exact Origin even though the document suppresses
    // referrers on links to other sites.
    referrerPolicy: "same-origin", cache: "no-store", redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
  })
  signal.throwIfAborted()
  return r
}

export class Fleet {
  constructor(report, signedOut) {
    if (!isSecureContext || !crypto.subtle || location.protocol !== "https:" || location.pathname !== ROOT) throw new Trouble(WRONG)
    if (location.search || location.hash) history.replaceState(null, "", ROOT)
    this.report = report
    this.signedOut = signedOut
    this.members = new Map()
    this.closed = false
  }

  // Timers can be suspended while the tab sleeps. Check the same fixed deadline
  // on wake and before using a route, even when the dashboard is unreachable.
  active() {
    if (!this.closed && this.until !== undefined && Date.now() >= this.until) this.expired()
    return !this.closed
  }

  deadline(until) {
    if (!Number.isSafeInteger(until) || (this.until !== undefined && this.until !== until)) {
      this.expired()
      return false
    }
    this.until = until
    if (!this.active()) return false
    clearTimeout(this.expiry)
    // Thirty days won't fit in a signed 32-bit timer delay.
    this.expiry = setTimeout(() => this.deadline(until), Math.min(0x7fffffff, until - Date.now()))
    return true
  }

  // A refresh on wake supersedes a slow poll. Neither a stale 401 nor a late successful
  // response can change the next session. Network errors alone never remove a machine.
  async refresh() {
    if (!this.active()) return
    clearTimeout(this.timer)
    this.poll?.abort()
    const { signal } = this.poll = new AbortController()
    try {
      const r = await dashboard("machines", signal)
      signal.throwIfAborted()
      if (r.status === 401) return this.expired()
      if (!r.ok) throw new Trouble(OFFLINE)
      const doc = await r.json().catch((e) => {
        // A dropped connection while reading the body is still a network outage.
        if (e instanceof SyntaxError) return null
        throw e
      })
      signal.throwIfAborted()
      if (!this.deadline(doc?.sessionExpiresAt)) return
      // The relay binds CSRF to the browser session. A different cookie in another
      // tab cannot inherit any of the current account's open sockets or thread state.
      if (this.csrf && doc?.csrf && this.csrf !== doc.csrf) return this.expired()
      let rows
      try { rows = directory(doc) }
      catch {
        // A successful response with ambiguous identities cannot authorize use
        // of the old addresses. Keep their rows until a valid poll replaces them.
        for (const member of this.members.values()) member.route?.retire()
        throw new Trouble(WRONG)
      }
      this.csrf = doc.csrf
      const next = new Map(), expected = [], machines = []
      let back = false
      for (const row of rows) {
        const { environmentId: id, url } = row, name = nameOf(row.name) || row.id
        const was = this.members.get(id)
        const same = was?.url === url
        if (!id || (!row.online && !same)) {
          expected.push({ id: id || row.id, name })
          continue
        }
        // Keep the shared client's threads while a known machine is offline. A different
        // origin or identity never inherits its credentials, even when a label is reused.
        const route = row.online ? (same && was.route) || new Route(this, row) : null
        if (route && same && !was.route) back = true
        next.set(id, { url, route })
        machines.push({ id, name, os: nameOf(row.system), urls: [url], relayed: url, sealed: true, account: true })
      }
      for (const [id, m] of this.members) if (next.get(id)?.route !== m.route) m.route?.retire()
      this.members = next
      const text = JSON.stringify({ name: nameOf(doc.account?.name) || "Railway", machines, expected })
      if (text !== this.last || back || this.unavailable) this.report(text, back)
      this.last = text
      this.unavailable = false
    } catch {
      if (!signal.aborted && !this.unavailable) {
        this.unavailable = true
        this.report(null, false)
      }
    } finally {
      if (!signal.aborted) this.timer = setTimeout(() => this.refresh(), 5000)
    }
  }

  dispose() {
    this.closed = true
    this.poll?.abort()
    clearTimeout(this.timer)
    clearTimeout(this.expiry)
    for (const m of this.members.values()) m.route?.retire()
    this.members.clear()
    this.last = this.csrf = ""
  }

  expired() {
    if (this.closed) return
    this.dispose()
    this.signedOut()
  }

  async signOut() {
    const csrf = this.csrf
    this.dispose()
    const r = await dashboard("sign-out", new AbortController().signal, csrf, new URLSearchParams())
    if (r.status !== 204 && r.status !== 401) throw new Trouble(REFUSED)
  }

  // The relay pins connect-src to the machine origins known when it served the
  // document. A newly enrolled machine can need a new document and a new policy.
  blocked(uri) {
    let url
    try { url = new URL(uri) } catch { return }
    if (url.protocol === "wss:") url.protocol = "https:"
    for (const m of this.members.values()) if (m.url === url.origin && m.route) m.route.blocked = true
  }

  find(id, url) {
    if (!this.active()) throw new Trouble(REFUSED)
    const m = this.members.get(id)
    if (!m?.route || m.url !== url) throw new Trouble(OFFLINE)
    if (m.route.blocked) throw new Trouble("Reload the dashboard to connect to this machine.")
    return m.route
  }

  async doorTo(id, url) {
    try { return await this.find(id, url).door() }
    catch (e) { throw e instanceof Trouble ? e : new Trouble("The machine is not answering. Trying again.") }
  }

  async requestAt(id, url, method, path, headers, body, keep, secret) {
    try {
      const route = this.find(id, url)
      const r = await route.job(method, path, headers, body, secret)
      const result = r.ok ? (keep ? await r.blob() : await r.text()) : ""
      route.check()
      return [r.status, result]
    } catch { return [0, "The machine could not complete this request."] }
  }
}

class Route {
  constructor(fleet, { id, environmentId, url }) {
    this.fleet = fleet
    this.label = id
    this.id = environmentId
    this.url = url
    this.controller = new AbortController()
    this.signal = this.controller.signal
  }

  retire() {
    this.controller.abort()
    clearTimeout(this.timer)
    this.key = this.session = this.waiting = null
    const member = this.fleet.members.get(this.id)
    if (member?.route === this) member.route = null
  }

  check() {
    if (!this.fleet.active()) throw new Trouble(REFUSED)
    this.signal.throwIfAborted()
  }

  async call(path, init = {}, ms = 15000) {
    this.check()
    const r = await fetch(this.url + path, {
      ...init, credentials: "omit", redirect: "error", cache: "no-store",
      signal: AbortSignal.any([this.signal, AbortSignal.timeout(ms)]),
    })
    this.check()
    return r
  }

  async identify() {
    const card = await this.call("/.well-known/t3/environment")
    if (!card.ok) throw new Trouble(OFFLINE)
    const id = (await card.json().catch(() => null))?.environmentId
    this.check()
    if (id !== this.id) { this.retire(); throw new Trouble(WRONG) }
  }

  async grant() {
    const key = this.key ?? await proofKey()
    const { crv, kty, x, y } = key.jwk
    const jkt = base64(await crypto.subtle.digest("SHA-256", utf8.encode(JSON.stringify({ crv, kty, x, y }))))
    this.check()
    this.key = key
    const form = new URLSearchParams({ dpop_jkt: jkt })
    if (this.waiting) form.set("ticket", this.waiting)
    const r = await dashboard(`machines/${this.label}/connect`, this.signal, this.fleet.csrf, form)
    this.check()
    if (r.status === 401) { this.fleet.expired(); throw new Trouble(REFUSED) }
    if (r.status === 409) throw new Trouble(OFFLINE)
    const doc = await r.json()
    this.check()
    this.waiting = null
    if (r.status === 403 && doc.error === "waits" && word(doc.ticket, 80)) {
      this.waiting = doc.ticket
      throw new Trouble(WAITING)
    }
    if (!r.ok || doc.url !== this.url || doc.environmentId !== this.id || !word(doc.code, 200)
      || !(Date.parse(doc.expiresAt) > Date.now())) throw new Trouble(WRONG)
    return doc.code
  }

  async exchange(old) {
    const subject = old ? old.token : await this.grant()
    const body = new URLSearchParams({
      grant_type: GRANT, requested_token_type: ACCESS, subject_token: subject, subject_token_type: old ? ACCESS : BOOTSTRAP,
      ...(!old && { client_label: "Bloodcode in a browser", client_device_type: "unknown" }),
    })
    const dpop = await proof(this.key, "POST", this.url + "/oauth/token")
    const r = await this.call("/oauth/token", { method: "POST", headers: { dpop }, body })
    if (r.status === 403) {
      const error = await r.json().catch(() => null)
      this.check()
      // The machine keeps the pending request for this proof key. On retry the
      // relay returns its grant again. No approval code needs to be stored or shown.
      if (error?.code === "connect_approval_pending") throw new Trouble(WAITING)
    }
    if (old && (r.status === 401 || r.status === 403)) return this.exchange(null)
    if (!r.ok) throw new Trouble(REFUSED)
    const got = await r.json()
    this.check()
    if (got.token_type !== "DPoP" || !word(got.access_token) || !Number.isSafeInteger(got.expires_in)
      || got.expires_in < 1 || got.expires_in > 86400) throw new Trouble(REFUSED)
    const ms = got.expires_in * 1000
    const due = Date.now() + ms - Math.min(60000, ms / 5)
    this.session = { token: got.access_token, due }
    clearTimeout(this.timer)
    this.timer = setTimeout(() => this.renew(), due - Date.now() + 1)
    return this.session
  }

  // A token is only exchanged once, even if a socket and an HTTP request need it at once.
  async credential(refused) {
    this.check()
    if (this.pending) return this.pending
    if (this.session && refused !== this.session && this.session.due > Date.now()) return this.session
    try { return await (this.pending = this.exchange(this.session)) }
    finally { this.pending = null }
  }

  async renew() {
    try { await this.identify(); await this.credential() }
    catch { if (!this.signal.aborted) this.timer = setTimeout(() => this.renew(), 15000) }
  }

  async signed(method, path, headers, body, retry) {
    let refused
    for (;;) {
      const s = await this.credential(refused)
      const dpop = await proof(this.key, method, this.url + path, s.token)
      const r = await this.call(path, { method, headers: { ...headers, authorization: `DPoP ${s.token}`, dpop }, body }, 60000)
      if (!retry || refused || r.status !== 401) return r
      refused = s
    }
  }

  async door() {
    await this.identify()
    const r = await this.signed("POST", "/api/auth/websocket-ticket/rpc", {}, undefined, true)
    if (!r.ok) throw new Trouble(REFUSED)
    const { ticket } = await r.json()
    if (!word(ticket)) throw new Trouble(REFUSED)
    const dpop = await proof(this.key, "GET", this.url + "/ws", ticket)
    this.check()
    // The browser offers the two one-use values in headers. Only the public protocol
    // may be selected by the server. No secret travels in a URL, even on a failed upgrade.
    const protocols = ["bloodcode.rpc.v1", "ticket." + base64(utf8.encode(ticket)), "dpop." + dpop]
    return [this.url.replace(/^https:/, "wss:") + "/ws?orchestrationProtocol=2&frameParts=1", false, protocols, this.signal]
  }

  async job(method, path, extra, body, secret) {
    // Jobs belong to an identified connection. They may never bootstrap a route.
    if (!this.session) throw new Trouble(OFFLINE)
    if (!secret) {
      // The shared client speaks the server's signed file protocol. Move the one
      // capability to a header and discard the name. Never add a session to this call.
      const upload = method === "POST" && /^\/api\/attachments\/upload\/([\w-]+\.[\w-]+)$/.exec(path)
      const download = method === "GET" && /^\/api\/assets\/([\w-]+\.[\w-]+)\/[^/?#]*$/.exec(path)
      const token = (upload || download)?.[1]
      if (!word(token)) throw new Trouble(REFUSED)
      return this.call(upload ? "/api/attachments/upload/file" : "/api/assets/file", { method, headers: { "X-Bloodcode-Asset": token }, body }, 120000)
    }
    if (!(method === "POST" && path === "/api/pull-requests/diff" ||
      method === "GET" && /^\/api\/orchestration\/threads\/[\w%.-]+\/history\?cursor=[\w%+.-]+$/.test(path))
      || new URL(this.url + path).href !== this.url + path) throw new Trouble(REFUSED)
    const headers = {}
    for (const [k, v] of Object.entries(extra)) if (/^(content-type|x-t3-orchestration-protocol)$/i.test(k)) headers[k] = v
    return this.signed(method, path, headers, body, method === "GET")
  }
}
