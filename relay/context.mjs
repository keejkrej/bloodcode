// Stage exactly the Dockerfile inputs before uploading a service. Nothing outside this tree is read.
// Run from a checked-out revision with Node 24+. Prints the newly created temporary directory.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { verifyFleet } from "./fleet.mjs";

const mode = process.argv[2] ?? "source";
if (!["source", "prebuilt"].includes(mode)) throw new Error("Usage: node relay/context.mjs [source|prebuilt]");
const root = fs.realpathSync(path.join(import.meta.dirname, ".."));
const dockerfile = "relay/Dockerfile" + (mode === "prebuilt" ? ".prebuilt" : "");
const filter = dockerfile + ".dockerignore";
function checked(f) {
  const file = path.join(root, f);
  if (!file.startsWith(root + path.sep) || fs.realpathSync(file) !== file) throw new Error("Invalid build input " + f);
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.nlink !== 1) throw new Error("Linked or non-regular build input " + f);
  return file;
}
const rules = fs.readFileSync(checked(filter), "utf8").split(/\r?\n/).map((s) => s.trim()).filter((s) => s && !s.startsWith("#"));
if (rules.shift() !== "**" || !rules.length || rules.some((s) => !s.startsWith("!") || s.includes("..") || s.includes("\\"))) {
  throw new Error("Expected an explicit Docker context allowlist");
}
// Source input is restricted further to files known to Git. Only the four generated prebuilt
// files are allowed outside the index. Hidden directories, symbolic links and hard links are excluded.
const generated = mode === "prebuilt" ? ["relay/dist/t3-relay", "relay/dist/t3-relay.sha256", "relay/dist/fleet.bundle", "relay/dist/fleet.bundle.sha256"] : [];
const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" }).split("\0");
const files = [dockerfile, filter, ...new Set([...tracked, ...generated].filter((f) =>
  f && !f.split("/").some((part) => part.startsWith(".")) && rules.some((s) => path.matchesGlob(f, s.slice(1)))))];
const target = fs.mkdtempSync(path.join(os.tmpdir(), "bloodcode-relay-"));
try {
  for (const f of files) {
    const source = checked(f);
    const out = path.join(target, f);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.copyFileSync(source, out, fs.constants.COPYFILE_EXCL);
  }
  if (mode === "prebuilt") {
    const file = fs.readFileSync(path.join(target, generated[0]));
    const digest = createHash("sha256").update(file).digest("hex");
    const manifest = fs.readFileSync(path.join(target, generated[1]), "utf8");
    if (file.length < 64 || file.subarray(0, 6).toString("hex") !== "7f454c460201" || file.readUInt16LE(18) !== 62 ||
        manifest !== digest + "  t3-relay\n") throw new Error("Build the Linux x64 relay with relay/build.sh image first");
    const bundle = fs.readFileSync(path.join(target, generated[2]));
    const expected = createHash("sha256").update(bundle).digest("hex") + "  fleet.bundle\n";
    if (fs.readFileSync(path.join(target, generated[3]), "utf8") !== expected) throw new Error("Invalid fleet checksum");
    verifyFleet(bundle);
  }
  console.log(target);
} catch (error) {
  fs.rmSync(target, { recursive: true, force: true });
  throw error;
}
