// Stands in for `claude` without a model. It is signed in, answers what a server asks when it looks at
// the program, and with `-p` it writes review guides: see tools/stand-in-guide.mjs.
import fs from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { guide, note } from "./stand-in-guide.mjs";

const args = process.argv.slice(2);
if (args.includes("--version")) { console.log("2.1.170 (Claude Code)"); process.exit(0); }
if (args[0] === "auth") { console.log(JSON.stringify({ loggedIn: true })); process.exit(0); }
const answers = {
  initialize: { commands: [], agents: [], output_style: "default", available_output_styles: [], models: [], account: { email: "t@example.com", subscriptionType: "max", apiProvider: "firstParty" } },
  get_usage: { rate_limits_available: false }, get_settings: { effective: {}, sources: [] },
};
if (args.includes("-p")) {
  const prompt = fs.readFileSync(0, "utf8");
  const said = args[args.indexOf("--settings") + 1];
  const file = said.startsWith("{") ? undefined : said;
  note({ args: args.map((a) => (a === file ? "SETTINGS" : a)), settings: JSON.parse(file ? fs.readFileSync(file, "utf8") : said), secret: file && (fs.statSync(path.dirname(file)).mode & 0o777).toString(8), prompt });
  console.log(JSON.stringify([{ type: "system" }, { type: "result", subtype: "success", is_error: false, structured_output: await guide(prompt) }]));
} else {
  for await (const line of createInterface({ input: process.stdin })) {
    const { type, request_id, request } = JSON.parse(line);
    if (type === "control_request") console.log(JSON.stringify({ type: "control_response", response: { subtype: "success", request_id, response: answers[request.subtype] ?? {} } }));
  }
}
