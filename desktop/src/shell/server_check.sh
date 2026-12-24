#!/bin/sh
# Drives the real window against a real T3 server on a fresh, isolated home, for about 15 s.
# usage: server_check.sh APP T3_PROGRAM PORT OUT_DIR     (source tools/dev-env.sh first)
# T3_PROGRAM may be "-", for the `t3` beside APP.
[ -n "${T3_STRICT:-}" ] || exec sh "$(dirname "$0")/strict.sh" "$0" "$@"
set -eu
APP=$1; T3=$2; PORT=$3; mkdir -p "$4"; OUT=$(cd "$4" && pwd)
HOME_DIR=${BLOODCODE_HOME:?source tools/dev-env.sh first}-window
if [ "$T3" = "-" ]; then set --; else set -- --t3 "$T3"; fi
RPC=$(cd "$(dirname "$0")/../../../tools" && pwd)/rpc.mjs
case "$HOME_DIR" in "$HOME/.t3"*|"$HOME/.bloodcode"*|*/.t3-window|*/.t3/*) echo "refusing the live home" >&2; exit 1;; esac
rm -rf "$HOME_DIR"; mkdir -p "$HOME_DIR" "$OUT/project"
printf 'one\ntwo\n' > "$OUT/project/hello.txt"; printf 'a\000b' > "$OUT/project/data.bin"
"$APP" --base-dir "$HOME_DIR" "$@" --port "$PORT" --server-test "$OUT" --project "$OUT/project" & P=$!
(
  # Once the project is there, make a thread in it over a second connection. No provider runs.
  i=0; ID=""
  while [ $i -lt 40 ] && [ -z "$ID" ] && kill -0 $P 2>/dev/null; do
    sleep 0.25; i=$((i+1))
    ID=$(sqlite3 -readonly "$HOME_DIR/userdata/statev2.sqlite" "SELECT project_id FROM projection_projects LIMIT 1" 2>/dev/null || true)
  done
  [ -n "$ID" ] || exit 0
  # While the window runs, the port must be busy, or the last check below would prove nothing.
  lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1 && echo "ok   the server listens on port $PORT" || echo "FAIL no server on port $PORT"
  ORIGIN=$(sed -n 's/.*"origin": *"\([^"]*\)".*/\1/p' "$HOME_DIR/userdata/server-runtime.json")
  node "$RPC" "$ORIGIN" "bearer:$(cat "$HOME_DIR/userdata/native-client-session")" orchestration.dispatchCommand "{\"type\":\"thread.create\",\"createdBy\":\"user\",\"creationSource\":\"web\",\"commandId\":\"check-1\",\"threadId\":\"check-thread\",\"projectId\":\"$ID\",\"title\":\"Made outside the window\",\"modelSelection\":{\"instanceId\":\"claudeAgent\",\"model\":\"claude-haiku-4-5\"},\"runtimeMode\":\"full-access\",\"interactionMode\":\"default\",\"branch\":null,\"worktreePath\":null}" --ms 3000 >"$OUT/rpc.log" 2>&1
) & Q=$!
i=0; while [ $i -lt 200 ] && kill -0 $P 2>/dev/null; do sleep 0.25; i=$((i+1)); done
kill -0 $P 2>/dev/null && { echo "still running; stopping my pid $P"; kill $P; }
wait $Q || true
wait $P && echo "rc=0" || echo "rc=$?"
if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then echo "FAIL something still listens on port $PORT"; else echo "ok   nothing listens on port $PORT any more"; fi
