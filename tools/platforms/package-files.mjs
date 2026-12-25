// Reject unexpected files (including links) before packaging, signing or reusing a build.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { constants, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const requireOk = (ok, why) => { if (!ok) throw new Error(why); };
const text = (path) => readFileSync(path, "utf8");
const command = (tool, args) => execFileSync(tool, args, { encoding: "utf8" }).trim();

function entries(dir, names) {
  requireOk(lstatSync(dir).isDirectory(), "expected a real directory");
  const actual = readdirSync(dir);
  requireOk(actual.length === names.length && names.every((name) => actual.includes(name)), "unexpected or missing files in " + dir);
}

function regular(dir, name) {
  const path = join(dir, name);
  const stat = lstatSync(path);
  requireOk(stat.isFile() && stat.nlink === 1, "expected a regular, unlinked " + name);
  return path;
}

const notices = ["NOTICE.md", "docs/licenses/OpenSSL.txt", "vendor/httpd/LICENSE"];
function copyNotices(dir) {
  for (const name of notices) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    copyFileSync(regular(root, name), join(dir, name));
  }
}

function checkNotices(dir) {
  entries(join(dir, "docs"), ["licenses"]);
  entries(join(dir, "docs/licenses"), ["OpenSSL.txt"]);
  entries(join(dir, "vendor"), ["httpd"]);
  entries(join(dir, "vendor/httpd"), ["LICENSE"]);
  for (const name of notices) requireOk(text(regular(dir, name)) === text(join(root, name)), "incorrect notice");
}

function checkClient(dir) {
  entries(dir, [".t3-web-client", "index.html", "icon.svg", ".vite", "assets"]);
  requireOk(lstatSync(regular(dir, ".t3-web-client")).size === 0, "invalid client marker");
  regular(dir, "index.html");
  regular(dir, "icon.svg");
  entries(join(dir, ".vite"), ["manifest.json"]);
  const manifest = JSON.parse(text(regular(join(dir, ".vite"), "manifest.json")));
  const assets = join(dir, "assets");
  const allowed = ["app.wasm", "page.css", "icons.js", "files.js", "machines.js", "server.js", "paint.js", "host.js", "main.js"];
  requireOk(Object.keys(manifest).length === allowed.length, "unexpected manifest entries");
  const expected = allowed.map((key) => {
    const file = manifest[key]?.file;
    requireOk(typeof file === "string" && /^assets\/[a-z]+-[a-f0-9]{8}\.[a-z]+$/.test(file), "invalid asset name");
    return file.slice("assets/".length);
  });
  entries(assets, expected);
  for (const [i, name] of expected.entries()) {
    const [base, ext] = allowed[i].split(".");
    const hash = createHash("sha256").update(readFileSync(regular(assets, name))).digest("hex").slice(0, 8);
    requireOk(name === base + "-" + hash + "." + ext, "wrong asset name or content");
  }
}

// Release builds can reuse one reviewed, non-fleet client across all platforms.
// The digest covers the commit as well as every allowed path and its exact bytes.
function clientIdentity(dir) {
  checkClient(dir);
  scan(dir);
  const pin = command("git", ["-C", root, "rev-parse", "HEAD"]);
  requireOk(/^[a-f0-9]{40}$/.test(pin) && !command("git", ["-C", root, "status", "--porcelain", "--untracked-files=all", "--ignore-submodules=none"]),
    "staging a reviewed client requires a clean source checkout");
  const files = readdirSync(dir, { recursive: true }).filter((name) => lstatSync(join(dir, name)).isFile()).sort();
  const hash = createHash("sha256").update("bloodcode-web-v1\0" + pin + "\0");
  for (const name of files) {
    const bytes = readFileSync(regular(dir, name));
    hash.update(name + "\0" + createHash("sha256").update(bytes).digest("hex") + "\0");
  }
  return { digest: hash.digest("hex"), files };
}

function buildClient(dir) {
  const { BLOODCODE_RELEASE_CLIENT: source, BLOODCODE_RELEASE_CLIENT_SHA256: expected } = process.env;
  if (source === undefined && expected === undefined) {
    execFileSync(join(root, "web/build"), [dir], { stdio: "inherit" });
    return;
  }
  requireOk(source && /^[a-f0-9]{64}$/.test(expected ?? ""), "supply both the release client and its approved digest");
  const input = clientIdentity(source);
  requireOk(input.digest === expected, "release client differs from the approved digest or commit");
  mkdirSync(dir);
  for (const name of input.files) {
    const out = join(dir, name);
    mkdirSync(dirname(out), { recursive: true });
    copyFileSync(regular(source, name), out, constants.COPYFILE_EXCL);
  }
  requireOk(clientIdentity(dir).digest === expected, "staged client differs from the approved digest");
}

function checkOrigin(value) {
  const match = /^https:\/\/([a-z0-9.-]+)(?::([1-9][0-9]{0,4}))?$/.exec(value);
  requireOk(match && match[0] === value && match[1].length <= 253 && Number(match[2] ?? 443) <= 65535
    && match[1].split(".").every((s) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(s)),
    "relay must be a bare HTTPS origin with a valid hostname and port");
  requireOk(new URL(value).hostname === match[1], "invalid relay hostname");
}

function checkRelay(dir, relay) {
  checkOrigin(relay);
  requireOk(text(regular(dir, "relay.json")) === JSON.stringify({ version: 1, url: relay }) + "\n", "unexpected relay configuration");
}

function checkMacProgram(path) {
  requireOk(command("lipo", ["-archs", path]) === "arm64", "expected a macOS arm64 binary");
  const build = command("xcrun", ["vtool", "-show-build", path]);
  const min = build.match(/\bminos\s+([0-9.]+)/)?.[1];
  requireOk(/\bplatform\s+MACOS\b/.test(build) && min && Number.parseFloat(min) <= 15, "binary requires newer than macOS 15");
  const deps = command("otool", ["-L", path]).split("\n").slice(1);
  requireOk(deps.length && deps.every((s) => /^\s*\/(?:usr\/lib|System\/Library)\//.test(s)), "non-system dynamic dependency");
}

function checkApp(app, relay) {
  entries(app, ["Contents"]);
  const c = join(app, "Contents");
  entries(c, ["Info.plist", "MacOS", "Helpers", "Resources", "_CodeSignature"]);
  entries(join(c, "_CodeSignature"), ["CodeResources"]);
  regular(join(c, "_CodeSignature"), "CodeResources");
  const plist = JSON.parse(command("plutil", ["-convert", "json", "-o", "-", regular(c, "Info.plist")]));
  const version = text(join(root, "desktop/src/main.blood")).match(/^pub const VERSION: str = "([^"]+)"$/m)?.[1];
  requireOk(plist.CFBundleIdentifier === "dev.bloodcode.desktop" && plist.CFBundleExecutable === "Bloodcode"
    && plist.CFBundleVersion === version && plist.CFBundleShortVersionString === version && plist.LSMinimumSystemVersion === "15.0"
    && plist.CFBundleURLTypes?.length === 1 && JSON.stringify(plist.CFBundleURLTypes[0].CFBundleURLSchemes) === '["bloodcode"]',
    "unexpected app identity, version, minimum system or URL scheme");
  entries(join(c, "MacOS"), ["Bloodcode"]);
  entries(join(c, "Helpers"), ["bloodcode", "client"]);
  requireOk(readlinkSync(join(c, "Helpers/client")) === "../Resources/client", "unexpected client link");
  checkMacProgram(regular(join(c, "MacOS"), "Bloodcode"));
  checkMacProgram(regular(join(c, "Helpers"), "bloodcode"));
  const resources = join(c, "Resources");
  entries(resources, ["icon.icns", "NOTICE.md", "docs", "vendor", "client", ...(relay ? ["relay.json"] : []), ...(existsSync(join(resources, "source.json")) ? ["source.json"] : [])]);
  if (existsSync(join(resources, "source.json"))) requireOk(/^\{"version":1,"url":"https:\/\/github\.com\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+"\}\n$/.test(text(regular(resources, "source.json"))), "unexpected source of updates");
  regular(resources, "icon.icns");
  checkNotices(resources);
  if (relay) checkRelay(resources, relay);
  checkClient(join(resources, "client"));
}

function serverPackage(dir, target, relay) {
  requireOk(!relay || target === "windows-x64", "only the Mac and Windows apps carry a relay");
  const windows = target === "windows-x64", sourced = windows && existsSync(join(dir, "app", "source.json"));
  const name = windows ? "bloodcode.exe" : "bloodcode";
  const expected = {
    "linux-x64": /ELF 64-bit .*x86-64.*statically linked/,
    "linux-arm64": /ELF 64-bit .*aarch64.*statically linked/,
    "windows-x64": /PE32\+ executable .*x86-64/,
  }[target];
  entries(dir, [name, "client", "docs", "vendor", "NOTICE.md", ...(windows ? ["app"] : [])]);
  const binary = regular(dir, name);
  requireOk(expected && expected.test(command("file", ["-b", binary])), "wrong executable for " + target);
  if (windows) {
    const app = join(dir, "app");
    entries(app, ["Bloodcode.exe", ...(relay ? ["relay.json"] : []), ...(sourced ? ["source.json"] : [])]);
    requireOk(/PE32\+ executable .*\(GUI\).*x86-64/.test(command("file", ["-b", regular(app, "Bloodcode.exe")])), "expected a windowed x64 app");
    if (relay) checkRelay(app, relay);
  }
  checkNotices(dir);
  checkClient(join(dir, "client"));
  scan(dir);
  const files = readdirSync(dir, { recursive: true }).filter((file) => lstatSync(join(dir, file)).isFile());
  requireOk(files.length === (windows ? 18 : 17) + (relay ? 1 : 0) + (sourced ? 1 : 0), "review the installer inventory");
  const sums = files.sort().map((file) => createHash("sha256").update(readFileSync(join(dir, file))).digest("hex") + "  " + file);
  writeFileSync(join(dirname(dir), "SHA256SUMS"), sums.join("\n") + "\n", { flag: "wx" });
}

// The installer is executable content outside the payload's SHA256SUMS. Check it
// before and after archiving, and again before running any installation rehearsal.
function installer(dir, target, stage) {
  requireOk(["linux-x64", "linux-arm64", "windows-x64"].includes(target), "unknown installer target");
  const windows = target === "windows-x64";
  const name = windows ? "install.ps1" : "install.sh";
  const original = regular(join(root, "tools/platforms"), name);
  if (stage) {
    entries(dir, ["SHA256SUMS", "payload"]);
    copyFileSync(original, join(dir, name), constants.COPYFILE_EXCL);
  }
  entries(dir, ["SHA256SUMS", "payload", name]);
  regular(dir, "SHA256SUMS");
  requireOk(lstatSync(join(dir, "payload")).isDirectory(), "linked payload directory");
  const file = regular(dir, name);
  requireOk(readFileSync(file).equals(readFileSync(original)), "installer differs from the checked source");
  if (!windows) requireOk((lstatSync(file).mode & 0o100) !== 0, "installer is not executable");
  scanFile(file);
}

function scanFile(path) {
  const needles = [realpathSync(root), homedir(), "/.t3/worktrees/", "-----BEGIN PRIVATE KEY-----", "-----BEGIN OPENSSH PRIVATE KEY-----"];
  const bytes = readFileSync(path);
  requireOk(!needles.some((s) => s.length > 1 && bytes.includes(s)), "private build path or key marker in " + path);
}

// Build inputs may embed absolute paths even when the file list is correct.
function scan(dir) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    const kind = lstatSync(path);
    if (kind.isDirectory()) scan(path);
    if (kind.isFile()) scanFile(path);
  }
}

try {
  const [kind, path, option, relay] = process.argv.slice(2);
  if (kind === "notices") copyNotices(path);
  else if (kind === "origin") checkOrigin(path);
  else if (kind === "app") { checkApp(path, option); scan(path); }
  else if (kind === "server") serverPackage(path, option, relay);
  else if (kind === "stage-installer" || kind === "installer") installer(path, option, kind === "stage-installer");
  else if (kind === "client") { checkClient(path); scan(path); }
  else if (kind === "client-digest") console.log(clientIdentity(path).digest);
  else if (kind === "build-client") buildClient(path);
  else throw new Error("expected app, client, client-digest, build-client, notices, origin, installer, stage-installer or server");
} catch (error) {
  console.error("package:", error.message);
  process.exitCode = 1;
}
