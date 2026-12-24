// Our app on a device: signed in through the browser with one press, it lists the machines, hears
// of changes, and gets into each without another press. What strangers, other keys, used proofs and
// signed-out devices get instead. The relay's owner is an account named before anybody came.
// usage: node relay/check/app.mjs T3_RELAY
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { approve, Browser, check, Device, finish, link, online, pause, press, relay, request, root, signInService, standInServer, start, stop, until } from "./stand.mjs";

const program = path.resolve(process.argv[2]);
const service = await signInService();
const KEY = crypto.randomBytes(32).toString("hex");
const env = { RELAY_SETUP_CODE: "", RELAY_OWNER: "Someone@Example.com", RELAY_KEY: KEY };
let r = await relay(program, service, { env });
const code = (to) => new URL(to).searchParams;

// ---- who owns it ----
const refuses = async (more) => { const c = start(program, ["serve"], { PORT: "1", RELAY_DOMAIN: "connect.example.com", RELAY_DATA: root, ...more }); await until(() => c.exitCode !== null); return c.exitCode === 2 && c.said; };
const [half, lonely] = await Promise.all([refuses({ RELAY_KEY: KEY, RELAY_SIGNIN_ID: "x" }), refuses({ RELAY_KEY: KEY, RELAY_OWNER: "a@example.com" })]);
check("half a sign-in app is refused, and an owner without one", half && half.includes("belong together") && lonely && lonely.includes("RELAY_OWNER"), [half, lonely]);
const stranger = new Browser("203.0.113.5");
const front = await stranger.open(`${r.origin}/`);
check("the first thing to see is Login with Railway, and the key is folded away", front.status === 401 && front.body.indexOf("Login with Railway") < front.body.indexOf("<details>") && front.body.indexOf("<details>") < front.body.indexOf('name="key"') && !front.body.includes("Setup code"), front.body);
service.person = "person-2"; service.email = "else@example.com";
const no = await stranger.open(`${r.origin}/signin`);
check("somebody else's account gets one plain page, even before the owner came", no.status === 403 && no.body.includes("belongs to someone else") && !stranger.jar.get(r.domain)?.get("__Host-homeport"), no.body);
const late = new Device(r, "Their phone");
const theirs = await press(stranger, await stranger.open(late.opens()), r);
check("nor does their app get anything", !theirs.to && theirs.page.status === 403 && theirs.page.body.includes("belongs to someone else"), theirs.page.body);

// ---- the app signs in, with the first sign-in of all ----
service.person = "person-1"; service.email = "someone@example.com";
const me = new Browser("198.51.100.7");
const desk = new Device(r, "My <desk>");
check("the app can tell that this is a relay", (await desk.ask("GET", "/about", { bare: true })).json?.relay === 1);
const page = await me.open(desk.opens());
check("the page names the device and has one button to go on", page.status === 200 && page.body.includes("Sign in on My &lt;desk&gt;") && page.body.match(/class="strong"/g).length === 1 && page.body.includes("Login with Railway"), page.body);
const into = await press(me, page, r);
const got = into.to && code(into.to);
check("one press at the relay leads through Railway back to the app", into.to?.startsWith("http://127.0.0.1:41999/back?") && got.get("state") === desk.state && got.get("code")?.length === 64 && !JSON.stringify(into.page.headers).includes(got.get("code")), into.page.body);
check("the browser itself is not signed in by that", !me.jar.get(r.domain)?.get("__Host-homeport"));
const wrong = await Promise.all([
  desk.enter(got.get("code"), { code_verifier: "x".repeat(43) }), desk.enter(got.get("code"), { redirect_uri: "http://127.0.0.1:42000/back" }), desk.enter("0".repeat(64)),
  Object.assign(new Device(r, "x"), { verifier: desk.verifier, back: desk.back }).enter(got.get("code")),
]);
check("the code is worth nothing without the verifier, the address and the key", wrong.every((w) => w.status === 400 && !w.json?.access_token) && wrong[3].json.reason === "key_mismatch", wrong.map((w) => w.body));
const first = await desk.enter(got.get("code"));
desk.token = first.json?.access_token;
check("with them it gives a token for an hour", first.status === 200 && first.json.token_type === "DPoP" && first.json.expires_in === 3600 && first.headers["cache-control"] === "no-store", first.body);
check("and only once", (await desk.enter(got.get("code"))).json?.error === "invalid_grant");

// ---- what a page may ask ----
const bad = await Promise.all([{ redirect_uri: "http://127.0.0.1:41999/other" }, { redirect_uri: "http://127.0.0.1:041999/back" }, { redirect_uri: "https://evil.example.com/back" }, { redirect_uri: "bloodcode://signin.evil" }, { redirect_uri: "http://127.0.0.1:80@evil.example.com/back" }, { code_challenge_method: "plain" }, { code_challenge: "short" }, { dpop_jkt: "" }, { client_id: "other" }, { state: "" }].map((m) => me.open(desk.opens(undefined, m))));
check("an address, key or method that does not fit gets a page and no way on", bad.every((b) => b.status === 400 && !b.body.includes("onward") && !b.body.includes("evil")), bad.map((b) => b.status));
const pressed = await me.open(`${r.origin}/-relay/app/authorize`, { form: Object.fromEntries(new URL(desk.opens()).searchParams), from: "https://evil.example.com" });
check("another page cannot press the button", pressed.status === 403 && !pressed.body.includes("onward"), pressed.body);
const halt = await press(me, await me.open(desk.opens()), r, { answer: "no" });
check("Not now tells the app", code(halt.to).get("error") === "access_denied" && code(halt.to).get("state") === desk.state, halt.to);
const phone = new Device(r, "Phone", "198.51.100.51");
const tapped = await press(me, await me.open(phone.opens("bloodcode://signin")), r);
phone.token = (await phone.enter(code(tapped.to).get("code"))).json?.access_token;
check("a phone app is called back by its own scheme", tapped.to.startsWith("bloodcode://signin?") && phone.token, tapped.to);

// ---- machines ----
const s = await standInServer(path.join(root, "box"));
const signedIn = path.join(s.home, "sessions");
fs.writeFileSync(signedIn, "");
// The stand-in keeps the labels that it made codes for, as the server keeps its sessions.
fs.writeFileSync(s.t3, `#!/bin/sh
case "$*" in
*"pairing create"*) while [ $# -gt 1 ]; do [ "$1" = --label ] && echo "$2" >> '${signedIn}'; shift; done; echo '{"credential":"CODE'$$'"}';;
*"session list"*) n=0; printf '['; while read -r l; do n=$((n+1)); [ $n -gt 1 ] && printf ','; printf '{"sessionId":"s%s","client":{"label":"%s"}}' $n "$l"; done < '${signedIn}'; echo ']';;
*"session revoke"*) echo "$*" >> '${s.home}/revoked'; echo '{}';;
esac
`, { mode: 0o755 });
const boss = new Browser("198.51.100.8");
await boss.open(`${r.origin}/signin`);
const box = await link(program, r, path.join(root, "link"), { base: s.home, name: "Box", t3: s.t3 });
const empty = await desk.ask("GET", "/machines");
check("the list says whose it is", empty.status === 200 && empty.json.account.email === "someone@example.com" && empty.json.machines.length === 0 && empty.headers["x-relay"] === "ok", empty.body);
const news = desk.ask("GET", `/machines?after=${empty.json.revision}`);
check("without news the list waits", (await Promise.race([news.then(() => "came"), pause(1200)])) !== "came");
const since = Date.now();
await approve(boss, r, box.code);
let list = (await news).json;
check("and comes at once with some", list.machines.length === 1 && Date.now() - since < 1500, [list, Date.now() - since]);
await online(box);
list = await until(async () => { const l = (await desk.ask("GET", "/machines")).json; return l.machines[0].online && l; });
const m = list.machines[0];
check("a machine has its number, name, address and state", m.environmentId === s.id && m.name === "Box" && m.url === r.origin.replace("//", `//${m.id}.`) && m.online === true, m);
const door = await desk.ask("POST", `/machines/${m.id}/connect`);
check("one call opens it, without a press", door.status === 200 && /^CODE\d+$/.test(door.json.code) && door.json.url === m.url && door.json.environmentId === s.id && Date.parse(door.json.expiresAt) > Date.now() + 50000, door.body);
check("the session there carries the device's name", fs.readFileSync(signedIn, "utf8").startsWith("My <desk> #"), fs.readFileSync(signedIn, "utf8"));
check("a machine that is not there is told apart", (await desk.ask("POST", "/machines/none/connect")).json.error === "unknown");
await phone.ask("POST", `/machines/${m.id}/connect`);
s.paths["/fake"] = (req, res) => { res.writeHead(200, { "x-relay": "ok" }); res.end("x"); };
const passed = await request(r.port, { host: `${m.id}.${r.domain}`, path: "/fake" });
check("a machine cannot speak for the relay", passed.status === 200 && passed.headers["x-relay"] === undefined, passed.headers);
await stop(box.child);
await until(async () => !(await desk.ask("GET", "/machines")).json.machines[0].online);
check("one that is off says so, and keeps its number", (await desk.ask("GET", "/machines")).json.machines[0].environmentId === s.id && (await desk.ask("POST", `/machines/${m.id}/connect`)).status === 409);
const gone = await until(async () => { const a = await request(r.port, { host: `${m.id}.${r.domain}`, path: "/api/x" }); return a.status === 503 && a; });
check("and its address tells programs why", gone?.headers["x-relay"] === "offline", gone?.headers);
check("as does a name that nobody has", (await request(r.port, { host: `none.${r.domain}` })).headers["x-relay"] === "unknown");

// ---- proofs ----
const where = `${r.origin}/-relay/app/machines`;
const once = desk.proof("GET", where, { token: desk.token });
const twice = [await desk.ask("GET", "/machines", { proof: once }), await desk.ask("GET", "/machines", { proof: once })];
check("a proof counts once", twice[0].status === 200 && twice[1].status === 400 && twice[1].json.reason === "replay", twice.map((t) => t.body));
const thief = new Device(r, "Thief", "203.0.113.9");
const [stolen, unbound, elsewhere, none] = await Promise.all([thief.ask("GET", "/machines", { token: desk.token }), desk.ask("GET", "/machines", { proof: desk.proof("GET", where) }), desk.ask("GET", "/machines", { proof: desk.proof("POST", where, { token: desk.token }) }), request(r.port, { host: r.domain, path: "/-relay/app/machines", headers: { authorization: `Bearer ${desk.token}` } })]);
check("a stolen token is worth nothing", stolen.json.reason === "key_mismatch" && unbound.json.reason === "token_mismatch" && elsewhere.json.reason === "request_mismatch" && none.status === 401, [stolen.body, unbound.body, elsewhere.body, none.body]);
desk.late = -900;
const slow = await desk.ask("GET", "/machines");
check("a device with a wrong clock learns the time", slow.json.reason === "time_window" && Math.abs(slow.json.now - Date.now() / 1000) < 5, slow.body);
desk.late = 0;
const [id, ends, seal] = desk.token.split(".");
const old = Math.floor(Date.now() / 1000) - 10;
const forged = await Promise.all([`${id}.${Number(ends) + 9999}.${seal}`, `${id}.${old}.${seal}`, `${"0".repeat(32)}.${ends}.${seal}`, "x", ""].map((t) => desk.ask("GET", "/machines", { token: t })));
check("a made-up token is no token", forged.every((f) => f.status === 401 && f.json.error === "signed_out"), forged.map((f) => f.body));

// ---- renewing ----
const again = await desk.renew();
check("a token renews itself, and both count until their end", again.status === 200 && again.json.access_token !== undefined && (await desk.ask("GET", "/machines")).status === 200 && (await desk.ask("GET", "/machines", { token: again.json.access_token })).status === 200, again.body);
check("an answer that got lost does no harm: the same token renews again", (await desk.renew()).status === 200 && (await thief.renew(desk.token)).json.reason === "key_mismatch");
await stop(r.child);
r = await relay(program, service, { port: r.port, data: r.data, env });
check("a restart of the relay signs nobody out", (await desk.ask("GET", "/machines")).status === 200 && (await phone.renew()).status === 200);

// ---- signing out ----
await boss.open(`${r.origin}/signin`);
const shown = (await boss.open(`${r.origin}/devices`)).body;
check("the dashboard lists both devices and the browser", shown.includes("My &lt;desk&gt;") && shown.includes("<h2>Phone</h2>") && shown.includes("This browser") && !shown.includes("<desk>"), shown);
const revoked = () => (fs.existsSync(`${s.home}/revoked`) ? fs.readFileSync(`${s.home}/revoked`, "utf8").trim().split("\n") : []);
const hanging = phone.ask("GET", `/machines?after=${(await phone.ask("GET", "/machines")).json.revision}`);
await pause(200);
const phoneId = shown.match(/<h2>Phone<\/h2>[\s\S]*?name="id" value="([^"]+)"/)[1];
await boss.open(`${r.origin}/devices/signout`, { form: { id: phoneId } });
const told = await hanging;
check("signed out in the dashboard, the phone hears it at once", told.status === 401 && told.json.error === "signed_out" && (await phone.renew()).json.error === "signed_out", told.body);
check("the machine is off, so nothing ended there yet", revoked().length === 0);
const back = start(program, ["run", "--home", path.join(root, "link")]);
await online({ child: back });
await until(() => revoked().length > 0);
check("when it returns, exactly the phone's session there ends", revoked().length === 1 && / revoke s2( |$)/.test(revoked()[0]), revoked());
const left = await desk.ask("POST", "/sign-out");
check("the app signs itself out, here and at the machine", left.status === 204 && (await desk.ask("GET", "/machines")).json.error === "signed_out" && (await until(() => revoked().length === 2)) && / revoke s1( |$)/.test(revoked()[1]), [left.status, revoked()]);

// ---- the emergency key ----
const spare = new Device(r, "Spare");
const calm = new Browser("198.51.100.60");
const typed = await press(calm, await calm.open(spare.opens()), r, { key: `${KEY}x` });
check("a wrong key stays on the page", !typed.to && typed.page.status === 403 && typed.page.body.includes("not the key") && !typed.page.body.includes(KEY), typed.page.body);
const byKey = await press(calm, await calm.open(spare.opens()), r, { key: KEY });
spare.token = (await spare.enter(code(byKey.to).get("code"))).json?.access_token;
check("the key lets the app in when Railway does not work", (await spare.ask("GET", "/machines")).status === 200);
await boss.open(`${r.origin}/signout/everywhere`, { form: {} });
check("sign out everywhere ends apps too", (await spare.ask("GET", "/machines")).json.error === "signed_out");
service.email = "someone@example.com"; service.person = "person-3";
const taken = await new Browser("203.0.113.70").open(`${r.origin}/signin`);
check("the address alone is not enough once the owner is known", taken.status === 403 && taken.body.includes("belongs to someone else"), taken.body);
service.person = "person-1"; service.email = "new@example.com";
const moved = new Browser("198.51.100.61");
await moved.open(`${r.origin}/signin`);
check("and the owner may change theirs", (await moved.open(`${r.origin}/`)).status === 200);

// ---- floods ----
const began = Date.now();
const flood = (await Promise.all(Array.from({ length: 200 }, (_, n) => request(r.port, { method: "POST", host: r.domain, path: "/-relay/app/token", headers: { "content-type": "application/x-www-form-urlencoded", "x-forwarded-for": "203.0.113.80", dpop: "x.y.z" }, body: `grant_type=authorization_code&code=${n}` })))).map((f) => f.status);
check("one address cannot go on guessing codes", flood.filter((f) => f === 400).length <= 120 && flood.includes(429) && Date.now() - began < 5000, [flood.length, Date.now() - began]);
await finish();
