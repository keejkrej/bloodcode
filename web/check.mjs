// The steps of `check.sh`, which sets up the home and the repository.
import { execFileSync, spawn } from "node:child_process"
import { existsSync, readFileSync, writeFileSync, openSync } from "node:fs"
import { basename, dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { open, sleep } from "./chrome.mjs"

const [t3, port, out, client, home, firstRepo] = process.argv.slice(2)
// `STEPS` names another file, to try something out. It may bring its own repository, settings and
// environment for the server (`prepare`), as when `gh` has to be a stand-in, and more machines
// beside it (`machines`).
const plan = await import(process.env.STEPS ?? "./steps.mjs")
const own = plan.prepare?.({ root: dirname(firstRepo), home, agent: join(dirname(fileURLToPath(import.meta.url)), "../desktop/src/shell/stand_in_claude.mjs") }) ?? {}
const repo = own.repo ?? firstRepo
const origin = `http://127.0.0.1:${port}`
const agent = join(dirname(fileURLToPath(import.meta.url)), "../desktop/src/shell/stand_in_claude.mjs")
writeFileSync(join(home, "userdata/settings.json"), JSON.stringify({
  defaultRuntimeMode: "approval-required",
  providerInstances: { codex: { driver: "codex", enabled: false }, claudeAgent: { driver: "claudeAgent", enabled: true, config: { binaryPath: agent } } },
  ...own.settings,
}))
const env = { ...(own.env ?? process.env), T3CODE_CLIENT_DIR: client, BLOODCODE_CLIENT_DIR: client }

let server = null, away = false
// Also when this process ends in the middle, as when nobody reads its output any more.
process.on("exit", () => server?.kill("SIGKILL"))
for (const s of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(s, () => process.exit(1))
const listening = async () => { try { return (await fetch(`${origin}/.well-known/t3/environment`)).ok } catch { return false } }
async function start() {
  const log = openSync(join(home, "server.log"), "a")
  server = spawn(t3, ["serve", "--base-dir", home, "--host", "127.0.0.1", "--port", port], { env, cwd: home, stdio: ["ignore", log, log] })
  // Asking the login shell for its PATH may take 25 s on a busy machine.
  for (let i = 0; i < 400; i++) { if (await listening()) return; await sleep(100) }
  throw new Error("the server did not start; see server.log in the home")
}
async function stop() {
  const old = server
  server = null
  away = true
  if (!old || old.exitCode !== null) return
  const gone = new Promise((r) => old.on("exit", r))
  old.kill("SIGTERM")
  const slow = setTimeout(() => old.kill("SIGKILL"), 8000)
  await gone
  clearTimeout(slow)
}

let failed = 0
const say = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failed++; return ok }
const began = Date.now()
let page = null, more = {}
try {
  await start()
  const code = JSON.parse(execFileSync(t3, ["auth", "pairing", "create", "--json", "--base-dir", home], { env, cwd: home })).credential
  // More machines come with Chrome arguments that let the page trust them, and their addresses.
  more = await plan.machines?.({ t3, port: Number(port), home }) ?? {}
  page = await open({ width: 1200, height: 800, args: more.args })
  const { js, mouse, key, type } = page

  // What the page tells screen readers is also how this check reads the screen.
  const nodes = () => js(`[...document.querySelectorAll("#mirror div")].map((e) => { const b = e.getBoundingClientRect(); return { role: e.getAttribute("role") ?? "", label: e.getAttribute("aria-label") ?? e.firstChild?.data ?? "", value: e.firstChild?.data ?? "", x: b.x, y: b.y, w: b.width, h: b.height, off: e.getAttribute("aria-disabled") === "true", selected: e.getAttribute("aria-selected") === "true" } })`)
  const seen = async (want, role) => (await nodes()).filter((n) => (!role || n.role === role) && (typeof want === "string" ? n.label === want : want.test(n.label) || want.test(n.value)))
  const wait = async (want, { role, ms = 8000 } = {}) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(80)) { const all = await seen(want, role); if (all.length) return all[all.length - 1] }
    return null
  }
  // The conversation's words are drawn, not told; the painter notes them when asked to.
  const lost = async (want, ms = 20000) => {
    // Between two tries it is gone for a moment too.
    for (let end = Date.now() + ms, n = 0; Date.now() < end; await sleep(100)) { n = want.test(await words()) ? 0 : n + 1; if (n === 5) return true }
    return false
  }
  const words = () => js("(t3page.host.painter.read ??= [], t3page.host.painter.read.join(' '))")
  const reads = async (want, ms = 8000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(80)) if (want.test(await words())) return true; const all = await words(); console.log(`     it reads: ${all.slice(0, 300)} … ${all.slice(-500)}`); await page.shot(join(out, `failed-${shots}.png`)); return false }
  const press = async (want, role) => {
    let n = await wait(want, { role })
    // Lines still arriving move it, so wait until it stands still.
    for (let i = 0, was; n && i < 40 && (!was || was.x !== n.x || was.y !== n.y); i++) { was = n; await sleep(120); n = await wait(want, { role }) }
    if (!n) return say(false, `there is something to press called ${want}`)
    // A page of the settings scrolls in its window, which ends before the screen does.
    // The first of that name is all that is around the window.
    const close = (await seen("Close settings", "button"))[1]
    const h = close && await js("innerHeight"), over = close && Math.max(0, close.y - 12)
    for (let i = 0; close && i < 4 && (n.y + n.h > h - over - 4 || n.y + n.h / 2 < close.y); i++) {
      await page.wheel(n.x + n.w / 2, h / 2, n.y + n.h / 2 - h / 2)
      await sleep(400)
      n = await wait(want, { role }) ?? n
    }
    await mouse(n.x + n.w / 2, n.y + n.h / 2)
    await sleep(150)
    return true
  }
  const waitForDraft = async () => {
    const prefix = `New thread, ${basename(repo)},`
    for (const end = Date.now() + 8000; Date.now() < end; await sleep(80)) {
      const all = await nodes()
      if (all.some((n) => n.role === "button" && n.selected && n.label.startsWith(prefix)) && all.some((n) => n.label === "Message")) return true
    }
    return false
  }
  // The palette asks where a project comes from; its folder is typed in place of the one it begins with.
  const pickFolder = async (dir) => {
    if (!await press(/^Local folder/, "button") || !await wait(/^Enter path/, { role: "textbox" })) return false
    await key("a", 4); await type(dir)
    // The machine has said that this folder is there, and Enter takes what is typed.
    if (!await wait("Add (Enter)", { role: "button" })) return false
    await key("Enter")
    return true
  }
  // Adding a project already opens its draft. A second New thread press reuses it
  // and moves focus off the composer before the first keystroke.
  const addProject = async () => await press("Add project", "button") && await pickFolder(repo) && await waitForDraft()
  let shots = 0
  const shot = async (name) => { await sleep(120); await page.shot(join(out, `${++shots}-${name}.png`)) }
  const dump = async () => writeFileSync(join(out, "screen.json"), JSON.stringify(await nodes(), null, 1))
  const file = (name) => { const p = join(repo, name); return existsSync(p) ? readFileSync(p, "utf8").trim() : "" }
  const fileComes = async (name, word) => { for (let i = 0; i < 100; i++) { if (file(name) === word) return true; await sleep(100) } return false }
  const tools = { page, more, js, mouse, key, type, nodes, seen, wait, press, pickFolder, addProject, waitForDraft, words, reads, lost, shot, dump, say, file, fileComes, start, stop, code, origin, repo, home, sleep }

  await plan.default({ ...tools, ...own.more })

  // A server that is gone, or only just back, and a wrong code: Chrome notes each on its own.
  const errors = page.errors.filter((e) => !((away || more.away?.()) && /ERR_(CONNECTION_REFUSED|EMPTY_RESPONSE|FAILED)|CORS policy/.test(e)) && !(more.hosts && / 401 .*\/oauth\/token/.test(e)) && !(more.ended && / 401 /.test(e) && e.includes(` ${more.ended}/api/auth/websocket-ticket/`)))
  say(errors.length === 0, `the page had no errors${errors.length ? `: ${[...new Set(errors)].slice(0, 5).join(" | ").slice(0, 600)}` : ""}`)
  const other = page.requests.filter((u) => !/^(data|blob|about):/.test(u) && ![`127.0.0.1:${port}`, ...(more.hosts ?? [])].includes(new URL(u).host))
  say(other.length === 0, `nothing was asked of another address${other.length ? `: ${other.slice(0, 3)}` : ""}`)
  // Only the socket of another machine takes a ticket, which works once: a page cannot send a header there.
  const told = page.requests.map((u) => u.split("#")[0]).filter((u) => [code, ...(more.codes ?? [])].some((c) => u.includes(c)) || /token=|ticket=/i.test(u) && !(/^wss?:/.test(u) && more.hosts?.includes(new URL(u).host)))
  say(told.length === 0, "no address that was asked for held a code or token")
  const missing = await js("[...t3page.missing].join(' ')")
  say(missing === "", `every icon has a drawing${missing ? `, but not ${missing}` : ""}`)
} catch (e) {
  say(false, `the check went on to its end: ${e.stack ?? e}`)
  if (page) await page.shot(join(out, "stopped.png")).catch(() => {})
} finally {
  await page?.close()
  await more.close?.()
  await stop()
}
console.log(`${failed ? `${failed} failed` : "all good"} in ${Math.round((Date.now() - began) / 1000)} s`)
process.exit(failed ? 1 : 0)
