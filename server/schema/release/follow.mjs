// Follows the official releases. See README.md beside this file.
//   node follow.mjs compare OLD NEW   what a newer release changes: migrations, tables, RPCs, fields
//   node follow.mjs record NEW        makes NEW the release this server speaks
//   node follow.mjs official VERSION  downloads that release's own server, to compare with
// Work goes to $T3_RELEASES, or a folder beside the system's temporary files.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { dumped, recorded, shape } from "./record.mjs";
import { WORK, migrator, source } from "./source.mjs";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const SCHEMA = join(HERE, "../schema.sql");
const STEPS = join(HERE, "../steps.sql");
const GENERATED = join(HERE, "../../src/store/release.blood");
// The oldest migration we bring forward. Steps before 135 rewrite rows in ways of their own.
const OLDEST = 134;

const names = (list) => new Map(list);
const files = (dir) => readdirSync(dir, { recursive: true }).filter((f) => f.endsWith(".ts") && !f.includes(".test") && !f.includes("testkit"));

async function created(version) {
  const release = await migrator(source(version));
  const folder = mkdtempSync(join(WORK, "new-"));
  const file = join(folder, "new.sqlite");
  await release.migrate(file);
  return { release, file, folder };
}

function diff(old, next, path) {
  const out = spawnSync("diff", ["-u", join(old, path), join(next, path)], { encoding: "utf8" }).stdout ?? "";
  return out.split("\n").slice(2).filter((l) => /^[+-]/.test(l) && !/^[+-]\s*(\/\/|\/?\*|$)/.test(l));
}

async function compare(oldVersion, newVersion) {
  const [old, next] = [source(oldVersion), source(newVersion)];
  const before = await created(oldVersion);
  const after = await created(newVersion);
  const known = names(before.release.list);
  console.log(`# ${oldVersion} (${before.release.head}) to ${newVersion} (${after.release.head})\n\n## Migrations`);
  for (const [id, name] of after.release.list) {
    if (known.get(id) === name) continue;
    const { statements, needsCode } = await recorded(() => before.release.migrate && after.release.migrate(before.file, id));
    console.log(`\n${id} ${name}${needsCode.length ? "   NEEDS CODE in server/src/store/steps.blood: it reads rows" : ""}`);
    for (const sql of [...statements, ...needsCode]) console.log(`    ${sql.replace(/\s+/g, " ").slice(0, 200)}`);
  }
  for (const [id, name] of known) if (names(after.release.list).get(id) !== name) console.log(`\n${id} ${name}   GONE OR RENAMED`);
  const history = "apps/server/src/persistence/Migrations";
  const edited = files(join(old, history)).filter((f) => diff(old, next, join(history, f)).length > 0 && existsSync(join(next, history, f)));
  if (edited.length) console.log(`\nOld migrations with other code (read these if we run them): ${edited.join(", ")}`);

  rmSync(before.folder, { recursive: true });
  const fresh = await created(oldVersion);
  const [a, b] = [shape(fresh.file), shape(after.file)];
  console.log("\n## Tables, indexes and triggers of a new home");
  for (const key of [...new Set([...a.keys(), ...b.keys()])].sort())
    if (a.get(key) !== b.get(key)) console.log(`${!a.has(key) ? "new    " : !b.has(key) ? "gone   " : "changed"} ${key}`);
  for (const made of [fresh, after]) rmSync(made.folder, { recursive: true });

  const contracts = "packages/contracts/src";
  const methods = (dir) => new Set(files(join(dir, contracts)).flatMap((f) =>
    [...readFileSync(join(dir, contracts, f), "utf8").matchAll(/Rpc\.make\(\s*([\w.]+|"[^"]+")/g)].map((m) => m[1])));
  const [had, has] = [methods(old), methods(next)];
  console.log("\n## RPCs");
  for (const m of has) if (!had.has(m)) console.log(`new     ${m}`);
  for (const m of had) if (!has.has(m)) console.log(`gone    ${m}`);
  console.log("\n## Fields and rules in packages/contracts/src");
  for (const f of [...new Set([...files(join(old, contracts)), ...files(join(next, contracts))])].sort()) {
    if (!existsSync(join(old, contracts, f))) { console.log(`\n${f}   NEW FILE`); continue; }
    if (!existsSync(join(next, contracts, f))) { console.log(`\n${f}   GONE`); continue; }
    const lines = diff(old, next, join(contracts, f));
    if (lines.length) console.log(`\n${f}\n${lines.map((l) => `    ${l}`).join("\n")}`);
  }
  console.log("\n## Server files with other code, by lines changed");
  const counts = files(join(next, "apps/server/src")).map((f) => [existsSync(join(old, "apps/server/src", f)) ? diff(old, next, join("apps/server/src", f)).length : -1, f]).filter(([n]) => n !== 0);
  for (const [n, f] of counts.sort((x, y) => y[0] - x[0]).slice(0, 60)) console.log(`${n < 0 ? "new" : String(n).padStart(3)} ${f}`);
}

const raw = (text) => {
  if (text.includes('"##')) throw new Error("the generated file's quotes occur in the text");
  return `r##"${text}"##`;
};

async function record(version) {
  const release = await migrator(source(version));
  const folder = mkdtempSync(join(WORK, "record-"));
  const file = join(folder, "walk.sqlite");
  await release.migrate(file, OLDEST);
  const steps = [];
  for (const [id, name] of release.list.filter(([id]) => id > OLDEST)) {
    const { statements, needsCode } = await recorded(() => release.migrate(file, id));
    steps.push({ id, name, sql: statements.map((s) => `${s};`).join("\n"), code: needsCode.length > 0 });
  }
  const whole = join(folder, "whole.sqlite");
  await release.migrate(whole);
  const schema = `${dumped(whole).map((s) => `${s};`).join("\n")}\n`;
  rmSync(folder, { recursive: true });
  const handled = [...readFileSync(join(HERE, "../../src/store/steps.blood"), "utf8").matchAll(/^\s*(\d+) =>/gm)].map((m) => Number(m[1]));
  const open = steps.filter((s) => s.code && !handled.includes(s.id));

  writeFileSync(SCHEMA, schema);
  writeFileSync(STEPS, steps.map((s) => `-- ${s.id} ${s.name}${s.code ? " (and code in server/src/store/steps.blood)" : ""}\n${s.sql}\n`).join("\n"));
  writeFileSync(GENERATED, `/// Generated by server/schema/release/follow.mjs from the official source. Do not edit.
namespace t3.store

/// The official release this server speaks for, and the last migration that release knows.
pub const RELEASE: str = "${version}"
pub const MIGRATION: i64 = ${release.head}
/// The oldest migration this build can bring forward.
pub const OLDEST: i64 = ${OLDEST}

/// One official migration. What it does beyond \`sql\` is in steps.blood.
struct Step { id: i64, name: str, sql: str }

const STEPS: [Step; ${steps.length}] = [
${steps.map((s) => `    Step { id: ${s.id}, name: "${s.name}", sql: ${raw(s.sql)} }`).join("\n")}
]

/// The names of the migrations before those, as an old database must hold them.
const EARLIER: str = ${raw(release.list.filter(([id]) => id >= 55 && id <= OLDEST).map(([id, name]) => `${id} ${name}`).join("\n"))}

/// server/schema/schema.sql, so the binary can create a home by itself.
pub const SCHEMA: str = ${raw(schema.trimEnd())}
`);
  console.log(`recorded ${version}: migration ${release.head}, ${steps.length} steps from ${OLDEST}`);
  if (open.length) {
    console.log(`these read rows and have no code yet in steps.blood: ${open.map((s) => `${s.id} ${s.name}`).join(", ")}`);
    process.exitCode = 1;
  }
}

/** The release's own server, checked against its published checksum. Nothing is installed. */
function official(version) {
  const dir = join(WORK, `t3-${version}`);
  if (!existsSync(join(dir, "t3"))) {
    const archive = `t3-${version}-${process.platform}-${process.arch}.tar.gz`;
    const base = `https://github.com/pingdotgg/t3code/releases/download/v${version}`;
    const staging = `${dir}.partial`;
    rmSync(staging, { recursive: true, force: true });
    mkdirSync(staging, { recursive: true });
    const get = (name) => execFileSync("curl", ["-sSfL", "--retry", "3", `${base}/${name}`, "-o", join(WORK, `${version}-${name}`)], { stdio: "inherit" });
    get("SHA256SUMS");
    get(archive);
    const packed = join(WORK, `${version}-${archive}`);
    const sum = createHash("sha256").update(readFileSync(packed)).digest("hex");
    if (!readFileSync(join(WORK, `${version}-SHA256SUMS`), "utf8").split("\n").some((l) => l.startsWith(sum) && l.endsWith(archive))) throw new Error(`${archive} does not match its checksum`);
    execFileSync("tar", ["-xf", packed, "-C", staging, "--strip-components=1"]);
    rmSync(packed);
    renameSync(staging, dir);
  }
  console.log(join(dir, "t3"));
}

const [command, ...args] = process.argv.slice(2);
mkdirSync(WORK, { recursive: true });
if (command === "compare" && args.length === 2) await compare(...args);
else if (command === "record" && args.length === 1) await record(...args);
else if (command === "official" && args.length === 1) official(...args);
else {
  console.error("usage: node follow.mjs compare OLD NEW | record NEW | official VERSION");
  process.exitCode = 2;
}
