// Sessions with machines other than the server this page came from, and everything said to them.
//
// Any script of this page's origin can read what the page keeps, so a session is only kept when it
// is worth nothing to a reader: tied to a key that the browser signs with and never hands out. A
// server that cannot do that, or a page without a secure context, gets a session for this tab only.
const EARLY = 299000
export const GRANT = "urn:ietf:params:oauth:grant-type:token-exchange", ACCESS = "urn:ietf:params:oauth:token-type:access_token"
export const BOOTSTRAP = "urn:t3:params:oauth:token-type:environment-bootstrap"
const utf8 = new TextEncoder()
export const base64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=/g, "")
const TAB = "t3code:session:"

/** Why something did not work; `refused` when trying again cannot help. */
class Trouble extends Error { constructor(why, refused = false) { super(why); this.refused = refused } }

// ---- keeping them

const wait = (r) => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error) })
const bases = {}
/** A store in the browser's database, which is the only place that can hold a key without showing it.
    Each has a database of its own: a new store in a shared one would wait for every older tab to close. */
async function store(base, name, mode) {
  bases[base] ??= (() => { const r = indexedDB.open(base, 1); r.onupgradeneeded = () => r.result.createObjectStore(name); return wait(r) })()
  try { return (await bases[base]).transaction(name, mode).objectStore(name) } catch (e) { delete bases[base]; throw e }
}
const sessions = (mode) => store("t3code-machines", "sessions", mode)
const threads = (mode) => store("t3code-threads", "threads", mode)
async function load(id) {
  const tab = sessionStorage.getItem(TAB + id)
  if (tab) return { token: tab }
  try { return await wait((await sessions("readonly")).get(id)) } catch { return undefined }
}
export async function forget(id) {
  sessionStorage.removeItem(TAB + id)
  for (const kept of [sessions, threads]) try { await wait((await kept("readwrite")).delete(id)) } catch {}
}

/** Keeps the names of a machine's threads for as long as the browser keeps its session. One for this
    tab only leaves nothing behind, and another tab may be taking the machine off its list just now. */
export async function keepThreads(id, text) {
  const stays = async () => (await wait((await sessions("readonly")).count(id))) > 0
  try {
    if (!await stays()) return
    await wait((await threads("readwrite")).put(text, id))
    if (!await stays()) await wait((await threads("readwrite")).delete(id))
  } catch {}
}
export const threadsOf = async (id) => (await wait((await threads("readonly")).get(id))) ?? ""

// ---- asking

const away = (url) => new Trouble(url.startsWith("https:") ? "It is not answering, or this browser does not trust its certificate." : "It is not answering.")

/** `url` with neither cookies nor redirects. */
async function ask(url, init = {}, ms = 10000) {
  try { return await fetch(url, { cache: "no-store", credentials: "omit", redirect: "error", signal: AbortSignal.timeout(ms), ...init }) } catch { throw away(url) }
}
function good(r) {
  if (r.status === 403) throw new Trouble("This browser's session may not do that.", true)
  if (r.status === 401) throw new Trouble("This machine no longer lets this browser in. Add it again with a new code.", true)
  if (r.status >= 502 && r.status <= 504) throw new Trouble("Its T3 server is still starting.")
  if (!r.ok) throw new Trouble(`The server answered ${r.status}.`)
  return r
}

/** Says that the owner of the key makes this one request (RFC 9449). */
export async function proof(s, method, url, token) {
  const plain = new URL(url)
  plain.search = plain.hash = ""
  const claims = { htm: method, htu: plain.href, jti: crypto.randomUUID(), iat: Math.floor(Date.now() / 1000) }
  if (token) claims.ath = base64(await crypto.subtle.digest("SHA-256", utf8.encode(token)))
  const text = [{ typ: "dpop+jwt", alg: "ES256", jwk: s.jwk }, claims].map((part) => base64(utf8.encode(JSON.stringify(part)))).join(".")
  return `${text}.${base64(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, s.key, utf8.encode(text)))}`
}
export async function proofKey() {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign"])
  const { kty, crv, x, y } = await crypto.subtle.exportKey("jwk", pair.publicKey)
  return { key: pair.privateKey, jwk: { kty, crv, x, y } }
}
const signed = async (s, method, url) => (s.key ? { authorization: `DPoP ${s.token}`, dpop: await proof(s, method, url, s.token) } : { authorization: `Bearer ${s.token}` })

async function trade(url, form, s) {
  const place = `${url}/oauth/token`
  const r = await ask(place, { method: "POST", body: new URLSearchParams({ grant_type: GRANT, requested_token_type: ACCESS, ...form }), headers: s ? { dpop: await proof(s, "POST", place) } : {} })
  const got = await good(r).json()
  if (!got.access_token) throw new Trouble("Its answer had no session.")
  // A server that ignores the proof gives a plain token.
  return s && got.token_type === "DPoP" ? { ...s, token: got.access_token, ends: Date.now() + (got.expires_in ?? 3600) * 1000 } : { token: got.access_token }
}

/** The session with `id`, renewed when it is about to end. Tabs take turns, as a token is traded once. */
async function session(id, url) {
  const ready = async () => { const s = await load(id); return s && (!s.key || s.ends - EARLY > Date.now()) ? s : [s] }
  let s = await ready()
  if (!Array.isArray(s)) return s
  return navigator.locks.request(`t3code-session-${id}`, async () => {
    s = await ready()
    if (!Array.isArray(s)) return s
    if (!s[0]) throw new Trouble("There is no session with this machine in this browser any more. Add it again with a new code.", true)
    const next = await trade(url, { subject_token: s[0].token, subject_token_type: ACCESS }, s[0])
    if (next.key) await wait((await sessions("readwrite")).put(next, id))
    return next
  })
}

// ---- what the app asks for

/** What the server at `url` says about itself. */
export const greet = async (url, ms) => good(await ask(`${url}/.well-known/t3/environment`, {}, ms)).text()

/** Trades a code for a session with `id`, for this tab when it cannot be kept safely. */
export async function enlist(url, id, code, bound) {
  const s = bound && globalThis.isSecureContext ? await proofKey() : undefined
  let got
  try {
    got = await trade(url, { subject_token: code, subject_token_type: BOOTSTRAP, client_label: "Bloodcode in a browser", client_device_type: "unknown" }, s)
  } catch (e) { throw e.refused ? new Trouble("The machine did not accept this code. Codes work once and end after a few minutes: make a new one there.", true) : e }
  if (got.key) try { await wait((await sessions("readwrite")).put(got, id)); sessionStorage.removeItem(TAB + id); return } catch { throw new Trouble("This browser does not let the page keep a session, so the machine cannot be added.") }
  await forget(id)
  sessionStorage.setItem(TAB + id, got.token)
}

/** A code that lets another machine link to this one. `url` is "" for the page's own server. */
export async function linkCode(id, url, access) {
  const place = `${url}/api/auth/pairing-token`, body = JSON.stringify({ label: "T3 Code link", access, purpose: "peer-link" })
  const own = id ? await signed(await session(id, url), "POST", place) : {}
  const r = await ask(place, { method: "POST", body, headers: { "content-type": "application/json", ...own }, ...(id ? {} : { credentials: "same-origin" }) })
  return (await good(r).json()).credential
}

/** A request with the session's credentials, as `request` of `server.js` answers it. */
export async function requestAt(id, url, method, path, headers, body, keep, secret) {
  if (!path.startsWith("/") || path.startsWith("//")) return [0, "The request is malformed."]
  try {
    const own = secret ? await signed(await session(id, url), method, url + path) : {}
    const r = await ask(url + path, { method, body, headers: { ...headers, ...own } }, body ? 120000 : 60000)
    return [r.status, r.ok && keep ? await r.blob() : await r.text()]
  } catch (e) { return [0, e instanceof Trouble ? e.message : "It stopped answering."] }
}

/** The address of the socket at `url` and whether the session is only this tab's, once `id` has
    shown that it is there. Nothing secret goes out before that. */
export async function doorTo(id, url) {
  let who
  try { who = JSON.parse(await greet(url, 5000)).environmentId } catch (e) { throw e instanceof Trouble ? e : new Trouble("No T3 server answers there.") }
  if (who !== id) throw new Trouble("Another machine answers there now.")
  const s = await session(id, url), place = `${url}/api/auth/websocket-ticket/rpc`
  const { ticket } = await good(await ask(place, { method: "POST", headers: await signed(s, "POST", place) })).json()
  if (!ticket) throw new Trouble("Its answer had no ticket.")
  const door = new URL(`${url.replace(/^http/, "ws")}/ws?orchestrationProtocol=2&frameParts=1`)
  // A page cannot put headers on a socket, so both travel in the address: the ticket works once, for a short while.
  door.searchParams.set("wsTicket", ticket)
  if (s.key) door.searchParams.set("dpop", await proof(s, "GET", `${url}/ws`, ticket))
  return [door.href, !s.key]
}

/** Keeps the session from ending under an open socket; call the answer to stop. */
export function renewing(id, url) {
  let timer, over = false
  const next = async () => {
    const s = await load(id)
    if (over || !s?.key) return
    timer = setTimeout(async () => { try { await session(id, url) } catch {}; if (!over) next() }, Math.max(30000, s.ends - EARLY - Date.now() + 1000))
  }
  next()
  return () => { over = true; clearTimeout(timer) }
}
