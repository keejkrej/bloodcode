// A small RPC client for differential tests, against the official server or ours.
import { spawn, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

const TOKEN_TYPE = "urn:ietf:params:oauth:token-type:access_token";

/** The original emits a login code. For an unattended Bloodcode, ask its local CLI explicitly. */
export function pairingForTest(log, binary, env) {
  const text = readFileSync(log, "utf8");
  if (!binary) return /(?:token=|Token: )([A-Za-z0-9]+)/.exec(text)?.[1];
  if (!text.includes("Bloodcode server is ready.")) return;
  if (!env.BLOODCODE_HOME || /[\\/]\.t3[\\/]?$/.test(env.BLOODCODE_HOME)) throw new Error("Missing isolated Bloodcode home");
  const made = spawnSync(binary, ["auth", "pairing", "create", "--json", "--base-dir", env.BLOODCODE_HOME], { env, encoding: "utf8", timeout: 10000 });
  if (made.status !== 0) throw new Error("Could not issue a test credential");
  try { return JSON.parse(made.stdout).credential; } catch { throw new Error("Malformed pairing response"); }
}

/** Trades a pairing token for a bearer token and keeps it in `tokenFile` for later calls. */
export async function bearer(origin, tokenFile, pairing) {
  if (/^(driver|engine):/.test(origin)) return "";
  if (!pairing) return readFileSync(tokenFile, "utf8").trim();
  const response = await fetch(origin + "/oauth/token", {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
      subject_token: pairing,
      subject_token_type: "urn:t3:params:oauth:token-type:environment-bootstrap",
      requested_token_type: TOKEN_TYPE,
      client_label: "bloodcode oracle",
    }),
  });
  if (!response.ok) throw new Error(`pairing failed: ${response.status}`);
  const { access_token } = await response.json();
  writeFileSync(tokenFile, access_token, { mode: 0o600 });
  return access_token;
}

/** `driver:BINARY:DB_FILE` stands for our code without a server around it. */
function connectDriver(origin) {
  const [, binary, file] = origin.split(":");
  const child = spawn(binary, [file], { stdio: ["pipe", "pipe", "inherit"] });
  const waiting = [];
  createInterface({ input: child.stdout }).on("line", (line) => waiting.shift()(JSON.parse(line).output));
  const call = (method, input = {}) => {
    child.stdin.write(JSON.stringify({ method, input }) + "\n");
    return new Promise((resolve) => waiting.push(resolve));
  };
  return { call, close: () => child.stdin.end() };
}

/** `engine:BINARY:DB_FILE` is our engine without a socket: the same messages, one per line. */
function engineSocket(origin) {
  const [, binary, file] = origin.split(":");
  const child = spawn(binary, ["engine", file], { stdio: ["pipe", "pipe", "inherit"] });
  const socket = { onmessage: null, onprovider: null };
  createInterface({ input: child.stdout }).on("line", (data) => {
    if (JSON.parse(data).requestId) socket.onmessage({ data });
    else socket.onprovider?.(JSON.parse(data));
  });
  const write = (line) => child.stdin.write(JSON.stringify(line) + "\n");
  socket.send = (text) => {
    const m = JSON.parse(text);
    if (m._tag === "Request") write({ id: m.id, method: m.tag, input: m.payload });
    if (m._tag === "Interrupt") write({ id: m.requestId, method: "cancel!" });
  };
  socket.event = (input) => write({ method: "EVENT", input });
  const gone = new Promise((resolve) => child.on("exit", resolve));
  socket.close = () => (child.stdin.end(), gone);
  socket.kill = () => (child.kill("SIGKILL"), gone);
  return socket;
}

async function openSocket(origin, token) {
  const ticketResponse = await fetch(origin + "/api/auth/websocket-ticket/rpc", {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
  });
  const { ticket } = await ticketResponse.json();
  const socket = new WebSocket(
    `${origin.replace("http", "ws")}/ws?orchestrationProtocol=2&wsTicket=${encodeURIComponent(ticket)}`,
  );
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = () => reject(new Error("socket failed"));
  });
  return socket;
}

export async function connect(origin, token) {
  if (origin.startsWith("driver:")) return connectDriver(origin);
  const socket = origin.startsWith("engine:") ? engineSocket(origin) : await openSocket(origin, token);
  let next = 1;
  const pending = new Map();
  socket.onmessage = (event) => {
    for (const message of [JSON.parse(event.data)].flat()) {
      const entry = pending.get(message.requestId);
      if (!entry) continue;
      if (message._tag === "Chunk") {
        entry.items.push(...message.values);
        entry.onItems?.(message.values);
        socket.send(JSON.stringify({ _tag: "Ack", requestId: message.requestId }));
      } else if (message._tag === "Exit") {
        pending.delete(message.requestId);
        entry.resolve(message.exit);
      }
    }
  };
  const send = (tag, payload, onItems) => {
    const id = String(next++);
    const items = [];
    const exit = new Promise((resolve) => pending.set(id, { items, onItems, resolve }));
    socket.send(JSON.stringify({ _tag: "Request", id, tag, payload, headers: [] }));
    return { id, items, exit };
  };
  return {
    /** The exit of a unary call. */
    call: (tag, payload = {}) => send(tag, payload).exit,
    /** A stream; `items` grows as chunks arrive. */
    stream: (tag, payload = {}, onItems) => send(tag, payload, onItems),
    interrupt: (stream) =>
      socket.send(JSON.stringify({ _tag: "Interrupt", requestId: stream.id })),
    close: () => socket.close(),
    /** With `engine:` only: hears provider commands, and speaks for the provider. */
    onProvider: (hear) => (socket.onprovider = hear),
    event: (input) => socket.event(input),
    kill: () => socket.kill(),
  };
}
