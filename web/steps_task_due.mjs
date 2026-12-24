// A scheduled task whose time comes while nobody looks at it: STEPS=…/steps_task_due.mjs. Nothing
// is pressed after it was made; the server starts it, with the stand-in agent. The form takes whole
// minutes, so this waits up to 75 s for the next one.
import { execFileSync } from "node:child_process"
import { existsSync } from "node:fs"
import { join } from "node:path"

export default async (t) => {
  const { page, say, wait, reads, press, shot, key, type, sleep } = t
  const rows = (sql) => JSON.parse(execFileSync("/usr/bin/sqlite3", ["-readonly", "-json", join(t.home, "userdata/statev2.sqlite"), sql], { encoding: "utf8" }) || "[]")
  const threads = () => rows("SELECT thread_id FROM orchestration_v2_projection_threads").length
  const task = () => rows("SELECT * FROM scheduled_tasks")[0]

  await page.go(`${t.origin}/pair#token=${t.code}`)
  if (!say(await wait("Add project…", { role: "button" }), "the pairing link signs in and shows the app")) return
  await press("Add project…", "button"); await wait("Project folder")
  await type(t.repo); await sleep(100); await key("Enter")
  await wait("Pick a thread to continue")
  await page.size(1200, 1500)
  await press("Settings", "button"); await press("Scheduled tasks"); await wait("No scheduled tasks yet")
  await press("New task", "button"); await wait("Prompt")
  await type("Water the plants")
  await press("Prompt"); await type("WRITE watered.txt now")
  await press(/^Workspace: /); await wait("Use the project checkout"); await press("Use the project checkout"); await sleep(150)
  await press("Once", "button"); await sleep(200)
  const field = (await wait(/^20\d\d-\d\d-\d\d \d\d:\d\d$/))
  // The next minute, or the one after when that is too close to finish the form.
  const at = new Date(Math.ceil((Date.now() + 8000) / 60000) * 60000)
  const two = (n) => String(n).padStart(2, "0")
  await t.mouse(field.x + 20, field.y + field.h / 2); await sleep(100); await key("a", 4)
  await type(`${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}:${two(at.getMinutes())}`); await sleep(100)
  await shot("form")
  await press("Create task")
  say(await wait("Actions for Water the plants") && Date.parse(task()?.next_run_at) === at.getTime(), "it is planned for that minute"); await shot("planned")
  await press("Close settings", "button"); await wait("Pick a thread to continue")
  say(threads() === 0 && Date.now() < at.getTime(), "and nothing runs before it")

  let early = false
  while (Date.now() < at.getTime() - 300) { if (threads() > 0) early = true; await sleep(250) }
  say(!early, "not until the time has come")
  say(await wait(/Water the plants/, { ms: 20000 }), "then its thread appears in the list by itself")
  const late = Date.now() - at.getTime()
  say(late < 15000, `${Math.round(late / 1000)} s after its time`); await shot("appeared")
  await press(/Water the plants/)
  say(await reads(/Wrote +watered\.txt\./, 20000) && existsSync(join(t.repo, "watered.txt")), "its answer can be read, and the work is done"); await shot("answer")
  await press("Settings", "button"); await press("Scheduled tasks")
  // The server deletes a task for a single time once that went well, as the original does.
  say(await wait("No scheduled tasks yet", { ms: 15000 }) && !task(), "a task for a single time is gone once it went well"); await shot("after")
  await sleep(1500)
  say(threads() === 1, "and it ran once")
  await t.dump()
}
