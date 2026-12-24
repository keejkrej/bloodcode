// The app draws its icons as lines and shapes of its own (desktop/src/icons). A system symbol is only
// asked for by mistake: it shows as a circle, and the browser check looks at `missing`.
export const missing = new Set()

export function drawIcon(c, name, x, y, w, h, color) {
  missing.add(name)
  c.save()
  c.strokeStyle = color
  c.lineWidth = 1.2
  c.beginPath()
  c.arc(x + w / 2, y + h / 2, Math.min(w, h) * 0.38, 0, 2 * Math.PI)
  c.stroke()
  c.restore()
}
