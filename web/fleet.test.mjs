// node --test web/fleet.test.mjs. Real WebCrypto, synthetic replies only. A fake
// transport deliberately delivers some replies even after the caller cancelled.
import test from "node:test"
import assert from "node:assert/strict"
import { createHash, createPublicKey, randomUUID, verify } from "node:crypto"
import { Fleet } from "./page/fleet.js"
import { ACCESS, BOOTSTRAP, GRANT } from "./page/machines.js"
import { Sockets } from "./page/server.js"

globalThis.location = new URL("https://dashboard.localhost:8443/-relay/fleet/")
globalThis.isSecureContext = true
const hash = (s) => createHash("sha256").update(s).digest("base64url")
const unpack = (text) => JSON.parse(Buffer.from(text, "base64url"))
const reply = (value, status = 200) => Response.json(value, { status })
const machine = (id) => ({ id, environmentId: "env-" + id, name: id, url: `https://${id}.${location.host}`, online: true })

function fixture(t) {
  const events = [], calls = [], errors = [], nonces = new Set()
  const env = {
    machines: ["a", "b", "c", "d"].map(machine), csrf: randomUUID(), sessionExpiresAt: Date.now() + 30 * 86400000, ended: 0, events, calls,
    config: new Map(), credentials: new Map(), issued: new Map(),
  }
  const fleet = new Fleet((raw, back) => events.push({ raw, back }), () => env.ended++)
  t.after(() => { fleet.dispose(); assert.deepEqual(errors, []) })
  env.doc = () => ({ csrf: env.csrf, sessionExpiresAt: env.sessionExpiresAt, machines: env.machines, account: { name: "Synthetic" }, revision: "5" })
  env.refresh = () => fleet.refresh()
  env.open = (m) => fleet.doorTo(m.environmentId, m.url)
  env.fleet = fleet
  function keyOf(proof, method, url, token) {
    const [head, body, signature] = proof.split(".")
    const { alg, typ, jwk } = unpack(head), claims = unpack(body)
    assert.ok(alg === "ES256" && typ === "dpop+jwt" && !jwk.d)
    assert.ok(verify("sha256", Buffer.from(head + "." + body), {
      key: createPublicKey({ format: "jwk", key: jwk }), dsaEncoding: "ieee-p1363",
    }, Buffer.from(signature, "base64url")))
    assert.ok(claims.htm === method && claims.htu === url && !nonces.has(claims.jti))
    assert.ok(claims.ath === (token && hash(token)))
    nonces.add(claims.jti)
    const { crv, kty, x, y } = jwk
    return hash(JSON.stringify({ crv, kty, x, y }))
  }
  env.checkDoor = ([door, brief, protocols, signal], m) => {
    assert.equal(door, m.url.replace("https:", "wss:") + "/ws?orchestrationProtocol=2&frameParts=1")
    assert.ok(!brief && !signal.aborted && protocols.length === 3 && protocols[0] === "bloodcode.rpc.v1")
    const ticket = Buffer.from(protocols[1].slice(7), "base64url").toString()
    assert.ok(protocols[1].startsWith("ticket.") && protocols[2].startsWith("dpop.") && ticket === env.issued.get(m.id))
    assert.ok(keyOf(protocols[2].slice(5), "GET", m.url + "/ws", ticket) === env.config.get(m.id).key)
  }
  t.mock.method(globalThis, "fetch", async (input, init) => {
    const u = new URL(input, location), path = u.pathname, method = init.method ?? "GET", headers = new Headers(init.headers)
    const body = init.body
    calls.push({ path, origin: u.origin, method })
    try {
      assert.ok(init.cache === "no-store" && init.redirect === "error" && !init.signal.aborted)
      assert.ok(!u.username && !u.password && !u.hash)
      if (u.origin === location.origin) {
        assert.ok(init.mode === "same-origin" && init.credentials === "same-origin" && headers.get("x-bloodcode-fleet") === "1")
        if (path === "/-relay/fleet/machines" && method === "GET") return env.list?.() ?? reply(env.doc())
        assert.ok(method === "POST" && headers.get("x-bloodcode-csrf") === env.csrf)
        assert.ok(headers.get("content-type") === "application/x-www-form-urlencoded" && body instanceof URLSearchParams)
        if (path === "/-relay/fleet/sign-out") {
          assert.equal(body.size, 0)
          return new Response(null, { status: 204 })
        }
        const label = /^\/-relay\/fleet\/machines\/([\w-]+)\/connect$/.exec(path)?.[1]
        const row = env.machines.find((m) => m.id === label)
        assert.ok(row?.online && /^[\w-]{43}$/.test(body.get("dpop_jkt")))
        const code = randomUUID()
        env.config.set(label, { key: body.get("dpop_jkt"), code })
        const grant = { url: row.url, environmentId: row.environmentId, code, expiresAt: new Date(Date.now() + 30000).toISOString() }
        return env.connect?.(grant, body) ?? reply(grant)
      }
      const m = env.machines.find((m) => m.url === u.origin)
      assert.ok(m && init.credentials === "omit")
      if (path === "/.well-known/t3/environment") {
        assert.ok(!headers.has("authorization") && !headers.has("dpop"))
        return reply({ environmentId: env.pretend ?? m.environmentId })
      }
      const config = env.config.get(m.id)
      if (path === "/oauth/token") {
        assert.ok(method === "POST" && body.get("grant_type") === GRANT && body.get("requested_token_type") === ACCESS)
        assert.ok(keyOf(headers.get("dpop"), method, u.href) === config.key)
        const old = body.get("subject_token_type") === ACCESS
        assert.ok(old || body.get("subject_token_type") === BOOTSTRAP)
        assert.ok(body.get("subject_token") === (old ? env.credentials.get(m.id) : config.code))
        const token = randomUUID()
        env.credentials.set(m.id, token)
        const result = { token_type: "DPoP", access_token: token, expires_in: 3600 }
        return env.exchange?.(result, old) ?? reply(result)
      }
      if (path === "/api/assets/file" || path === "/api/attachments/upload/file") {
        assert.ok(headers.get("x-bloodcode-asset") === env.file && Array.from(headers).length === 1 && !u.search)
        return new Response("OK")
      }
      const token = env.credentials.get(m.id)
      assert.ok(headers.get("authorization") === "DPoP " + token)
      assert.ok(keyOf(headers.get("dpop"), method, u.origin + path, token) === config.key)
      if (path === "/api/auth/websocket-ticket/rpc") {
        const ticket = randomUUID() + "." + randomUUID()
        env.issued.set(m.id, ticket)
        return env.ticket?.() ?? reply({ ticket })
      }
      if (method === "GET") {
        assert.equal(path, "/api/orchestration/threads/t%201/history")
        assert.equal(u.search, "?cursor=cur%261")
        assert.equal(headers.get("x-t3-orchestration-protocol"), "2")
      } else assert.equal(path, "/api/pull-requests/diff")
      return env.job?.() ?? new Response("OK")
    } catch (e) { errors.push(e.name + " on " + method + " request"); throw e }
  })
  return env
}

test("four exact origins use different non-exportable keys and signed WebSocket headers", async (t) => {
  const env = fixture(t)
  await env.refresh()
  const doc = JSON.parse(env.events[0].raw)
  assert.ok(!env.events[0].raw.includes(env.csrf) && doc.machines.every((m) => m.account && m.sealed && m.urls.length === 1))
  assert.deepEqual(doc.machines.map((m) => m.id), env.machines.map((m) => m.environmentId))
  await Promise.all(env.machines.map(async (m) => {
    env.checkDoor(await env.open(m), m)
    const key = env.fleet.find(m.environmentId, m.url).key.key
    assert.ok(key.type === "private" && !key.extractable)
    await assert.rejects(crypto.subtle.exportKey("pkcs8", key))
  }))
  assert.equal(new Set([...env.config.values()].map((c) => c.key)).size, 4)
  const [a, b] = env.machines
  const post = (m, url) => env.fleet.requestAt(m.environmentId, url, "POST", "/api/pull-requests/diff", { authorization: "discard", dpop: "discard" }, "{}", false, true)
  assert.equal((await post(a, b.url))[0], 0)
  assert.equal((await post(a, a.url))[0], 200)
  assert.deepEqual(env.calls.filter((c) => c.path === "/api/pull-requests/diff").map((c) => c.origin), [a.url])
})

test("signed asset paths are never used as addresses and never carry session credentials", async (t) => {
  const env = fixture(t), [m] = env.machines
  await env.refresh()
  await env.open(m)
  env.file = randomUUID() + "." + randomUUID()
  const job = (method, path, secret = false) => env.fleet.requestAt(m.environmentId, m.url, method, path, {}, undefined, false, secret)
  assert.equal((await job("GET", "/api/assets/" + env.file + "/name.png"))[0], 200)
  assert.equal((await job("POST", "/api/attachments/upload/" + env.file))[0], 200)
  const count = env.calls.length
  for (const bad of ["/api/assets/file/bad?secret", "/api/assets/file/../bad", "/api/assets/a.b.c/extra", "/api/assets/missing-signature/file", "/api/auth/session", "//unrelated.invalid", "/api/orchestration/threads/%2e%2e/history?cursor=hi"]) {
    assert.equal((await job("GET", bad))[0], 0)
    assert.equal((await job("GET", bad, true))[0], 0)
  }
  assert.equal(env.calls.length, count)
  assert.ok(!JSON.stringify(env.calls).includes(env.file))
})

test("the relay policy can block a new machine without interrupting the rest", async (t) => {
  const env = fixture(t), [a, b] = env.machines
  env.machines = [a]
  await env.refresh()
  const [, , , live] = await env.open(a)
  env.machines.push(b)
  await env.refresh()
  env.fleet.blocked(b.url.replace("https:", "wss:") + "/ws")
  await assert.rejects(env.open(b), /Reload the dashboard/)
  assert.ok(!live.aborted)
  env.checkDoor(await env.open(a), a)
})

test("a history read can renew once with the same key and signs the path without its cursor", async (t) => {
  const env = fixture(t), [a] = env.machines
  await env.refresh()
  await env.open(a)
  let attempts = 0
  env.job = () => ++attempts === 1 ? new Response(null, { status: 401 }) : new Response("history")
  const got = await env.fleet.requestAt(a.environmentId, a.url, "GET", "/api/orchestration/threads/t%201/history?cursor=cur%261",
    { "x-t3-orchestration-protocol": "2" }, undefined, false, true)
  assert.deepEqual(got, [200, "history"])
  assert.equal(attempts, 2)
  assert.equal(env.calls.filter((c) => c.path.endsWith("/connect")).length, 1)
  assert.equal(env.calls.filter((c) => c.path === "/oauth/token").length, 2)
})

test("unknown addresses, ambiguous identities and changed environment cards never get credentials", async (t) => {
  const env = fixture(t), [a, b] = env.machines
  for (const bad of [
    { ...a, url: a.url + "/" }, { ...a, url: a.url.replace("https:", "http:") },
    { ...a, url: a.url.replace("8443", "8444") }, { ...a, url: "https://a.dashboard.localhost.example:8443" },
    { ...a, url: b.url }, { ...a, environmentId: "bad/id" }, { ...a, id: "a.other" },
    { ...a, environmentId: "relay-account" }, { ...a, environmentId: b.environmentId },
  ]) {
    env.machines = [bad, b]
    await env.refresh()
    await assert.rejects(env.open(b))
  }
  assert.ok(env.calls.every((c) => c.path === "/-relay/fleet/machines"))
  env.machines = [a]
  await env.refresh()
  env.pretend = "different"
  await assert.rejects(env.open(a))
  assert.equal(env.config.size, 0)
  env.pretend = undefined
  await env.refresh()
  for (const changed of [{ url: b.url }, { environmentId: b.environmentId }, { expiresAt: "2001-01-01" }]) {
    env.connect = (grant) => reply({ ...grant, ...changed })
    await assert.rejects(env.open(a))
  }
  assert.equal(env.credentials.size, 0)
  env.connect = null
  env.exchange = (grant) => reply({ ...grant, token_type: "Bearer" })
  await assert.rejects(env.open(a))
  assert.equal(env.issued.size, 0)
})

test("approval retries with the same key and ticket, concurrent renewals share one exchange", async (t) => {
  const env = fixture(t), [a] = env.machines
  await env.refresh()
  let key
  const ticket = randomUUID()
  env.connect = (grant, body) => {
    if (!key) { key = body.get("dpop_jkt"); return reply({ error: "waits", ticket }, 403) }
    assert.ok(key === body.get("dpop_jkt") && ticket === body.get("ticket"))
    return reply(grant)
  }
  await assert.rejects(env.open(a), /approval/)
  await env.open(a)
  const route = env.fleet.find(a.environmentId, a.url)
  route.session.due = 0
  await Promise.all([route.credential(), route.credential(), env.open(a)])
  assert.equal(env.calls.filter((c) => c.path === "/oauth/token").length, 2)
  env.job = () => new Response(null, { status: 401 })
  await env.fleet.requestAt(a.environmentId, a.url, "POST", "/api/pull-requests/diff", {}, "{}", false, true)
  assert.equal(env.calls.filter((c) => c.path === "/api/pull-requests/diff").length, 1)
})

test("offline rows remain visible, keep their ids and reconnect without a new sign-in", async (t) => {
  const env = fixture(t), [a, b] = env.machines
  env.machines = [a, { ...b, environmentId: "", online: false }]
  await env.refresh()
  assert.deepEqual(JSON.parse(env.events.at(-1).raw).expected, [{ id: b.id, name: b.name }])
  await assert.rejects(env.open(b))
  const [, , , live] = await env.open(a)
  env.machines = [{ ...a, online: false }, b]
  await env.refresh()
  assert.ok(live.aborted)
  await assert.rejects(env.open(a))
  assert.equal(JSON.parse(env.events.at(-1).raw).machines.length, 2)
  env.machines = [a, b]
  await env.refresh()
  assert.ok(env.events.at(-1).back)
  env.checkDoor(await env.open(a), a)
})

test("an obsolete poll cannot bring back a removed machine or sign out a later roster", async (t) => {
  const env = fixture(t), [a, b] = env.machines
  for (const late of [reply(env.doc()), reply({ error: "signed_out" }, 401)]) {
    const held = Promise.withResolvers()
    env.list = () => held.promise
    const poll = env.refresh()
    env.list = null
    env.machines = [b]
    await env.refresh()
    held.resolve(late)
    await poll
    await assert.rejects(env.open(a))
    assert.equal(env.ended, 0)
  }
  env.checkDoor(await env.open(b), b)
})

test("a delayed connect cannot cross a roster replacement, even with the same label", async (t) => {
  const env = fixture(t), [a] = env.machines
  await env.refresh()
  const asked = Promise.withResolvers(), held = Promise.withResolvers()
  env.connect = (grant) => { asked.resolve(grant); return held.promise }
  const first = env.open(a), old = await asked.promise
  const current = { ...a, environmentId: "replacement" }
  env.machines = [current]
  await env.refresh()
  held.resolve(reply(old))
  await assert.rejects(first)
  assert.equal(env.credentials.size, 0)
  env.connect = null
  env.checkDoor(await env.open(current), current)
})

test("sign-out invalidates delayed exchanges and late HTTP bodies", async (t) => {
  const env = fixture(t), [a, b] = env.machines
  await env.refresh()
  const [, , , live] = await env.open(a)
  const asked = Promise.withResolvers(), held = Promise.withResolvers(), response = Promise.withResolvers(), started = Promise.withResolvers()
  env.exchange = (grant) => { asked.resolve(grant); return held.promise }
  env.job = () => ({ ok: true, status: 200, text: () => { started.resolve(); return response.promise } })
  const post = env.fleet.requestAt(a.environmentId, a.url, "POST", "/api/pull-requests/diff", {}, "{}", false, true)
  await started.promise
  const opening = env.open(b), grant = await asked.promise
  await env.fleet.signOut()
  held.resolve(reply(grant))
  response.resolve("old data")
  await assert.rejects(opening)
  assert.equal((await post)[0], 0)
  assert.ok(live.aborted && env.fleet.members.size === 0 && !env.fleet.csrf)
  assert.equal(env.calls.at(-1).path, "/-relay/fleet/sign-out")
})

test("a revoked dashboard session closes existing sockets and aborts work", async (t) => {
  const env = fixture(t), [a] = env.machines
  await env.refresh()
  let closed = 0
  class FakeSocket {
    constructor(url, protocols) {
      env.checkDoor([url, false, protocols, new AbortController().signal], a)
      this.protocol = protocols[0]
      queueMicrotask(() => this.onopen())
    }
    close() { closed++; queueMicrotask(() => this.onclose()) }
  }
  t.mock.property(globalThis, "WebSocket", FakeSocket)
  const events = [], sockets = new Sockets((n, kind) => events.push(kind), env.fleet)
  await sockets.open(1, a.environmentId, a.url)
  env.list = () => reply({ error: "signed_out" }, 401)
  await env.refresh()
  assert.ok(env.fleet.closed && env.ended === 1 && closed === 1)
  assert.deepEqual(events, ["open", "closed"])
  await assert.rejects(env.open(a))
})

test("a replacement session or a revoked connect ends all current routes", async (t) => {
  for (const replace of [false, true]) {
    const env = fixture(t), [a, b] = env.machines
    await env.refresh()
    const [, , , live] = await env.open(a)
    if (replace) {
      env.csrf = randomUUID()
      await env.refresh()
    } else {
      env.connect = () => reply({ error: "signed_out" }, 401)
      await assert.rejects(env.open(b))
    }
    assert.ok(live.aborted && env.fleet.closed && env.ended === 1)
    assert.equal(env.fleet.members.size, 0)
  }
})

test("unidentified jobs never bootstrap and ambiguous directory updates retire active routes", async (t) => {
  const env = fixture(t), [a, b] = env.machines
  await env.refresh()
  const ask = () => env.fleet.requestAt(a.environmentId, a.url, "POST", "/api/pull-requests/diff", {}, "{}", false, true)
  assert.equal((await ask())[0], 0)
  assert.equal(env.config.size, 0)
  const [, , , live] = await env.open(a)
  env.list = () => reply({}, 503)
  await env.refresh()
  assert.equal((await ask())[0], 200)
  env.list = () => ({ status: 200, ok: true, json: async () => { throw new TypeError("disconnected") } })
  await env.refresh()
  assert.equal((await ask())[0], 200)
  env.list = () => reply({ ...env.doc(), machines: [a, { ...b, environmentId: a.environmentId }] })
  await env.refresh()
  assert.ok(live.aborted)
  assert.equal((await ask())[0], 0)
  env.list = null
  await env.refresh()
  const [, , , again] = await env.open(a)
  env.pretend = b.environmentId
  await assert.rejects(env.open(a))
  assert.ok(again.aborted)
  assert.equal((await ask())[0], 0)
})

test("the machine can require approval at token exchange and accepts a retry with the same key", async (t) => {
  const env = fixture(t), [a] = env.machines
  await env.refresh()
  env.exchange = () => reply({ _tag: "EnvironmentConnectApprovalPendingError", code: "connect_approval_pending" }, 403)
  await assert.rejects(env.open(a), { message: "Waiting for approval on this machine." })
  assert.equal(env.issued.size, 0)
  const before = env.config.get(a.id).key
  env.exchange = null
  env.checkDoor(await env.open(a), a)
  assert.equal(env.config.get(a.id).key, before)
})

test("offline content expires on the fixed deadline even if a poll is still pending", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() })
  const env = fixture(t), [a] = env.machines
  env.sessionExpiresAt = Date.now() + 1200
  await env.refresh()
  const [, , , live] = await env.open(a)
  const held = Promise.withResolvers()
  env.list = () => held.promise
  const poll = env.refresh()
  t.mock.timers.tick(1199)
  assert.ok(!live.aborted)
  t.mock.timers.tick(1)
  assert.ok(live.aborted && env.fleet.closed && !env.fleet.csrf && env.ended === 1)
  held.resolve(reply(env.doc()))
  await poll
  assert.ok(env.fleet.closed && env.fleet.members.size === 0)
})

test("wake after a 30-day expiry signs out before any network access", async (t) => {
  let now = Date.now()
  t.mock.method(Date, "now", () => now)
  const env = fixture(t), [a] = env.machines
  await env.refresh()
  const [, , , live] = await env.open(a)
  const count = env.calls.length
  now = env.sessionExpiresAt + 1
  await env.refresh()
  assert.equal(env.calls.length, count)
  assert.ok(live.aborted && env.fleet.closed && env.ended === 1)
})

test("the dashboard must supply a valid deadline and cannot extend one session in place", async (t) => {
  for (const until of [undefined, "invalid", 0, Date.now() - 1, Date.now() + 100000]) {
    const env = fixture(t)
    await env.refresh()
    env.sessionExpiresAt = until
    await env.refresh()
    assert.ok(env.fleet.closed && env.ended === 1)
  }
})

test("the normal web socket still uses the home cookie and no fleet subprotocol", async (t) => {
  const events = []
  let door, offered
  class HomeSocket {
    constructor(url, protocols) {
      door = url
      offered = protocols
      queueMicrotask(() => this.onopen())
    }
    close() { queueMicrotask(() => this.onclose()) }
  }
  t.mock.property(globalThis, "WebSocket", HomeSocket)
  const sockets = new Sockets((_id, kind) => events.push(kind))
  await sockets.open(1, "", "")
  assert.equal(door, "wss://" + location.host + "/ws?orchestrationProtocol=2&frameParts=1")
  assert.deepEqual(offered, [])
  assert.deepEqual(events, ["open"])
  sockets.closeAll()
})

test("fleet sockets reject an unexpected protocol and a missing machine identity", async (t) => {
  const env = fixture(t), [a] = env.machines
  await env.refresh()
  let opened = 0
  class WrongSocket {
    constructor() {
      opened++
      this.protocol = ""
      queueMicrotask(() => this.onopen())
    }
    close() { queueMicrotask(() => this.onclose()) }
  }
  t.mock.property(globalThis, "WebSocket", WrongSocket)
  const events = []
  const sockets = new Sockets((id, kind) => events.push([id, kind]), env.fleet)
  await sockets.open(1, "", location.origin)
  await sockets.open(2, a.environmentId, a.url)
  assert.equal(opened, 1)
  assert.deepEqual(events, [[1, "closed"], [2, "closed"]])
  assert.equal(sockets.all.size, 0)
})
