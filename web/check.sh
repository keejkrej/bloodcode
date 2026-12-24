#!/bin/sh
# Uses our web client in a headless Chrome of its own, against a T3 server on a fresh, isolated
# home that serves only our files: pairing, a project, messages, an approval, a question, a
# server that goes away and comes back, a reload and other sizes. It fails on any page error and
# on any call to another address. No model runs (`stand_in_claude.mjs`). About a minute.
# `STEPS=$PWD/web/steps_fleet.mjs OFFICIAL_T3=…` checks several machines, on three more ports.
# usage: web/check.sh T3 PORT OUT_DIR [CLIENT_DIR]     (source tools/dev-env.sh first)
# CLIENT_DIR is what web/build made; without it, the client/ beside T3.
set -eu
T3=$(cd "$(dirname "$1")" && pwd)/$(basename "$1"); PORT=$2; mkdir -p "$3"; OUT=$(cd "$3" && pwd)
CLIENT=$(cd "${4:-$(dirname "$T3")/client}" && pwd)
HOME_DIR=${T3CODE_HOME:?source tools/dev-env.sh first}-web
case "$HOME_DIR" in "$HOME/.t3"*|*/.t3-web|*/.t3/*) echo "refusing the live home" >&2; exit 1;; esac
if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then echo "port $PORT is busy" >&2; exit 1; fi
rm -rf "${HOME_DIR:?}"; mkdir -p "$HOME_DIR/userdata"
ROOT=$(cd "$(mktemp -d "${TMPDIR:-/tmp}/t3-web-check.XXXXXX")" && pwd -P)
git init -q -b main "$ROOT/repo"; echo start > "$ROOT/repo/note.txt"
git -C "$ROOT/repo" -c user.name=T -c user.email=t@example.com add .
git -C "$ROOT/repo" -c user.name=T -c user.email=t@example.com commit -qm first
RC=0
node "$(dirname "$0")/check.mjs" "$T3" "$PORT" "$OUT" "$CLIENT" "$HOME_DIR" "$ROOT/repo" || RC=$?
if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then echo "FAIL something still listens on port $PORT"; RC=1; else echo "ok   nothing listens on port $PORT any more"; fi
if [ $RC -eq 0 ]; then rm -rf "${ROOT:?}"; else echo "left to look at: $ROOT"; fi
exit $RC
