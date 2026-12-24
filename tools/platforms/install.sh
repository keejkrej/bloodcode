#!/bin/sh
# Install or update this server for the current user. Does not run it or change PATH or services.
set -eu
umask 077
fail() { echo "Bloodcode: $1" >&2; exit 1; }
source_dir=$(cd "$(dirname "$0")" && pwd -P)
payload="$source_dir/payload"
manifest="$source_dir/SHA256SUMS"
case "$HOME" in /|"") fail "set HOME to your user directory" ;; /*) ;; *) fail "HOME must be absolute" ;; esac
base="$HOME/.bloodcode"
dest="$base/bin"
marker='.bloodcode-server-v1'
[ ! -L "$base" ] && [ ! -L "$dest" ] || fail "refusing a linked installation directory"
if [ ! -d "$base" ]; then mkdir -m 700 "$base"; fi
for dir in "$base" "$dest" "$base/runtime" "$base/userdata" "$base/userdata/secrets"; do
  [ -e "$dir" ] || [ -L "$dir" ] || continue
  [ -d "$dir" ] && [ ! -L "$dir" ] && [ -O "$dir" ] || fail "expected an unlinked, user-owned Bloodcode directory"
  shared=$(find "$dir" -prune \( -perm -020 -o -perm -002 \) -print)
  [ -z "$shared" ] || fail "refusing shared write access to Bloodcode directories"
done
[ -f "$manifest" ] && [ ! -L "$manifest" ] && [ -d "$payload" ] && [ ! -L "$payload" ] || fail "incomplete archive"
[ -z "$(find "$payload" ! -type d ! -type f -print)" ] || fail "unexpected links or special files in the package"
if command -v sha256sum >/dev/null; then hash() { sha256sum <"$1"; }
elif command -v shasum >/dev/null; then hash() { shasum -a 256 <"$1"; }
else fail "sha256sum or shasum is required"
fi
mkdir "$base/.install-lock" 2>/dev/null || fail "another installation may be in progress"
work=
cleanup() {
  if [ -n "$work" ]; then
    if [ -d "$work/previous" ] && [ ! -e "$dest" ] && [ ! -L "$dest" ]; then mv "$work/previous" "$dest"; fi
    rm -rf "$work/new"
    if [ ! -d "$work/previous" ]; then rmdir "$work"; fi
  fi
  rmdir "$base/.install-lock"
}
trap cleanup EXIT
trap 'exit 130' INT TERM HUP
work=$(mktemp -d "$base/.install.XXXXXX")
mkdir "$work/new"
count=0
while read -r sum file; do
  case "$file" in
    bloodcode|NOTICE.md|docs/licenses/OpenSSL.txt|vendor/httpd/LICENSE|client/.t3-web-client|client/.vite/manifest.json|client/index.html|client/icon.svg) ;;
    *) printf '%s\n' "$file" | grep -Eq '^client/assets/[a-z]+-[0-9a-f]{8}\.(css|js|wasm)$' || fail "unexpected package entry" ;;
  esac
  output="$work/new/$file"
  [ ! -e "$output" ] && [ -f "$payload/$file" ] || fail "missing or repeated package entry"
  mkdir -p "$(dirname "$output")"
  cp "$payload/$file" "$output"
  actual=$(hash "$output")
  [ "${actual%% *}" = "$sum" ] || fail "wrong checksum for $file"
  count=$((count + 1))
done <"$manifest"
[ "$count" = 17 ] && [ -s "$work/new/bloodcode" ] && [ -s "$work/new/client/index.html" ] || fail "incomplete installation"
chmod 700 "$work/new/bloodcode"
printf 'Bloodcode server\n' >"$work/new/$marker"
if [ -e "$dest" ]; then
  [ -d "$dest" ] && [ ! -L "$dest" ] && [ -O "$dest" ] && [ ! -L "$dest/$marker" ] &&
    [ -f "$dest/$marker" ] && [ "$(cat "$dest/$marker")" = 'Bloodcode server' ] ||
    fail "bin already exists and is not a Bloodcode installation"
  mv "$dest" "$work/previous"
fi
mv "$work/new" "$dest"
echo "Installed $dest/bloodcode"
if [ -d "$work/previous" ]; then echo "Previous installation saved at $work/previous"; fi
