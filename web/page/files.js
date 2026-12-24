// Files the page holds for the app, which knows them only by name: ones the user picked, pasted or
// dropped, and pictures fetched from the server.
const TYPES = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", heic: "image/heic" }
const held = new Map()
let count = 0

/** Keeps `blob` and returns the app's name for it, which ends in the file's own name. */
export function keep(blob, name) {
  const plain = (name || "file").replace(/[/\\\n\r]/g, "_")
  const path = `/page/${++count}/${plain}`
  held.set(path, blob)
  return [path, plain]
}
export const file = (path) => held.get(path)
export const clear = () => held.clear()

/** The picture as a square of straight RGBA, cut to fill it; none when it is no picture. */
export async function thumbnail(path, side) {
  try {
    const bitmap = await createImageBitmap(held.get(path))
    const c = document.createElement("canvas")
    c.width = c.height = side
    const g = c.getContext("2d"), k = Math.max(side / bitmap.width, side / bitmap.height)
    g.imageSmoothingQuality = "high"
    g.drawImage(bitmap, (side - bitmap.width * k) / 2, (side - bitmap.height * k) / 2, bitmap.width * k, bitmap.height * k)
    bitmap.close()
    return new Uint8Array(g.getImageData(0, 0, side, side).data.buffer)
  } catch { return null }
}

/** Shows a picture in a tab of its own. Only ever as a picture: the bytes are somebody else's. */
export function show(path) {
  const type = TYPES[path.split(".").pop().toLowerCase()], blob = held.get(path)
  if (!type || !blob) return
  const url = URL.createObjectURL(new Blob([blob], { type }))
  window.open(url, "_blank", "noopener")
  setTimeout(() => URL.revokeObjectURL(url), 60000)
}

export function pick(done) {
  const input = document.createElement("input")
  input.type = "file"
  input.multiple = true
  input.addEventListener("change", () => done([...input.files]))
  input.click()
}
