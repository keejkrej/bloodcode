#!/bin/sh
# Draws demo screens offscreen into out/shots, four at a time. usage: desktop/src/shell/shots.sh [NAME...]
set -eu
cd "$(dirname "$0")/../../.."
app=out/t3desktop
mkdir -p out/shots
[ $# -gt 0 ] || set -- $("$app" --states) $("$app" --states | sed 's/$/-light/')
printf '%s\n' "$@" | xargs -P 4 -I{} "$app" --headless-render "$PWD/out/shots/{}.png" --state {}
