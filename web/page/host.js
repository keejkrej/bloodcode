// The browser's side of the app's window: what a native window does on the desktop, on a canvas.
// `blood_ui_*` are the calls Blood's `ui.WindowHost` makes (`pkg/ui/ui_host_abi.h`); a slice comes
// as an address and a length, 64 bit numbers as BigInt.
import { Painter, widthOf, setFace, metricsOf } from "./paint.js"

const EV = { resize: 2, move: 3, down: 4, up: 5, scroll: 6, key: 7, text: 8, blur: 12, focus: 13, mods: 14, preedit: 15, commit: 16, press: 17, keyUp: 18 }
const CMD = 1, SHIFT = 2, OPT = 4, CTRL = 8, REPEAT = 16, PRECISE = 1 << 22
const NAMED = {
  Tab: 9, Enter: 13, Escape: 27, Backspace: 127, ArrowUp: 0xf700, ArrowDown: 0xf701, ArrowLeft: 0xf702, ArrowRight: 0xf703,
  Delete: 0xf728, Home: 0xf729, End: 0xf72b, PageUp: 0xf72c, PageDown: 0xf72d,
}
for (let i = 1; i <= 12; i++) NAMED["F" + i] = 0xf703 + i
// Shortcuts that stay with the browser.
const BROWSERS = new Set(["r", "t", "w", "q", "l", "0", "-", "=", "+", "p", "tab"])
export const MAC = /mac|iphone|ipad/i.test(navigator.userAgentData?.platform ?? navigator.platform)
const TOUCH = matchMedia("(hover: none) and (pointer: coarse)").matches
const CAPS = 1 | 2 | 512 | 8192 | 16384
const ROLES = ["group", "grid", "group", "list", "listitem", "heading", "", "button", "textbox", "switch", "dialog", "group"]
const HOST = 1n

const utf8 = new TextEncoder(), text8 = new TextDecoder()
const u128 = (low, high) => (BigInt.asUintN(64, high) << 64n) | BigInt.asUintN(64, low)

export class Host {
  constructor(canvas, input, mirror) {
    this.canvas = canvas
    this.input = input
    this.mirror = mirror
    this.painter = new Painter(canvas)
    this.memory = null
    this.events = []
    this.waited = 0
    this.due = 0
    this.drained = 0
    this.shown = 0
    this.turning = false
    this.timer = 0
    this.frame = 0
    this.pasted = ""
    this.preedit = new Uint8Array()
    this.commits = []
    this.caret = null
    this.lastPicture = 0
    this.nodes = new Map()
    this.focusId = 0n
    this.turn = () => false
    this.onstop = () => {}
    this.stopped = false
    // Whether the browser's history leads through the app's places.
    this.places = false
    this.fit()
    this.listen()
  }

  // ---- memory
  bytes(at, len) { return new Uint8Array(this.memory.buffer, at, len) }
  string(at, len) { return len ? text8.decode(this.bytes(at, len)) : "" }
  /** Copies bytes into a slice the program gave; asked with an empty one, says how many there are. */
  put(at, cap, bytes) {
    if (cap === 0) return BigInt(bytes.length)
    if (bytes.length > cap) return 0n
    this.bytes(at, cap).set(bytes)
    return BigInt(bytes.length)
  }

  // ---- turns: one turn takes the waiting events, updates and draws
  push(kind, mods = 0, a = 0, b = 0) {
    if (this.events.length < 4096) this.events.push([kind, mods >>> 0, a | 0, b | 0, performance.now()])
    this.wake()
  }
  /** Runs a turn with the next frame. */
  wake() {
    if (this.stopped || this.frame) return
    if (document.hidden) { this.later(30); return }
    this.frame = requestAnimationFrame(() => { this.frame = 0; this.run() })
  }
  later(ms) {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => { if (document.hidden) this.run(); else this.wake() }, Math.min(ms, 60000))
  }
  /** Runs one now, inside a click or key press, so the browser lets it copy or open a page. */
  run() {
    if (this.turning || this.stopped) return
    this.turning = true
    clearTimeout(this.timer)
    this.drained = this.shown = 0
    this.due = Infinity
    try { this.turn() } catch (e) { this.stopped = true; this.onstop(e); return } finally { this.turning = false }
    this.pasted = ""
    if (this.stopped) return
    if (this.events.length || this.drained || this.shown || this.waited <= 0 || this.due <= 0) this.wake()
    else this.later(Math.min(this.waited, this.due))
  }

  // ---- size
  fit() {
    const box = this.canvas.parentElement.getBoundingClientRect()
    this.w = Math.max(1, box.width)
    this.h = Math.max(1, box.height)
    this.painter.fit(this.w, this.h, window.devicePixelRatio || 1)
  }

  // ---- input
  mods(e) {
    const cmd = MAC ? e.metaKey : e.ctrlKey, ctrl = MAC ? e.ctrlKey : e.metaKey
    return (cmd ? CMD : 0) | (e.shiftKey ? SHIFT : 0) | (e.altKey ? OPT : 0) | (ctrl ? CTRL : 0)
  }
  point(e) {
    const box = this.canvas.getBoundingClientRect()
    return [Math.round((e.clientX - box.x) * 16), Math.round((e.clientY - box.y) * 16)]
  }
  listen() {
    const on = (target, name, f, options) => target.addEventListener(name, f, options)
    const resized = () => {
      // Sign-out removes the canvas while a resize notification can still be queued.
      if (this.stopped) return
      this.fit()
      this.push(EV.resize, 0, Math.round(this.w * 16), Math.round(this.h * 16))
      // Changing a canvas empties it, so it is drawn again before the browser shows it.
      this.run()
      if (!this.shown) this.run()
    }
    new ResizeObserver(resized).observe(this.canvas.parentElement)
    const watchScale = () => matchMedia(`(resolution: ${devicePixelRatio}dppx)`).addEventListener("change", () => { resized(); watchScale() }, { once: true })
    watchScale()
    // A phone's keyboard covers the page's lower part, which then has to do with less.
    if (TOUCH && window.visualViewport) {
      const room = () => { this.canvas.parentElement.style.bottom = `${Math.max(0, innerHeight - visualViewport.height - visualViewport.offsetTop)}px` }
      on(visualViewport, "resize", room)
      on(visualViewport, "scroll", room)
    }

    let finger = null, hold = 0, glide = 0
    on(this.canvas, "pointerdown", (e) => {
      cancelAnimationFrame(glide)
      const [a, b] = this.point(e)
      if (e.pointerType === "touch") {
        finger = { id: e.pointerId, x: e.clientX, y: e.clientY, fromX: e.clientX, fromY: e.clientY, moved: false, vy: 0, vx: 0, t: e.timeStamp }
        hold = setTimeout(() => { if (finger && !finger.moved) { finger = null; this.click(a, b, 1 << 16) } }, 550)
        return
      }
      e.preventDefault()
      this.canvas.setPointerCapture(e.pointerId)
      if (!TOUCH) this.input.focus({ preventScroll: true })
      this.push(EV.move, this.mods(e), a, b)
      this.push(EV.down, this.mods(e) | (e.button === 2 ? 1 << 16 : e.button === 1 ? 2 << 16 : 0), a, b)
      this.run()
    })
    on(this.canvas, "pointermove", (e) => {
      if (e.pointerType === "touch") {
        if (!finger || finger.id !== e.pointerId) return
        if (!finger.moved && Math.hypot(e.clientX - finger.fromX, e.clientY - finger.fromY) < 8) return
        clearTimeout(hold)
        const [a, b] = this.point(e)
        if (!finger.moved) { finger.moved = true; this.push(EV.move, 0, a, b) }
        const dx = e.clientX - finger.x, dy = e.clientY - finger.y, dt = Math.max(1, e.timeStamp - finger.t)
        finger.vx = 0.7 * finger.vx + 0.3 * dx / dt
        finger.vy = 0.7 * finger.vy + 0.3 * dy / dt
        finger.x = e.clientX; finger.y = e.clientY; finger.t = e.timeStamp
        this.push(EV.scroll, PRECISE, Math.round(dx * 16), Math.round(dy * 16))
        return
      }
      const [a, b] = this.point(e)
      const last = this.events[this.events.length - 1]
      if (last && last[0] === EV.move) { last[2] = a; last[3] = b; last[1] = this.mods(e) } else this.push(EV.move, this.mods(e), a, b)
      this.point_out(a / 16, b / 16)
    })
    on(this.canvas, "pointerup", (e) => {
      clearTimeout(hold)
      const [a, b] = this.point(e)
      if (e.pointerType === "touch") {
        const f = finger
        finger = null
        if (!f || f.id !== e.pointerId) return
        if (!f.moved) { this.click(a, b, 0); return }
        let vx = f.vx * 16, vy = f.vy * 16
        const step = () => {
          if (Math.hypot(vx, vy) < 0.6) return
          this.push(EV.scroll, PRECISE, Math.round(vx * 16), Math.round(vy * 16))
          vx *= 0.95; vy *= 0.95
          glide = requestAnimationFrame(step)
        }
        step()
        return
      }
      this.push(EV.up, this.mods(e) | (e.button === 2 ? 1 << 16 : e.button === 1 ? 2 << 16 : 0), a, b)
      this.run()
    })
    on(this.canvas, "pointercancel", () => { clearTimeout(hold); finger = null })
    on(this.canvas, "pointerleave", (e) => { if (e.pointerType !== "touch" && !e.buttons) this.push(EV.move, 0, -16, -16) })
    on(this.canvas, "contextmenu", (e) => e.preventDefault())
    on(this.canvas, "wheel", (e) => {
      if (e.ctrlKey) return // the browser's zoom
      e.preventDefault()
      const k = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? this.h : 1
      const last = this.events[this.events.length - 1], mods = this.mods(e) | (e.deltaMode === 0 ? PRECISE : 0)
      const dx = Math.round(-e.deltaX * k * 16), dy = Math.round(-e.deltaY * k * 16)
      if (last && last[0] === EV.scroll && last[1] === mods) { last[2] += dx; last[3] += dy } else this.push(EV.scroll, mods, dx, dy)
    }, { passive: false })

    on(this.input, "keydown", (e) => {
      if (e.isComposing || e.keyCode === 229) return
      const mods = this.mods(e), again = e.repeat ? REPEAT : 0, named = NAMED[e.key]
      const letter = this.letter(e)
      if (mods & (CMD | CTRL)) {
        if (BROWSERS.has(letter) && !(mods & SHIFT) || e.key === "Tab") return
        // A Mac's browser goes back and forward with these itself.
        if (this.places && MAC && mods === CMD && (letter === "[" || letter === "]")) return
        // The browser gives the pasted text with an event of its own, right after this one.
        if (mods & CMD && letter === "v") { this.pasteMods = mods; return }
        // Windows and Linux type some characters with Ctrl and Alt together.
        if (!MAC && e.ctrlKey && e.altKey && !named && e.key.length === 1 && e.key !== letter) return
      }
      if (named) { this.push(EV.key, mods | again, named); e.preventDefault(); this.run(); return }
      if (mods & (CMD | CTRL) || (mods & OPT && !MAC)) {
        if (!letter) return
        this.push(EV.key, mods | again, letter.codePointAt(0))
        e.preventDefault()
        this.run()
        return
      }
      if (e.key === " " && !this.caret) { this.push(EV.key, mods | again, 32); e.preventDefault(); this.run() }
    })
    on(this.input, "keyup", (e) => {
      const named = NAMED[e.key], letter = this.letter(e)
      this.push(EV.keyUp, this.mods(e), named ?? (letter ? letter.codePointAt(0) : 0))
    })
    on(this.input, "input", (e) => {
      if (e.isComposing || this.composing) return
      const got = this.input.value
      this.input.value = ""
      if (got) this.typed(got, false)
      else if (e.inputType === "deleteContentBackward") { this.push(EV.key, 0, 127); this.run() }
    })
    on(this.input, "compositionstart", () => { this.composing = true })
    on(this.input, "compositionupdate", (e) => {
      this.preedit = utf8.encode(e.data)
      this.push(EV.preedit, this.preedit.length, this.preedit.length, this.preedit.length)
    })
    on(this.input, "compositionend", (e) => {
      this.composing = false
      this.preedit = new Uint8Array()
      this.input.value = ""
      this.push(EV.preedit)
      if (e.data) this.typed(e.data, true)
    })
    on(document, "paste", (e) => {
      if (document.activeElement !== this.input && document.activeElement !== document.body) return
      e.preventDefault()
      const files = [...(e.clipboardData?.files ?? [])]
      if (files.length && this.onfiles) { this.onfiles(files); return }
      this.pasted = e.clipboardData?.getData("text/plain") ?? ""
      this.push(EV.key, this.pasteMods ?? CMD, "v".charCodeAt(0))
      this.pasteMods = undefined
      this.run()
    })
    on(document, "copy", (e) => { if (this.copying !== undefined) { e.clipboardData.setData("text/plain", this.copying); e.preventDefault() } })
    for (const kind of ["dragover", "drop"]) on(window, kind, (e) => {
      e.preventDefault()
      if (kind === "drop" && e.dataTransfer?.files?.length) this.onfiles?.([...e.dataTransfer.files])
    })
    on(window, "blur", () => this.push(EV.blur))
    on(window, "focus", () => { this.push(EV.focus); if (!TOUCH) this.input.focus({ preventScroll: true }) })
    on(document, "visibilitychange", () => { if (!document.hidden) { cancelAnimationFrame(this.frame); this.frame = 0; this.wake() } })
    if (!TOUCH) this.input.focus({ preventScroll: true })
  }
  letter(e) {
    if (e.key.length !== 1) return ""
    const key = e.key.toLowerCase()
    // With Option a Mac types another character, so the key's own name says which it was.
    if (e.altKey || e.key.charCodeAt(0) > 126) {
      const m = /^(?:Key|Digit)(.)$/.exec(e.code)
      if (m) return m[1].toLowerCase()
    }
    if (e.shiftKey) return { "{": "[", "}": "]", "?": "/", "<": ",", ">": ".", ":": ";", '"': "'", "~": "`", "_": "-", "+": "=", "|": "\\", "!": "1", "@": "2", "#": "3", "$": "4", "%": "5", "^": "6", "&": "7", "*": "8", "(": "9", ")": "0" }[key] ?? key
    return key
  }
  typed(text, composed) {
    if (this.caret || composed) {
      const bytes = utf8.encode(text)
      this.commits.push(bytes)
      this.push(EV.commit, composed ? 1 : 0, bytes.length, text.codePointAt(0))
    } else for (const ch of text) this.push(EV.text, 0, 0, ch.codePointAt(0))
    this.run()
  }
  click(a, b, button) {
    this.push(EV.move, 0, a, b)
    this.run()
    this.push(EV.down, button, a, b)
    this.push(EV.up, button, a, b)
    this.run()
    // A phone shows its keyboard only when a field takes the focus during the tap.
    if (TOUCH) { if (this.caret) this.input.focus({ preventScroll: true }); else this.input.blur() }
  }
  /** The hand over what can be pressed, the bar over text fields. */
  point_out(x, y) {
    let best = "default", least = Infinity
    for (const n of this.nodes.values()) {
      if (n.role !== 7 && n.role !== 8 && n.role !== 9) continue
      if (n.w * n.h >= least || n.flags & 8) continue
      let left = n.x, top = n.y
      for (let p = this.nodes.get(n.parent); p; p = this.nodes.get(p.parent)) { left += p.x; top += p.y }
      if (x < left || y < top || x >= left + n.w || y >= top + n.h) continue
      least = n.w * n.h
      best = n.role === 8 ? "text" : "pointer"
    }
    if (best !== this.cursor) this.canvas.style.cursor = this.cursor = best
  }

  // ---- what the app says is on screen, for screen readers (and the browser check)
  a11y(at, count, gone, goneCount, text, textLen, focus, moved) {
    const v = new DataView(this.memory.buffer)
    for (let i = 0; i < goneCount; i++) {
      const id = v.getBigUint64(gone + i * 8, true), n = this.nodes.get(id)
      if (n) { n.el.remove(); this.nodes.delete(id) }
    }
    const grown = new Set()
    for (let i = 0; i < count; i++, at += 64) {
      const id = v.getBigUint64(at, true)
      let n = this.nodes.get(id)
      if (!n) {
        n = { el: document.createElement("div"), text: document.createTextNode(""), parent: null }
        n.el.append(n.text)
        n.el.addEventListener("click", (e) => { e.stopPropagation(); this.push(EV.press, 1, Number(BigInt.asIntN(32, id)), Number(BigInt.asIntN(32, id >> 32n))); this.run() })
        this.nodes.set(id, n)
      }
      // A node's place is told from its parent's corner, and parents come before their children.
      const parent = v.getBigUint64(at + 8, true)
      if (n.parent !== parent || !n.el.isConnected) {
        n.parent = parent
        const over = this.nodes.get(parent)?.el ?? this.mirror
        over.append(n.el)
        grown.add(over)
      }
      n.x = v.getFloat32(at + 16, true); n.y = v.getFloat32(at + 20, true)
      n.w = v.getFloat32(at + 24, true); n.h = v.getFloat32(at + 28, true)
      n.role = v.getUint8(at + 56); n.flags = v.getUint8(at + 57)
      const part = (o) => { const from = v.getUint32(at + o, true), len = v.getUint32(at + o + 4, true); return from + len <= textLen ? this.string(text + from, len) : "" }
      n.el.node = n
      // A control without a label of its own is called by its value.
      const el = n.el
      let label = part(32), value = part(40)
      if (!label && n.role !== 8) { label = value; value = "" }
      const role = ROLES[n.role] ?? ""
      if (role) el.setAttribute("role", role); else el.removeAttribute("role")
      const set = (name, on) => { if (on === null) el.removeAttribute(name); else el.setAttribute(name, on) }
      set("aria-label", role ? label : null)
      n.text.data = role === "textbox" ? value : role ? "" : label
      if (role !== "textbox" && value) set("aria-description", value); else set("aria-description", null)
      set("aria-checked", role === "switch" ? String(!!(n.flags & 1)) : null)
      set("aria-expanded", n.flags & 2 ? "true" : null)
      set("aria-selected", n.flags & 4 ? "true" : null)
      set("aria-disabled", n.flags & 8 ? "true" : null)
      el.style.cssText = `left:${n.x}px;top:${n.y}px;width:${n.w}px;height:${n.h}px`
    }
    // Read from top to bottom, whenever they came.
    for (const over of grown) {
      const all = [...over.children], sorted = all.toSorted((a, b) => a.node.y - b.node.y || a.node.x - b.node.x)
      if (all.some((el, i) => el !== sorted[i])) over.append(...sorted)
    }
    if (moved || focus !== this.focusId) {
      this.nodes.get(this.focusId)?.el.removeAttribute("data-focus")
      this.nodes.get(focus)?.el.setAttribute("data-focus", "")
      this.focusId = focus
      // The field itself hears of its focus with the next event only.
      this.push(EV.mods)
    }
    return 1n
  }

  copy(text) {
    if (navigator.clipboard && window.isSecureContext) { navigator.clipboard.writeText(text).catch(() => {}); return true }
    this.copying = text
    try { return document.execCommand("copy") } finally { this.copying = undefined }
  }
  imports() {
    const one = () => 1n, none = () => 0n
    const poll = (_host, wait, at, len) => {
      this.waited = Number(wait > 60000n ? 60000n : wait)
      const n = Math.min(this.events.length, len), v = new DataView(this.memory.buffer)
      for (let i = 0; i < n; i++, at += 24) {
        const [kind, mods, a, b, t] = this.events[i]
        v.setUint32(at, kind, true); v.setUint32(at + 4, mods, true); v.setInt32(at + 8, a, true); v.setInt32(at + 12, b, true)
        v.setBigUint64(at + 16, BigInt(Math.round(t * 1e6)), true)
      }
      this.events.splice(0, n)
      this.drained += n
      return BigInt(n)
    }
    return {
      // LLVM lowers unsigned 128-bit division to this helper on wasm32. The ABI
      // passes the result address first, then the low and high words of each input.
      __udivti3: (at, a, b, c, d) => {
        const q = u128(a, b) / u128(c, d)
        const out = new DataView(this.memory.buffer, at >>> 0, 16)
        out.setBigUint64(0, q, true)
        out.setBigUint64(8, q >> 64n, true)
      },
      blood_ui_capabilities: () => BigInt(CAPS) | (matchMedia("(prefers-reduced-motion: reduce)").matches ? 65536n : 0n),
      blood_ui_now_ns: () => BigInt(Math.round(performance.now() * 1e6)),
      blood_ui_open: () => { this.push(EV.focus); return HOST },
      blood_ui_close: none,
      blood_ui_poll: poll,
      blood_ui_poll_live: poll,
      blood_ui_wait: (ms) => { this.waited = Number(ms > 60000n ? 60000n : ms) },
      blood_ui_gpu_fence: one, blood_ui_set_min_size: one, blood_ui_set_overlay_hits: one, blood_ui_toggle_fullscreen: none,
      blood_ui_watch_fd: none, blood_ui_rearm_fd: none, blood_ui_unwatch_fd: none, blood_ui_set_visible: one, blood_ui_set_logical_size: () => {},
      blood_ui_set_panel_origin: none, blood_ui_set_screen_share_private: none, blood_ui_set_window_level: none,
      blood_ui_font: (_h, face, at, len, weight) => setFace(Number(face), this.string(at, len), Number(weight)) ? 1n : 0n,
      blood_ui_set_title: (_h, at, len) => { document.title = this.string(at, len) || "Bloodcode"; return 1n },
      blood_ui_set_theme: (_h, light) => { document.documentElement.style.colorScheme = light ? "light" : "dark"; return 1n },
      blood_ui_window_display: (_h, at, len) => {
        if (!len) return 0n
        const f = new Float32Array(this.memory.buffer, at, 16)
        f.fill(0)
        f[2] = f[6] = screen.width; f[3] = f[7] = screen.height; f[14] = this.painter.scale
        return 1n
      },
      blood_ui_image: (_h, id, at, len, w, h) => {
        const side = document.createElement("canvas")
        side.width = Number(w); side.height = Number(h)
        side.getContext("2d").putImageData(new ImageData(new Uint8ClampedArray(this.bytes(at, len)), Number(w), Number(h)), 0, 0)
        // Id 0 asks for a new picture.
        const own = Number(id) || ++this.lastPicture
        this.painter.pictures.set(own, side)
        return BigInt(own)
      },
      blood_ui_image_release: (_h, id) => { this.painter.pictures.delete(Number(id)); return 1n },
      blood_ui_measure_text: (_h, at, len, size, face) => widthOf(this.string(at, len), Number(face), Math.round(size * 16)),
      blood_ui_font_metrics: (_h, size, face, at, len) => {
        if (len < 4) return 0n
        new Float32Array(this.memory.buffer, at, 4).set(metricsOf(Number(face), Math.round(size * 16)))
        return 4n
      },
      blood_ui_present_frame: (_h, quads, quadCount, tris, triCount, icons, iconCount, runs, runCount, text, textLen, strokes, strokeCount, images, imageCount, clips, clipCount) => {
        this.shown++
        this.painter.frame(this.memory.buffer, { quads, quadCount, tris, triCount, icons, iconCount, runs, runCount, text, textLen, strokes, strokeCount, images, imageCount, clips, clipCount })
        return 1n
      },
      blood_ui_a11y_update: (_h, at, n, gone, goneCount, text, textLen, focus, moved) => this.a11y(at, n, gone, goneCount, text, textLen, BigInt.asUintN(64, focus), moved !== 0n),
      blood_ui_clipboard_read: (_h, at, cap) => this.put(at, cap, utf8.encode(this.pasted)),
      blood_ui_clipboard_write: (_h, at, len) => (this.copy(this.string(at, len)) ? 1n : 0n),
      blood_ui_set_ime_cursor: (_h, at, len) => {
        if (!len) return 0n
        const v = new DataView(this.memory.buffer, at, 32)
        const active = v.getUint32(24, true) !== 0
        this.caret = active ? [v.getFloat32(0, true), v.getFloat32(4, true)] : null
        if (active) this.input.style.cssText = `left:${Math.max(0, Math.min(this.w - 20, this.caret[0]))}px;top:${Math.max(0, Math.min(this.h - 20, this.caret[1]))}px;height:${v.getFloat32(12, true) || 16}px`
        return 1n
      },
      blood_ui_ime_preedit: (_h, at, cap) => {
        const n = Math.min(cap, this.preedit.length)
        this.bytes(at, n).set(this.preedit.subarray(0, n))
        if (n < cap) this.bytes(at + n, 1)[0] = 0
        return BigInt(n)
      },
      blood_ui_ime_commit: (_h, at, cap) => {
        const bytes = this.commits.shift()
        return bytes && cap ? this.put(at, cap, bytes) : 0n
      },
    }
  }
}
