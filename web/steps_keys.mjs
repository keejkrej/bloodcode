// The keybindings in a page: a recorded shortcut reaches the server's file and holds at once, a change
// made in that file holds too, and a reset brings the default back.
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

export default async (t) => {
  const { page, say, wait, press, shot, key, type, sleep } = t
  const path = join(t.home, "userdata/keybindings.json")
  const rules = () => (existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : []).filter((r) => r.command === "commandPalette.toggle").map((r) => r.key)
  const until = async (f) => { for (let i = 0; i < 80; i++) { try { if (await f()) return true } catch {} await sleep(100) } return false }
  const opens = async (name, mods) => {
    await key(name, mods); const n = await wait(/^Search commands, projects/, { ms: 1500 })
    if (n) { await key("Escape"); await sleep(300) }
    return !!n
  }

  await page.go(`${t.origin}/pair#token=${t.code}`)
  if (!say(await wait("Add project…", { role: "button" }) && await t.addProject(), "the page is signed in and has a project")) return
  await key("k", 4); await sleep(400); await shot("palette"); await key("Escape"); await sleep(300)
  await press("Settings", "button"); await press("Keybindings", "button")
  await press("Search keybindings"); await type("command palette"); await sleep(300)
  await press(/^Edit shortcut for Command Palette: Toggle/, "button")
  say(await wait(/Command Palette: Toggle: Press shortcut$/), "a press on the caps waits for a shortcut")
  await key("u", 4); await sleep(200); await shot("recorded"); await press("Save", "button")
  say(await until(() => rules().includes("mod+u")), "the shortcut is in the server's file"); await sleep(300); await shot("saved")
  await press("Close settings", "button"); await sleep(400)
  say(await opens("u", 4), "and opens the palette at once")

  const now = JSON.parse(readFileSync(path, "utf8"))
  writeFileSync(path, JSON.stringify(now.map((r) => (r.command === "commandPalette.toggle" && r.key === "mod+u" ? { ...r, key: "mod+i" } : r))))
  say(await until(() => opens("i", 4)), "a change made in the file holds as well")

  await press("Settings", "button"); await press("Keybindings", "button"); await sleep(300)
  const row = await wait("Command Palette: Toggle")
  await page.cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x: row.x + row.w + 200, y: row.y + 20 }); await sleep(300); await shot("row")
  await press("Actions for Command Palette: Toggle", "button"); await shot("menu")
  await press("Reset to default")
  say(await until(() => { const r = rules(); return !r.includes("mod+i") && (r.length === 0 || r.includes("mod+k")) }), "a reset brings the default back"); await shot("reset")
  await press("Add keybinding", "button"); await sleep(300); await shot("add")
}
