#!/bin/sh
# Builds `t3-relay` for release. usage: relay/build.sh mac|linux-x64|linux-arm64 [OUT_FILE]
# The Linux ones are single static programs that need nothing on the target. They build from a Mac
# or on Linux, with LLVM's clang and lld (brew install llvm lld) and the pinned C library that
# tools/platforms/sysroot.sh fetches once.
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
target=${1:-}
case "$target" in
    mac) triple=aarch64-apple-darwin ;;
    linux-x64) triple=x86_64-unknown-linux-musl ;;
    linux-arm64) triple=aarch64-unknown-linux-musl ;;
    *) echo "usage: relay/build.sh mac|linux-x64|linux-arm64 [OUT_FILE]" >&2; exit 2 ;;
esac
out=${2:-$root/out/$target/t3-relay}
case "$out" in /*) ;; *) out=$(pwd)/$out ;; esac
mkdir -p "$(dirname "$out")"
cd "$root"
if [ "$target" != mac ]; then
    if [ -z "${BLOOD_CC:-}" ]; then
        for c in /opt/homebrew/opt/llvm*/bin/clang /usr/lib/llvm-*/bin/clang; do [ -x "$c" ] && BLOOD_CC=$c; done
    fi
    [ -n "${BLOOD_CC:-}" ] || { echo "build: needs LLVM's clang (brew install llvm lld), or BLOOD_CC=/path/to/clang" >&2; exit 1; }
    for d in /opt/homebrew/opt/lld*/bin /usr/lib/llvm-*/bin; do [ -d "$d" ] && PATH=$d:$PATH; done
    export BLOOD_CC PATH
    BLOOD_MUSL_SYSROOT=$("${SYSROOT:-tools/platforms/sysroot.sh}" "$target")
    BLOOD_CC=$BLOOD_MUSL_SYSROOT/bin/clang
    export BLOOD_MUSL_SYSROOT
    # Any 64-bit processor: rented machines may lack what Blood assumes otherwise.
    export BLOOD_CPU=${BLOOD_CPU:-generic}
fi
# A store of its own per target lets builds run side by side.
blood --db "${RELAY_STORE:-$root/.blood/relay-$target}" build relay.main --target "$triple" -o "$out"
echo "$out"
