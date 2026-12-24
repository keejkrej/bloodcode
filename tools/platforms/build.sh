#!/bin/sh
# Builds the `bloodcode` server for another machine. usage: build.sh linux-x64|linux-arm64|windows-x64 [OUT_FILE [driver|release]]
# With `driver` it builds what server/schema/driver/check.sh runs instead of the server.
# The result is one program that needs nothing else on the target: static on Linux, and on Windows
# with only libraries that Windows itself has.
# Needs LLVM's clang and lld on this machine (brew install llvm lld); everything else is downloaded once.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../.." && pwd)
target=${1:-}
case "$target" in
    linux-x64) arch=x86_64 ;;
    linux-arm64) arch=aarch64 ;;
    windows-x64) arch=x86_64 ;;
    *) echo "usage: build.sh linux-x64|linux-arm64|windows-x64 [OUT_FILE [driver|release]]" >&2; exit 2 ;;
esac
case "$target" in windows-*) name=bloodcode.exe; linker=lld-link ;; *) name=bloodcode; linker=ld.lld ;; esac
out=${2:-$root/out/$target/$name}
case "$out" in /*) ;; *) out=$(pwd)/$out ;; esac
if [ -z "${BLOOD_CC:-}" ]; then
    for c in /opt/homebrew/opt/llvm*/bin/clang /usr/lib/llvm-*/bin/clang; do [ -x "$c" ] && BLOOD_CC=$c; done
fi
[ -n "${BLOOD_CC:-}" ] || { echo "build: needs LLVM's clang (brew install llvm lld), or BLOOD_CC=/path/to/clang" >&2; exit 1; }
for d in /opt/homebrew/opt/lld*/bin; do [ -d "$d" ] && PATH=$d:$PATH; done
command -v $linker >/dev/null || { echo "build: needs $linker (brew install lld)" >&2; exit 1; }
export BLOOD_CC PATH
case "$target" in
    windows-*) triple=$arch-pc-windows-msvc; BLOOD_CC=$("$here/sysroot-windows.sh")/bin/clang ;;
    *) triple=$arch-unknown-linux-musl
        BLOOD_MUSL_SYSROOT=$("$here/sysroot.sh" "$target")
        export BLOOD_MUSL_SYSROOT
        BLOOD_CC=$BLOOD_MUSL_SYSROOT/bin/clang ;;
esac
# Any 64-bit processor. Blood would otherwise assume AVX2, or ARMv8.2, which rented and small machines may lack.
export BLOOD_CPU=${BLOOD_CPU:-generic}
mkdir -p "$(dirname "$out")"
cd "$root"
# A store of its own per target lets builds for two targets, and work on this one, run side by side.
if [ "${3:-}" = driver ]; then
    "$root/server/schema/driver/build.sh" "$root/out/driver-$target" "$out" --target "$triple"
else
    case "${3:-}" in release) mode=--release ;; "") mode= ;; *) echo "build: expected driver or release" >&2; exit 2 ;; esac
    blood --db "${BLOODCODE_DB:-$root/.blood/store-$target}" build server $mode --target "$triple" -o "$out"
fi
echo "$out"
