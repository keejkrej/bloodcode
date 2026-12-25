// A machine this browser does not have, connected to through the link another one has to it; and
// what the page shows of a machine that is off when the page is loaded. Both machines are official
// servers (`OFFICIAL_T3`), the second one behind TLS; three ports after the page's own are used.
import { createHash, X509Certificate } from "node:crypto"
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fleet } from "../tools/fleet-machines.mjs"

export async function machines({ port }) {
  const official = process.env.OFFICIAL_T3
  if (!official) throw new Error("OFFICIAL_T3 is not set")
  const root = realpathSync(mkdtempSync(join(tmpdir(), "t3-web-connect-"))), f = fleet(root), ca = f.certificate("ca")
  // One of ours, in the place of an official one, takes a page from elsewhere only when told.
  const page = { BLOODCODE_WEB_ORIGIN: "http://127.0.0.1:" + port }
  const one = f.machine("one", official, port + 1, { environmentName: "One" }, { NODE_EXTRA_CA_CERTS: ca.pem, ...page }), two = f.machine("two", official, port + 2, { environmentName: "Two" }, page)
  await Promise.all([one.start(), two.start()])
  // It links to no plain loopback address, but takes one that is written like this.
  const host = `[::ffff:7f00:1]:${port + 3}`, cert = f.certificate("leaf", "IP:127.0.0.1,IP:::ffff:127.0.0.1", ca), door = await f.proxy("127.0.0.1", port + 3, two.port, cert)
  const pin = createHash("sha256").update(new X509Certificate(readFileSync(cert.pem)).publicKey.export({ type: "spki", format: "der" })).digest("base64")
  let gone = false
  return {
    args: [`--ignore-certificate-errors-spki-list=${pin}`], hosts: [`127.0.0.1:${one.port}`, host], codes: [await one.code(), await two.code()],
    away: () => gone, one, two, tls: `https://${host}`, dir: f.repoOf("two"),
    drop: async () => { gone = true; await two.stop("SIGKILL") },
    close: async () => { door.close(); await Promise.all([one.stop(), two.stop()]); rmSync(root, { recursive: true, force: true }) },
  }
}

export default async (t) => {
  const { page, say, wait, seen, reads, press, shot, key, type, sleep, more } = t
  const environments = async () => { await press("Settings", "button"); await press("Environments"); await wait("Add environment", { role: "button" }) }
  const add = async (link) => { await press("Add environment", "button"); await press("backend.example.com"); await type(link); await key("Enter") }
  const online = (name) => wait(new RegExp(`^${name}, Online`), { ms: 15000 })
  const palette = async (what) => { await key("k", 4); await sleep(250); await type(what); await sleep(250); await key("Enter"); await sleep(300) }
  const remove = async (name) => { await press(new RegExp(`^${name}, (Online|Offline)`)); await press(`More actions for ${name}`, "button"); await press(/^Remove from this device/); await press("Remove", "button"); await sleep(600) }
  const store = (base, name) => t.js(`(async () => {
    const db = await new Promise((ok) => { const r = indexedDB.open(${JSON.stringify(base)}, 1); r.onupgradeneeded = () => r.result.createObjectStore(${JSON.stringify(name)}); r.onsuccess = () => ok(r.result) })
    const s = db.transaction(${JSON.stringify(name)}).objectStore(${JSON.stringify(name)}), of = (r) => new Promise((ok) => { r.onsuccess = () => ok(r.result) })
    const [keys, all] = await Promise.all([of(s.getAllKeys()), of(s.getAll())])
    db.close()
    return keys.map((k, i) => [k, typeof all[i] === "string" ? all[i] : ""])
  })()`)
  const lists = async () => Object.fromEntries(await store("t3code-threads", "threads"))
  const id = (await (await fetch(`${more.two.url}/.well-known/t3/environment`)).json()).environmentId

  await page.go(`${t.origin}/pair#token=${t.code}`)
  if (!say(await wait("Add project", { role: "button" }), "the page opens with the server it came from")) return
  await t.words()
  // High enough for all of the page about machines.
  await page.size(1200, 1900, 1, false); await sleep(300)
  await environments()
  await add(`${more.one.url}/pair#token=${more.codes[0]}`)
  say(await online("One"), "the first machine is added with its pairing link")
  await add(`${more.tls}/pair#token=${more.codes[1]}`)
  say(await online("Two"), "and the second")

  await press(/^One, Online/); await press("Link", "button"); await sleep(200)
  await press(/^Machine/, "button"); await press("Two"); await sleep(200)
  await press(/^What agents here may do there/, "button"); await press("Full access"); await sleep(200); await shot("link")
  await press("Link", "button")
  say(await reads(/Links to 1 machine/, 15000), "the first is linked to the second")
  await remove("Two")
  say((await seen(/^Two, (Online|Offline)/)).length === 0 && (await store("t3code-machines", "sessions")).every(([k]) => k !== id), "the second is removed, with its session")
  await press(/^Two, known only through a link/)
  say(await reads(/Known only through a link/), "the page offers to connect to it"); await shot("found")
  await press("Add environment", "button")
  say(await online("Two"), "one press connects to it, without an address or a code"); await shot("connected")
  say((await store("t3code-machines", "sessions")).some(([k]) => k === id) && (await seen(/known only through a link/)).length === 0, "with a session of its own")
  await press("Close settings", "button")

  await palette("New thread on Two"); await t.pickFolder(more.dir); await sleep(1200)
  await palette("New thread on Two"); await sleep(300); await reads(/ Two +Current checkout/)
  await press("Message"); await type("WRITE where.txt two"); await key("Enter")
  say(await reads(/Worked for/, 15000), "a thread is worked on there")
  await more.drop()
  const kept = await (async () => { for (let i = 0; i < 80; i++) { const l = (await lists())[id]; if (l && JSON.parse(l).threads.length === 1) return JSON.parse(l); await sleep(100) } })()
  say(kept, "when it goes away, its list is kept")
  const title = kept?.threads[0]?.title ?? "nothing"
  say(!/Worked for|"text"|"messages"|Bearer|eyJ/.test(JSON.stringify(kept)) && !(await t.js("JSON.stringify({ ...localStorage })")).includes(more.dir), "with names only, and nothing of it is in the text the page keeps elsewhere")

  say(await reads(/Two disconnected/, 12000), "its open thread says that it is not connected")
  await press("Message"); await type("hello"); await key("Enter")
  say(await reads(/Not connected: message not sent/) && (await seen("Submit message", "button")).length === 0, "and a message to it is not sent, with the reason"); await shot("unsent")

  await page.go(t.origin); await wait(/^(Message|New thread)/); await t.words()
  const named = new RegExp(title.slice(0, 12).replace(/[^\w ]/g, ".")), row = await wait(named, { ms: 9000 }) && (await seen(named))[0] // The last one is the header's.
  say(row, `loaded again without it, the page still lists its thread (${title})`)
  if (row) { await t.mouse(row.x + row.w / 2, row.y + row.h / 2); await sleep(400) }
  say(await reads(/This thread is on Two, which does not answer\. Its messages appear once it does/, 12000) && (await seen("Message")).length === 0, "which says why its messages are not there, and takes no new one"); await shot("away")
  await environments()
  say(await wait(/^Two, Offline/, { ms: 9000 }) && await press(/^Two, Offline/) && await reads(/as of (just now|.* ago)/), "the machine's row says how old the list is"); await shot("old")
  await more.two.start()
  say(await online("Two") && Object.keys(await lists()).includes(id), "it comes back by itself")
  await remove("Two")
  await sleep(300)
  say(!Object.keys(await lists()).includes(id) && (await store("t3code-machines", "sessions")).every(([k]) => k !== id), "and once removed, neither its list nor its session is left")
  await t.dump()
}
