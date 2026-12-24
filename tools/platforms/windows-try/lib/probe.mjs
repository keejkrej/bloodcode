import { spawnSync } from "node:child_process";
import fs from "node:fs";
const base = ["--target=x86_64-pc-windows-msvc", "-std=c23", "-DWIN32_LEAN_AND_MEAN", "-DNOMINMAX", "-DUNICODE", "-D_UNICODE", "-DCOBJMACROS"];
fs.writeFileSync("p.c", ["windows.h", "limits.h", "objbase.h", "shellapi.h", "shlobj.h", "shobjidl.h", "shtypes.h", "stdbool.h", "stdlib.h", "string.h", "wchar.h", "d3d12.h", "dxgi1_6.h", "dwrite.h", "windowsx.h", "imm.h", "uiautomation.h", "math.h"].map((h) => `#include <${h}>\n`).join(""));
function look(name, extra, cc = "clang") {
  const r = spawnSync(cc, [...base, ...extra, "-E", "p.c"], { maxBuffer: 1 << 28, encoding: "utf8" });
  let at = ""; const seen = {}; const chain = {};
  for (const l of (r.stdout ?? "").split(/\r?\n/)) {
    const m = l.match(/^# \d+ "(.*?)"/); if (m) { at = m[1]; chain[at] = 1; continue; }
    if (/\b(__asm|_asm|asm|__asm__)\b/.test(l)) (seen[at] ??= []).push(l.trim().slice(0, 60));
  }
  console.log(`== ${name}: status ${r.status} ${r.error ?? ""} ${(r.stderr ?? "").slice(0, 300)}`);
  for (const k in seen) console.log(`${k}: ${seen[k].length} e.g. ${seen[k][0]}`);
  console.log(Object.keys(chain).filter((k) => /intrin/.test(k)).length, "intrinsic headers");
}
const guards = ["__SGXINTRIN_H", "__PCONFIGINTRIN_H", "__HRESETINTRIN_H"].map((g) => `-D${g}`);
look("plain", []);
look("guards", guards);
look("generic", [...guards, "-march=x86-64"]);
look("intrin", [...guards, "-D__INTRIN_H"]);
const where = spawnSync("where", ["clang"], { encoding: "utf8" }).stdout.trim().split(/\r?\n/)[0];
const res = spawnSync("clang", ["-print-resource-dir"], { encoding: "utf8" }).stdout.trim();
console.log(where, res);
fs.mkdirSync("quiet", { recursive: true });
fs.copyFileSync(where, "quiet/clang.exe");
fs.writeFileSync("quiet/clang.cfg", [`-resource-dir "${res.replace(/\\/g, "/")}"`, ...guards].join("\n") + "\n");
look("copy with cfg", [], "quiet/clang.exe");
