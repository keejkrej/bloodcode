// Delegation and link authorization on two loopback servers with fresh homes and stand-in agents.
// usage: node permissions.mjs BLOODCODE [PORT]    uses PORT and the next port
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { check, finish, pause, until } from "../../../../tools/test-server.mjs";
import { openLab } from "./lab.mjs";
import { farAgent, linkCode } from "./far.mjs";
import { mcp } from "./mcp.mjs";

const [binary, port = "4691"] = process.argv.slice(2);
if (!binary) throw new Error("usage: node permissions.mjs BLOODCODE [PORT]");
const settings = { defaultModelSelection: { instanceId: "codex", model: "gpt-6-luna" } };
const near = await openLab(binary, port, { settings });
const there = `http://127.0.0.1:${+port + 1}`;
let far;
const denied = (answer) => Boolean(answer.failed || answer.refused);
const pair = async (access) => near.must("peerLinks.link", { url: there, access, pairingCode: await linkCode(there, far.server.token, access) });
const configure = (lab, enabled, project) => {
  const choice = { linkedEnvironmentsEnabled: enabled };
  return lab.must("server.updateSettings", { patch: project ? { projectSettingsOverrides: { [project]: choice } } : choice });
};
const listed = async (caller) => (await caller.ask("tools/list")).result.tools.map((t) => t.name);
const ownerOnly = async (caller) => {
  const tools = await listed(caller);
  return !tools.some((t) => /pairClient|pairLink|client[_-]pairing|pairing[_-]token/i.test(t))
    && denied(await caller.call("peerLinks.pairClient", {}))
    && denied(await caller.call("peerLinks.pairLink", { access: "read-only" }));
};
const pairing = "/api/peer-link/client-pairing";
const pairBody = { method: "POST", body: JSON.stringify({ clientLabel: "Lab", scopes: ["orchestration:read"] }) };
async function agentKey(server) {
  const auth = (server.http_headers ?? server.headers).Authorization;
  if (!auth?.startsWith("Bearer ")) throw new Error("the stand-in did not receive an agent credential");
  const headers = { authorization: auth, "content-type": "application/json" };
  const request = async (path, init) => {
    const r = await fetch(new URL(path, server.url), { ...init, headers });
    await r.body?.cancel();
    return r.status;
  };
  return await request("/api/auth/websocket-ticket/rpc", { method: "POST" }) === 401 && await request(pairing, pairBody) === 401;
}
const read = async (url, token, init) => {
  const response = await fetch(there + url, { ...init, headers: { authorization: "Bearer " + token, ...init?.headers } });
  await response.body?.cancel();
  return response.status;
};

async function projects(agent, target) {
  const second = join(far.root, "second");
  mkdirSync(second);
  await far.must("projects.mutate", { type: "project.create", commandId: "q", projectId: "q", title: "Dining", workspaceRoot: second });
  await far.create("private", "codex", { projectId: "q", runtimeMode: "approval-required" });
  const reader = await farAgent(there, far.server.token, "read-only");
  const edits = await farAgent(there, far.server.token, "auto-accept-edits");
  const full = await farAgent(there, far.server.token, "full-access");
  const narrow = await farAgent(there, far.server.token, "full-access", { "t3-mode-limit": "auto-accept-edits/default" });
  const launch = { projectId: "p", title: "Work", message: "HOLD linked" };
  const names = await listed(reader);
  check("a reader sees reads but no launch, import or settings tools", names.includes("t3_thread_read") && !["t3_thread_launch", "t3_thread_import", "t3_environment_preferences_update"].some((n) => names.includes(n)));
  check("a reader cannot invoke a hidden tool", denied(await reader.call("t3_thread_launch", launch)));
  check("a reader cannot send or change a queue", denied(await reader.call("t3_thread_send", { threadId: "private", message: "SAY x" })) && denied(await reader.call("t3_queue", { threadId: "private", action: "resume" })));
  check("a link cannot act as an owner session", (await read("/api/auth/websocket-ticket/rpc", full.token, { method: "POST" })) === 401);
  check("a known owner cannot use an app token as an agent", (await reader.raw({}, { authorization: "Bearer " + far.server.token })).status === 401);
  check("a linked client cannot forward a request", denied(await full.call("t3_project_list", { environmentId: (await near.describe()).environmentId })));
  check("project access initially covers the second project", (await reader.call("t3_project_read", { projectId: "q" })).title === "Dining");
  await far.must("server.updateSettings", { patch: { projectSettingsOverrides: { q: { defaultRuntimeMode: "unrecognized" } } } });
  const careful = await full.call("t3_thread_launch", { projectId: "q", title: "Unknown project mode" });
  check("an unknown project default requires approval on a full-access link", !!careful.threadId && (await far.read(careful.threadId)).thread.runtimeMode === "approval-required");
  const made = await narrow.call("t3_thread_launch", launch);
  const arrived = await far.settled(made.threadId, (p) => p.runs.at(-1)?.status === "running");
  check("a narrow caller on a full link keeps a limited origin", arrived.thread.linkOrigin?.access === "auto-accept-edits");
  const server = (await far.given(made.threadId)).servers["t3-code"];
  const onBehalf = mcp(server);
  check("even a full linked caller has no client-pairing tool", await ownerOnly(full));
  check("a task started through a link has no client-pairing tool or credential", await ownerOnly(onBehalf) && await agentKey(server));
  const available = await listed(onBehalf);
  check("the linked task keeps ordinary delegation and loses privileged tools", available.includes("delegate_task") && !["t3_environment_link", "t3_project_create", "schedule_task", "preview_open", "pull_request_create"].some((n) => available.includes(n)));
  check("the linked task cannot invoke a hidden tool", denied(await onBehalf.call("t3_environment_links")));
  check("the linked task stays in its project", denied(await onBehalf.call("t3_thread_read", { threadId: "private" })) && denied(await onBehalf.call("t3_thread_launch", { ...launch, projectId: "q" })));
  const allowed = await onBehalf.call("t3_project_list");
  check("the linked task sees only its project", allowed.projects?.length === 1 && allowed.projects[0].id === "p");
  const sub = await onBehalf.call("delegate_task", { mode: "wait", task: "SAY nested" });
  const nested = (await far.read(sub.childThreadId)).thread;
  check("a local descendant inherits the link and cannot widen it", nested.linkOrigin?.sessionId === arrived.thread.linkOrigin?.sessionId && nested.runtimeMode === "auto-accept-edits" && denied(await onBehalf.call("delegate_task", { task: "SAY wide", runtimeMode: "full-access" })));
  check("one limited link cannot change another's thread", denied(await edits.call("t3_thread_update", { threadId: made.threadId, action: "rename", title: "No" })));
  check("the originating link can change its own thread", (await narrow.call("t3_thread_update", { threadId: made.threadId, action: "rename", title: "Yes" })).title === "Yes");
  const heldWait = narrow.call("t3_thread_wait", { threadId: made.threadId, timeoutMs: 5000 });
  const childWait = onBehalf.call("t3_thread_wait", { threadId: made.threadId, timeoutMs: 5000 });
  await pause(250);
  check("the originating link can be revoked", await read("/oauth/mcp/revoke", "", { method: "POST", body: new URLSearchParams({ token: narrow.token }) }) === 200);
  far.go("linked");
  const withheld = (answer) => denied(answer) && !answer.status && !answer.runId && !answer.resultRun;
  check("a wait that ends right after revocation gives no held answer", withheld(await heldWait));
  check("the agent's held answer is withheld too", withheld(await childWait));
  check("the limited task loses its tools when the link is revoked", !(await listed(onBehalf)).length && denied(await onBehalf.call("delegate_task", { task: "SAY revoked" })));
  await configure(far, false, "q");
  const projects = await reader.call("t3_project_list");
  check("a project opt-out is applied to an open link before pagination", projects.projects?.length === 1 && projects.projects[0].id === "p" && !projects.nextCursor);
  check("the opt-out covers full links too", denied(await full.call("t3_project_read", { projectId: "q" })) && denied(await full.call("t3_thread_read", { threadId: "private" })));
  check("a disabled project is absent from thread listings and search", (await reader.call("t3_thread_list", { allProjects: true })).threads?.every((t) => t.threadId !== "private") && !(await reader.call("t3_thread_search", { query: "private" })).matches?.length);
  for (const route of ["history", "item", "stream"]) check("the project opt-out covers " + route, await read("/api/links/thread/" + route + "?thread=private", full.token) === 404);
  const held = await agent.call("delegate_task", { task: "HOLD permission\nSAY after suspension", target });
  const pending = (p) => p.subagents.find((t) => t.id === held.taskId);
  const pendingId = pending(await near.read("parent")).remoteChild.threadId;
  await far.settled(pendingId, (p) => p.runs.at(-1)?.status === "running");
  if (!await until(() => far.prompts().some((p) => p.thread === pendingId), 10_000)) throw new Error("the stand-in did not start");
  const before = far.prompts().length;
  const give = () => agent.call("delegate_task", { task: "SAY off", target });
  check("the receiving project can decline a delegated task", denied(await agent.call("delegate_task", { task: "SAY off", target: { ...target, projectId: "q" } })));
  await configure(near, false, "p");
  check("the sending project can decline a delegated task", denied(await give()) && denied(await agent.call("t3_project_list", { environmentId: target.environmentId })));
  await configure(near, true, "p");
  await configure(near, false);
  check("the sending preference overrides a project opt-in", denied(await give()) && !(await listed(agent)).includes("t3_environment_link"));
  check("local work remains available with linking off", (await agent.call("delegate_task", { mode: "wait", task: "SAY still local" })).status === "completed");
  far.go("permission");
  await far.settled(pendingId, (p) => p.runs.at(-1)?.status === "completed");
  await pause(1200);
  check("an opt-out suspends result collection without expiring the link", pending(await near.read("parent")).result == null);
  await configure(near, true);
  const resumed = await near.settled("parent", (p) => pending(p).result != null, 30_000);
  check("the pending result comes back after linking resumes", pending(resumed).status === "completed" && pending(resumed).result.includes("after suspension"));
  const feed = await fetch(there + "/api/links/thread/stream?thread=" + encodeURIComponent(made.threadId), { headers: { authorization: "Bearer " + reader.token }, signal: AbortSignal.timeout(10_000) });
  check("the enabled project can be streamed", feed.ok);
  await configure(far, false);
  await feed.arrayBuffer();
  check("the receiver closes an established stream", feed.bodyUsed);
  const refused = await reader.raw({ jsonrpc: "2.0", id: 33, method: "tools/list", params: {} });
  check("the receiver stops calls on established sessions", refused.status === 403 && refused.json?.error === "linked_environments_off");
  check("the disabled receiver declines delegated work", denied(await give()));
  check("the receiver stops link reads", await read("/api/links/thread/stream?thread=" + encodeURIComponent(made.threadId), reader.token) === 403);
  check("the receiver stops new pairing codes", await read("/api/auth/pairing-token", far.server.token, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ purpose: "peer-link", access: "read-only" }) }) === 403);
  check("the receiver stops link registration", await read("/oauth/mcp/register", "", { method: "POST", body: "{}" }) === 403);
  check("a stranger cannot read the pairing policy", await read(pairing, "", pairBody) === 401);
  check("the pairing route declines a browser first", await read(pairing, "", { ...pairBody, headers: { origin: there } }) === 403);
  const forbidden = await fetch(there + pairing, { ...pairBody, headers: { authorization: "Bearer " + full.token, "content-type": "application/json" } });
  const error = await forbidden.json();
  check("a disabled link returns the client's pairing error shape", forbidden.status === 403 && error._tag === "EnvironmentHttpForbiddenError" && !!error.message);
  check("refused remote tasks never reached a provider", far.prompts().length === before);
  await configure(far, true);
  check("turning links back on preserves the existing grant", (await reader.call("t3_project_read", { projectId: "p" })).title === "Kitchen");
  await pair("read-only");
  check("a read-only link can read but cannot delegate", (await agent.call("t3_project_list", { environmentId: target.environmentId })).projects?.length === 1 && denied(await give()));
}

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
  const phone = await fetch(there + "/api/auth/pairing-token", { method: "POST", headers: { authorization: "Bearer " + far.server.token, "content-type": "application/json" }, body: "{}" });
  if (!phone.ok) throw new Error("could not create the stand-in app code");
  const { credential } = await phone.json();
  const refused = await near.rpc("peerLinks.link", { url: there, access: "full-access", pairingCode: credential });
  check("an ordinary app code does not establish a machine link", refused._tag === "Failure" && !(await near.must("peerLinks.names", {})).links.length);
  check("the pairing code is absent from the failure", !JSON.stringify(refused).includes(credential));
  const toolOverrides = { mcpServers: { db: false }, skills: { quiet: false } };
  const agent = await near.agent("parent", "codex", { toolOverrides });
  check("a local agent has no client-pairing tool or credential", await ownerOnly(agent) && await agentKey(agent.servers["t3-code"]));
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
  check("a limited link cannot pair clients", (await near.must("peerLinks.pairClient", { environmentId })).type === "unsupported");
  await far.must("server.updateSettings", { patch: { projectSettingsOverrides: { p: { providerInstances: { codex: { enabled: false } } } } } });
  check("the receiving project's disabled provider cannot start a child", denied(await agent.call("delegate_task", { task: "SAY off", target })));
  await far.must("server.updateSettings", { patch: { projectSettingsOverrides: { p: null } } });
  await projects(agent, target);
  await pair("full-access");
  const client = await near.must("peerLinks.pairClient", { environmentId });
  const link = await near.must("peerLinks.pairLink", { environmentId, access: "read-only" });
  check("an authorized owner can request separate app and link codes", client.type === "credential" && link.type === "credential" && link.credential !== client.credential);
  check("the owner's app code still cannot establish a link", (await near.rpc("peerLinks.link", { url: there, access: "full-access", pairingCode: client.credential }))._tag === "Failure");
  check("the separate link code grants only its access level", (await near.must("peerLinks.link", { url: there, access: "read-only", pairingCode: link.credential })).access === "read-only");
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
