// Forks, side chats and agents, on a server that makes real ones: STEPS=…/steps_family.mjs.
export default async (t) => {
  const { page, say, wait, reads, lost, press, shot, key, type, sleep } = t
  const send = async (text) => { await press("Message"); await type(text); await reads(new RegExp(text.slice(0, 8).replace("/", "/ ?"))); await key("Enter") }

  await page.go(`${t.origin}/pair#token=${t.code}`)
  if (!say(await wait("Add project…", { role: "button" }), "the pairing link signs in and shows the app")) return
  await press("Add project…", "button"); await wait("Project folder")
  await type(t.repo); await sleep(100); await key("Enter")
  await wait("Pick a thread to continue")
  await press("New thread", "button"); await wait("Message")

  await send("AGENT needle")
  say(await reads(/1 +subagent +running/), "an agent at work is counted above the composer")
  await press(/^Show 1 subagent running/); await shot("agent")
  say(await reads(/The +agent +is +back\./) && await lost(/subagent +running/), "and no longer when it is done")
  await press(/^Worked for/); await wait(/^Show the task of/) && await press(/^Show the task of/)
  say(await reads(/Look +for +the +word +needle/) && await reads(/Found +needle +once/), "its task and its result can be read"); await shot("agent-done")

  await send("WRITE one.txt first")
  say(await reads(/Wrote +one\.txt\./), "a second turn ends")
  await sleep(400)
  say(await wait("Fork from this response", { role: "button" }), "its answer offers a fork")
  await press("Fork from this response", "button")
  say(await reads(/Forked +from +conversation/) && await wait(/^Open parent thread/), "the fork opens and says where it came from")
  await shot("fork")
  await send("WRITE two.txt second")
  say(await reads(/Wrote +two\.txt\./) && await t.fileComes("two.txt", "second"), "the fork goes on by itself")
  await press(/^Merge back/)
  say(await reads(/Context +merged +back/), "merging back leads to the parent, whose next message will include it")
  await shot("merged")
  await send("WRITE three.txt third")
  say(await reads(/Wrote +three\.txt\./) && await lost(/Context +merged +back/), "which it then does")

  await send("/side WRITE four.txt fourth")
  say(await reads(/Side +chat +of/) && await reads(/Wrote +four\.txt\./), "/side asks in a side chat, which opens")
  await shot("side")
  await press(/^Open parent thread/)
  say(await reads(/1 +side +chat/), "the parent lists it")
  await shot("sides")
  await press(/^Open side chat/)
  say(await reads(/Side +chat +of/), "and opens it again")
  await page.go(t.origin); await wait("Message")
  say(await reads(/Side +chat +of/), "after a reload it is still open")
  await shot("reloaded")
  await t.dump()
}
