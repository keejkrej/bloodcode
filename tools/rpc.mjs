// Raw T3 RPC probe for any server, official or ours.
// usage: node rpc.mjs ORIGIN PAIRING_TOKEN|bearer:TOKEN METHOD [JSON_PAYLOAD] [--ms 3000]
// Prints every frame in both directions as one JSON line.
const [origin, cred, method, payload = "{}"] = process.argv.slice(2);
const msAt = process.argv.indexOf("--ms");
const ms = msAt > 0 ? Number(process.argv[msAt + 1]) : 3000;
const T = "urn:ietf:params:oauth:token-type:access_token";
async function post(path, body, headers = {}) {
  const r = await fetch(origin + path, { method: "POST", body, headers });
  const t = await r.text();
  if (!r.ok) throw new Error(`${path} ${r.status} ${t}`);
  return JSON.parse(t);
}
let token = cred.startsWith("bearer:") ? cred.slice(7) : undefined;
if (!token) {
  token = (await post("/oauth/token", new URLSearchParams({
    grant_type: "urn:ietf:params:oauth:grant-type:token-exchange", subject_token: cred,
    subject_token_type: "urn:t3:params:oauth:token-type:environment-bootstrap", requested_token_type: T,
    client_label: "rpc probe" }))).access_token;
  console.error("bearer:" + token);
}
const { ticket } = await post("/api/auth/websocket-ticket/rpc", null, { authorization: `Bearer ${token}` });
const ws = new WebSocket(`${origin.replace("http", "ws")}/ws?orchestrationProtocol=2&wsTicket=${encodeURIComponent(ticket)}`);
const send = (m) => { const s = JSON.stringify(m); console.log("> " + s); ws.send(s); };
ws.onopen = () => send({ _tag: "Request", id: "1", tag: method, payload: JSON.parse(payload), headers: [] });
ws.onmessage = (e) => {
  console.log("< " + e.data);
  for (const m of [JSON.parse(e.data)].flat()) {
    if (m._tag === "Chunk") send({ _tag: "Ack", requestId: m.requestId });
    if (m._tag === "Exit" || m._tag === "Defect") ws.close();
  }
};
ws.onclose = (e) => { console.error("closed", e.code, e.reason); process.exit(0); };
ws.onerror = (e) => { console.error("error", e.message); process.exit(1); };
setTimeout(() => ws.close(), ms);
