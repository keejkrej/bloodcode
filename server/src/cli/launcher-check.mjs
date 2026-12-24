// Stand in for a Unix service manager. This never registers a job, looks up a PID or calls a manager.
// Usage: node server/src/cli/launcher-check.mjs BLOODCODE
import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { check, finish, root, start, stop, until } from "../../../relay/check/stand.mjs";

if (process.platform === "win32") throw new Error("On Windows use tools/platforms/service-check.mjs");
const binary = fs.realpathSync(process.argv[2]);
const user = path.join(root, "user");
const base = path.join(user, ".bloodcode");
const other = path.join(root, "other");
const runtime = path.join(base, "runtime");
const record = path.join(base, "userdata", "server-runtime.json");
const env = { HOME: user, BLOODCODE_HOME: base, T3CODE_HOME: other, T3CODE_PORT: "1" };
fs.mkdirSync(other);
fs.mkdirSync(base, { recursive: true, mode: 0o700 });
const linked = path.join(root, "linked");
fs.symlinkSync(other, linked, "dir");
for (const [name, args, home] of [
  ["home", [], linked],
  ["base directory", ["--base-dir", linked], base],
]) {
  const child = start(binary, ["__service-launcher", ...args], { ...env, BLOODCODE_HOME: home });
  check("service refuses a linked " + name + " before writing", !!await until(() => child.exitCode === 1)
    && child.said.includes("Choose a separate Bloodcode home") && fs.readdirSync(other).length === 0);
}
const outside = start(binary, ["__service-launcher", "--log-file", path.join(other, "service.log")], env);
check("service rejects logs outside its home", !!await until(() => outside.exitCode === 1)
  && outside.said.includes("service log must stay") && fs.readdirSync(other).length === 0);
const sentinel = randomBytes(32).toString("hex");
fs.writeFileSync(path.join(base, "service.env"), [
  "BLOODCODE_HOST=127.0.0.1", "BLOODCODE_PORT=0", "BLOODCODE_HOME=" + other, "CHECK_PRIVATE=" + sentinel, "",
].join("\n"), { mode: 0o600 });

const writeState = (version) => fs.writeFileSync(path.join(runtime, "service-state.json"), JSON.stringify({ protocol: 4, activeVersion: version }), { mode: 0o600 });
async function selected(version, page) {
  const dir = path.join(runtime, "versions", version);
  const program = path.join(dir, "bloodcode");
  fs.mkdirSync(path.join(dir, "client"), { recursive: true });
  fs.copyFileSync(binary, program);
  fs.writeFileSync(path.join(dir, "client", "index.html"), page);
  fs.writeFileSync(path.join(dir, ".install-complete"), version + "\n");
  writeState(version);
  const launcher = start(program, ["__service-launcher"], env);
  try {
    const boot = await until(async () => {
      if (launcher.exitCode !== null) throw new Error("Launcher exited early");
      if (!fs.existsSync(record)) return;
      const data = JSON.parse(fs.readFileSync(record));
      if (!data.serviceManaged || data.port <= 1 || data.origin !== "http://127.0.0.1:" + data.port) return;
      return fetch(data.origin + "/api/auth/session").then(() => data, () => undefined);
    }, 30000);
    if (!boot) throw new Error("The selected build did not start");
    check("service starts the staged client for " + version, await (await fetch(boot.origin)).text() === page);
    check("service leaves the other home untouched", fs.readdirSync(other).length === 0);
    check("service output and runtime state carry no login details", !/token:|token=|pairing ?url:|app link:/i.test(launcher.said)
      && !launcher.said.includes(sentinel) && !JSON.stringify(boot).includes(sentinel));
    check("state and private files have restricted modes", (fs.statSync(path.dirname(record)).mode & 0o777) === 0o700
      && (fs.statSync(record).mode & 0o777) === 0o600);
  } finally { await stop(launcher); }
  check("stopping the launcher ends the child cleanly", launcher.exitCode === 0 && !fs.existsSync(record));
}
await selected("0.0.1+blood.first", "first page");
await selected("0.0.2+blood.second", "second page");
writeState("0.0.3");
const unrecognized = start(binary, ["__service-launcher"], env);
check("an unrelated version cannot launch", !!await until(() => unrecognized.exitCode === 1) && !fs.existsSync(record));
await finish();
