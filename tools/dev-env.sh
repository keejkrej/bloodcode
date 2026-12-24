# Source from the repository root with . tools/dev-env.sh AREA
# Set BLOODCODE_HOMES before sourcing to keep using a private test directory.
# Linked worktrees share the main checkout's .ref/homes by default.
_area="${1:-dev}"
# A fresh shell cannot see another shell's T3CODE_HOME. Reserve its suffix even
# on case-insensitive volumes and before the fallback for invalid area names.
case "$_area" in
    *-[oO][fF][fF][iI][cC][iI][aA][lL])
        echo "dev-env: the -official suffix is reserved for reference homes" >&2
        unset _area
        return 1 ;;
    *[!a-z0-9-]*) echo "dev-env: bad area name: $_area" >&2; _area=dev ;;
esac
_homes=${BLOODCODE_HOMES:-}
if [ -z "$_homes" ]; then
    _common=$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null) || _common=
    case "$_common" in
        /*/.git) _homes=${_common%/.git}/.ref/homes ;;
        *) _homes=$PWD/.ref/homes ;; # Source archives without Git metadata.
    esac
    unset _common
fi
case "$_homes" in /*) ;; *) _homes=$PWD/$_homes ;; esac
if ! (
    # A shared .ref cache can live on another volume. Resolve existing ancestors
    # before mkdir so an alias cannot create even a missing parent in a live home.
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

    [ -d "${HOME:-}" ] || exit 1
    root=$(resolve_dir "$_homes") || exit 1
    user_home=$(resolve_dir "$HOME") || exit 1
    [ -n "$root" ] && [ "$root" != "$user_home" ] || exit 1
    for protected in "$HOME/.t3" "$HOME/.bloodcode" "${BLOODCODE_HOME:-}" "${T3CODE_HOME:-}"; do
        [ -n "$protected" ] || continue
        protected=$(resolve_dir "$protected") || exit 1
        case "$root/" in "$protected"/*) exit 1 ;; esac
    done
    # A live home can itself be a link to an otherwise ordinary area directory.
    for leaf in "$root/$_area" "$root/$_area-official"; do
        [ ! -L "$leaf" ] || exit 1
        [ ! -e "$leaf" ] || [ -d "$leaf" ] || exit 1
        if [ "$leaf" -ef "$HOME/.t3" ] || [ "$leaf" -ef "$HOME/.bloodcode" ]; then exit 1; fi
    done
    if [ "$root/$_area" -ef "${T3CODE_HOME:-}" ] ||
       [ "$root/$_area-official" -ef "${BLOODCODE_HOME:-}" ]; then exit 1; fi
    umask 077 && mkdir -p "$root/$_area" "$root/$_area-official"
); then
    echo "dev-env: set BLOODCODE_HOMES to a private directory for isolated test homes" >&2
    unset _area _homes
    return 1
fi
export BLOODCODE_HOME="$_homes/$_area" T3CODE_HOME="$_homes/$_area-official"
# A relay that cannot answer, so that no test ever reaches the real T3 Connect. The rig sets its own.
export T3CODE_RELAY_URL="${T3CODE_RELAY_URL:-https://localhost:1}"
export T3CODE_TELEMETRY_ENABLED=false DO_NOT_TRACK=1 OTEL_SDK_DISABLED=true
export PATH="$HOME/.blood/bin:$PATH" BLOOD_JOBS="${BLOOD_JOBS:-2}"
unset _area _homes
