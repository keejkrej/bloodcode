#!/bin/sh
# The browser panel in the real window, on demo data and against a page served on this machine.
# Nothing is shown and nothing of the page is kept. It takes under half a minute.
# usage: preview_check.sh APP PORT OUT_DIR     (source tools/dev-env.sh first)
set -eu
APP=$1; PORT=$2; mkdir -p "$3"; OUT=$(cd "$3" && pwd)
HOME_DIR=${BLOODCODE_HOME:?source tools/dev-env.sh first}-preview
case "$HOME_DIR" in "$HOME/.t3"*|"$HOME/.bloodcode"*|*/.t3-preview|*/.t3/*) echo "refusing the live home" >&2; exit 1;; esac
if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then echo "port $PORT is busy" >&2; exit 1; fi
mkdir -p "$HOME_DIR" "$OUT/up"; echo one > "$OUT/up/one.txt"; echo two > "$OUT/up/two.txt"; ln -sf /etc/hosts "$OUT/up/out.txt"; rm -f "$OUT"/page-*.png "$OUT"/preview-timeout-*.png
: > "$OUT/page.log"; node "$(dirname "$0")/preview_page.mjs" "$PORT" > "$OUT/page.log" 2>&1 & S=$!
trap 'kill $S 2>/dev/null || true' EXIT
i=0; until grep -q ready "$OUT/page.log" || [ $i -ge 40 ]; do sleep 0.1; i=$((i+1)); done
RC=0
"$APP" --base-dir "$HOME_DIR" --preview-test "$OUT" --project "http://127.0.0.1:$PORT/" 2> "$OUT/app.log" & P=$!
i=0; while [ $i -lt 240 ] && kill -0 $P 2>/dev/null; do sleep 0.25; i=$((i+1)); done
kill -0 $P 2>/dev/null && { echo "still running; stopping my pid $P"; kill $P; RC=1; }
wait $P || RC=$?
cat "$OUT/app.log"
grep -q '^FAIL' "$OUT/app.log" && RC=1
grep -q '^ok   the browser panel closes' "$OUT/app.log" || { echo "FAIL the check did not reach its end"; RC=1; }
FILM=$(sed -n 's/^ok   a film of the page: //p' "$OUT/app.log")
if [ -f "$FILM" ] && file "$FILM" | grep -q "MP4"; then mv "$FILM" "$OUT/page-film.mp4"; echo "ok   the film is an MP4 file"; else echo "FAIL no film"; RC=1; fi
curl -s "http://127.0.0.1:$PORT/cookies" | grep -q '^\[""' && echo "ok   the first visit brought no cookies" || { echo "FAIL cookies came with the first visit"; RC=1; }
echo "rc=$RC"; exit $RC
