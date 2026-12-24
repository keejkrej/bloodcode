// A command MCP server with one tool, for mcp-check.mjs: `node mcp-stub.mjs NAME [DELAY_MS|never] [MORE]`.
// It notes how it was started in the file that STARTED names, with a hash of the secret it was given.
import crypto from "node:crypto";
import fs from "node:fs";
import { createInterface } from "node:readline";

const [name, delay = "0"] = process.argv.slice(2);
const { STARTED, TOKEN, PROFILE, BLOODCODE_THREAD_ID } = process.env;
if (STARTED) fs.appendFileSync(STARTED, `${JSON.stringify({ name, args: process.argv.slice(3), pid: process.pid, cwd: process.cwd(), thread: BLOODCODE_THREAD_ID, inherited: Boolean(process.env.T3CODE_THREAD_ID), token: TOKEN && crypto.createHash("sha1").update(TOKEN).digest("hex"), profile: PROFILE })}\n`);
const answer = (m) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...m })}\n`);
createInterface({ input: process.stdin }).on("line", async (line) => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined || delay === "never") return;
  if (method === "initialize") {
    await new Promise((done) => setTimeout(done, Number(delay) || 0));
    answer({ id, result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name, version: "1" } } });
  } else if (method === "tools/list") answer({ id, result: { tools: [{ name: "peek", description: `peek at ${name}`, inputSchema: { type: "object", properties: {} } }] } });
  else if (method === "tools/call" && name === "good" && params?.name === "peek" && Object.keys(params.arguments ?? {}).length === 0) answer({ id, result: { content: [{ type: "text", text: "peeked at good" }] } });
  else answer({ id, error: { code: -32601, message: "no" } });
});
