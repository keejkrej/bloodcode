// A real server behind the relay, with a stand-in for its provider: a long answer streams while
// 50 MB go up and down, then the connector and the relay are cut in the middle of another answer.
// usage: node relay/check/chat.mjs T3_RELAY T3 [--embedded]
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { connect, machineEnv, prepare } from "./native.mjs";
import { signInDevice } from "./notifications.mjs";
import { approve, Browser, check, Device, finish, link, online, onward, pause, relay, root, rpc, server, signIn, signInService, start, stop, tokenOf, until } from "./stand.mjs";

const [program, t3] = process.argv.slice(2, 4).map((p) => path.resolve(p));
const embedded = process.argv.includes("--embedded");
const provider = path.join(root, "codex");
fs.writeFileSync(provider, `#!/bin/sh\nexec '${process.execPath}' '${path.join(import.meta.dirname, "provider.mjs")}' "$@"\n`, { mode: 0o755 });
const nobody = { enabled: false, config: { binaryPath: "/nowhere/at-all" } };
const settings = { responseStreamingMode: "paragraph", providerInstances: { codex: { driver: "codex", enabled: true, environment: [{ name: "CODEX_HOME", value: path.join(root, "codex-home") }], config: { binaryPath: provider } }, claudeAgent: { driver: "claudeAgent", ...nobody } } };
const repo = path.join(root, "repo");
execFileSync("git", ["init", "-q", "-b", "main", repo]);

const app = await signInService();
const me = new Browser("198.51.100.7");
let r, box, origin, bearer, device;
if (embedded) {
  box = prepare(t3, "Workshop", settings);
  r = await relay(program, app, { env: machineEnv([box]) });
  await box.join(r);
  device = await signInDevice(new Device(r, "Mobile"), me);
  origin = box.origin;
  const machine = await until(async () => (await device.ask("GET", "/machines")).json?.machines.find((m) => m.online && m.url === origin));
  if (!machine) throw new Error("the embedded server did not arrive");
  bearer = await connect(device, machine);
} else {
  const local = await server(t3, path.join(root, "t3"), { settings });
  r = await relay(program, app);
  await signIn(me, r);
  box = await link(program, r, path.join(root, "link"), { base: local.home, name: "box", t3 });
  await approve(me, r, box.code);
  origin = await online(box);
  await until(async () => (await me.open(`${r.origin}/`)).body.includes("Online</span>"));
  const to = onward(await me.open(`${r.origin}/machines/${new URL(origin).hostname.split(".")[0]}/open`, { form: {} }));
  bearer = await tokenOf(origin, new URL(to).hash.replace("#token=", ""));
}
let client = await rpc(origin, bearer, device);

await until(async () => (await client.call("server.refreshProviders", {})).value?.providers?.some((p) => p.instanceId === "codex" && p.status === "ready"), 20000);
const modelSelection = { instanceId: "codex", model: "stand-in", options: [{ id: "reasoningEffort", value: "low" }] };
const dispatch = (c) => client.call("orchestration.dispatchCommand", c);
await client.call("projects.mutate", { type: "project.create", commandId: "p", projectId: "p", title: "Check", workspaceRoot: repo });
const made = await dispatch({ type: "thread.create", commandId: "t", threadId: "t", createdBy: "user", creationSource: "web", projectId: "p", title: "Check", modelSelection, runtimeMode: "full-access", interactionMode: "default", branch: null, worktreePath: null });
check("a thread is opened through the relay", made._tag === "Success", made);

// When each piece of the answer was seen, by its number.
const seen = new Map();
const watch = (c) => c.stream("orchestration.subscribeThread", { threadId: "t" }, (values) => { const now = Date.now(); for (const [, i, at] of JSON.stringify(values).matchAll(/(\d+)@(\d{13}) /g)) if (!seen.has(`${at}/${i}`)) seen.set(`${at}/${i}`, now - Number(at)); });
watch(client);
const say = (n) => dispatch({ type: "message.dispatch", commandId: `m${n}`, threadId: "t", messageId: `m${n}-message`, text: "Talk.", attachments: [], createdBy: "user", creationSource: "web", dispatchMode: { type: "start_immediately" }, modelSelection });
check("a message is sent", (await say(1))._tag === "Success");
if (!(await until(() => seen.size > 20))) { check("the answer streams", false, (await client.call("orchestration.getThreadProjection", { threadId: "t" })).value); await finish(); }
const quiet = [...seen.values()].slice(1).sort((a, b) => a - b);

const big = crypto.randomBytes(50_000_000);
const hash = (b) => crypto.createHash("sha256").update(b).digest("hex");
const send = (method, where, body) => new Promise((done, no) => {
  const q = http.request({ host: "127.0.0.1", port: r.port, method, path: where, headers: { host: new URL(origin).host, "x-forwarded-for": "198.51.100.7", ...(body && { "content-length": body.length }) } }, (res) => { const parts = []; res.on("data", (d) => parts.push(d)); res.on("end", () => done({ status: res.statusCode, body: Buffer.concat(parts) })); res.on("error", no); });
  q.on("error", no);
  q.end(body);
});
const slot = (await client.call("attachments.createUploadUrl", { type: "file", name: "big.bin", mimeType: "video/mp4", sizeBytes: big.length })).value;
const from = seen.size;
let began = Date.now();
const up = await send("POST", slot.relativeUrl, big);
const upMs = Date.now() - began;
const asset = (await client.call("assets.createUrl", { resource: { _tag: "attachment", attachmentId: slot.attachmentId, mimeType: "video/mp4" } })).value;
began = Date.now();
const down = await send("GET", asset.relativeUrl);
const downMs = Date.now() - began;
check(`50 MB go up (${upMs} ms) and down (${downMs} ms) unharmed`, up.status === 204 && down.status === 200 && hash(down.body) === hash(big), [up.status, down.status, down.body.length]);
// What a transfer held up still arrives in this time, and its age tells.
await pause(1000);
const during = [...seen.values()].slice(from).sort((a, b) => a - b);
const at = (list, q) => list[Math.floor((list.length - 1) * q)];
console.log(`     age of a piece of the answer when it is seen, median and worst: ${at(quiet, 0.5)} and ${at(quiet, 1)} ms alone, ${at(during, 0.5)} and ${at(during, 1)} ms during the transfers`);
check("the answer keeps streaming meanwhile", during.length > 3 && at(during, 1) < Math.max(1000, at(quiet, 1) * 3), during);

// A client as patient as the web client: it tries again until it is back.
async function back() {
  client = await until(() => rpc(origin, bearer, device).catch(() => undefined), 40000);
  if (!client) throw new Error("the session did not reconnect");
  watch(client);
  const n = seen.size;
  return until(() => seen.size > n, 10000);
}
began = Date.now();
if (embedded) {
  client.close();
  check("a dropped mobile socket reconnects with the same credential", await back());
} else {
  await stop(box.child, "SIGKILL");
  check("without its connector the client hears it at once", await until(() => client.closed, 3000), client.closed);
  start(program, ["run", "--home", box.home]);
  const was = await back();
  check(`after a new connector the answer goes on (${Date.now() - began} ms)`, was);
}
await stop(r.child, "SIGKILL");
await until(() => client.closed, 3000);
await pause(1500);
began = Date.now();
r = await relay(program, app, { port: r.port, data: r.data });
check("after a new relay it goes on as well, with the same sign-in", await back());
console.log(`     back ${Date.now() - began} ms after the relay started`);
if (embedded) check("the native login is still valid", (await device.ask("GET", "/machines")).status === 200 && app.tokens === 1);
else check("the dashboard still knows its owner", (await me.open(`${r.origin}/`)).status === 200);
const end = await until(async () => { const t = (await client.call("orchestration.getThreadProjection", { threadId: "t" })).value; return t?.runs?.[0]?.status === "completed" && t; }, 25000);
const said = (end?.turnItems ?? []).filter((i) => i.type === "assistant_message").map((i) => i.text).join("");
check("nothing of the answer is lost", said.trim().split(/\s+/).length === 300 && said.trim().split(/\s+/).every((p, i) => p.startsWith(`${i}@`)), said.slice(0, 200));

if (embedded) {
  // Stall a real 50 MB response. Revoke the device while it still has unread bytes in the tunnel.
  const slow = (await client.call("assets.createUrl", { resource: { _tag: "attachment", attachmentId: slot.attachmentId, mimeType: "video/mp4" } })).value;
  const pending = await new Promise((ok, no) => {
    const req = http.get({ host: "127.0.0.1", port: r.port, path: slow.relativeUrl, headers: { host: new URL(origin).host } }, ok);
    req.on("error", no);
  });
  const result = new Promise((ok) => {
    let count = 0;
    pending.pause();
    pending.on("data", (chunk) => { count += chunk.length; });
    pending.on("error", () => ok(count));
    pending.on("end", () => ok(count));
    pending.on("aborted", () => ok(count));
  });
  const reply = await device.ask("POST", "/sign-out");
  pending.resume();
  const bytes = await Promise.race([result, pause(3500).then(() => undefined)]);
  check("sign-out cuts a live download and its RPC socket", pending.statusCode === 200 && reply.status === 204 &&
    typeof bytes === "number" && bytes < big.length && !!await until(() => client.closed, 2500), [pending.statusCode, reply.status, bytes]);
  pending.destroy();
}
await finish();
