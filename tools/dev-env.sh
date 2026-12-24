# Source from the repository root with . tools/dev-env.sh AREA
# Set BLOODCODE_HOMES before sourcing to keep using a private test directory.
# Linked worktrees share the main checkout's .ref/homes by default.
_area="${1:-dev}"
case "$_area" in *[!a-z0-9-]*) echo "dev-env: bad area name: $_area" >&2; _area=dev ;; esac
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
if [ -L "$_homes/$_area" ] || [ -L "$_homes/$_area-official" ] ||
   ! (umask 077 && mkdir -p "$_homes/$_area" "$_homes/$_area-official"); then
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
