// The working path once, from the first sign-in to a chat's socket, through a real `t3` server.
// usage: node relay/check/path.mjs T3_RELAY T3 [WEB_CLIENT_FOLDER]
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { approve, Browser, check, command, finish, freePort, link, online, onward, relay, request, root, signIn, signInService, start, until } from "./stand.mjs";

const [program, t3, client] = process.argv.slice(2).map((p) => path.resolve(p));
const app = await signInService();
const r = await relay(program, app);
const port = await freePort();
const base = path.join(root, "home");
fs.mkdirSync(base);
start(t3, ["serve", "--host", "127.0.0.1", "--port", String(port), "--base-dir", base, "--no-browser"], { T3CODE_HOME: base, BLOODCODE_HOME: base, ...(client && { T3CODE_CLIENT_DIR: client, BLOODCODE_CLIENT_DIR: client }) });
if (!(await until(() => fetch(`http://127.0.0.1:${port}/api/auth/session`).then(() => true, () => false), 30000))) throw new Error("the t3 server did not start");

const me = new Browser("198.51.100.7");
const first = await me.open(r.origin);
check("a stranger sees only the sign-in", first.status === 401 && first.body.includes("Login with Railway") && !first.body.includes("machines\""), first.body);
const home = await signIn(me, r);
check("the setup code makes the first person the owner", home.status === 200 && home.body.includes("Add your first machine"), home.body);
check("only the smallest scope is asked for", app.asked[0].get("scope") === "openid email");

const box = await link(program, r, path.join(root, "link"), { base, name: "Studio <Mac>", t3 });
const { seen, done } = await approve(me, r, box.code);
check("the dashboard shows what is being approved", seen.body.includes("Studio &lt;Mac&gt;") && seen.body.includes(box.child.said.match(/key is (\S+)\./)[1]), seen.body);
const origin = await online(box);
check("the machine gets its own address", /^http:\/\/studio-mac-[0-9a-z]{5}\.connect\.localhost/.test(origin ?? ""), box.child.said);
const listed = await until(async () => { const l = await me.open(`${r.origin}/`); return l.body.includes("Online</span>") && l; });
check("the list shows it online with its version", listed && /T3 Code \d/.test(listed.body), done.body);

const label = new URL(origin).hostname.split(".")[0];
const opened = await me.open(`${r.origin}/machines/${label}/open`, { form: {} });
const to = onward(opened);
check("Open leads to the machine with a one-time code, in no header", opened.status === 200 && to.startsWith(`${origin}/pair#token=`), opened);
check("nothing keeps that page", opened.headers["cache-control"] === "no-store");
const page = await me.open(to);
check("the machine's own web client answers there", page.status === 200, page.status);

const token = new URL(to).hash.replace("#token=", "");
const exchange = (subject) => request(r.port, {
  method: "POST", host: new URL(origin).host, path: "/oauth/token", headers: { "content-type": "application/x-www-form-urlencoded", "x-forwarded-for": "198.51.100.7" },
  body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:token-exchange", subject_token: subject, subject_token_type: "urn:t3:params:oauth:token-type:environment-bootstrap", requested_token_type: "urn:ietf:params:oauth:token-type:access_token", client_label: "check" }).toString(),
});
const granted = await exchange(token);
check("the code signs a client in through the relay", granted.status === 200, granted.body);
check("the code works once", (await exchange(token)).status !== 200);
const bearer = JSON.parse(granted.body).access_token;
const ticket = JSON.parse((await request(r.port, { method: "POST", host: new URL(origin).host, path: "/api/auth/websocket-ticket/rpc", headers: { authorization: `Bearer ${bearer}` }, body: "" })).body).ticket;
const socket = new WebSocket(`${origin.replace("http", "ws")}/ws?orchestrationProtocol=2&wsTicket=${encodeURIComponent(ticket)}`);
const heard = [];
socket.onmessage = (m) => heard.push(m.data);
await new Promise((ok, no) => { socket.onopen = ok; socket.onerror = () => no(new Error("the socket did not open")); });
socket.send(JSON.stringify({ _tag: "Request", id: "1", tag: "server.getConfig", payload: {}, headers: [] }));
check("a chat's socket works through the relay", await until(() => heard.join("").includes("\"requestId\":\"1\"")), heard);

const phone = await me.open(`${r.origin}/machines/${label}/phone`, { form: {} });
check("the phone page has an app link and a QR code", /href="t3code:\/\/pair\?pairingUrl=http%3A%2F%2F/.test(phone.body) && phone.body.includes("class=\"qr\""), phone.body);

const at = `${r.origin}/machines/${label}`;
const devices = await me.open(`${at}/devices`, { form: {} });
const row = devices.body.split("<li").find((x) => x.includes("<h2>Homeport, Chrome on Mac</h2>")) ?? "";
check("the dashboard lists who is signed in to the machine", row !== "", devices.body);
const id = row.match(/name="id" value="([^"]+)"/)?.[1];
const after = await me.open(`${at}/signout`, { form: { id } });
check("a device can be signed out", !after.body.includes("<h2>Homeport, Chrome on Mac</h2>") && after.body.includes("Signed in to"), after.body);
const still = await request(r.port, { method: "POST", host: new URL(origin).host, path: "/api/auth/websocket-ticket/rpc", headers: { authorization: `Bearer ${bearer}` }, body: "" });
check("its token is worthless then", still.status === 401, still.status);
check("and its open socket ends", await until(() => socket.readyState === WebSocket.CLOSED, 3000));
check("made-up devices are refused", (await me.open(`${at}/signout`, { form: { id: "--help" } })).body.includes("not signed in any more"));

const behind = (where, method = "GET") => new Promise((done) => {
  let out = "", over = false;
  const s = net.connect(port, "127.0.0.1", () => s.write(`${method} ${where} HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\nGET /api/auth/session HTTP/1.1\r\nHost: y\r\n\r\n`));
  s.on("data", (d) => (out += d)); s.on("error", () => {}); s.on("close", () => (over = true));
  setTimeout(() => { s.destroy(); done([method, where, out.split("HTTP/1.1 ").length - 1, over]); }, 900);
});
// The official one answers some of these as pages, so here every route counts only for ours.
const routes = process.env.OFFICIAL ? [["/ws"]] : [["/ws"], ["/mcp"], ["/mcp", "OPTIONS"], ["/"], ["/assets/none.js"], ["/api/orchestration/shell"], ["/api/auth/session"], ["/api/none"], ["/api/none", "OPTIONS"], ["/none", "HEAD"]];
const heardBehind = await Promise.all(routes.map((x) => behind(...x)));
check("the server itself reads nothing behind an upgrade it refused", heardBehind.every(([, , answers, over]) => answers === 1 && over), heardBehind);

const renamed = await me.open(`${at}/rename`, { form: { title: "Attic & co" }, headers: { "hx-request": "true" } });
check("a machine can be renamed and keeps its address", renamed.body.includes("Attic &amp; co") && renamed.body.includes(origin), renamed.body);

await command(program, box.home, ["approve", "on"]);
const waits = await me.open(`${at}/open`, { form: {} });
const [, number] = waits.body.match(/t3-relay allow (\d{4})</) ?? [], ticketOf = (p) => p.body.match(/name="ticket" value="([^"]+)"/)?.[1] ?? "";
check("with approval on, a new device waits", waits.status === 403 && number && ticketOf(waits), waits.body);
const stranger = await me.open(`${at}/open`, { form: {} });
check("not every number is right", (await command(program, box.home, ["allow"])).code === 1 && (await command(program, box.home, ["allow", "0000"])).code === 1);
check("before that, going on changes nothing", (await me.open(`${at}/open`, { form: { ticket: ticketOf(waits) } })).body.includes(`allow ${number}<`));
const pushy = new Browser("203.0.113.90");
await signIn(pushy, r);
const pushed = [];
for (let i = 0; i < 25; i += 1) pushed.push((await pushy.open(`${at}/open`, { form: {} })).status);
check("somebody's many devices take only a few places", pushed.filter((x) => x === 403).length === 5 && pushed.filter((x) => x === 429).length === 20, pushed);
const allowed = await command(program, box.home, ["allow", number]);
check("the machine says who waits", allowed.code === 0 && /Homeport, Chrome on Mac/.test(allowed.said), allowed.said);
check("another one with the same name does not get in on it", (await me.open(`${at}/open`, { form: {} })).status === 403 && (await me.open(`${at}/open`, { form: { ticket: ticketOf(stranger) } })).status === 403);
check("then it comes in once", onward(await me.open(`${at}/open`, { form: { ticket: ticketOf(waits) } })) !== "" && (await me.open(`${at}/open`, { form: { ticket: ticketOf(waits) } })).status === 403);

const gone = await me.open(`${at}/remove`, { form: { sure: "yes" } });
check("a removed machine is gone at once", gone.body.includes("Add your first machine") && (await until(() => box.child.exitCode === 1)) && (await request(r.port, { host: new URL(origin).host })).status === 421, box.child.said);
check("its connector says so and stops", box.child.said.includes("removed in the dashboard"), box.child.said);
await finish();
