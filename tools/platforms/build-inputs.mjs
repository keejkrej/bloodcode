// The native Windows build patches a temporary source tree. No source entry in that
// tree may be a link back into the checkout or another directory.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

function plain(file) {
  const stat = fs.lstatSync(file);
  if (!stat.isDirectory() && (!stat.isFile() || stat.nlink !== 1)) throw new Error("linked or special build input: " + file);
}

export function sourcePath(root, relative) {
  let at = root;
  for (const part of relative.split("/")) {
    at = path.join(at, part);
    plain(at);
  }
  return at;
}

export function copyPackage(root, copy, name) {
  const source = sourcePath(root, name);
  fs.cpSync(source, path.join(copy, name), {
    recursive: true,
    filter(file) {
      plain(file);
      return path.basename(file) !== ".openssl";
    },
  });
}

// Never open the previous entry for writing. A linked file introduced after the
// copy must not make a build rewrite the original source.
export function replaceSource(copy, name, text) {
  const file = sourcePath(copy, name);
  const temporary = file + ".new";
  fs.writeFileSync(temporary, text, { flag: "wx" });
  fs.renameSync(temporary, file);
}

// A cached executable must still be the one extracted from the checked download.
// Never accept an old unmarked directory, follow links, or repair user files in place.
export function cacheDirectory(dir) {
  if (!fs.lstatSync(dir, { throwIfNoEntry: false })) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!fs.lstatSync(dir).isDirectory()) throw new Error("linked or invalid cache directory: " + dir);
}

export function cachedFile(file) {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return false;
  if (!stat.isFile() || stat.nlink !== 1) throw new Error("linked or special cache file: " + file);
  return true;
}

const marker = ".bloodcode-inputs-v1";
function inventory(dir, pin, required) {
  const hash = createHash("sha256").update(pin);
  function visit(base, prefix) {
    for (const name of fs.readdirSync(base).sort()) {
      if (!prefix && name === marker) continue;
      const file = path.join(base, name), relative = prefix + name;
      const stat = fs.lstatSync(file);
      if (stat.isDirectory()) {
        hash.update("\0dir\0" + relative);
        visit(file, relative + "/");
      } else {
        if (!cachedFile(file)) throw new Error("input disappeared: " + relative);
        hash.update("\0file\0" + relative + "\0" + stat.size + "\0").update(fs.readFileSync(file));
      }
    }
  }
  visit(dir, "");
  for (const name of required) {
    const file = sourcePath(dir, name);
    if (!cachedFile(file) || !fs.lstatSync(file).size) throw new Error("incomplete build input: " + name);
  }
  return hash.digest("hex") + "\n";
}

export function verifiedInputs(cache, name, pin, required, build) {
  cacheDirectory(cache);
  const dir = path.join(cache, name + "-v1-" + pin.slice(0, 12));
  if (!fs.lstatSync(dir, { throwIfNoEntry: false })) {
    const temporary = fs.mkdtempSync(path.join(cache, ".build-"));
    try {
      const stage = path.join(temporary, "inputs");
      fs.mkdirSync(stage);
      build(stage, temporary);
      cacheDirectory(stage);
      fs.writeFileSync(path.join(stage, marker), inventory(stage, pin, required), { flag: "wx" });
      try {
        fs.renameSync(stage, dir);
        return dir;
      } catch (error) {
        // Another builder may have won. Its complete tree must pass the same checks.
        if (!fs.lstatSync(dir, { throwIfNoEntry: false })) throw error;
      }
    } finally {
      fs.rmSync(temporary, { recursive: true, force: true });
    }
  }
  cacheDirectory(dir);
  const proof = path.join(dir, marker);
  if (!cachedFile(proof) || fs.readFileSync(proof, "utf8") !== inventory(dir, pin, required)) {
    throw new Error("incomplete or changed cache. Choose a fresh BLOODCODE_CACHE: " + dir);
  }
  return dir;
}
