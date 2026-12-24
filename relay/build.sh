#!/bin/sh
# Builds `t3-relay` for release. usage: relay/build.sh mac|linux-x64|linux-arm64|windows-x64 [OUT_FILE]
#        relay/build.sh image    all of them into relay/dist, for Dockerfile.prebuilt
# The Linux ones are single static programs that need nothing on the target. They build from a Mac
# or on Linux, with LLVM's clang and lld (brew install llvm lld) and the pinned C library that
# tools/platforms/sysroot.sh fetches once. The one for Windows builds the same way with
# tools/platforms/sysroot-windows.sh, and needs only what Windows itself has.
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
target=${1:-}
if [ "$target" = image ]; then
    mkdir -p "$root/relay/dist"
    # The one for macOS builds only there.
    if [ "$(uname -s)" = Darwin ]; then "$0" mac "$root/relay/dist/t3-relay-macos-arm64"; fi
    for t in linux-x64 linux-arm64 windows-x64; do "$0" $t "$root/relay/dist/t3-relay-$t"; done
    cp "$root/relay/dist/t3-relay-linux-x64" "$root/relay/dist/t3-relay"
    exit 0
fi
case "$target" in
    mac) triple=aarch64-apple-darwin ;;
    linux-x64) triple=x86_64-unknown-linux-musl ;;
    linux-arm64) triple=aarch64-unknown-linux-musl ;;
    windows-x64) triple=x86_64-pc-windows-msvc ;;
    *) echo "usage: relay/build.sh mac|linux-x64|linux-arm64|windows-x64 [OUT_FILE], or relay/build.sh image" >&2; exit 2 ;;
esac
case "$target" in windows-*) name=t3-relay.exe ;; *) name=t3-relay ;; esac
out=${2:-$root/out/$target/$name}
case "$out" in /*) ;; *) out=$(pwd)/$out ;; esac
mkdir -p "$(dirname "$out")"
cd "$root"
if [ "$target" = mac ]; then
    tools/platforms/openssl.sh mac
else
    if [ -z "${BLOOD_CC:-}" ]; then
        for c in /opt/homebrew/opt/llvm*/bin/clang /usr/lib/llvm-*/bin/clang; do [ -x "$c" ] && BLOOD_CC=$c; done
    fi
    [ -n "${BLOOD_CC:-}" ] || { echo "build: needs LLVM's clang (brew install llvm lld), or BLOOD_CC=/path/to/clang" >&2; exit 1; }
    for d in /opt/homebrew/opt/lld*/bin /usr/lib/llvm-*/bin; do [ -d "$d" ] && PATH=$d:$PATH; done
    export BLOOD_CC PATH
    if [ "$target" = windows-x64 ]; then
        BLOOD_CC=$(tools/platforms/sysroot-windows.sh)/bin/clang
    else
        BLOOD_MUSL_SYSROOT=$("${SYSROOT:-tools/platforms/sysroot.sh}" "$target")
        BLOOD_CC=$BLOOD_MUSL_SYSROOT/bin/clang
        export BLOOD_MUSL_SYSROOT
    fi
    # Any 64-bit processor: rented machines may lack what Blood assumes otherwise.
    export BLOOD_CPU=${BLOOD_CPU:-generic}
fi
# A store of its own per target lets builds run side by side.
blood --db "${RELAY_STORE:-$root/.blood/relay-$target}" build relayd.main --target "$triple" -o "$out"
echo "$out"
