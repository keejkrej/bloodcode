#!/bin/sh
# Drives the real window against a real T3 server on a fresh, isolated home, for about 15 s.
# usage: server_check.sh APP T3_PROGRAM PORT OUT_DIR     (source tools/dev-env.sh first)
set -eu
APP=$1; T3=$2; PORT=$3; mkdir -p "$4"; OUT=$(cd "$4" && pwd)
HOME_DIR=${T3CODE_HOME:?source tools/dev-env.sh first}-window
RPC=$(cd "$(dirname "$0")/../../../tools" && pwd)/rpc.mjs
case "$HOME_DIR" in "$HOME/.t3"*) echo "refusing the live home" >&2; exit 1;; esac
rm -rf "$HOME_DIR"; mkdir -p "$HOME_DIR" "$OUT/project"
"$APP" --base-dir "$HOME_DIR" --t3 "$T3" --port "$PORT" --server-test "$OUT" --project "$OUT/project" & P=$!
(
  # Once the project is there, make a thread in it over a second connection. No provider runs.
  i=0; ID=""
  while [ $i -lt 40 ] && [ -z "$ID" ]; do
    sleep 0.25; i=$((i+1))
    ID=$(sqlite3 -readonly "$HOME_DIR/userdata/statev2.sqlite" "SELECT project_id FROM projection_projects LIMIT 1" 2>/dev/null || true)
  done
  ORIGIN=$(sed -n 's/.*"origin": *"\([^"]*\)".*/\1/p' "$HOME_DIR/userdata/server-runtime.json")
  node "$RPC" "$ORIGIN" "bearer:$(cat "$HOME_DIR/userdata/native-client-session")" orchestration.dispatchCommand "{\"type\":\"thread.create\",\"createdBy\":\"user\",\"creationSource\":\"web\",\"commandId\":\"check-1\",\"threadId\":\"check-thread\",\"projectId\":\"$ID\",\"title\":\"Made outside the window\",\"modelSelection\":{\"instanceId\":\"claudeAgent\",\"model\":\"claude-haiku-4-5\"},\"runtimeMode\":\"full-access\",\"interactionMode\":\"default\",\"branch\":null,\"worktreePath\":null}" --ms 3000 >"$OUT/rpc.log" 2>&1
) & Q=$!
i=0; while [ $i -lt 200 ] && kill -0 $P 2>/dev/null; do sleep 0.25; i=$((i+1)); done
kill -0 $P 2>/dev/null && { echo "still running; stopping my pid $P"; kill $P; }
wait $Q || true
wait $P && echo "rc=0" || echo "rc=$?"
S=$(sed -n 's/.*"pid": *\([0-9]*\).*/\1/p' "$HOME_DIR/userdata/server-runtime.json" 2>/dev/null || true)
if [ -n "$S" ] && kill -0 "$S" 2>/dev/null; then echo "FAIL the server (pid $S) outlived the window"; else echo "ok   the server stopped with the window"; fi
