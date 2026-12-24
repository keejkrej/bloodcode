#!/bin/sh
# The composer's menus and drafts in the real window, against a T3 server on a fresh, isolated home.
# No message is sent, so it costs nothing. The app runs twice: the second run must find the draft
# of the first. It takes under a minute.
# usage: menu_check.sh APP T3_PROGRAM PORT OUT_DIR     (source tools/dev-env.sh first)
set -eu
APP=$1; T3=$2; PORT=$3; mkdir -p "$4"; OUT=$(cd "$4" && pwd)
HOME_DIR=${BLOODCODE_HOME:?source tools/dev-env.sh first}-menus
case "$HOME_DIR" in "$HOME/.t3"*|"$HOME/.bloodcode"*|*/.t3-menus|*/.t3/*) echo "refusing the live home" >&2; exit 1;; esac
if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then echo "port $PORT is busy" >&2; exit 1; fi
rm -rf "$HOME_DIR"; mkdir -p "$HOME_DIR"
PROJECT=$(mktemp -d "${TMPDIR:-/tmp}/t3-menu-check.XXXXXX")
echo "echo hi" > "$PROJECT/count.sh"; echo "text" > "$PROJECT/notes.txt"
rm -f "$OUT/menu-timeout.png"
DRAFTS="$HOME_DIR/userdata/bloodcode-drafts.json"
RC=0
run() {
  "$APP" --base-dir "$HOME_DIR" --t3 "$T3" --port "$PORT" "$@" & P=$!
  i=0; while [ $i -lt 240 ] && kill -0 $P 2>/dev/null; do sleep 0.25; i=$((i+1)); done
  kill -0 $P 2>/dev/null && { echo "still running; stopping my pid $P"; kill $P; RC=1; }
  wait $P || RC=$?
}
run --menu-test "$OUT" --project "$PROJECT"
grep -q 'Look at \[count.sh\](count.sh)' "$DRAFTS" && echo "ok   the draft is on disk" || { echo "FAIL no draft on disk"; RC=1; }
[ "$(stat -f %Lp "$DRAFTS")" = 600 ] && echo "ok   only its owner can read it" || { echo "FAIL others can read the drafts"; RC=1; }
run --draft-test "$OUT"
grep -q '"drafts":\[\]' "$DRAFTS" && echo "ok   a deleted draft leaves the disk" || { echo "FAIL the draft is still on disk"; RC=1; }
[ -e "$OUT/menu-timeout.png" ] && RC=1
rm -f "$PROJECT/count.sh" "$PROJECT/notes.txt"; rmdir "$PROJECT"
sleep 1
if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then echo "FAIL something still listens on port $PORT"; RC=1; else echo "ok   nothing listens on port $PORT any more"; fi
echo "rc=$RC"; exit $RC
