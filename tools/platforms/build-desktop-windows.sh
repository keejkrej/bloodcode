#!/bin/sh
# Builds the desktop app for Windows x64 on a Mac or Linux. usage: build-desktop-windows.sh [OUT_FILE [release]]
# The result is a windowed program: it opens no console, but its command-line modes write to the one it was
# started from. Needs what build.sh needs.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../.." && pwd)
# In a folder of its own: the server is bloodcode.exe, which Windows and macOS take for the same name.
out=${1:-$root/out/windows-x64/app/Bloodcode.exe}
case "$out" in /*) ;; *) out=$(pwd)/$out ;; esac
case "${2:-}" in release) mode=--release ;; "") mode= ;; *) echo "usage: build-desktop-windows.sh [OUT_FILE [release]]" >&2; exit 2 ;; esac
if [ -z "${BLOOD_CC:-}" ]; then
    for c in /opt/homebrew/opt/llvm*/bin/clang /usr/lib/llvm-*/bin/clang; do [ -x "$c" ] && BLOOD_CC=$c; done
fi
[ -n "${BLOOD_CC:-}" ] || { echo "build: needs LLVM's clang (brew install llvm lld), or BLOOD_CC=/path/to/clang" >&2; exit 1; }
rc=$(dirname "$BLOOD_CC")/llvm-rc
[ -x "$rc" ] || { echo "build: no llvm-rc beside $BLOOD_CC" >&2; exit 1; }
for d in /opt/homebrew/opt/lld*/bin; do [ -d "$d" ] && PATH=$d:$PATH; done
command -v lld-link >/dev/null || { echo "build: needs lld-link (brew install lld)" >&2; exit 1; }
export BLOOD_CC PATH
BLOOD_CC=$("$here/sysroot-windows.sh")/bin/clang
version=$(sed -n 's/^pub const VERSION: str = "\(.*\)"$/\1/p' "$root/desktop/src/main.blood")
[ -n "$version" ] || { echo "build: no VERSION in desktop/src/main.blood" >&2; exit 1; }
mkdir -p "$(dirname "$out")" "$root/out/windows-x64"
res=$root/out/windows-x64/app.res
(cd "$root/desktop/windows" && "$rc" -nologo -D "QUAD=$(echo "$version" | tr . ,),0" -D "VERSION=\"$version\"" -fo "$res" app.rc)
export BLOODCODE_WINDOWS_RES="$res" BLOODCODE_WINDOWS_SUBSYSTEM=windows
# As the server: any 64-bit processor.
export BLOOD_CPU=${BLOOD_CPU:-generic}
cd "$root"
blood --db "${BLOODCODE_DB:-$root/.blood/store-windows-x64-desktop}" build desktop $mode --target x86_64-pc-windows-msvc -o "$out"
echo "$out"
