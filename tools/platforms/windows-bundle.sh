#!/bin/sh
# Makes the folder to copy to a Windows machine for a first run that needs nothing installed there but Git.
# usage: windows-bundle.sh [OUT_DIR]          default: out/windows-bundle
# It holds bloodcode.exe, our web client, the check scripts, a pinned Node for them and docs/WINDOWS.md.
# Needs what build.sh and web/build need. Copy the folder as a whole; the scripts find each other by their places.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../.." && pwd)
out=${1:-$root/out/windows-bundle}
# Only a folder this script made is emptied.
if [ -d "$out" ] && [ -n "$(ls -A "$out")" ] && [ ! -f "$out/.t3-windows-bundle" ]; then echo "bundle: $out is not empty and not a bundle" >&2; exit 1; fi
rm -rf "$out"
mkdir -p "$out/tools/platforms" "$out/node"
: > "$out/.t3-windows-bundle"
out=$(cd "$out" && pwd)
"$here/build.sh" windows-x64 "$out/bloodcode.exe"
"$root/web/build" "$out/client"
node "$here/package-files.mjs" client "$out/client"
node "$here/package-files.mjs" notices "$out"
cp "$root/tools/test-server.mjs" "$root/tools/workspace-check.mjs" "$out/tools/"
for f in check.ps1 node.ps1 ctrl-c.ps1 own-shell.ps1 check.mjs service-check.mjs stand-in.mjs; do cp "$here/$f" "$out/tools/platforms/"; done
cp "$root/docs/WINDOWS.md" "$out/"

# The version, address and sum that node.ps1 fetches when no Node is beside it.
name=$(sed -n "s/^\$name = '\(.*\)'$/\1/p" "$here/node.ps1")
from=$(sed -n 's#.*"\(https://nodejs.org/dist/v[0-9.]*\)/.*#\1#p' "$here/node.ps1")
sum=$(sed -n "s/^\$sum = '\(.*\)'$/\1/p" "$here/node.ps1")
zip=${BLOODCODE_CACHE:-$HOME/.cache/bloodcode}/downloads/$name.zip
if [ ! -f "$zip" ]; then
    mkdir -p "$(dirname "$zip")"
    curl -fsSL --retry 3 --max-time 300 "$from/$name.zip" -o "$zip.part" || { rm -f "$zip.part"; exit 1; }
    mv "$zip.part" "$zip"
fi
[ "$(shasum -a 256 "$zip" | cut -d' ' -f1)" = "$sum" ] || { echo "bundle: $zip is not the expected Node; delete it" >&2; exit 1; }
unzip -q -j "$zip" "$name/node.exe" "$name/LICENSE" -d "$out/node"
(cd "$root" && git log -1 --format='%H %cd%n%s') > "$out/COMMIT.txt"
echo "$out"
