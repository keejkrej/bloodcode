// Several machines in one page: the server it came from, one of ours behind a TLS proxy whose
// certificate only this Chrome trusts, and the official one. `OFFICIAL_T3` names that program, and
// the three ports after the page's own are used too.
import { createHash, X509Certificate } from "node:crypto"
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fleet } from "../tools/fleet-machines.mjs"

export async function machines({ t3, port }) {
  const official = process.env.OFFICIAL_T3
  if (!official) throw new Error("OFFICIAL_T3 is not set")
  const root = realpathSync(mkdtempSync(join(tmpdir(), "t3-web-fleet-"))), f = fleet(root)
  // Ours takes a page from elsewhere only when told; the official one takes any, and passes this over.
  const page = { BLOODCODE_WEB_ORIGIN: "http://127.0.0.1:" + port }
  const box = f.machine("box", t3, port + 1, { environmentName: "Box" }, page), hub = f.machine("hub", official, port + 2, { environmentName: "Hub" }, page)
  await Promise.all([box.start(), hub.start()])
  const ca = f.certificate("ca"), cert = f.certificate("leaf", "DNS:localhost,IP:127.0.0.1", ca), door = await f.proxy("127.0.0.1", port + 3, box.port, cert)
  const pin = createHash("sha256").update(new X509Certificate(readFileSync(cert.pem)).publicKey.export({ type: "spki", format: "der" })).digest("base64")
  const codes = [await box.code(), await box.code(), await hub.code()]
  let gone = false
  return {
    args: [`--ignore-certificate-errors-spki-list=${pin}`], hosts: [`127.0.0.1:${hub.port}`, `localhost:${port + 3}`], codes,
    away: () => gone, box, hub, tls: `https://localhost:${port + 3}`, repos: ["box", "hub"].map((n) => f.repoOf(n)),
    drop: async () => { gone = true; await hub.stop("SIGKILL") },
    close: async () => { door.close(); await Promise.all([box.stop(), hub.stop()]); rmSync(root, { recursive: true, force: true }) },
  }
}

export default async (t) => {
  const { page, say, wait, seen, reads, press, shot, key, type, sleep, more } = t
  const [boxCode, boxAgain, hubCode] = more.codes
  const at = (dir, name) => { const p = join(dir, name); return existsSync(p) ? readFileSync(p, "utf8").trim() : "" }
  const comes = async (dir, name, word) => { for (let i = 0; i < 150; i++) { if (at(dir, name) === word) return true; await sleep(100) } return false }
  const palette = async (what) => { await key("k", 4); await sleep(250); await type(what); await sleep(250); await key("Enter"); await sleep(300) }
  const environments = async () => { await press("Settings", "button"); await press("Environments"); await wait("Add environment", { role: "button" }) }
  const add = async (address, code = "") => {
    await press("Add environment", "button"); await press("backend.example.com"); await type(address)
    if (code) { await press("PAIRCODE"); await type(code) }
    await key("Enter")
  }
  // As in the original, the word that it was added lies over the button for the next one.
  const added = async (name) => { const row = await online(name); await reads(new RegExp(`${name} is added`)); await press("Dismiss", "button"); return row }
  const online = (name) => wait(new RegExp(`^${name}, Online`), { ms: 15000 })
  const project = async (machine, dir) => {
    // Without a project there, it asks for one first.
    await palette(`New thread on ${machine}`)
    if (!await t.pickFolder(dir)) return false
    await sleep(1200)
    await palette(`New thread on ${machine}`); await sleep(300)
    return reads(new RegExp(` ${machine} +Current checkout`))
  }
  const send = async (text) => { await press("Message"); await type(text); await reads(new RegExp(text.slice(0, 8))); await key("Enter") }
  const kept = () => t.js(`(async () => {
    const db = await new Promise((ok) => { const r = indexedDB.open("t3code-machines", 1); r.onsuccess = () => ok(r.result) })
    const all = await new Promise((ok) => { const r = db.transaction("sessions").objectStore("sessions").getAll(); r.onsuccess = () => ok(r.result) })
    db.close()
    return { lists: JSON.stringify({ ...localStorage }), tab: Object.keys(sessionStorage).filter((k) => k.startsWith("t3code:session:")).length, bound: all.map((s) => [s.key.extractable, s.key.type, Object.keys(s.jwk).join()]) }
  })()`)

  await page.go(`${t.origin}/pair#token=${t.code}`)
  if (!say(await wait("Add project", { role: "button" }), "the page opens with the server it came from")) return
  await t.words()

  await environments()
  await add("http://mini.local:3773", "ABC")
  say(await reads(/number, such as/), "an unencrypted address by name is refused, with a reason"); await shot("refused")
  await press("Cancel", "button")
  await add(more.tls, "WRONGCODE")
  say(await reads(/did not accept this code/), "a wrong code is refused")
  await press("Cancel", "button")
  await add(more.tls, boxCode)
  say(await added("Box"), "a machine behind TLS is added with its address and a code")
  say(!/Signed in only until this tab is closed/.test(await t.words()), "and not only for as long as the tab is open")
  await add(`${more.hub.url}/pair#token=${hubCode}`)
  say(await added("Hub"), "an official server is added with its pairing link")
  await sleep(700); await shot("environments")
  const k = await kept()
  say(k.bound.length === 2 && k.bound.every((b) => b.join() === "false,private,kty,crv,x,y") && k.tab === 0, `both sessions are tied to keys that cannot be read, and none is the tab's (${JSON.stringify(k.bound)}, ${k.tab})`)
  say(!/token|Bearer|eyJ/i.test(k.lists.replace(/t3code:[a-z]+/g, "")) && !more.codes.some((c) => k.lists.includes(c)), "nothing else that is kept holds a code or token")
  await press("Close settings", "button")

  const [boxDir, hubDir] = more.repos
  await project("Hub", hubDir); await send("WRITE where.txt hub")
  say(await comes(hubDir, "where.txt", "hub"), "a message runs on the official machine")
  await project("Box", boxDir); await send("WRITE where.txt box")
  say(await comes(boxDir, "where.txt", "box") && at(hubDir, "where.txt") === "hub", "and another one on ours, only there")
  await sleep(400); await shot("both")

  // One dies while a thread streams on another.
  await send("COUNT 60"); await reads(/Number 5\./)
  await more.drop()
  say(await wait(/Hub offline/, { ms: 9000 }) !== null || await reads(/Hub offline/), "the one that stopped is shown as offline"); await shot("one-away")
  const number = async () => Math.max(0, ...[...(await t.words()).matchAll(/Number (\d+)\./g)].map((m) => Number(m[1])))
  const first = await number(); await sleep(1500)
  say(await number() >= first + 8, `the other thread goes on meanwhile (${first} to ${await number()})`)
  await more.hub.start()
  // A turn that has ended folds its steps away.
  const ended60 = await reads(/COUNT 60.*Worked for/s, 15000)
  await press(/^Worked for/); await press("Scroll to end")
  say(ended60 && await reads(/Number 60\./), "to its end")
  await environments()
  say(await online("Hub"), "the stopped one comes back by itself")

  await page.go(t.origin); await wait("Message"); await t.words(); await environments()
  say(await online("Hub") && await online("Box"), "after a reload all are there without a code")
  // What another tab, or this one after the browser was closed, finds.
  await t.js("Object.keys(sessionStorage).filter((k) => k.startsWith('t3code:session:')).forEach((k) => sessionStorage.removeItem(k))")
  await page.go(t.origin); await wait(/^(Message|New thread)/); await t.words(); await environments()
  say(await online("Hub") && await online("Box"), "in a new tab both are there without a code")
  const ended = more.box.endSessions(); more.ended = more.tls
  await page.go(t.origin); await wait(/^(Message|New thread)/); await t.words(); await environments()
  say(ended === 1 && await wait(/^Box, Sign in again/, { ms: 9000 }) && await online("Hub"), `a machine that ended the session asks for a new code, the other one stays (${ended} ended)`); await shot("sign-in")
  await press(/^Box, Sign in again/); await press("Sign in again", "button"); await press("PAIRCODE"); await type(boxAgain); await key("Enter")
  say(await online("Box"), "which signs it in again")

  await press(/^Hub, /); await press("More actions for Hub", "button"); await press(/^Remove from this device/); await press("Remove", "button"); await sleep(600)
  say((await seen(/^Hub, /)).length === 0 && (await kept()).bound.length === 1, "a removed machine is gone, and its session with it")
  await page.size(390, 844, 3, true); await sleep(600); await shot("phone")
  await t.dump()
}
