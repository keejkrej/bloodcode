#!/bin/sh
# Makes this copy of Blood's own package `http` again, from the package the toolchain fetched.
# Only `package.blood`, `ORIGIN.md`, `LICENSE` and this script are ours to edit by hand.
#
#   . tools/dev-env.sh AREA && sh vendor/httpd/make.sh
set -eu
cd "$(dirname "$0")"
root=$(cd ../.. && pwd)
# The relay and the desktop use the package as it is, so the lock names the exact contents.
hash=$(perl -0ne 'print $1 if /name: "http"\n.*?blake3:([0-9a-f]{64})/s' "$root/package.lock")
from=$HOME/.cache/blood/pkgs/$hash
[ -n "$hash" ] && [ -f "$from/http.blood" ] || { echo "Run 'blood pkg fetch' first: $from is not there." >&2; exit 1; }

find . -mindepth 1 -maxdepth 1 -type d -exec rm -r {} +
find . -maxdepth 1 -name '*.blood' ! -name package.blood -exec rm {} +
# Left out: the tests, HTTP/3 and `http.tls`, which are packages of their own.
(cd "$from" && find . -name '*.blood' ! -name '*_tests.blood' ! -name package.blood ! -path './refusals/*' ! -path './h3/*' ! -path './tls/*') |
    while read -r file; do
        mkdir -p "$(dirname "$file")"
        # Two packages cannot share a namespace, and the desktop needs the original one.
        perl -pe 's/\bhttp\.(?=[A-Za-z_*])/httpd./g; s/^namespace http\b/namespace httpd/' "$from/$file" > "$file"
    done
patch -s -p1 < limits.patch
