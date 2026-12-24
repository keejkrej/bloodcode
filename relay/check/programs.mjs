// The connector from the dashboard: the owner gets a line to paste that fetches, compares, links
// and starts it, and nobody else gets a byte. The system's service manager is a stand-in.
// usage: node relay/check/programs.mjs T3_RELAY
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { approve, Browser, check, command, finish, pause, relay, request, root, signIn, signInService, start, until } from "./stand.mjs";

const program = path.resolve(process.argv[2]);
const own = process.platform === "darwin" ? "macos-arm64" : process.arch === "arm64" ? "linux-arm64" : "linux-x64";
const programs = path.join(root, "programs");
fs.mkdirSync(programs);
fs.copyFileSync(program, path.join(programs, `t3-relay-${own}`), fs.constants.COPYFILE_FICLONE);
fs.writeFileSync(path.join(programs, "t3-relay-windows-x64"), "not a real one");
fs.writeFileSync(path.join(programs, "t3-relay-notes"), "never offered");
const sum = crypto.createHash("sha256").update(fs.readFileSync(program)).digest("hex");

const app = await signInService();
const bare = await relay(program, app, { env: { RELAY_PROGRAMS: path.join(root, "nothing") } });
const guest = new Browser("198.51.100.7");
check("a relay without them offers none", !(await signIn(guest, bare)).body.includes("Get the connector") && (await guest.open(`${bare.origin}/programs`, { form: {} })).status === 404);

const r = await relay(program, app, { env: { RELAY_PROGRAMS: programs } });
const me = new Browser("198.51.100.7");
check("the owner sees the button", (await signIn(me, r)).body.includes("Get the connector"));
const page = await me.open(`${r.origin}/programs`, { form: {} });
const lines = [...page.body.matchAll(/<pre>(.*?)<\/pre>/g)].map((m) => m[1].replaceAll("&#39;", "'").replaceAll("&quot;", '"').replaceAll("&amp;", "&").replaceAll("&gt;", ">").replaceAll("&lt;", "<"));
const line = lines.find((l) => l.includes(`/programs/${own}`)) ?? "";
check("each system that is there has a line with its checksum", lines.length === 2 && line.includes(sum), page.body);
check("the one for Windows says that it never ran", page.body.includes("never run on Windows"));
const ticket = line.match(/X-Ticket: ([0-9a-f]{32})/)?.[1];
const host = new URL(r.origin).host;
const get = (name, headers = {}, method = "GET") => request(r.port, { method, host, path: `/programs/${name}`, headers: { "x-forwarded-for": "203.0.113.9", ...headers } });
check("the ticket is in no address", ticket && !line.match(/http\S*/)[0].includes(ticket), line);

const stranger = new Browser("203.0.113.9");
const asked = await stranger.open(`${r.origin}/programs`, { form: {} });
const tries = [await get(own), await get(own, { "x-ticket": "0".repeat(32) }), await get(`${own}?ticket=${ticket}`), await get("notes", { "x-ticket": ticket }), await get("../programs/t3-relay-notes", { "x-ticket": ticket })];
check("a stranger gets nothing, and nobody any other file", asked.status === 401 && tries.every((t) => t.status === 404), [asked.status, tries.map((t) => t.status)]);
check("a ticket opens nothing else", (await request(r.port, { host, path: "/activity", headers: { "x-ticket": ticket } })).status === 401);
const about = await get(own, { "x-ticket": ticket }, "HEAD");
check("its size is told", about.status === 200 && Number(about.headers["content-length"]) === fs.statSync(program).size && about.body === "", about.headers);

// The line as a person pastes it, with a home and tools of its own.
const user = path.join(root, "user");
const tools = path.join(root, "tools");
for (const d of [user, tools]) fs.mkdirSync(d);
const calls = path.join(root, "calls");
fs.writeFileSync(path.join(tools, process.platform === "darwin" ? "launchctl" : "systemctl"), `#!/bin/sh\necho "$@" >> '${calls}'\n`, { mode: 0o755 });
for (const t of ["curl", "shasum", "sha256sum", "perl", "chmod", "ps", "id", "uname", "scutil", "sw_vers"]) for (const d of ["/bin", "/usr/bin", "/usr/sbin", "/sbin"]) if (fs.existsSync(`${d}/${t}`) && !fs.existsSync(path.join(tools, t))) fs.symlinkSync(`${d}/${t}`, path.join(tools, t));
const env = { HOME: user, PATH: tools };
const pasted = start("/bin/sh", ["-c", `cd '${user}' && ${line} --name box --base-dir '${path.join(root, "t3home")}'`], env);
const code = await until(() => pasted.said.match(/enter the code\s+(\S+)/)?.[1]);
await approve(me, r, code ?? "");
check("the pasted line fetches, compares, links and starts the service", (await until(() => pasted.exitCode !== null)) && pasted.exitCode === 0 && fs.existsSync(calls), pasted.said);
check("what it fetched is the program", fs.readFileSync(path.join(user, "t3-relay")).equals(fs.readFileSync(program)));
await command(program, path.join(user, ".t3-relay"), ["unlink"], env);

const wrong = path.join(root, "wrong");
fs.mkdirSync(wrong);
const spoiled = start("/bin/sh", ["-c", `cd '${wrong}' && ${line.replaceAll(sum, sum.replace(/^./, (c) => (c === "0" ? "1" : "0")))}`], env);
check("a file with another checksum is not started", (await until(() => spoiled.exitCode !== null)) && spoiled.exitCode !== 0 && !spoiled.said.includes("enter the code"), spoiled.said);

// Whoever takes a program and stops reading costs one piece of it.
const memory = () => Number(execFileSync("ps", ["-o", "rss=", "-p", String(r.child.pid)], { encoding: "utf8" })) / 1024;
const before = memory();
const slow = Array.from({ length: 20 }, () => { const s = net.connect(r.port, "127.0.0.1"); s.on("error", () => {}); s.pause(); s.write(`GET /programs/${own} HTTP/1.1\r\nHost: ${host}\r\nX-Ticket: ${ticket}\r\n\r\n`); return s; });
await pause(700);
check("slow ones cost little memory", memory() - before < 8, [before, memory()]);
check("a ticket is used up", (await get(own, { "x-ticket": ticket })).status === 404);
for (const s of slow) s.destroy();
check("and the dashboard goes on", (await me.open(`${r.origin}/`)).status === 200);
await finish();
