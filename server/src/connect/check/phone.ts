// What a phone, the hosted web app or another computer does over T3 Connect, with the official
// clients' own code: sign the requests, ask the relay for the machine, connect, open the socket.
// phone.ts DIR BASEPORT KEYFILE USER STEP...  The key stays in KEYFILE, so runs share one device.
// Steps: list status connect exchange session socket rpc:TAG[:JSON] watch:TAG:SECONDS register activity pause:SECONDS unlink
//        link:PORT:TOKEN, as the web and desktop apps link the server they are signed in to
//        code:URL renew, a client without an account: a pairing link, and a new token for its session
// USER "-" has no account: such a run never talks to the relay.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeHttps from "node:https";
import * as NodeModule from "node:module";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as ManagedRelay from "../../../packages/client-runtime/src/relay/managedRelay.ts";
import * as DpopProof from "../../../packages/client-runtime/src/relay/dpopProof.ts";
import * as Remote from "../../../packages/client-runtime/src/authorization/remote.ts";
import * as RpcHttp from "../../../packages/client-runtime/src/rpc/http.ts";

const [dir, basePort, keyFile, user, ...steps] = process.argv.slice(2) as [string, string, string, string, ...string[]];
const base = Number(basePort);
const require = NodeModule.createRequire(import.meta.url);
const WebSocket = require(NodeFS.globSync(`${import.meta.dirname}/../../../node_modules/.pnpm/ws@8*/node_modules/ws`)[0]!);
const ca = NodeFS.readFileSync(`${dir}/ca.pem`);

// Names under example.test are the stand-in edge. Every other name but localhost is refused.
const target = (url: URL) => {
  if (url.hostname.endsWith(".tunnels.example.test")) return { host: "127.0.0.1", port: base + 3, servername: url.hostname };
  if (url.hostname === "localhost") return { host: "127.0.0.1", port: Number(url.port), servername: "localhost" };
  throw new Error(`not a stand-in address: ${url.origin}`);
};
const localFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const request = new Request(input as RequestInfo, init);
  const url = new URL(request.url);
  const body = Buffer.from(await request.arrayBuffer());
  return await new Promise<Response>((resolve, reject) => {
    const sent = NodeHttps.request({ ...target(url), ca, method: request.method, path: url.pathname + url.search,
      headers: { ...Object.fromEntries(request.headers), host: url.host, "content-length": body.length } }, (reply) => {
      const parts: Buffer[] = [];
      reply.on("data", (part: Buffer) => parts.push(part));
      reply.on("end", () => resolve(new Response([204, 304].includes(reply.statusCode!) ? null : Buffer.concat(parts), { status: reply.statusCode!, headers: reply.headers as Record<string, string> })));
    });
    sent.on("error", reject);
    sent.end(body);
  });
}) as typeof fetch;

if (!NodeFS.existsSync(keyFile))
  NodeFS.writeFileSync(keyFile, NodeCrypto.generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
const privateKey = NodeCrypto.createPrivateKey(NodeFS.readFileSync(keyFile));
const { crv, kty, x, y } = NodeCrypto.createPublicKey(privateKey).export({ format: "jwk" });
const key = {
  publicJwk: { crv, kty, x, y } as DpopProof.DpopProofKey["publicJwk"],
  sign: (input: Uint8Array) => Effect.sync(() => new Uint8Array(NodeCrypto.sign("sha256", input, { key: privateKey, dsaEncoding: "ieee-p1363" }))),
};
const crypto = Layer.mergeAll(Digest.layerWebCrypto, SecureRandom.layerWebCrypto);
const http = RpcHttp.layerRemoteHttpClient(localFetch);
const signer = DpopProof.layerSigner({ keyStore: "browser" as never, loadOrCreateKey: Effect.succeed(key) }).pipe(Layer.provide(crypto));
const layers = ManagedRelay.layer({ relayUrl: `https://localhost:${base}`, clientId: "t3-mobile" }).pipe(
  Layer.provideMerge(signer), Layer.provideMerge(http), Layer.provideMerge(crypto));

const control = async (path: string, body: unknown) =>
  await (await fetch(`http://127.0.0.1:${base + 2}${path}`, { method: "POST", body: JSON.stringify(body) })).json() as any;
const print = (step: string, value: unknown) => console.log(`${step}: ${JSON.stringify(value)}`);

const main = Effect.gen(function* () {
  const relay = yield* ManagedRelay.ManagedRelayClient;
  const sign = yield* ManagedRelay.ManagedRelayDpopSigner;
  const clerkToken = user === "-" ? "" : (yield* Effect.promise(() => control("/session", { userId: user }))).token;
  const machines = user === "-" ? [] : yield* relay.listEnvironments({ clerkToken });
  // PHONE_MACHINE is the machine's id. Without it there must be only one.
  const wanted = process.env.PHONE_MACHINE;
  if (!wanted && machines.length > 1) throw new Error("several machines: set PHONE_MACHINE");
  const environmentId = (wanted ?? machines[0]?.environmentId) as never;
  // PHONE_RESUME: what PHONE_SAVE kept, so an app that was signed in before goes on as it is.
  let { connected, access }: any = process.env.PHONE_RESUME ? JSON.parse(NodeFS.readFileSync(process.env.PHONE_RESUME, "utf8")) : {};
  let socket: any, id = 0;
  const waiting = new Map<string, (exit: any) => void>();
  const chunks: any[] = [];
  const call = (tag: string, payload: unknown = {}) => new Promise<any>((resolve) => {
    const n = String(++id);
    waiting.set(n, resolve);
    socket.send(JSON.stringify({ _tag: "Request", id: n, tag, payload, headers: [] }));
    setTimeout(() => resolve({ _tag: "TIMEOUT" }), 6000);
  });
  for (const step of steps) {
    const [, name, tag, more] = step.match(/^([^:]*):?([^:]*):?(.*)$/s)!;
    switch (name) {
      case "list": print(step, machines); break;
      case "status": print(step, yield* relay.getEnvironmentStatus({ clerkToken, scopes: ["environment:status"], environmentId })); break;
      case "connect":
        connected = yield* relay.connectEnvironment({ clerkToken, scopes: ["environment:connect"], environmentId, deviceId: "stand-in-phone" });
        print(step, { ...connected, credential: `${String(connected.credential).length} characters` });
        break;
      case "code": {
        const link = new URL(step.slice(5));
        connected = { credential: new URLSearchParams(link.hash.slice(1)).get("token"),
          endpoint: { httpBaseUrl: `${link.origin}/`, wsBaseUrl: `${link.origin.replace("http", "ws")}/ws` } };
        print(name, link.origin);
        break;
      }
      case "renew": {
        const url = `${connected.endpoint.httpBaseUrl.replace(/\/$/, "")}/oauth/token`;
        access = yield* Remote.exchangeRemoteDpopAccessToken({ httpBaseUrl: connected.endpoint.httpBaseUrl, credential: access.access_token,
          credentialType: "urn:ietf:params:oauth:token-type:access_token", dpopProof: yield* sign.createProof({ method: "POST", url }) } as never);
        print(step, { ...access, access_token: `${access.access_token.length} characters`, scope: undefined });
        if (process.env.PHONE_SAVE) NodeFS.writeFileSync(process.env.PHONE_SAVE, JSON.stringify({ connected, access }), { mode: 0o600 });
        break;
      }
      case "exchange": {
        const url = `${connected.endpoint.httpBaseUrl.replace(/\/$/, "")}/oauth/token`;
        access = yield* Remote.exchangeRemoteDpopAccessToken({ httpBaseUrl: connected.endpoint.httpBaseUrl, credential: connected.credential,
          dpopProof: yield* sign.createProof({ method: "POST", url }), clientMetadata: { label: "Stand-in phone", deviceType: "mobile", os: "iOS" } as never });
        print(step, { ...access, access_token: `${access.access_token.length} characters` });
        if (process.env.PHONE_SAVE) NodeFS.writeFileSync(process.env.PHONE_SAVE, JSON.stringify({ connected, access }), { mode: 0o600 });
        break;
      }
      case "session": {
        const url = `${connected.endpoint.httpBaseUrl.replace(/\/$/, "")}/api/auth/session`;
        const proof = yield* sign.createProof({ method: "GET", url, accessToken: access.access_token });
        print(step, yield* Effect.promise(async () => (await localFetch(url, { headers: { authorization: `DPoP ${access.access_token}`, dpop: proof } })).json()));
        break;
      }
      case "socket": {
        const address = new URL(yield* Remote.resolveRemoteDpopWebSocketConnectionUrl({ wsBaseUrl: connected.endpoint.wsBaseUrl,
          httpBaseUrl: connected.endpoint.httpBaseUrl, accessToken: access.access_token, createProof: (input) => sign.createProof(input as never) }));
        address.searchParams.set("orchestrationProtocol", "2");
        const to = target(new URL(address.toString().replace(/^ws/, "http")));
        socket = new WebSocket(`wss://127.0.0.1:${to.port}${address.pathname}${address.search}`, { ca, servername: to.servername, headers: { host: to.servername } });
        socket.on("message", (data: Buffer) => {
          for (const frame of [JSON.parse(data.toString().replace(/^\x1e/, ""))].flat()) {
            if (frame._tag === "Exit") waiting.get(frame.requestId)?.(frame.exit);
            if (frame._tag === "Chunk") { chunks.push(...frame.values); socket.send(JSON.stringify({ _tag: "Ack", requestId: frame.requestId })); }
            if (frame._tag === "Ping") socket.send(JSON.stringify({ _tag: "Pong" }));
          }
        });
        print(step, yield* Effect.promise(() => new Promise((resolve) => {
          socket.on("open", () => resolve("open"));
          socket.on("unexpected-response", (_: unknown, reply: any) => { let text = ""; reply.on("data", (part: Buffer) => (text += part)); reply.on("end", () => resolve(`${reply.statusCode} ${text}`)); });
          socket.on("error", (error: Error) => resolve(String(error)));
        })));
        break;
      }
      case "rpc": print(`rpc:${tag}`, JSON.stringify(yield* Effect.promise(() => call(tag!, more ? JSON.parse(more) : {}))).slice(0, 600)); break;
      case "watch":
        void call(tag!);
        yield* Effect.promise(() => new Promise((resolve) => setTimeout(resolve, Number(more || 2) * 1000)));
        print(step, JSON.stringify(chunks).slice(0, 1500));
        break;
      case "register":
        print(step, yield* relay.registerDevice({ clerkToken, payload: { deviceId: "stand-in-phone", label: "Stand-in phone", platform: "ios", iosMajorVersion: 26,
          bundleId: "com.t3tools.t3code", apsEnvironment: "production", pushToken: "aa".repeat(32), pushToStartToken: "bb".repeat(32),
          preferences: { liveActivitiesEnabled: true, notificationsEnabled: true, notifyOnApproval: true, notifyOnInput: true, notifyOnCompletion: true, notifyOnFailure: true } } }));
        break;
      case "activity": print(step, yield* relay.getAgentActivitySnapshot({ clerkToken })); break;
      case "pause": yield* Effect.promise(() => new Promise((resolve) => setTimeout(resolve, Number(tag) * 1000))); break;
      case "asks": print(step, ((yield* relay.listHostRequests({ clerkToken })) as any)); break;
      case "approve": case "reject": {
        // What a person does on the T3 Connect screen with the machine PHONE_MACHINE names.
        const asked = ((yield* relay.listHostRequests({ clerkToken })) as any).find((r: any) => r.environmentId === environmentId);
        if (!asked) { print(step, "nothing to decide"); break; }
        print(step, (yield* name === "approve" ? relay.approveHostRequest({ clerkToken, requestId: asked.requestId, hostKeyThumbprint: tag || asked.hostKeyThumbprint } as never)
          : relay.rejectHostRequest({ clerkToken, requestId: asked.requestId } as never) as any).status);
        break;
      }
      case "link": {
        const local = async (path: string, body: unknown) => {
          const r = await fetch(`http://127.0.0.1:${tag}/api/connect/${path}`, { method: "POST", headers: { authorization: `Bearer ${more}`, "content-type": "application/json" }, body: JSON.stringify(body) });
          if (!r.ok) throw new Error(`${path}: ${r.status} ${await r.text()}`);
          return await r.json() as any;
        };
        const wants = { notificationsEnabled: true, liveActivitiesEnabled: true, managedTunnelsEnabled: true };
        const relayUrl = `https://localhost:${base}`, here = `http://127.0.0.1:${tag}`;
        const { challenge } = yield* relay.createEnvironmentLinkChallenge({ clerkToken, payload: wants });
        const proof = yield* Effect.promise(() => local("link-proof", { challenge, relayIssuer: relayUrl, origin: { localHttpHost: "127.0.0.1", localHttpPort: Number(tag) },
          endpoint: { httpBaseUrl: `${here}/`, wsBaseUrl: `${here.replace("http", "ws")}/`, providerKind: "cloudflare_tunnel" } }));
        const link = (yield* relay.linkEnvironment({ clerkToken, payload: { proof, ...wants } })) as any;
        const { relayIssuer, cloudUserId, environmentCredential, cloudMintPublicKey, endpointRuntime } = link;
        print(step.split(":")[0]!, yield* Effect.promise(() => local("relay-config", { relayUrl, relayIssuer, cloudUserId, environmentCredential, cloudMintPublicKey, endpointRuntime })));
        break;
      }
      case "unlink": print(step, yield* relay.unlinkEnvironment({ clerkToken, environmentId })); break;
      default: throw new Error(`unknown step ${step}`);
    }
  }
});
Effect.runPromise(main.pipe(Effect.provide(layers)) as Effect.Effect<void>).then(
  () => process.exit(0),
  (error) => { console.log(`failed: ${error?._tag ?? ""} ${String(error?.message ?? error).slice(0, 600)} ${JSON.stringify(error).slice(0, 900)}`); process.exit(1); },
);
