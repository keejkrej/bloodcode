// Enrolment without a person typing codes. Use temporary machine keys and an isolated relay.
import net from "node:net";
import path from "node:path";
import { Browser, check, finish, identity, nonce, relay, signIn, signInService, start, stop, transcript, until, word, wordOf, root } from "./stand.mjs";

const program = path.resolve(process.argv[2]);
const service = await signInService();
const machines = [identity(), identity(), identity(), identity()];
const allowed = machines.map(({ key }, i) => ({ key, name: "Test Box " + i }));
const env = { RELAY_MACHINES: JSON.stringify(allowed), RELAY_TEST_LINK: "" };
let hub = await relay(program, service, { env });
const browser = new Browser("198.51.100.20");
const welcome = await signIn(browser, hub);
check("the owner sees every provisioned machine before it first connects", welcome.status === 200 && allowed.every(({ name }) => welcome.body.includes(name)));

function attach(who) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(hub.origin.replace("http", "ws") + "/-relay/attach");
    const n = nonce();
    ws.binaryType = "arraybuffer";
    const timer = setTimeout(() => { ws.close(); reject(new Error("no verdict from the hub")); }, 8000);
    ws.onopen = () => ws.send(word({ Hello: { version: "3", key: who.key, nonce: n, wants: "Attach", name: "Peer", system: "Test" } }));
    ws.onmessage = ({ data }) => {
      const w = wordOf(Buffer.from(data));
      if (w?.Challenge) {
        const { key, nonce: challenge } = w.Challenge;
        ws.send(word({ Proof: { signature: who.sign("machine", transcript(who.key, n, key, challenge)) } }));
      } else if (w?.Welcome || w?.Refused || w?.Linking) {
        clearTimeout(timer);
        ws.close();
        resolve(w);
      }
    };
  });
}
const started = await Promise.all(machines.map(attach));
const origins = started.map((s) => s.Welcome?.origin);
check("each enrolled key gets a distinct address without a linking code", new Set(origins).size === allowed.length && origins.every((s) => /^http:\/\/m-[a-f0-9]{16}\.connect\.localhost:/.test(s)));
check("an unregistered key receives no code", (await attach(identity())).Refused?.why === "Unknown");
const first = new URL(origins[0]).hostname.split(".")[0];
await browser.open(hub.origin + "/machines/" + first + "/remove", { form: { sure: "yes" } });
await stop(hub.child);
// A failed replacement with a different owner and extra key cannot alter the serving state.
const occupied = net.createServer();
await new Promise((resolve) => occupied.listen(0, "127.0.0.1", resolve));
const candidate = identity();
const replacement = start(program, ["serve"], {
  RELAY_DOMAIN: hub.domain, PORT: String(occupied.address().port), RELAY_DATA: hub.data,
  RELAY_SIGNIN_URL: service.url, RELAY_SIGNIN_ID: service.id, RELAY_SIGNIN_SECRET: service.secret,
  RELAY_OWNER: "candidate", RELAY_SESSION_SECRET: nonce(), RELAY_MACHINES: JSON.stringify([{ name: "Candidate", key: candidate.key }]),
});
check("a replacement cannot listen on an occupied port", await until(() => replacement.exitCode !== null, 3000) && replacement.exitCode !== 0);
await stop(replacement);
await new Promise((resolve) => occupied.close(resolve));
hub = await relay(program, service, { data: hub.data, port: hub.port, env });
check("a failed bind did not rotate the owner or import a candidate key", (await browser.open(hub.origin + "/")).status === 200 &&
  (await attach(candidate)).Refused?.why === "Unknown");
check("removal survives restart with the same deployment variables", (await attach(machines[0])).Refused?.why === "Unknown");
check("the remaining addresses are stable", (await attach(machines[1])).Welcome?.origin === origins[1]);
for (const bad of [JSON.stringify([allowed[0], allowed[0]]), "null", JSON.stringify([{ name: "x", key: "short" }]), "[{}]", "x"]) {
  const child = start(program, ["serve"], { PORT: "0", RELAY_DATA: root, RELAY_DOMAIN: "connect.localhost", RELAY_KEY: nonce(), RELAY_SESSION_SECRET: nonce(), RELAY_MACHINES: bad });
  check("invalid machine settings prevent startup", await until(() => child.exitCode !== null, 1500) && child.exitCode === 2 && child.said.includes("RELAY_MACHINES"));
  await stop(child);
}
await finish();
