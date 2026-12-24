#!/bin/sh
# Run the reference server with oracle.sh PORT HOME_DIR. Supply a dedicated test home.
# Set T3_OFFICIAL to the checked executable from server/schema/release/follow.mjs.
set -eu
[ "$#" -eq 2 ] || { echo "usage: oracle.sh PORT HOME_DIR" >&2; exit 2; }
case "$1" in ''|*[!0-9]*) echo "oracle: expected a numeric port" >&2; exit 2 ;; esac
[ "$1" -le 65535 ] 2>/dev/null || { echo "oracle: port out of range" >&2; exit 2; }

# Follow the server's generated release pin. An explicit comparison build wins.
T=${T3_OFFICIAL:-}
if [ -z "$T" ]; then
    release=$(dirname "$0")/../server/src/store/release.blood
    version=$(sed -n 's/^pub const RELEASE: str = "\([^"]*\)"[[:space:]]*$/\1/p' "$release") || version=
    case "$version" in
        ''|[!0-9]*|*[!0-9A-Za-z.+-]*) echo "oracle: cannot read the release pin. Set T3_OFFICIAL" >&2; exit 1 ;;
    esac
    T=${HOME:?}/.t3/runtime/versions/$version/t3
fi
case "$T" in /*) ;; *) T=$PWD/$T ;; esac
if [ ! -f "$T" ] || [ ! -x "$T" ]; then
    echo "oracle: set T3_OFFICIAL to a trusted reference executable" >&2
    exit 1
fi

refuse_home() { echo "oracle: refusing the live home or an unsafe test directory" >&2; exit 1; }

# Resolve existing ancestors on both sides before creating any missing directories.
resolve_dir() {
    case "$1" in /*) parent=$1 ;; *) parent=$PWD/$1 ;; esac
    tail=
    while [ ! -d "$parent" ]; do
        [ ! -L "$parent" ] && [ ! -e "$parent" ] || return 1
        case "${parent##*/}" in
            ''|.) ;;
            ..) return 1 ;;
            *) tail=/${parent##*/}$tail ;;
        esac
        parent=${parent%/*}
        parent=${parent:-/}
    done
    # Some shells retain the input spelling on case-insensitive volumes.
    parent=$(CDPATH= cd -P -- "$parent" && env pwd -P) || return 1
    printf '%s%s\n' "${parent%/}" "$tail"
}

[ -d "${HOME:?}" ] || refuse_home
[ -n "$2" ] && [ ! -L "$2" ] || refuse_home
case "/${2#"$HOME"/}/" in */.t3/*|*/.bloodcode/*) refuse_home ;; esac
home=$(resolve_dir "$2") || refuse_home
user_home=$(resolve_dir "$HOME") || refuse_home
[ -n "$home" ] && [ "$home" != "$user_home" ] || refuse_home
for protected in "$HOME/.t3" "$HOME/.bloodcode" "${BLOODCODE_HOME:-}"; do
    [ -n "$protected" ] || continue
    protected=$(resolve_dir "$protected") || refuse_home
    case "$home/" in "$protected"/*) refuse_home ;; esac
done

(umask 077 && mkdir -p "$home")
shell=/bin/zsh
[ -x "$shell" ] || shell=/bin/sh
exec env -i HOME="$home" PATH="$PATH" USER="${USER:-test}" SHELL="$shell" TMPDIR="${TMPDIR:-/tmp}" \
  T3CODE_HOME="$home" T3CODE_RELAY_URL=https://localhost:1 T3CODE_HOSTED_APP_URL=https://localhost:1 \
  T3CODE_TELEMETRY_ENABLED=false DO_NOT_TRACK=1 OTEL_SDK_DISABLED=true \
  "$T" serve --host 127.0.0.1 --port "$1" --base-dir "$home" --no-browser "$home"
