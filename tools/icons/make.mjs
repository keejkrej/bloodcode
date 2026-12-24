#!/usr/bin/env node
// Writes desktop/src/icons/table.blood, the app's icons and marks as lines, curves, arcs and triangles.
//
//   npm pack lucide-react@0.564.0 && tar xzf lucide-react-0.564.0.tgz     (in a new, empty directory)
//   node tools/icons/make.mjs DIRECTORY/package
//
// names.json lists the Lucide icons and the other names under which the screens ask for them.
// marks.json has filled marks as SVG path data: add one there, run this, and draw it with
// `t3desktop.icons.mark(mut v, key, NAME, box_pt, ink, dark)`.
import { readFileSync, writeFileSync } from "node:fs"
import { band, clockwise, corners, ends, parse, pieces, placed, triangles } from "./shape.mjs"

const VERSION = "0.564.0", from = process.argv[2]
if (!from) { console.error("usage: make.mjs LUCIDE_REACT_PACKAGE"); process.exit(2) }
const here = (name) => JSON.parse(readFileSync(new URL(name, import.meta.url), "utf8"))
if (JSON.parse(readFileSync(`${from}/package.json`, "utf8")).version !== VERSION) throw new Error(`lucide-react ${VERSION} is what the original uses`)

// Every drawing is on Lucide's 24 by 24 grid. A number is stored in 1/1024 of that, an angle in 1/4096.
const GRID = 1024, TURN = 4096, SMOOTH = Math.cos(Math.PI / 12)
const LINE = 0, CURVE = 1, ARC = 2, DOT = 3, ROUND = 8
const rows = []
const put = (k, ...p) => {
  const n = p.map((v, i) => Math.round(v * (k % ROUND === ARC && i > 2 ? TURN : GRID)))
  if (n.some((v) => !(Math.abs(v) <= 32767))) throw new Error(`out of range: ${p}`)
  rows.push([k, ...n, 0, 0, 0, 0, 0, 0].slice(0, 7))
}

/**
 * One run of an outline. Pieces that go on in the same direction meet with flat ends, a hair over
 * each other, so that a see-through ink is not laid on twice; real ends and corners are round.
 */
function outline(run, tol) {
  const list = pieces(run, tol), way = list.map(ends), n = list.length
  const same = (a, b) => a[0] * b[0] + a[1] * b[1] > SMOOTH
  list.forEach((s, i) => {
    const before = i || run.closed ? way[(i + n - 1) % n][1] : undefined, after = i + 1 < n || run.closed ? way[(i + 1) % n][0] : undefined
    const whole = s.k === "A" && Math.abs(Math.abs(s.p[6] - s.p[5]) - 2 * Math.PI) < 1e-6
    const flat = whole || (before && after && same(before, way[i][0]) && same(way[i][1], after)), cap = flat ? 0 : ROUND, more = flat && !whole ? 0.02 : 0
    const p = s.p
    if (s.k === "A") { const w = (Math.sign(p[6] - p[5]) * more) / p[4]; put(ARC + cap, p[2], p[3], p[4], p[5] - w, p[6] + w) }
    else if (s.k === "Q") put(CURVE + cap, ...p)
    else { const [d] = way[i]; put(LINE + cap, p[0] - d[0] * more, p[1] - d[1] * more, p[2] + d[0] * more, p[3] + d[1] * more) }
  })
}

const circle = (cx, cy, r) => [{ closed: true, segs: [{ k: "A", p: [cx + r, cy, cx, cy, r, 0, 2 * Math.PI, cx + r, cy] }] }]
function shape(tag, a) {
  const n = (k) => +(a[k] ?? 0)
  switch (tag) {
    case "path": return parse(a.d)
    case "circle": return circle(n("cx"), n("cy"), n("r"))
    case "line": return parse(`M${n("x1")} ${n("y1")}L${n("x2")} ${n("y2")}`)
    case "polyline": return parse(`M${a.points}`)
    case "polygon": return parse(`M${a.points}Z`)
    case "ellipse": return parse(`M${n("cx") - n("rx")} ${n("cy")}a${n("rx")} ${n("ry")} 0 1 0 ${2 * n("rx")} 0a${n("rx")} ${n("ry")} 0 1 0 ${-2 * n("rx")} 0Z`)
    case "rect": {
      const [x, y, w, h] = ["x", "y", "width", "height"].map(n), r = Math.min(+(a.rx ?? a.ry ?? 0), w / 2, h / 2), t = `a${r} ${r} 0 0 1 `
      return parse(r ? `M${x + r} ${y}h${w - 2 * r}${t}${r} ${r}v${h - 2 * r}${t}${-r} ${r}h${2 * r - w}${t}${-r} ${-r}v${2 * r - h}${t}${r} ${-r}Z` : `M${x} ${y}h${w}v${h}h${-w}Z`)
    }
    default: throw new Error(`<${tag}> is not known`)
  }
}

const { icons, own, filled, names } = here("names.json"), table = [], other = new Map()
for (const [name, to] of Object.entries(names)) other.set(to, [...(other.get(to) ?? []), name])
for (const name of [...icons, ...Object.keys(own)].sort()) {
  let node = own[name]
  if (!node) {
    const text = readFileSync(`${from}/dist/esm/icons/${name}.js`, "utf8"), m = text.match(/__iconNode = (\[[\s\S]*?\]);\nconst /)
    if (!m) throw new Error(`${name} has another name in Lucide now: ${text.match(/from '\.\/(.*?)\.js'/)?.[1]}`)
    node = new Function(`return ${m[1]}`)()
  }
  const at = rows.length
  for (const [tag, a] of node) {
    if (tag === "circle" && a.stroke === "none") { put(DOT + ROUND, +a.cx, +a.cy, +a.r); continue }
    if (a.fill && a.fill !== "none") { if (tag !== "circle") throw new Error(`${name}: a filled <${tag}>`); put(DOT + ROUND, +a.cx, +a.cy, +a.r, 1); continue }
    for (const run of shape(tag, a)) outline(run, 0.02)
  }
  table.push({ name: [name, ...(other.get(name) ?? [])], at, n: rows.length - at })
  other.delete(name)
}

// ---- marks

const hex = (c) => parseInt(c.slice(1), 16), mixed = (a, b, t) => [16, 8, 0].reduce((s, k) => s | (Math.round(((a >> k) & 255) * (1 - t) + ((b >> k) & 255) * t) << k), 0)
const sampler = (l, k, dx, dy) => {
  if (l.grid) return (x, y) => { const u = Math.min(7.999, Math.max(0, x / 3)), v = Math.min(7.999, Math.max(0, y / 3)), i = Math.floor(u), j = Math.floor(v), at = (a, b) => hex(l.grid[b * 9 + a]); return mixed(mixed(at(i, j), at(i + 1, j), u - i), mixed(at(i, j + 1), at(i + 1, j + 1), u - i), v - j) }
  const g = l.gradient, ax = g.x1 * k + dx, ay = g.y1 * k + dy, ux = (g.x2 - g.x1) * k, uy = (g.y2 - g.y1) * k
  return (x, y) => { const t = ((x - ax) * ux + (y - ay) * uy) / (ux * ux + uy * uy), s = g.stops, i = s.findIndex((q) => q.offset >= t); return i < 0 ? hex(s.at(-1).color) : i === 0 ? hex(s[0].color) : mixed(hex(s[i - 1].color), hex(s[i].color), (t - s[i - 1].offset) / (s[i].offset - s[i - 1].offset)) }
}
const corner = [], shade = [], marks = [], layers = []
const { note, ...list } = here("marks.json")
for (const [name, m] of Object.entries(list)) {
  const [bx, by, bw, bh] = m.box, k = 24 / Math.max(bw, bh), dx = (24 - bw * k) / 2 - bx * k, dy = (24 - bh * k) / 2 - by * k, first = layers.length
  for (const l of m.layers) {
    // The tail a path may leave open is closed, as filling does.
    const runs = placed(parse(l.d), k, dx, dy).map((r) => { const a = r.segs[0].p, z = r.segs.at(-1).p.slice(-2); return Math.hypot(a[0] - z[0], a[1] - z[1]) < 1e-3 ? { ...r, closed: true } : { closed: true, segs: [...r.segs, { k: "L", p: [...z, a[0], a[1]] }] } })
    let { tris, edge } = triangles(runs.map((r) => corners(r, 0.05)), l.rule, GRID)
    const at = rows.length, tri = corner.length / 6, tint = shade.length, color = l.grid || l.gradient ? sampler(l, k, dx, dy) : undefined
    for (const r of runs) outline(r, 0.05)
    // Marks of many short curves need fewer straight lines.
    if (rows.length - at > edge.length) { rows.length = at; for (const e of edge) rows.push([LINE, ...e, 0, 0]) }
    if (color) {
      // Colors change along a side only from corner to corner, so long sides get corners between.
      const cut = (t) => { const p = [0, 2, 4].map((i) => [t[i], t[i + 1]]), len = p.map((a, i) => Math.hypot(a[0] - p[(i + 1) % 3][0], a[1] - p[(i + 1) % 3][1])), i = len.indexOf(Math.max(...len)); if (len[i] <= 4 * GRID) return [t]; const [a, b, c] = [p[i], p[(i + 1) % 3], p[(i + 2) % 3]], o = [Math.round((a[0] + b[0]) / 2), Math.round((a[1] + b[1]) / 2)]; return [...cut([...a, ...o, ...c]), ...cut([...o, ...b, ...c])] }
      tris = tris.flatMap(cut)
      for (const t of tris) for (const i of [0, 2, 4]) shade.push(color(t[i] / GRID, t[i + 1] / GRID))
      for (const r of rows.slice(at)) shade.push(r[0] % ROUND === ARC ? color(r[1] / GRID, r[2] / GRID) : color((r[1] + r[r[0] % ROUND === LINE ? 3 : 5]) / 2 / GRID, (r[2] + r[r[0] % ROUND === LINE ? 4 : 6]) / 2 / GRID))
    }
    for (const t of tris) corner.push(...t)
    const fill = l.fill ?? m.ink
    layers.push([tri, tris.length, at, rows.length - at, fill ? hex(fill[0]) : 0, fill ? hex(fill[1]) : 0, (fill ? 1 : 0) + Math.round((l.opacity ?? 1) * 255) * 256, color ? tint + 1 : 0])
  }
  marks.push({ name: [name], at: first, n: layers.length - first })
}
for (const [name, f] of Object.entries(filled)) {
  const w = f.line ?? 2, runs = [...(f.circle ? circle(...f.circle) : []), ...(f.d ? parse(f.d) : [])], glyph = f.glyph ? parse(f.glyph) : [], accent = f.accent ? parse(f.accent) : []
  const solid = [...runs.map((r) => corners(r, 0.03)), ...(w ? [...runs, ...accent].flatMap((r) => band(r, w, 0.03)) : [])].map(clockwise)
  const { tris, edge } = triangles(solid, "nonzero", GRID, glyph.flatMap((r) => band(r, 2.5, 0.03)).map(clockwise))
  layers.push([corner.length / 6, tris.length, rows.length, edge.length, 0, 0, 255 * 256, 0])
  for (const t of tris) corner.push(...t)
  for (const e of edge) rows.push([LINE, ...e, 0, 0])
  marks.push({ name: [name, ...(other.get(name) ?? [])], at: layers.length - 1, n: 1 })
  other.delete(name)
}
if (other.size) throw new Error(`names.json: no icon ${[...other.keys()]}`)

const wide = (list, per) => { const out = []; for (let i = 0; i < list.length; i += per) out.push(`    ${list.slice(i, i + per).join(", ")}`); return out.join("\n") }
const flat = rows.flat()
writeFileSync(new URL("../../desktop/src/icons/table.blood", import.meta.url), `/// Generated by tools/icons/make.mjs, do not edit: Lucide ${VERSION} (see NOTICE.md) and the marks in tools/icons/marks.json.
namespace t3desktop.icons

/// Where the lines of the icon \`name\` start in \`PARTS\` and how many there are.
pub fn find(name: str) -> (u32, u32) {
    match name {
${table.map((t) => `        ${t.name.map((n) => `"${n}"`).join(" | ")} => (${t.at}, ${t.n})`).join("\n")}
        _ => (0, 0)
    }
}

/// Where the layers of the filled mark \`name\` start in \`LAYERS\` and how many there are.
pub fn find_mark(name: str) -> (u32, u32) {
    match name {
${marks.map((t) => `        ${t.name.map((n) => `"${n}"`).join(" | ")} => (${t.at}, ${t.n})`).join("\n")}
        _ => (0, 0)
    }
}

/// The names of the drawings, without the other names they also have.
pub const NAMES: [str; ${table.length}] = [
${wide(table.map((t) => `"${t.name[0]}"`), 8)}
]
pub const MARKS: [str; ${marks.length}] = [
${wide(marks.map((t) => `"${t.name[0]}"`), 8)}
]

/// Seven numbers a piece: its kind (0 line, 1 curve, 2 arc, 3 dot, plus 8 for round ends), then points in
/// 1/${GRID} of a 24 by 24 grid. An arc has its middle, its radius and two angles in 1/${TURN}.
pub const PARTS: [i16; ${flat.length}] = [
${wide(flat, 21)}
]

/// Three corners a triangle, in the same measure.
pub const CORNERS: [i16; ${corner.length}] = [
${wide(corner, 18)}
]

/// Eight numbers a layer: triangles from and how many, outline pieces from and how many, the color on
/// light and on dark, whether it has them plus 256 times its opacity, and one more than where its own shades start, or 0.
pub const LAYERS: [u32; ${layers.length * 8}] = [
${wide(layers.flat(), 8)}
]

/// Colors of a layer that changes from place to place: three a triangle, then one a piece of its outline.
pub const SHADES: [u32; ${shade.length}] = [
${wide(shade, 12)}
]
`)
console.log(`${table.length} icons, ${rows.length} pieces, ${marks.length} marks, ${corner.length / 6} triangles`)
for (const m of marks) console.log(m.name[0], layers.slice(m.at, m.at + m.n).reduce((s, l) => s + l[1], 0), "triangles", layers.slice(m.at, m.at + m.n).reduce((s, l) => s + l[3], 0), "pieces")
