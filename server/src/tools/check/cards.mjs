// The card in which an agent asks for a link, every way it can end, and the settings an agent may
// change. usage: node cards.mjs T3 [PORT]
import { comparePairs } from "./pairs.mjs";
import { linkCode } from "./far.mjs";
import { check, pause } from "../../../../tools/test-server.mjs";

await comparePairs("cards", "4551", async ({ name, keep, a, b, it, there }) => {
  const agents = Object.fromEntries(await Promise.all(["asks", "stops", "archives", "ends", "shy"].map(async (p) => [p, await a.agent(p, "codex", p === "shy" ? { runtimeMode: "approval-required" } : {})])));
  const ask = (who, input) => agents[who].call("t3_environment_link", input);
  const answer = (threadId, turnItemId, reply) => a.rpc("peerLinks.answerRequest", { threadId, turnItemId, answer: reply }).then((e) => (e._tag === "Success" ? ["done", e.value ?? null] : (e.cause?.map((c) => [c._tag, c.error?._tag, c.error?.reason]) ?? e)));
  const cards = async (threadId) => (await a.read(threadId)).turnItems.filter((i) => i.type === "link_request").map(({ id, ordinal, runId, nodeId, providerThreadId, providerTurnId, ...rest }) => ({ ...rest, own: [ordinal > 0, runId !== null, nodeId !== null, providerThreadId !== null, providerTurnId !== null] }));
  const told = async (threadId) => (await a.read(threadId)).messages.filter((m) => m.id.startsWith("message:link-request:")).map((m) => [m.text, m.notification, m.createdBy, m.creationSource]);
  const code = (access) => linkCode(there, b.server.token, access);

  keep("both", await ask("asks", { url: there, environmentId: it }));
  const plain = await ask("asks", {});
  keep("asked for any", { ...plain, turnItemId: typeof plain.turnItemId });
  keep("declined", await answer("asks", plain.turnItemId, { type: "decline" }));
  keep("declined twice", await answer("asks", plain.turnItemId, { type: "decline" }));
  keep("no such card", await answer("asks", "nope", { type: "decline" }));
  keep("no such thread", await answer("nope", plain.turnItemId, { type: "decline" }));
  const known = keep("asked", await ask("asks", { environmentId: it, reason: "To bake there", requestedAccess: "auto", clientRequestId: "k 1" }));
  keep("asked again", await ask("asks", { environmentId: it, clientRequestId: "k 1" }));
  keep("not linked yet", await answer("asks", known.turnItemId, { type: "use-existing", environmentId: it }));
  keep("asked after it failed", await ask("asks", { environmentId: it, clientRequestId: "k 1" }));
  const bad = await ask("asks", { url: there, reason: "x" });
  keep("a wrong code", await answer("asks", bad.turnItemId, { type: "link", urls: [there], access: "auto", pairingCode: "WRONGCODE" }));
  // Older cards for the same machine and access end with the link; others stay.
  const older = [];
  for (const input of [{ environmentId: it, requestedAccess: "auto" }, { environmentId: it }, { environmentId: "else", requestedAccess: "auto" }]) older.push(await ask("asks", input));
  const last = await ask("asks", { environmentId: it, requestedAccess: "auto", hint: "attic" });
  const secret = await code("auto");
  keep("linked", await answer("asks", last.turnItemId, { type: "link", environmentId: it, urls: [there], access: "auto", pairingCode: secret }));
  keep("already linked", await ask("asks", { environmentId: it }).then((r) => ({ ...r, label: typeof r.label })));
  const late = older[1].turnItemId;
  keep("with the link there is", await answer("asks", late, { type: "use-existing", environmentId: it }));
  const kept = await cards("asks");
  keep("the cards", kept.map((c) => ({ ...c, linkedLabel: typeof c.linkedLabel })));
  keep("what the agent heard", await told("asks"));
  check(`${name}: the code is nowhere`, !JSON.stringify([kept, await a.read("asks"), a.log()]).includes(secret));

  // Whoever ends a thread ends its cards, and nobody is told.
  await ask("stops", { hint: "vps" });
  await a.command("stops", "thread.stop", {});
  await a.settled("stops", (p) => p.runs.at(-1).status !== "running");
  keep("stopped", [await cards("stops"), await told("stops")]);
  keep("asked by nobody", await ask("stops", { hint: "vps" }));
  const open = await ask("archives", { hint: "vps" });
  a.go("end-archives");
  await a.settled("archives", (p) => p.runs.at(-1).status === "completed");
  await a.command("archives", "thread.archive", {});
  keep("archived", [await cards("archives"), await told("archives")]);
  keep("answered once archived", await answer("archives", open.turnItemId, { type: "decline" }));
  // The answer may come long after the turn that asked.
  const later = await ask("ends", { hint: "vps" });
  a.go("end-ends");
  await a.settled("ends", (p) => p.runs.at(-1).status === "completed");
  keep("answered later", await answer("ends", later.turnItemId, { type: "decline" }));
  keep("a turn of its own", (await a.settled("ends", (p) => p.runs.length === 2 && p.runs[1].status === "completed")).runs.map((r) => r.status));

  const change = (who, input) => agents[who].call("t3_environment_preferences_update", input);
  keep("changed here", await change("asks", { environmentName: "Attic", newWorktreesStartFromOrigin: true, backgroundActivity: { profile: "battery-saver" }, sourceControlWritingStyle: { mode: "custom", customInstructions: "Be brief." } }));
  keep("cleared", await change("asks", { environmentName: "" }));
  keep("nothing changed", await change("asks", {}));
  keep("not allowed", await change("shy", { environmentName: "Mine" }));
  keep("read back", (await agents.shy.call("t3_environment_read", {})).preferences);
  keep("not over a narrow link", await change("asks", { environmentId: it, environmentName: "Yours" }));
  await a.rpc("peerLinks.link", { url: there, access: "full-access", pairingCode: await code("full-access") });
  keep("not over a link", await change("asks", { environmentId: it, environmentName: "Yours" }));
  keep("a wrong value", await change("asks", { defaultThreadEnvMode: "cloud" }));
  await pause(200);
});
