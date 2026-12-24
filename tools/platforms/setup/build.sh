#!/bin/sh
# Wraps the checked Windows package in one installer: out/packages/Bloodcode-VERSION-setup.exe.
# usage: tools/platforms/setup/build.sh      after tools/platforms/package.sh windows-x64
# Needs makensis (brew install makensis).
set -eu
cd "$(dirname "$0")/../../.."
version=$(sed -n 's/^pub const VERSION: str = "\(.*\)"$/\1/p' desktop/src/main.blood)
[ -n "$version" ] || { echo "setup: no VERSION in desktop/src/main.blood" >&2; exit 1; }
work=$(mktemp -d "$PWD/out/packages/.setup-XXXXXX")
trap 'rm -rf "$work"' EXIT
trap 'exit 130' INT TERM HUP
(cd out/packages && shasum -a 256 -c bloodcode-windows-x64.zip.sha256)
unzip -q out/packages/bloodcode-windows-x64.zip -d "$work"
node tools/platforms/package-files.mjs installer "$work/bloodcode-windows-x64" windows-x64
name=Bloodcode-$version-setup.exe
makensis -V2 -WX "-DVERSION=$version" "-DPACKAGE=$work/bloodcode-windows-x64" "-DOUT=$work/$name" tools/platforms/setup/setup.nsi
mv -f "$work/$name" "out/packages/$name"
echo "ok: $PWD/out/packages/$name"
