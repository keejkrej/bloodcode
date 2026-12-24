// Verify the archive and rehearse install, upgrade and refusal paths without running the binary.
// Usage: node tools/platforms/package-check.mjs ARCHIVE [PWSH]
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

const archive = realpathSync(process.argv[2]);
const sha = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");
assert.equal(readFileSync(archive + ".sha256", "utf8").trim(), sha(archive) + "  " + basename(archive));
const windows = archive.endsWith(".zip");
const folder = basename(archive).replace(/\.(tar\.gz|zip)$/, "");
assert.ok(["bloodcode-linux-x64", "bloodcode-linux-arm64", "bloodcode-windows-x64"].includes(folder));
const work = mkdtempSync(join(tmpdir(), "bloodcode-install-"));
const source = join(work, folder), payload = join(source, "payload");
const user = join(work, "test user"), base = join(user, ".bloodcode"), bin = join(base, "bin");
const t3 = join(user, ".t3"), marker = join(t3, "unchanged");
const preserved = join(work, "original-t3");
const install = (shouldPass) => {
  const cmd = windows ? process.argv[3] ?? "pwsh" : "/bin/sh";
  const args = windows ? ["-NoLogo", "-NoProfile", "-NonInteractive", "-File", join(source, "install.ps1")] : [join(source, "install.sh")];
  const result = spawnSync(cmd, args, {
    cwd: work, timeout: 30000, encoding: "utf8",
    env: { HOME: user, USERPROFILE: user, PATH: "/usr/bin:/bin:/sbin:/usr/sbin:/usr/local/bin:/opt/homebrew/bin", TMPDIR: work,
      BLOODCODE_HOME: t3, T3CODE_HOME: t3, DOTNET_CLI_TELEMETRY_OPTOUT: "1", POWERSHELL_TELEMETRY_OPTOUT: "1", POWERSHELL_UPDATECHECK: "Off" },
  });
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  assert.equal(result.status, shouldPass ? 0 : 1, result.stderr);
  const untouched = existsSync(preserved) ? preserved : t3;
  assert.deepEqual(readdirSync(untouched), ["unchanged"]);
  assert.equal(readFileSync(join(untouched, "unchanged"), "utf8"), "original");
  return result.stderr;
};
try {
  if (windows) execFileSync("unzip", ["-q", archive, "-d", work]);
  else execFileSync("tar", ["-xzf", archive, "-C", work]);
  const validate = () => execFileSync(process.execPath, [
    fileURLToPath(new URL("./package-files.mjs", import.meta.url)), "installer", source, folder.slice("bloodcode-".length),
  ], { stdio: "pipe" });
  validate();
  const script = join(source, windows ? "install.ps1" : "install.sh");
  const original = join(work, "checked-installer");
  renameSync(script, original);
  writeFileSync(script, "changed", { mode: 0o700 });
  assert.throws(validate, /installer differs/);
  rmSync(script);
  symlinkSync(original, script);
  assert.throws(validate, /regular, unlinked/);
  rmSync(script);
  renameSync(original, script);
  validate();
  mkdirSync(t3, { recursive: true });
  writeFileSync(marker, "original");
  // A reverse link must not create even an empty home, lock, or staging directory.
  renameSync(t3, preserved);
  symlinkSync(".bloodcode", t3);
  assert.match(install(false), /overlapping|cannot verify the target/i);
  assert.ok(!existsSync(base));
  rmSync(t3);
  mkdirSync(base, { mode: 0o700 });
  const alias = join(user, "redirect");
  symlinkSync(base, alias);
  symlinkSync(alias, t3);
  assert.match(install(false), /overlapping|points into/i);
  assert.deepEqual(readdirSync(base), []);
  rmSync(t3);
  rmSync(alias);
  rmSync(base, { recursive: true });
  renameSync(preserved, t3);
  symlinkSync(t3, base);
  install(false);
  rmSync(base);
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "unrelated"), "keep");
  install(false);
  assert.equal(readFileSync(join(bin, "unrelated"), "utf8"), "keep");
  rmSync(base, { recursive: true });
  // An unrelated offloaded T3 directory is a valid neighbor.
  renameSync(t3, preserved);
  symlinkSync(preserved, t3);
  install(true);
  rmSync(t3);
  renameSync(preserved, t3);
  const program = windows ? "bloodcode.exe" : "bloodcode";
  const expected = sha(join(payload, program));
  assert.equal(sha(join(bin, program)), expected);
  // A rehashed binary for the wrong CPU must not replace a working installation.
  const exe = join(payload, program), sums = join(source, "SHA256SUMS");
  const originalSums = readFileSync(sums, "utf8"), wrong = readFileSync(exe);
  if (windows) wrong.writeUInt16LE(0xaa64, wrong.readUInt32LE(0x3c) + 4); // ARM64 PE
  else wrong.writeUInt16LE(folder.endsWith("x64") ? 183 : 62, 18); // EM_AARCH64 / EM_X86_64
  writeFileSync(exe, wrong);
  writeFileSync(sums, originalSums.replace(expected, sha(exe)));
  assert.match(install(false), /wrong architecture/i);
  assert.equal(sha(join(bin, program)), expected);
  assert.ok(!existsSync(join(base, ".install-lock")));
  writeFileSync(exe, readFileSync(join(bin, program)));
  writeFileSync(sums, originalSums);
  if (!windows) for (const dir of [base, bin, join(bin, program)]) assert.equal(lstatSync(dir).mode & 0o777, 0o700);
  for (const dir of ["userdata", "runtime"]) mkdirSync(join(base, dir), { mode: 0o700 });
  if (!windows) for (const dir of [base, bin, join(base, "userdata"), join(base, "runtime")]) {
    for (const mode of [0o720, 0o775]) {
      chmodSync(dir, mode);
      install(false);
      assert.equal(lstatSync(dir).mode & 0o777, mode);
    }
    chmodSync(dir, 0o700);
  }
  const legacy = join(base, "userdata", "statev2.sqlite");
  linkSync(marker, legacy);
  assert.match(install(false), /unlinked file|linked or shared-writable/);
  assert.equal(readFileSync(legacy, "utf8"), "original");
  assert.ok(!existsSync(join(base, ".install-lock")));
  rmSync(legacy);
  for (const folder of ["userdata/secrets", "userdata/logs/terminals"]) mkdirSync(join(base, folder), { recursive: true, mode: 0o700 });
  if (!windows) {
    for (const name of ["userdata/settings.json", "userdata/logs/terminals/terminal_test.LOG",
      "userdata/secrets/dynamic.BIN", "userdata/statev2.sqlite-wal", "runtime/.restart-pending"]) {
      const file = join(base, name);
      writeFileSync(file, "existing");
      chmodSync(file, 0o660);
      assert.ok(install(false).includes(file), "installer did not identify " + name);
      assert.equal(readFileSync(file, "utf8"), "existing");
      assert.equal(lstatSync(file).mode & 0o777, 0o660);
      assert.ok(!existsSync(join(base, ".install-lock")));
      assert.equal(sha(join(bin, program)), expected);
      rmSync(file);
    }
  }
  for (const name of ["userdata/settings.json", "userdata/secrets/key.bin", "userdata/logs/terminals/main.log", "runtime/unchanged", "service.env"]) writeFileSync(join(base, name), "keep", { mode: 0o600 });
  writeFileSync(join(bin, "from-previous-version"), "old");
  install(true);
  assert.equal(existsSync(join(bin, "from-previous-version")), false);
  assert.ok(readdirSync(base).some((name) => name.startsWith(".install.") && existsSync(join(base, name, "previous/from-previous-version"))));
  for (const name of ["userdata/settings.json", "userdata/secrets/key.bin", "userdata/logs/terminals/main.log", "runtime/unchanged", "service.env"]) assert.equal(readFileSync(join(base, name), "utf8"), "keep");
  const file = join(payload, "client/index.html");
  renameSync(file, join(work, "index"));
  symlinkSync(marker, file);
  install(false);
  rmSync(file);
  writeFileSync(file, "damaged");
  install(false);
  assert.equal(sha(join(bin, program)), expected);
  assert.equal(sha(join(bin, "client/index.html")), sha(join(work, "index")));
  assert.ok(!existsSync(join(base, ".install-lock")));
  console.log("ok  " + folder + " archive, private install, preservation on upgrade, refusal of wrong architectures, reverse aliases, unsafe state files, unrelated directories and damaged payloads");
} finally {
  rmSync(work, { recursive: true, force: true });
}
