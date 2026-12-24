// Signing in with the secret key: what it opens, what guesses, other pages and old sessions get,
// and that the key is found nowhere.
// usage: node relay/check/key.mjs T3_RELAY
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { approve, Browser, check, finish, link, online, onward, pause, relay, request, root, SETUP, signIn, signInService, standInServer, start, stop, until } from "./stand.mjs";

const program = path.resolve(process.argv[2]);
const app = await signInService();
const KEY = crypto.randomBytes(32).toString("hex"), KEY2 = crypto.randomBytes(32).toString("hex");
const typed = `guess-${crypto.randomBytes(8).toString("hex")}`;
const said = [];

// ---- settings ----
const refuses = async (env) => { const c = start(program, ["serve"], { PORT: "1", RELAY_DOMAIN: "connect.example.com", RELAY_DATA: root, ...env }); await until(() => c.exitCode !== null); said.push(c.said); return c; };
const [short, both, setup, none, shared] = await Promise.all([refuses({ RELAY_KEY: KEY.slice(0, 31) }), refuses({ RELAY_KEY: KEY, RELAY_SIGNIN_ID: "x", RELAY_SIGNIN_SECRET: "y" }), refuses({ RELAY_KEY: KEY, RELAY_SETUP_CODE: SETUP }), refuses({}), refuses({ RELAY_KEY: KEY, RELAY_DOMAIN: "", RAILWAY_PUBLIC_DOMAIN: "x.up.example.com" })]);
check("a short key is refused, without showing it", short.exitCode === 2 && short.said.includes("at least 32") && !short.said.includes(KEY.slice(0, 31)), short.said);
check("two ways in at once are refused", both.exitCode === 2 && both.said.includes("one way in") && setup.exitCode === 2 && setup.said.includes("one way in"), [both.said, setup.said]);
check("no way in is refused", none.exitCode === 2 && none.said.includes("RELAY_KEY"), none.said);

check("a key and one shared name need a second word", shared.exitCode === 2 && shared.said.includes("RELAY_SHARE_NAME"), shared.said);

// ---- signing in ----
let r = await relay(program, app, { key: KEY });
const relays = [r];
const enter = (b, key, at = r.origin, more = {}) => b.open(`${at}/signin`, { form: { key }, follow: false, ...more });
const sessionOf = (b) => b.jar.get(new URL(r.origin).host)?.get("__Host-homeport");
const me = new Browser("198.51.100.7");
const front = await me.open(`${r.origin}/`);
check("the page has one password field and names no account service", front.status === 401 && front.body.match(/<input/g).length === 1 && /name="key" type="password" autocomplete="current-password"/.test(front.body) && !front.body.includes("Railway</a>"), front.body);
const wrong = await enter(new Browser("203.0.113.1"), typed);
check("a wrong key gets nothing and is not repeated", wrong.status === 403 && !wrong.headers["set-cookie"] && !wrong.body.includes(typed), wrong);
const almost = await Promise.all([KEY.slice(0, 63), `${KEY}0`, KEY.toUpperCase(), ""].map((k, n) => enter(new Browser(`203.0.113.${n + 2}`), k)));
check("nor does almost the right one", almost.every((a) => a.status === 403), almost.map((a) => a.status));
const inAddress = [await new Browser("203.0.113.9").open(`${r.origin}/signin?key=${KEY}`, { follow: false }), await request(r.port, { method: "POST", host: r.domain, path: `/signin?key=${KEY}`, headers: { origin: r.origin, "content-type": "application/x-www-form-urlencoded" }, body: "" })];
check("a key in an address does not count", inAddress[0].headers.location === "/" && !inAddress[0].headers["set-cookie"] && inAddress[1].status === 403, inAddress.map((a) => [a.status, a.headers]));
const foreign = await Promise.all(["null", "https://example.com", `http://box-abcde.${r.domain}`].map((from) => enter(new Browser("203.0.113.10"), KEY, r.origin, { from })));
const nameless = await request(r.port, { method: "POST", host: r.domain, path: "/signin", headers: { "content-type": "application/x-www-form-urlencoded" }, body: `key=${KEY}` });
check("only the dashboard's own page may send it", [...foreign, nameless].every((a) => a.status === 403 && !a.headers["set-cookie"]), foreign.map((a) => a.status));
check("the account's ways in are closed", (await me.open(`${r.origin}/signin/callback?code=x&state=y`)).status === 404 && (await me.open(`${r.origin}/setup`, { form: { code: SETUP } })).status === 401);
const planted = "a".repeat(64);
me.jar.set(new URL(r.origin).host, new Map([["__Host-homeport", planted]]));
const right = await enter(me, KEY);
const cookies = right.headers["set-cookie"] ?? [];
check("the right key opens the dashboard", right.status === 303 && (await me.open(`${r.origin}/`)).body.includes("Add your first machine"), right);
check("with a fresh cookie that scripts and other names never get", sessionOf(me) !== planted && sessionOf(me)?.length === 64 && cookies.every((c) => c.startsWith("__Host-") && c.includes("HttpOnly") && c.includes("Secure") && c.includes("SameSite=Lax")) && !JSON.stringify(right.headers).includes(KEY), cookies);
const second = new Browser("198.51.100.8");
await enter(second, KEY);
check("every sign-in has its own", sessionOf(second) && sessionOf(second) !== sessionOf(me));

// ---- a machine behind it ----
const s = await standInServer(path.join(root, "box"));
const box = await link(program, r, path.join(root, "link"), { base: s.home, name: "box", t3: s.t3 });
await approve(me, r, box.code);
await online(box);
const label = (await until(async () => { const l = await me.open(`${r.origin}/`); return l.body.includes("Online</span>") && l; })).body.match(/machines\/(box-\w+)"/)[1];
check("machines are linked and opened as before", onward(await me.open(`${r.origin}/machines/${label}/open`, { form: {} })).includes("/pair#token="));
await request(r.port, { host: `${label}.${r.domain}`, path: "/c", headers: { cookie: me.cookies(r.domain) } });
check("a machine sees none of the relay's cookies", s.asked.at(-1).headers.cookie === undefined, s.asked.at(-1).headers);

// ---- guessing ----
const one = [];
for (let i = 0; i < 6; i += 1) one.push(...await Promise.all(Array.from({ length: 8 }, () => enter(new Browser("203.0.113.66"), typed))));
check("one address is stopped after a while", one.at(-1).status === 429 && (await me.open(`${r.origin}/`)).status === 200, one.map((a) => a.status));
const many = [];
for (let i = 0; i < 5; i += 1) many.push(...await Promise.all(Array.from({ length: 20 }, (_, k) => enter(new Browser(`192.0.2.${i * 20 + k + 1}`), typed))));
check("many addresses together are slowed down", many.filter((a) => a.status === 403).length <= 40 && many.at(-1).status === 429, many.map((a) => a.status));
await me.open(`${r.origin}/signout`, { form: {} });
check("the owner's browser still gets in at once", (await enter(me, KEY)).status === 303);
const fresh = new Browser("198.51.100.77"), from = Date.now();
await until(async () => (await enter(fresh, KEY)).status === 303 || (await pause(500), false), 15000);
check("a new browser gets in some seconds after the flood", sessionOf(fresh) && Date.now() - from < 12000, Date.now() - from);
const activity = (await me.open(`${r.origin}/activity`)).body;
check("the activity list tells of wrong keys, briefly and without them", activity.match(/wrong key/g).length === 1 && activity.includes("A wrong key was tried from 203.0.113.1") && !activity.includes(typed) && !activity.includes(KEY), activity);

// ---- the key changes, and the way in ----
const sneak = new Browser("198.51.100.10");
await enter(sneak, KEY);
const stolen = async () => [(await sneak.open(`${r.origin}/`)).status, (await sneak.open(`${r.origin}/machines/${label}/open`, { form: {} })).status];
check("a stolen session works until", (await stolen()).join() === "200,200");
await me.open(`${r.origin}/signout/everywhere`, { form: {} });
check("the owner signs out everywhere", (await stolen()).join() === "401,401" && (await me.open(`${r.origin}/`)).status === 401);
const again = async (more) => { await stop(r.child); said.push(r.child.said); r = await relay(program, app, { port: r.port, data: r.data, ...more }); relays.push(r); };
await again({ key: KEY });
check("which outlives a restart", (await stolen()).join() === "401,401");
await enter(me, KEY); await enter(second, KEY);
await again({ key: KEY });
check("the same key keeps sessions over a restart", (await me.open(`${r.origin}/`)).status === 200);
await again({ key: KEY2 });
check("another key ends them all", (await me.open(`${r.origin}/`)).status === 401 && (await second.open(`${r.origin}/`)).status === 401);
check("the old key is worthless and the new one works", (await enter(second, KEY)).status === 403 && (await enter(me, KEY2)).status === 303);
check("machines stay linked", await until(async () => (await me.open(`${r.origin}/`)).body.includes("Online</span>")));
await again({});
check("an account does not inherit the key's sessions", (await me.open(`${r.origin}/`)).status === 401);
check("nor the relay: it takes the setup code", (await me.open(`${r.origin}/signin`)).body.includes("Setup code"));
await signIn(me, r);
check("with it the account owns the relay", (await me.open(`${r.origin}/`)).status === 200 && (await me.open(`${r.origin}/signin`, { form: { key: KEY2 } })).status !== 303);
await again({ key: KEY2 });
check("back to the key, the account's session is over", (await me.open(`${r.origin}/`)).status === 401);
await again({});
check("and the account must prove itself again", (await second.open(`${r.origin}/signin`)).body.includes("Setup code"));

// ---- one shared name ----
const t = await relay(program, app, { shared: true, key: KEY });
const home = `${t.origin}/-relay/home`;
const her = new Browser("198.51.100.9");
check("with one shared name the first visit asks for the key", (await her.open(`${t.origin}/`)).body.includes(`action="/-relay/home/signin"`));
const into = await enter(her, KEY, home);
check("and the key leads to the dashboard", into.headers.location === "/-relay/home/" && (await her.open(`${home}/`)).status === 200, into.headers);
check("a shared name takes no service worker, which could read the key", (await request(t.port, { host: t.domain, path: "/sw.js", headers: { "service-worker": "script" } })).status === 403);
const only = await link(program, t, path.join(root, "link2"), { base: s.home, name: "box", t3: s.t3 });
await approve(her, { ...t, origin: home }, only.code);
check("the one machine gets the name", (await online(only)) === t.origin, only.child.said);
const name = (await until(async () => { const l = await her.open(`${home}/`); return l.body.includes("Online</span>") && l; })).body.match(/machines\/(box-\w+)"/)[1];
check("and opens", onward(await her.open(`${home}/machines/${name}/open`, { form: {} })).startsWith(`${t.origin}/pair#token=`));
await her.open(`${t.origin}/x`);
check("without seeing the relay's cookies", s.asked.at(-1).headers.cookie === undefined, s.asked.at(-1).headers);
await request(t.port, { method: "POST", host: t.domain, path: "/signin", headers: { origin: t.origin }, body: "x=1" });
check("a machine's own /signin is its own", s.asked.at(-1).url === "/signin" && s.asked.at(-1).bytes === 3);

// ---- the key is nowhere ----
said.push(r.child.said, t.child.said, box.child.said, only.child.said);
const files = [r.data, t.data].flatMap((d) => fs.readdirSync(d).map((f) => fs.readFileSync(path.join(d, f), "latin1"))).join("\n");
const hashes = [KEY, KEY2].map((k) => crypto.createHash("sha256").update(k).digest("hex"));
check("no log has the key or a guess", [KEY, KEY2, typed].every((k) => !said.join("\n").includes(k)));
check("no file has the key, a guess or a plain hash of it", [KEY, KEY2, typed, ...hashes].every((k) => !files.includes(k)));
await finish();
