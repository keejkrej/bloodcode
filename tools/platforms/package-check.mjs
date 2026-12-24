// Verify the archive and rehearse install, upgrade and refusal paths without running the binary.
// Usage: node tools/platforms/package-check.mjs ARCHIVE [PWSH]
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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
const install = (shouldPass) => {
  const cmd = windows ? process.argv[3] ?? "pwsh" : "/bin/sh";
  const args = windows ? ["-NoLogo", "-NoProfile", "-NonInteractive", "-File", join(source, "install.ps1")] : [join(source, "install.sh")];
  const result = spawnSync(cmd, args, {
    cwd: work, timeout: 30000, encoding: "utf8",
    env: { HOME: user, USERPROFILE: user, PATH: "/usr/bin:/bin:/sbin:/usr/sbin:/usr/local/bin:/opt/homebrew/bin", TMPDIR: work,
      BLOODCODE_HOME: t3, T3CODE_HOME: t3, DOTNET_CLI_TELEMETRY_OPTOUT: "1", POWERSHELL_TELEMETRY_OPTOUT: "1", POWERSHELL_UPDATECHECK: "Off" },
  });
  assert.ifError(result.error);
  assert.equal(result.status === 0, shouldPass, result.stderr);
  assert.deepEqual(readdirSync(t3), ["unchanged"]);
  assert.equal(readFileSync(marker, "utf8"), "original");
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
  symlinkSync(t3, base);
  install(false);
  rmSync(base);
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "unrelated"), "keep");
  install(false);
  assert.equal(readFileSync(join(bin, "unrelated"), "utf8"), "keep");
  rmSync(base, { recursive: true });
  install(true);
  const program = windows ? "bloodcode.exe" : "bloodcode";
  const expected = sha(join(payload, program));
  assert.equal(sha(join(bin, program)), expected);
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
  for (const name of ["userdata/settings.json", "runtime/unchanged", "service.env"]) writeFileSync(join(base, name), "keep");
  writeFileSync(join(bin, "from-previous-version"), "old");
  install(true);
  assert.equal(existsSync(join(bin, "from-previous-version")), false);
  assert.ok(readdirSync(base).some((name) => name.startsWith(".install.") && existsSync(join(base, name, "previous/from-previous-version"))));
  for (const name of ["userdata/settings.json", "runtime/unchanged", "service.env"]) assert.equal(readFileSync(join(base, name), "utf8"), "keep");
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
  console.log("ok  " + folder + " archive, private install, preservation on upgrade, refusal of links, unrelated directories and damaged payloads");
} finally {
  rmSync(work, { recursive: true, force: true });
}
