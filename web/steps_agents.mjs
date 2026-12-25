// Delegated work: agents with threads of their own, given out through T3's own tools by the
// stand-in of server/src/tools/check: STEPS=…/steps_agents.mjs. Its turns do what their prompt says.
import { execFileSync } from "node:child_process"
import { chmodSync, mkdirSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

export function prepare({ root }) {
  const work = join(root, "work"), standIn = join(dirname(fileURLToPath(import.meta.url)), "../server/src/tools/check/stand-in.mjs")
  for (const name of ["go", "sessions", "prompts", "claude-home"]) mkdirSync(join(work, name), { recursive: true })
  const claude = join(work, "claude")
  writeFileSync(claude, `#!/bin/sh\nexec '${process.execPath}' '${standIn}' '${work}' claude "$@"\n`)
  chmodSync(claude, 0o755)
  return {
    settings: { providerInstances: { codex: { driver: "codex", enabled: false }, claudeAgent: { driver: "claudeAgent", enabled: true, config: { binaryPath: claude, homePath: join(work, "claude-home") } } } },
    more: { go: (name) => writeFileSync(join(work, "go", name), "") },
  }
}

export default async (t) => {
  const { page, say, wait, reads, lost, press, shot, key, type, sleep, go } = t
  // One step a line, sent as one message.
  const send = async (...lines) => {
    await press("Message")
    for (let i = 0; i < lines.length; i++) { if (i) await key("Enter", 1); await type(lines[i]); await sleep(60) }
    await key("Enter")
  }
  // The server tells an agent in a turn of its own that work it gave away has ended. A message that
  // joins such a turn in its last milliseconds is worked on after the turn, and the agent's tools
  // are refused then (`parent_not_active`). That is the server's to fix; the client is checked here.
  const quiet = async () => {
    const busy = () => +execFileSync("/usr/bin/sqlite3", ["-readonly", join(t.home, "userdata/statev2.sqlite"), "SELECT COUNT(*) FROM orchestration_v2_projection_runs WHERE json_extract(payload_json, '$.status') IN ('queued', 'preparing', 'starting', 'running')"], { encoding: "utf8" })
    for (let i = 0, n = 0; i < 200 && n < 10; i++) { n = busy() ? 0 : n + 1; await sleep(100) }
  }
  const give = (title, task) => `CALL delegate_task ${JSON.stringify({ title, task })}`

  await page.go(`${t.origin}/pair#token=${t.code}`)
  if (!say(await wait("Add project", { role: "button" }), "the pairing link signs in and shows the app")) return
  if (!say(await t.addProject(), "a project is added")) return

  await send(give("Paint", "ASK Blue or red?"), "HOLD one", "SAY The painter is busy")
  say(await wait(/^Open question/, { ms: 20000 }), "an agent's question is told in the thread that gave it work"); await shot("asks")
  await press(/^Open question/)
  say(await reads(/Started +by/) && await reads(/Blue +or +red\?/), "and leads to the agent's own thread"); await shot("question")
  await t.dump()
  await press(/^Yes/)
  say(await reads(/answered: +.*Yes/), "the answer reaches the agent"); await shot("answered")
  await press(/^Open parent thread/)
  say(await lost(/Subagent +waiting/), "back in the first thread, nothing waits any more")
  go("one")
  say(await reads(/The +painter +is +busy/), "whose own turn ends"); await sleep(800); await shot("result")
  await t.dump()

  await send(give("Sweep", "HOLD never"), "HOLD two", "SAY Swept")
  say(await wait(/^Show 1 subagent running/, { ms: 20000 }), "an agent at work is counted")
  await press(/^Show 1 subagent running/); await shot("running")
  await press("Stop subagent Sweep")
  say(await lost(/subagent +running/), "and can be stopped"); await shot("stopped")
  go("two")
  say(await reads(/Swept/), "which leaves the first thread at work")

  await quiet()
  await send(`CALL create_threads ${JSON.stringify({ threads: [{ title: "Errand", prompt: "SAY The errand is done" }] })}`, "SAY Sent")
  say(await wait(/^Open chat: Created thread/, { ms: 20000 }), "a thread that an agent made is told"); await shot("made")
  const openThread = () => t.js('sessionStorage.getItem("t3code:open")'), first = await openThread()
  await press(/^Open chat: Created thread/)
  say(await reads(/The +errand +is +done/), "and opens")
  // A browser has no arrows of the app's own: its own way back leads through the threads.
  await t.js("history.back()")
  say(await reads(/Sent/) && await wait(/^Open chat: Created thread/) && await openThread() === first, "the browser's way back leads to the first thread")
  await t.js("history.forward()")
  say(await lost(/Sent/) && await reads(/The +errand +is +done/) && await openThread() !== first, "and its way forward to the other one again")
  await t.js("history.back()"); await wait(/^Open chat: Created thread/)

  await quiet()
  await send(`CALL t3_thread_launch ${JSON.stringify({ title: "Trip", message: "SAY Back from the trip", notifyOnCompletion: true })}`, "SAY Off")
  say(await wait("Open: Launched thread completed", { ms: 20000 }), "so is the end of one that an agent waits for"); await shot("told")
  await press("Open: Launched thread completed")
  say(await reads(/Back +from +the +trip/), "which opens too"); await shot("trip")
  await t.dump()
}
