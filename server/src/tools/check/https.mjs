// Links to a machine whose address is https, which go through the system's curl. usage: node https.mjs T3 [PORT]
// The machine is ours on a fresh home, behind a TLS proxy with a certificate made here. Needs openssl.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import { join } from "node:path";
import { openLab } from "./lab.mjs";
import { linkCode } from "./far.mjs";
import { check, finish, makeRoot, pause, until, windows } from "../../../../tools/test-server.mjs";

const [binary, port = "4681"] = process.argv.slice(2);
if (!binary) throw new Error("usage: node https.mjs T3 [PORT]");
const settings = { defaultModelSelection: { instanceId: "codex", model: "gpt-6-luna" } };
const place = makeRoot();
const certificate = (name) => {
  const [key, cert] = [join(place.root, `${name}-key.pem`), join(place.root, `${name}.pem`)];
  execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-days", "2", "-subj", `/CN=${name}`, "-addext", "subjectAltName=DNS:localhost,IP:127.0.0.1,IP:::1", "-keyout", key, "-out", cert], { stdio: "ignore" });
  return { key: readFileSync(key), cert: readFileSync(cert), file: cert };
};
const known = certificate("known");
const near = await openLab(binary, port, { settings, prepare: () => ({ NODE_EXTRA_CA_CERTS: known.file }) });
// Both have the same commit, and a remote of one address that leads to a folder here.
const bare = join(place.root, "origin.git");
near.git("clone", "-q", "--bare", near.repo, bare);
const prepare = ({ repo }) => {
  const git = (...a) => execFileSync("git", ["-C", repo, ...a], { stdio: "ignore" });
  git("config", `url.${bare}.insteadOf`, "https://gitlab.invalid/o/kitchen.git");
  git("remote", "add", "origin", "https://gitlab.invalid/o/kitchen.git");
  git("fetch", "-q", "origin");
  git("remote", "set-head", "origin", "-a");
  git("reset", "-q", "--hard", "origin/HEAD");
  return {};
};
prepare(near);
const far = await openLab(binary, String(+port + 1), { settings, prepare });

/** Passes everything on to the far server, as a tunnel does. */
const proxy = (tls, at, host) => new Promise((done, failed) => {
  // The macOS system curl using LibreSSL 3.3.6 and this Node proxy cannot negotiate TLS 1.3.
  // Pin just the loopback stand-in to the minimum version accepted by the client on macOS.
  const options = process.platform === "darwin" ? { ...tls, maxVersion: "TLSv1.2" } : tls;
  const server = https.createServer(options, (q, r) => {
    const on = http.request({ host: "127.0.0.1", port: +port + 1, path: q.url, method: q.method, headers: { ...q.headers, "x-forwarded-proto": "https" } }, (a) => { r.writeHead(a.statusCode, a.rawHeaders); a.pipe(r); });
    on.on("error", () => r.destroy());
    r.on("close", () => { if (!r.writableEnded) on.destroy(); });
    q.pipe(on);
  });
  server.on("tlsClientError", () => {});
  server.on("error", failed);
  server.listen(at, host, () => done(server));
});
const curls = () => windows ? [] : near.server.family().filter((p) => /curl -q --config -/.test(p.command)).map((p) => p.pid);
const open = [];
try {
  open.push(await proxy(known, +port + 2, "127.0.0.1"), await proxy(certificate("stranger"), +port + 3, "127.0.0.1"), await proxy(known, +port + 4, "::1"));
  const environmentId = (await far.describe()).environmentId;
  const plain = `http://127.0.0.1:${+port + 1}`;
  const link = async (url) => near.rpc("peerLinks.link", { url, access: "full-access", pairingCode: await linkCode(plain, far.server.token, "full-access") });

  const stranger = await link(`https://localhost:${+port + 3}`);
  check("a certificate nobody vouches for is refused", stranger._tag !== "Success" && /certificate this machine rejected/.test(JSON.stringify(stranger)), stranger);
  const six = await link(`https://[::1]:${+port + 4}`);
  check("an address of IPv6 links", six._tag === "Success", six);
  await near.must("peerLinks.unlink", { environmentId });
  const linked = await link(`https://localhost:${+port + 2}`);
  check("a name links", linked._tag === "Success", linked);
  if (linked._tag !== "Success") throw new Error("The proxy could not establish a local link.");

  const agent = await near.agent("near");
  const listed = await agent.call("t3_thread_list", { allProjects: true, environmentId });
  check("a tool answers", Array.isArray(listed.threads), listed);
  const long = `SAY "long" \\ \n\t@${"ü".repeat(50_000)}`;
  const sent = await agent.call("t3_thread_launch", { environmentId, projectId: "p", title: "Long", message: long, modelSelection: far.models.codex });
  check("a long message arrives whole", (await far.settled(sent.threadId, (p) => p.runs.at(-1)?.status === "completed")).messages.some((m) => m.text === long), sent);

  // Its files go there as bytes, which are no text and too many for a line that curl reads.
  const tree = join(place.root, "tree");
  near.git("worktree", "add", "-q", "-b", "moving", tree, "origin/HEAD");
  const bytes = randomBytes(2_000_000);
  writeFileSync(join(tree, "noise.bin"), bytes);
  await near.create("moving", "codex", { worktreePath: tree, branch: "moving" });
  await near.say("moving", "SAY hi");
  await near.settled("moving", (p) => p.runs.at(-1)?.status === "completed");
  const moved = await near.rpc("threadHandoff.start", { threadId: "moving", environmentId });
  const there = moved.value && (await far.settled(moved.value.threadId, (p) => p.thread.worktreePath)).thread.worktreePath;
  check("a thread moves with its files", there && readFileSync(join(there, "noise.bin")).equals(bytes), moved);
  const { taskId } = await agent.call("delegate_task", { task: "HOLD go", title: "Far", mode: "async", target: { environmentId, projectId: "p", providerInstanceId: "codex", model: "gpt-6-luna" } });
  const thread = (await near.settled("near", (p) => p.subagents.find((s) => s.id === taskId)?.status === "running")).subagents.find((s) => s.id === taskId).remoteChild.threadId;

  const items = near.server.stream("peerLinks.subscribeThread", { environmentId, threadId: thread });
  check("a thread there is shown", await until(() => items.got.some((i) => i.kind === "snapshot"), 8000), items.got);
  const before = items.got.length;
  far.go("go");
  const ended = await until(async () => { const t = (await near.read("near")).subagents.find((s) => s.id === taskId); return t.result && t; }, 15_000);
  check("work there brings its result", ended?.status === "completed", ended);
  check("what happens there is passed on", await until(() => items.got.length > before, 5000), items.got.length);
  items.stop();

  await near.must("peerLinks.unlink", { environmentId });
  check("nothing of it runs on", await until(() => curls().length === 0, 5000), curls());
} catch (error) { check("the round ran", false, error.stack); } finally {
  for (const server of open) { server.close(); server.closeAllConnections(); }
  await Promise.all([near.stop(), far.stop()]);
}
finish(place.root);
