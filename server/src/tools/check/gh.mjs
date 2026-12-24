// `gh` for checks: hands `gh api` to the stand-in GitHub on the socket that comes first, and knows nothing else.
import http from "node:http";
import fs from "node:fs";

const [socketPath, ...args] = process.argv.slice(2);
if (args.join(" ") === "config get http_unix_socket") { console.log(socketPath); process.exit(0); }
if (args[0] !== "api" || args[args.indexOf("--hostname") + 1] !== "github.com") { process.stderr.write(`the stand-in knows only gh api, not ${args.join(" ")}\n`); process.exit(1); }
const headers = {};
let method, where;
for (let i = 1; i < args.length; i++) {
  if (args[i] === "--hostname" || args[i] === "--input" || args[i] === "--jq") i++;
  else if (args[i] === "--method" || args[i] === "-X") method = args[++i];
  else if (args[i] === "--header" || args[i] === "-H") { const [name, ...rest] = args[++i].split(":"); headers[name.toLowerCase()] = rest.join(":").trim(); }
  else if (!args[i].startsWith("-")) where = args[i];
}
const body = args.includes("--input") ? fs.readFileSync(0) : undefined;
const req = http.request({ socketPath, path: `/${where}`, method: method ?? (body ? "POST" : "GET"), headers: { ...headers, ...(body && { "content-length": body.length }) } }, (res) => {
  const parts = [];
  res.on("data", (part) => parts.push(part));
  res.on("end", () => {
    if (args.includes("--include")) process.stdout.write(`HTTP/2.0 ${res.statusCode} Stand-In\r\n${Object.entries(res.headers).map(([k, v]) => `${k}: ${v}\r\n`).join("")}\r\n`);
    process.stdout.write(Buffer.concat(parts), () => process.exit(res.statusCode < 300 ? 0 : 1));
  });
});
req.on("error", (error) => { process.stderr.write(`${error.message}\n`); process.exit(1); });
req.end(body);
