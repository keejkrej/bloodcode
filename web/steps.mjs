// What a person does on their first visit, on a wide window, a narrow one and a phone.
export default async (t) => {
  const { page, say, wait, words, reads, press, shot, key, type, sleep } = t
  const kept = () => t.js("location.href + document.title + JSON.stringify({ ...localStorage, ...sessionStorage })")
  const send = async (text) => { await press("Message"); await type(text); await reads(new RegExp(text.slice(0, 8))); await key("Enter") }

  await page.go(`${t.origin}/pair#token=${t.code}`)
  if (!say(await wait("Add project", { role: "button" }), "the pairing link signs in and shows the app")) return
  say(!(await kept()).includes(t.code), "the code has left the address and is kept nowhere")
  await words()

  await press("Add project", "button"); await wait("Project folder")
  await type(t.repo); await sleep(100); await key("Enter")
  say(await wait("Pick a thread to continue"), "a project is added")
  await press("New thread", "button")
  say(await wait("Message") && await reads(/Ask anything/), "a new thread opens")
  await sleep(200)
  await type("typed at once")
  say(await reads(/typed at once/), "typing goes into it without a click")
  await key("a", 4); await key("Backspace")

  await send("WRITE made.txt first")
  say(await t.fileComes("made.txt", "first") && await reads(/Wrote made\.txt\./), "a message runs a turn, and the answer appears")
  await shot("answer")

  await send("ASK asked.txt second")
  say(await wait("Approve", { role: "button" }) && await reads(/echo +second +> +asked . txt/), "an approval shows the exact command")
  say(t.file("asked.txt") === "", "nothing ran before the approval")
  await shot("approval")
  await press("Approve", "button")
  say(await t.fileComes("asked.txt", "second") && await reads(/Allowed to write asked\.txt\./), "approving lets the turn go on")

  await send("QUESTION")
  say(await reads(/Which color\?/), "a question appears")
  await shot("question"); await t.dump()
}
