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
check("htmx runs within the strict policy", (await until(async () => (await tab.run("typeof htmx")) === "object")) && refused.length === 0, refused);
if (pictures) await tab.picture(path.join(pictures, "dashboard.png"));
await tab.run(`document.querySelector('form[action="/machines/${alpha.label}/open"] button').click()`);
check("one click opens alpha, signed in", await until(async () => (await tab.run("location.href").catch(() => "")).startsWith(`${alpha.origin}/`) && !(await tab.run("location.href")).includes("/pair"), 30000), await tab.run("location.href"));

await tab.go(`${r.origin}/window`);
await tab.sees("All machines in one window");
// htmx replaces the main part here, without a new page.
await tab.run(`document.querySelector('input[value="${alpha.label}"]').click(); document.title = ""; window.same = true; [...document.querySelectorAll("button")].find((b) => b.innerText === "Use this one").click()`);
check("the window's page names the machine that holds the keys", await tab.sees("whoever controls alpha can use them all"), await tab.text());
check("choosing it needed no new page", await tab.run("window.same"));
if (pictures) await tab.picture(path.join(pictures, "window-setup.png"));
// The same tab instead of a new one, so that this check can follow it.
await tab.run(`(() => { const f = document.querySelector('form[action="/machines/${beta.label}/join"]'); f.removeAttribute("target"); f.querySelector("button").click(); })()`);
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
const outside = [...new Set(tab.asked.map((u) => new URL(u)).filter((u) => /^(http|ws)/.test(u.protocol) && !/(^|\.)localhost$|^127\.0\.0\.1$/.test(u.hostname)).map((u) => u.host))];
console.log(`     names outside this machine the client asked for (all blocked): ${outside.join(", ") || "none"}`);
await finish();
