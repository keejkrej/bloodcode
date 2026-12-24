// Links and link proofs that a lying relay or client could bring to a server that has no link yet.
// usage: node lies.mjs NAME=PORT=TOKEN...   TOKEN is a full session of that server.
// Exits 1 when servers answer differently, when one takes a lie, or when a link is there afterwards.
const targets = process.argv.slice(2).map((t) => t.split("="));
const key = (await crypto.subtle.exportKey("spki", (await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"])).publicKey));
const pem = (der) => `-----BEGIN PUBLIC KEY-----\n${Buffer.from(der).toString("base64")}\n-----END PUBLIC KEY-----\n`;
const link = { relayUrl: "https://relay.example.test", relayIssuer: "https://relay.example.test", cloudUserId: "user_one", environmentCredential: "secret", cloudMintPublicKey: pem(key), endpointRuntime: null };
const tunnel = { providerKind: "cloudflare_tunnel", connectorToken: "token", tunnelId: "t", tunnelName: "n" };
const links = {
  "relay without TLS": { relayUrl: "http://relay.example.test" },
  "relay with a name and password": { relayUrl: "https://me:pw@relay.example.test" },
  "relay with a path": { relayUrl: "https://relay.example.test/a?b=c" },
  "relay that is a file": { relayUrl: "file:///etc/passwd" },
  "relay that is nothing": { relayUrl: "" },
  "issuer without TLS": { relayIssuer: "http://relay.example.test" },
  "no person": { cloudUserId: "  " },
  "no credential": { environmentCredential: "" },
  "key that is no key": { cloudMintPublicKey: "-----BEGIN PUBLIC KEY-----\nAAAA\n-----END PUBLIC KEY-----" },
  "key that is private": { cloudMintPublicKey: "-----BEGIN PRIVATE KEY-----\nMC4CAQAwBQYDK2VwBCIEIA==\n-----END PRIVATE KEY-----" },
  "key that is empty": { cloudMintPublicKey: "" },
  "tunnel of an unknown kind": { endpointRuntime: { ...tunnel, providerKind: "ngrok" } },
  "tunnel of a kind we do not run": { endpointRuntime: { ...tunnel, providerKind: "manual" } },
  "tunnel without a token": { endpointRuntime: { ...tunnel, connectorToken: "" } },
  "tunnel that is a list": { endpointRuntime: [] },
  "tunnel left out": { endpointRuntime: undefined },
  "person that is a number": { cloudUserId: 7 },
};
const endpoint = { httpBaseUrl: "https://a.example.test/", wsBaseUrl: "wss://a.example.test/", providerKind: "cloudflare_tunnel" };
const proof = { challenge: "nonsense", relayIssuer: "https://relay.example.test", endpoint, origin: { localHttpHost: "127.0.0.1", localHttpPort: 0 } };
const proofs = {
  "origin on another machine": { origin: { localHttpHost: "10.0.0.1", localHttpPort: 22 } },
  "origin on another port": { origin: { localHttpHost: "127.0.0.1", localHttpPort: 22 } },
  "endpoint of an unknown kind": { endpoint: { ...endpoint, providerKind: "ngrok" } },
  "endpoint missing": { endpoint: undefined },
};
const call = async (port, token, path, body) => {
  const r = await fetch(`http://127.0.0.1:${port}/api/connect/${path}`, { method: body ? "POST" : "GET", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body && JSON.stringify(body) });
  const text = await r.text();
  let v; try { v = JSON.parse(text); } catch { v = text; }
  return { ok: r.ok, status: r.status, v, line: `${r.status} ${typeof v === "string" ? v.slice(0, 60) : `${v._tag ?? ""} ${v.message ?? ""} ${v.endpointRuntimeStatus ? JSON.stringify(v.endpointRuntimeStatus) : ""}`}`.trim() };
};
let bad = 0;
const show = (step, answers, lie) => {
  const differs = new Set(answers.map((a) => a.line)).size > 1, taken = lie && answers.some((a) => a.ok);
  if (differs || taken) bad += 1;
  console.log(`${taken ? "TAKEN   " : differs ? "DIFFERS " : "ok      "}${step}: ${differs ? answers.map((a, i) => `${targets[i][0]} ${a.line}`).join(" | ") : answers[0].line}`);
};
for (const [step, change] of Object.entries(links)) show(`link, ${step}`, await Promise.all(targets.map(([, port, token]) => call(port, token, "relay-config", { ...link, ...change }))), true);
for (const [step, change] of Object.entries(proofs)) {
  const got = await Promise.all(targets.map(([, port, token]) => call(port, token, "link-proof", { ...proof, ...change })));
  // An answer is a signed token; what counts is that it names this machine's own address.
  for (const [i, a] of got.entries()) if (a.ok && typeof a.v === "string") {
    const o = JSON.parse(Buffer.from(a.v.split(".")[1], "base64url")).origin;
    a.line = `200 signed for ${o?.localHttpHost}:${o?.localHttpPort === Number(targets[i][1]) ? "own port" : o?.localHttpPort}`;
  }
  show(`proof, ${step}`, got, false);
}
show("the link afterwards", (await Promise.all(targets.map(([, port, token]) => call(port, token, "link-state")))).map((a) => ({ ok: a.v.linked === true, line: `linked ${a.v.linked}` })), true);
console.log(bad ? `${bad} to look at` : "all as wanted");
process.exit(bad ? 1 : 0);
