// The trial without a domain of one's own: one machine at the platform's name, and the dashboard
// under a reserved path.
// usage: node relay/check/shared.mjs T3_RELAY
import path from "node:path";
import { Browser, check, finish, link, online, onward, relay, request, root, signIn, signInService, standInServer, start, until } from "./stand.mjs";

const program = path.resolve(process.argv[2]);
const app = await signInService();
const r = await relay(program, app, { shared: true });
const machine = r.origin;
const unsaid = start(program, ["serve"], { PORT: "1", RELAY_DATA: root, RAILWAY_PUBLIC_DOMAIN: "x.example.com", RELAY_SIGNIN_ID: "a", RELAY_SIGNIN_SECRET: "b", RELAY_SETUP_CODE: "c".repeat(20) });
check("one name for both needs a yes", await until(() => unsaid.exitCode === 2) && unsaid.said.includes("RELAY_SHARE_NAME"), unsaid.said);
const me = new Browser("198.51.100.7");
const dash = { ...r, origin: `${r.origin}/-relay/home` };
check("the first visit leads to the dashboard", (await me.open(`${machine}/`)).url === `${dash.origin}/`);
await signIn(me, dash);
const s = await standInServer(path.join(root, "box"));
const rival = await link(program, r, path.join(root, "link3"), { name: "rival" });
const box = await link(program, r, path.join(root, "link"), { base: s.home, name: "box", t3: s.t3 });
check("the machine says where its code belongs", box.child.said.includes(`${dash.origin}/link`), box.child.said);
// A form's origin has no path.
await me.open(`${dash.origin}/link`, { form: { code: box.code } });
await me.open(`${dash.origin}/link/answer`, { form: { code: box.code, answer: "yes" } });
check("the machine gets the name itself", (await online(box)) === machine, box.child.said);
const list = await until(async () => { const l = await me.open(`${dash.origin}/`); return l.body.includes("Online</span>") && l; });
const label = list.body.match(/machines\/(box-\w+)"/)[1];
check("Open works", onward(await me.open(`${dash.origin}/machines/${label}/open`, { form: {} })).startsWith(`${machine}/pair#token=`));
check("everything else reaches the machine", (await request(r.port, { host: r.domain, path: "/anything" })).body === "from the machine");
check("the reserved path never does", (await request(r.port, { host: r.domain, path: "/-relay/other" })).status === 404 && !s.asked.some((a) => a.url.startsWith("/-relay")));
await me.open(`${machine}/x`);
check("the machine does not see the dashboard's cookie", !/homeport/.test(s.asked.at(-1).headers.cookie ?? ""));
const late = await me.open(`${dash.origin}/link/answer`, { form: { code: rival.code, answer: "yes" } });
check("one that waited for its code at the same time gets no place", late.status === 409 && await until(() => rival.child.exitCode !== null) && (await request(r.port, { host: r.domain, path: "/anything" })).body === "from the machine", [late.status, rival.child.said]);
const two = await link(program, r, path.join(root, "link2"), { name: "two" }).catch((e) => e.message);
check("there is no room for a second machine", String(two).includes("takes no more machines"), two);
await finish();
