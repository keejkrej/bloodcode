// Exercise a local signed OpenID provider and a fresh hub. No real account or connection.
import path from "node:path";
import { Browser, check, Device, finish, nonce, press, relay, request, root, signIn, signInService, start, stop, until } from "./stand.mjs";

const program = path.resolve(process.argv[2]);
const service = await signInService();
const required = {
  RELAY_DOMAIN: "connect.example.com", RELAY_DATA: root, RELAY_SIGNIN_ID: service.id, RELAY_SIGNIN_SECRET: service.secret,
  RELAY_SESSION_SECRET: nonce(), RELAY_OWNER: service.owner, RAILWAY_ENVIRONMENT_NAME: "production", PORT: "0",
};
for (const [label, change] of [
  ["missing owner", { RELAY_OWNER: "" }], ["email owner", { RELAY_OWNER: "a@example.com" }],
  ["missing session secret", { RELAY_SESSION_SECRET: "" }], ["malformed secret", { RELAY_SESSION_SECRET: "x" }],
  ["alternate issuer", { RELAY_SIGNIN_URL: service.url, RELAY_TEST_LOCAL: "yes" }],
  ...["RELAY_TEST_LOCAL", "RELAY_TEST_TLS", "RELAY_TEST_LINK", "RELAY_SHARE_NAME"].map((name) => [name, { [name]: "yes" }]),
  ["emergency key", { RELAY_KEY: nonce() }], ["setup code", { RELAY_SETUP_CODE: nonce() }],
  ["missing client ID", { RELAY_SIGNIN_ID: "" }], ["missing client secret", { RELAY_SIGNIN_SECRET: "" }],
  ["shared machine origin", { RELAY_DOMAIN: "", RAILWAY_PUBLIC_DOMAIN: "direct.example.com", RELAY_SHARE_NAME: "yes" }],
]) {
  const child = start(program, ["serve"], { ...required, ...change });
  check(label + " refused at startup", await until(() => child.exitCode !== null, 1500) && child.exitCode === 2 && !child.said.includes(service.secret));
  await stop(child);
}

let r = await relay(program, service);
let address = 1;
const fresh = () => new Browser("198.51.100." + address++);
const browser = fresh();
const startLogin = async (b) => {
  const start = await b.open(r.origin + "/signin", { follow: false });
  const reply = await b.open(start.headers.location, { follow: false });
  return new URL(reply.headers.location);
};
const callback = await startLogin(browser);
const asked = service.asked.at(-1);
check("only openid, S256 and the exact callback", asked.get("scope") === "openid" && asked.get("code_challenge_method") === "S256" && asked.get("redirect_uri") === r.origin + "/signin/callback");
check("state, nonce and verifier are distinct", new Set([asked.get("nonce"), asked.get("code_challenge"), asked.get("state")]).size === 3 && asked.get("nonce")?.length === 64);
const success = await browser.open(callback.href, { follow: false });
check("only the established owner gets a protected cookie", success.status === 303 && success.headers["set-cookie"]?.some((v) => v.startsWith("__Host-homeport=") && /; Secure; HttpOnly; SameSite=Lax/.test(v)));
check("the OAuth callback never passes its query to another page", success.headers["referrer-policy"] === "no-referrer");
check("the dashboard is protected", (await browser.open(r.origin + "/devices")).status === 200 && (await fresh().open(r.origin + "/devices")).status === 401);
check("the callback cannot be reused", (await browser.open(callback.href)).status === 403);
check("profile and user-info endpoints unused", service.me === 0);
for (const [field, value] of [["state", "bad"], ["iss", "https://example.com"], ["error", "access_denied"]]) {
  const b = fresh();
  const back = await startLogin(b);
  const old = back.href;
  back.searchParams.set(field, value);
  const calls = service.tokens;
  check("bad " + field + " consumes login without a token request", (await b.open(back.href)).status === 403 && (await b.open(old)).status === 403 && service.tokens === calls);
}
for (const [label, suffix] of [
  ["duplicate state", "state=other"], ["encoded duplicate state", "%73tate=other"],
  ["duplicate code", "code=unused"], ["encoded duplicate code", "c%6Fde="],
  ["duplicate issuer", "iss=" + encodeURIComponent(service.issuer)], ["encoded duplicate issuer", "%69ss=wrong"],
  ["repeated error", "error=&err%6fr=access_denied"], ["empty error", "error="],
  ["another duplicate field", "scope=openid&sc%6fpe=openid"], ["malformed key", "bad%zz=1"], ["malformed value", "scope=%zz"],
]) {
  const b = fresh();
  const back = await startLogin(b);
  const calls = service.tokens;
  const rejected = await b.open(back.href + "&" + suffix, { follow: false });
  check(label + " consumes login without a token request", rejected.status === 403 &&
    (await b.open(back.href)).status === 403 && service.tokens === calls && !b.jar.get(r.domain)?.has("__Host-homeport"));
}
const encoded = fresh();
const encodedBack = await startLogin(encoded);
check("a single encoded parameter name retains its meaning", (await encoded.open(encodedBack.href.replace("state=", "%73tate="))).status === 200);
const native = new Device(r, "Desktop");
const ask = native.opens();
check("a native request cannot supply a second encoded state",
  (await fresh().open(ask + "&%73tate=other")).status === 400);
const duplicateGrant = await request(r.port, { method: "POST", host: r.domain, path: "/-relay/app/token",
  headers: { "content-type": "application/x-www-form-urlencoded" }, body: "grant_type=authorization_code&%67rant_type=other" });
check("token requests reject a repeated grant type before redemption",
  duplicateGrant.status === 400 && JSON.parse(duplicateGrant.body).error === "invalid_request");
const original = fresh();
const initial = await startLogin(original);
check("a different browser cannot finish the login", (await fresh().open(initial.href)).status === 403 && (await original.open(initial.href)).status === 200);
const now = Math.floor(Date.now() / 1000);
for (const [label, overrides] of [
  ["wrong subject with same email", { claims: { sub: "wrong", email: service.owner } }],
  ["changed case", { claims: { sub: service.owner.toUpperCase() } }],
  ["bad signature", { corrupt: true }],
  ["an unknown key id", { header: { kid: "unknown" } }],
  ["a missing key id", { header: { kid: undefined } }],
  ["a different algorithm", { header: { alg: "HS256" } }],
  ["an access token", { header: { typ: "at+jwt" } }],
  ["wrong issuer", { claims: { iss: service.url } }],
  ["wrong audience", { claims: { aud: "other" } }],
  ["other audiences", { claims: { aud: [service.id, "other"] } }],
  ["wrong authorized party", { claims: { azp: "other" } }],
  ["expired", { claims: { exp: now - 1 } }],
  ["missing expiry", { claims: { exp: undefined } }],
  ["not yet valid", { claims: { nbf: now + 3600 } }],
  ["future issuance", { claims: { iat: now + 3600 } }],
  ["no subject", { claims: { sub: undefined } }],
  ["reused nonce", { claims: { nonce: asked.get("nonce") } }],
  ["absent nonce", { claims: { nonce: undefined } }],
  ["conflicting discovery issuer", { metadata: { issuer: service.url } }],
  ["unexpected signing key endpoint", { metadata: { jwks_uri: service.url + "/other" } }],
  ["unexpected token endpoint", { metadata: { token_endpoint: service.url + "/other" } }],
  ["duplicate matching public keys", { keys: [service.keys[0], service.keys[0]] }],
]) {
  const saved = { ...service };
  Object.assign(service, overrides);
  const b = fresh();
  const page = await signIn(b, r);
  check("rejects " + label + " without a session", page.status === 403 && !b.jar.get(r.domain)?.has("__Host-homeport") && (await b.open(r.origin + "/")).status === 401);
  Object.assign(service, { corrupt: false, ...saved });
}
service.rotate();
const b = fresh();
check("a new advertised key also verifies", (await signIn(b, r)).status === 200);
const app = new Device(r, "Desktop");
const entered = await press(b, await b.open(app.opens()), r);
app.token = (await app.enter(new URL(entered.to).searchParams.get("code"))).json?.access_token;
check("a native grant is active before rotation", (await app.ask("GET", "/machines")).status === 200);
await stop(r.child);
r = await relay(program, service, { data: r.data, port: r.port, env: { RELAY_SESSION_SECRET: nonce() } });
check("rotating the signing secret revokes browsers and native grants", (await b.open(r.origin + "/")).status === 401 && (await app.renew()).status === 401);
check("the issuer was never asked for a profile", service.me === 0);
await finish();
