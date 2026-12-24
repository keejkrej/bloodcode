// Several machines in the real window: the server on this computer, one of ours behind a TLS proxy
// with a certificate that only this window trusts, and the official one, which is stopped and
// started while a thread counts on the first. Everything is on loopback and fresh homes in a
// temporary folder; `stand_in_claude.mjs` answers, so no model runs. About half a minute.
// usage: node fleet_check.mjs APP OUR_T3 OFFICIAL_T3 FIRST_PORT OUT_DIR     (four ports; source tools/dev-env.sh first)
import { spawn } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fleet } from "../../../tools/fleet-machines.mjs"
import { check, finish, pause, running, until } from "../../../tools/test-server.mjs"

const [app, ours, official, first, to] = process.argv.slice(2)
if (!process.env.T3CODE_HOME) throw new Error("source tools/dev-env.sh first")
const base = Number(first), out = path.resolve(to)
fs.mkdirSync(out, { recursive: true })
fs.rmSync(path.join(out, "fleet-done"), { force: true })
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "t3-fleet-window-")))
const f = fleet(root)
const one = f.machine("one", ours, base + 1, { environmentName: "First" }), two = f.machine("two", official, base + 2, { environmentName: "Second" })
await Promise.all([one.start(), two.start()])
const ca = f.certificate("ca"), door = await f.proxy("127.0.0.1", base + 3, one.port, f.certificate("leaf", "DNS:localhost,IP:127.0.0.1", ca))
const plan = path.join(root, "plan")
fs.writeFileSync(plan, [`https://localhost:${base + 3}`, await one.code(), `${two.url}/pair#token=${await two.code()}`, ...["here", "first", "second"].map(f.repoOf)].join("\n"), { mode: 0o600 })

const home = f.homeOf("local")
const window = spawn(app, ["--base-dir", home, "--t3", ours, "--port", base, "--fleet-test", out, "--project", plan, "--root", ca.pem], { cwd: root, env: f.environment(home), stdio: ["ignore", "ignore", "pipe"] })
f.children.add(window)
let failed = 0, rest = ""
window.stderr.setEncoding("utf8").on("data", (d) => {
  const lines = (rest + d).split("\n")
  rest = lines.pop()
  for (const l of lines) {
    console.log(l)
    if (l.startsWith("FAIL")) failed++
    if (l.endsWith("a thread counts on the first")) two.stop("SIGKILL").then(() => pause(4000)).then(two.start)
  }
})
const slow = setTimeout(() => window.kill(), 110000)
const code = await new Promise((done) => window.on("exit", done))
clearTimeout(slow)
f.children.delete(window)
check("the window came to its end", code === 0 && failed === 0 && fs.existsSync(path.join(out, "fleet-done")), code)
const sessions = path.join(home, "userdata/native-client-sessions"), kept = fs.existsSync(sessions) ? fs.readdirSync(sessions) : []
check("the removed machine's session is gone, and the other one's is a file, not in the Keychain", kept.length === 1, kept)
door.close()
await Promise.all([one.stop(), two.stop()])
const mine = new RegExp(root)
const left = await until(() => (running(mine).length === 0 ? "none" : undefined), 6000)
check("nothing is left running", left === "none", running(mine).map((p) => p.command.slice(0, 120)))
finish(root)
