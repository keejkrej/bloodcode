#!/bin/sh
# Stage static OpenSSL for Blood. Use 'openssl.sh mac' before the first local
# Mac build. The cross sysroot scripts pass a temporary include and lib tree.
set -eu
version=3.5.10
sum=809c73022dfbda5dc7c6c6908cb838d59cbbace61c02f4e6b5cbf0b3c456ca03
archive=openssl-$version.tar.gz
root=$(cd "$(dirname "$0")/../.." && pwd)
cache=${BLOODCODE_CACHE:-$HOME/.cache/bloodcode}
case "$cache" in /*) ;; *) cache=$PWD/$cache ;; esac
publish=$root/tools/platforms/cache.pl
perl "$publish" downloads "$cache" "$archive"
case "${1:-}" in
    mac)
        [ "$(uname -sm)" = "Darwin arm64" ] || { echo "openssl: mac needs an Apple silicon Mac" >&2; exit 1; }
        config=darwin64-arm64-cc
        flags="-mmacosx-version-min=15.0"
        prefix=$cache/openssl-mac-$(shasum -a 256 "$0" | cut -c1-12)
        ;;
    linux-x64) config=linux-x86_64; flags=--target=x86_64-unknown-linux-musl ;;
    linux-arm64) config=linux-aarch64; flags="--target=aarch64-unknown-linux-musl -mno-outline-atomics" ;;
    windows-x64) config=mingw64; flags=--target=x86_64-w64-windows-gnu ;;
    *) echo "usage: openssl.sh mac | linux-x64|linux-arm64|windows-x64 INCLUDE LIB" >&2; exit 2 ;;
esac
work=$(mktemp -d "$cache/.openssl-XXXXXX")
trap 'rm -rf "$work"' EXIT
if [ "$1" = mac ]; then
    include=$work/prefix/include
    lib=$work/prefix/lib
    export CC=clang AR=ar RANLIB=ranlib
else
    include=${2:?missing sysroot include directory}
    lib=${3:?missing sysroot library directory}
    clang=${BLOOD_CC:?set BLOOD_CC to LLVM clang}
    export CC="$clang" AR="$(dirname "$clang")/llvm-ar" RANLIB="$(dirname "$clang")/llvm-ranlib"
    # OpenSSL's mingw64 assembly generator queries CC without CFLAGS for
    # __USER_LABEL_PREFIX__. On macOS that would add '_' to Windows symbols.
    if [ "$1" = windows-x64 ]; then CC="$clang $flags"; flags=; fi
    flags="$flags -nostdlibinc -isystem $include"
fi

build() {
    file=$cache/downloads/$archive
    if [ ! -f "$file" ]; then
        url=https://github.com/openssl/openssl/releases/download/openssl-$version/$archive
        curl -fsSL --retry 5 --retry-all-errors --max-time 300 "$url" -o "$work/$archive"
        file=$work/$archive
    fi
    [ "$(shasum -a 256 "$file" | cut -d' ' -f1)" = "$sum" ] || { echo "openssl: wrong checksum for $file" >&2; exit 1; }
    if [ "$file" = "$work/$archive" ]; then mv "$file" "$cache/downloads/$archive"; fi
    tar -xzf "$cache/downloads/$archive" -C "$work"
    echo "openssl: compiling $version for $1" >&2
    (
        cd "$work/openssl-$version"
        # Blood supplies both the socket and the roots. No lookup of a system
        # openssl.cnf, dynamically loaded providers, or external modules.
        export CFLAGS="-O2 $flags -ffile-prefix-map=$work=."
        perl Configure "$config" no-shared no-module no-dso no-engine no-autoload-config \
            no-legacy no-async no-sock no-apps no-docs no-tests no-makedepend
        make -j"${BLOOD_JOBS:-2}" build_libs
    ) >"$work/build.log" 2>&1 || { tail -30 "$work/build.log" >&2; exit 1; }
    mkdir -p "$include/openssl" "$lib"
    cp "$work/openssl-$version"/include/openssl/*.h "$include/openssl/"
    for name in ssl crypto; do
        case "$1" in
            mac) out=libbc_$name.a ;;
            windows-x64) out=$name.lib ;;
            *) out=lib$name.a ;;
        esac
        cp "$work/openssl-$version/lib$name.a" "$lib/$out"
    done
}

if [ "$1" != mac ]; then build "$1"; exit 0; fi
ready=$(perl "$publish" ready "$prefix")
if [ "$ready" != yes ]; then
    build mac
    touch "$work/prefix/ready"
    perl "$publish" publish "$prefix" "$work/prefix"
fi
# Blood confines each package's library and header paths to that package.
# The prefixed library names cannot select system dylibs if staging is missing.
for package in transport relay/crypto; do
    [ -d "$root/$package" ] || continue
    perl "$publish" stage "$root/$package/.openssl" "$prefix" >&2
done
