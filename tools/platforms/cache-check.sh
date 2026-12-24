#!/bin/sh
# Exercise the common Mac/Windows/Linux publisher without downloads or builds.
set -eu
tools=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
store=$work/cache
project=$work/project
mkdir -p "$store" "$work/elsewhere" "$project/tools/platforms" "$project/transport" "$project/relay/crypto"
cache() { perl "$tools/cache.pl" "$@"; }
fail() { echo "cache-check: $*" >&2; exit 1; }
reject() { if cache "$@" >/dev/null 2>&1; then fail "accepted $*"; fi; }
expect() { [ "$(cache ready "$dest")" = "$1" ] || fail "expected $1 for $dest"; }
inode() { perl -e 'print((stat $ARGV[0])[1])' "$1"; }
missing() {
    mv "$1" "$work/removed"
    expect no
    mv "$work/removed" "$1"
}
# A padded odd-length member and a four-byte payload (three letters and LF).
archive() {
    printf '!<arch>\n%-16s%-12s%-6s%-6s%-8s%-10s\140\nabc\n' odd.o/ 0 0 0 644 3
    printf '%-16s%-12s%-6s%-6s%-8s%-10s\140\n%s\n' file.o/ 0 0 0 644 4 "$1"
}
header() { echo "#define TAG $1"; }
make_tree() (
    dir=$1
    tag=$2
    mkdir -p "$dir/$inc/openssl" "$dir/$lib"
    for h in ssl crypto configuration opensslconf opensslv err evp bn core_names ec params bio pem rand x509 x509_vfy x509v3 extra; do
        header "$tag" > "$dir/$inc/openssl/$h.h"
    done
    case "$target" in
        openssl-mac) archives='libbc_ssl.a libbc_crypto.a' ;;
        windows-x64)
            headers='windows.h winsock2.h ws2tcpip.h wincrypt.h'
            objects=crt2.o
            archives='ssl.lib crypto.lib sqlite3.lib kernel32.lib synchronization.lib bcrypt.lib
                ws2_32.lib ucrt.lib iphlpapi.lib advapi32.lib crypt32.lib user32.lib libmingw32.a
                libmingwex.a vcruntime.lib msvcrt.lib legacy_stdio_definitions.lib liblibcmt.a liboldnames.a'
            ;;
        linux-*)
            mkdir -p "$dir/$inc/sys" "$dir/$inc/linux" "$dir/$inc/bits"
            headers='unistd.h pthread.h bits/alltypes.h sys/types.h sys/socket.h sys/mman.h linux/mman.h'
            objects='crt1.o crti.o crtn.o crtbeginT.o crtend.o'
            archives='libssl.a libcrypto.a libsqlite3.a libc.a libgcc.a libgcc_eh.a'
            ;;
    esac
    if [ "$target" != openssl-mac ]; then
        for h in sqlite3.h stdint.h stdio.h stdlib.h string.h $headers; do header "$tag" > "$dir/$inc/$h"; done
        for o in $objects; do echo "$tag" > "$dir/$lib/$o"; done
        mkdir "$dir/bin"
        # Expand just the wrapper template. Never run the compiler or evaluate shell input.
        root=$dest triple=${triple:-} clang=$work/unused perl -0777 -ne '
            /cat > "\$work\/root\/bin\/clang" <<W\n(.*?)\nW\n/s or die "missing wrapper";
            my $body = $1;
            $body =~ s/\\([\\\$])/$1/g;
            $body =~ s/\$(root|triple|clang)\b/$ENV{$1}/g;
            print "$body\n";
        ' "$scripts/$script" > "$dir/bin/clang"
        chmod +x "$dir/bin/clang"
    fi
    for a in $archives; do archive "$tag" > "$dir/$lib/$a"; done
    touch "$dir/ready"
)

# Exercise the actual cache-hit paths in a fake checkout. Only allow the tools
# needed for hits, never curl, make, a compiler or a user's own cache.
mkdir "$work/bin"
for cmd in cat cp cut diff dirname mktemp perl rm shasum; do ln -s "$(command -v "$cmd")" "$work/bin/$cmd"; done
printf '#!/bin/sh\necho Darwin arm64\n' > "$work/bin/uname"
printf '#!/bin/sh\nexit 1\n' > "$work/unused"
chmod +x "$work/bin/uname" "$work/unused"
scripts=$project/tools/platforms
for name in openssl.sh sysroot.sh sysroot-windows.sh cache.pl; do cp "$tools/$name" "$scripts/"; done
consume() (
    export PATH="$work/bin" BLOODCODE_CACHE="$store" BLOOD_CC="$work/absent/clang"
    case "$target" in
        openssl-mac) "$scripts/openssl.sh" mac ;;
        windows-x64) "$scripts/sysroot-windows.sh" ;;
        linux-*) "$scripts/sysroot.sh" "$target" ;;
    esac
)

target=openssl-mac
inc=include
lib=lib
dest=$store/$target-$(shasum -a 256 "$scripts/openssl.sh" | cut -c1-12)
stage=$store/.openssl
mkdir -p "$dest" "$stage/include" "$stage/lib" "$stage/windows"
touch "$dest/partial" "$stage/include/stale.h" "$stage/lib/stale.a" "$stage/windows/keep"
expect no
touch "$dest/ready"
expect no
make_tree "$work/bad/build" bad
rm "$work/bad/build/lib/libbc_crypto.a"
reject publish "$dest" "$work/bad/build"
[ -f "$dest/partial" ]
make_tree "$work/first/build" one
make_tree "$work/second/build" two
cache publish "$dest" "$work/first/build" & first=$!
cache publish "$dest" "$work/second/build" & second=$!
result=0
wait "$first" || result=1
wait "$second" || result=1
[ "$result" = 0 ] || fail "concurrent publication"
expect yes
[ ! -e "$dest/partial" ] && [ ! -e "$dest/build" ] || fail "nested or stale publication"
winner=$(cut -d' ' -f3 "$dest/include/openssl/ssl.h")
archive "$winner" | cmp - "$dest/lib/libbc_ssl.a"
archive "$winner" | cmp - "$dest/lib/libbc_crypto.a"
seal=$(inode "$dest/inputs.sha256")
consume
cmp "$dest/lib/libbc_ssl.a" "$project/transport/.openssl/lib/libbc_ssl.a"
cmp "$dest/include/openssl/ssl.h" "$project/relay/crypto/.openssl/include/openssl/ssl.h"
cache stage "$stage" "$dest" >/dev/null
[ ! -e "$stage/include/stale.h" ] && [ ! -e "$stage/lib/stale.a" ] && [ -f "$stage/windows/keep" ] || fail "stale staging"
staged=$(inode "$stage/lib/libbc_ssl.a")
cache stage "$stage" "$dest"
[ "$staged" = "$(inode "$stage/lib/libbc_ssl.a")" ]
[ "$seal" = "$(inode "$dest/inputs.sha256")" ]
missing "$dest/ready"
missing "$dest/inputs.sha256"
missing "$dest/include/openssl/extra.h"
header bad > "$dest/include/openssl/ssl.h"
expect no
reject stage "$stage" "$dest"
header "$winner" | cmp - "$stage/include/openssl/ssl.h"
make_tree "$work/repair/build" new
cache publish "$dest" "$work/repair/build"
expect yes
header new | cmp - "$dest/include/openssl/ssl.h"
: > "$dest/ready"
expect no
echo v1 > "$dest/ready"
echo bad > "$dest/inputs.sha256"
expect no

for target in linux-x64 linux-arm64 windows-x64; do
    case "$target" in
        linux-x64) triple=x86_64-linux-musl ;;
        linux-arm64) triple=aarch64-linux-musl ;;
    esac
    if [ "$target" = windows-x64 ]; then
        script=sysroot-windows.sh inc=include lib=lib ssl=ssl.lib startup=crt2.o
        platform_header=windows.h runtime=kernel32.lib sqlite=sqlite3.lib
    else
        script=sysroot.sh inc=usr/include/$triple lib=usr/lib/$triple ssl=libssl.a startup=crtbeginT.o
        platform_header=sys/socket.h runtime=libgcc.a sqlite=libsqlite3.a
    fi
    dest=$store/$target-$(cat "$scripts/$script" "$scripts/openssl.sh" | shasum -a 256 | cut -c1-12)
    make_tree "$dest" old
    missing "$dest/bin/clang"
    missing "$dest/$inc/$platform_header"
    missing "$dest/$inc/sqlite3.h"
    missing "$dest/$lib/$startup"
    missing "$dest/$lib/$ssl"
    missing "$dest/$lib/$runtime"
    missing "$dest/$lib/$sqlite"
    : > "$dest/$lib/$sqlite"
    expect no
    archive old > "$dest/$lib/$sqlite"
    chmod -x "$dest/bin/clang"
    expect no
    chmod +x "$dest/bin/clang"
    cp "$dest/bin/clang" "$work/wrapper"
    echo '#!/bin/sh' > "$dest/bin/clang"
    expect no
    cp "$work/wrapper" "$dest/bin/clang"
    echo '/* truncated' > "$dest/$inc/openssl/ssl.h"
    expect no
    header old > "$dest/$inc/openssl/ssl.h"
    archive old | head -c 134 > "$dest/$lib/$ssl"
    expect no
    archive old > "$dest/$lib/$ssl"
    [ ! -e "$dest/inputs.sha256" ]
    original=$(inode "$dest/bin/clang")
    [ "$(consume)" = "$dest" ] || fail "legacy hit for $target"
    [ "$original" = "$(inode "$dest/bin/clang")" ]
    expect yes
    missing "$work/unused"
    missing "$dest/$lib/$startup"
    header bad > "$dest/$inc/sqlite3.h"
    expect no
    header old > "$dest/$inc/sqlite3.h"
    archive old | head -c 134 > "$dest/$lib/$ssl"
    expect no
    archive bad > "$dest/$lib/$ssl"
    expect no
    archive old > "$dest/$lib/$ssl"
    expect yes
    # Keep the wrapper executable and its command lines intact.
    sed '2s/^/ /' "$work/wrapper" > "$dest/bin/clang"
    expect no
    if consume >/dev/null 2>&1; then fail "$target reused altered wrapper"; fi
    make_tree "$work/$target/build" new
    cache publish "$dest" "$work/$target/build"
    [ "$(consume)" = "$dest" ]
    header new | cmp - "$dest/$inc/sqlite3.h"
done

ln -s "$work/elsewhere" "$work/link"
reject stage "$stage" "$dest"
reject downloads "$work/link" archive
ln -s "$work/elsewhere/nope" "$store/downloads/archive"
reject downloads "$store" archive
ln "$dest/ready" "$work/elsewhere/hardlink"
reject ready "$dest"
rm "$work/elsewhere/hardlink"
mv "$dest/bin/clang" "$work/elsewhere/clang"
ln -s "$work/elsewhere/clang" "$dest/bin/clang"
reject ready "$dest"
rm "$dest/bin/clang"
mv "$work/elsewhere/clang" "$dest/bin/clang"
mv "$dest/inputs.sha256" "$work/elsewhere/manifest"
ln -s "$work/elsewhere/manifest" "$dest/inputs.sha256"
reject ready "$dest"
target=openssl-mac inc=include lib=lib
dest=$store/openssl-mac-000000000000
ln -s "$work/elsewhere" "$dest"
reject ready "$dest"
rm "$dest"
make_tree "$dest" mac
expect yes
reject stage "$work/link" "$dest"
ln -s "$work/elsewhere/nope" "$stage/lib/other.a"
reject stage "$stage" "$dest"
header "$winner" | cmp - "$stage/include/openssl/ssl.h"
ln -s "$work/elsewhere" "$dest/include/other"
reject ready "$dest"
reject stage "$stage" "$dest"
[ ! -e "$work/elsewhere/nope" ]
echo "Build cache validation, legacy reuse, concurrent publication, staging and link checks passed."
