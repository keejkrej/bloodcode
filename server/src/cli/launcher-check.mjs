// Stand in for a Unix service manager. This never registers a job, looks up a PID or calls a manager.
// Usage: node server/src/cli/launcher-check.mjs BLOODCODE [--offline]
import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { check, finish, root, start, stop, until } from "../../../relay/check/stand.mjs";
import { stageServiceBuild, stageServiceLauncher } from "../../../tools/test-server.mjs";

if (process.platform === "win32") throw new Error("On Windows use tools/platforms/service-check.mjs");
if (process.argv.length > 4 || (process.argv[3] && process.argv[3] !== "--offline")) throw new Error("Expected BLOODCODE [--offline]");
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
const writeState = (version) => fs.writeFileSync(path.join(runtime, "service-state.json"), JSON.stringify({ protocol: 4, activeVersion: version }), { mode: 0o600 });
const entry = stageServiceLauncher(runtime, binary);
function stage(release, page) {
  const client = path.join(root, "client");
  fs.mkdirSync(client, { recursive: true });
  fs.writeFileSync(path.join(client, "index.html"), page);
  const build = stageServiceBuild(runtime, release, binary, client);
  writeState(build.version);
  return build;
}

// An intact release reaches the child option parser and stops before opening a socket.
async function offline() {
  const badMode = "Invalid value for BLOODCODE_MODE";
  const badBuild = "Cannot verify the selected bloodcode@";
  const pending = path.join(runtime, ".restart-pending");
  fs.writeFileSync(path.join(base, "service.env"), "BLOODCODE_MODE=invalid\nBLOODCODE_PORT=invalid\n", { mode: 0o600 });
  async function probe(label, expected, program = entry) {
    fs.writeFileSync(pending, "pending\n", { mode: 0o600 });
    const child = start(program, ["__service-launcher"], { ...env, BLOODCODE_MODE: "invalid", BLOODCODE_PORT: "invalid" });
    try {
      check(label, !!await until(() => child.exitCode === 1) && child.said.includes(expected)
        && child.said.includes(badMode) === (expected === badMode)
        && fs.existsSync(pending) === (expected !== badMode) && !fs.existsSync(record));
    } finally { await stop(child); }
  }
  const first = stage("0.0.1", "first page");
  stage("0.0.2", "second page");
  await probe("the launcher starts the chosen release", badMode);
  writeState(first.version);
  await probe("the launcher can roll back", badMode);
  await probe("the staged binary cannot act as the launcher", "Cannot verify the service launcher", first.program);
  const page = path.join(path.dirname(first.program), "client", "index.html");
  fs.writeFileSync(page, "other page");
  await probe("an edited web client blocks startup", badBuild);
  fs.writeFileSync(page, "first page");
  fs.chmodSync(first.program, 0o600);
  await probe("a non-executable program blocks startup", badBuild);
  fs.unlinkSync(first.program);
  fs.symlinkSync(binary, first.program);
  await probe("a linked copy of the right executable blocks startup", badBuild);
  fs.unlinkSync(first.program);
  fs.writeFileSync(first.program, "edited", { mode: 0o700 });
  await probe("an edited executable blocks startup", badBuild);
  check("the other home stays empty", fs.readdirSync(other).length === 0);
}

async function selected(release, page) {
  const { version } = stage(release, page);
  const launcher = start(entry, ["__service-launcher"], env);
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
if (process.argv[3] === "--offline") {
  await offline();
} else {
  fs.writeFileSync(path.join(base, "service.env"), [
    "BLOODCODE_HOST=127.0.0.1", "BLOODCODE_PORT=0", "BLOODCODE_HOME=" + other, "CHECK_PRIVATE=" + sentinel, "",
  ].join("\n"), { mode: 0o600 });
  await selected("0.0.1", "first page");
  await selected("0.0.2", "second page");
  writeState("0.0.3");
  const unrecognized = start(entry, ["__service-launcher"], env);
  check("an unrelated version cannot launch", !!await until(() => unrecognized.exitCode === 1) && !fs.existsSync(record));
}
await finish();
