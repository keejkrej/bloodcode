// Scheduled tasks, on a server that runs them with the stand-in agent: STEPS=…/steps_tasks.mjs.
// It counts in the server's own database: a run may be ordered only once.
import { execFileSync } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fleet } from "../tools/fleet-machines.mjs"

export const prepare = () => ({ settings: { environmentName: "Here" } })

/** One more of our servers, on the port after the page's own. */
export async function machines({ t3, port }) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "t3-web-tasks-"))), f = fleet(root)
  const box = f.machine("box", t3, port + 1, { environmentName: "Box" }, { BLOODCODE_WEB_ORIGIN: "http://127.0.0.1:" + port })
  await box.start()
  return {
    hosts: [`127.0.0.1:${box.port}`], codes: [await box.code()], box, folder: f.repoOf("box"),
    close: async () => { await box.stop(); rmSync(root, { recursive: true, force: true }) },
  }
}

export default async (t) => {
  const { page, say, wait, seen, reads, press, shot, key, type, sleep } = t
  const rows = (sql) => JSON.parse(execFileSync("/usr/bin/sqlite3", ["-readonly", "-json", join(t.home, "userdata/statev2.sqlite"), sql], { encoding: "utf8" }) || "[]")
  const until = async (test, ms = 15000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(150)) if (test()) return true; return false }
  const tasks = () => rows("SELECT * FROM scheduled_tasks")
  const threads = () => rows("SELECT thread_id FROM orchestration_v2_projection_threads")
  // A field is emptied before it is typed into.
  const fill = async (at, text) => { const n = await wait(at); await t.mouse(n.x + 20, n.y + n.h / 2); await sleep(100); await key("a", 4); await type(text); await sleep(100) }
  const choose = async (button, item) => { await press(button); await wait(item); await press(item); await sleep(150) }
  const act = async (item) => { await press("Actions for Tidy up"); await wait(item); await press(item) }

  await page.go(`${t.origin}/pair#token=${t.code}`)
  if (!say(await wait("Add project", { role: "button" }), "the pairing link signs in and shows the app")) return
  if (!say(await t.addProject(), "a project is added")) return

  // Tall enough for the whole form.
  await page.size(1200, 1500)
  await press("Settings", "button")
  if (!say(await wait("Scheduled tasks"), "the settings have a page for scheduled tasks")) { await t.dump(); return }
  await press("Scheduled tasks")
  say(await wait("No scheduled tasks yet"), "which has none yet"); await shot("none")
  await press("Use template: Watch flaky tests", "button"); await wait("Create task")
  say((await seen(/^Watch flaky tests$/)).length > 0 && tasks().length === 0, "a template fills the form, and makes nothing by itself"); await shot("template")
  await press("Cancel", "button"); await wait("No scheduled tasks yet")
  await press("New task", "button"); await wait("Prompt")
  await type("Tidy up")
  await press("Create task")
  say(await wait(/prompt/i) && tasks().length === 0, "one without a prompt is not made"); await shot("no-prompt")
  await press("Prompt"); await type("W"); await sleep(200); say(!/Add +a +(title|prompt)/.test(await t.words()), "the note about it goes when the prompt is written"); await type("RITE made.txt first"); await key("Enter"); await type("and no more")
  say(await wait(/^Reasoning: /), "the model's options are there"); await choose(/^Reasoning: /, "High")
  say((await seen("On webhook")).length === 0, "a webhook is not offered")
  await shot("filled"); await t.dump()
  await press("Create task")
  say(await wait("Actions for Tidy up"), "one is made, and the list shows it"); await shot("list")
  const made = tasks()[0]
  say(tasks().length === 1 && made.title === "Tidy up" && made.prompt === "WRITE made.txt first\nand no more" && made.enabled === 1, "just as it was typed, on two lines")
  say(JSON.parse(made.model_selection_json).options?.some((o) => o.id === "effort" && o.value === "high"), "with the effort that was picked")
  say(threads().length === 0, "and nothing ran yet")

  await press("Enable Tidy up")
  say(await wait(/Paused/) && await until(() => tasks()[0].enabled === 0), "it can be paused"); await shot("paused")
  await press("Enable Tidy up")
  say(await wait(/Next run in/) && await until(() => tasks()[0].enabled === 1), "and go on")

  await act("Edit"); await wait("Edit task")
  await press("Every interval"); await fill("15", "45")
  await shot("edit")
  await press("Save task")
  say(await wait(/^Every 45 min/) && tasks().length === 1 && tasks()[0].schedule_json.includes("2700000"), "its schedule can be changed")

  await act("Run now")
  say(await until(() => threads().length === 1), "it can be run at once, which makes a thread")
  say(await wait("Succeeded", { ms: 20000 }), "and the list shows how that ended"); await shot("ran")
  const folder = JSON.parse(rows("SELECT payload_json FROM orchestration_v2_projection_threads")[0].payload_json).worktreePath
  say(folder && existsSync(join(folder, "made.txt")) && readFileSync(join(folder, "made.txt"), "utf8") === "first\n" && !existsSync(join(t.repo, "made.txt")), "it worked in a worktree of its own")
  await sleep(1000)
  say(tasks()[0].run_count === 1 && threads().length === 1, "it ran once")

  await act("Edit"); await wait("Edit task")
  await choose(/^Destination: /, "One thread, continuing the conversation")
  await press("Save task"); await wait("Actions for Tidy up")
  await act("Run now"); say(await until(() => tasks()[0].run_count === 2 && tasks()[0].last_run_status === "succeeded"), "it can keep to one thread")
  await act("Run now"); say(await until(() => tasks()[0].run_count === 3 && tasks()[0].last_run_status === "succeeded"), "which the next run goes on in")
  say(threads().length === 2 && threads().some((x) => x.thread_id === tasks()[0].thread_id), "so there is one more thread, not two")
  await act("Open thread")
  say(await reads(/Wrote +made\.txt\..*Wrote +made\.txt\./s), "the menu opens it, with both answers"); await shot("thread")

  await page.go(t.origin); await wait("Settings", { role: "button" })
  await press("Settings", "button"); await press("Scheduled tasks")
  say(await wait(/^Every 45 min/), "after a reload it is still there")
  await act("Delete"); await wait("Delete scheduled task?"); await shot("delete")
  await press("Cancel", "button")
  say((await seen("Actions for Tidy up")).length === 1 && tasks().length === 1, "deleting asks first")
  await act("Delete"); await wait("Delete scheduled task?"); await press("Delete", "button")
  say(await wait("No scheduled tasks yet") && await until(() => tasks().length === 0) && threads().length === 2, "then it is gone, and its threads stay")

  // A second machine has tasks of its own.
  const { box, codes, folder: there } = t.more
  await press("Environments"); await press("Add environment", "button"); await press("backend.example.com")
  await type(`${box.url}/pair#token=${codes[0]}`); await key("Enter")
  if (!say(await wait(/^Box, Online/, { ms: 15000 }), "a second machine is added")) return
  await key("k", 4); await sleep(250); await type("New thread on Box"); await sleep(250); await key("Enter")
  if (!say(await t.pickFolder(there) && await t.waitForDraft(there) && await reads(/ Box +Current checkout/), "and a project on it")) return
  await press("Settings", "button"); await press("Scheduled tasks")
  await press(/^Settings of/); await wait("Box"); await press("Box")
  await press("New task", "button"); await wait("Prompt"); await type("On the box")
  await press("Prompt"); await type("WRITE boxed.txt there"); await choose(/^Workspace: /, "Use the project checkout")
  await press("Create task")
  say(await wait("Actions for On the box") && tasks().length === 0, "a task made for it is only there"); await shot("box")
  await press("Actions for On the box"); await wait("Run now"); await press("Run now")
  say(await until(() => existsSync(join(there, "boxed.txt"))) && !existsSync(join(t.repo, "boxed.txt")) && threads().length === 2, "and runs there")
  await press(/^Settings of/); await wait("Here"); await press("Here")
  say(await wait("No scheduled tasks yet"), "the first one still has none"); await shot("first")
  await t.dump()
}
