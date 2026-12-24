#!/bin/sh
# Dictation and reading aloud in the real window, on demo data, with a made-up microphone, a scripted
# recogniser and speech into memory: no sound, no recording, no permission. Under half a minute.
# usage: voice_check.sh APP OUT_DIR     (source tools/dev-env.sh first)
set -eu
APP=$1; mkdir -p "$2"; OUT=$(cd "$2" && pwd)
HOME_DIR=${BLOODCODE_HOME:?source tools/dev-env.sh first}-voice
case "$HOME_DIR" in "$HOME/.t3"*|"$HOME/.bloodcode"*|*/.t3-voice|*/.t3/*) echo "refusing the live home" >&2; exit 1;; esac
rm -rf "${HOME_DIR:?}"; mkdir -p "$HOME_DIR"
RC=0
"$APP" --base-dir "$HOME_DIR" --voice-test "$OUT" 2> "$OUT/voice.log" & P=$!
i=0; while [ $i -lt 200 ] && kill -0 $P 2>/dev/null; do sleep 0.25; i=$((i+1)); done
kill -0 $P 2>/dev/null && { echo "still running; stopping my pid $P"; kill $P; RC=1; }
wait $P || RC=$?
cat "$OUT/voice.log"
grep -q '^FAIL' "$OUT/voice.log" && RC=1
grep -q '^ok   the reading ends by itself' "$OUT/voice.log" || { echo "FAIL the check did not reach its end"; RC=1; }
echo "rc=$RC"; exit $RC
