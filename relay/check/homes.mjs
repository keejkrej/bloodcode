// Two T3 Codes on one computer, each with a home and a connector of its own: neither ever answers
// for the other, and nobody has to name a program.
// usage: node relay/check/homes.mjs T3_RELAY T3 [OTHER_T3]
import fs from "node:fs";
import path from "node:path";
import { approve, Browser, check, command, finish, link, online, onward, relay, request, root, server, signIn, signInService, start, stop, tokenOf, until } from "./stand.mjs";

const [program, given, other] = process.argv.slice(2).map((p) => path.resolve(p));
const app = await signInService();
const r = await relay(program, app);
const me = new Browser("198.51.100.7");
await signIn(me, r);

// The same program in two places, one of them with a blank in its name, or two programs.
const sides = [];
for (const [name, folder] of [["Works", "one"], ["Own", "two & more"]]) {
  const dir = path.join(root, folder);
  fs.mkdirSync(dir);
  const own = sides.length === 1 && other;
  const t3 = own || path.join(dir, "t3");
  if (!own) {
    // The client's files lie beside the program.
    fs.symlinkSync(path.join(path.dirname(given), "client"), path.join(dir, "client"));
    fs.copyFileSync(given, t3, fs.constants.COPYFILE_FICLONE);
  }
  sides.push({ name, t3, base: path.join(dir, "home"), kept: path.join(dir, "connector") });
}
await Promise.all(sides.map(async (s) => { s.t3code = await server(s.t3, s.base); }));
for (const s of sides) {
  s.box = await link(program, r, s.kept, { base: path.relative(process.cwd(), s.base), name: s.name });
  await approve(me, r, s.box.code);
  s.origin = await online(s.box);
}
check("both are linked under addresses of their own", sides[0].origin && sides[1].origin && sides[0].origin !== sides[1].origin, sides.map((s) => s.box.child.said));

for (const s of sides) {
  // The official server writes its note a moment after it first answers.
  let said = "";
  await until(async () => (said = (await command(program, s.kept, ["status"])).said).includes("Program:"));
  check(`"${s.name}" is reached`, await until(async () => (await request(r.port, { host: new URL(s.origin).host, path: "/.well-known/t3/environment", headers: { "x-forwarded-for": "198.51.100.7" } })).status === 200));
  check(`status names the home, server and program of "${s.name}"`, said.includes(`T3 home: ${s.base}\n`) && said.includes(`port ${s.t3code.port}, process ${s.t3code.child.pid}\n`) && said.includes(`Program: ${s.t3}\n`), [said, s.t3]);
}

const open = async (s) => new URL(onward(await me.open(`${r.origin}/machines/${new URL(s.origin).hostname.split(".")[0]}/open`, { form: {} }))).hash.replace("#token=", "");
const refused = (origin, code) => tokenOf(origin, code).then(() => false, (e) => /no token: 4/.test(e.message));
const codes = [await open(sides[0]), await open(sides[1])];
check("a code for one is worth nothing at the other", (await refused(sides[1].origin, codes[0])) && (await refused(sides[0].origin, codes[1])));
check("and works at its own", (await tokenOf(sides[0].origin, codes[0])) !== (await tokenOf(sides[1].origin, codes[1])));

const again = await command(program, sides[0].kept, ["link", r.origin, "--base-dir", sides[1].base]);
check("linking one folder again names what it serves, and how to add the other", again.code === 1 && again.said.includes(sides[0].base) && again.said.includes("--home DIR"), again.said);

const shows = await Promise.all(sides.map((s) => command(program, s.kept, ["service"])));
const names = shows.map((s) => s.said.match(/t3-relay-[0-9a-f]{8}/)?.[0]);
check("their background services have different names", names[0] && names[1] && names[0] !== names[1], shows.map((s) => s.said));

// The service has no other word for it, so a new home has to last.
await stop(sides[0].box.child);
const moved = await command(program, sides[0].kept, ["run", "--base-dir", sides[1].base, "--home-that-is-no-option", "x"]);
check("a command that is wrong changes nothing", moved.code === 1 && (await command(program, sides[0].kept, ["status"])).said.includes(`T3 home: ${sides[0].base}\n`), moved.said);
const kept = start(program, ["run", "--home", sides[0].kept, "--base-dir", sides[1].base]);
await until(() => kept.said.includes("Online at"));
await stop(kept);
check("a home that is named later stays", (await command(program, sides[0].kept, ["status"])).said.includes(`T3 home: ${sides[1].base}\n`), kept.said);
await finish();
