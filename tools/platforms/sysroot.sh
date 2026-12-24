#!/bin/sh
# Makes the folder a Linux build links against and prints its path. usage: sysroot.sh linux-x64|linux-arm64
# It holds musl (C library, static), GCC's helper library, SQLite, OpenSSL and a clang that finds them. It is made once per version in
# ${BLOODCODE_CACHE:-~/.cache/bloodcode}. Every download is pinned by version and SHA-256.
set -eu
tools=$(cd "$(dirname "$0")" && pwd)
openssl=$tools/openssl.sh
case "${1:-}" in
    linux-x64) deb=amd64; arch=x86_64; atomics=
        musl_sum=a3f7d47e452129bb65aae201d6c115abf4d5d3efb136b38b7c6b4fa03ec065e9
        gcc_sum=ca6f2d36d96b19b3eb71405b0b80134d8c89380b02204a2512e5c58ceb090628 ;;
    linux-arm64) deb=arm64; arch=aarch64; atomics=-mno-outline-atomics
        musl_sum=384ea029e3694baac696d3993d93246f9a4b3741c493697e1ceb7256d8820748
        gcc_sum=64b8ebc7182a69aa9525df6eab5e7eb849b947e350d821549f8a8a3e9b19e5ba ;;
    *) echo "usage: sysroot.sh linux-x64|linux-arm64" >&2; exit 2 ;;
esac
musl=musl-dev_1.2.5-3.1~deb13u1_$deb.deb
gcc=libgcc-14-dev_14.2.0-19_$deb.deb
sqlite=sqlite-amalgamation-3540100
sqlite_sum=0a9c8e34352dad46006aa82836d5383bff9dc6bc9ce5a60553c05aa30e6ad1f9
debian=https://snapshot.debian.org/archive/debian

cache=${BLOODCODE_CACHE:-$HOME/.cache/bloodcode}
# This script's own content is part of the name, so a change to it makes a new folder.
root=$cache/$1-$(cat "$0" "$openssl" | shasum -a 256 | cut -c1-12)
perl "$tools/cache.pl" downloads "$cache" "$musl" "$gcc" "$sqlite.zip"
ready=$(perl "$tools/cache.pl" ready "$root")
if [ "$ready" = yes ]; then echo "$root"; exit 0; fi

say() { echo "sysroot: $*" >&2; }
clang=${BLOOD_CC:-}
if [ -z "$clang" ]; then for c in /opt/homebrew/opt/llvm*/bin/clang /usr/lib/llvm-*/bin/clang; do [ -x "$c" ] && clang=$c; done; fi
[ -n "$clang" ] || { say "needs LLVM's clang (brew install llvm lld), or BLOOD_CC=/path/to/clang"; exit 1; }
ar=$(dirname "$clang")/llvm-ar
[ -x "$ar" ] || { say "no llvm-ar beside $clang; Apple's clang cannot build for Linux"; exit 1; }

work=$(mktemp -d "$cache/.new-XXXXXX")
trap 'rm -rf "$work"' EXIT
fetch() { # URL FILE SHA256
    if [ ! -f "$cache/downloads/$2" ]; then
        say "downloading $2"
        curl -fsSL --retry 3 --max-time 300 "$1" -o "$work/$2"
        got=$(shasum -a 256 "$work/$2" | cut -d' ' -f1)
        [ "$got" = "$3" ] || { say "$2 has checksum $got, expected $3"; return 1; }
        mv "$work/$2" "$cache/downloads/$2"
    fi
    [ "$(shasum -a 256 "$cache/downloads/$2" | cut -d' ' -f1)" = "$3" ] || { say "$cache/downloads/$2 is damaged; delete it"; return 1; }
}
fetch "$debian/20260510T204219Z/pool/main/m/musl/$musl" "$musl" "$musl_sum" & a=$!
fetch "$debian/20250317T031857Z/pool/main/g/gcc-14/$gcc" "$gcc" "$gcc_sum" & b=$!
fetch "https://sqlite.org/2026/$sqlite.zip" "$sqlite.zip" "$sqlite_sum" & c=$!
wait $a; wait $b; wait $c

mkdir "$work/musl" "$work/gcc" "$work/sqlite" "$work/root"
unpack() { # DEB DIR
    if tar -tf "$1" >/dev/null 2>&1; then tar -xOf "$1" data.tar.xz | tar -xJf - -C "$2"
    else "$ar" p "$1" data.tar.xz | tar -xJf - -C "$2"; fi
}
unpack "$cache/downloads/$musl" "$work/musl"
unpack "$cache/downloads/$gcc" "$work/gcc"
unzip -q "$cache/downloads/$sqlite.zip" -d "$work/sqlite"

triple=$arch-linux-musl
mkdir -p "$work/root/usr/include" "$work/root/usr/lib"
cp -R "$work/musl/usr/include/$triple" "$work/root/usr/include/$triple"
cp -R "$work/musl/usr/lib/$triple" "$work/root/usr/lib/$triple"
lib=$work/root/usr/lib/$triple
# Blood looks for these only here. libgcc has what clang calls for 128-bit numbers and the like.
for f in crtbeginT.o crtend.o libgcc.a libgcc_eh.a; do cp "$work/gcc/usr/lib/gcc/$arch-linux-gnu/14/$f" "$lib/"; done
cp "$work/sqlite/$sqlite/sqlite3.h" "$work/root/usr/include/$triple/"
say "compiling SQLite for $1"
# T3's schema needs FTS5. Extensions from files are left out: a static program cannot load them.
"$clang" --target=$arch-unknown-linux-musl -nostdlibinc -isystem "$work/root/usr/include/$triple" -O2 -fPIC $atomics \
    -Wno-unused-command-line-argument -DSQLITE_ENABLE_FTS5 -DSQLITE_ENABLE_MATH_FUNCTIONS -DSQLITE_ENABLE_COLUMN_METADATA \
    -DSQLITE_OMIT_LOAD_EXTENSION -DHAVE_USLEEP=1 -DHAVE_FDATASYNC=1 -c "$work/sqlite/$sqlite/sqlite3.c" -o "$work/sqlite3.o"
"$ar" rcsD "$lib/libsqlite3.a" "$work/sqlite3.o"
# OpenSSL's secure heap includes linux/mman.h for MLOCK_ONFAULT. The musl
# headers supply it in sys/mman.h, and this sysroot has no kernel headers.
mkdir -p "$work/root/usr/include/$triple/linux"
echo '#include <sys/mman.h>' >"$work/root/usr/include/$triple/linux/mman.h"
BLOOD_CC="$clang" "$openssl" "$1" "$work/root/usr/include/$triple" "$lib"
# Blood 0.0.20 compiles a package's C files without naming these headers, and passes no environment on.
# So it gets this in place of clang. Everything else goes through unchanged.
mkdir "$work/root/bin"
cat > "$work/root/bin/clang" <<W
#!/bin/sh
case " \$* " in
    *" -nostdlibinc "*) ;;
    *" -c "*.c" "|*" -E "*.c" ") set -- -nostdlibinc -isystem '$root/usr/include/$triple' "\$@" ;;
esac
exec '$clang' "\$@"
W
chmod +x "$work/root/bin/clang"
touch "$work/root/ready"
perl "$tools/cache.pl" publish "$root" "$work/root"
echo "$root"
