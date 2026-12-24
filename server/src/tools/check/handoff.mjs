// Offline handoff checks. Both servers, the relay, Git origin and providers are local fixtures.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check, finish, pause, until, windows } from "../../../../tools/test-server.mjs";
import { farAgent, linkCode } from "./far.mjs";
import { relay } from "./handoff-relay.mjs";
import { openLab } from "./lab.mjs";

const [binary, port = "4698"] = process.argv.slice(2);
if (!binary) throw new Error("usage: node handoff.mjs BLOODCODE [PORT]");
const settings = { defaultModelSelection: { instanceId: "codex", model: "gpt-6-luna" } };
const near = await openLab(binary, port, { settings });
const there = "http://127.0.0.1:" + (+port + 1);
const bare = join(near.root, "origin.git");
const origin = "https://gitlab.invalid/o/kitchen.git";
const access = "auto-accept-edits";
let far, wire;

function prepare({ root, repo }) {
  const git = (...args) => execFileSync("git", ["-C", repo, ...args], { stdio: "ignore" });
  git("config", "url." + bare + ".insteadOf", origin);
  git("remote", "add", "origin", origin);
  git("fetch", "-q", "origin");
  git("remote", "set-head", "origin", "-a");
  git("reset", "-q", "--hard", "origin/HEAD");
  if (!windows && root !== near.root) {
    // Pause just the receiving checkout, using a fixture on the server's own PATH.
    writeFileSync(join(root, "work", "git"), [
      "#!/bin/sh",
      'case " $* " in *" checkout --quiet --no-overlay "*)',
      '  if [ -f "$HOME/hold" ]; then',
      '    touch "$HOME/checking-out"',
      '    i=0',
      '    while [ -e "$HOME/hold" ] && [ "$i" -lt 400 ]; do sleep 0.05; i=$((i + 1)); done',
      "  fi;;",
      "esac",
      'exec /usr/bin/git "$@"',
      "",
    ].join("\n"), { mode: 0o755 });
  }
  return {};
}

async function idle(threadId) {
  const path = join(near.root, threadId);
  near.git("worktree", "add", "-q", "-b", threadId, path, "origin/HEAD");
  writeFileSync(join(path, "crust.txt"), "bread\n");
  await near.create(threadId, "codex", { worktreePath: path, branch: threadId });
  await near.say(threadId, "SAY fresh bread");
  await near.settled(threadId, (p) => p.runs.at(-1)?.status === "completed" && !p.messages.some((m) => m.streaming));
}

const state = async (threadId) => (await near.read(threadId)).thread.handoff;
const imported = (...parts) => "thread:import:" + createHash("sha256").update(parts.join("\n")).digest("hex").slice(0, 32);
const absent = async (threadId) => (await far.rpc("orchestration.getThreadProjection", { threadId }))._tag === "Failure";

try {
  near.git("clone", "-q", "--bare", near.repo, bare);
  prepare(near);
  far = await openLab(binary, String(+port + 1), { settings, prepare });
  wire = await relay(there);
  const here = (await near.describe()).environmentId;
  const environmentId = (await far.describe()).environmentId;
  const move = (threadId) => near.rpc("threadHandoff.start", { threadId, environmentId, projectId: "p" });
  const pair = async () => near.must("peerLinks.link", { url: wire.url, access, pairingCode: await linkCode(there, far.server.token, access) });
  await pair();
  await idle("lost");
  wire.loses.push("lost");
  await move("lost");
  const locked = await state("lost");
  check("a lost acknowledgement keeps the sender locked", locked?.state === "departing" && wire.seen.includes("lost"));
  const id = imported(here, "lost", locked.handoffId);
  const original = await far.settled(id, (p) => p.runs.at(-1)?.status === "completed");
  check("the first import kept the limited mode and files", original.thread.runtimeMode === access && readFileSync(join(original.thread.worktreePath, "crust.txt"), "utf8") === "bread\n");

  await pair();
  wire.loses.length = 0;
  await near.restart();
  const settled = await until(async () => { const m = await state("lost"); return m?.state === "departed" && m; }, 25_000);
  check("after re-pairing the sender confirms the same destination", settled?.threadId === id);
  const again = await far.read(id);
  check("reconciliation never replays a continuation", again.runs.length === 1 && again.runs[0].id === original.runs[0].id);
  const agent = await near.agent("agent");
  const rename = await agent.call("t3_thread_update", { environmentId, threadId: id, action: "rename", title: "Not mine" });
  check("the replacement link cannot adopt the earlier thread", !!(rename.failed || rename.refused) && (await far.read(id)).thread.title === original.thread.title);

  if (!windows) {
    const queued = await farAgent(there, far.server.token, access);
    await queued.open();
    await idle("blocked");
    const before = far.git("worktree", "list", "--porcelain");
    const hold = join(far.work, "hold");
    writeFileSync(hold, "");
    const moving = move("blocked");
    try {
      if (!await until(() => existsSync(join(far.work, "checking-out")), 12_000)) throw new Error("the checkout never reached the local Git stand-in");
      const request = queued.call("t3_thread_import", {
        source: { environmentId: "far-env", threadId: "far:thread", handoffId: "queued" },
        projectId: "p", title: "queued", modelSelection: far.models.codex, runtimeMode: access, interactionMode: "default", messages: [],
      });
      check("a second import waits while the checkout is held", await Promise.race([request.then(() => false), pause(250).then(() => true)]));
      const revoked = await fetch(there + "/oauth/mcp/revoke", { method: "POST", body: new URLSearchParams({ token: queued.token }) });
      await revoked.body?.cancel();
      const denied = await Promise.race([request, pause(2000).then(() => null)]);
      check("a waiting import notices revocation before the other checkout finishes", revoked.status === 200 && !!(denied?.failed || denied?.refused) && await absent(imported("far-env", "far:thread", "queued")));
      await far.must("server.updateSettings", { patch: { projectSettingsOverrides: { p: { linkedEnvironmentsEnabled: false } } } });
    } finally {
      rmSync(hold, { force: true });
    }
    await moving;
    const blocked = await state("blocked");
    check("a project disabled during checkout keeps no imported thread", blocked?.state !== "departed" && await absent(imported(here, "blocked", blocked.handoffId)));
    check("the unclaimed checkout is rolled back", far.git("worktree", "list", "--porcelain") === before);
  }
} catch (error) {
  check("offline handoff", false, error.message);
} finally {
  wire?.close();
  if (far) {
    await far.stop();
    rmSync(far.root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  }
  await near.stop();
  finish(near.root);
}
