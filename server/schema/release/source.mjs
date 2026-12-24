// The official source at a release, in a folder of its own, ready to run its database code.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const WORK = process.env.T3_RELEASES ?? join(tmpdir(), "t3-releases");
const REPO = "https://github.com/pingdotgg/t3code";
const PARTS = ["/packages/*/src/", "/packages/*/package.json", "/apps/server/src/", "/apps/server/package.json", "/pnpm-workspace.yaml"];
// What the migrations import, directly or through these packages.
const NEEDS = ["shared", "contracts", "source-control-core"];

const run = (program, args, cwd) => execFileSync(program, args, { cwd, stdio: ["ignore", "pipe", "inherit"], encoding: "utf8" });

/** Downloads only the source folders that matter: 60 MB, some 15 seconds. */
export function source(version) {
  const dir = join(WORK, version);
  if (existsSync(join(dir, ".ready"))) return dir;
  const staging = `${dir}.partial`;
  rmSync(staging, { recursive: true, force: true });
  mkdirSync(WORK, { recursive: true });
  run("git", ["clone", "-q", "--depth", "1", "--filter=blob:none", "--no-checkout", "--branch", `v${version}`, REPO, staging]);
  run("git", ["sparse-checkout", "set", "--no-cone", ...PARTS], staging);
  run("git", ["checkout", "-q"], staging);

  const packages = new Map(readdirSync(join(staging, "packages")).flatMap((name) => {
    const file = join(staging, "packages", name, "package.json");
    return existsSync(file) ? [[name, JSON.parse(readFileSync(file, "utf8"))]] : [];
  }));
  const catalog = {};
  let inside = false;
  for (const line of readFileSync(join(staging, "pnpm-workspace.yaml"), "utf8").split("\n")) {
    if (/^\S/.test(line)) inside = line.startsWith("catalog:");
    const entry = inside && /^ {2}"?([^":]+)"?: *"?([^"#\s]+)"?/.exec(line);
    if (entry) catalog[entry[1]] = entry[2];
  }
  const wanted = {};
  for (const name of NEEDS) for (const [dep, range] of Object.entries(packages.get(name)?.dependencies ?? {})) {
    if (range.startsWith("workspace:")) continue;
    wanted[dep] = range.startsWith("catalog:") ? catalog[dep] : range;
  }
  writeFileSync(join(staging, "package.json"), JSON.stringify({ private: true, type: "module", dependencies: wanted }));
  run("npm", ["install", "--ignore-scripts", "--no-audit", "--no-fund", "--silent", "--legacy-peer-deps"], staging);
  mkdirSync(join(staging, "node_modules/@t3tools"), { recursive: true });
  for (const name of packages.keys()) symlinkSync(join("../../packages", name), join(staging, "node_modules/@t3tools", name));
  writeFileSync(join(staging, ".ready"), "");
  rmSync(dir, { recursive: true, force: true });
  renameSync(staging, dir);
  return dir;
}

/** The release's own migrator: `head`, the `list` of [id, name], and `migrate(file, through)`. */
export async function migrator(dir) {
  const at = (path) => import(pathToFileURL(join(dir, path)).href);
  const Effect = await at("node_modules/effect/dist/Effect.js");
  const Logger = await at("node_modules/effect/dist/Logger.js");
  const { runMigrations, migrationManifest } = await at("apps/server/src/persistence/Migrations.ts");
  const Client = await at("packages/shared/src/nodeSqliteClient.ts");
  return {
    list: migrationManifest,
    head: Math.max(...migrationManifest.map(([id]) => id)),
    migrate: (file, through) => Effect.runPromise(
      runMigrations(through === undefined ? {} : { toMigrationInclusive: through })
        .pipe(Effect.provide(Client.layer({ filename: file })), Effect.provide(Logger.layer([]))),
    ),
  };
}
