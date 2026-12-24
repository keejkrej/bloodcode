// What a person does on their first visit, on a wide window, a narrow one and a phone.
export default async (t) => {
  const { page, say, wait, words, reads, lost, press, shot, key, type, sleep } = t
  const kept = () => t.js("location.href + document.title + JSON.stringify({ ...localStorage, ...sessionStorage })")
  const send = async (text) => { await press("Message"); await type(text); await reads(new RegExp(text.slice(0, 8))); await key("Enter") }

  const inside = async (w, h) => (await t.js("[innerWidth, innerHeight, document.querySelector('canvas').clientWidth].join()")) === `${w},${h},${w}` && (await t.seen("Message")).some((n) => n.x >= 0 && n.x + n.w <= w && n.y + n.h <= h)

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
  await shot("question")
  await press("Blue", "button")
  if ((await t.seen("Submit answer", "button")).length) await press("Submit answer", "button")
  say(await reads(/You chose Blue\./), "the chosen answer reaches the agent")

  await t.stop()
  say(await reads(/disconnected/), "a server that goes away is noticed")
  await press("Message"); await type("WRITE back.txt third"); await shot("cut")
  await t.start()
  say(await lost(/disconnected|Offline|Connecting/), "it connects again by itself")
  await press("Message"); await key("Enter")
  say(await t.fileComes("back.txt", "third"), "the message written meanwhile can be sent")
  say(await reads(/Wrote back\.txt\./), "and the answer appears")

  await page.go(t.origin)
  await wait("Message"); await words()
  say(await reads(/Wrote back\.txt\./), "after a reload it is still signed in, with the same thread open")
  await shot("reloaded")

  await page.size(760, 620); await sleep(500)
  say(await inside(760, 620), "everything fits a window of 760 by 620"); await shot("small")
  await page.size(390, 844, 3, true); await sleep(500)
  say(await inside(390, 844), "and a phone"); await shot("phone")
  await press("Toggle sidebar"); say(await wait("Close sidebar"), "where the threads slide in"); await shot("phone-threads"); await t.dump()
}
