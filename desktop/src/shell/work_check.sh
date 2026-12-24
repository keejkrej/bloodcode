#!/bin/sh
# Works in a thread in the real window while its turn runs: opens live output, queues, moves, edits,
# removes and sends messages, and watches a long answer arrive. Like chat_check.sh, it uses a fresh,
# isolated home, two short turns on Claude Haiku, supervised from the first message, and approves
# only the exact command it asked for (rule 6 in docs/PLAN.md). It takes about 1.5 minutes.
# usage: work_check.sh APP T3_PROGRAM PORT OUT_DIR     (source tools/dev-env.sh first)
[ -n "${T3_STRICT:-}" ] || exec sh "$(dirname "$0")/strict.sh" "$0" "$@"
set -eu
APP=$1; T3=$2; PORT=$3; mkdir -p "$4"; OUT=$(cd "$4" && pwd)
HOME_DIR=${BLOODCODE_HOME:?source tools/dev-env.sh first}-work
case "$HOME_DIR" in "$HOME/.t3"*|"$HOME/.bloodcode"*|*/.t3-work|*/.t3/*) echo "refusing the live home" >&2; exit 1;; esac
if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then echo "port $PORT is busy" >&2; exit 1; fi
rm -rf "$HOME_DIR"; mkdir -p "$HOME_DIR"
PROJECT=$(mktemp -d "${TMPDIR:-/tmp}/t3-work-check.XXXXXX")
i=1; { while [ $i -le 40 ]; do echo "echo line $i; sleep 1"; i=$((i+1)); done; } > "$PROJECT/count.sh"
rm -f "$OUT/stopped.png"
"$APP" --base-dir "$HOME_DIR" --t3 "$T3" --port "$PORT" --work-test "$OUT" --project "$PROJECT" & P=$!
i=0; while [ $i -lt 800 ] && kill -0 $P 2>/dev/null; do sleep 0.25; i=$((i+1)); done
kill -0 $P 2>/dev/null && { echo "still running; stopping my pid $P"; kill $P; }
RC=0; wait $P || RC=$?; echo "rc=$RC"
[ -e "$OUT/stopped.png" ] && { echo "FAIL the agent tried something it was not asked for: see $OUT/stopped.png"; RC=1; }
rm -f "$PROJECT/count.sh"; rmdir "$PROJECT" 2>/dev/null || { echo "FAIL the project folder is not as it was, left: $PROJECT"; RC=1; }
sleep 1
if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then echo "FAIL something still listens on port $PORT"; RC=1; else echo "ok   nothing listens on port $PORT any more"; fi
exit $RC
