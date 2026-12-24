// Plays our relay for the app: signing in through a browser, a session tied to a key, the list of
// machines with its changes, and a code for each machine. In memory, on loopback, with no account
// anywhere: whoever opens the page is signed in with one press, which `press` does for a check.
// What it says is agreed with the real one (docs/status/client.md, "Signing in").
import { createHash, createPublicKey, randomBytes, verify } from "node:crypto";
import http from "node:http";

const hash = (text) => createHash("sha256").update(text).digest("base64url");
const word = () => randomBytes(24).toString("base64url");
const ACCESS = "urn:ietf:params:oauth:token-type:access_token";

/** `origin` is what the app calls it. A machine is `{ id, environmentId, name, url, online, code() }`. */
export async function relay(port, origin) {
  const r = { machines: [], revision: 1, life: 3600, sessions: new Map(), tokens: new Map(), codes: new Map(), pages: new Map(), used: new Set(), asked: [], left: 0, down: false };
  let waiting = new Set();
  r.change = () => { r.revision++; for (const w of waiting) w(); waiting = new Set(); };
  /** The browser: opens the page and presses the button. Returns what the app's own page says. */
  r.press = async (page, { deny } = {}) => {
    const shown = await fetch(page.replace(origin, `http://127.0.0.1:${port}`));
    if (!shown.ok) throw new Error(`the page says ${shown.status}`);
    const ask = r.pages.get(new URL(page).search), code = word(), back = new URL(ask.redirect_uri);
    if (deny) { back.search = new URLSearchParams({ error: "access_denied", message: "You pressed No.", state: ask.state }); }
    else { r.codes.set(code, ask); back.search = new URLSearchParams({ code, state: ask.state }); }
    const got = await fetch(back);
    return { status: got.status, text: await got.text(), headers: got.headers };
  };
  /** Ends every session of an app, as the dashboard does. */
  r.signOut = () => { r.sessions.clear(); r.change(); };

  /** Who asks, by the key and the token, or an answer that refuses. */
  const proven = (req, path, token) => {
    const no = (reason) => ({ no: [400, { error: "proof", reason, now: Math.floor(Date.now() / 1000), message: "The proof was not accepted." }] });
    const [head, body, sign] = (req.headers.dpop ?? "").split(".");
    if (!sign) return no("invalid_proof");
    const read = (x) => JSON.parse(Buffer.from(x, "base64url").toString()), { jwk, typ, alg } = read(head), said = read(body);
    if (typ !== "dpop+jwt" || alg !== "ES256" || jwk.d || !verify("sha256", Buffer.from(`${head}.${body}`), { key: createPublicKey({ key: jwk, format: "jwk" }), dsaEncoding: "ieee-p1363" }, Buffer.from(sign, "base64url"))) return no("invalid_proof");
    if (said.htm !== req.method || said.htu !== origin + path) return no("request_mismatch");
    if (Math.abs(said.iat - Date.now() / 1000) > 300) return no("time_window");
    if (r.used.has(said.jti)) return no("replay");
    r.used.add(said.jti);
    if (token && said.ath !== hash(token)) return no("token_mismatch");
    return { jkt: hash(JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y })) };
  };
  const give = (session) => { const token = word(); r.tokens.set(token, { session, until: Date.now() + r.life * 1000 }); return [200, { access_token: token, token_type: "DPoP", expires_in: r.life }]; };

  async function answer(req, url, body) {
    const path = url.pathname, app = path.startsWith("/-relay/app/") ? path.slice(12) : "";
    if (app === "about") return [200, { relay: 1 }];
    if (app === "authorize") {
      const ask = Object.fromEntries(url.searchParams);
      if (!/^http:\/\/127\.0\.0\.1:\d+\/back$/.test(ask.redirect_uri) || ask.code_challenge_method !== "S256" || !ask.code_challenge || !ask.dpop_jkt || !ask.state || ask.client_id !== "bloodcode" || ask.response_type !== "code") return [400, { error: "invalid_request" }];
      r.pages.set(url.search, ask);
      return [200, "Continue?"];
    }
    if (app === "token") {
      const form = Object.fromEntries(new URLSearchParams(body)), who = proven(req, path);
      if (who.no) return who.no;
      if (form.grant_type === "authorization_code") {
        const ask = r.codes.get(form.code);
        r.codes.delete(form.code);
        if (!ask || hash(form.code_verifier) !== ask.code_challenge || form.redirect_uri !== ask.redirect_uri || who.jkt !== ask.dpop_jkt) return [400, { error: "invalid_grant", message: "The code is used up." }];
        const session = word();
        r.sessions.set(session, { jkt: who.jkt, device: ask.device });
        return give(session);
      }
      const old = r.tokens.get(form.subject_token), session = old && r.sessions.get(old.session);
      if (form.subject_token_type !== ACCESS || !session) return [401, { error: "signed_out" }];
      return session.jkt === who.jkt ? give(old.session) : [400, { error: "proof", reason: "key_mismatch" }];
    }
    const token = req.headers.authorization?.match(/^DPoP (.+)$/)?.[1], known = r.tokens.get(token), session = known && r.sessions.get(known.session);
    if (!session) return [401, { error: "signed_out" }];
    if (known.until < Date.now()) return [401, { error: "expired" }];
    const who = proven(req, path, token);
    if (who.no) return who.no;
    if (who.jkt !== session.jkt) return [400, { error: "proof", reason: "key_mismatch" }];
    if (app === "machines") {
      if (url.searchParams.get("after") === String(r.revision)) await new Promise((done) => { waiting.add(done); setTimeout(done, 25000); req.once("close", done); });
      if (!r.sessions.has(known.session)) return [401, { error: "signed_out" }];
      return [200, { revision: String(r.revision), account: { name: "Sam", email: "" }, machines: r.machines.map(({ id, environmentId, name, url, online }) => ({ id, environmentId, name, url, online })) }];
    }
    if (app === "sign-out") { r.sessions.delete(known.session); r.left++; return [204]; }
    const m = r.machines.find((x) => app === `machines/${x.id}/connect`);
    if (!m) return [404, { error: "unknown" }];
    if (!m.online) return [409, { error: "offline", message: "It is off." }];
    r.asked.push(m.id);
    return [200, { url: m.url, environmentId: m.environmentId, code: await m.code(), expiresAt: new Date(Date.now() + 60000).toISOString() }];
  }
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d)).on("end", async () => {
      if (r.down) { req.socket.destroy(); return; }
      const [status, said] = await answer(req, new URL(req.url, origin), body).catch((e) => [500, { error: "broken", message: String(e) }]);
      const text = typeof said === "string" ? said : said ? JSON.stringify(said) : "";
      res.writeHead(status, { "x-relay": status < 300 ? "ok" : "error", connection: "close", "content-type": typeof said === "string" ? "text/html" : "application/json" });
      res.end(text);
    });
  });
  await new Promise((done) => server.listen(port, "127.0.0.1", done));
  r.close = () => { server.closeAllConnections(); server.close(); };
  return r;
}
