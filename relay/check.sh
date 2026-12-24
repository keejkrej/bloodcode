#!/bin/sh
# Runs the relay's checks side by side. Everything stays on this machine: a stand-in for the
# sign-in service, fresh homes, generated keys, and no real provider.
# usage: relay/check.sh [T3_RELAY [T3 [OFFICIAL_T3]]]
#   T3_RELAY     default out/t3-relay  (blood build relayd.main --dev -o out/t3-relay)
#   T3           default out/bloodcode, with its web client in out/client (web/build out/client)
#   OFFICIAL_T3  a downloaded official `t3`; without one, and without Chrome, those checks are left out
set -eu
cd "$(dirname "$0")/.."
relay=${1:-out/t3-relay} t3=${2:-out/bloodcode} official=${3:-}
for f in "$relay" "$t3"; do [ -x "$f" ] || { echo "check: there is no $f" >&2; exit 2; }; done
logs=$(mktemp -d "${TMPDIR:-/tmp}/relay-logs.XXXXXX")
trap 'rm -rf "$logs"' EXIT
names=
run() { # NAME COMMAND...
    name=$1; shift; names="$names $name"
    ( if "$@" >"$logs/$name" 2>&1; then echo ok; else echo failed; fi >"$logs/$name.end" ) &
}
run context node relay/check/context.mjs
run attacks node relay/check/attacks.mjs "$relay"
run key node relay/check/key.mjs "$relay"
run oidc node relay/check/oidc.mjs "$relay"
run shutdown node relay/check/shutdown.mjs "$relay"
run app node relay/check/app.mjs "$relay"
run feed node relay/check/feed.mjs "$relay"
run browser node relay/check/browser.mjs "$relay" "$t3"
run integrated node relay/check/integrated.mjs "$relay" "$t3"
run provision node relay/check/provision.mjs "$relay"
run service node relay/check/service.mjs "$relay"
run programs node relay/check/programs.mjs "$relay"
run crowd node relay/check/crowd.mjs "$relay"
run shared node relay/check/shared.mjs "$relay"
run path node relay/check/path.mjs "$relay" "$t3"
run homes node relay/check/homes.mjs "$relay" "$t3" $official
run chat node relay/check/chat.mjs "$relay" "$t3"
if [ -n "$official" ]; then
    run path-official env OFFICIAL=1 node relay/check/path.mjs "$relay" "$official"
    run chat-official node relay/check/chat.mjs "$relay" "$official"
    if [ -x "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" ]; then run window node relay/check/window.mjs "$relay" "$official"; fi
fi
wait
run fleet node relay/check/fleet.mjs "$relay" "$t3"
wait
# Give the large transfers a steady load while measuring delivery times.
run embedded node relay/check/chat.mjs "$relay" "$t3" --embedded
wait
run load node relay/check/load.mjs "$relay"
wait
run far node relay/check/far.mjs "$relay"
wait
bad=0
for name in $names; do
    if [ "$(cat "$logs/$name.end")" = ok ]; then echo "ok   $name ($(grep -c '^ok' "$logs/$name") checks)"; else bad=1; echo "FAIL $name"; grep -v '^ok' "$logs/$name" | sed 's/^/     /'; fi
done
cat "$logs/load" "$logs/far" | grep '^     ' || true
[ $bad = 0 ] && echo "all passed" || exit 1
