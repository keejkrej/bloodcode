// Builds the `bloodcode` server on a Windows x64 machine. Start it with build.ps1, which finds Node.
//
//   build.ps1 [OUT_FILE]          default: out\windows-x64\bloodcode.exe
//   $env:BLOODCODE_TEST = "server/src/platform wire"; build.ps1     runs the tests of these folders instead
//
// It fetches the first Blood that exists for Windows, and SQLite's source, each pinned by its SHA-256,
// into %LOCALAPPDATA%\bloodcode (or BLOODCODE_CACHE). Nothing is installed and PATH stays as it is.
// The machine must have Git, LLVM and Visual Studio's C++ build tools, as docs/WINDOWS.md says.
//
// The rest of this project is made with an older Blood, so the server is built in a copy of its own
// packages, out/windows-src, with a workspace and lock file of its own. Change code in the checkout,
// not in that copy: every build makes it again.
//
// On an Apple silicon Mac it builds a `bloodcode` for that Mac in the same way, which is how it was tried.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const BLOOD = "0.0.21";
const kinds = {
  "win32-x64": { file: `blood-${BLOOD}-windows-x86_64.zip`, sum: "14a9f40f751ad9c623b910f37febeb1b6077b25432b237b0650890751e27f664", program: "bin/blood.exe", library: "share/blood/std-store" },
  "darwin-arm64": { file: `blood-${BLOOD}-macos-arm64.tar.gz`, sum: "6e9ab48ee402bbec2d22ac5fcf414ab01d2fe5faec5a52c6204df1d299245f5a", program: "blood", library: "std-store" },
};
const SQLITE = "sqlite-amalgamation-3540100";
const SQLITE_SUM = "0a9c8e34352dad46006aa82836d5383bff9dc6bc9ce5a60553c05aa30e6ad1f9";

const stop = (why) => { console.error(`build: ${why}`); process.exit(1); };
const kind = kinds[`${process.platform}-${process.arch}`] ?? stop(`cannot build on ${process.platform} ${process.arch}`);
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const windows = process.platform === "win32";
const out = path.resolve(process.argv[2] ?? path.join(root, "out", windows ? "windows-x64/bloodcode.exe" : "windows-try/bloodcode"));
const cache = process.env.BLOODCODE_CACHE ?? (windows ? path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData/Local"), "bloodcode") : path.join(os.homedir(), ".cache/bloodcode"));
const downloads = path.join(cache, "downloads");
fs.mkdirSync(downloads, { recursive: true });

/** The file at `url`, from the cache when it is there. It is checked every time. */
async function fetched(url, name, sum) {
  const file = path.join(downloads, name);
  const right = () => createHash("sha256").update(fs.readFileSync(file)).digest("hex") === sum;
  if (fs.existsSync(file)) return right() ? file : stop(`${file} is damaged; delete it and try again`);
  console.log(`downloading ${url}`);
  const answer = await fetch(url);
  if (!answer.ok) stop(`${url} answered ${answer.status}`);
  const part = `${file}.${process.pid}.part`;
  fs.writeFileSync(part, Buffer.from(await answer.arrayBuffer()));
  fs.renameSync(part, file);
  return right() ? file : (fs.rmSync(file), stop(`${url} is not the expected file`));
}

/** The archive's content in a folder of the cache. Windows has had this `tar`, which also reads zip files, since 2018. */
function unpacked(archive, name) {
  const dir = path.join(cache, name);
  if (fs.existsSync(dir)) return dir;
  const part = fs.mkdtempSync(path.join(cache, ".new-"));
  const tar = windows ? path.join(process.env.SystemRoot ?? "C:\\Windows", "System32/tar.exe") : "tar";
  const done = spawnSync(tar, ["-xf", archive, "-C", part], { stdio: "inherit", windowsHide: true });
  if (done.status !== 0) stop(`cannot unpack ${archive}${done.error ? `: ${done.error.message}` : ""}`);
  fs.renameSync(part, dir);
  return dir;
}

const [bloodFile, sqliteFile] = await Promise.all([
  fetched(`https://github.com/anomalyco/blood/releases/download/v${BLOOD}/${kind.file}`, kind.file, kind.sum),
  fetched(`https://sqlite.org/2026/${SQLITE}.zip`, `${SQLITE}.zip`, SQLITE_SUM),
]);
const blood = unpacked(bloodFile, `blood-${BLOOD}-${process.platform}-${process.arch}`);
const sqlite = path.join(unpacked(sqliteFile, SQLITE), SQLITE);

const copy = path.join(root, "out/windows-src");
fs.rmSync(copy, { recursive: true, force: true });
// All local dependencies of the server must be in both the copy and its workspace.
const members = ["vendor/httpd", "wire", "sqlite", "server", "relay/shared"];
for (const name of members) fs.cpSync(path.join(root, name), path.join(copy, name), { recursive: true });
/** Changes one place in a file, and fails when the file no longer has it. */
const change = (name, from, to) => {
  const text = fs.readFileSync(path.join(root, name), "utf8");
  if (!from.test(text)) stop(`${name} is not as this script knows it: ${from}`);
  fs.writeFileSync(path.join(copy, name), text.replace(from, to));
};
change("workspace.blood", /members: \[[^\]]*\]\s+toolchain: "[^"]*"/, `members: ${JSON.stringify(members)}\n    toolchain: "${BLOOD}"`);
fs.copyFileSync(path.join(here, "windows-package.lock"), path.join(copy, "package.lock"));
// Windows has no SQLite to link with, so it is compiled in.
fs.mkdirSync(path.join(copy, "sqlite/vendor"));
for (const name of ["sqlite3.c", "sqlite3.h"]) fs.copyFileSync(path.join(sqlite, name), path.join(copy, "sqlite/vendor", name));
change("sqlite/package.blood", /c_sources: \["t3db\.c"\], c_flags: \[[^\]]*\], libs: \["sqlite3"\]/,
  `c_sources: ["t3db.c", "vendor/sqlite3.c"], c_flags: ["-std=c11", "-w", "-O2", "-Ivendor", ${["ENABLE_FTS5", "ENABLE_MATH_FUNCTIONS", "ENABLE_COLUMN_METADATA", "OMIT_LOAD_EXTENSION"].map((o) => `"-DSQLITE_${o}"`).join(", ")}]`);

fs.mkdirSync(path.dirname(out), { recursive: true });
const env = {
  ...process.env,
  BLOOD_TOOLCHAIN: "local",
  BLOOD_STD_STORE: path.join(blood, kind.library),
  BLOOD_PKG_CACHE: path.join(cache, `packages-${BLOOD}`),
  // Any 64-bit processor. Blood would otherwise assume AVX2.
  BLOOD_CPU: process.env.BLOOD_CPU ?? "generic",
};
const store = path.join(root, ".blood", "store-windows-src");
fs.mkdirSync(path.dirname(store), { recursive: true });
const program = path.join(blood, kind.program);
const run = (args, hint) => {
  const done = spawnSync(program, args, { cwd: copy, env, stdio: "inherit" });
  if (done.status !== 0) stop(`blood ${args.join(" ")} failed${done.error ? `: ${done.error.message}` : ""}. ${hint}`);
};
// Its own packages come from its public repository through Git, as the lock file pins them.
run(["pkg", "fetch"], "It needs Git and a way to github.com.");
// Blood 0.0.21 rejects two immutable borrows from 0.0.20. Use its verified stream
// implementation in this private build only, keeping the server's request-limit patches.
const stream = "server/reactor_stream.blood";
const hash = fs.readFileSync(path.join(copy, "package.lock"), "utf8").match(/name: "http"\s[^}]*hash: "blake3:([0-9a-f]{64})"/)?.[1];
const dest = path.join(copy, "vendor/httpd", stream);
if (!hash || fs.readFileSync(dest, "utf8").includes("BLOODCODE")) stop("review vendor/httpd before updating this build");
const source = fs.readFileSync(path.join(env.BLOOD_PKG_CACHE, hash, stream), "utf8");
fs.writeFileSync(dest, source.replace(/\bhttp\.(?=[A-Za-z_*])/g, "httpd.").replace(/^namespace http\b/gm, "namespace httpd"));
// What a tag calls "unix" needs a Unix shell, its signals or its services.
if (process.env.BLOODCODE_TEST) run(["--db", store, "test", ...process.env.BLOODCODE_TEST.split(" "), ...(process.platform === "win32" ? ["--skip-tag", "unix"] : [])], "");
else {
  run(["--db", store, "build", "server", "-o", out], "It needs LLVM 16 or newer (clang, lld-link) and Visual Studio's C++ build tools; see docs/WINDOWS.md.");
  console.log(out);
}
