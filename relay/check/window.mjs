// All machines in one browser window: the web client that one machine serves takes in the others
// through its own `/pair?host=...` page. Needs official servers, whose client can do that.
// usage: node relay/check/window.mjs T3_RELAY T3 [FOLDER_FOR_PICTURES]
import path from "node:path";
import { approve, Browser, check, chrome, finish, link, online, relay, root, server, signIn, signInService, until } from "./stand.mjs";

const [program, t3, pictures] = process.argv.slice(2).map((p) => path.resolve(p));
const app = await signInService();
const [r, web] = await Promise.all([relay(program, app), chrome()]);
const me = new Browser("198.51.100.7");
await signIn(me, r);
const machines = await Promise.all(["alpha", "beta"].map(async (name) => {
  const s = await server(t3, path.join(root, name));
  const box = await link(program, r, path.join(root, `${name}-link`), { base: s.home, name, t3 });
  await approve(me, r, box.code);
  const origin = await online(box);
  return { name, origin, label: new URL(origin).hostname.split(".")[0] };
}));
const [alpha, beta] = machines;
await until(async () => (await me.open(`${r.origin}/`)).body.split("Online</span>").length === 3);

const tab = await web.tab();
await tab.go(`${r.origin}/signin`);
check("Chrome signs in to the dashboard", await tab.sees("alpha"), await tab.text());
const refused = tab.log.filter((l) => /Content Security Policy|violates/.test(l));
check("htmx runs within the strict policy", refused.length === 0 && (await tab.run("typeof htmx")) === "object", refused);
if (pictures) await tab.picture(path.join(pictures, "dashboard.png"));
await tab.run(`document.querySelector('form[action="/machines/${alpha.label}/open"] button').click()`);
check("one click opens alpha, signed in", await until(async () => (await tab.run("location.href").catch(() => "")).startsWith(`${alpha.origin}/`) && !(await tab.run("location.href")).includes("/pair"), 30000), await tab.run("location.href"));

const other = await me.open(`${r.origin}/machines/${beta.label}/open`, { form: {}, follow: false });
const token = new URL(other.headers.location).hash.slice(1);
await tab.go(`${alpha.origin}/pair?host=${encodeURIComponent(beta.origin)}&label=beta#${token}`);
check("alpha's client asks before it adds beta", await tab.sees("Add this backend?"), await tab.text());
await tab.click("Add backend");
check("beta is saved in this window", await tab.sees("Backend paired"), await tab.text());
await tab.click("Open app");
await tab.go(`${alpha.origin}/settings/connections`);
const both = await tab.sees(/2 machines/, 25000);
check("one window knows both machines", both, await tab.text());
const socketTo = (m) => tab.asked.some((u) => u.startsWith(m.origin));
check("it talks to beta directly", socketTo(beta));
if (pictures) await tab.picture(path.join(pictures, "window.png"));
const outside = [...new Set(tab.asked.map((u) => new URL(u)).filter((u) => /^(http|ws)/.test(u.protocol) && !u.hostname.endsWith("localhost")).map((u) => u.host))];
console.log(`     names outside this machine the client asked for (all blocked): ${outside.join(", ") || "none"}`);
await finish();
