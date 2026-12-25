#!/bin/sh
# Builds pages_win_check.c with the pages and voices of the Windows app, without Blood. usage: pages_win_check.sh OUT_EXE
set -eu
cd "$(dirname "$0")/../../.."
root=$(tools/platforms/sysroot-windows.sh)
for d in /opt/homebrew/opt/lld*/bin /usr/lib/llvm-*/bin; do [ -d "$d" ] && PATH=$d:$PATH; done
t=$(mktemp -d); trap 'rm -rf "$t"' EXIT
for f in native_preview_win native_voice_win native_mic_win pages_win_check; do
  [ -f desktop/src/shell/$f.c ] || continue
  "$root/bin/clang" --target=x86_64-pc-windows-msvc -std=c23 -Wall -Wextra -Werror -DUNICODE -D_UNICODE -DCOBJMACROS -DPAGES_CHECK -O1 -o "$t/$f.o" -c desktop/src/shell/$f.c
done
# The app's own manifest: without it Windows refuses child windows with layers.
rc=$(ls /opt/homebrew/opt/llvm*/bin/llvm-rc /usr/lib/llvm-*/bin/llvm-rc 2>/dev/null | tail -1)
cp desktop/windows/app.manifest "$t/"; echo '1 24 "app.manifest"' > "$t/a.rc"; (cd "$t" && "$rc" -nologo -fo a.res a.rc)
"$root/bin/clang" --target=x86_64-pc-windows-msvc -fuse-ld=lld -o "$1" "$t"/*.o "$t/a.res" -luser32 -lgdi32 -lkernel32 -lole32 -loleaut32 -luuid -ladvapi32 -lwindowscodecs -lwinmm -lucrt
