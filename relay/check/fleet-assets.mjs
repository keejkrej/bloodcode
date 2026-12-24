// A deterministic miniature output tree for packaging and hub boundary checks.
// The real web client and its WASM build have their own integration probe.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export function fixture(dir) {
  fs.mkdirSync(path.join(dir, "assets"), { recursive: true });
  fs.mkdirSync(path.join(dir, ".vite"), { recursive: true });
  const manifest = {};
  for (const name of ["app.wasm", "page.css", "icons.js", "files.js", "machines.js", "server.js", "paint.js", "host.js", "fleet.js", "main.js"]) {
    const data = name === "app.wasm" ? Buffer.concat([Buffer.from("0061736d01000000", "hex"), Buffer.alloc(140000, 137)]) : Buffer.from("/* " + name + " */\n");
    const sha = createHash("sha256").update(data).digest("hex").slice(0, 8);
    const file = "assets/" + name.replace(".", "-" + sha + ".");
    manifest[name] = { file };
    fs.writeFileSync(path.join(dir, file), data);
  }
  fs.writeFileSync(path.join(dir, ".vite", "manifest.json"), JSON.stringify(manifest));
  fs.writeFileSync(path.join(dir, "icon.svg"), "<svg></svg>");
  fs.writeFileSync(path.join(dir, "index.html"), '<link rel="stylesheet" href="/-relay/fleet/' + manifest["page.css"].file +
    '"><script type="module" src="/-relay/fleet/' + manifest["main.js"].file + '"></script>');
  return manifest;
}
