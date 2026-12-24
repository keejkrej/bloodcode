// Starts the app: pairs this browser when needed, loads the program, and passes things between it
// and the page. `web/src/page.blood` says what each call means.
import { Host } from "./host.js"
import { missing } from "./icons.js"
import * as files from "./files.js"
import * as machines from "./machines.js"
import { Sockets, pair, request, signedIn, takeCode } from "./server.js"

const MAX_FILE = 52428800
const CAME = { open: 1, frame: 2, closed: 3, answer: 4, file: 5, filesEnd: 6, thumbnail: 7, back: 8, answered: 9 }
const utf8 = new TextEncoder()
const notice = document.querySelector("#notice")

/** Puts a message over the app; with `ask`, a field for a pairing code. */
function tell(title, text, { ask, again } = {}) {
  notice.querySelector("h1").textContent = title
  notice.querySelector("p").textContent = text
  notice.querySelector("form").hidden = !ask
  notice.querySelector("#again").hidden = !again
  notice.hidden = false
  if (ask) notice.querySelector("input").focus()
}
notice.querySelector("#again").addEventListener("click", () => location.reload())

/** The link to another machine that this page was opened with, until the program takes it. */
let offer = ""

/** Asks for a pairing code until one works. */
function askForCode(why) {
  const form = notice.querySelector("form"), field = form.querySelector("input")
  tell("Pair this browser", why || "Open the pairing link that t3 printed, or type its code here.", { ask: true })
  return new Promise((done) => {
    form.onsubmit = async (e) => {
      e.preventDefault()
      const code = field.value.trim()
      field.value = ""
      if (!code) return
      const trouble = await pair(code)
      if (trouble) tell("Pair this browser", trouble, { ask: true })
      else { notice.hidden = true; done() }
    }
  })
}

async function enter() {
  const link = takeCode(), code = link.code
  offer = link.offer
  if (code) {
    const trouble = await pair(code)
    if (!trouble) return
    // A link opened twice is fine when the first time worked.
    if (await signedIn() !== "yes") return askForCode(trouble)
    return
  }
  // Without an answer the app starts anyway: it shows that, and tries again.
  if (await signedIn() === "no") return askForCode(offer ? "This browser needs a code from the T3 server of this page first. Then it asks about the machine in the link." : "")
}

function store(key) { return key === "open" ? sessionStorage : localStorage }

async function start() {
  const host = new Host(document.querySelector("#screen"), document.querySelector("#keys"), document.querySelector("#mirror"))
  const inbox = []
  let now = null, body = new Uint8Array()
  const put = (kind, numbers = [], bytes = new Uint8Array()) => { inbox.push([kind, numbers, bytes]); host.wake() }
  const sockets = new Sockets((n, what, how, why) => {
    if (what === "frame") { put(CAME.frame, [n], utf8.encode(how)); return }
    if (what === "open") { put(CAME.open, [n, how ? 1 : 0]); return }
    put(CAME.closed, [n, how], utf8.encode(why))
    if (how === 2 && own === n) askForCode(why).then(() => location.reload())
  })
  let own = 0
  const answer = async (ask, work) => {
    let good = 1, said = ""
    try { said = await work() ?? "" } catch (e) { good = 0; said = e.message }
    put(CAME.answered, [ask, good], utf8.encode(said))
  }
  const attach = (list) => {
    for (const f of list) { const [path, name] = files.keep(f, f.name); put(CAME.file, [f.size], utf8.encode(`${path}\n${name}`)) }
    put(CAME.filesEnd)
  }
  host.onfiles = attach
  const text = (at, len) => host.string(at, len), clock = performance.timeOrigin
  const dark = matchMedia("(prefers-color-scheme: dark)")
  dark.addEventListener("change", () => host.wake())
  addEventListener("online", () => put(CAME.back))
  document.addEventListener("visibilitychange", () => { if (!document.hidden) put(CAME.back) })

  const page = {
    t3_web_host_now: () => BigInt(Math.round(performance.now() * 1e6)),
    t3_web_host_wall: () => BigInt(Math.round((clock + performance.now()) * 1000)) * 1000n,
    t3_web_host_zone: (ms) => BigInt(-new Date(Number(ms)).getTimezoneOffset()),
    t3_web_host_random: (at, len) => { crypto.getRandomValues(host.bytes(at, len)) },
    t3_web_host_dark: () => (dark.matches ? 1 : 0),
    t3_web_host_next: () => { now = inbox.shift() ?? null; body = now?.[2] ?? new Uint8Array(); return now ? now[0] : 0 },
    t3_web_host_number: (i) => BigInt(now?.[1][i] ?? 0),
    t3_web_host_size: () => BigInt(body.length),
    t3_web_host_take: (at, len) => { host.bytes(at, len).set(body.subarray(0, len)) },
    t3_web_host_wake: (ms) => { host.due = Math.min(host.due, Number(ms > 60000n ? 60000n : ms)) },
    t3_web_host_encrypted: () => (location.protocol === "https:" ? 1 : 0),
    t3_web_host_origin: () => { body = utf8.encode(location.origin) },
    t3_web_host_open_socket: (n, id, idLen, u, uLen) => { const who = text(id, idLen); if (!who) own = Number(n); sockets.open(Number(n), who, text(u, uLen)) },
    t3_web_host_close_socket: (n) => sockets.close(Number(n)),
    t3_web_host_send: (n, at, len) => sockets.send(Number(n), text(at, len)),
    t3_web_host_greet: (ask, u, uLen) => { const url = text(u, uLen); answer(Number(ask), () => machines.greet(url)) },
    t3_web_host_pair: (ask, u, uLen, i, iLen, c, cLen, bound) => { const url = text(u, uLen), id = text(i, iLen), code = text(c, cLen); answer(Number(ask), () => machines.enlist(url, id, code, !!bound)) },
    t3_web_host_link_code: (ask, i, iLen, u, uLen, a, aLen) => { const id = text(i, iLen), url = text(u, uLen), access = text(a, aLen); answer(Number(ask), () => machines.linkCode(id, url, access)) },
    t3_web_host_forget: (at, len) => { machines.forget(text(at, len)) },
    t3_web_host_keep_threads: (i, iLen, t, tLen) => { machines.keepThreads(text(i, iLen), text(t, tLen)) },
    t3_web_host_recall: (ask, i, iLen) => { const id = text(i, iLen); answer(Number(ask), () => machines.threadsOf(id)) },
    t3_web_host_fetch: async (n, id, w, wLen, u, uLen, secret, m, mLen, p, pLen, h, hLen, f, fLen, keep) => {
      const who = text(w, wLen), url = text(u, uLen), method = text(m, mLen), path = text(p, pLen), lines = text(h, hLen).split("\n"), name = text(f, fLen)
      const headers = {}
      for (let i = 0; i + 1 < lines.length; i += 2) headers[lines[i]] = lines[i + 1]
      // A body is a file the page holds, or the words after "text:".
      const sent = keep || !name ? undefined : name.startsWith("text:") ? name.slice(5) : files.file(name)
      let status = 0, got = ""
      if (!keep && name && !sent) got = "The file is no longer there."
      else if (sent && sent.size > MAX_FILE) got = `${name.split("/").pop()} is over 50 MB.`
      else [status, got] = await (who ? machines.requestAt(who, url, method, path, headers, sent, !!keep, !!secret) : request(method, path, headers, sent, !!keep))
      if (got instanceof Blob) got = files.keep(got, name)[0]
      put(CAME.answer, [Number(n), Number(id), status], utf8.encode(got))
    },
    t3_web_host_load: (at, len) => { const key = text(at, len); let had = ""; if (key === "offer") { had = offer; offer = "" } else try { had = store(key).getItem("t3code:" + key) ?? "" } catch {} body = utf8.encode(had) },
    t3_web_host_save: (at, len, t, tLen) => { const key = text(at, len); try { store(key).setItem("t3code:" + key, text(t, tLen)) } catch {} },
    t3_web_host_pick_files: () => files.pick(attach),
    t3_web_host_keep_text: (at, len) => attach([new File([text(at, len)], `pasted-text-${Date.now()}.txt`, { type: "text/plain" })]),
    t3_web_host_thumbnail: async (at, len, side) => {
      const path = text(at, len), rgba = await files.thumbnail(path, side), name = utf8.encode(path)
      const all = new Uint8Array(name.length + (rgba?.length ?? 0))
      all.set(name)
      if (rgba) all.set(rgba, name.length)
      put(CAME.thumbnail, [rgba ? side : 0, name.length], all)
    },
    t3_web_host_open_file: (at, len) => files.show(text(at, len)),
    t3_web_host_open_url: (at, len) => { const url = text(at, len); if (/^https?:\/\//i.test(url)) window.open(url, "_blank", "noopener,noreferrer") },
  }
  const { instance } = await WebAssembly.instantiateStreaming(fetch("/app.wasm"), { env: { ...host.imports(), ...page } })
  const program = instance.exports
  host.memory = program.memory
  program.__wasm_call_ctors()
  const app = program.t3_web_open(host.w, host.h)
  host.turn = () => program.t3_web_turn(app)
  host.onstop = (e) => {
    // The program notes what stopped it: a kind, a place, and the function's name.
    const at = program.__blood_last_trap_ptr?.() >>> 0, note = at ? new DataView(host.memory.buffer, at, 16) : null
    const [kind, place, name, len] = note ? [0, 4, 8, 12].map((i) => note.getUint32(i, true)) : []
    console.error(e, kind ? `kind ${kind} at ${place} in ${name + len <= host.memory.buffer.byteLength ? host.string(name, len) : ""}` : "")
    sockets.closeAll()
    tell("The page stopped", "Something went wrong in this page. Your threads are safe on the server.", { again: true })
  }
  // For `web/check.mjs`: what is on screen, and which icons have no drawing.
  globalThis.t3page = { host, missing }
  host.run()
}

try { await enter(); await start() } catch (e) {
  console.error(e)
  tell("The page could not start", typeof WebAssembly === "undefined" ? "This browser has no WebAssembly." : "Try loading it again.", { again: true })
}
