#!/bin/sh
# Holds a real conversation in the real window, against a T3 server on a fresh, isolated home, with
# a real provider: two short turns on Claude Haiku, supervised from the first message. The app
# approves only the exact command it asked for. Anything else is declined, stops the turn and fails
# this check (rule 6 in docs/PLAN.md). It takes under a minute.
# usage: chat_check.sh APP T3_PROGRAM PORT OUT_DIR     (source tools/dev-env.sh first)
[ -n "${T3_STRICT:-}" ] || exec sh "$(dirname "$0")/strict.sh" "$0" "$@"
set -eu
APP=$1; T3=$2; PORT=$3; mkdir -p "$4"; OUT=$(cd "$4" && pwd)
HOME_DIR=${BLOODCODE_HOME:?source tools/dev-env.sh first}-chat
case "$HOME_DIR" in "$HOME/.t3"*|"$HOME/.bloodcode"*|*/.t3-chat|*/.t3/*) echo "refusing the live home" >&2; exit 1;; esac
if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then echo "port $PORT is busy" >&2; exit 1; fi
rm -rf "$HOME_DIR"; mkdir -p "$HOME_DIR"
PROJECT=$(mktemp -d "${TMPDIR:-/tmp}/t3-chat-check.XXXXXX")
rm -f "$OUT/stopped.png"
"$APP" --base-dir "$HOME_DIR" --t3 "$T3" --port "$PORT" --chat-test "$OUT" --project "$PROJECT" & P=$!
i=0; while [ $i -lt 480 ] && kill -0 $P 2>/dev/null; do sleep 0.25; i=$((i+1)); done
kill -0 $P 2>/dev/null && { echo "still running; stopping my pid $P"; kill $P; }
RC=0; wait $P || RC=$?; echo "rc=$RC"
[ -e "$OUT/stopped.png" ] && { echo "FAIL the agent tried something it was not asked for: see $OUT/stopped.png"; RC=1; }
[ "$(cat "$PROJECT/hi.txt" 2>/dev/null)" = hi ] && echo "ok   the approved command wrote its file" || { echo "FAIL the approved command wrote nothing"; RC=1; }
rm -f "$PROJECT/hi.txt"; rmdir "$PROJECT" 2>/dev/null || echo "left as it is, not empty: $PROJECT"
sleep 1
if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then echo "FAIL something still listens on port $PORT"; RC=1; else echo "ok   nothing listens on port $PORT any more"; fi
exit $RC
