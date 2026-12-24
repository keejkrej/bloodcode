#!/bin/sh
# Make a clean user-installable server distribution in out/packages.
# usage: tools/platforms/package.sh linux-x64|linux-arm64|windows-x64
set -eu
cd "$(dirname "$0")/../.."
export COPYFILE_DISABLE=1
case "${1:-}" in
  linux-x64|linux-arm64) program=bloodcode; ext=tar.gz ;;
  windows-x64) program=bloodcode.exe; ext=zip ;;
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
node tools/platforms/package-files.mjs build-client "$payload/client"
node tools/platforms/package-files.mjs notices "$payload"
node tools/platforms/package-files.mjs server "$payload" "$target"
node tools/platforms/package-files.mjs stage-installer "$work/$release" "$target"
archive=$release.$ext
(
  cd "$work"
  if [ "$ext" = zip ]; then zip -q -X -r "$archive" "$release"
  else tar -czf "$archive" "$release"
  fi
  mkdir verify
  if [ "$ext" = zip ]; then unzip -q "$archive" -d verify
  else tar -xzf "$archive" -C verify
  fi
  shasum -a 256 "$archive" >"$archive.sha256"
)
node tools/platforms/package-files.mjs installer "$work/verify/$release" "$target"
for name in "$archive" "$archive.sha256"; do
  [ ! -d "out/packages/$name" ] && [ ! -L "out/packages/$name" ] || exit 1
  mv -f "$work/$name" "out/packages/$name"
done
echo "ok: $PWD/out/packages/$archive"
