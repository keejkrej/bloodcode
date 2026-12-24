#!/usr/bin/env node
// desktop.mjs PORT HOME COMMAND...: starts a server as the desktop apps start theirs, with the line
// on standard input, and prints what a person would wait for. TERM quits the app: the server gets
// TERM and, as in our app, KILL five seconds later. KILL ends this process alone: the app crashed.
import { spawn } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
const [port, home, command, ...args] = process.argv.slice(2);
const secret = randomBytes(32).toString("hex"), began = Date.now();
const token = createHmac("sha256", secret).update(`t3-desktop-bootstrap:${Math.floor(began / 43_200_000)}`).digest("hex");
const server = spawn(command, [...args, "--bootstrap-fd", "0"], { stdio: ["pipe", "inherit", "inherit"], detached: true, cwd: home });
server.stdin.end(`${JSON.stringify({ mode: "desktop", noBrowser: true, port: Number(port), t3Home: home, host: "127.0.0.1",
  desktopBootstrapToken: token, desktopBootstrapSecret: secret, tailscaleServeEnabled: false, tailscaleServePort: 443 })}\n`);
let stopping = 0;
server.on("exit", (code, signal) => {
  console.log(`desktop: server ended (${signal ?? code})${stopping ? ` ${Date.now() - stopping} ms after quitting` : " by itself"}`);
  process.exit(stopping ? 0 : 1);
});
process.on("SIGTERM", () => { stopping = Date.now(); server.kill("SIGTERM"); setTimeout(() => { console.log("desktop: KILLED after 5 s"); server.kill("SIGKILL"); }, 5000); });
console.log(`desktop: server pid ${server.pid}`);
for (;;) {
  try {
    const reply = await fetch(`http://127.0.0.1:${port}/.well-known/t3/environment`, { signal: AbortSignal.timeout(2000) });
    if (reply.ok) { await reply.json(); break; }
  } catch {}
  await new Promise((resolve) => setTimeout(resolve, 20));
}
console.log(`desktop: answers after ${Date.now() - began} ms`);
