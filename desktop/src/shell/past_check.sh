#!/bin/sh
# Worktree launches, changes and rewinds in the real window, against a T3 server on a fresh,
# isolated home and a throwaway Git repository. The window itself looks at the files on disk. No
# model runs: `stand_in_claude.mjs` takes the place of the `claude` program and only writes the
# files it is told to. Two parts, launch and past; each takes well under a minute, and with ports
# of their own they can run side by side.
# usage: past_check.sh APP T3_PROGRAM PORT OUT_DIR launch|past     (source tools/dev-env.sh first)
set -eu
APP=$1; T3=$2; PORT=$3; PART=$5; mkdir -p "$4"; OUT=$(cd "$4" && pwd)
case "$PART" in launch|past) ;; *) echo "the part is launch or past" >&2; exit 1;; esac
HOME_DIR=${BLOODCODE_HOME:?source tools/dev-env.sh first}-past-$PART
case "$HOME_DIR" in "$HOME/.t3"*|"$HOME/.bloodcode"*|*/.t3-past*|*/.t3/*) echo "refusing the live home" >&2; exit 1;; esac
if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then echo "port $PORT is busy" >&2; exit 1; fi
AGENT=$(cd "$(dirname "$0")" && pwd)/stand_in_claude.mjs
rm -rf "${HOME_DIR:?}"; mkdir -p "$HOME_DIR/userdata"
rm -f "${OUT:?}/${PART:?}-done"
ROOT=$(cd "$(mktemp -d "${TMPDIR:-/tmp}/t3-past-check.XXXXXX")" && pwd -P)
REPO=$ROOT/repo
g() { git -C "$REPO" -c user.name=T -c user.email=t@example.com "$@"; }
git init -q -b main "$REPO"
echo start > "$REPO/note.txt"; g add .; g commit -qm first
g checkout -q -b other-base; echo here > "$REPO/only-other.txt"; g add .; g commit -qm second; g checkout -q main
# `slow` holds the setup script, and `broken` makes a checkout fail, for as long as they are there.
printf '#!/bin/sh\n[ -e "%s/broken" ] && { echo "The disk is full, says the hook" >&2; exit 1; }\nexit 0\n' "$ROOT" > "$REPO/.git/hooks/post-checkout"
chmod +x "$REPO/.git/hooks/post-checkout"
[ "$PART" = past ] && MODE=worktree || MODE=local
cat > "$HOME_DIR/userdata/settings.json" <<J
{"defaultRuntimeMode":"approval-required","defaultThreadEnvMode":"$MODE",
 "providerInstances":{"codex":{"driver":"codex","enabled":false},"claudeAgent":{"driver":"claudeAgent","enabled":true,"config":{"binaryPath":"$AGENT"}}},
 "defaultProjectScripts":[{"id":"setup","name":"Set up","command":"echo preparing; while [ -e '$ROOT/slow' ]; do sleep 0.2; done; echo ready > setup.txt","icon":"configure","runOnWorktreeCreate":true,"async":false}]}
J
"$APP" --base-dir "$HOME_DIR" --t3 "$T3" --port "$PORT" --past-test "$OUT" --part "$PART" --project "$REPO" & P=$!
i=0; while [ $i -lt 480 ] && kill -0 $P 2>/dev/null; do sleep 0.25; i=$((i+1)); done
kill -0 $P 2>/dev/null && { echo "still running; stopping my pid $P"; kill $P; }
RC=0; wait $P || RC=$?; echo "rc=$RC"
[ -e "$OUT/$PART-done" ] || { echo "FAIL the check did not come to its end"; RC=1; }
[ "$(cat "$REPO/note.txt")" = start ] && [ -z "$(g status --porcelain | grep -v '^?? c.txt$')" ] && echo "ok   the project's own folder is as it was" || { echo "FAIL the project's own folder changed"; RC=1; }
sleep 1
if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then echo "FAIL something still listens on port $PORT"; RC=1; else echo "ok   nothing listens on port $PORT any more"; fi
if [ $RC -eq 0 ]; then rm -rf "${ROOT:?}"; else echo "left to look at: $ROOT"; fi
exit $RC
