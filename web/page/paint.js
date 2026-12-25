// Draws one frame of the app on a canvas. The app hands over tables of instances (rectangles,
// pictures, lines, icons, text) whose layouts are Blood's `pkg/ui/gpu/abi.blood`.
import { drawIcon } from "./icons.js"

const NO_CLIP = 0xffffffff
const USUAL = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", "Noto Sans", sans-serif'
const MONO = 'ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace'
/** What a face with a hole for the interface's family stands for; see `setFace`. */
let SANS = USUAL
const FACES = { 0: ["400", ""], 1: ["500", ""], 2: ["600", ""], 3: ["700", ""], 4: ["400", MONO], 5: ["300", ""], 6: ["400", MONO], 40: ["italic 400", ""], 41: ["italic 700", ""] }
const fontNames = new Map()

/** Binds a slot to a family the user named, if there is one. Slot 46 is the interface's own family. */
export function setFace(face, family, weight) {
  // Those below are named in FACES already.
  if (face < 42) return true
  const name = `"${family.replaceAll('"', "").replaceAll("\\", "")}"`
  // An unknown family leaves the letters of whatever stands behind it.
  const here = !family || ["monospace", "serif"].some((other) => {
    const wide = (font) => { measurer.font = font; return measurer.measureText("mmmmiiWWlli10O").width }
    return wide(`32px ${name}, ${other}`) !== wide(`32px ${other}`)
  })
  measuring = ""
  if (face === 46) SANS = family && here ? `${name}, ${USUAL}` : USUAL
  else if (!family || !here) delete FACES[face]
  else FACES[face] = [weight >= 3 ? "700" : "400", `${name}, ${MONO}`]
  for (const kept of [fontNames, widths, metrics]) kept.clear()
  return here
}

/** The CSS font for a face and a size in sixteenths of a point. */
export function fontOf(face, sixteenths) {
  const key = face * 65536 + sixteenths
  let name = fontNames.get(key)
  if (!name) {
    const [style, family] = FACES[face] ?? FACES[0]
    name = `${style} ${sixteenths / 16}px ${family || SANS}`
    fontNames.set(key, name)
  }
  return name
}

const measurer = document.createElement("canvas").getContext("2d")
let measuring = ""
const widths = new Map()
/** The width of one line of text in points, the same for layout and for drawing. */
export function widthOf(text, face, sixteenths) {
  const font = fontOf(face, sixteenths)
  let known = widths.get(font)
  if (!known) widths.set(font, known = new Map())
  let w = known.get(text)
  if (w === undefined) {
    if (font !== measuring) measurer.font = measuring = font
    w = measurer.measureText(text).width
    if (known.size > 20000) known.clear()
    known.set(text, w)
  }
  return w
}
const metrics = new Map()
export function metricsOf(face, sixteenths) {
  const font = fontOf(face, sixteenths)
  let m = metrics.get(font)
  if (!m) {
    measurer.font = measuring = font
    const box = measurer.measureText("H")
    metrics.set(font, m = [box.fontBoundingBoxAscent, box.fontBoundingBoxDescent, 0, box.actualBoundingBoxAscent])
  }
  return m
}

const half = (h) => {
  const e = (h >> 10) & 31, m = h & 1023, sign = h & 0x8000 ? -1 : 1
  return sign * (e === 0 ? m * 2 ** -24 : e === 31 ? (m ? NaN : Infinity) : (1 + m / 1024) * 2 ** (e - 15))
}
const toByte = (v) => {
  const c = Math.min(1, Math.max(0, v))
  return Math.round(255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055))
}
const inks = new Map()

export class Painter {
  constructor(canvas) {
    this.canvas = canvas
    this.c = canvas.getContext("2d", { alpha: false })
    this.pictures = new Map()
    this.backdrop = "#000"
    this.scale = 1
    this.decoder = new TextDecoder()
  }

  /** Sizes the canvas; true when it changed, and then everything must be drawn again. */
  fit(w, h, scale) {
    const pw = Math.max(1, Math.round(w * scale)), ph = Math.max(1, Math.round(h * scale))
    this.scale = scale
    if (this.canvas.width === pw && this.canvas.height === ph) return false
    this.canvas.width = pw
    this.canvas.height = ph
    return true
  }

  // Colours come as four half floats: light, not sRGB, and already multiplied with their alpha.
  ink(at) {
    const lo = this.u32[at >> 2], hi = this.u32[(at >> 2) + 1]
    let row = inks.get(lo)
    if (!row) { if (inks.size > 4096) inks.clear(); inks.set(lo, row = new Map()) }
    let css = row.get(hi)
    if (css === undefined) {
      const a = half(hi >>> 16)
      css = a <= 0.001 ? "" : `rgba(${toByte(half(lo & 65535) / a)},${toByte(half(lo >>> 16) / a)},${toByte(half(hi & 65535) / a)},${Math.min(1, a).toFixed(4)})`
      row.set(hi, css)
    }
    return css
  }

  clipSlot(slot) {
    if (slot === NO_CLIP) return null
    if (slot >= this.clipCount) return undefined
    const at = (this.clips >> 2) + slot * 8, f = this.f32
    if (f[at + 2] === 0 && f[at + 3] === 0 && f[at] === 0 && f[at + 1] === 0) return null
    return { x: f[at], y: f[at + 1], w: f[at + 2], h: f[at + 3], r: [f[at + 4], f[at + 5], f[at + 6], f[at + 7]], key: slot }
  }
  clipRect(at) {
    const f = this.f32, i = at >> 2
    if (f[i] === 0 && f[i + 1] === 0 && f[i + 2] === 0 && f[i + 3] === 0) return null
    return { x: f[i], y: f[i + 1], w: f[i + 2], h: f[i + 3], r: null, key: `${f[i]},${f[i + 1]},${f[i + 2]},${f[i + 3]}` }
  }
  /** Sets the clip a box needs: none when it is wholly inside. False when nothing of it shows. */
  within(clip, x, y, w, h) {
    if (clip === undefined) return false
    if (clip) {
      if (!(clip.w > 0) || !(clip.h > 0) || x >= clip.x + clip.w || y >= clip.y + clip.h || x + w <= clip.x || y + h <= clip.y) return false
      const pad = clip.r ? Math.max(...clip.r) * 0.3 : 0
      if (x >= clip.x + pad && y >= clip.y + pad && x + w <= clip.x + clip.w - pad && y + h <= clip.y + clip.h - pad) clip = null
    }
    const key = clip ? clip.key : null
    if (key === this.clipKey) return true
    this.flush()
    const c = this.c
    if (this.clipKey !== null) c.restore()
    this.clipKey = key
    this.font = ""
    if (!clip) return true
    c.save()
    c.beginPath()
    if (clip.r && Math.max(...clip.r) > 0.01) c.roundRect(clip.x, clip.y, clip.w, clip.h, clip.r)
    else c.rect(clip.x, clip.y, clip.w, clip.h)
    c.clip()
    return true
  }

  /** Draws one frame; `t` holds where each table is and how many it has. With an array in `read`, the words of the last frame are left there. */
  frame(buffer, t) {
    if (this.read) this.read.length = 0
    if (this.buffer !== buffer) {
      this.buffer = buffer
      this.u8 = new Uint8Array(buffer)
      this.u16 = new Uint16Array(buffer)
      this.u32 = new Uint32Array(buffer)
      this.f32 = new Float32Array(buffer)
    }
    this.clips = t.clips
    this.clipCount = t.clipCount
    this.text = t.text
    this.textLen = t.textLen
    const c = this.c
    c.setTransform(this.scale, 0, 0, this.scale, 0, 0)
    c.fillStyle = this.backdrop
    c.fillRect(0, 0, this.canvas.width / this.scale, this.canvas.height / this.scale)
    this.clipKey = null
    this.path = null
    this.font = ""
    // Base layer first, then what floats above; in each, the bands go up, and a band's kinds keep
    // the order below.
    const work = new Map()
    const add = (order, draw, at, n, size, layer) => {
      for (let i = 0; i < n; i++, at += size) {
        const key = layer(at) * 8 + order
        let list = work.get(key)
        if (!list) work.set(key, list = [])
        list.push(draw, at)
      }
    }
    const u32 = this.u32, u8 = this.u8
    const flagged = (flags) => (flags & 4 ? 256 : 0) + ((flags >>> 8) & 255)
    add(0, this.quad, t.quads, t.quadCount, 80, (at) => flagged(u32[(at + 36) >> 2]))
    add(1, this.tri, t.tris, t.triCount, 64, (at) => flagged(u32[(at + 52) >> 2]))
    add(2, this.picture, t.images, t.imageCount, 64, (at) => flagged(u32[(at + 60) >> 2]))
    add(3, this.stroke, t.strokes, t.strokeCount, 64, (at) => flagged(u32[(at + 56) >> 2]))
    add(4, this.icon, t.icons, t.iconCount, 48, (at) => (u8[at + 42] & 128 ? 256 : 0) + ((u8[at + 43] & 0xf0) | ((u8[at + 42] & 0x3c) >> 2)))
    add(5, this.run, t.runs, t.runCount, 64, (at) => (u8[at + 43] & 128 ? 256 : 0) + ((u8[at + 43] & 72) === 72 ? u32[(at + 20) >> 2] & 255 : 0))
    for (const key of [...work.keys()].sort((a, b) => a - b)) {
      const list = work.get(key)
      for (let i = 0; i < list.length; i += 2) {
        if (i === 0 || list[i] !== list[i - 2]) this.flush()
        list[i].call(this, list[i + 1])
      }
      this.flush()
    }
    if (this.clipKey !== null) c.restore()
    this.clipKey = null
  }

  quad(at) {
    const f = this.f32, i = at >> 2, c = this.c, u16 = this.u16
    const x = f[i], y = f[i + 1], w = f[i + 2], h = f[i + 3]
    if (!(w > 0) || !(h > 0)) return
    const kind = this.u32[i + 8], flags = this.u32[i + 9]
    const blur = kind === 0 ? half(u16[(at + 72) >> 1]) : 0, alpha = kind === 0 ? half(u16[(at + 78) >> 1]) : 0
    const cast = blur > 0.01 && alpha > 0.001, dy = cast ? half(u16[(at + 74) >> 1]) : 0
    const pad = cast ? blur * 2.4 + Math.abs(dy) + 2 : 0
    if (!this.within(flags & 32 ? this.clipSlot(flags >>> 16) : this.clipRect(at + 16), x - pad, y - pad, w + 2 * pad, h + 2 * pad)) return
    const fill = this.ink(at + 56), edge = this.ink(at + 64)
    const r = [half(u16[(at + 40) >> 1]), half(u16[(at + 42) >> 1]), half(u16[(at + 44) >> 1]), half(u16[(at + 46) >> 1])]
    const round = Math.max(...r) > 0.01
    if (kind === 4) {
      const g = c.createRadialGradient(0, 0, 0, 0, 0, 1)
      g.addColorStop(0, fill || "transparent")
      g.addColorStop(1, "transparent")
      c.save(); c.translate(x + w / 2, y + h / 2); c.scale(w / 2, h / 2); c.fillStyle = g; c.fillRect(-1, -1, 2, 2); c.restore()
      return
    }
    const shape = (inset) => { c.beginPath(); c.roundRect(x + inset, y + inset, Math.max(0, w - 2 * inset), Math.max(0, h - 2 * inset), r.map((v) => Math.max(0, v - inset))) }
    let ink = fill
    if (kind === 5) {
      const down = half(u16[(at + 72) >> 1]) > 0.5
      ink = down ? c.createLinearGradient(0, y, 0, y + h) : c.createLinearGradient(x, 0, x + w, 0)
      ink.addColorStop(0, fill || "transparent")
      ink.addColorStop(1, edge || "transparent")
    }
    if (cast) {
      c.save()
      c.shadowColor = `rgba(0,0,0,${alpha})`
      c.shadowBlur = blur * 2 * this.scale
      c.shadowOffsetY = dy * this.scale
      c.fillStyle = fill || "#000"
      shape(0)
      c.fill()
      c.restore()
    }
    if (ink) {
      c.fillStyle = ink
      if (round) { shape(0); c.fill() } else this.block(x, y, w, h)
    }
    const width = kind === 0 ? half(u16[(at + 48) >> 1]) : 0
    if (width > 0.01 && edge) {
      c.strokeStyle = edge
      c.lineWidth = width
      if (round) shape(width / 2)
      else { c.beginPath(); c.rect(x + width / 2, y + width / 2, w - width, h - width) }
      c.stroke()
    }
  }
  // Square boxes go on whole pixels, so hairlines stay sharp and neighbours leave no gap.
  block(x, y, w, h) {
    const s = this.scale, x0 = Math.round(x * s) / s, y0 = Math.round(y * s) / s
    const x1 = Math.max(x0 + 1 / s, Math.round((x + w) * s) / s), y1 = Math.max(y0 + 1 / s, Math.round((y + h) * s) / s)
    this.c.fillRect(x0, y0, x1 - x0, y1 - y0)
  }

  // Triangles of one color, and lines of one color and width, are gathered into one path. Drawn one
  // by one, neighbours would show their seams, and joints of a see-through line would be darker.
  flush() {
    const p = this.path, c = this.c
    this.path = null
    if (!p) return
    if (!p.width) { c.fillStyle = p.ink; c.fill(); return }
    c.strokeStyle = p.ink
    c.lineWidth = p.width
    c.lineCap = p.cap
    c.lineJoin = "round"
    c.stroke()
  }
  tri(at) {
    const f = this.f32, i = at >> 2, c = this.c, u32 = this.u32
    const p = [f[i], f[i + 1], f[i + 2], f[i + 3], f[i + 4], f[i + 5]]
    const x = Math.min(p[0], p[2], p[4]), y = Math.min(p[1], p[3], p[5])
    if (!this.within(this.clipSlot(u32[i + 12]), x, y, Math.max(p[0], p[2], p[4]) - x, Math.max(p[1], p[3], p[5]) - y)) return
    const flat = u32[i + 6] === u32[i + 8] && u32[i + 7] === u32[i + 9] && u32[i + 6] === u32[i + 10] && u32[i + 7] === u32[i + 11]
    const ink = flat ? this.ink(at + 24) : this.blend(at + 24)
    if (!ink) return
    if (this.path && (!flat || this.path.ink !== ink)) this.flush()
    if (!this.path) c.beginPath()
    c.moveTo(p[0], p[1]); c.lineTo(p[2], p[3]); c.lineTo(p[4], p[5]); c.closePath()
    if (flat) { this.path = { ink, width: 0 }; return }
    // One middle color for three, and a hairline over the seam to the next triangle.
    c.fillStyle = c.strokeStyle = ink
    c.lineWidth = 0.75 / this.scale
    c.fill(); c.stroke()
  }
  blend(at) {
    const [r, g, b, a] = [0, 2, 4, 6].map((k) => (half(this.u16[(at + k) >> 1]) + half(this.u16[(at + 8 + k) >> 1]) + half(this.u16[(at + 16 + k) >> 1])) / 3)
    return a <= 0.001 ? "" : `rgba(${toByte(r / a)},${toByte(g / a)},${toByte(b / a)},${Math.min(1, a).toFixed(4)})`
  }

  picture(at) {
    const f = this.f32, i = at >> 2, flags = this.u32[i + 15], c = this.c
    const x = f[i], y = f[i + 1], w = f[i + 2], h = f[i + 3]
    const img = this.pictures.get(this.u32[i + 14])
    if (!img || !this.within(flags & 32 ? this.clipSlot(flags >>> 16) : this.clipRect(at + 16), x, y, w, h)) return
    const u0 = f[i + 8], v0 = f[i + 9], u1 = f[i + 10], v1 = f[i + 11]
    c.globalAlpha = Math.min(1, Math.max(0, half(this.u16[(at + 54) >> 1])))
    c.drawImage(img, u0 * img.width, v0 * img.height, (u1 - u0) * img.width, (v1 - v0) * img.height, x, y, w, h)
    c.globalAlpha = 1
  }

  stroke(at) {
    const f = this.f32, i = at >> 2, u32 = this.u32, u16 = this.u16, c = this.c
    const bits = u32[i + 14], arc = u32[i + 15] === 2
    const ink = this.ink(at + 40), width = 2 * f[i + 6]
    // Lines without width soften the edges of triangles elsewhere; paths here have soft edges.
    if (!ink || !(width > 0.01)) return
    const [a, b, d, e, x2, y2] = [f[i], f[i + 1], f[i + 2], f[i + 3], f[i + 4], f[i + 5]]
    const box = arc ? [a - x2 - width, b - x2 - width, 2 * (x2 + width), 2 * (x2 + width)]
      : [Math.min(a, d, x2) - width, Math.min(b, e, y2) - width, Math.max(a, d, x2) - Math.min(a, d, x2) + 2 * width, Math.max(b, e, y2) - Math.min(b, e, y2) + 2 * width]
    if (!this.within(this.clipSlot(u32[i + 12]), ...box)) return
    const s0 = half(u16[(at + 32) >> 1]), s1 = half(u16[(at + 34) >> 1]), period = half(u16[(at + 38) >> 1])
    const dashed = (bits & 16) && period > 0.01, sweep = e - d, circle = arc && Math.abs(sweep) > 6.283
    // Where this piece starts and ends, to go on with the path when the one before ended there.
    const [sx, sy, ex, ey] = arc ? [a + x2 * Math.cos(d), b + x2 * Math.sin(d), a + x2 * Math.cos(e), b + x2 * Math.sin(e)] : [a, b, x2, y2]
    const whole = !dashed && s0 === 0 && s1 === 1, old = this.path, cap = bits & 1 ? "round" : "butt"
    const same = old && whole && old.ink === ink && old.width === width, on = same && !circle && Math.hypot(sx - old.x, sy - old.y) < 0.06
    if (!on && !(same && (circle || old.cap === cap))) this.flush()
    if (!this.path) { c.beginPath(); this.path = { ink, width, cap } }
    this.path.x = ex
    this.path.y = ey
    if (arc) { if (!on) c.moveTo(a + x2 * Math.cos(d + sweep * s0), b + x2 * Math.sin(d + sweep * s0)); c.arc(a, b, x2, d + sweep * s0, d + sweep * s1, sweep < 0) }
    else if (u32[i + 15] === 0) { if (!on) c.moveTo(a + (x2 - a) * s0, b + (y2 - b) * s0); c.lineTo(a + (x2 - a) * s1 + (a === x2 && b === y2 ? 0.001 : 0), b + (y2 - b) * s1) }
    else { if (!on) c.moveTo(a, b); c.quadraticCurveTo(d, e, x2, y2) }
    if (whole) return
    if (dashed) c.setLineDash([period * u32[i + 13] / 255, period * (1 - u32[i + 13] / 255)])
    this.flush()
    c.setLineDash([])
  }

  bytes(at) {
    const off = this.u32[(at + 32) >> 2], len = this.u32[(at + 36) >> 2]
    if (len === 0 || off + len > this.textLen) return ""
    const from = this.text + off, u8 = this.u8
    if (len < 24) {
      let plain = ""
      for (let i = 0; i < len; i++) { const b = u8[from + i]; if (b > 127) { plain = null; break } plain += String.fromCharCode(b) }
      if (plain !== null) return plain
    }
    return this.decoder.decode(u8.subarray(from, from + len))
  }
  rgba(at) {
    const u8 = this.u8
    return u8[at + 3] === 0 ? "" : `rgba(${u8[at]},${u8[at + 1]},${u8[at + 2]},${(u8[at + 3] / 255).toFixed(3)})`
  }

  icon(at) {
    const f = this.f32, i = at >> 2, kind = this.u8[at + 42]
    if ((kind & 3) === 3 || (kind & 3) === 1) return
    const x = f[i], y = f[i + 1], w = f[i + 2], h = f[i + 3], ink = this.rgba(at + 44)
    if (!ink || !(w > 0.5) || !(h > 0.5)) return
    if (!this.within(kind & 64 ? this.clipSlot(this.u32[i + 4]) : this.clipRect(at + 16), x, y, w, h)) return
    const size = this.u16[(at + 40) >> 1] / 16 || h, name = this.bytes(at)
    if ((kind & 3) === 0) { drawIcon(this.c, name, x, y, w, h, ink); this.font = ""; return }
    this.c.font = `${size}px ${SANS}`
    this.font = ""
    this.c.fillStyle = "#000"
    this.c.textAlign = "center"
    this.c.fillText(name, x + w / 2, y + h * 0.82)
    this.c.textAlign = "left"
  }

  run(at) {
    const f = this.f32, i = at >> 2, u8 = this.u8, c = this.c
    const sixteenths = this.u16[(at + 40) >> 1], ink = this.rgba(at + 44)
    const w = f[i + 2], h = f[i + 3]
    if (!sixteenths || !ink || !(w > 1) || !(h > 1)) return
    const align = u8[at + 43], face = u8[at + 42], x = f[i] + f[i + 12], y = f[i + 1] + f[i + 13]
    const clip = align & 64 ? this.clipSlot(this.u32[i + 4]) : this.clipRect(at + 16)
    if (!this.within(clip, x, y, w, h)) return
    let text = this.bytes(at)
    if (!text) return
    const font = fontOf(face, sixteenths)
    if (font !== this.font) c.font = this.font = font
    c.fillStyle = ink
    const [asc, desc, , cap] = metricsOf(face, sixteenths), size = sixteenths / 16
    if (!(align & 4) && h > size * 2.2) { this.paragraph(text, x, y, w, h, face, sixteenths, align & 3, asc, desc); return }
    let wide = widthOf(text, face, sixteenths)
    if (wide > w + 1 && w > 20 && !(f[i + 12] < 0)) { text = this.cut(text, face, sixteenths, w); wide = widthOf(text, face, sixteenths) }
    const left = wide < w ? x + ((align & 3) === 1 ? (w - wide) / 2 : (align & 3) === 2 ? w - wide : 0) : x
    const base = align & 4 ? y + (h + cap) / 2 : y + (h + asc - desc) / 2
    const s = this.scale
    this.read?.push(text)
    c.fillText(text, left, f[i + 14] > 0 ? base : Math.round(base * s) / s)
  }
  cut(text, face, sixteenths, w) {
    const all = [...text]
    let lo = 0, hi = all.length
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (widthOf(all.slice(0, mid).join("") + "…", face, sixteenths) <= w) lo = mid
      else hi = mid - 1
    }
    return all.slice(0, lo).join("").trimEnd() + "…"
  }
  paragraph(text, x, y, w, h, face, sixteenths, align, asc, desc) {
    const lines = []
    for (const part of text.split("\n")) {
      let line = ""
      for (const word of part.split(/(?<=\s)/)) {
        if (line && widthOf((line + word).trimEnd(), face, sixteenths) > w + 0.5) { lines.push(line.trimEnd()); line = word } else line += word
      }
      lines.push(line.trimEnd())
    }
    let at = y
    for (const line of lines) {
      if (at + asc + desc > y + h + 1) return
      const wide = widthOf(line, face, sixteenths)
      this.read?.push(line)
      this.c.fillText(line, x + (align === 1 ? (w - wide) / 2 : align === 2 ? w - wide : 0), at + asc)
      at += asc + desc
    }
  }
}
