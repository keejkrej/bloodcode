#!/bin/sh
# Builds the `t3` server for another machine. usage: build.sh linux-x64|linux-arm64 [OUT_FILE [driver]]
# With `driver` it builds what server/schema/driver/check.sh runs instead of the server.
# The result is one static program: the target needs no C library, SQLite or anything else.
# Needs LLVM's clang and lld on this machine (brew install llvm lld); everything else is downloaded once.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../.." && pwd)
target=${1:-}
case "$target" in
    linux-x64) arch=x86_64 ;;
    linux-arm64) arch=aarch64 ;;
    *) echo "usage: build.sh linux-x64|linux-arm64 [OUT_FILE [driver]]" >&2; exit 2 ;;
esac
out=${2:-$root/out/$target/t3}
case "$out" in /*) ;; *) out=$(pwd)/$out ;; esac
if [ -z "${BLOOD_CC:-}" ]; then
    for c in /opt/homebrew/opt/llvm*/bin/clang /usr/lib/llvm-*/bin/clang; do [ -x "$c" ] && BLOOD_CC=$c; done
fi
[ -n "${BLOOD_CC:-}" ] || { echo "build: needs LLVM's clang (brew install llvm lld), or BLOOD_CC=/path/to/clang" >&2; exit 1; }
for d in /opt/homebrew/opt/lld*/bin; do [ -d "$d" ] && PATH=$d:$PATH; done
command -v ld.lld >/dev/null || { echo "build: needs ld.lld (brew install lld)" >&2; exit 1; }
export BLOOD_CC PATH
BLOOD_MUSL_SYSROOT=$("$here/sysroot.sh" "$target")
export BLOOD_MUSL_SYSROOT
BLOOD_CC=$BLOOD_MUSL_SYSROOT/bin/clang
# Any 64-bit processor. Blood would otherwise assume AVX2, or ARMv8.2, which rented and small machines may lack.
export BLOOD_CPU=${BLOOD_CPU:-generic}
mkdir -p "$(dirname "$out")"
cd "$root"
# A store of its own per target lets builds for two targets, and work on this one, run side by side.
if [ "${3:-}" = driver ]; then
    "$root/server/schema/driver/build.sh" "$root/.blood/driver-$target" "$out" --target "$arch-unknown-linux-musl"
else
    blood --db "${BLOODCODE_DB:-$root/.blood/store-$target}" build server --target "$arch-unknown-linux-musl" -o "$out"
fi
echo "$out"
