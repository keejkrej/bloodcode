// Run on a Mac after changing web/page/icon.svg: makes the icon files kept in the repository.
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const root = new URL("..", import.meta.url).pathname
const dir = mkdtempSync(join(tmpdir(), "icon-"))
const draw = (kind, out, size) => execFileSync("osascript", ["-l", "JavaScript", "tools/icon.js", kind, out, String(size)], { cwd: root })

draw("full", join(root, "mobile/ios/App/Assets.xcassets/AppIcon.appiconset/icon.png"), 1024)

const sizes = [16, 24, 32, 48, 64, 128, 256]
const pictures = sizes.map((size) => (draw("plain", join(dir, `${size}.png`), size), readFileSync(join(dir, `${size}.png`))))
const head = Buffer.alloc(6 + 16 * sizes.length)
head.writeUInt16LE(1, 2)
head.writeUInt16LE(sizes.length, 4)
let at = head.length
sizes.forEach((size, i) => {
  const e = 6 + 16 * i
  head[e] = head[e + 1] = size % 256
  head.writeUInt16LE(1, e + 4)
  head.writeUInt16LE(32, e + 6)
  head.writeUInt32LE(pictures[i].length, e + 8)
  head.writeUInt32LE(at, e + 12)
  at += pictures[i].length
})
writeFileSync(join(root, "tools/platforms/setup/bloodcode.ico"), Buffer.concat([head, ...pictures]))
rmSync(dir, { recursive: true })
