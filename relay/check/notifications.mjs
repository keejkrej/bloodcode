// Loopback-only test client. Node's browser WebSocket cannot send DPoP request headers.
import crypto from "node:crypto";
import http from "node:http";
import { press } from "./stand.mjs";

export async function signInDevice(device, browser, back = "bloodcode://signin") {
  const { to } = await press(browser, await browser.open(device.opens(back)), device.r);
  const callback = new URL(to);
  if (!to.startsWith(back + "?") || callback.searchParams.get("state") !== device.state) throw new Error("sign-in did not return to the requesting device");
  const token = (await device.enter(callback.searchParams.get("code"))).json;
  if (token?.token_type !== "DPoP" || !token.access_token) throw new Error("the native exchange failed");
  device.token = token.access_token;
  return device;
}

export function clientFrame(opcode, body = "") {
  const bytes = Buffer.from(body);
  if (bytes.length > 125) throw new Error("control frame is too long");
  const mask = crypto.randomBytes(4);
  for (let i = 0; i < bytes.length; i++) bytes[i] ^= mask[i & 3];
  return Buffer.concat([Buffer.from([128 | opcode, 128 | bytes.length]), mask, bytes]);
}

export function feed(device, { after, token = device.token, proof } = {}) {
  const { domain, port } = device.r;
  const url = new URL(device.base + "/feed");
  if (after !== undefined) url.searchParams.set("after", after);
  const key = crypto.randomBytes(16).toString("base64");
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: "127.0.0.1", port, path: url.pathname + url.search, agent: false, headers: {
        host: domain, connection: "Upgrade", upgrade: "websocket", "sec-websocket-key": key, "sec-websocket-version": "13",
        "x-forwarded-for": device.address, authorization: "DPoP " + token, dpop: proof ?? device.proof("GET", url.href, { token }),
      },
    });
    req.on("error", reject);
    req.setTimeout(8000, () => req.destroy(new Error("feed handshake timed out")));
    req.once("response", (response) => { response.resume(); resolve({ status: response.statusCode, frames: [], closed: true }); });
    req.once("upgrade", (response, socket, head) => {
      socket.setTimeout(0);
      const accept = crypto.createHash("sha1").update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
      if (response.headers["sec-websocket-accept"] !== accept) { socket.destroy(); reject(new Error("bad WebSocket handshake")); return; }
      const result = { socket, status: response.statusCode, frames: [], pongs: [], closed: false };
      let pending = Buffer.alloc(0);
      const read = (bytes) => {
        pending = Buffer.concat([pending, bytes]);
        while (pending.length >= 2) {
          if (!(pending[0] & 128) || (pending[1] & 128)) throw new Error("invalid server frame");
          const opcode = pending[0] & 15;
          const n = pending[1] & 127;
          const start = n === 127 ? 10 : n === 126 ? 4 : 2;
          if (pending.length < start) return;
          const length = start === 10 ? Number(pending.readBigUInt64BE(2)) : start === 4 ? pending.readUInt16BE(2) : n;
          if (length > 8 * 1024 * 1024) throw new Error("oversized feed frame");
          if (pending.length < start + length) return;
          const body = pending.subarray(start, start + length);
          pending = pending.subarray(start + length);
          if (opcode === 1) result.frames.push(JSON.parse(body));
          else if (opcode === 9) socket.write(clientFrame(10, body));
          else if (opcode === 10) result.pongs.push(body.toString());
          else if (opcode === 8) socket.end();
          else throw new Error("unexpected feed opcode");
        }
      };
      socket.on("error", () => { result.closed = true; });
      socket.on("close", () => { result.closed = true; });
      socket.on("data", read);
      read(head);
      resolve(result);
    });
    req.end();
  });
}
