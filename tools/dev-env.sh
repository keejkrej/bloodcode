# Source this in every shell: . tools/dev-env.sh AREA
# Points BLOODCODE_HOME at an isolated home, so a forgotten --base-dir never reaches ~/.bloodcode, and T3CODE_HOME
# at another one, so that an official T3 started here never reaches ~/.t3. Ours never follows T3CODE_HOME.
# Set BLOODCODE_HOMES to keep the homes somewhere else.
_area="${1:-dev}"
case "$_area" in *[!a-z0-9-]*) echo "dev-env: bad area name: $_area" >&2; _area=dev ;; esac
_homes="${BLOODCODE_HOMES:-/Volumes/SSD/mac-offload/workspace/personal/bloodcode/.ref/homes}"
export BLOODCODE_HOME="$_homes/$_area" T3CODE_HOME="$_homes/$_area-official"
# A relay that cannot answer, so that no test ever reaches the real T3 Connect. The rig sets its own.
export T3CODE_RELAY_URL="${T3CODE_RELAY_URL:-https://localhost:1}"
export T3CODE_TELEMETRY_ENABLED=false DO_NOT_TRACK=1 OTEL_SDK_DISABLED=true
export PATH="$HOME/.blood/bin:$PATH" BLOOD_JOBS="${BLOOD_JOBS:-2}"
(umask 077 && mkdir -p "$BLOODCODE_HOME" "$T3CODE_HOME")
unset _area _homes
