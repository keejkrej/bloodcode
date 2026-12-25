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

  if (!say(await t.addProject(), "a project is added")) return
  say(await wait("Message") && await reads(/Ask anything/), "a new thread opens")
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
  say(await reads(/You chose Blue\./), "the chosen answer reaches the agent")

  await press(/^Show changes: /, "button")
  say(await reads(/(Latest turn|Turn 2) .*\+1.*asked\.txt/), "the changes of a turn open beside the chat")
  await shot("changes")
  await key("j", 4); await wait("Terminal"); await sleep(1200)
  await type("echo $((6 * 7)) shell"); await sleep(200); await key("Enter")
  say(await reads(/42 +shell/), "a terminal runs a command"); await shot("terminal")
  await key("j", 4); await press("Close diff", "button")

  await t.js(`(async () => {
    const c = new OffscreenCanvas(400, 240), g = c.getContext("2d"), d = new DataTransfer()
    g.fillStyle = "#2a7"; g.fillRect(0, 0, 400, 240)
    d.items.add(new File([await c.convertToBlob()], "shape.png", { type: "image/png" }))
    dispatchEvent(new DragEvent("drop", { dataTransfer: d, cancelable: true }))
  })()`)
  await wait(/shape\.png/); await sleep(400); await press("Message"); await type("Look"); await shot("picture"); await key("Enter")
  say(await reads(/Saw 1 picture\./), "a dropped picture reaches the agent")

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
  const loose = await t.js(`Promise.all(performance.getEntriesByType("resource").map((e) => e.name).filter((n) => n.startsWith(location.origin + "/assets/"))
    .map(async (n) => /immutable/.test((await fetch(n)).headers.get("cache-control")) ? "" : n)).then((all) => all.join(""))`)
  say(loose === "", `the browser keeps the program and its scripts${loose && `, but not ${loose}`}`)
  await shot("reloaded")

  await page.size(760, 620); await sleep(500)
  say(await inside(760, 620), "everything fits a window of 760 by 620"); await shot("small")
  await page.size(390, 844, 3, true); await sleep(500)
  say(await inside(390, 844), "and a phone"); await shot("phone")
  await press("Toggle main sidebar"); say(await wait("Close sidebar"), "where the threads slide in"); await shot("phone-threads"); await t.dump()

  // Once the first draft has been sent, New thread must open and focus a different draft.
  await press("Close sidebar")
  await page.size(1200, 800)
  const openThread = () => t.js('sessionStorage.getItem("t3code:open")')
  const previous = await openThread()
  await press("New thread", "button")
  const ready = await t.waitForDraft() && await reads(/Ask anything/)
  const current = await openThread()
  if (!say(ready && previous && current && previous !== current, "New thread opens a different draft")) return
  await type("typed in the next draft")
  say(await reads(/typed in the next draft/), "typing goes into the next draft without a click")
  await sleep(700); await page.cdp("Page.reload"); await wait("Message"); await words()
  say(await reads(/typed in the next draft/) && await openThread() === current, "a reload keeps the draft open, with its text")
  await t.js("history.back()")
  say(await reads(/Wrote back\.txt\./) && await openThread() === previous, "the browser's way back leads from there to the thread before")
  // The side bar lists the draft by the same words once it was left, so wait for its page.
  await t.js("history.forward()")
  say(await t.waitForDraft() && await reads(/typed in the next draft/) && await openThread() === current, "and its way forward to the draft")
}
