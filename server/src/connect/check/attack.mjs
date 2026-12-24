// Forged, replayed and misdirected requests of "the relay", sent to a linked server as anyone who
// knows its tunnel address could. usage: node attack.mjs CONTROL_PORT NAME=PORT=ENVIRONMENT=USER...
// Prints each answer, and exits 1 when two servers answer differently or one lets something through.
const [control, ...targets] = process.argv.slice(2);
const RELAY = `https://localhost:${Number(control) - 2}`;
const post = async (url, body, headers = {}) => {
  const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });
  const text = await r.text();
  try { return { status: r.status, body: JSON.parse(text) }; } catch { return { status: r.status, body: text }; }
};
const sign = async (typ, claims, extra = {}) => (await post(`http://127.0.0.1:${control}/sign`, { typ, claims, ...extra })).body.token;
const thumb = "A".repeat(43);
const now = () => Math.floor(Date.now() / 1000);

// A server that is not linked yet refuses everything, which would say nothing about it.
async function linked({ name, port, environment, user }) {
  for (let i = 0; i < 120; i++) {
    const proof = await sign("t3-cloud-health+jwt", { iss: RELAY, aud: `t3-env:${environment}`, sub: user, jti: crypto.randomUUID(), iat: now(), exp: now() + 60, environmentId: environment, nonce: crypto.randomUUID(), scope: ["environment:status"] });
    if ((await post(`http://127.0.0.1:${port}/api/t3-connect/health`, { proof })).status === 200) return;
    await new Promise((done) => setTimeout(done, 500));
  }
  console.log(`${name} is not linked: nothing was checked`);
  process.exit(2);
}

async function run({ port, environment, user }) {
  const seen = {};
  for (const kind of ["health", "mint"]) {
    const mint = kind === "mint";
    const typ = mint ? "t3-cloud-mint+jwt" : "t3-cloud-health+jwt";
    const url = `http://127.0.0.1:${port}/api/t3-connect/${mint ? "mint-credential" : "health"}`;
    const good = (more = {}) => ({ iss: RELAY, aud: `t3-env:${environment}`, sub: user, jti: crypto.randomUUID(), iat: now(), exp: now() + 60, environmentId: environment, nonce: crypto.randomUUID(),
      scope: [mint ? "environment:connect" : "environment:status"], ...(mint ? { clientProofKeyThumbprint: thumb, cnf: { jkt: thumb } } : {}), ...more });
    const send = async (name, token, body) => {
      const r = await post(url, body ?? { proof: token });
      const b = r.body ?? {};
      seen[`${kind}, ${name}`] = `${r.status} ${b._tag ?? b.status ?? (b.credential ? "credential" : JSON.stringify(b).slice(0, 80))}${b.message ? `: ${b.message}` : ""}`;
    };
    const claims = async (name, more, extra) => send(name, await sign(typ, good(more), extra));
    const once = await sign(typ, good());
    await send("good", once);
    await send("replayed", once);
    const nonce = crypto.randomUUID(), jti = crypto.randomUUID();
    await claims("nonce, first", { nonce }); await claims("nonce used before", { nonce });
    await claims("id, first", { jti }); await claims("id used before", { jti });
    await claims("expired", { iat: now() - 400, exp: now() - 100 });
    await claims("expired within the allowed skew", { iat: now() - 50, exp: now() - 20 });
    await claims("lives an hour", { exp: now() + 3600 });
    await claims("from the future", { iat: now() + 600, exp: now() + 660 });
    await claims("ends before it begins", { iat: now(), exp: now() - 10 });
    await claims("for another machine", { aud: "t3-env:another", environmentId: "another" });
    await claims("audience of another machine", { aud: "t3-env:another" });
    await claims("another machine inside", { environmentId: "another" });
    await claims("two audiences", { aud: [`t3-env:${environment}`, "t3-env:another"] });
    await claims("another relay", { iss: "https://relay.example.test" });
    await claims("another person", { sub: "user_two" });
    await claims("no person", { sub: undefined });
    await claims("no id", { jti: undefined }); await claims("empty nonce", { nonce: "" });
    await claims("no scope", { scope: [] });
    await claims("the other scope", { scope: [mint ? "environment:status" : "environment:connect"] });
    await claims("both scopes", { scope: ["environment:status", "environment:connect"] });
    await claims("a stranger's key", {}, { stranger: true });
    await claims("an unknown key id", {}, { header: { kid: "nobody" } });
    await claims("an odd key id", {}, { header: { kid: 7 } });
    await claims("a critical header", {}, { header: { crit: ["x"], x: 1 } });
    await claims("alg none", {}, { header: { alg: "none" } });
    await claims("alg HS256", {}, { header: { alg: "HS256" } });
    await send("the other kind of request", await sign(mint ? "t3-cloud-health+jwt" : "t3-cloud-mint+jwt", good()));
    if (mint) {
      await claims("bound to two devices", { cnf: { jkt: "B".repeat(43) } });
      await claims("bound to no device", { cnf: undefined });
    }
    const [head, , signature] = (await sign(typ, good())).split(".");
    await send("payload swapped", `${head}.${Buffer.from(JSON.stringify(good())).toString("base64url")}.${signature}`);
    await send("signature cut off", (await sign(typ, good())).split(".").slice(0, 2).join(".") + ".");
    await send("not a token", "x.y.z"); await send("empty", ""); await send("huge", "a".repeat(200_000));
    await send("no proof", undefined, {}); await send("not JSON", undefined, "{");
    // Many at once: a check and a mark that are two steps would let several through.
    const race = await sign(typ, good());
    const results = await Promise.all(Array.from({ length: 12 }, () => post(url, { proof: race })));
    seen[`${kind}, twelve at once`] = `${results.filter((r) => r.status === 200).length} let in`;
  }
  return seen;
}

const allowed = new Set(["good", "nonce, first", "id, first", "expired within the allowed skew"]);
const all = [];
for (const t of targets) {
  const [name, port, environment, user] = t.split("=");
  await linked({ name, port, environment, user });
  all.push([name, await run({ port, environment, user })]);
}
let bad = 0;
for (const step of Object.keys(all[0][1])) {
  const answers = all.map(([, seen]) => seen[step]);
  const name = step.slice(step.indexOf(", ") + 2);
  // The original marks the id and the nonce apart, so of twelve at once it may let none in.
  if (name === "twelve at once") {
    const counts = answers.map((a) => Number(a.split(" ")[0]));
    if (counts.some((n) => n > 1)) bad += 1;
    console.log(`${counts.some((n) => n > 1) ? "LET IN  " : "ok      "}${step}: ${all.map(([n], i) => `${n} ${answers[i]}`).join(" | ")}`);
    continue;
  }
  const through = answers.some((a) => a.startsWith("200")) && !allowed.has(name);
  const refused = allowed.has(name) && answers.some((a) => !a.startsWith("200"));
  const differs = new Set(answers).size > 1;
  if (through || refused || differs) bad += 1;
  console.log(`${through ? "LET IN  " : refused ? "REFUSED " : differs ? "DIFFERS " : "ok      "}${step}: ${differs ? all.map(([n], i) => `${n} ${answers[i]}`).join(" | ") : answers[0]}`);
}
console.log(bad ? `${bad} to look at` : "all as wanted");
process.exit(bad ? 1 : 0);
