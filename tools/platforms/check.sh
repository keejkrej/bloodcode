#!/bin/sh
# Tries a built `bloodcode` on this machine, without touching the T3 Code that may already run here.
# usage: check.sh T3_BINARY [PORT] [--without-service]     (PORT and the two after it must be free; by default they are looked for)
#
# Run it as an ordinary user. It needs git, and Node 22 or newer: without one it fetches a pinned
# Node into its own temporary folder. What it does and leaves alone is at the top of check.mjs.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
[ $# -ge 1 ] || { echo "usage: check.sh T3_BINARY [PORT] [--without-service]" >&2; exit 2; }
[ "$(id -u)" != 0 ] || { echo "check: run this as an ordinary user, not as root" >&2; exit 2; }
command -v git >/dev/null || { echo "check: needs git" >&2; exit 2; }
fits() { command -v "$1" >/dev/null 2>&1 && "$1" -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)' 2>/dev/null; }
for node in "${NODE:-node}" "$HOME"/.nvm/versions/node/*/bin/node "$HOME"/.local/share/mise/installs/node/*/bin/node; do
    if fits "$node"; then exec "$node" "$here/check.mjs" "$@"; fi
done
[ "$(uname -s)" = Linux ] || { echo "check: needs Node 22 or newer (NODE=/path/to/node)" >&2; exit 2; }
version=v24.24.0
case "$(uname -m)" in
    x86_64) kind=linux-x64 sum=e18f625c59096773a08eabc889e41a9b44a265478ca3ad36441b66f8216dde17 ;;
    aarch64) kind=linux-arm64 sum=1d72b6c0f94bed300f455af7a57c373b1b899cf6768c51176b336a200db5de31 ;;
    *) echo "check: no Node for $(uname -m)" >&2; exit 2 ;;
esac
tools=$(mktemp -d "${TMPDIR:-/tmp}/bloodcode-check-node.XXXXXX")
trap 'rm -rf "$tools"' EXIT
trap 'exit 130' INT TERM HUP
url=https://nodejs.org/dist/$version/node-$version-$kind.tar.xz
echo "no Node 22 or newer here: fetching $url into $tools"
if command -v curl >/dev/null; then curl -fsSL "$url" -o "$tools/node.tar.xz"; else wget -q "$url" -O "$tools/node.tar.xz"; fi
echo "$sum  $tools/node.tar.xz" | sha256sum -c - >/dev/null || { echo "check: the download is not the expected Node" >&2; exit 1; }
tar -xJf "$tools/node.tar.xz" -C "$tools"
"$tools/node-$version-$kind/bin/node" "$here/check.mjs" "$@"
