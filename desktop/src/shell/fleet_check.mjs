// Several machines in the real window: the server on this computer, one of ours behind a TLS proxy
// with a certificate that only this window trusts, and the official one, which is stopped and
// started while a thread counts on the first. Everything is on loopback and fresh homes in a
// temporary folder; `stand_in_claude.mjs` answers, so no model runs. About half a minute.
// With `connect`: two official ones, the second behind the proxy. The window links them, forgets the
// second and connects to it again through the link.
// usage: node fleet_check.mjs APP OUR_T3 OFFICIAL_T3 FIRST_PORT OUT_DIR [connect]     (four ports; source tools/dev-env.sh first)
import { spawn } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fleet } from "../../../tools/fleet-machines.mjs"
import { check, finish, pause, running, trackChild, until } from "../../../tools/test-server.mjs"

const [app, ours, official, first, to, part] = process.argv.slice(2)
if (!process.env.T3CODE_HOME) throw new Error("source tools/dev-env.sh first")
const base = Number(first), out = path.resolve(to)
fs.mkdirSync(out, { recursive: true })
fs.rmSync(path.join(out, "fleet-done"), { force: true })
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "t3-fleet-window-")))
const f = fleet(root)
const connects = part === "connect", ca = f.certificate("ca")
const one = f.machine("one", connects ? official : ours, base + 1, { environmentName: "First" }, { NODE_EXTRA_CA_CERTS: ca.pem }), two = f.machine("two", official, base + 2, { environmentName: "Second" })
const start = (machine) => {
  const ready = machine.start()
  trackChild(machine.child)
  return ready
}
await Promise.all([start(one), start(two)])
const door = await f.proxy("127.0.0.1", base + 3, (connects ? two : one).port, f.certificate("leaf", "DNS:localhost,IP:127.0.0.1,IP:::ffff:127.0.0.1", ca))
const plan = path.join(root, "plan")
// The official server links to no plain loopback address, but takes one that is written like this.
fs.writeFileSync(plan, (connects ? ["connect", `${one.url}/pair#token=${await one.code()}`, `https://[::ffff:7f00:1]:${base + 3}/pair#token=${await two.code()}`, "", "", ""] : [`https://localhost:${base + 3}`, await one.code(), `${two.url}/pair#token=${await two.code()}`, ...["here", "first", "second"].map(f.repoOf)]).join("\n"), { mode: 0o600 })

const home = f.homeOf("local"), shots = path.join(root, "shots")
fs.mkdirSync(shots, { mode: 0o700 })
const env = { ...f.environment(home), T3CODE_HOME: path.join(root, "unused-official-home") }
const window = spawn(app, ["--base-dir", home, "--t3", ours, "--port", base, "--fleet-test", shots, "--project", plan, "--root", ca.pem], { cwd: root, env, stdio: ["ignore", "ignore", "pipe"] })
f.children.add(window)
trackChild(window)
let failed = 0, rest = ""
window.stderr.setEncoding("utf8").on("data", (d) => {
  const lines = (rest + d).split("\n")
  rest = lines.pop()
  for (const l of lines) {
    console.log(l)
    if (l.startsWith("FAIL")) failed++
    if (l.endsWith("a thread counts on the first")) two.stop("SIGKILL").then(() => pause(4000)).then(() => start(two))
  }
})
const slow = setTimeout(() => window.kill(), 110000)
const code = await new Promise((done) => window.on("exit", done))
clearTimeout(slow)
f.children.delete(window)
for (const item of fs.readdirSync(shots, { withFileTypes: true })) {
  if (item.isFile() && (item.name === "fleet-done" || item.name.endsWith(".png"))) fs.copyFileSync(path.join(shots, item.name), path.join(out, item.name))
}
check("the window came to its end", code === 0 && failed === 0 && fs.existsSync(path.join(out, "fleet-done")), code)
const sessions = path.join(home, "userdata/native-client-sessions"), kept = fs.existsSync(sessions) ? fs.readdirSync(sessions) : []
if (connects) check("each machine's session is a file, not in the Keychain", kept.length === 2, kept)
else check("the removed machine's session is gone, and the other one's is a file, not in the Keychain", kept.length === 1, kept)
door.close()
await Promise.all([one.stop(), two.stop()])
const mine = new RegExp(root)
const left = await until(() => (running(mine).length === 0 ? "none" : undefined), 6000)
check("nothing is left running", left === "none", running(mine).map((p) => p.command.slice(0, 120)))
finish(root)
