// Asks the endpoint for everything a client of any age may send, and much that none should.
// `compare.mjs` runs it against the official server and ours.
import { until } from "../../../../tools/test-server.mjs";

const J = (method, params, id = 5) => ({ jsonrpc: "2.0", ...(id !== null && { id }), method, ...(params && { params }) });
const init = (protocolVersion) => J("initialize", { protocolVersion, capabilities: {}, clientInfo: { name: "x", version: "1" } });
const use = (name, args = {}, more = {}) => J("tools/call", { ...more, name, arguments: args });
const LATEST = "2026-07-28";

/** `keep(name, answer)` stores an answer and returns it. */
export async function askEndpoint(lab, keep, kind) {
  const id = `protocol-${kind}`;
  const agent = await lab.agent(id, kind);
  await until(() => lab.prompts().some((p) => p.thread === id));
  keep("instructions", lab.prompts().find((p) => p.thread === id).context);
  keep("capabilities", await agent.call("orchestrator_capabilities"));
  const server = agent.servers["t3-code"];
  const always = { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: (server.http_headers ?? server.headers).Authorization };
  const go = async (name, body, headers = {}, { method = "POST", at = server.url } = {}) => {
    const answer = await fetch(at, { method, headers: { ...always, ...headers }, ...(body !== undefined && { body: typeof body === "string" ? body : JSON.stringify(body) }) });
    // A stream stays open, so only what comes at once counts.
    const text = await Promise.race([answer.text(), new Promise((r) => setTimeout(r, 1500, "(open)"))]);
    return keep(name, { status: answer.status, session: answer.headers.has("mcp-session-id"), challenge: answer.headers.get("www-authenticate"), cors: answer.headers.get("access-control-allow-origin"), text }) && answer.headers.get("mcp-session-id");
  };
  await go("no credential", J("ping"), { authorization: "" });
  await go("a wrong credential", J("ping"), { authorization: "Bearer nope" });
  await go("a credential like a client's", J("ping"), { authorization: "Bearer a.b" });
  await go("another kind of credential", J("ping"), { authorization: "Basic abc" });
  await go("another origin", init("2025-06-18"), { origin: "http://evil.example" });
  await go("its own origin", init("2025-06-18"), { origin: new URL(server.url).origin });
  await go("a browser asking first", undefined, { origin: "http://evil.example", "access-control-request-method": "POST" }, { method: "OPTIONS" });
  await go("no session", J("tools/list"), { "mcp-protocol-version": "2025-06-18" });
  await go("an unknown session", J("tools/list"), { "mcp-session-id": "nope", "mcp-protocol-version": "2025-06-18" });
  for (const version of ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25", LATEST, "2030-01-01"]) await go(`initialize ${version}`, init(version));

  // The newest protocol has no sessions: every request says who asks.
  const latest = (method, name) => ({ "mcp-protocol-version": LATEST, "mcp-method": method, ...(name && { "mcp-name": name }) });
  const _meta = { "io.modelcontextprotocol/protocolVersion": LATEST, "io.modelcontextprotocol/clientInfo": { name: "x", version: "1" }, "io.modelcontextprotocol/clientCapabilities": {} };
  await go("latest: initialize", init(LATEST), latest("initialize"));
  await go("latest: discover", J("server/discover", { _meta }), latest("server/discover"));
  await go("latest: list without meta", J("tools/list"), latest("tools/list"));
  await go("latest: list without headers", J("tools/list", { _meta }));
  await go("latest: call", use("t3_thread_list", { threadIds: undefined, titleContains: "nothing has this title" }, { _meta }), latest("tools/call", "t3_thread_list"));
  await go("latest: call by another name", use("t3_thread_list", {}, { _meta }), latest("tools/call", "other"));
  await go("latest: a notification", J("notifications/roots/list_changed", undefined, null), latest("notifications/roots/list_changed"));

  const session = (await agent.open()).headers["mcp-session-id"];
  const held = { "mcp-session-id": session, "mcp-protocol-version": "2025-06-18" };
  await go("broken JSON", "{", held);
  await go("ping", J("ping"), held);
  await go("an unknown method", J("what/ever"), held);
  await go("initialized", J("notifications/initialized", undefined, null), held);
  await go("cancelled", J("notifications/cancelled", { requestId: 5 }, null), held);
  await go("several at once", [J("ping"), J("ping", undefined, 6)], held);
  await go("prompts", J("prompts/list"), held);
  await go("resources", J("resources/list"), held);
  await go("templates", J("resources/templates/list"), held);
  await go("accepts text", J("ping"), { ...held, accept: "text/plain" });
  await go("accepts only JSON", J("ping"), { ...held, accept: "application/json" });
  await go("no such tool", use("nope"), held);
  await go("an unknown argument", use("t3_thread_list", { foo: 1 }), held);
  await go("a wrong argument", use("t3_thread_list", { limit: "x" }), held);
  await go("a missing argument", use("delegate_task"), held);
  await go("a failing call", use("task_status", { taskId: "nope" }), held);
  await go("GET", undefined, { ...held, accept: "text/event-stream" }, { method: "GET" });
  await go("GET without a session", undefined, { accept: "text/event-stream" }, { method: "GET" });
  await go("PUT", "{}", held, { method: "PUT" });
  await go("DELETE", undefined, held, { method: "DELETE" });
  await go("after DELETE", J("ping"), held);
  await go("a path below", J("ping"), {}, { at: `${server.url}/x` });
  lab.go(`end-${id}`);
  await lab.settled(id, (p) => p.runs[0].status === "completed");
  const later = { "mcp-session-id": await go("after the turn", init("2025-06-18")), "mcp-protocol-version": "2025-06-18" };
  await go("after the turn: a change", use("t3_thread_update", { action: "rename", title: "x" }), later);
}
