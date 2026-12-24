#!/bin/sh
# Opens real shells in the real window, against a T3 server on a fresh, isolated home, and checks
# that none is left afterwards. No provider runs. It takes about half a minute.
# usage: terminal_check.sh APP T3_PROGRAM PORT OUT_DIR     (source tools/dev-env.sh first)
[ -n "${T3_STRICT:-}" ] || exec sh "$(dirname "$0")/strict.sh" "$0" "$@"
set -eu
APP=$1; T3=$2; PORT=$3; mkdir -p "$4"; OUT=$(cd "$4" && pwd)
HOME_DIR=${BLOODCODE_HOME:?source tools/dev-env.sh first}-terminal
case "$HOME_DIR" in "$HOME/.t3"*|"$HOME/.bloodcode"*|*/.t3-terminal|*/.t3/*) echo "refusing the live home" >&2; exit 1;; esac
if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then echo "port $PORT is busy" >&2; exit 1; fi
rm -rf "$HOME_DIR"; mkdir -p "$HOME_DIR"
PROJECT=$(mktemp -d "${TMPDIR:-/tmp}/t3-term.XXXXXX")
"$APP" --base-dir "$HOME_DIR" --t3 "$T3" --port "$PORT" --terminal-test "$OUT" --project "$PROJECT" & P=$!
i=0; while [ $i -lt 360 ] && kill -0 $P 2>/dev/null; do sleep 0.25; i=$((i+1)); done
kill -0 $P 2>/dev/null && { echo "still running; stopping my pid $P"; kill $P; }
wait $P && echo "rc=0" || echo "rc=$?"
sleep 1
N=0; LEFT=
for S in $(cat "$PROJECT/pids" 2>/dev/null); do N=$((N+1)); ps -p "$S" -o pid=,command= && LEFT=1; done
if [ "$N" = 3 ] && [ -z "$LEFT" ]; then echo "ok   none of the 3 shells is left"; else echo "FAIL $N shells were opened${LEFT:+ and the ones above still run}"; fi
rm -f "$PROJECT/pids"; rmdir "$PROJECT" 2>/dev/null || echo "left as it is, not empty: $PROJECT"
if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then echo "FAIL something still listens on port $PORT"; else echo "ok   nothing listens on port $PORT any more"; fi
