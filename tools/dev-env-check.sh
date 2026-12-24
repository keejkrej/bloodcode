#!/bin/sh
# Exercise the sourced script with a synthetic user, checkout and offloaded cache.
set -eu
script=$(CDPATH= cd -P -- "$(dirname "$0")" && pwd -P)/dev-env.sh
work=$(mktemp -d "${TMPDIR:-/tmp}/bloodcode-dev-env.XXXXXXXX")
work=$(CDPATH= cd -P -- "$work" && env pwd -P)
trap 'rm -rf "$work"' EXIT
export HOME="$work/test user" BLOODCODE_HOMES=
export BLOODCODE_HOME="$work/previous" T3CODE_HOME="$work/previous-official"
shared="$work/main checkout"
cache="$work/offloaded cache"
mkdir -p "$shared" "$cache" "$HOME/.bloodcode" "$work/runtime/userdata" \
    "$work/runtime/worktrees/checkout" "$BLOODCODE_HOME" "$T3CODE_HOME"
ln -s "$work/runtime" "$HOME/.t3"
ln -s "$cache" "$shared/.ref"
cd "$HOME/.t3/worktrees/checkout"
git() {
    [ "$*" = "rev-parse --path-format=absolute --git-common-dir" ] || return 1
    printf '%s\n' "$shared/.git"
}

# Any mkdir call is a failure, even when it would leave no files behind.
reject() {
    if (
        set +e
        BLOODCODE_HOMES=${1:-}
        set -- "${2:-probe}"
        mkdir() { touch "$work/unexpected-mkdir"; return 1; }
        . "$script" "$@" 2>/dev/null || [ -e "$work/unexpected-mkdir" ]
    ); then
        echo "dev-env failed to reject an unsafe home before mkdir" >&2
        exit 1
    fi
}
for protected in "$work/runtime/userdata" "$HOME/.bloodcode" "$BLOODCODE_HOME" "$T3CODE_HOME"; do
    ln -s "$protected" "$cache/homes"
    reject
    reject "$cache/homes/missing/child"
    rm "$cache/homes"
done
if [ "$HOME/.BLOODCODE" -ef "$HOME/.bloodcode" ]; then
    reject "$HOME/.BLOODCODE/missing"
fi
for leaf in probe probe-official; do
    ln -s "$work/runtime" "$cache/$leaf"
    reject "$cache"
    rm "$cache/$leaf"
    (
        HOME="$work/$leaf user"
        mkdir "$HOME" "$cache/$leaf"
        ln -s "$cache/$leaf" "$HOME/.bloodcode"
        reject "$cache"
    )
    rmdir "$cache/$leaf"
done

# Separate shells share the directories without inheriting each other's exports.
fresh() {
    env -i HOME="$HOME" PATH=/usr/bin:/bin BLOODCODE_HOMES="$cache/sessions" \
        /bin/sh -c '. "$0" "$@"' "$script" "$1"
}
fresh probe
echo reference > "$cache/sessions/probe-official/sentinel"
for area in probe-official PROBE-OFFICIAL other-OfFiCiAl; do
    if fresh "$area" 2>/dev/null; then
        echo "dev-env accepted a reserved reference name in a fresh shell" >&2
        exit 1
    fi
    reject "$cache/sessions" "$area"
done
[ "$(cat "$cache/sessions/probe-official/sentinel")" = reference ]
[ ! -e "$cache/sessions/probe-official-official" ]
fresh probe-official-test
[ -d "$cache/sessions/probe-official-test" ]

# Preserve the logical names and the data across repeated use of the shared cache.
set -- probe
. "$script" "$@"
[ "$BLOODCODE_HOME" = "$shared/.ref/homes/probe" ]
[ "$T3CODE_HOME" = "$shared/.ref/homes/probe-official" ]
[ -d "$cache/homes/probe-official" ]
echo synthetic > "$cache/homes/probe/sentinel"
. "$script" "$@"
[ "$(cat "$BLOODCODE_HOME/sentinel")" = synthetic ]
echo "Development home isolation and shared cache checks passed."
