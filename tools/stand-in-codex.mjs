// Writes commit messages, titles and descriptions as `codex exec` would, without a model, for
// tools/pulls-write-check.mjs. It does nothing else. What it was asked goes to `prompts.ndjson`.
import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
const after = (name) => args[args.indexOf(name) + 1];
if (args.includes("--version")) { console.log("codex-cli 0.180.0"); process.exit(0); }
if (args.includes("mcp") && args.includes("list")) { console.log("[]"); process.exit(0); }
if (args[0] !== "exec") process.exit(1);
const prompt = fs.readFileSync(0, "utf8");
fs.appendFileSync(path.join(process.env.T3_STAND_IN_GH, "prompts.ndjson"), `${JSON.stringify({ prompt, source: after("--thread-source") })}\n`);
const wanted = Object.keys(JSON.parse(fs.readFileSync(after("--output-schema"), "utf8")).properties);
const words = { title: "Add the written thing", body: "## Summary\n- It \"works\"\n\n## Testing\n- Not run", subject: "Write the thing.", branch: "written thing", needsRefinement: false };
fs.writeFileSync(after("--output-last-message"), JSON.stringify(Object.fromEntries(wanted.map((key) => [key, words[key]]))));
