#!/bin/sh
# Make a clean user-installable server distribution in out/packages.
# usage: tools/platforms/package.sh linux-x64|linux-arm64|windows-x64
set -eu
cd "$(dirname "$0")/../.."
export COPYFILE_DISABLE=1
case "${1:-}" in
  linux-x64|linux-arm64) program=bloodcode; script=install.sh; ext=tar.gz ;;
  windows-x64) program=bloodcode.exe; script=install.ps1; ext=zip ;;
  *) echo "usage: tools/platforms/package.sh linux-x64|linux-arm64|windows-x64" >&2; exit 2 ;;
esac
[ $# = 1 ] || exit 2
target=$1
release=bloodcode-$target
mkdir -p out/packages
work=$(mktemp -d "$PWD/out/packages/.build-XXXXXX")
trap 'rm -rf "$work"' EXIT
trap 'exit 130' INT TERM HUP
payload="$work/$release/payload"
mkdir -p "$payload"
tools/platforms/build.sh "$target" "out/$target/$program" release
cp "out/$target/$program" "$payload/$program"
web/build "$payload/client"
node tools/platforms/package-files.mjs notices "$payload"
node tools/platforms/package-files.mjs server "$payload" "$target"
cp "tools/platforms/$script" "$work/$release/$script"
archive=$release.$ext
(
  cd "$work"
  if [ "$ext" = zip ]; then zip -q -X -r "$archive" "$release"
  else tar -czf "$archive" "$release"
  fi
  shasum -a 256 "$archive" >"$archive.sha256"
)
for name in "$archive" "$archive.sha256"; do
  [ ! -d "out/packages/$name" ] && [ ! -L "out/packages/$name" ] || exit 1
  mv -f "$work/$name" "out/packages/$name"
done
echo "ok: $PWD/out/packages/$archive"
