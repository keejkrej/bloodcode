#!/bin/sh
# Holds a real conversation in the real window, against a T3 server on a fresh, isolated home, with
# a real provider: two short turns on Claude Haiku. It takes under a minute.
# usage: chat_check.sh APP T3_PROGRAM PORT OUT_DIR     (source tools/dev-env.sh first)
set -eu
APP=$1; T3=$2; PORT=$3; mkdir -p "$4"; OUT=$(cd "$4" && pwd)
HOME_DIR=${T3CODE_HOME:?source tools/dev-env.sh first}-chat
case "$HOME_DIR" in "$HOME/.t3"*|*/.t3-chat|*/.t3/*) echo "refusing the live home" >&2; exit 1;; esac
if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then echo "port $PORT is busy" >&2; exit 1; fi
rm -rf "$HOME_DIR"; mkdir -p "$HOME_DIR"
PROJECT=$(mktemp -d "${TMPDIR:-/tmp}/t3-chat-check.XXXXXX")
"$APP" --base-dir "$HOME_DIR" --t3 "$T3" --port "$PORT" --chat-test "$OUT" --project "$PROJECT" & P=$!
i=0; while [ $i -lt 480 ] && kill -0 $P 2>/dev/null; do sleep 0.25; i=$((i+1)); done
kill -0 $P 2>/dev/null && { echo "still running; stopping my pid $P"; kill $P; }
wait $P && echo "rc=0" || echo "rc=$?"
[ "$(cat "$PROJECT/hi.txt" 2>/dev/null)" = hi ] && echo "ok   the approved command wrote its file" || echo "FAIL the approved command wrote nothing"
rm -f "$PROJECT/hi.txt"; rmdir "$PROJECT" 2>/dev/null || echo "left as it is, not empty: $PROJECT"
sleep 1
if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then echo "FAIL something still listens on port $PORT"; else echo "ok   nothing listens on port $PORT any more"; fi
