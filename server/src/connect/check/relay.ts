// The original relay's own code on local ports, with stand-ins for what lies outside it: the
// sign-in service, Cloudflare's API and Cloudflare's edge. setup.sh copies this file into a copy of
// the original's infra/relay, which is where its imports resolve. Nothing here leaves this machine.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeHttps from "node:https";
import * as NodeNet from "node:net";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Boundaries from "../testkit/story/Boundaries.ts";

const dir = process.argv[2]!;
const base = Number(process.argv[3]);
const PORTS = { relay: base, signIn: base + 1, control: base + 2, edge: base + 3 };
const RELAY = `https://localhost:${PORTS.relay}`;
const tls = { key: NodeFS.readFileSync(`${dir}/key.pem`), cert: NodeFS.readFileSync(`${dir}/cert.pem`) };
const log = (line: Record<string, unknown>) =>
  NodeFS.appendFileSync(`${dir}/relay.jsonl`, `${JSON.stringify({ at: Date.now(), ...line })}\n`);

const readBody = async (request: NodeHttp.IncomingMessage) => {
  const parts: Buffer[] = [];
  for await (const part of request) parts.push(part as Buffer);
  return Buffer.concat(parts);
};
const headersOf = (request: NodeHttp.IncomingMessage) => {
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers))
    if (typeof value === "string") headers.set(name, value);
  return headers;
};
const answer = (response: NodeHttp.ServerResponse, status: number, body: unknown) => {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
};

const main = Effect.gen(function* () {
  const ctx = yield* Boundaries.makeRelayTestContext({ config: { relayIssuer: RELAY } });
  const run = <A>(effect: Effect.Effect<A, unknown>) => Effect.runPromise(effect as Effect.Effect<A>);

  // What a test may bend: make the relay lie, redirect or fail.
  const bend = {
    accessTokenSeconds: 3600,
    signInFails: 0,
    relayStatus: 0,
    redirect: "",
    // Takes requests and never answers.
    hang: false,
    devicePending: 0,
    logHosts: false,
    // Changes members of the relay's own answers on paths that contain `on`.
    lie: null as null | { on: string; set: Record<string, unknown> },
  };
  const lied = (path: string, text: string) => {
    if (!bend.lie || !path.includes(bend.lie.on)) return text;
    const value = JSON.parse(text);
    for (const [where, what] of Object.entries(bend.lie.set)) {
      const names = where.split("."), last = names.pop()!;
      const holder = names.reduce((at: any, name) => at?.[name], value);
      if (!holder) continue;
      if (what === undefined || what === "(removed)") delete holder[last]; else holder[last] = what;
    }
    log({ to: "relay", path, lied: Object.keys(bend.lie.set) });
    return JSON.stringify(value);
  };

  // --- sign-in ---
  const people = new Map<string, { email: string }>();
  const addPerson = (userId: string) => {
    if (!people.has(userId)) people.set(userId, { email: `${userId}@example.test` });
    return people.get(userId)!;
  };
  addPerson("user_one");
  let nextPerson = "user_one";
  const refreshTokens = new Map<string, string>();
  const deviceCodes = new Map<string, { userId: string; polls: number }>();
  const codes = new Map<string, { userId: string; challenge: string }>();
  const issue = (userId: string) => {
    const access = `oauth-${NodeCrypto.randomUUID()}`;
    const refresh = `refresh-${NodeCrypto.randomUUID()}`;
    ctx.identity.addUser(userId, { oauthToken: access, email: addPerson(userId).email });
    refreshTokens.set(refresh, userId);
    const claims = Buffer.from(JSON.stringify({ sub: userId, email: addPerson(userId).email }));
    return {
      access_token: access,
      refresh_token: refresh,
      id_token: `e30.${claims.toString("base64url")}.c2ln`,
      expires_in: bend.accessTokenSeconds,
      token_type: "Bearer",
    };
  };
  const signIn = NodeHttps.createServer(tls, async (request, response) => {
    const form = new URLSearchParams((await readBody(request)).toString());
    const url = new URL(request.url!, `https://localhost:${PORTS.signIn}`);
    log({ to: "sign-in", path: url.pathname, grant: form.get("grant_type"), client: form.get("client_id"), scope: form.get("scope") });
    if (bend.signInFails > 0) {
      bend.signInFails -= 1;
      return answer(response, 503, { error: "temporarily_unavailable" });
    }
    if (url.pathname === "/oauth/device_authorization") {
      const code = NodeCrypto.randomUUID();
      deviceCodes.set(code, { userId: nextPerson, polls: 0 });
      return answer(response, 200, {
        device_code: code,
        user_code: "STND-RELY",
        verification_uri: `https://localhost:${PORTS.signIn}/device`,
        expires_in: 600,
        interval: 1,
      });
    }
    if (url.pathname !== "/oauth/token") return answer(response, 404, { error: "not_found" });
    switch (form.get("grant_type")) {
      case "urn:ietf:params:oauth:grant-type:device_code": {
        const wait = deviceCodes.get(form.get("device_code") ?? "");
        if (!wait) return answer(response, 400, { error: "expired_token" });
        if (wait.polls++ < bend.devicePending) return answer(response, 400, { error: "authorization_pending" });
        deviceCodes.delete(form.get("device_code")!);
        return answer(response, 200, issue(wait.userId));
      }
      case "authorization_code": {
        const wait = codes.get(form.get("code") ?? "");
        const challenge = NodeCrypto.createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url");
        if (!wait || wait.challenge !== challenge) return answer(response, 400, { error: "invalid_grant" });
        codes.delete(form.get("code")!);
        return answer(response, 200, issue(wait.userId));
      }
      case "refresh_token": {
        // Each refresh token works once, so two servers sharing one would show here.
        const userId = refreshTokens.get(form.get("refresh_token") ?? "");
        if (!userId) return answer(response, 400, { error: "invalid_grant" });
        refreshTokens.delete(form.get("refresh_token")!);
        return answer(response, 200, issue(userId));
      }
      default:
        return answer(response, 400, { error: "unsupported_grant_type" });
    }
  });

  // --- Cloudflare's edge ---
  interface Connector {
    readonly tunnelId: string;
    readonly pid: number;
    readonly response: NodeHttp.ServerResponse;
  }
  const connectors = new Set<Connector>();
  const tunnelByToken = (token: string) =>
    [...ctx.cloudflare.tunnels.values()].find((tunnel) => tunnel.token === token && tunnel.deletedAt === null);
  const originOf = (hostname: string) => {
    for (const { tunnelId } of connectors) {
      const rule = ctx.cloudflare.tunnels.get(tunnelId)?.ingress.find((entry) => entry.hostname === hostname);
      if (rule) return new URL(rule.service);
    }
    return null;
  };
  const known = (hostname: string) =>
    [...ctx.cloudflare.dnsRecords.values()].some((record) => record.name === hostname);
  const edgeHeaders = (headers: NodeHttp.IncomingHttpHeaders, hostname: string) => ({
    ...headers,
    host: hostname,
    "cf-ray": "stand-in-LOCAL",
    "cf-connecting-ip": "203.0.113.7",
    "x-forwarded-for": "203.0.113.7",
    "x-forwarded-proto": "https",
  });
  const hostnameOf = (request: NodeHttp.IncomingMessage) => (request.headers.host ?? "").split(":")[0]!;
  const edge = NodeHttps.createServer(tls, (request, response) => {
    const hostname = hostnameOf(request);
    const origin = originOf(hostname);
    log({ to: "edge", method: request.method, path: request.url?.split("?")[0], live: origin !== null });
    if (!origin) {
      response.writeHead(530, { "content-type": "text/plain" });
      return response.end("error code: 1033");
    }
    const upstream = NodeHttp.request(
      { host: origin.hostname, port: origin.port, method: request.method, path: request.url, headers: edgeHeaders(request.headers, hostname) },
      (reply) => {
        response.writeHead(reply.statusCode ?? 502, reply.headers);
        reply.pipe(response);
      },
    );
    upstream.on("error", () => { response.writeHead(502); response.end("bad gateway"); });
    request.pipe(upstream);
  });
  edge.on("upgrade", (request, socket, head) => {
    const hostname = hostnameOf(request);
    const origin = originOf(hostname);
    log({ to: "edge", method: "UPGRADE", path: request.url?.split("?")[0], live: origin !== null });
    if (!origin) return socket.destroy();
    const upstream = NodeNet.connect(Number(origin.port), origin.hostname, () => {
      const headers = Object.entries(edgeHeaders(request.headers, hostname))
        .map(([name, value]) => `${name}: ${String(value)}\r\n`).join("");
      upstream.write(`GET ${request.url} HTTP/1.1\r\n${headers}\r\n`);
      upstream.write(head);
      socket.pipe(upstream);
      upstream.pipe(socket);
    });
    upstream.on("error", () => socket.destroy());
    socket.on("error", () => upstream.destroy());
    socket.on("close", () => upstream.destroy());
  });

  // The relay asks a host through its tunnel, so an unknown host answers as the edge would.
  ctx.http.hostResponders.get = ((hostname: string) => {
    if (!known(hostname)) return undefined;
    return (recorded: Boundaries.RecordedExternalRequest) =>
      Effect.promise(() => new Promise<Response>((resolve) => {
        const origin = originOf(hostname);
        const url = new URL(recorded.url);
        log({ to: "host", path: url.pathname, live: origin !== null });
        if (!origin) return resolve(new Response("error code: 1033", { status: 530 }));
        const request = NodeHttp.request(
          { host: origin.hostname, port: origin.port, method: recorded.method, path: url.pathname + url.search,
            headers: edgeHeaders({ ...recorded.headers, "content-length": String(recorded.bodyBytes.length) }, hostname) },
          (reply) => {
            const parts: Buffer[] = [];
            reply.on("data", (part: Buffer) => parts.push(part));
            reply.on("end", () => {
              log({ to: "host", path: url.pathname, status: reply.statusCode, body: bend.logHosts ? Buffer.concat(parts).toString() : undefined });
              resolve(new Response(Buffer.concat(parts), { status: reply.statusCode ?? 502, headers: { "content-type": reply.headers["content-type"] ?? "text/plain" } }));
            });
          },
        );
        request.on("error", () => resolve(new Response("bad gateway", { status: 502 })));
        request.end(Buffer.from(recorded.bodyBytes));
      }));
  }) as typeof ctx.http.hostResponders.get;

  // --- the relay ---
  const relay = NodeHttps.createServer(tls, async (request, response) => {
    const body = await readBody(request);
    const path = (request.url ?? "/").split("?")[0]!;
    if (bend.hang) return log({ to: "relay", method: request.method, path, hangs: true });
    if (bend.redirect) {
      log({ to: "relay", method: request.method, path, status: 302 });
      response.writeHead(302, { location: bend.redirect });
      return response.end();
    }
    if (bend.relayStatus) {
      log({ to: "relay", method: request.method, path, status: bend.relayStatus });
      return answer(response, bend.relayStatus, { error: "bent" });
    }
    const reply = await run(ctx.fetch(`${RELAY}${request.url}`, {
      method: request.method!,
      headers: headersOf(request),
      ...(body.length > 0 ? { body } : {}),
    }));
    log({ to: "relay", method: request.method, path, status: reply.status, ...(reply.status >= 400 ? { reply: reply.text.slice(0, 400) } : {}) });
    const headers: Record<string, string> = {};
    reply.headers.forEach((value, name) => { if (name !== "content-length") headers[name] = value; });
    response.writeHead(reply.status, headers);
    response.end(reply.status < 400 ? lied(path, reply.text) : reply.text);
  });

  // --- how the stand-in cloudflared and the tests reach this process ---
  const control = NodeHttp.createServer(async (request, response) => {
    const url = new URL(request.url!, "http://localhost");
    const body = (await readBody(request)).toString();
    const input = body ? JSON.parse(body) : {};
    switch (url.pathname) {
      case "/connector": {
        const tunnel = tunnelByToken(String(request.headers["tunnel-token"]));
        if (!tunnel) return answer(response, 401, {});
        const connector: Connector = { tunnelId: tunnel.id, pid: input.pid, response };
        connectors.add(connector);
        log({ to: "connector", tunnel: tunnel.id, pid: input.pid, live: connectors.size });
        tunnel.connections = 4;
        tunnel.status = "healthy";
        response.writeHead(200, { "content-type": "application/json" });
        response.write(`${JSON.stringify({ ingress: tunnel.ingress })}\n`);
        response.on("close", () => {
          connectors.delete(connector);
          if (![...connectors].some((other) => other.tunnelId === tunnel.id)) {
            tunnel.connections = 0;
            tunnel.status = "down";
            tunnel.connsInactiveAt = new Date().toISOString();
          }
          log({ to: "connector", tunnel: tunnel.id, pid: input.pid, live: connectors.size, gone: true });
        });
        return;
      }
      case "/bend":
        Object.assign(bend, input);
        return answer(response, 200, bend);
      case "/person":
        nextPerson = input.userId;
        addPerson(nextPerson);
        return answer(response, 200, {});
      case "/session": {
        // What a signed-in phone or browser holds.
        const user = ctx.identity.addUser(input.userId, { email: addPerson(input.userId).email, sessionToken: `e30.${Buffer.from(JSON.stringify({ sub: input.userId, nonce: NodeCrypto.randomUUID() })).toString("base64url")}.c2ln` });
        return answer(response, 200, { token: user.sessionToken });
      }
      case "/approve-code": {
        // The hosted app's /connect page, once the person agrees.
        const code = NodeCrypto.randomUUID();
        codes.set(code, { userId: input.userId, challenge: input.challenge });
        return answer(response, 200, { code });
      }
      case "/sign": {
        // A token as the relay signs it, or with a key that is not the relay's.
        const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
        const signed = `${part({ alg: "EdDSA", typ: input.typ, ...input.header })}.${part(input.claims)}`;
        const relayKey: any = ctx.config.cloudMintPrivateKey;
        const key = input.stranger ? NodeCrypto.generateKeyPairSync("ed25519").privateKey
          : NodeCrypto.createPrivateKey(typeof relayKey === "string" ? relayKey : Redacted.value(relayKey));
        return answer(response, 200, { token: `${signed}.${NodeCrypto.sign(null, Buffer.from(signed), key).toString("base64url")}` });
      }
      case "/drop":
        for (const connector of connectors) connector.response.destroy();
        return answer(response, 200, {});
      case "/delete-tunnels":
        for (const tunnel of ctx.cloudflare.tunnels.values()) tunnel.deletedAt = new Date().toISOString();
        for (const connector of connectors) connector.response.destroy();
        return answer(response, 200, {});
      case "/sql":
        return answer(response, 200, (await ctx.pg.query(input.sql)).rows);
      case "/state":
        return answer(response, 200, {
          tunnels: [...ctx.cloudflare.tunnels.values()].map(({ token: _token, ...tunnel }) => tunnel),
          connectors: [...connectors].map(({ tunnelId, pid }) => ({ tunnelId, pid })),
          pushes: ctx.http.apnsRequests.map((push) => ({ url: push.url, body: JSON.parse(push.bodyText || "null") })),
          mintPublicKey: ctx.config.cloudMintPublicKey,
        });
      default:
        return answer(response, 404, {});
    }
  });

  yield* Effect.promise(() => Promise.all([
    [relay, PORTS.relay], [signIn, PORTS.signIn], [control, PORTS.control], [edge, PORTS.edge],
  ].map(([server, port]) => new Promise<void>((resolve) => (server as NodeNet.Server).listen(port as number, "127.0.0.1", resolve)))));
  setInterval(() => {
    void run(ctx.drainApnsQueue()).catch(() => {});
    void run(ctx.drainTunnelReleaseQueue()).catch(() => {});
  }, 500);
  setInterval(() => void run(ctx.runCron()).catch(() => {}), 60_000);
  console.log(`relay ready on ${RELAY}`);
  yield* Effect.never;
});

await Effect.runPromise(Effect.scoped(main));
