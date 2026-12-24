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
# The reverse link is unsafe too, even when the new home doesn't exist yet.
other="$HOME/.t3"
if [ -L "$other" ]; then
  ours=$(cd -P "$HOME" && pwd -P)/.bloodcode
  theirs=$(cd -P "$other" 2>/dev/null && pwd -P) || fail "cannot verify the target of $other"
  case "$theirs/" in "$ours/"*) fail "$other points into $base" ;; esac
  case "$ours/" in "$theirs/"*) fail "$base points into $other" ;; esac
fi
if [ -d "$base" ] && [ "$base" -ef "$other" ]; then fail "$base shares a directory with $other"; fi
if [ ! -d "$base" ]; then mkdir -m 700 "$base"; fi
state="$base/userdata"
runtime="$base/runtime"
for dir in "$base" "$dest" "$runtime" "$runtime/versions" "$runtime/launcher-blood" "$state" \
  "$state/secrets" "$state/attachments" "$state/logs" "$state/logs/terminals"; do
  [ -e "$dir" ] || [ -L "$dir" ] || continue
  [ -d "$dir" ] && [ ! -L "$dir" ] && [ -O "$dir" ] || fail "expected an unlinked, user-owned directory at $dir"
  shared=$(find "$dir" -prune \( -perm -020 -o -perm -002 \) -print)
  [ -z "$shared" ] || fail "refusing shared write access to $dir"
done

# Match the startup guard before replacing a usable installation. Never repair existing permissions.
check_state_file() {
  [ -e "$1" ] || [ -L "$1" ] || return 0
  [ -f "$1" ] && [ ! -L "$1" ] && [ -O "$1" ] || fail "expected an unlinked, user-owned file at $1"
  unsafe=$(find "$1" -prune \( -links +1 -o -perm -020 -o -perm -002 \) -print)
  [ -z "$unsafe" ] || fail "refusing a linked or shared-writable file at $1"
}
for file in "$base/service.env" "$runtime/service-state.json" "$runtime/.restart-pending" \
  "$runtime/.service-request" "$runtime/.service-stopping" "$state/logs/boot-service.log" \
  "$state/logs/boot-service.log.1" "$state/preferences-imported" "$state/settings.json" \
  "$state/keybindings.json" "$state/client-settings.json" "$state/environment-id" "$state/server-runtime.json"; do
  check_state_file "$file"
done
for db in "$state/statev2.sqlite" "$state/server-owner.sqlite" "$runtime/service-launcher.lock"; do
  for suffix in '' -wal -shm -journal; do check_state_file "$db$suffix"; done
done
for dir in "$state/secrets" "$state/logs/terminals"; do
  [ -d "$dir" ] || continue
  if [ "$dir" = "$state/secrets" ]; then pattern='*.bin'; else pattern='*.log'; fi
  unsafe=$(find "$dir" -mindepth 1 -maxdepth 1 -iname "$pattern" \
    \( ! -type f -o ! -user "$(id -u)" -o -links +1 -o -perm -020 -o -perm -002 \) -print)
  [ -z "$unsafe" ] || fail "unsafe private file at $unsafe"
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
# Check the staged ELF64 executable before swapping the existing installation.
# The canonical directory identifies the package even in a cross-platform rehearsal.
elf=$(od -An -v -tx1 -N20 "$work/new/bloodcode" | tr -d '[:space:]')
case "$elf" in
  7f454c46020101??????????????????02003e00) cpu=x86_64 ;;
  7f454c46020101??????????????????0200b700) cpu=aarch64 ;;
  *) fail "expected an x64 or arm64 Linux executable" ;;
esac
case "${source_dir##*/}:$cpu" in
  bloodcode-linux-x64:aarch64|bloodcode-linux-arm64:x86_64) fail "wrong architecture for this package" ;;
esac
if [ "$(uname -s)" = Linux ] && [ "$(uname -m)" != "$cpu" ]; then
  fail "wrong architecture for this Linux machine"
fi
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
