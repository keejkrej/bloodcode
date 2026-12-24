// Runs one scenario on four pairs of servers: official on official, which is the model, ours on the
// official, the official on ours, and ours on ours. Every answer must be the model's. All on fresh
// homes, on loopback, with stand-in agents.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openLab, official } from "./lab.mjs";
import { linkCode } from "./far.mjs";
import { check, finish } from "../../../../tools/test-server.mjs";

const settings = { defaultModelSelection: { instanceId: "codex", model: "gpt-6-luna" } };
const idOf = async (origin) => (await (await fetch(`${origin}/.well-known/t3/environment`)).json()).environmentId;

const sorted = (x) => Array.isArray(x) ? x.map(sorted) : x && typeof x === "object" ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, sorted(x[k])])) : x;
/** An answer without what differs from run to run: ids, times, ports, and how far a wake is. */
export const plain = (x) => JSON.stringify(sorted(x) ?? null).replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "UUID").replace(/127\.0\.0\.1:\d+/g, "HOST").replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "TIME").replace(/launch(:|%3A)[0-9a-f]{64}/g, "launch$1ID")
  // The original names the MCP session where ours names the thread.
  .replace(/command%3Amcp%3A[\w.-]+?%3A/g, "command%3Amcp%3AWHO%3A").replace(/runtime-request:[^"\\]+/g, "REQUEST").replace(/"sequence":\d+/g, '"sequence":0').replace(/\(…[0-9a-f]{4}\)/g, "(…ID)")
  .replace(/(turn-item(?::|%3A)link-request(?::|%3A)[\w.-]+(?::|%3A))[\w.-]+/g, "$1WHO")
  .replace(/"delivery":"(?:pending|claimed|delivered)"/g, '"delivery":"on its way"')
  // Why a connection failed is a word the official server knows, but its own program leaves out.
  .replace(/ did not answer \([A-Z]+\)/g, " did not answer");

/** `scenario` gets both labs, `keep(name, answer)`, and `linked(access)`, which links `a` to `b`. */
export async function comparePairs(script, port, scenario, { prepare, localCheck } = {}) {
  const [binary, given = port, mode] = process.argv.slice(2);
  if (!binary) throw new Error(`usage: node ${script}.mjs T3 [PORT]`);
  const run = async (name, near, far, from) => {
    const got = {};
    const keep = (key, answer) => { got[key] = answer; return answer; };
    const [a, b] = await Promise.all([openLab(near, String(from), { settings, prepare }), openLab(far, String(from + 1), { settings, prepare })]);
    const [here, there] = [from, from + 1].map((p) => `http://127.0.0.1:${p}`);
    const linked = async (access, url = there) => a.rpc("peerLinks.link", { url, access, pairingCode: await linkCode(there, b.server.token, access) });
    try {
      const [me, it] = await Promise.all([idOf(here), idOf(there)]);
      await scenario({ name, near: near === binary ? "ours" : "official", got, keep, a, b, here, there, me, it, linked, local: mode === "--local" });
    } catch (error) { check(`${name} ran to its end`, false, error.stack.slice(0, 1500)); }
    await Promise.all([a.stop(), b.stop()]);
    for (const lab of [a, b]) rmSync(lab.root, { recursive: true, force: true });
    return got;
  };
  const from = Number(given);
  if (mode === "--local") {
    if (!localCheck) throw new Error(`${script} does not have local assertions`);
    localCheck(await run("local pair", binary, binary, from));
    finish(mkdtempSync(join(tmpdir(), "t3-check-")));
  }
  if (!official) throw new Error("Set T3_OFFICIAL to an isolated reference binary for a comparison.");
  const pairs = [["official on official", official, official], ["ours on the official", binary, official], ["the official on ours", official, binary], ["ours on ours", binary, binary]];
  const [model, ...others] = await Promise.all(pairs.map(([name, near, far], i) => run(name, near, far, from + 2 * i)));
  for (const [i, [name]] of pairs.slice(1).entries())
    for (const key of new Set([...Object.keys(model), ...Object.keys(others[i])])) {
      const [is, was] = [plain(others[i][key]), plain(model[key])];
      let at = 0;
      while (at < is.length && is[at] === was[at]) at += 1;
      const near = (text) => text.slice(Math.max(0, at - 60), at + 300);
      check(`${name}: ${key}`, is === was, `\n     got    ${near(is)}\n     wanted ${near(was)}`);
    }
  // Every answer of every pair, for `diff`.
  if (process.env.DUMP) for (const [i, [name]] of pairs.entries()) writeFileSync(join(process.env.DUMP, `${script}-${name.replaceAll(" ", "-")}.json`), JSON.stringify(Object.fromEntries(Object.entries([model, ...others][i]).sort().map(([k, v]) => [k, JSON.parse(plain(v))])), null, 1));
  if (process.env.SHOW) for (const [key, value] of Object.entries(model)) console.log(`     ${key}: ${plain(value).slice(0, 1500)}`);
  finish(mkdtempSync(join(tmpdir(), "t3-check-")));
}
