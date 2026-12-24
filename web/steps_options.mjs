// The model's effort and its other options in the composer: STEPS=…/steps_options.mjs. The agents
// are the stand-ins of server/src/tools/check. What counts is what the server's database says a
// turn got, and what the agent was started with.
import { execFileSync } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

export function prepare({ root }) {
  const work = join(root, "work"), standIn = join(dirname(fileURLToPath(import.meta.url)), "../server/src/tools/check/stand-in.mjs")
  for (const name of ["go", "sessions", "prompts", "codex-home", "claude-home"]) mkdirSync(join(work, name), { recursive: true })
  const program = (kind) => {
    const path = join(work, kind)
    writeFileSync(path, `#!/bin/sh\nexec '${process.execPath}' '${standIn}' '${work}' ${kind} "$@"\n`)
    chmodSync(path, 0o755)
    return path
  }
  return {
    settings: { providerInstances: {
      codex: { driver: "codex", enabled: true, config: { binaryPath: program("codex"), homePath: join(work, "codex-home") } },
      claudeAgent: { driver: "claudeAgent", enabled: true, config: { binaryPath: program("claude"), homePath: join(work, "claude-home") } },
    } },
    more: { go: (name) => writeFileSync(join(work, "go", name), ""), log: () => existsSync(join(work, "stand-in.log")) ? readFileSync(join(work, "stand-in.log"), "utf8").trim().split("\n").map((l) => JSON.parse(l)) : [] },
  }
}

export default async (t) => {
  const { page, say, wait, seen, reads, press, shot, key, type, sleep, go, log } = t
  const rows = (sql) => JSON.parse(execFileSync("/usr/bin/sqlite3", ["-readonly", "-json", join(t.home, "userdata/statev2.sqlite"), sql], { encoding: "utf8" }) || "[]")
  // The turns in the order they were asked for, each with the model and options it got.
  const turns = () => rows("SELECT thread_id, payload_json FROM orchestration_v2_projection_runs ORDER BY rowid").map((r) => ({ thread: r.thread_id, ...JSON.parse(r.payload_json).modelSelection }))
  const turn = async (n) => { for (let i = 0; i < 100 && turns().length < n; i++) await sleep(100); const all = turns(); return all.length === n ? all[n - 1] : { model: `${all.length} turns` } }
  const got = (x, instance, model, options) => {
    const good = x.instanceId === instance && (typeof model === "string" ? x.model === model : model.test(x.model)) && JSON.stringify([...(x.options ?? [])].sort((a, b) => a.id < b.id ? -1 : 1).map((o) => [o.id, o.value])) === JSON.stringify(options)
    if (!good) console.log(`     it got: ${JSON.stringify(x)}`)
    return good
  }
  const until = async (test, ms = 15000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (test()) return true; return false }
  const idle = () => until(() => rows("SELECT payload_json FROM orchestration_v2_projection_runs").every((r) => JSON.parse(r.payload_json).status === "completed"))
  const send = async (...lines) => {
    await press("Message")
    for (let i = 0; i < lines.length; i++) { if (i) await key("Enter", 1); await type(lines[i]); await sleep(60) }
    await key("Enter")
  }
  const menu = async () => { await press(/^Model: /); await wait(/^Reasoning: |^No effort levels$/, { ms: 3000 }) }
  // Typing finds a model, wherever the list has it.
  const model = async (name, button) => { await menu(); await type(name); await sleep(150); await key("Enter"); return wait(button) }
  const efforts = async () => (await seen(/^Reasoning: /)).map((n) => n.label)

  await page.go(`${t.origin}/pair#token=${t.code}`)
  if (!say(await wait("Add project…", { role: "button" }), "the pairing link signs in and shows the app")) return
  await press("Add project…", "button"); await wait("Project folder")
  await type(t.repo); await sleep(100); await key("Enter")
  await wait("Pick a thread to continue")
  await press("New thread", "button"); await wait("Message")

  // A new thread, before its first message.
  // The row about the workspace comes a moment later and moves the buttons up.
  await wait(/^Workspace: /, { ms: 20000 })
  await menu(); await t.dump(); await shot("menu")
  if (!say((await efforts()).join() === "Reasoning: Low,Reasoning: Medium, selected,Reasoning: High", `the menu shows what the model offers: ${await efforts()}`)) return
  await press("Reasoning: High")
  say(await wait("Reasoning: High, selected") && await wait(/^Model: gpt-6-luna, High$/), "a press takes it, and the button says so"); await shot("high")
  await key("Escape")
  await send("SAY The first one")
  say(await reads(/The +first +one/), "a message goes out")
  say(got(await turn(1), "codex", "gpt-6-luna", [["reasoningEffort", "high"]]), "and its turn has the effort in the server's database")
  say(await until(() => log().some((l) => l.permissions?.[3] === "high")), "which the agent was given")

  // Waiting messages keep what was chosen when they were written.
  await send("HOLD one", "SAY The second one")
  await turn(2)
  await menu(); await press("Reasoning: Low"); await wait(/^Model: gpt-6-luna, Low$/); await key("Escape")
  await press("Message"); await type("SAY The third one"); await key("Enter", 4)
  await sleep(500); await shot("queued")
  say(turns().filter((x) => x.options?.some((o) => o.value === "high")).length === 2, "a turn at work keeps its own")
  go("one")
  say(await reads(/The +third +one/, 20000) && got(await turn(3), "codex", "gpt-6-luna", [["reasoningEffort", "low"]]), "a message that waited has the effort that was chosen for it")

  // Another provider, whose model knows no such option, and a message at once.
  await idle()
  await model("haiku", /^Model: Claude Haiku/); await key("Escape"); await type("SAY The fourth one"); await key("Enter")
  say(got(await turn(4), "claudeAgent", /haiku/, (await turn(4)).options?.map((o) => [o.id, o.value]) ?? []) && !(await turn(4)).options?.some((o) => o.id === "reasoningEffort"), `right after a change to Claude the turn has none of the old options: ${JSON.stringify((await turn(4)).options ?? [])}`)
  say(await reads(/The +fourth +one/, 20000), "and is answered"); await shot("changed")
  await model("opus 5.6", /^Model: Claude Opus 5\.6/); await shot("opus"); await t.dump()
  await press(/^Reasoning: Max/); await sleep(200); await key("Escape")
  await send("SAY The fifth one")
  const fifth = await turn(5)
  say(fifth.instanceId === "claudeAgent" && fifth.model === "claude-opus-5-6" && fifth.options?.some((o) => o.id === "effort" && o.value === "max"), `another model takes its own: ${JSON.stringify(fifth.options ?? [])}`)
  say(await reads(/The +fifth +one/, 20000) && await until(() => log().some((l) => l.started?.join(" ").includes("--effort max"))), "and the agent starts with it")

  // Back to the first: its choice was kept.
  say(await model("luna", /^Model: gpt-6-luna, Low$/), "the first model comes back with what was chosen for it"); await key("Escape")
  say(await model("opus 5.6", /^Model: Claude Opus 5\.6, Max/), "and so does the second"); await key("Escape")

  // A fork goes on with them.
  await press("Fork from this response", "button")
  say(await reads(/Forked +from +conversation/) && await wait(/^Model: Claude Opus 5\.6, Max/), "a fork has them too"); await shot("fork")
  await send("SAY The sixth one")
  const sixth = await turn(6)
  say(sixth.thread !== fifth.thread && sixth.model === "claude-opus-5-6" && sixth.options?.some((o) => o.id === "effort" && o.value === "max"), "and so does its turn")
  await reads(/The +sixth +one/, 20000)

  // The server changes no provider while a turn runs: the choice waits for the next message.
  await send("HOLD two", "SAY The seventh one")
  await turn(7)
  await model("luna", /^Model: gpt-6-luna, Low$/); await key("Escape"); await sleep(1500)
  say(await wait(/^Model: gpt-6-luna, Low$/), "another provider chosen during a turn stays chosen"); await shot("held")
  await press("Message"); await type("SAY The eighth one"); await key("Enter", 4)
  await sleep(500); go("two")
  say(got(await turn(8), "codex", "gpt-6-luna", [["reasoningEffort", "low"]]), "and the next message goes to it")
  say(await reads(/SAY +The +eighth +one.*The +eighth +one/, 20000), "which answers")
  await send("SAY The ninth one"); await turn(9); await idle()
  await model("opus 5.6", /^Model: Claude Opus 5\.6, Max/); await key("Escape")
  say(await until(() => JSON.parse(rows(`SELECT payload_json FROM orchestration_v2_projection_threads WHERE thread_id = '${sixth.thread}'`)[0].payload_json).modelSelection.model === "claude-opus-5-6"), "a change after a turn reaches the server at once")

  await page.go(t.origin)
  say(await wait(/^Model: Claude Opus 5\.6, Max/, { ms: 20000 }), "after a reload the thread still has them"); await shot("again")
  await t.dump()
}
