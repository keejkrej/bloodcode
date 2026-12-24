// The settings window in a page: opening, searching, changing a setting of the page and one of the
// server, closing it in each way, and what is left after a reload.
import { readFileSync } from "node:fs"
import { join } from "node:path"

export default async (t) => {
  const { page, say, wait, press, shot, key, type, sleep, mouse } = t
  await page.go(`${t.origin}/pair#token=${t.code}`)
  if (!say(await wait("Add project…", { role: "button" }) && await t.addProject(), "the page is signed in and has a project")) return
  const stored = () => JSON.parse(readFileSync(join(t.home, "userdata/settings.json"), "utf8"))
  const until = async (f) => { for (let i = 0; i < 60; i++) { try { if (f()) return true } catch {} await sleep(100) } return false }
  const gone = async () => { for (let i = 0; i < 40; i++) { if (!(await t.seen("Close settings", "button")).length) return true; await sleep(80) } return false }

  await press("Settings", "button")
  if (!say(await wait("Close settings", { role: "button" }), "the settings open as a window")) return
  await shot("general")
  await sleep(300); await type("/"); await sleep(300); await type("chat width"); await sleep(300); await shot("search"); await key("Enter")
  say(await wait(/^Chat width/), "a slash finds a setting by its name"); await sleep(400); await shot("found")
  await press(/^Chat width: /, "button"); await press("Wide"); await sleep(300); await shot("wide"); await press("Clear settings search", "button")

  await press("Source control & issues", "button")
  await press(/^Remove agent credits when merging/)
  say(await until(() => stored().removeAgentCreditsOnMerge === true), "a switch of the server reaches its settings"); await shot("source")
  await key("Escape")
  say(await gone(), "Escape closes the window")
  await press("Settings", "button"); await wait("Close settings", { role: "button" }); await mouse(8, 8)
  say(await gone(), "so does a click beside it")
  await press("Settings", "button"); await wait("Close settings"); await press("Close settings", "button")
  say(await gone(), "and its button")

  await page.go(t.origin); await press("Settings", "button"); await press("Appearance", "button")
  say(await wait(/^Chat width: Wide/), "a reload keeps the setting of the page"); await shot("kept")
  await page.size(390, 844, 3, true); await sleep(500); await shot("phone")
}
