// Usage: node web/check_relay.mjs BLOODCODE RELAY FLEET_DIR [SINGLE_CLIENT]
// Run only local copies. The homes, projects, certificates, browser profile, sign-in
// service and relay are disposable. No pairing, provider, external DNS or account.
import { createHash, randomUUID, X509Certificate } from "node:crypto"
import fs from "node:fs"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { prepare, machineEnv } from "../relay/check/native.mjs"
import { check, finish, freePort, pause, relay, root, signInService, start, stop, until } from "../relay/check/stand.mjs"
import { fleet } from "../tools/fleet-machines.mjs"
import { twoColours } from "../tools/test-server.mjs"
import { open } from "./chrome.mjs"

let phase = "copy the local builds", edge, page
const statuses = new Map()
function requireThat(what, ok) {
  phase = what
  if (!ok) throw new Error(what)
  check(what, true)
}
function binary(file, name) {
  const local = join(root, name)
  fs.copyFileSync(file, local)
  fs.chmodSync(local, 0o700)
  return local
}
function database(m, readOnly, run) {
  const file = fs.realpathSync(join(m.env.BLOODCODE_HOME, "userdata", "statev2.sqlite"))
  if (!file.startsWith(root + "/home-")) throw new Error("expected a disposable machine")
  const db = new DatabaseSync(file, { readOnly })
  try { db.exec("PRAGMA busy_timeout=5000"); return run(db) }
  finally { db.close() }
}
const title = (m) => database(m, true, (db) => db.prepare("SELECT title FROM orchestration_v2_projection_threads WHERE thread_id='t'").get().title)
const keys = (m) => database(m, true, (db) => db.prepare("SELECT proof_key_thumbprint AS key FROM auth_sessions WHERE revoked_at IS NULL AND proof_key_thumbprint IS NOT NULL").all().map((row) => row.key))
const pending = (m) => database(m, true, (db) => db.prepare(`SELECT count(*) AS n FROM auth_pairing_links
  WHERE requires_connect_approval=1 AND consumed_at IS NULL AND revoked_at IS NULL`).get().n)
function configure(m, settings) {
  const file = join(m.env.BLOODCODE_HOME, "userdata", "settings.json")
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file)), ...settings }))
}

// Use the very same project and thread ids on each server to catch cross-machine writes.
function seed(m) {
  const repo = join(root, "repo", m.name)
  fs.mkdirSync(repo, { recursive: true })
  const at = new Date().toISOString()
  const thread = { id: "t", projectId: "p", title: "Review " + m.name, createdAt: at, updatedAt: at,
    modelSelection: { instanceId: "codex", model: "stand-in" }, providerInstanceId: "codex",
    runtimeMode: "approval-required", interactionMode: "default", branch: null, worktreePath: null }
  database(m, false, (db) => {
    db.exec("BEGIN IMMEDIATE")
    db.prepare(`INSERT INTO projection_projects(project_id,title,workspace_root,scripts_json,created_at,updated_at)
      VALUES('p','Example',?,'[]',?,?)`).run(repo, at, at)
    db.prepare(`INSERT INTO orchestration_v2_projection_threads(thread_id,project_id,title,default_provider,provider_instance_id,
      runtime_mode,interaction_mode,created_at,updated_at,payload_json)
      VALUES('t','p',?,'codex','codex','approval-required','default',?,?,?)`).run(thread.title, at, at, JSON.stringify(thread))
    if (m.name === "Studio") {
      const id = "t-" + randomUUID(), image = twoColours([40, 100, 160], [240, 216, 80])
      const folder = join(m.env.BLOODCODE_HOME, "userdata", "attachments")
      fs.mkdirSync(folder, { recursive: true })
      fs.writeFileSync(join(folder, id + ".png"), image)
      const message = { id: "m", threadId: "t", role: "user", createdAt: at, updatedAt: at, text: "Sample",
        createdBy: "user", creationSource: "web", attachments: [{ type: "image", id, name: "sample.png", mimeType: "image/png", sizeBytes: image.length }] }
      db.prepare(`INSERT INTO orchestration_v2_projection_messages(message_id,thread_id,role,streaming,created_at,updated_at,payload_json)
        VALUES('m','t','user',0,?,?,?)`).run(at, at, JSON.stringify(message))
      db.prepare(`INSERT INTO orchestration_v2_projection_turn_items(turn_item_id,thread_id,ordinal,type,status,updated_at,payload_json)
        VALUES('item','t',1,'user_message','completed',?,?)`).run(at, JSON.stringify({ ...message, type: "user_message",
          id: "item", ordinal: 1, status: "completed", inputIntent: "turn_start", messageId: "m" }))
    }
    db.prepare(`INSERT INTO orchestration_events(event_id,aggregate_kind,stream_id,stream_version,event_type,occurred_at,
      actor_kind,payload_json,metadata_json,application_event_version)
      VALUES('event','thread','t',1,'thread.created',?,'user','{}','{}',2)`).run(at)
    db.exec("COMMIT")
  })
}

try {
  const [serverFile, hubFile, bundle, single] = process.argv.slice(2)
  const server = binary(serverFile, "bloodcode"), hub = binary(hubFile, "relay")
  const assets = join(root, "fleet")
  fs.mkdirSync(assets)
  for (const name of ["fleet.bundle", "fleet.bundle.sha256"]) fs.copyFileSync(join(bundle, name), join(assets, name))
  if (single) {
    if (!fs.statSync(join(single, ".t3-web-client")).isFile()) throw new Error(phase)
    fs.cpSync(single, join(root, "client"), { recursive: true })
  }
  phase = "start the disposable HTTPS relay and issuer"
  const { certificate, proxy } = fleet(root)
  const ca = certificate("ca"), leaf = certificate("edge", "DNS:connect.localhost,DNS:*.connect.localhost", ca)
  const front = await freePort(), domain = "connect.localhost:" + front, origin = "https://" + domain
  const machines = ["Office", "Workshop", "Studio", "Lab"].map((name) => {
    const m = prepare(server, name)
    configure(m, { environmentName: name })
    m.env.BLOODCODE_RELAY_CA = ca.pem
    if (single) m.env.BLOODCODE_CLIENT_DIR = join(root, "client")
    return m
  })
  const issuer = await signInService()
  const r = await relay(hub, issuer, { env: { ...machineEnv(machines), RELAY_DOMAIN: domain, RELAY_TEST_TLS: "yes", RELAY_FLEET_DIR: assets } })
  edge = await proxy("127.0.0.1", front, r.port, leaf)
  for (const m of machines) {
    phase = "start " + m.name
    await m.boot()
    phase = "seed " + m.name
    seed(m)
    phase = "connect " + m.name
    const child = start(server, ["relay", "join", origin, "--name", m.name, "--json"], m.env)
    if (!await until(() => child.exitCode !== null, 30000) || child.exitCode !== 0) throw new Error(phase)
    const link = JSON.parse(child.said)
    requireThat(m.name + " joins its own HTTPS subdomain", link.state === "online" && link.url.startsWith("https://") && new URL(link.url).host.endsWith("." + domain))
    m.url = new URL(link.url).origin
  }
  phase = "open a fresh isolated headless profile"
  const pin = createHash("sha256").update(new X509Certificate(fs.readFileSync(leaf.pem)).publicKey.export({ type: "spki", format: "der" })).digest("base64")
  page = await open({ width: 1400, height: 1000, scale: 1, env: { HOME: root, TMPDIR: root, PATH: process.env.PATH }, args: [
    "--ignore-certificate-errors-spki-list=" + pin, "--disable-extensions", "--no-proxy-server",
    "--host-resolver-rules=MAP connect.localhost 127.0.0.1, MAP *.connect.localhost 127.0.0.1, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
  ] })
  const { js, cdp, mouse, key, type } = page
  const allowed = new Set([issuer.issuer, origin, ...machines.map((m) => m.url)])
  if (single) allowed.add(machines[0].local)
  let outside = 0
  const exceptions = []
  page.on("Network.responseReceived", ({ response }) => {
    const url = new URL(response.url)
    const route = ["environment", "machines", "connect", "token", "rpc", "sign-out", "file"].find((s) => url.pathname.endsWith("/" + s)) ?? "page"
    const key = route + " " + response.status
    statuses.set(key, (statuses.get(key) ?? 0) + 1)
  })
  page.on("Runtime.exceptionThrown", ({ exceptionDetails: e }) => {
    const file = e.url?.match(/\/(host|main|server|fleet|paint)-[a-f0-9]{8}\.js$/)?.[1] ?? "other"
    exceptions.push({ file, line: e.lineNumber + 1 })
  })
  page.on("Fetch.requestPaused", ({ requestId, request }) => {
    const ok = allowed.has(new URL(request.url).origin)
    if (!ok) outside++
    cdp(ok ? "Fetch.continueRequest" : "Fetch.failRequest", ok ? { requestId } : { requestId, errorReason: "BlockedByClient" }).catch(() => {})
  })
  await cdp("Fetch.enable")
  const ready = (code) => until(() => js(code).catch(() => false))
  const nodes = () => js(`[...document.querySelectorAll("#mirror div")].map(e => {
    const b=e.getBoundingClientRect()
    return { label:e.getAttribute("aria-label") ?? e.firstChild?.data ?? "", role:e.getAttribute("role"),
      selected:e.getAttribute("aria-selected")==="true", x:b.x+b.width/2, y:b.y+b.height/2 }
  })`).catch(() => [])
  const find = (list, re, role) => list.find((n) => re.test(n.label) && (!role || n.role === role))
  const wait = (re, role) => until(async () => find(await nodes(), re, role))
  const press = async (re, role = "button") => {
    phase = "press " + re
    let hit = await wait(re, role)
    if (!hit) throw new Error(phase)
    await pause(150)
    hit = find(await nodes(), re, role)
    await mouse(hit.x, hit.y)
    await pause(150)
  }
  const environments = async () => { await press(/^Settings$/); await press(/^Environments$/, null) }
  const sidebar = () => {
    const rows = machines.map((m) => title(m) + ", Example, on " + m.name + ",")
    return until(async () => {
      const list = await nodes()
      return rows.every((row) => list.some((n) => n.label.startsWith(row)))
    }, 25000)
  }
  const all = 'a[href="/-relay/fleet/"]'
  const launch = async () => {
    phase = "open all from the authenticated dashboard"
    if (!await ready(`document.querySelector('${all}')?.textContent === 'Open all'`)) throw new Error(phase)
    await js(`document.querySelector('${all}').click()`)
    phase = "load the combined Blood sidebar"
    if (!await sidebar()) throw new Error(phase)
  }
  if (single) {
    phase = "open the single-server client"
    await page.go(machines[0].local + "/")
    requireThat("a regular single-server build still offers pairing", await ready('!document.querySelector("#notice form")?.hidden && document.querySelector("#notice h1")?.textContent === "Pair this browser"'))
  }
  phase = "complete one local issuer sign-in"
  await page.go(origin + "/signin")
  if (!await ready(`document.readyState === "complete" && !!document.querySelector('${all}')`)) throw new Error(phase)
  await js('localStorage.setItem("t3code:machines", "manual"); sessionStorage.setItem("t3code:open", "manual")')
  const storage = () => js(`(async () => ({ local: Object.keys(localStorage).length,
    session: Object.keys(sessionStorage).filter(k => k !== "htmx-current-path-for-history" || sessionStorage[k] !== "/").length,
    manual: localStorage.getItem("t3code:machines") === "manual" && sessionStorage.getItem("t3code:open") === "manual",
    indexed: (await indexedDB.databases()).length }))()`)
  const baseline = await storage()
  const after = page.requests.length
  await launch()
  requireThat("one sign-in opens four sets of threads with identical ids", issuer.tokens === 1 && new Set(machines.flatMap(keys)).size === 4)
  requireThat("the account page never offers pairing or exposes a test host", await js('!document.querySelector("#notice form") && !globalThis.t3page'))
  await environments()
  const map = await wait(/^This browser, 4 machines$/)
  const list = await nodes()
  requireThat("the Environments map lists four online machines and no pairing action", map && machines.every((m) => find(list, new RegExp("^" + m.name + ", Online"))) && !find(list, /Add environment|Pairing link/))
  await key("Escape")
  await press(/^Review Studio, Example, on Studio,/)
  phase = "rename the selected thread"
  await key("k", 4); await pause(250); await type("Rename thread"); await pause(250); await key("Enter")
  if (!await wait(/^Thread title$/)) throw new Error(phase)
  await key("a", 4); await type("Studio edited"); await key("Enter")
  requireThat("a write reaches only the selected machine", await until(() => machines.every((m) => title(m) === (m.name === "Studio" ? "Studio edited" : "Review " + m.name))))
  const remembered = () => js('sessionStorage.getItem("bloodcode:fleet:open")')
  const scoped = await until(async () => /^[\w.-]+\/t$/.test(await remembered()), 2000)
  const saved = await storage()
  check("only a scoped thread id is added to browser storage", scoped && saved.manual && saved.local === baseline.local &&
    saved.session === baseline.session + 1 && saved.indexed === baseline.indexed, { scoped: !!scoped, baseline, saved })
  const reload = async () => {
    await js("window.beforeReload=true")
    await cdp("Page.reload")
    if (!await ready('!window.beforeReload && document.readyState === "complete"')) throw new Error(phase)
  }
  phase = "restore the open thread after refresh"
  await reload()
  check("refresh reopens Studio and brings back all four machines", await sidebar() && await until(async () => find(await nodes(), /^Studio edited, Example, on Studio,/)?.selected))
  await press(/^Dashboard$/)
  await launch()
  requireThat("returning to Open all uses the same issuer session", issuer.tokens === 1)
  const lab = machines[3]
  phase = "disconnect one machine"
  await stop(lab.child)
  requireThat("an offline machine keeps its threads beside the live ones", await wait(/^Review Lab, Example, on Lab, which is offline/) && await sidebar())
  await reload()
  await environments()
  requireThat("after a cold reload the offline machine stays on the map", await wait(/^Lab, Offline/) && await wait(/^This browser, 4 machines$/))
  phase = "restart Lab"
  await lab.boot()
  requireThat("Lab automatically reconnects with no pairing or extra login", await wait(/^Lab, Online/) && issuer.tokens === 1)

  // Advance only this document's clock. Focus must clear protected content right
  // away, without waiting for a poll, a network response or even a navigation.
  phase = "wake after dashboard expiry"
  const cleared = await js(`(() => {
    const later = Date.now() + 31 * 86400000
    Date.now = () => later
    window.dispatchEvent(new Event("focus"))
    return !document.querySelector("#app canvas, #mirror") && !sessionStorage.getItem("bloodcode:fleet:open")
  })()`)
  requireThat("expired content is cleared on wake before the next navigation", cleared)
  await launch()
  // One machine can insist on local approval. Do not approve it, enter a code,
  // or expose the challenge. The other three machines remain usable throughout.
  phase = "enable local approval on Lab"
  await stop(lab.child)
  configure(lab, { requireConnectDeviceApproval: true })
  await reload()
  await environments()
  if (!await wait(/^Lab, Offline/)) throw new Error(phase)
  await lab.boot()
  requireThat("a real pending token exchange shows approval without pairing", await wait(/^Lab, Waiting for approval/) &&
    pending(lab) === 1 && await wait(/^Office, Online/) && issuer.tokens === 1)
  await press(/^List$/) // The account stands below the map.
  await press(/^Sign out…$/)
  await press(/^Sign out$/)
  phase = "wait for the dashboard to sign out"
  if (!await ready('location.pathname === "/" && !!document.querySelector(\'a[href="/signin"]\')')) throw new Error(phase)
  requireThat("sign-out revokes every machine session and pending grant", await until(() => machines.every((m) => !keys(m).length && !pending(m))))
  requireThat("sign-out removes only account state", !await remembered() && await js('localStorage.getItem("t3code:machines") === "manual" && sessionStorage.getItem("t3code:open") === "manual"'))
  const asked = page.requests.slice(after).map((u) => new URL(u))
  const sockets = asked.filter((u) => u.protocol === "wss:")
  const pictures = asked.filter((u) => u.pathname.startsWith("/api/assets/"))
  check("Studio's synthetic image uses only the fixed asset URL on its machine", statuses.has("file 200") &&
    pictures.length > 0 && pictures.every((u) => u.href === machines[2].url + "/api/assets/file"))
  requireThat("four exact socket origins use only protocol options in their URLs", new Set(sockets.map((u) => u.host)).size === 4 &&
    sockets.every((u) => allowed.has("https://" + u.host) && u.pathname + u.search === "/ws?orchestrationProtocol=2&frameParts=1"))
  check("no secret URL or pairing endpoint", asked.every((u) =>
    !/pair|ticket=|code=|token=|proof=|dpop=|\/api\/auth\/session|\/api\/assets\/(?!file$)/i.test(u.pathname + u.search) && !u.hash))
  check("no outside request", outside === 0, { outside })
  check("no uncaught exception", !exceptions.length, exceptions)
} catch {
  // Browser, connector and issuer errors may contain one-use credentials. Print no payloads.
  const screen = await page?.js(`(() => {
    const labels = [...document.querySelectorAll("#mirror div")].map(e => e.getAttribute("aria-label") || "")
    return { stopped: /stopped|could not start/.test(document.querySelector("#notice h1")?.textContent),
      buttons: labels.filter(Boolean).length, threads: labels.filter(s => /^(Review |Studio edited)/.test(s)).length,
      online: labels.filter(s => s.includes(", Online")).length }
  })()`).catch(() => undefined)
  check(phase, false, page && { screen, responses: Object.fromEntries(statuses), errors: page.errors.length,
    cors: page.errors.filter((e) => /CORS policy/.test(e)).length,
    sockets: page.requests.filter((u) => u.startsWith("wss:")).length })
} finally {
  await page?.close()
  edge?.close()
  await finish()
}
