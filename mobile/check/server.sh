# Sourced by check.sh: our own `t3` on a fresh home, with agent.mjs in the place of `claude`.
# Needs PART and PORT. Everything it starts, it stops.
: "${T3CODE_HOME:?source tools/dev-env.sh first}"
T3="${T3:-out/t3}"
[ -x "$T3" ] || { echo "build the server first: blood build server.main -o out/t3" >&2; exit 1; }
[ -x mobile/check/agent.mjs ] || { echo "the stand-in agent is missing" >&2; exit 1; }
lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1 && { echo "port $PORT is busy" >&2; exit 1; }
ROOT=$(cd "$(mktemp -d "${TMPDIR:-/tmp}/t3-phone-check.XXXXXX")" && pwd -P)
HOME_DIR="$ROOT/m1-phone-$PART"
export HOME="$ROOT/home" T3CODE_HOME="$HOME_DIR" BLOODCODE_HOME="$HOME_DIR" T3CODE_RELAY_URL=https://localhost:1
mkdir -p "$HOME" "$HOME_DIR/userdata"
REPO="$ROOT/garden"
git init -q -b main "$REPO"
echo start > "$REPO/note.txt"
git -C "$REPO" -c user.name=T -c user.email=t@example.com add .
git -C "$REPO" -c user.name=T -c user.email=t@example.com commit -qm first
cat > "$HOME_DIR/userdata/settings.json" <<J
{"defaultRuntimeMode":"approval-required","defaultThreadEnvMode":"local",
 "providerInstances":{"codex":{"driver":"codex","enabled":false},"claudeAgent":{"driver":"claudeAgent","enabled":true,"config":{"binaryPath":"$PWD/mobile/check/agent.mjs"}}}}
J
SERVER=
start_server() {
    # An agent must not inherit the address of whatever runs this check.
    env -i PATH="$PATH" HOME="$HOME" USER="$USER" TMPDIR="${TMPDIR:-/tmp}" T3CODE_HOME="$HOME_DIR" BLOODCODE_HOME="$HOME_DIR" T3CODE_RELAY_URL=https://localhost:1 T3CODE_TELEMETRY_ENABLED=false DO_NOT_TRACK=1 \
        CLAUDE_CONFIG_DIR="$HOME_DIR/claude" CODEX_HOME="$HOME_DIR/codex" "$T3" serve --host 127.0.0.1 --port "$PORT" --base-dir "$HOME_DIR" --no-browser "$REPO" >/dev/null 2>&1 &
    SERVER=$!
    for _ in $(seq 100); do curl -fso /dev/null "http://127.0.0.1:$PORT/api/auth/session" && return; sleep 0.1; done
    echo "the server did not start" >&2; exit 1
}
stop_server() { [ -z "$SERVER" ] || { kill "$SERVER" 2>/dev/null; wait "$SERVER" 2>/dev/null; SERVER=; } || true; }
clean() { stop_server; rm -rf "${ROOT:?}"; }
trap clean EXIT
# A pairing code. It works once and only for this server, and still it is not printed.
pairing_code() { "$T3" auth pairing create --base-dir "$HOME_DIR" --ttl 5m --json | python3 -I -c 'import json,sys; d=json.load(sys.stdin); print(d.get("credential") or d["token"])'; }
