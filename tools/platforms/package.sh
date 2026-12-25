#!/bin/sh
# Make a clean user-installable distribution in out/packages: the server, and for Windows the desktop app too.
# usage: tools/platforms/package.sh linux-x64|linux-arm64|windows-x64 [--relay https://NAME]
# --relay is for Windows and puts the address of your own relay into the app, as desktop/dmg does.
set -eu
cd "$(dirname "$0")/../.."
export COPYFILE_DISABLE=1
case "${1:-}" in
  linux-x64|linux-arm64) program=bloodcode; ext=tar.gz ;;
  windows-x64) program=bloodcode.exe; ext=zip ;;
  *) echo "usage: tools/platforms/package.sh linux-x64|linux-arm64|windows-x64" >&2; exit 2 ;;
esac
target=$1
relay=
if [ $# = 3 ] && [ "$2" = --relay ] && [ "$target" = windows-x64 ]; then
  relay=${3%/}
  node tools/platforms/package-files.mjs origin "$relay"
elif [ $# != 1 ]; then echo "package: only --relay ADDRESS, for windows-x64, may follow the target" >&2; exit 2
fi
release=bloodcode-$target
mkdir -p out/packages
work=$(mktemp -d "$PWD/out/packages/.build-XXXXXX")
trap 'rm -rf "$work"' EXIT
trap 'exit 130' INT TERM HUP
payload="$work/$release/payload"
mkdir -p "$payload"
tools/platforms/build.sh "$target" "out/$target/$program" release
cp "out/$target/$program" "$payload/$program"
if [ "$target" = windows-x64 ]; then
  tools/platforms/build-desktop-windows.sh "out/$target/app/Bloodcode.exe" release
  mkdir "$payload/app"
  cp "out/$target/app/Bloodcode.exe" "$payload/app/"
  [ -z "$relay" ] || printf '{"version":1,"url":"%s"}\n' "$relay" >"$payload/app/relay.json"
  # Where the app looks for newer versions of itself, as in desktop/bundle.
  repo=${GITHUB_REPOSITORY:-$(git config --get remote.origin.url 2>/dev/null | sed -nE 's#^(https://github\.com/|git@github\.com:)([A-Za-z0-9._-]+/[A-Za-z0-9._-]+)$#\2#p')}; repo=${repo%.git}
  [ -z "$repo" ] || printf '{"version":1,"url":"https://github.com/%s"}\n' "$repo" >"$payload/app/source.json"
fi
node tools/platforms/package-files.mjs build-client "$payload/client"
node tools/platforms/package-files.mjs notices "$payload"
node tools/platforms/package-files.mjs server "$payload" "$target" $relay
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
