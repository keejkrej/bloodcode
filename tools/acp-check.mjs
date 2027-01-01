// Through the same RPCs as Add provider. No network, installed agent or model required.
// usage: node tools/acp-check.mjs BINARY PORT [--v2]
import fs from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { check, finish, makeRoot, startServer, until } from "./test-server.mjs";

const args = ["acp", " two words ", "$(literal) ; & |", "", 'a "quote"', "C:\\my path\\"];
const agentId = "test-agent";
const instanceId = "acpRegistry_test";
const method = 'test-"method"';
const sessionId = "local-session";

async function agent() {
  if (JSON.stringify(process.argv.slice(3)) !== JSON.stringify(args)) process.exit(2);
  const v2 = process.env.ACP_TEST_VERSION === "2";
  const send = (o) => console.log(JSON.stringify({ jsonrpc: "2.0", ...o }));
  const note = (data) => fs.appendFileSync(process.env.ACP_TEST_LOG, JSON.stringify(data) + "\n");
  const config = { permissionMode: "bypassPermissions", model: "small", thinkingEffort: "low" };
  const options = () => ({
    configOptions: Object.entries(config).map(([id, currentValue], i) => ({
      type: "select", [v2 ? "configId" : "id"]: id, name: id, currentValue, category: ["_permission", "model", "thought_level"][i],
      options: [["default", "bypassPermissions"], ["small", "large"], ["low", "high"]][i].map((value) => ({ name: value, value })),
    })),
  });
  const update = (sessionUpdate, data) => send({ method: "session/update", params: { sessionId, update: { sessionUpdate, ...data } } });
  let signedIn = false;
  let loginId, browser = false;
  for await (const line of createInterface({ input: process.stdin })) {
    const { id, method: op, params: p, result } = JSON.parse(line);
    if (id === "browser-request") {
      if (!loginId || result.action !== "accept") throw Error("missing browser consent");
      send({ id: loginId, result: {} });
      continue;
    }
    const reply = (result) => send({ id, result });
    note({ op, cwd: process.cwd(), id });
    if (op === "initialize") {
      const info = { name: "test", version: "1.2.3" };
      browser = !!(v2 ? p.capabilities : p.clientCapabilities)?.elicitation?.url;
      const authMethods = [method, "browser", "key"].map((id) =>
        ({ [v2 ? "methodId" : "id"]: id, name: "Test " + id, type: id === "key" ? "env_var" : "agent" }));
      if (v2 && (p.protocolVersion !== 2 || !p.info || !p.clientInfo)) throw Error("not negotiating");
      reply(v2 ? { protocolVersion: 2, info, capabilities: { session: { options: {} } }, authMethods }
        : { protocolVersion: 1, agentInfo: info, agentCapabilities: { loadSession: true }, authMethods });
    } else if (op === "session/options" && v2) {
      reply(options());
    } else if (op === (v2 ? "auth/login" : "authenticate")) {
      if (p.methodId === "browser" && browser) {
        loginId = id;
        send({ id: "browser-request", method: "elicitation/create", params: {
          mode: "url", elicitationId: "test-consent", message: "Sign in", url: "https://example.test/authorize",
        } });
        continue;
      }
      if (p.methodId !== method) throw Error("wrong method");
      signedIn = true;
      reply({});
    } else if (op === "session/new" || op === (v2 ? "session/resume" : "session/load")) {
      if (!signedIn) { send({ id, error: { code: -32000, message: "Authentication required" } }); continue; }
      if (op === "session/load") update("agent_message_chunk", { content: { type: "text", text: "REPLAY" } });
      update("available_commands_update", { availableCommands: [
        { name: "test-command", description: "Test", input: { hint: "argument" } }, { name: "$demo", description: "A skill" },
      ] });
      reply({ sessionId, ...options() });
    } else if (op === "session/set_config_option") {
      if (v2 && p.type !== "id") throw Error("missing config type");
      config[p.configId] = p.value;
      reply(options());
    } else if (op === "session/prompt") {
      note({ prompt: p.prompt[0].text, config });
      if (config.permissionMode !== "default") throw Error("prompt sent before supervision");
      if (v2) {
        reply({});
        update("state_update", { state: "running" });
        update("agent_message", { messageId: "answer", content: [{ type: "text", text: "Hello " }] });
      } else update("agent_message_chunk", { content: { type: "text", text: "Hello " } });
      update("agent_message_chunk", { messageId: "answer", content: { type: "text", text: "from ACP" } });
      const end = { stopReason: "end_turn", usage: { inputTokens: 10, outputTokens: 3, totalTokens: 13 } };
      if (v2) update("state_update", { state: "idle", ...end });
      else reply(end);
    } else throw Error("unexpected method " + op);
  }
}

async function run(binary, port, generation) {
  const v2 = generation === "--v2";
  const { root, repo, home } = makeRoot();
  const user = path.join(root, "user");
  fs.mkdirSync(user);
  const log = path.join(root, "calls.jsonl");
  const calls = () => fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n").map(JSON.parse) : [];
  const settings = { providerInstances: { codex: { driver: "codex", enabled: false }, claudeAgent: { driver: "claudeAgent", enabled: false } } };
  const extra = { HOME: user, USERPROFILE: user, T3CODE_HOME: path.join(root, "reference"), CODEX_HOME: path.join(user, ".codex"), CLAUDE_CONFIG_DIR: path.join(user, ".claude") };
  const cache = path.join(home, "caches", "acp-registry");
  fs.mkdirSync(cache, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(cache, "registry.json"), JSON.stringify({ version: "1.0.0", agents: [
    { id: agentId, name: "Test Agent", description: "An offline test.", version: "1.2.3", authors: ["Example"],
      distribution: { npx: { package: "@test/agent@1.2.3", env: { EXAMPLE: "not in metadata" } } } },
  ] }), { mode: 0o600 });
  const start = () => startServer(binary, port, { root, home, settings, extra, callTimeoutMs: 30000 });
  let server = await start();
  try {
    const rpc = async (tag, payload) => {
      const result = await server.call(tag, payload);
      if (result._tag !== "Success") throw Error(tag + " failed: " + JSON.stringify(result));
      return result.value;
    };
    const catalog = await rpc("server.searchAcpRegistry", { query: "example test", limit: 512 });
    check("registry search returns compatible metadata only", catalog.agents.length === 1 && catalog.agents[0].id === agentId
      && catalog.agents[0].distribution === "npx" && !JSON.stringify(catalog).includes("not in metadata"), catalog);
    const invalid = await server.call("server.prepareAcpRegistryAgent", { agentId: "../other" });
    check("preparation rejects non-IDs", invalid._tag === "Failure" && JSON.stringify(invalid).includes("agent_not_configured"), invalid);
    const config = { source: "local", commandPath: process.execPath, commandArgs: [import.meta.filename, "--agent", ...args], authMethodId: method };
    const instance = { driver: "acpRegistry", displayName: "Local test", enabled: true, config,
      environment: [{ name: "ACP_TEST_LOG", value: log }, { name: "ACP_TEST_VERSION", value: v2 ? "2" : "1" }] };
    const create = (provider) => ({ patch: {}, providerInstanceMutation: { operation: "create", instanceId, instance: provider } });
    const bad = await server.call("server.updateSettings", create({ ...instance, config: { ...config, commandArgs: [false] } }));
    check("malformed arguments are rejected", bad._tag === "Failure", bad._tag);
    await rpc("server.updateSettings", create(instance));
    const status = async () => (await rpc("server.refreshProviders", { fresh: true })).providers.find((p) => p.instanceId === instanceId);
    const health = await status();
    check("the literal command handshakes under the named instance", health?.status === "ready" && health?.version === "1.2.3"
      && health.displayName === instance.displayName && calls().every((c) => c.op === "initialize" || (v2 && c.op === "session/options")), health);
    if (v2) check("session/options lists models before a prompt", health.models.some((m) => m.slug === "large"));
    const auth = server.stream("provider.auth.subscribe", { instanceId });
    const phase = (name) => until(() => auth.got.at(-1)?.phase === name && auth.got.at(-1), 10000);
    const idle = await phase("idle");
    check("only agent login methods are offered for browser sign-in", health.setup.canAuthenticate
      && idle?.methods.map(({ id }) => id).join() === [method, "browser"].join(), idle);
    const sign = () => rpc("provider.auth.start", { instanceId, methodId: "browser", callbackMode: "client" });
    const respond = (flowId, interactionId) => server.call("provider.auth.respond",
      { instanceId, flowId, interactionId, response: { type: "browser", action: "accept" } });
    const begun = await sign();
    const waiting = await phase("waiting");
    check("browser sign-in waits for consent", waiting?.flowId === begun.flowId && waiting?.interaction?.requiresConsent
      && waiting.interaction.url === "https://example.test/authorize", waiting);
    check("a stale interaction cannot approve sign-in", (await respond(begun.flowId, "old"))._tag === "Failure");
    const accepted = await respond(begun.flowId, "test-consent");
    const done = await phase("succeeded");
    check("explicit consent completes browser sign-in", accepted._tag === "Success" && done?.authorizationUrl === null, done);
    const again = await sign();
    await phase("waiting");
    await rpc("provider.auth.cancel", { instanceId, flowId: again.flowId });
    check("cancellation invalidates the consent request", !!await phase("cancelled")
      && (await respond(again.flowId, "test-consent"))._tag === "Failure");
    auth.stop();
    const threadId = "acp-thread";
    let n = 0;
    const order = (type, options) => rpc("orchestration.dispatchCommand", { type, commandId: "c" + ++n, threadId, createdBy: "user", creationSource: "web", ...options });
    await rpc("projects.mutate", { type: "project.create", projectId: "p", commandId: "p", title: "Test", workspaceRoot: repo });
    await order("thread.create", { projectId: "p", title: "ACP test", modelSelection: { instanceId, model: "large", options: [{ id: "reasoningEffort", value: "high" }] },
      runtimeMode: "approval-required", interactionMode: "default", branch: null, worktreePath: null });
    for (const turn of [1, 2]) {
      await order("message.dispatch", { messageId: "m" + turn, text: "Step " + turn, dispatchMode: { type: "start_immediately" }, attachments: [] });
      const state = await until(async () => {
        const p = await rpc("orchestration.getThreadProjection", { threadId });
        return ["failed", "completed"].includes(p.runs[turn - 1]?.status) && p;
      });
      const record = calls().filter((c) => c.prompt).at(-1);
      check("turn " + turn + " authenticates, applies permission/model settings and streams the answer", state?.runs[turn - 1].status === "completed"
        && JSON.stringify(state).includes("Hello from ACP") && !JSON.stringify(state).includes("REPLAY")
        && record?.config.permissionMode === "default" && record.config.model === "large" && record.config.thinkingEffort === "high", { run: state?.runs[turn - 1], record });
      if (turn === 1) {
        const model = (await status())?.models.find((m) => m.slug === "large");
        check("the learned model and reasoning choices survive a refresh", model?.capabilities.optionDescriptors[0]?.id === "reasoningEffort", model);
        const offers = async (cwd) => (await rpc("server.refreshProviders", { instanceId, cwd, workspaceSnapshotsOnDemand: true })).providers[0]?.workspaceSnapshots;
        const folder = (await offers(repo))?.[0];
        check("agent commands and skills stay with their workspace", folder?.slashCommands[0]?.name === "test-command" && folder?.skills[0]?.path === "acp://skill/demo"
          && (await offers(user))?.length === 0, folder);
        await server.stop();
        server = await start();
      }
    }
    check("a restarted server loads the saved ACP session", calls().some((c) => c.op === (v2 ? "session/resume" : "session/load")) && calls().filter((c) => c.prompt).length === 2);
  } finally { await server.stop(); }
  finish(root);
}

if (process.argv[2] === "--agent") await agent();
else await run(...process.argv.slice(2));
