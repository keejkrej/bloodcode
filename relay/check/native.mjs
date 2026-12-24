// The same embedded connector and machine credential exchange as the native apps.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { request, root, start, until } from "./stand.mjs";

export function prepare(binary, name, settings) {
  const home = fs.mkdtempSync(path.join(root, "home-"));
  const env = {
    HOME: home, BLOODCODE_HOME: path.join(home, ".bloodcode"), T3CODE_HOME: path.join(home, "official"),
    PATH: process.env.PATH, NO_COLOR: "1", DO_NOT_TRACK: "1",
  };
  fs.mkdirSync(env.T3CODE_HOME);
  const state = path.join(env.BLOODCODE_HOME, "userdata");
  const runtime = path.join(state, "server-runtime.json");
  const cli = (...args) => {
    const run = spawnSync(binary, ["relay", ...args, "--json"], { env, cwd: root, encoding: "utf8", timeout: 30000 });
    if (run.status !== 0 || run.error) throw new Error("failed relay command " + args[0]);
    try { return JSON.parse(run.stdout); } catch { throw new Error("expected JSON from " + args[0]); }
  };
  const key = cli("prepare").key;
  if (!/^[0-9a-f]{64}$/.test(key)) throw new Error("no public machine key");
  const disabled = { enabled: false, config: { binaryPath: "/nowhere/at-all" } };
  fs.writeFileSync(path.join(state, "settings.json"), JSON.stringify(settings ?? {
    providerInstances: { codex: { driver: "codex", ...disabled }, claudeAgent: { driver: "claudeAgent", ...disabled } },
  }));
  const machine = { name, key, cli, env };
  machine.boot = async () => {
    const child = start(binary, ["serve", "--port", "0", "--host", "127.0.0.1", "--no-browser"], env);
    machine.child = child;
    const ready = await until(async () => {
      if (child.exitCode !== null) throw new Error("server exited at startup");
      if (!fs.existsSync(runtime)) return;
      const note = JSON.parse(fs.readFileSync(runtime));
      if (note.pid !== child.pid || note.origin !== "http://127.0.0.1:" + note.port || note.port <= 0) return;
      return fetch(note.origin + "/api/auth/session").then(() => note.origin, () => undefined);
    }, 30000);
    if (!ready) throw new Error("server did not start");
    machine.local = ready;
  };
  machine.join = async (hub) => {
    await machine.boot();
    if (hub.origin !== "http://connect.localhost:" + hub.port) throw new Error("unexpected test relay origin");
    const link = cli("join", hub.origin, "--name", name);
    if (link.state !== "online" || !new URL(link.url).host.endsWith("." + hub.domain)) throw new Error("embedded connector did not join");
    machine.origin = link.url;
  };
  return machine;
}

export const machineEnv = (machines) => ({ RELAY_TEST_LINK: "", RELAY_MACHINES: JSON.stringify(machines.map(({ name, key }) => ({ name, key }))) });

export async function machineRequest(device, origin, where, { token, form, method = form ? "POST" : "GET" } = {}) {
  const url = new URL(origin);
  if (!url.host.endsWith("." + device.r.domain)) throw new Error("unexpected machine origin");
  const headers = { "x-forwarded-for": device.address, dpop: device.proof(method, origin + where, { token }) };
  if (token) headers.authorization = "DPoP " + token;
  if (form) headers["content-type"] = "application/x-www-form-urlencoded";
  const result = await request(url.port, { host: url.host, path: where, method, headers, body: form ? new URLSearchParams(form).toString() : undefined });
  try { result.json = JSON.parse(result.body); } catch {}
  return result;
}

export function exchange(device, origin, code) {
  return machineRequest(device, origin, "/oauth/token", { form: {
    grant_type: "urn:ietf:params:oauth:grant-type:token-exchange", subject_token: code,
    subject_token_type: "urn:t3:params:oauth:token-type:environment-bootstrap",
    requested_token_type: "urn:ietf:params:oauth:token-type:access_token",
    client_label: device.name, client_device_type: "mobile",
  } });
}

export async function grant(device, machine) {
  const answer = await device.ask("POST", "/machines/" + machine.id + "/connect");
  if (answer.status !== 200 || answer.json?.url !== machine.url || answer.json?.environmentId !== machine.environmentId ||
      !answer.json.code || Date.parse(answer.json.expiresAt) <= Date.now()) throw new Error("unusable machine grant");
  return answer.json.code;
}

export async function connect(device, machine) {
  const result = await exchange(device, machine.url, await grant(device, machine));
  if (result.status !== 200 || result.json?.token_type !== "DPoP" || !result.json.access_token) throw new Error("failed machine token exchange (" + result.status + ")");
  return result.json.access_token;
}
