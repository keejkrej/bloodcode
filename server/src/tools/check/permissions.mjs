// Delegation and link authorization on two loopback servers with fresh homes and stand-in agents.
// usage: node permissions.mjs BLOODCODE [PORT]    uses PORT and the next port
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { check, finish } from "../../../../tools/test-server.mjs";
import { openLab } from "./lab.mjs";
import { linkCode } from "./far.mjs";

const [binary, port = "4691"] = process.argv.slice(2);
if (!binary) throw new Error("usage: node permissions.mjs BLOODCODE [PORT]");
const settings = { defaultModelSelection: { instanceId: "codex", model: "gpt-6-luna" } };
const near = await openLab(binary, port, { settings });
const there = `http://127.0.0.1:${+port + 1}`;
let far;
const denied = (answer) => Boolean(answer.failed || answer.refused);
const pair = async (access) => near.must("peerLinks.link", { url: there, access, pairingCode: await linkCode(there, far.server.token, access) });

// Model a provider turn that ended while its run still exists. Keep the same live agent credential
// throughout. Only the provider-turn projection in our throwaway database changes.
async function betweenTurns(agent, target) {
  const file = ["statev2.sqlite", "state.sqlite"].map((n) => join(near.home, "userdata", n)).find((p) => existsSync(p));
  const db = new DatabaseSync(file);
  db.exec("PRAGMA busy_timeout = 8000");
  const saved = db.prepare("SELECT provider_turn_id FROM orchestration_v2_projection_provider_turns WHERE thread_id = ? AND status = 'running'").get("parent");
  const set = db.prepare("UPDATE orchestration_v2_projection_provider_turns SET status = ? WHERE provider_turn_id = ?");
  try {
    if (set.run("completed", saved.provider_turn_id).changes !== 1) throw new Error("Missing test turn");
    const here = await agent.call("delegate_task", { task: "SAY too early" });
    const away = await agent.call("delegate_task", { task: "SAY too early", target });
    check("an active run without a current provider turn cannot delegate locally", denied(here));
    check("the same guard holds before a remote launch", denied(away));
    check("no child ran or was recorded", !far.prompts().length && !(await near.read("parent")).subagents.length);
  } finally {
    set.run("running", saved.provider_turn_id);
    db.close();
  }
}

try {
  far = await openLab(binary, +port + 1, { settings });
  const environmentId = (await far.describe()).environmentId;
  const target = { environmentId, projectId: "p", providerInstanceId: "codex", model: "gpt-6-luna" };
  const toolOverrides = { mcpServers: { db: false }, skills: { quiet: false } };
  const agent = await near.agent("parent", "codex", { toolOverrides });
  check("a known environment id alone grants no permission", denied(await agent.call("delegate_task", { task: "SAY too early", target })));
  await pair("auto-accept-edits");
  await betweenTurns(agent, target);
  const local = await agent.call("delegate_task", { task: "SAY local", mode: "wait" });
  check("a running provider turn can still delegate locally", local.status === "completed");
  const child = (await near.read(local.childThreadId)).thread;
  check("the local child keeps disabled tools and skills", child.toolOverrides?.mcpServers?.db === false && child.toolOverrides?.skills?.quiet === false);
  const away = await agent.call("delegate_task", { task: "SAY away", mode: "wait", target });
  check("the approved link can start a task", away.status === "completed", away.failed);
  const task = (await near.read("parent")).subagents.find((t) => t.id === away.taskId);
  const remote = (await far.read(task.remoteChild.threadId)).thread;
  check("the link limits the remote task", remote.runtimeMode === "auto-accept-edits" && remote.linkOrigin?.access === "auto-accept-edits");
} catch (error) {
  check("the authorization checks completed", false, error.message);
} finally {
  if (far) {
    await far.stop();
    rmSync(far.root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  }
  await near.stop();
  finish(near.root);
}
