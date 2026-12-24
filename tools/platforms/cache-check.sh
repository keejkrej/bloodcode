#!/bin/sh
# Exercise the common Mac/Windows/Linux publisher without downloads or builds.
set -eu
helper=$(dirname "$0")/cache.pl
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cache() { perl "$helper" "$@"; }
reject() { if cache "$@" >/dev/null 2>&1; then echo "cache accepted $*" >&2; exit 1; fi; }
make_tree() {
    mkdir -p "$1/include/openssl" "$1/lib"
    echo "$2" > "$1/include/openssl/ssl.h"
    echo "$2" > "$1/lib/libbc_ssl.a"
    touch "$1/ready"
}

dest=$work/cache
stage=$work/.openssl
mkdir -p "$dest" "$stage/include" "$stage/lib" "$stage/windows"
touch "$dest/partial" "$stage/include/stale.h" "$stage/lib/stale.a" "$stage/windows/keep"
[ "$(cache ready "$dest")" = no ]
make_tree "$work/first/build" one
make_tree "$work/second/build" two
cache publish "$dest" "$work/first/build" & first=$!
cache publish "$dest" "$work/second/build" & second=$!
wait "$first"
wait "$second"
[ "$(cache ready "$dest")" = yes ] && [ ! -e "$dest/partial" ] || exit 1
[ ! -e "$dest/build" ]
cmp "$dest/include/openssl/ssl.h" "$dest/lib/libbc_ssl.a"
cache stage "$stage" "$dest" >/dev/null
cmp "$dest/lib/libbc_ssl.a" "$stage/lib/libbc_ssl.a"
[ ! -e "$stage/include/stale.h" ]
[ ! -e "$stage/lib/stale.a" ]
[ -f "$stage/windows/keep" ]

mkdir "$work/elsewhere"
ln -s "$work/elsewhere" "$work/link"
reject ready "$work/link"
reject stage "$work/link" "$dest"
reject downloads "$work/link" archive
ln -s "$work/elsewhere/nope" "$stage/lib/libbc_crypto.a"
reject stage "$stage" "$dest"
ln -s "$work/elsewhere" "$dest/include/other"
reject ready "$dest"
[ ! -e "$work/elsewhere/nope" ]
echo "Build cache recovery, concurrent publication, staging and link checks passed."
