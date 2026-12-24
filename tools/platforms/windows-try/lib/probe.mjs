import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
const sh = (...a) => { const r = spawnSync(a[0], a.slice(1), { encoding: "utf8", maxBuffer: 1 << 28 }); return { s: r.status, o: (r.stdout ?? ""), e: (r.stderr ?? "") + (r.error ?? "") }; };
const where = sh("where", "clang").o.trim().split(/\r?\n/)[0], res = sh("clang", "-print-resource-dir").o.trim();
const name = "microsoft.web.webview2.1.0.4443.33.nupkg", ver = name.match(/webview2\.([0-9.]+)\.nupkg/)[1];
fs.mkdirSync("wv", { recursive: true });
console.log(sh("curl", "-sSLo", "wv.zip", `https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/${ver}/${name}`).s, sh("C:/Windows/System32/tar.exe", "-xf", "wv.zip", "-C", "wv").s);
console.log(sh("git", "clone", "-q", "--filter=blob:none", "--sparse", "--no-checkout", "https://github.com/anomalyco/blood.git", "bl").e);
sh("git", "-C", "bl", "sparse-checkout", "set", "pkg/ui", "pkg/abi", "std");
console.log(sh("git", "-C", "bl", "checkout", "-q", "37743b769c9addf5c6ed0357caede6d6e8979992").e.slice(0, 300));
const f = ["--target=x86_64-pc-windows-msvc", "-O3", "-std=c23", "-DWIN32_LEAN_AND_MEAN", "-DNOMINMAX", "-DUNICODE", "-D_UNICODE", "-DCOBJMACROS", "-Ibl/pkg/ui/win", "-Ibl/pkg/ui/mac", "-Iwv/build/native/include"];
const files = [...["d3d12_win", "text_win", "shell_win", "uia_win"].map((n) => `bl/pkg/ui/win/${n}.c`), "bl/pkg/ui/desktop/win/desktop_win.c",
  ...["native_win", "native_win_files", "native_win_toast", "native_preview_win", "native_voice_win", "native_win_keys", "native_console_win", "wake_win"].map((n) => `desktop/src/shell/${n}.c`), "desktop/src/client/secrets_win.c"];
fs.mkdirSync("quiet", { recursive: true });
fs.copyFileSync(where, "quiet/clang.exe");
fs.writeFileSync("quiet/clang.cfg", `-resource-dir "${res.replace(/\\/g, "/")}"\n-D__INTRIN_H\n`);
for (const c of files) {
  const r = sh("quiet/clang.exe", ...f, "-c", c, "-o", "x.o");
  const t = sh("quiet/clang.exe", ...f, "-E", c).o.match(/\b(__asm|_asm|asm|__asm__)\b.*/);
  console.log("==", path.basename(c), r.s, "asm:", t?.[0]?.slice(0, 80) ?? "none");
  console.log(r.e.split("\n").filter((l) => /error/.test(l)).slice(0, 12).join("\n"));
}
