// Walks one T3 server through every way a credential can be refused and prints the answers with
// ids, times and secrets masked, so two servers can be diffed. With FIXTURE it writes the answers
// of the official server as the constant that server/src/http/web_tests.blood reads.
//   T3=/path/to/t3 node tools/auth-probe.mjs ORIGIN HOME [FIXTURE.blood]
// T3 is the CLI that issues credentials for HOME, which must be a test home.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";

const [origin, home, fixture] = process.argv.slice(2);
if (!home || /\/\.t3(\/|$)/.test(home)) throw new Error("pass the server's own test home");
const cli = (...args) => JSON.parse(execFileSync(process.env.T3, [...args, "--json", "--base-dir", home], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }));
const session = (...args) => cli("auth", "session", "issue", ...args);
const link = (...args) => cli("auth", "pairing", "create", ...args).credential;
const ALL = ["orchestration:read"];

const mask = (v, key = "") => {
  if (Array.isArray(v)) return v.map((x) => mask(x));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, mask(x, k)]));
  if (typeof v !== "string") return v;
  if (/^(traceId|access_token|ticket|credential|id|sessionId|expiresAt|sessionCookieName)$/.test(key)) return `<${key}>`;
  return v;
};
const out = {};
const ask = async (name, path, { method = "GET", bearer, headers = {}, json, form } = {}) => {
  if (bearer) headers.authorization = `Bearer ${bearer}`;
  if (json) headers["content-type"] = "application/json";
  const res = await fetch(origin + path, { method, headers, body: json ? JSON.stringify(json) : form && new URLSearchParams(form) });
  const text = await res.text();
  let body = text;
  try { body = JSON.parse(text); } catch {}
  out[name] = { status: res.status, body: mask(body) };
  for (const h of ["www-authenticate", "cache-control"]) if (res.headers.get(h)) out[name][h] = res.headers.get(h);
  return body;
};
const trade = (name, credential, more = {}, headers = {}) => ask(name, "/oauth/token", { method: "POST", headers, form: {
  grant_type: "urn:ietf:params:oauth:grant-type:token-exchange", subject_token: credential,
  subject_token_type: "urn:t3:params:oauth:token-type:environment-bootstrap",
  requested_token_type: "urn:ietf:params:oauth:token-type:access_token", ...more } });
const ticket = (name, bearer, headers) => ask(name, "/api/auth/websocket-ticket", { method: "POST", bearer, headers });

const good = session();
const reader = session("--scope", ALL[0]);
await ask("session, no credential", "/api/auth/session");
await ask("session, valid", "/api/auth/session", { bearer: good.token });
await ticket("ticket, no credential");
await ticket("ticket, nonsense", "nonsense");
await ticket("ticket, forged signature", good.token.slice(0, -4) + (good.token.endsWith("AAAA") ? "BBBB" : "AAAA"));
await ticket("ticket, expired session", session("--ttl", "0m").token);
await ticket("ticket, bearer sent as DPoP", undefined, { authorization: `DPoP ${good.token}` });
await ticket("ticket, valid", good.token);
const gone = session();
await ask("revoke, another session", "/api/auth/clients/revoke", { method: "POST", bearer: good.token, json: { sessionId: gone.sessionId } });
await ticket("ticket, revoked session", gone.token);
await ask("revoke, again", "/api/auth/clients/revoke", { method: "POST", bearer: good.token, json: { sessionId: gone.sessionId } });
await ask("revoke, own session", "/api/auth/clients/revoke", { method: "POST", bearer: good.token, json: { sessionId: good.sessionId } });
await ask("revoke, without the scope", "/api/auth/clients/revoke", { method: "POST", bearer: reader.token, json: { sessionId: good.sessionId } });
await ask("pairing token, without the scope", "/api/auth/pairing-token", { method: "POST", bearer: reader.token, json: {} });
await ask("pairing token, more than held", "/api/auth/pairing-token", { method: "POST", bearer: session("--scope", "access:write").token, json: { scopes: ["terminal:operate"] } });
await ask("pairing token, valid", "/api/auth/pairing-token", { method: "POST", bearer: good.token, json: { label: "Phone" } });
const code = link("--scope", ALL[0]);
await trade("trade, scope not on the link", code, { scope: "terminal:operate" });
await trade("trade, valid", code);
await trade("trade, reused", code);
await trade("trade, expired", link("--ttl", "0m"));
await trade("trade, unknown code", "AAAABBBBCCCC");
await trade("trade, with a broken DPoP proof", link(), {}, { dpop: "nonsense" });
await trade("trade, wrong grant type", link(), { grant_type: "password" });
await ask("browser session, unknown code", "/api/auth/browser-session", { method: "POST", json: { credential: "AAAABBBBCCCC" } });
await ask("browser session, valid", "/api/auth/browser-session", { method: "POST", json: { credential: link() } });
await ask("socket, wrong protocol", "/ws?orchestrationProtocol=1", { bearer: good.token });

if (fixture) {
  const lines = Object.entries(out).map(([name, answer]) => `${JSON.stringify(name)}:${JSON.stringify(answer)}`);
  writeFileSync(fixture, `/// What the official server answered to tools/auth-probe.mjs, with ids, times and secrets masked.
namespace t3.web

const OFFICIAL_ANSWERS: str = r##"{
${lines.join(",\n")}
}"##
`);
}
console.log(JSON.stringify(out, null, 2));
