// Checks the file with one-time keys for other machines and writes the one the app reads.
// usage: node invite.mjs FROM TO      It never prints what is in the file but names and numbers.
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const [from, to] = process.argv.slice(2);
const fail = (why) => { console.error(`invite: ${why}`); process.exit(1); };
let given;
try { given = JSON.parse(readFileSync(from, "utf8")); } catch { fail("the file is not JSON"); }
const only = (what, o, names) => {
  if (o === null || typeof o !== "object" || Array.isArray(o)) fail(`${what} is not an object`);
  for (const k of Object.keys(o)) if (!names.includes(k)) fail(`${what} has a field this app does not know`);
};
only("the file", given, ["version", "id", "machines"]);
if (given.version !== 1) fail("version must be 1");
if (!Array.isArray(given.machines) || given.machines.length < 1 || given.machines.length > 32) fail("machines must be a list of 1 to 32");
const text = (v, most) => typeof v === "string" && v.trim() === v && v.length > 0 && v.length <= most;
let codes = 0, first = Infinity;
given.machines.forEach((m, i) => {
  const what = `machine ${i + 1}`;
  only(what, m, ["name", "environmentId", "addresses", "code", "expiresAt"]);
  if (!text(m.name, 200)) fail(`${what} has no name`);
  if (!Array.isArray(m.addresses) || m.addresses.length < 1 || m.addresses.length > 8) fail(`${what} needs 1 to 8 addresses`);
  for (const a of m.addresses) {
    let u; try { u = new URL(a); } catch { fail(`${what} has an address that is none`); }
    if (!/^https?:$/.test(u.protocol) || u.origin !== a) fail(`${what}: an address must be like https://name or http://name:port, without anything after it`);
  }
  if (m.environmentId !== undefined && !text(m.environmentId, 200)) fail(`${what} has an unusable environmentId`);
  if (m.code === undefined) {
    if (m.environmentId === undefined) fail(`${what} needs a code or an environmentId`);
    if (m.expiresAt !== undefined) fail(`${what}: expiresAt belongs to a code`);
    return;
  }
  if (!text(m.code, 2000)) fail(`${what} has an unusable code`);
  if (m.environmentId === undefined) console.error(`note: ${what} has no environmentId, so a wrong address would get its code`);
  if (m.expiresAt !== undefined) {
    const at = Date.parse(m.expiresAt);
    if (!(at > Date.now())) fail(`the code of ${what} has ended or expiresAt is no time`);
    first = Math.min(first, at);
  }
  codes += 1;
});
if (codes === 0) fail("at least one machine needs a code");
const out = `${JSON.stringify({ version: 1, id: text(given.id, 200) ? given.id : randomUUID(), machines: given.machines })}\n`;
if (out.length > 65536) fail("the file is too large");
writeFileSync(to, out, { mode: 0o600, flag: "wx" });
console.log(`invite: ${given.machines.length} machines, ${codes} with a code${first < Infinity ? `, the first code ends ${new Date(first).toISOString()}` : ""}`);
