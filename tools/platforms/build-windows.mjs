// Builds the `bloodcode` server on a Windows x64 machine. Start it with build.ps1, which finds Node.
//
//   build.ps1 [OUT_FILE]          default: out\windows-x64\bloodcode.exe
//   $env:BLOODCODE_TEST = "server/src/platform wire"; build.ps1     runs the tests of these folders instead,
//                                 "desktop" among them. The app itself is built on a Mac: build-desktop-windows.sh
//
// It fetches the first Blood that exists for Windows, plus SQLite and OpenSSL source, each pinned by its SHA-256,
// into %LOCALAPPDATA%\bloodcode (or BLOODCODE_CACHE). Nothing is installed and PATH stays as it is.
// The machine must have Git, LLVM, Perl, NASM and Visual Studio's C++ build tools, as docs/WINDOWS.md says.
//
// The rest of this project is made with an older Blood, so the server is built in a copy of its own
// packages, out/windows-src, with a workspace and lock file of its own. Change code in the checkout,
// not in that copy: every build makes it again.
//
// On an Apple silicon Mac it builds a `bloodcode` for that Mac in the same way, which is how it was tried.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cacheDirectory, cachedFile, copyPackage, replaceSource, sourcePath, verifiedInputs } from "./build-inputs.mjs";

const BLOOD = "0.0.21";
const kinds = {
  "win32-x64": { file: `blood-${BLOOD}-windows-x86_64.zip`, sum: "14a9f40f751ad9c623b910f37febeb1b6077b25432b237b0650890751e27f664", program: "bin/blood.exe", library: "share/blood/std-store" },
  "darwin-arm64": { file: `blood-${BLOOD}-macos-arm64.tar.gz`, sum: "6e9ab48ee402bbec2d22ac5fcf414ab01d2fe5faec5a52c6204df1d299245f5a", program: "blood", library: "std-store" },
};
const SQLITE = "sqlite-amalgamation-3540100";
const SQLITE_SUM = "0a9c8e34352dad46006aa82836d5383bff9dc6bc9ce5a60553c05aa30e6ad1f9";

// Blood's own terminal pane, as 0.0.21 has it, for the desktop app's tests.
const BLOOD_COMMIT = "37743b769c9addf5c6ed0357caede6d6e8979992";
const BLOOD_SOURCE_SUM = "2fc4eebb56b791863f6ab5007d7a7b2fa78a3f5c30d291ad7af9e81bd2e3487d";
const tests = (process.env.BLOODCODE_TEST ?? "").split(" ").filter(Boolean);
const withDesktop = tests.some((t) => t === "desktop" || t.startsWith("desktop/"));

const stop = (why) => { console.error(`build: ${why}`); process.exit(1); };
const kind = kinds[`${process.platform}-${process.arch}`] ?? stop(`cannot build on ${process.platform} ${process.arch}`);
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const windows = process.platform === "win32";
const out = path.resolve(process.argv[2] ?? path.join(root, "out", windows ? "windows-x64/bloodcode.exe" : "windows-try/bloodcode"));
const cache = path.resolve(process.env.BLOODCODE_CACHE ?? (windows ? path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData/Local"), "bloodcode") : path.join(os.homedir(), ".cache/bloodcode")));
const downloads = path.join(cache, "downloads");
cacheDirectory(cache);
cacheDirectory(downloads);

/** The file at `url`, from the cache when it is there. It is checked every time. */
async function fetched(url, name, sum) {
  const file = path.join(downloads, name);
  const right = () => createHash("sha256").update(fs.readFileSync(file)).digest("hex") === sum;
  if (cachedFile(file)) return right() ? file : stop(`${file} is damaged; delete it and try again`);
  console.log(`downloading ${url}`);
  // A connection breaks off now and then, and one kept from before OpenSSL was compiled is dead by then.
  let bytes;
  for (let tries = 1; !bytes; tries++) {
    try {
      const answer = await fetch(url);
      if (!answer.ok) throw new Error(`${url} answered ${answer.status}`);
      bytes = Buffer.from(await answer.arrayBuffer());
    } catch (e) {
      if (tries === 5) stop(`cannot fetch ${url}: ${e.cause?.message ?? e.message}`);
      await new Promise((done) => setTimeout(done, tries * 2000));
    }
  }
  const part = `${file}.${process.pid}.part`;
  if (createHash("sha256").update(bytes).digest("hex") !== sum) stop(`${url} is not the expected file`);
  fs.writeFileSync(part, bytes, { flag: "wx", mode: 0o600 });
  fs.renameSync(part, file);
  return file;
}

/** The archive's content in a folder of the cache. Windows has had this `tar`, which also reads zip files, since 2018. */
function unpacked(archive, name, pin, required) {
  return verifiedInputs(cache, name, pin, required, (stage) => {
    const tar = windows ? path.join(process.env.SystemRoot ?? "C:\\Windows", "System32/tar.exe") : "tar";
    const done = spawnSync(tar, ["-xf", archive, "-C", stage], { stdio: "inherit", windowsHide: true });
    if (done.status !== 0) throw new Error("cannot unpack " + archive, { cause: done.error });
  });
}

const [bloodFile, sqliteFile] = await Promise.all([
  fetched(`https://github.com/anomalyco/blood/releases/download/v${BLOOD}/${kind.file}`, kind.file, kind.sum),
  fetched(`https://sqlite.org/2026/${SQLITE}.zip`, `${SQLITE}.zip`, SQLITE_SUM),
]);
const blood = unpacked(bloodFile, `blood-${BLOOD}-${process.platform}-${process.arch}`, kind.sum, [kind.program, kind.library + "/sysroot.k2"]);
const sqlite = path.join(unpacked(sqliteFile, SQLITE, SQLITE_SUM, [SQLITE + "/sqlite3.c", SQLITE + "/sqlite3.h"]), SQLITE);

// No POSIX shell is needed on Windows. The archive and checksum come from the same
// pin as the cross builds. nmake produces static MSVC libraries in the temporary tree.
async function nativeOpenSSL() {
  const script = fs.readFileSync(path.join(here, "openssl.sh"), "utf8");
  const version = script.match(/^version=([0-9.]+)\r?$/m)?.[1];
  const sum = script.match(/^sum=([0-9a-f]{64})\r?$/m)?.[1];
  if (!version || !sum) stop("cannot find the OpenSSL version and checksum in openssl.sh");
  const name = "openssl-" + version;
  const archive = await fetched("https://github.com/openssl/openssl/releases/download/" + name + "/" + name + ".tar.gz", name + ".tar.gz", sum);
  const required = ["include/openssl/ssl.h", "include/openssl/crypto.h", "include/openssl/configuration.h", "lib/ssl.lib", "lib/crypto.lib"];
  const make = (program, args, cwd) => {
    const done = spawnSync(program, args, { cwd, windowsHide: true, stdio: "inherit" });
    if (done.status !== 0) throw new Error(program + " failed. Use an x64 Native Tools Command Prompt, Strawberry Perl and NASM. See docs/WINDOWS.md.");
  };
  return verifiedInputs(cache, name + "-msvc-x64", sum, required, (staged, temp) => {
    const source = path.join(temp, name);
    make(path.join(process.env.SystemRoot ?? "C:\\Windows", "System32/tar.exe"), ["-xf", archive], temp);
    make("perl.exe", ["Configure", "VC-WIN64A", "no-shared", "no-module", "no-dso", "no-engine",
      "no-autoload-config", "no-legacy", "no-async", "no-sock", "no-apps", "no-docs", "no-tests"], source);
    make("nmake.exe", ["/NOLOGO", "/S", "build_libs"], source);
    fs.mkdirSync(path.join(staged, "lib"), { recursive: true });
    fs.cpSync(path.join(source, "include/openssl"), path.join(staged, "include/openssl"), { recursive: true });
    for (const lib of ["ssl", "crypto"]) {
      fs.copyFileSync(path.join(source, "lib" + lib + ".lib"), path.join(staged, "lib", lib + ".lib"));
    }
  });
}

fs.mkdirSync(path.join(root, "out"), { recursive: true });
const copy = path.join(sourcePath(root, "out"), "windows-src");
fs.rmSync(copy, { recursive: true, force: true });
// All local dependencies of the server must be in both the copy and its workspace.
const cryptoPackages = ["relay/crypto", "transport"].filter((p) => fs.existsSync(path.join(root, p, "package.blood")));
const members = ["vendor/httpd", "wire", "sqlite", "server", "relay/shared", ...cryptoPackages, ...(withDesktop ? ["desktop"] : [])];
for (const name of members) copyPackage(root, copy, name);
fs.copyFileSync(sourcePath(root, "workspace.blood"), path.join(copy, "workspace.blood"));
const sdk = windows ? await nativeOpenSSL() : null;
if (!windows && spawnSync("sh", [path.join(here, "openssl.sh"), "mac"], { cwd: root, stdio: "inherit" }).status !== 0) stop("cannot prepare the Mac OpenSSL libraries");
for (const name of cryptoPackages) {
  const dest = path.join(copy, name, ".openssl");
  if (windows) {
    for (const sub of ["include", "lib"]) fs.cpSync(path.join(sdk, sub), path.join(dest, "windows", sub), { recursive: true });
  }
  else fs.cpSync(path.join(root, name, ".openssl"), dest, { recursive: true });
}
/** Changes one place in a file, and fails when the file no longer has it. */
const change = (name, from, to) => {
  const text = fs.readFileSync(sourcePath(copy, name), "utf8");
  if (!from.test(text)) stop(`${name} is not as this script knows it: ${from}`);
  replaceSource(copy, name, text.replace(from, to));
};
/** Blood 0.0.21 refuses its own `ui.terminal`, whose package file does not hand on what `vt` needs. So this copy has
 *  it as a package of ours, which may not keep a name that begins like Blood's. */
async function localTerminal() {
  const name = `blood-${BLOOD_COMMIT}`;
  const archive = await fetched(`https://github.com/anomalyco/blood/archive/${BLOOD_COMMIT}.tar.gz`, `${name}.tar.gz`, BLOOD_SOURCE_SUM);
  const inside = `${name}/pkg/ui/terminal`;
  const source = path.join(verifiedInputs(cache, `${name}-terminal`, BLOOD_SOURCE_SUM, [`${inside}/package.blood`], (stage) => {
    const tar = windows ? path.join(process.env.SystemRoot ?? "C:\\Windows", "System32/tar.exe") : "tar";
    const done = spawnSync(tar, ["-xf", archive, "-C", stage, inside], { stdio: "inherit", windowsHide: true });
    if (done.status !== 0) throw new Error(`cannot unpack ${archive}`, { cause: done.error });
  }), inside);
  fs.cpSync(source, path.join(copy, "vendor/terminal"), { recursive: true, filter: (f) => !f.endsWith("_tests.blood") });
  change("vendor/terminal/package.blood", /    deps: \[[^]*?\n    \]\n    test_deps: \[[^]*?\n    \]/, `    deps: [
        Dep { name: "ui", source: .Blood, allow_ffi: true, allow_callbacks: ["blood_ui_live_relayout_cb"] }
        Dep { name: "ui.tokens", source: .Blood }
        Dep { name: "image", source: .Blood }
        Dep { name: "vt", source: .Blood, caps: [.Env] }
        Dep { name: "pty", source: .Blood, allow_ffi: true }
        Dep { name: "http", source: .Blood, caps: [.Clock, .Fs, .Net, .Process, .Random, .Scheduler] }
    ]`);
  change("vendor/terminal/package.blood", /caps: \[\.Clock, /, "caps: [.Clock, .Env, ");
  change("vendor/terminal/package.blood", /\n    batches: \[[^]*\n    \]/, "");
  change("desktop/package.blood", /name: "ui\.terminal", source: \.Blood,/, 'name: "ui.terminal",');
  for (const dir of ["vendor/terminal", "desktop"]) {
    for (const file of fs.readdirSync(path.join(copy, dir), { recursive: true }).filter((f) => f.endsWith(".blood"))) {
      const at = `${dir}/${file.replaceAll("\\", "/")}`;
      const text = fs.readFileSync(sourcePath(copy, at), "utf8");
      if (text.includes("ui.terminal")) replaceSource(copy, at, text.replaceAll("ui.terminal", "uiterm"));
    }
  }
}
/** The header of Edge's WebView2 for the browser panel, by the pin of the cross build. */
async function webviewHeader() {
  const script = fs.readFileSync(path.join(here, "sysroot-windows.sh"), "utf8");
  const [, name, version] = script.match(/^webview=(microsoft\.web\.webview2\.([0-9.]+)\.nupkg)\r?$/m) ?? stop("cannot find WebView2 in sysroot-windows.sh");
  const [, sum] = script.match(/^webview_sum=([0-9a-f]{64})\r?$/m) ?? stop("cannot find WebView2's checksum in sysroot-windows.sh");
  const file = "build/native/include/WebView2.h";
  const sdk = unpacked(await fetched(`https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/${version}/${name}`, name, sum), `webview2-${version}`, sum, [file]);
  fs.copyFileSync(path.join(sdk, file), path.join(copy, "desktop/src/shell/WebView2.h"));
}
if (withDesktop) { await localTerminal(); if (windows) await webviewHeader(); }
change("workspace.blood", /members: \[[^\]]*\]\s+toolchain: "[^"]*"/, `members: ${JSON.stringify([...members, ...(withDesktop ? ["vendor/terminal"] : [])])}\n    toolchain: "${BLOOD}"`);
fs.copyFileSync(path.join(here, withDesktop ? "windows-desktop-package.lock" : "windows-package.lock"), path.join(copy, "package.lock"));
// Windows has no SQLite to link with, so it is compiled in.
fs.mkdirSync(path.join(copy, "sqlite/vendor"));
for (const name of ["sqlite3.c", "sqlite3.h"]) fs.copyFileSync(path.join(sqlite, name), path.join(copy, "sqlite/vendor", name));
change("sqlite/package.blood", /c_sources: \["t3db\.c"\], c_flags: \[[^\]]*\], libs: \["sqlite3"\]/,
  `c_sources: ["t3db.c", "vendor/sqlite3.c"], c_flags: ["-std=c11", "-w", "-O2", "-Ivendor", ${["ENABLE_FTS5", "ENABLE_MATH_FUNCTIONS", "ENABLE_COLUMN_METADATA", "OMIT_LOAD_EXTENSION"].map((o) => `"-DSQLITE_${o}"`).join(", ")}]`);

// Blood refuses inline assembly in a package's C code for Windows, also in headers, and clang's own intrin.h, which
// windows.h includes, has some. This clang leaves that header out by its guard; wchar.h needs only what is in emmintrin.h.
function plainClang() {
  const said = (command, ...args) => execFileSync(command, args, { encoding: "utf8" }).trim().split(/\r?\n/)[0];
  const [real, resources] = [process.env.BLOOD_CC ?? said("where", "clang"), said(process.env.BLOOD_CC ?? "clang", "-print-resource-dir")];
  const own = path.join(cache, "plain-clang");
  cacheDirectory(own);
  const program = path.join(own, "clang.exe");
  if (!fs.existsSync(program) || fs.statSync(program).size !== fs.statSync(real).size) fs.copyFileSync(real, program);
  fs.writeFileSync(path.join(own, "clang.cfg"), `-resource-dir "${resources.replaceAll("\\", "/")}"\n-D__INTRIN_H\n-include emmintrin.h\n`);
  return program;
}

fs.mkdirSync(path.dirname(out), { recursive: true });
const env = {
  ...process.env,
  BLOOD_TOOLCHAIN: "local",
  BLOOD_STD_STORE: path.join(blood, kind.library),
  BLOOD_PKG_CACHE: path.join(cache, `packages-${BLOOD}`),
  // Any 64-bit processor. Blood would otherwise assume AVX2.
  BLOOD_CPU: process.env.BLOOD_CPU ?? "generic",
  ...(windows && withDesktop ? { BLOOD_CC: plainClang() } : {}),
};
cacheDirectory(env.BLOOD_PKG_CACHE);
const store = path.join(root, ".blood", "store-windows-src");
fs.mkdirSync(path.dirname(store), { recursive: true });
const program = path.join(blood, kind.program);
const run = (args, hint, tries = 1) => {
  const done = spawnSync(program, args, { cwd: copy, env, stdio: "inherit" });
  if (done.status !== 0 && tries > 1) return run(args, hint, tries - 1);
  if (done.status !== 0) stop(`blood ${args.join(" ")} failed${done.error ? `: ${done.error.message}` : ""}. ${hint}`);
};
// Its own packages come from its public repository through Git, as the lock file pins them.
run(["pkg", "fetch"], "It needs Git and a way to github.com.", 4);
// Blood 0.0.21 rejects two immutable borrows from 0.0.20. Use its verified stream
// implementation in this private build only, keeping the server's request-limit patches.
const stream = "server/reactor_stream.blood";
const hash = fs.readFileSync(path.join(copy, "package.lock"), "utf8").match(/name: "http"\s[^}]*hash: "blake3:([0-9a-f]{64})"/)?.[1];
const dest = "vendor/httpd/" + stream;
if (!hash || fs.readFileSync(sourcePath(copy, dest), "utf8").includes("BLOODCODE")) stop("review vendor/httpd before updating this build");
const source = fs.readFileSync(sourcePath(env.BLOOD_PKG_CACHE, hash + "/" + stream), "utf8");
replaceSource(copy, dest, source.replace(/\bhttp\.(?=[A-Za-z_*])/g, "httpd.").replace(/^namespace http\b/gm, "namespace httpd"));
// What a tag calls "unix" needs a Unix shell, its signals or its services.
// The first tests of a new machine wait while Windows looks through the fresh programs.
if (tests.length) run(["--db", store, "test", ...tests, ...(process.platform === "win32" ? ["--skip-tag", "unix", "--timeout", "120"] : [])], "");
else {
  run(["--db", store, "build", "server", "-o", out], "It needs LLVM 16 or newer (clang, lld-link) and Visual Studio's C++ build tools; see docs/WINDOWS.md.");
  console.log(out);
}
