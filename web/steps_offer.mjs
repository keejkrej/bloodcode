// A link to another machine, `/pair?host=…&label=…#token=…`, opened on this page: it asks, sends
// nothing before the press, and the code goes to that machine alone. Ports as in steps_fleet.mjs.
import { machines as fleet } from "./steps_fleet.mjs"

export const machines = fleet

export default async (t) => {
  const { page, say, wait, seen, press, shot, reads, sleep, more, js } = t
  const [boxCode, , hubCode] = more.codes, sent = []
  // Every request with its body and headers, and every frame of a socket.
  // `urlFragment` is Chrome's own note of what it does not send.
  page.on("Network.requestWillBeSent", ({ request: { urlFragment, ...all } }) => sent.push([all.url, JSON.stringify(all)]))
  page.on("Network.requestWillBeSentExtraInfo", (p) => sent.push(["headers", JSON.stringify(p.headers)]))
  page.on("Network.webSocketFrameSent", (p) => sent.push(["socket", p.response.payloadData]))
  const with_ = (code) => sent.filter(([, all]) => all.includes(code)).map(([url]) => url)
  const to = (host) => sent.filter(([url]) => url.includes(host)).length
  const link = (host, label, code) => `${t.origin}/pair?host=${encodeURIComponent(host)}&label=${encodeURIComponent(label)}#token=${code}`
  const places = async (code) => {
    const h = (await page.cdp("Page.getNavigationHistory")).entries.map((e) => [e.url, e.title])
    const kept = await js("JSON.stringify([location.href, history.state, document.title, { ...localStorage }, { ...sessionStorage }, t3page.host.painter.read ?? []])")
    return Object.entries({ history: JSON.stringify(h), kept, page: await js("document.documentElement.outerHTML") }).filter(([, s]) => s.includes(code)).map(([k]) => k).join()
  }
  const tls = new URL(more.tls).host, asks = () => wait("Add environment", { role: "button" })

  // This browser is not signed in to the page's own server yet.
  await page.go(link(more.tls, "Kitchen Mac", boxCode))
  let first = ""
  for (let i = 0; i < 80 && !/first/.test(first); i++) { await sleep(100); first = await js("document.querySelector('#notice p')?.textContent ?? ''") }
  say(/of this page first/.test(first) && with_(boxCode).length === 0, "a browser this page does not know pairs with it first, and the other machine's code stays here"); await shot("first")
  await js(`(() => { const f = document.querySelector("#notice form"); f.querySelector("input").value = ${JSON.stringify(t.code)}; f.requestSubmit() })()`)
  if (!say(await asks(), "then it asks about the machine in the link")) return
  await t.words()
  say(await reads(new RegExp(more.tls)) && await reads(/Kitchen Mac/), "with its address, and the link's name for it"); await shot("asks")
  await sleep(1500)
  say(to(tls) === 0 && with_(boxCode).length === 0, "nothing goes there before the press")
  const where = await places(boxCode)
  say(where === "" && await js("location.href") === `${t.origin}/`, `the code is not in the address, the history, the page or what it keeps (${where})`)
  await press("Cancel", "button"); await sleep(500)
  say(!(await seen("Cancel", "button")).length && to(tls) === 0, "Cancel leaves it at that")

  await page.go(link(more.tls, "Kitchen Mac", boxCode)); await asks(); await t.words()
  await t.key("Enter"); await sleep(400)
  say(to(tls) === 0, "a stray Enter adds nothing")
  await page.go(link(more.tls, "Kitchen Mac", boxCode)); await asks(); await t.words()
  await press("Add environment", "button")
  say(await reads(/Box is added/), "a press adds it, under its own name")
  const went = with_(boxCode)
  say(went.length === 1 && went[0] === `${more.tls}/oauth/token`, `its code went there and nowhere else (${went})`)
  say(await places(boxCode) === "", "and is kept nowhere")

  // What "Add environment" refuses is refused here, without asking anyone.
  for (const [host, why] of [["http://mini.example.net", /Use https/], ["http://mini.local:3773", /number, such as/], ["https://a@b", /not an address/]]) {
    await page.go(link(host, "", "REFUSED1")); await wait("Close", { role: "button" }); await t.words()
    say(await reads(why) && !(await seen("Add environment", "button")).length, `${host} is refused with its reason`)
  }
  await shot("refused")
  await page.go(`${t.origin}/pair?host=${encodeURIComponent(more.tls)}&label=x`); await wait("Close", { role: "button" }); await t.words()
  say(await reads(/no pairing code/), "a link without a code says so")
  await page.go(link(more.tls, "", "WRONGCODE")); await asks(); await t.words(); await press("Add environment", "button")
  say(await reads(/did not accept this code/) && await wait("Try again", { role: "button" }), "a wrong code is refused by the machine"); await shot("wrong")
  say(with_("REFUSED1").length === 0 && with_("WRONGCODE").every((u) => u.startsWith(more.tls)), "and no code went to anyone else")

  // The official machine, as the tab's own size on a phone.
  await page.size(390, 844, 3, true)
  await page.go(link(more.hub.url, "", hubCode)); await asks(); await t.words(); await sleep(500); await shot("phone")
  await press("Add environment", "button")
  say(await reads(/Hub is added/) && with_(hubCode).join() === `${more.hub.url}/oauth/token`, "an official machine is added the same way")
}
