// Signs in to a T3 Code server the way a linked machine does, for the checks beside this file.
import { createHash, randomBytes } from "node:crypto";
import { mcp } from "./mcp.mjs";

const redirect = "http://127.0.0.1/t3code-peer-link";
const web = (bytes) => Buffer.from(bytes).toString("base64url");

/** A code that links another machine with `access`, made by the owner of `server`. */
export async function linkCode(origin, token, access) {
  const made = await fetch(`${origin}/api/auth/pairing-token`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ access, purpose: "peer-link" }) });
  if (!made.ok) throw new Error(`no code: ${made.status} ${await made.text()}`);
  return (await made.json()).credential;
}

/** Trades a code for the token of a linked machine. */
export async function signIn(origin, code, access, label = "Far") {
  const post = async (where, body, type = "application/json") => {
    const answer = await fetch(`${origin}/oauth/mcp/${where}`, { method: "POST", headers: { "content-type": type }, body });
    const text = await answer.text();
    if (!answer.ok) throw new Error(`${where}: ${answer.status} ${text}`);
    return text ? JSON.parse(text) : undefined;
  };
  const verifier = web(randomBytes(32));
  const { client_id } = await post("register", JSON.stringify({ client_name: `T3 Code · ${label}`, redirect_uris: [redirect], software_id: "t3code-peer-link" }));
  const { redirectTo } = await post("decision", JSON.stringify({
    authorization: { response_type: "code", client_id, redirect_uri: redirect, code_challenge: web(createHash("sha256").update(verifier).digest()), code_challenge_method: "S256", state: "s", resource: `${origin}/mcp` },
    decision: { _tag: "pairing-code", access, code },
  }));
  const spent = new URL(redirectTo).searchParams.get("code");
  if (!spent) throw new Error(`no code came back: ${redirectTo}`);
  return (await post("token", new URLSearchParams({ grant_type: "authorization_code", code: spent, redirect_uri: redirect, client_id, code_verifier: verifier, resource: `${origin}/mcp` }).toString(), "application/x-www-form-urlencoded")).access_token;
}

/** The tools of a server as a machine linked with `access` has them. `says` are its extra headers. */
export async function farAgent(origin, token, access, says = {}) {
  const session = await signIn(origin, await linkCode(origin, token, access), access);
  const sender = `${encodeURIComponent("far-env")}/${encodeURIComponent("far:thread")}/${encodeURIComponent("Far work")}`;
  return { token: session, ...mcp({ url: `${origin}/mcp`, headers: { authorization: `Bearer ${session}` } }, { "t3-sender-thread": sender, "t3-link-label": "Far", ...says }) };
}
