// Real relay, two authenticated machine peers and a native device. No account or provider access.
import path from "node:path";
import { Browser, check, Device, finish, identity, nonce, pause, relay, request, signIn, signInService, transcript, until, word, wordOf } from "./stand.mjs";
import { clientFrame, feed, signInDevice } from "./notifications.mjs";

const identities = [identity(), identity()];
const allowed = identities.map(({ key }, i) => ({ key, name: "Private Box " + i }));
const hub = await relay(path.resolve(process.argv[2]), await signInService(), { env: { RELAY_TEST_LINK: "", RELAY_MACHINES: JSON.stringify(allowed) } });
const browser = new Browser("198.51.100.70");
const phone = await signInDevice(new Device(hub, "Phone"), browser);
const other = await signInDevice(new Device(hub, "Desktop"), browser, "http://127.0.0.1:4141/back");
check("a feed needs an authenticated WebSocket upgrade", (await phone.ask("GET", "/feed")).status === 400 &&
  (await feed(phone, { token: "invalid" })).status === 401 && (await feed(other, { token: phone.token })).status === 400);
const proof = phone.proof("GET", phone.base + "/feed", { token: phone.token });
const live = await feed(phone, { proof });
const hello = await until(() => live.frames[0]);
check("a hello lists both machines before they first attach", live.status === 101 && hello?.t === "hello" &&
  Number.isSafeInteger(hello.seq) && hello.machines.length === 2 && hello.machines.every((m) => !m.online) && !hello.open.length);
check("a second upgrade cannot reuse the same proof", (await feed(phone, { proof })).status === 400);
live.socket.write(clientFrame(9, "test"));
check("the phone can check that the feed is alive", await until(() => live.pongs[0] === "test", 1500));

async function machine(index) {
  const who = identities[index], n = nonce();
  const ws = new WebSocket(hub.origin.replace("http", "ws") + "/-relay/attach");
  ws.binaryType = "arraybuffer";
  const peer = { ws, visits: 0, send: (body) => ws.send(word(body)) };
  ws.onopen = () => peer.send({ Hello: { version: "3", key: who.key, nonce: n, wants: "Attach", name: "untrusted", system: "Test" } });
  ws.onmessage = ({ data }) => {
    const bytes = Buffer.from(data);
    if (bytes[0] === 1) { // A request reached this machine. Respond with RESET_NO_SERVER.
      peer.visits++;
      ws.send(Buffer.concat([Buffer.from([5]), bytes.subarray(1, 5), Buffer.from([3])]));
      return;
    }
    const w = wordOf(bytes);
    if (w?.Challenge) peer.send({ Proof: { signature: who.sign("machine", transcript(who.key, n, w.Challenge.key, w.Challenge.nonce)) } });
    if (w?.Welcome) {
      peer.host = new URL(w.Welcome.origin).host;
      peer.id = peer.host.split(".")[0];
      peer.send({ Report: { server: "test", environment: "environment-" + index } });
    }
    if (w?.Ask?.task?.Pair) peer.send({ Answer: { number: w.Ask.number, value: nonce() } });
    if (w?.Ask?.task?.Forget) peer.pending = w.Ask.number;
  };
  ws.onclose = () => { peer.closed = true; };
  if (!await until(() => peer.id)) throw new Error("machine was not welcomed");
  return peer;
}
const recent = (client) => client.frames.filter((f) => f.t === "hello").at(-1);
const [a, b] = await Promise.all([machine(0), machine(1)]);
check("both attach on one feed", await until(() => recent(live).machines.every((m) => m.online && m.environmentId)));
const notice = (what, thread = "thread:sample") => ({ what, thread, at: Date.now() });
a.send({ Events: { open: ["thread:sample"], news: [notice("asks")] } });
const first = await until(() => live.frames.find((f) => f.t === "thread"));
check("the relay adds the authenticated machine ID and only the documented fields", first?.machine === a.id && first.what === "asks" &&
  first.seq === hello.seq + 1 && Object.keys(first).sort().join() === "at,machine,seq,t,thread,what");
check("the snapshot is scoped even when IDs coincide", await until(() => recent(live).open[0]?.machine === a.id));
const cursor = first.seq;
live.socket.destroy();
b.send({ Events: { open: ["thread:sample"], news: [notice("asks")] } });
a.send({ Events: { open: [], news: [notice("clear"), notice("done"), notice("failed", "thread:other")] } });
await pause(100);
const next = await feed(phone, { after: cursor });
const missed = () => next.frames.filter((f) => f.t === "thread");
check("resume replays only the missed transitions in order", await until(() => missed().length === 4) &&
  next.frames[0].seq === cursor && missed().every((n, k) => n.seq === cursor + k + 1) &&
  missed().find((n) => n.what === "asks").machine === b.id && missed().find((n) => n.what === "done").machine === a.id);
check("a fresh snapshot follows the replay", await until(() => recent(next)?.seq === cursor + 4 &&
  recent(next).open.length === 1 && recent(next).open[0].machine === b.id));
const observer = await feed(other, { after: cursor - 999 });
check("an out-of-window cursor receives a snapshot without stale transitions", await until(() => observer.frames[0]) &&
  observer.frames.length === 1 && recent(observer).seq === cursor + 4);
a.send({ Events: { open: ["thread:one"], news: [notice("done"), notice("bad-kind")] } });
check("one invalid field rejects the whole batch and disconnects its sender",
  await until(() => a.closed && recent(next).machines.some((m) => m.id === a.id && !m.online)) && missed().length === 4);
const tooMany = await machine(0);
tooMany.send({ Events: { open: Array(129).fill("a"), news: [] } });
check("an oversized snapshot is rejected", await until(() => tooMany.closed, 3000));
const x = await feed(phone);
const y = await feed(phone);
check("only two connections are kept per device", await until(() => next.closed, 1500) && !x.closed && !y.closed);
x.socket.write(clientFrame(1, "message"));
check("a phone cannot publish to the read-only feed", await until(() => x.closed, 1500));
const door = await phone.ask("POST", "/machines/" + b.id + "/connect");
if (door.status !== 200) throw new Error("the peer did not receive a grant");
b.ws.close();
await until(() => b.closed);
check("signing out closes this feed and leaves the other device watching", (await phone.ask("POST", "/sign-out")).status === 204 &&
  await until(() => y.closed, 1500) && !observer.closed && (await feed(phone)).status === 401);
const back = await machine(1);
if (!await until(() => back.pending)) throw new Error("the relay did not send the pending revocation");
const held = request(hub.port, { host: back.host, headers: { accept: "text/html" } });
await pause(150);
check("pending revocation holds traffic on the reconnecting tunnel", !back.visits &&
  (await other.ask("POST", "/machines/" + back.id + "/connect")).status === 409);
back.send({ Answer: { number: back.pending, value: "" } });
const page = await held;
check("only a confirmed revocation releases the request, without a machine name on the public page",
  back.visits === 1 && page.status === 503 && !page.body.includes("Private Box"));
// A replay that skips a removed machine must not advance in non-consecutive steps.
// Check both a missing final record and a gap in the middle, then a valid later suffix.
const retired = await machine(0);
const before = recent(observer).seq;
back.send({ Events: { open: [], news: [notice("done", "thread:kept")] } });
if (!await until(() => recent(observer).seq === before + 1)) throw new Error("no event from the retained machine");
retired.send({ Events: { open: [], news: [notice("failed", "thread:removed")] } });
if (!await until(() => recent(observer).seq === before + 2)) throw new Error("no event from the removed machine");
await signIn(browser, hub);
await browser.open(hub.origin + "/machines/" + retired.id + "/remove", { form: { sure: "yes" } });
if (!await until(() => retired.closed && recent(observer).machines.length === 1)) throw new Error("retired machine still listed");
const reset = await feed(other, { after: before });
check("a missing final record resets a reconnect directly to the current snapshot", await until(() => reset.frames[0]) &&
  reset.frames[0].t === "hello" && reset.frames[0].seq === before + 2 && reset.frames.length === 1 && recent(reset).machines[0].id === back.id);
back.send({ Events: { open: ["thread:new"], news: [notice("asks", "thread:new")] } });
check("live updates after a reset start at the very next sequence", await until(() => recent(reset).seq === before + 3) &&
  reset.frames[1].t === "thread" && reset.frames[1].seq === before + 3 && reset.frames[1].thread === "thread:new");
reset.socket.destroy();
const middle = await feed(other, { after: before });
check("a gap inside the replay also discards its partial history", await until(() => middle.frames[0]) &&
  middle.frames[0].t === "hello" && middle.frames[0].seq === before + 3 && middle.frames.length === 1 && recent(middle).open[0].thread === "thread:new");
middle.socket.destroy();
const suffix = await feed(other, { after: before + 2 });
check("a cursor after removal can still replay a complete suffix", await until(() => suffix.frames.length === 3) &&
  suffix.frames[0].seq === before + 2 && suffix.frames[1].t === "thread" && suffix.frames[1].seq === before + 3 && suffix.frames[2].seq === before + 3);
suffix.socket.destroy();
observer.socket.write(clientFrame(8));
check("the device can close cleanly", await until(() => observer.closed, 1500));
await finish();
