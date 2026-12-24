// The native Windows build patches a temporary source tree. No source entry in that
// tree may be a link back into the checkout or another directory.
import fs from "node:fs";
import path from "node:path";

function plain(file) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() && !stat.isDirectory()) throw new Error("linked or special build input: " + file);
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
