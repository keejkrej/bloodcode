// The background service: one command links a machine and keeps it connected, and leaving takes
// everything away again. The system's own service manager is never reached: the programs under
// test see a home of their own and a search path with nothing but stand-ins and a few harmless
// tools. The stand-in runs what it is told to, as launchd or systemd would.
// usage: node relay/check/service.mjs T3_RELAY
import fs from "node:fs";
import path from "node:path";
import { approve, Browser, check, command, finish, pause, relay, root, signIn, signInService, start, stop, until } from "./stand.mjs";

const program = path.resolve(process.argv[2]);
const mac = process.platform === "darwin";
const manager = mac ? "launchctl" : "systemctl";
const user = path.join(root, "user");
const tools = path.join(root, "tools");
const calls = path.join(root, "calls");
fs.mkdirSync(user);
fs.mkdirSync(tools);
fs.writeFileSync(path.join(tools, manager), `#!/bin/sh\necho "$@" >> '${calls}'\n`, { mode: 0o755 });
for (const t of ["ps", "id", "uname", "scutil", "sw_vers"]) for (const d of ["/bin", "/usr/bin", "/usr/sbin"]) if (fs.existsSync(`${d}/${t}`) && !fs.existsSync(path.join(tools, t))) fs.symlinkSync(`${d}/${t}`, path.join(tools, t));
const env = { HOME: user, PATH: tools };
const said = () => (fs.existsSync(calls) ? fs.readFileSync(calls, "utf8").trim().split("\n") : []);
const home = path.join(user, "my relay & more");
const folder = path.join(user, mac ? "Library/LaunchAgents" : ".config/systemd/user");

const app = await signInService();
const r = await relay(program, app);
const me = new Browser("198.51.100.7");
await signIn(me, r);

const linking = start(program, ["link", r.origin, "--service", "--name", "box", "--base-dir", path.join(root, "t3home"), "--home", home], env);
const code = await until(() => linking.said.match(/enter the code\s+(\S+)/)?.[1]);
await approve(me, r, code);
check("one command links the machine and starts the service", (await until(() => linking.exitCode !== null)) && linking.exitCode === 0 && linking.said.includes("runs in the background"), linking.said);
// A connector folder that is not the usual one gives the service a name of its own.
const [unit, ...more] = fs.readdirSync(folder);
check("the service is named after its folder", !more.length && (mac ? /^homeport\.t3-relay-[0-9a-f]{8}\.plist$/ : /^t3-relay-[0-9a-f]{8}\.service$/).test(unit), unit);
const file = path.join(folder, unit);
const text = fs.readFileSync(file, "utf8");
check("its file is private and valid", (fs.statSync(file).mode & 0o77) === 0 && (!mac || (await import("node:child_process")).spawnSync("/usr/bin/plutil", ["-lint", file]).status === 0), text);
check("the manager was told once to start it", mac ? said().length === 1 && /^bootstrap gui\/\d+ /.test(said()[0]) && said()[0].endsWith(file) : said().join("|") === `--user daemon-reload|--user enable --now ${unit}`, said());

const words = mac ? [...text.match(/<key>ProgramArguments<\/key><array>(.*)<\/array>/)[1].matchAll(/<string>(.*?)<\/string>/g)].map((m) => m[1].replaceAll("&amp;", "&")) : text.match(/ExecStart=(.*)/)[1].match(/"[^"]*"|\S+/g).map((w) => w.replaceAll('"', ""));
check("it runs its own copy of the program", words[0] === path.join(home, "t3-relay") && fs.readFileSync(words[0]).equals(fs.readFileSync(program)), words);
const service = start(words[0], words.slice(1), env);
check("what it starts connects", await until(() => service.said.includes("Online at")), service.said);
check("status says so", (await command(program, home, ["status"], env)).said.includes("State:   online"));
const second = start(program, ["run", "--home", home], env);
check("a second connector refuses to start", (await until(() => second.exitCode === 1)) && second.said.includes("runs already"), second.said);

const label = (await me.open(`${r.origin}/`)).body.match(/\/machines\/(box-\w+)"/)[1];
await me.open(`${r.origin}/machines/${label}/remove`, { form: { sure: "yes" } });
check("removed in the dashboard, it stops without asking to be started again", (await until(() => service.exitCode !== null)) && service.exitCode === 0, service.said);
const left = await command(program, home, ["unlink"], env);
await pause(100);
check("unlink stops the service and removes every trace", left.code === 0 && (mac ? /^bootout /.test(said().at(-1)) : said().at(-1).startsWith("--user disable")) && !fs.existsSync(file) && !fs.existsSync(home), [left.said, said(), fs.readdirSync(user)]);
await finish();
