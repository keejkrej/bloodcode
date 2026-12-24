// Produce one immutable, self-contained dashboard client. Never walk the output
// directory or accept a path supplied by a connected Bloodcode machine.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const magic = "BLOODCODE-FLEET/1\n";
const names = ["index.html", "icon.svg", "app.wasm", "page.css", "icons.js", "files.js", "machines.js",
  "server.js", "paint.js", "host.js", "fleet.js", "main.js"];
const maxSize = 24 * 1024 * 1024;
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
function requireValue(ok) {
  if (!ok) throw new Error("Invalid fleet client. Rebuild with web/build OUT_DIR --fleet.");
}
function assetName(name, sha) {
  return names.indexOf(name) < 2 ? name : "assets/" + name.replace(".", "-" + sha.slice(0, 8) + ".");
}

export function verifyFleet(bytes) {
  requireValue(bytes.length <= maxSize && bytes.subarray(0, magic.length).toString() === magic);
  const end = bytes.indexOf(10, magic.length);
  requireValue(end > magic.length && end <= 65536);
  const manifest = JSON.parse(bytes.subarray(magic.length, end));
  requireValue(Array.isArray(manifest) && manifest.length === names.length);
  let at = end + 1;
  for (const [i, name] of names.entries()) {
    const { file, size, digest } = manifest[i];
    requireValue(Number.isSafeInteger(size) && size > 0 && at + size <= bytes.length);
    const data = bytes.subarray(at, at + size);
    requireValue(hash(data) === digest && file === assetName(name, digest));
    if (name === "index.html") {
      const html = data.toString();
      for (const asset of ["page.css", "main.js"]) {
        requireValue(html.includes('"/-relay/fleet/' + manifest[names.indexOf(asset)].file + '"'));
      }
    }
    if (name === "app.wasm") requireValue(data.subarray(0, 8).toString("hex") === "0061736d01000000");
    at += size;
  }
  requireValue(at === bytes.length);
}

export function packFleet(directory) {
  requireValue(!fs.lstatSync(directory).isSymbolicLink());
  const root = fs.realpathSync(directory);
  function read(file, limit = maxSize) {
    const full = path.join(root, file);
    requireValue(full.startsWith(root + path.sep) && fs.realpathSync(full) === full);
    const st = fs.lstatSync(full);
    requireValue(st.isFile() && st.nlink === 1 && st.size > 0 && st.size <= limit);
    return fs.readFileSync(full);
  }
  const assets = JSON.parse(read(".vite/manifest.json", 65536));
  requireValue(Object.keys(assets).length === names.length - 2);
  const manifest = [], parts = [];
  let size = 0;
  for (const [i, name] of names.entries()) {
    const file = i < 2 ? name : assets[name]?.file;
    requireValue(i < 2 || (typeof file === "string" && /^assets\/[a-z]+-[0-9a-f]{8}\.(js|wasm|css)$/.test(file)));
    const data = read(file, maxSize - size);
    const digest = hash(data);
    requireValue(file === assetName(name, digest));
    size += data.length;
    manifest.push({ file, size: data.length, digest });
    parts.push(data);
  }
  const result = Buffer.concat([Buffer.from(magic + JSON.stringify(manifest) + "\n"), ...parts]);
  verifyFleet(result);
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  const [, , source, target] = process.argv;
  if (!source || !target || path.basename(target) !== "fleet.bundle") {
    throw new Error("Usage: node relay/fleet.mjs CLIENT_DIR OUTPUT_DIR/fleet.bundle");
  }
  const bytes = packFleet(source);
  fs.writeFileSync(target, bytes, { flag: "wx", mode: 0o644 });
  fs.writeFileSync(target + ".sha256", hash(bytes) + "  fleet.bundle\n", { flag: "wx", mode: 0o644 });
}
