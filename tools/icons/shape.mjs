// SVG paths as lines, quadratic curves and arcs of circles, and filled shapes as triangles.

/** The path data `d` as closed or open runs of { k: "L" | "C" | "Q" | "A", p: numbers, ends included }. */
export function parse(d) {
  const tokens = d.match(/[a-zA-Z]|[-+]?(?:\d*\.\d+|\d+\.?)(?:e[-+]?\d+)?/gi) ?? []
  // Flags of an arc may be written without spaces: "a1 1 0 01.5.5".
  const numbers = []
  let at = 0
  const text = d
  const next = (flag) => {
    const re = flag ? /[\s,]*([01])/y : /[\s,]*([-+]?(?:\d*\.\d+|\d+\.?)(?:e[-+]?\d+)?)/iy
    re.lastIndex = at
    const m = re.exec(text)
    if (!m) throw new Error(`number expected at ${at} in ${text.slice(0, 80)}`)
    at = re.lastIndex
    return +m[1]
  }
  const more = () => { const re = /[\s,]*([-+.\d])/y; re.lastIndex = at; return re.test(text) }
  const runs = []
  let run, x = 0, y = 0, sx = 0, sy = 0, cx = 0, cy = 0, last = "", op = ""
  const add = (k, ...p) => { if (!run) runs.push(run = { segs: [], closed: false }); run.segs.push({ k, p: [x, y, ...p] }); x = p.at(-2); y = p.at(-1) }
  if (!tokens.length) return []
  for (;;) {
    const m = /[\s,]*([a-zA-Z])/y; m.lastIndex = at
    const hit = m.exec(text)
    if (hit) { op = hit[1]; at = m.lastIndex } else if (!more()) break
    const O = op.toUpperCase(), rel = op !== O, ox = rel ? x : 0, oy = rel ? y : 0
    if (O === "Z") { if (run) { if (Math.hypot(x - sx, y - sy) > 1e-6) add("L", sx, sy); run.closed = true } x = sx; y = sy; run = undefined; last = O; op = ""; continue }
    if (O === "M") { x = sx = ox + next(); y = sy = oy + next(); run = undefined; op = rel ? "l" : "L"; last = O; continue }
    if (O === "L") { const a = ox + next(); add("L", a, oy + next()) }
    else if (O === "H") add("L", ox + next(), y)
    else if (O === "V") add("L", x, oy + next())
    else if (O === "C" || O === "S") {
      const smooth = last === "C" || last === "S"
      const [a, b] = O === "C" ? [ox + next(), oy + next()] : smooth ? [2 * x - cx, 2 * y - cy] : [x, y]
      cx = ox + next(); cy = oy + next()
      const ex = ox + next()
      add("C", a, b, cx, cy, ex, oy + next())
    } else if (O === "Q" || O === "T") {
      const smooth = last === "Q" || last === "T"
      ;[cx, cy] = O === "Q" ? [ox + next(), oy + next()] : smooth ? [2 * x - cx, 2 * y - cy] : [x, y]
      const ex = ox + next()
      add("Q", cx, cy, ex, oy + next())
    } else if (O === "A") {
      const rx = Math.abs(next()), ry = Math.abs(next()), turn = next(), large = next(true), sweep = next(true), ex = ox + next(), ey = oy + next()
      for (const s of arc(x, y, rx, ry, turn, large, sweep, ex, ey)) add(s.k, ...s.p)
    } else throw new Error(`"${op}" is not a path command`)
    last = O
  }
  return runs.filter((r) => r.segs.length)
}

/** An SVG arc: { k: "A", p: [cx, cy, r, a0, a1, x, y] } for a circle's, cubic curves for an ellipse's. */
function arc(x0, y0, rx, ry, turn, large, sweep, x1, y1) {
  if (x0 === x1 && y0 === y1) return []
  if (!rx || !ry) return [{ k: "L", p: [x1, y1] }]
  const f = (turn * Math.PI) / 180, c = Math.cos(f), s = Math.sin(f), dx = (x0 - x1) / 2, dy = (y0 - y1) / 2
  const u = c * dx + s * dy, v = c * dy - s * dx, grow = Math.sqrt((u / rx) ** 2 + (v / ry) ** 2)
  if (grow > 1) { rx *= grow; ry *= grow }
  const t = Math.sqrt(Math.max(0, (rx * rx * ry * ry - rx * rx * v * v - ry * ry * u * u) / (rx * rx * v * v + ry * ry * u * u))) * (large === sweep ? -1 : 1)
  const cu = (t * rx * v) / ry, cv = (-t * ry * u) / rx, cx = c * cu - s * cv + (x0 + x1) / 2, cy = s * cu + c * cv + (y0 + y1) / 2
  const a0 = Math.atan2((v - cv) / ry, (u - cu) / rx)
  let a1 = Math.atan2((-v - cv) / ry, (-u - cu) / rx)
  if (sweep && a1 < a0) a1 += 2 * Math.PI
  if (!sweep && a1 > a0) a1 -= 2 * Math.PI
  if (Math.abs(rx - ry) < 1e-4) return [{ k: "A", p: [cx, cy, rx, a0 + f, a1 + f, x1, y1] }]
  const n = Math.ceil(Math.abs(a1 - a0) / (Math.PI / 2) - 1e-9), step = (a1 - a0) / n, h = (4 / 3) * Math.tan(step / 4), out = []
  const at = (a) => [cx + rx * Math.cos(a) * c - ry * Math.sin(a) * s, cy + rx * Math.cos(a) * s + ry * Math.sin(a) * c]
  const go = (a) => [-rx * Math.sin(a) * c - ry * Math.cos(a) * s, -rx * Math.sin(a) * s + ry * Math.cos(a) * c]
  for (let i = 0; i < n; i++) {
    const a = a0 + i * step, b = a + step, p = at(a), q = i === n - 1 ? [x1, y1] : at(b), g = go(a), e = go(b)
    out.push({ k: "C", p: [p[0] + h * g[0], p[1] + h * g[1], q[0] - h * e[0], q[1] - h * e[1], ...q] })
  }
  return out
}

/** `runs` moved and scaled by one factor. */
export const placed = (runs, k, dx, dy) => runs.map((r) => ({ ...r, segs: r.segs.map((s) => {
  const p = s.p.map((v, i) => v * k + (i % 2 ? dy : dx))
  if (s.k === "A") { p[4] = s.p[4] * k; p[5] = s.p[5]; p[6] = s.p[6]; p[7] = s.p[7] * k + dx; p[8] = s.p[8] * k + dy }
  return { k: s.k, p }
}) }))

const cubicAt = (p, t) => { const m = 1 - t; return [0, 1].map((i) => m ** 3 * p[i] + 3 * m * m * t * p[i + 2] + 3 * m * t * t * p[i + 4] + t ** 3 * p[i + 6]) }
const split = (p) => {
  const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], [a, b, c, d] = [0, 2, 4, 6].map((i) => [p[i], p[i + 1]])
  const ab = mid(a, b), bc = mid(b, c), cd = mid(c, d), l = mid(ab, bc), r = mid(bc, cd), m = mid(l, r)
  return [[...a, ...ab, ...l, ...m], [...m, ...r, ...cd, ...d]]
}
/** The pieces of a run that can be drawn: lines, quadratic curves within `tol` of the cubic ones, and arcs. */
export function pieces(run, tol) {
  const out = []
  const cubic = (p) => {
    const e = Math.hypot(p[6] - 3 * p[4] + 3 * p[2] - p[0], p[7] - 3 * p[5] + 3 * p[3] - p[1]) * (Math.sqrt(3) / 36)
    if (e > tol) { for (const h of split(p)) cubic(h); return }
    out.push({ k: "Q", p: [p[0], p[1], (3 * (p[2] + p[4]) - p[0] - p[6]) / 4, (3 * (p[3] + p[5]) - p[1] - p[7]) / 4, p[6], p[7]] })
  }
  for (const s of run.segs) if (s.k === "C") cubic(s.p); else out.push(s)
  return out.filter((s) => s.k === "A" || Math.max(...s.p.map((v, i) => Math.abs(v - s.p[i % 2]))) > 1e-6 || run.segs.length === 1)
}

/** The direction in which a piece starts and in which it ends. */
export function ends(s) {
  const p = s.p
  if (s.k === "A") { const w = p[6] > p[5] ? 1 : -1; return [[-Math.sin(p[5]) * w, Math.cos(p[5]) * w], [-Math.sin(p[6]) * w, Math.cos(p[6]) * w]] }
  const n = p.length, unit = (x, y) => { const l = Math.hypot(x, y) || 1; return [x / l, y / l] }, far = (a, b, c, d) => (Math.hypot(a, b) > 1e-6 ? unit(a, b) : unit(c, d))
  return [far(p[2] - p[0], p[3] - p[1], p[n - 2] - p[0], p[n - 1] - p[1]), far(p[n - 2] - p[n - 4], p[n - 1] - p[n - 3], p[n - 2] - p[0], p[n - 1] - p[1])]
}

/** A run as the corners of a polygon within `tol` of it. */
export function corners(run, tol) {
  const out = [[run.segs[0].p[0], run.segs[0].p[1]]]
  for (const s of run.segs) {
    const p = s.p
    if (s.k === "A") {
      const [cx, cy, r, a0, a1] = p.slice(2), n = Math.max(1, Math.ceil(Math.abs(a1 - a0) / (2 * Math.acos(Math.max(0.5, 1 - tol / r)))))
      for (let i = 1; i < n; i++) out.push([cx + r * Math.cos(a0 + ((a1 - a0) * i) / n), cy + r * Math.sin(a0 + ((a1 - a0) * i) / n)])
    } else if (s.k !== "L") {
      const c = s.k === "C" ? p : [p[0], p[1], p[0] + (2 / 3) * (p[2] - p[0]), p[1] + (2 / 3) * (p[3] - p[1]), p[4] + (2 / 3) * (p[2] - p[4]), p[5] + (2 / 3) * (p[3] - p[5]), p[4], p[5]]
      const bend = Math.max(Math.hypot(c[0] - 2 * c[2] + c[4], c[1] - 2 * c[3] + c[5]), Math.hypot(c[2] - 2 * c[4] + c[6], c[3] - 2 * c[5] + c[7])), n = Math.max(1, Math.ceil(Math.sqrt((0.75 * bend) / tol)))
      for (let i = 1; i < n; i++) out.push(cubicAt(c, i / n))
    }
    out.push(p.slice(-2))
  }
  return out
}

/** Closed polygons that together cover a line of `width` with round ends and corners along `run`. */
export function band(run, width, tol) {
  const p = corners(run, tol), r = width / 2, n = 8, out = []
  for (let i = 0; i + 1 < p.length; i++) {
    const [a, b] = [p[i], p[i + 1]], turn = Math.atan2(b[1] - a[1], b[0] - a[0]), c = []
    for (let j = 0; j <= n; j++) c.push([b[0] + r * Math.cos(turn - Math.PI / 2 + (Math.PI * j) / n), b[1] + r * Math.sin(turn - Math.PI / 2 + (Math.PI * j) / n)])
    for (let j = 0; j <= n; j++) c.push([a[0] + r * Math.cos(turn + Math.PI / 2 + (Math.PI * j) / n), a[1] + r * Math.sin(turn + Math.PI / 2 + (Math.PI * j) / n)])
    out.push(c)
  }
  return out
}

/** `p` turned so that it runs clockwise as seen on the screen. */
export const clockwise = (p) => (p.reduce((s, a, i) => { const b = p[(i + 1) % p.length]; return s + a[0] * b[1] - b[0] * a[1] }, 0) < 0 ? [...p].reverse() : p)

/**
 * The inside of closed polygons by a fill rule, less that of `cut`, as triangles whose corners lie on
 * a grid of 1 / `grid`, and its edge as lines. It is cut into slabs at every corner and crossing, so
 * shapes may touch, overlap or have holes. Neighbours meet in level lines or share a side, which
 * leaves no gap between them when drawn.
 */
export function triangles(polygons, rule, grid, cut = []) {
  const snap = (v) => Math.round(v * grid), lines = []
  for (const [list, g] of [[polygons, 0], [cut, 1]]) for (const p of list) for (let i = 0; i < p.length; i++) {
    const [ax, ay] = p[i].map(snap), [bx, by] = p[(i + 1) % p.length].map(snap)
    if (ay !== by) lines.push(ay < by ? { x0: ax, y0: ay, x1: bx, y1: by, w: 1, g } : { x0: bx, y0: by, x1: ax, y1: ay, w: -1, g })
  }
  const X = (l, y) => l.x0 + ((l.x1 - l.x0) * (y - l.y0)) / (l.y1 - l.y0), ys = new Set(lines.flatMap((l) => [l.y0, l.y1]))
  for (let i = 0; i < lines.length; i++) for (let j = 0; j < i; j++) {
    const a = lines[i], b = lines[j], top = Math.max(a.y0, b.y0), low = Math.min(a.y1, b.y1)
    if (top >= low) continue
    const d0 = X(a, top) - X(b, top), d1 = X(a, low) - X(b, low)
    if (d0 * d1 < 0) ys.add(Math.round(top + ((low - top) * d0) / (d0 - d1)))
  }
  const levels = [...ys].sort((a, b) => a - b), done = [], edge = []
  let open = [], above = []
  for (let i = 0; i < levels.length; i++) {
    const y0 = levels[i], y1 = levels[i + 1], mid = (y0 + y1) / 2, wind = [0, 0], spans = []
    const here = y1 === undefined ? [] : lines.filter((l) => l.y0 <= y0 && l.y1 >= y1).sort((a, b) => X(a, mid) - X(b, mid))
    const inside = () => (rule === "evenodd" ? wind[0] & 1 : wind[0]) && !wind[1]
    let from
    for (const l of here) {
      const was = inside()
      wind[l.g] += l.w
      const is = inside()
      if (!was && is) from = l
      if (was && !is) spans.push([from, l].flatMap((s) => [Math.round(X(s, y0)), Math.round(X(s, y1))]))
    }
    const tops = spans.map((s) => [s[0], s[2]])
    // Level edges are where only one side of the line is inside.
    const at = [...above, ...tops].flat().sort((a, b) => a - b), on = (s, x) => s.some(([a, b]) => a < x && x < b)
    for (let j = 0; j + 1 < at.length; j++) { const x = (at[j] + at[j + 1]) / 2; if (at[j] < at[j + 1] && on(above, x) !== on(tops, x)) edge.push([at[j], y0, at[j + 1], y0]) }
    above = spans.map((s) => [s[1], s[3]])
    // A shape goes on while it is as wide above the line as below.
    const next = spans.map(([a, b, c, d]) => {
      const k = open.findIndex((t) => t.l.at(-1)[0] === a && t.r.at(-1)[0] === c), t = k < 0 ? { l: [[a, y0]], r: [[c, y0]] } : open.splice(k, 1)[0]
      t.l.push([b, y1]); t.r.push([d, y1])
      return t
    })
    done.push(...open)
    open = next
  }
  const tris = []
  for (const t of done) {
    const [l, r] = [t.l, t.r].map((p) => fewer(p, grid * 0.035))
    for (const p of [l, r]) for (let i = 0; i + 1 < p.length; i++) edge.push([...p[i], ...p[i + 1]])
    tris.push(...ears([...r, ...l.reverse()].filter((p, i, all) => { const q = all[(i + 1) % all.length]; return p[0] !== q[0] || p[1] !== q[1] })))
  }
  return { tris, edge }
}

/** The points of a line that it needs to stay within `tol` of all of them. */
function fewer(p, tol) {
  const a = p[0], z = p.at(-1), len = Math.hypot(z[0] - a[0], z[1] - a[1]) || 1
  let far = tol, k = 0
  for (let i = 1; i < p.length - 1; i++) { const d = Math.abs((z[0] - a[0]) * (a[1] - p[i][1]) - (a[0] - p[i][0]) * (z[1] - a[1])) / len; if (d > far) { far = d; k = i } }
  return k ? [...fewer(p.slice(0, k + 1), tol).slice(0, -1), ...fewer(p.slice(k), tol)] : [a, z]
}

/** A clockwise polygon as triangles, the roundest corner first. */
function ears(p) {
  const out = [], area = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])
  p = [...p]
  while (p.length > 2) {
    let best = -1, most = -1
    for (let i = 0; i < p.length; i++) {
      const a = p.at(i - 1), b = p[i], c = p[(i + 1) % p.length], s = area(a, b, c)
      if (s < 0 || (s > 0 && p.some((q) => q !== a && q !== b && q !== c && area(a, b, q) >= 0 && area(b, c, q) >= 0 && area(c, a, q) >= 0))) continue
      const shape = s ? s / Math.max((b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2, (c[0] - b[0]) ** 2 + (c[1] - b[1]) ** 2, (a[0] - c[0]) ** 2 + (a[1] - c[1]) ** 2) : 2
      if (shape > most) { most = shape; best = i }
    }
    if (best < 0) break
    if (area(p.at(best - 1), p[best], p[(best + 1) % p.length]) > 0) out.push([...p.at(best - 1), ...p[best], ...p[(best + 1) % p.length]])
    p.splice(best, 1)
  }
  return out
}
