// The agent of one server works on another it is linked with. usage: node peers.mjs T3 [PORT]
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { comparePairs } from "./pairs.mjs";
import { check, until } from "../../../../tools/test-server.mjs";

await comparePairs("peers", "4511", async ({ name, got, keep, a, b, here, there, me, it, linked }) => {
  const secrets = () => readdirSync(join(a.home, "userdata", "secrets")).filter((f) => f.startsWith("peer-link-"));
  const agent = await a.agent("near");
  await b.create("careful", "codex", { runtimeMode: "approval-required" });
  const on = (tool, input = {}) => agent.call(tool, { ...input, environmentId: it });

  // Before there is a link.
  keep("nothing linked", await agent.call("t3_environment_links").then((l) => [l.environmentId === me, l.links, l.notListed]));
  keep("not linked", await on("t3_thread_list", { allProjects: true }));
  keep("wrong code", (await a.rpc("peerLinks.link", { url: there, access: "full-access", pairingCode: "ABCDEFGHJKLM" })).cause);
  keep("bad address", (await a.rpc("peerLinks.link", { url: "http://192.0.2.1:9", access: "full-access", pairingCode: "ABCDEFGHJKLM" })).cause);
  keep("silent address", (await a.rpc("peerLinks.link", { url: "http://127.0.0.1:9", access: "full-access", pairingCode: "ABCDEFGHJKLM" })).cause);
  keep("itself", (await a.rpc("peerLinks.link", { url: here, access: "full-access", pairingCode: "ABCDEFGHJKLM" })).cause);
  keep("another machine", (await a.rpc("peerLinks.link", { url: there, access: "full-access", pairingCode: "ABCDEFGHJKLM", expectedEnvironmentId: "e-other", expectedLabel: "Attic" })).cause);

  // The link, once with little access and once with all.
  const small = keep("a small link", await linked("read-only"));
  keep("one key", secrets().length);
  keep("read only", [await on("t3_thread_send", { threadId: "careful", message: "SAY x" }), (await on("t3_thread_list", { allProjects: true })).threads?.map((t) => t.threadId)]);
  const old = secrets()[0];
  await linked("full-access");
  keep("one key again", [secrets().length, secrets()[0] !== old]);
  const token = readFileSync(join(a.home, "userdata", "secrets", secrets()[0]), "utf8");
  keep("listed", (await a.rpc("peerLinks.list", {})).value);
  keep("names", (await a.rpc("peerLinks.names", {})).value);
  keep("the agent sees", await agent.call("t3_environment_links"));
  keep("small one is over", small._tag);

  // Tools on the other machine.
  keep("capabilities", await on("orchestrator_capabilities").then((c) => [c.environmentId === it, c.parentThreadId, c.runtimeMode]));
  keep("projects", (await on("t3_project_list")).projects?.map((p) => p.title));
  keep("environment", (await on("t3_environment_read")).environmentId === it);
  keep("its own id", await agent.call("t3_thread_read", { threadId: "near", environmentId: me }).then((r) => r.thread?.threadId));
  const launch = { projectId: "p", title: "Over there", message: "SAY hello-far", clientRequestId: "k" };
  const made = await on("t3_thread_launch", launch);
  keep("launch", [Object.keys(made).sort(), made.link?.includes(it), made.projectId]);
  keep("launch again", (await on("t3_thread_launch", launch)).threadId === made.threadId);
  const waited = await until(async () => { const w = await on("t3_thread_wait", { threadId: made.threadId, timeoutMs: 20_000 }); return !w.timedOut && w; }, 25_000);
  keep("wait", [waited.status, waited.timedOut]);
  keep("read", (await on("t3_thread_read", { threadId: made.threadId })).items?.map((i) => i.text));
  keep("send", await on("t3_thread_send", { threadId: made.threadId, message: "SAY more" }).then((s) => [s.threadId === made.threadId, Object.keys(s).includes("environmentId")]));
  await until(async () => (await b.read(made.threadId)).runs.length > 1, 8000);
  const there1 = await b.read(made.threadId);
  keep("the thread there", { runtimeMode: there1.thread.runtimeMode, access: there1.thread.linkOrigin?.access, sender: there1.messages.filter((m) => m.role === "user").map((m) => [m.linkedSender?.threadId, m.linkedSender?.title, m.linkedSender?.environmentId === me]) });
  keep("rename", (await on("t3_thread_update", { threadId: made.threadId, action: "rename", title: "Renamed" })).title);
  keep("no such thread", await on("t3_thread_read", { threadId: "nope" }));
  keep("too long a wait", await on("t3_thread_wait", { threadId: made.threadId, timeoutMs: 99_000 }));
  keep("bind", await on("schedule_task", { projectId: "p", prompt: "x", schedule: { type: "interval", everyMs: 3_600_000 }, bindToCurrentThread: true }));
  const project = await on("t3_project_create", { title: "Far project", workspaceRoot: b.work });
  keep("project made there", [project.title, (await b.must("orchestration.getArchivedShellSnapshot", {})) !== undefined]);

  // An agent that may do less here may do less there.
  const shy = await a.agent("shy", "codex", { runtimeMode: "approval-required" });
  const by = (tool, input) => shy.call(tool, { ...input, environmentId: it });
  keep("shy project", await by("t3_project_delete", { projectId: "p" }));
  keep("shy launch", await by("t3_thread_launch", { ...launch, runtimeMode: "full-access" }));
  keep("shy send", await by("t3_thread_send", { threadId: made.threadId, message: "SAY x" }));
  keep("shy unlink", await shy.call("t3_environment_unlink", { environmentId: it }));

  // Its key is nowhere but in its file.
  const sayings = JSON.stringify([got, a.log(), a.server.output?.() ?? ""]) + JSON.stringify(await a.must("server.getConfig", {}));
  check(`${name}: the key is in no answer or log`, token.length > 20 && !sayings.includes(token));

  // The other side goes away, comes back, and ends the link.
  await b.server.stop();
  keep("away", await on("t3_thread_list", { allProjects: true }));
  keep("listed as away", (await agent.call("t3_environment_links")).links?.map((l) => l.status));
  await b.restart();
  keep("back", (await until(async () => { const l = await on("t3_thread_list", { allProjects: true }); return l.threads && l; }, 15_000))?.threads?.map((t) => t.threadId).includes("careful"));
  await fetch(`${there}/oauth/mcp/revoke`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: `token=${encodeURIComponent(token)}` });
  keep("ended there", await on("t3_thread_list", { allProjects: true }));
  keep("says why", (await agent.call("t3_environment_links")).links?.map((l) => [l.status, l.lastError]));
  await linked("approval-required");
  keep("wider than the link", await on("t3_thread_launch", { ...launch, runtimeMode: "full-access", clientRequestId: "w" }));
  keep("unlink", await agent.call("t3_environment_unlink", { environmentId: it }));
  keep("unlink again", (await a.rpc("peerLinks.unlink", { environmentId: it })).value);
  keep("no key left", secrets());
  const mine = await linked("full-access", here);
  keep("code for another", mine.cause);
});
