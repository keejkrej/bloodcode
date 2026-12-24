// The second part of accounts-check.mjs: signing in and out of one of several accounts, and the
// accounts of an invented T3 Code. Every page and code here is the stand-in's own.
import fs from "node:fs";
import path from "node:path";
import { check, pause, until } from "./test-server.mjs";

export async function signIn({ server, providers, noted, say, said, mail, HOMES, user, notes, root }) {
  const login = (id) => path.join(user, ...HOMES[id]);
  const approve = path.join(notes, "approve");
  const watch = (instanceId) => { const s = server.stream("provider.auth.subscribe", { instanceId }); return { ...s, now: () => s.got.at(-1), phase: (phase) => until(() => s.got.at(-1)?.phase === phase && s.got.at(-1), 15000) }; };
  const auth = (call, input) => server.call(`provider.auth.${call}`, input);
  const why = (exit) => exit.cause?.[0]?.error?.detail;
  const others = async (id) => Object.entries(await providers()).filter(([k]) => k !== id && mail[k]).every(([k, p]) => p.auth.email === mail[k]);
  const all = await providers();
  check("both providers offer to sign in", all.codex_2.setup.canAuthenticate && all.claudeAgent.setup.canAuthenticate && !all.codex.setup.canInstall);

  // ---- Codex
  const two = watch("codex_2");
  const first = await until(() => two.now(), 5000);
  check("a sign-in begins idle, with its methods", first?.phase === "idle" && first.methods.map((m) => m.id).join() === "chatgpt,apiKey" && first.flowId === null, first);
  const out = await auth("logout", { instanceId: "codex_2" });
  check("Codex signs out", out._tag === "Success" && out.value.message === "Signed out of Codex." && !fs.existsSync(login("codex_2")) && fs.existsSync(login("codex")), out);
  const gone = await until(async () => { const p = (await providers()).codex_2; return p.auth.status === "unauthenticated" ? p : pause(200); }, 15000);
  check("only that account is signed out", gone?.status === "error" && (await others("codex_2")), gone);

  let begun = await auth("start", { instanceId: "codex_2", callbackMode: "client" });
  check("Codex begins to sign in", begun.value?.phase === "starting" && begun.value.flowId, begun);
  let waiting = await two.phase("waiting");
  check("elsewhere it shows a code and a page", waiting?.interaction.type === "deviceCode" && waiting.interaction.userCode === "ABCD-12345" && waiting.authorizationUrl === "https://auth.openai.com/codex/device", waiting);
  check("a second start joins it", (await auth("start", { instanceId: "codex_2" })).value?.flowId === waiting.flowId);
  check("a wrong flow cannot be cancelled", why(await auth("cancel", { instanceId: "codex_2", flowId: "other" })) === "This sign-in is no longer active in this client.");
  await auth("cancel", { instanceId: "codex_2", flowId: waiting.flowId });
  check("it can be cancelled", two.now().phase === "cancelled" && (await until(() => noted("login-cancel").length === 1, 5000)), two.now());
  begun = await until(async () => { const got = await auth("start", { instanceId: "codex_2", callbackMode: "server" }); return got._tag === "Success" ? got : pause(100); }, 5000);
  waiting = await two.phase("waiting");
  check("on the same machine it opens the page that comes back here", waiting?.interaction.type === "browser" && !waiting.interaction.acceptsCallback && waiting.interaction.url.startsWith("https://auth.openai.com/oauth"), waiting);
  fs.writeFileSync(approve, "");
  const done = await two.phase("succeeded");
  fs.rmSync(approve);
  check("and ends signed in", done?.message === "Sign-in complete." && done.interaction === null, done);
  mail.codex_2 = "new-.codex-two@example.com";
  const fresh = await until(async () => { const p = (await providers()).codex_2; return p.auth.email === mail.codex_2 ? p : pause(200); }, 15000);
  check("as the new account, in its own home alone", fresh?.status === "ready" && fs.existsSync(login("codex_2")) && (await others("codex_2")), fresh);
  const before = noted("session").length;
  // The agents it delegated to have reported back meanwhile, each with a run of its own.
  const runs = (await server.call("orchestration.getThreadProjection", { threadId: "t-codex_2" })).value.runs.length;
  const answer = await say("t-codex_2", runs + 1, "Who now?");
  check("its thread goes on in its conversation as the new account", said(answer).at(-1) === `I am ${mail.codex_2}.` && noted("session").slice(before).some((s) => s.resumed), [said(answer), noted("session").slice(before)]);

  begun = await auth("start", { instanceId: "codex_2", methodId: "apiKey" });
  waiting = await two.phase("waiting");
  check("a key is asked for", waiting?.interaction.type === "credentials" && waiting.interaction.fields[0].secret === true, waiting);
  const respond = (apiKey) => auth("respond", { instanceId: "codex_2", flowId: waiting.flowId, interactionId: "apiKey", response: { type: "credentials", values: { apiKey } } });
  check("an empty one is refused", why(await respond(" ")) === "Enter an OpenAI API key.");
  await respond("bad-key-123");
  const failed = await two.phase("failed");
  check("a wrong one fails without being repeated", failed?.message === "Codex did not accept the API key." && !JSON.stringify(two.got).includes("bad-key"), failed);
  begun = await auth("start", { instanceId: "codex_2", methodId: "apiKey" });
  waiting = await two.phase("waiting");
  await respond("good-key");
  check("a right one signs in", await two.phase("succeeded"), two.now());
  mail.codex_2 = "key-.codex-two@example.com";
  two.stop();

  // ---- Claude
  const three = watch("claudeAgent_2");
  await auth("start", { instanceId: "claudeAgent_2", callbackMode: "client", methodId: "console" });
  waiting = await three.phase("waiting");
  check("Claude shows a page that gives a code", waiting?.interaction.acceptsCallback && waiting.interaction.callbackKind === "code" && waiting.authorizationUrl === "https://claude.ai/oauth/authorize?code=true" && noted("login").at(-1).args[2] === "--console", waiting);
  const complete = (callbackUrl) => auth("complete", { instanceId: "claudeAgent_2", flowId: waiting.flowId, callbackUrl });
  check("two words are no code", why(await complete("two words")) === "Paste the code that claude.ai shows, then try again.");
  await complete("bad-code");
  check("a wrong code fails", (await three.phase("failed"))?.message === "Claude Code could not finish sign-in. Start sign-in again.", three.now());
  check("and the account stays", (await providers()).claudeAgent_2.auth.email === mail.claudeAgent_2);
  await auth("start", { instanceId: "claudeAgent_2", callbackMode: "client" });
  waiting = await three.phase("waiting");
  await complete("good-code");
  check("a right one signs in", await three.phase("succeeded"), three.now());
  mail.claudeAgent_2 = "new-.claude-two@example.com";
  check("in that home alone", (await until(async () => (await providers()).claudeAgent_2.auth.email === mail.claudeAgent_2 || pause(200), 15000)) && (await others("claudeAgent_2")));
  await auth("start", { instanceId: "claudeAgent_2", callbackMode: "server" });
  waiting = await three.phase("waiting");
  check("on the same machine no code is needed", waiting?.interaction.acceptsCallback === false && waiting.authorizationUrl.includes("localhost"), waiting);
  fs.writeFileSync(approve, "");
  check("the page alone signs in", await three.phase("succeeded"), three.now());
  fs.rmSync(approve);
  const left = await auth("logout", { instanceId: "claudeAgent_2" });
  check("Claude signs out", left.value?.message === "Signed out of Claude Code." && !fs.existsSync(login("claudeAgent_2")) && fs.existsSync(login("claudeAgent")), left);
  three.stop();
  check("nothing of a sign-in stays behind", !fs.readdirSync(path.join(root, "home", "caches")).some((n) => n.startsWith("sign-in-")));

  // ---- a new account, and the settings of T3 Code
  const made = await server.call("server.updateSettings", { patch: {}, providerInstanceMutation: { operation: "create", instanceId: "claudeAgent_3", instance: { driver: "claudeAgent", displayName: "Third", enabled: true, config: { homePath: "~/.claude-three" } } } });
  const third = await until(async () => { const p = (await providers()).claudeAgent_3; return p?.auth.status === "unauthenticated" ? p : pause(200); }, 15000);
  check("a new account begins signed out, whoever else is signed in", made._tag === "Success" && third?.installed && third.status === "error", third);
  fs.mkdirSync(path.join(user, ".t3", "userdata"), { recursive: true });
  fs.writeFileSync(path.join(user, ".t3", "userdata", "settings.json"), JSON.stringify({ providerInstances: { x: { driver: "codex" } } }));
  const seen = await server.call("bloodcode.otherAccounts", { look: true });
  check("a server with a home of its own does not look at T3 Code's", seen._tag === "Success" && seen.value.present === false && seen.value.accounts.length === 0, seen);
}
