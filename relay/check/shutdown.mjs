// Slow issuer on loopback. Keep the hub responsive and stop gracefully while callbacks queue.
import path from "node:path";
import { Browser, check, finish, pause, relay, signIn, signInService, stop, until } from "./stand.mjs";

const service = await signInService();
const hub = await relay(path.resolve(process.argv[2]), service);
const discovery = "/oauth/.well-known/openid-configuration";
const slow = new Browser("198.51.100.1");
const calls = [];
service.beforeRequest = async (name) => {
  calls.push(name);
  if (name === discovery) await pause(5000);
  if (name === "/oauth/token") await pause(9000);
};
const began = performance.now();
const attempt = await signIn(slow, hub);
const elapsed = performance.now() - began;
check("discovery, token exchange and verification share ten seconds", attempt.status === 403 &&
  calls.includes("/oauth/token") && !calls.includes("/oauth/jwks") && elapsed < 13000 && !slow.cookies(hub.domain).includes("__Host-homeport="));

const paused = Promise.withResolvers();
const pending = [];
service.beforeRequest = async (name) => {
  pending.push(name);
  if (name === discovery) await paused.promise;
};
const signingIn = Array.from({ length: 5 }, (_, i) =>
  signIn(new Browser("198.51.100." + (10 + i)), hub).then((response) => response.status, () => 0));
check("another sign-in can start while discovery is blocked", await until(() =>
  pending.includes(discovery) && pending.filter((name) => name === "/oauth/auth").length === signingIn.length, 3000));
await pause(150);
const stopping = stop(hub.child);
await pause(1300); // The signal watcher is checked at least once per second.
paused.resolve();
await stopping;
const results = await Promise.all(signingIn);
check("SIGTERM discards queued callbacks and stops before sending the active code", hub.child.exitCode === 0 &&
  pending.filter((name) => name === discovery).length === 1 && !pending.includes("/oauth/token") &&
  !pending.includes("/oauth/jwks") && results.every((status) => status !== 200));
await finish();
