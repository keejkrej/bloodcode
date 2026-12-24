// Stands in for the `gh` program in checks that change things on GitHub. It never opens a connection:
// tools/stand-in-api.mjs answers from a file, and what it does not know is refused and marked.
// The official server asks `gh` only for its sign-in and for a socket, and then speaks to that itself.
// T3_STAND_IN_GH names the folder with `state.json` and `requests.ndjson`.
import fs from "node:fs";
import path from "node:path";
import { headers, respond } from "./stand-in-api.mjs";

const folder = process.env.T3_STAND_IN_GH;
if (!folder) { process.stderr.write("no stand-in state\n"); process.exit(1); }
const args = process.argv.slice(2);
const after = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const said = args.join(" ");
const say = (text) => { process.stdout.write(`${text}\n`); process.exit(0); };

if (said === "config get http_unix_socket") say(process.env.T3_STAND_IN_SOCKET ?? "");
if (said.startsWith("auth token")) say("stand-in");
if (said.startsWith("config get user")) say("stand-in");
if (said.startsWith("auth status")) say(JSON.stringify({ hosts: { "github.com": [{ state: "success", active: true, host: "github.com", login: "stand-in", tokenSource: "keyring", gitProtocol: "https" }] } }));
if (said === "--version") say("gh version 2.80.0 (2026-01-01)");
if (args[0] !== "api" || after("--hostname") !== "github.com" || !args.includes("--include")) {
  fs.appendFileSync(path.join(folder, "requests.ndjson"), `${JSON.stringify({ unknown: said })}\n`);
  process.stderr.write("the stand-in knows only gh api\n");
  process.exit(1);
}
const input = args.includes("--input") ? fs.readFileSync(0, "utf8") : "";
const where = args.includes("graphql") ? "graphql" : args[args.indexOf("--method") + 2];
const accept = args.find((a) => a.startsWith("Accept: ")) ?? "";
// A host that takes its time: `slow` in the state is how many milliseconds each read waits.
const { slow } = JSON.parse(fs.readFileSync(path.join(folder, "state.json"), "utf8"));
if (slow && (where === "graphql" ? !/"query":"\s*(\\n|\s)*mutation/.test(input) : (after("--method") ?? "GET") === "GET")) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, slow);
const { status, text, headers: more } = respond(folder, args.includes("graphql") ? "POST" : after("--method") ?? "GET", where, input ? JSON.parse(input) : undefined, accept);
process.stdout.write(`HTTP/2.0 ${status} Stand-In\r\n${Object.entries({ ...headers(), ...more }).map(([k, v]) => `${k}: ${v}\r\n`).join("")}\r\n${text}`);
// Not `exit`, which would cut a long answer off.
process.exitCode = status < 300 ? 0 : 1;
