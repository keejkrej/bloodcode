#!/bin/bash
# Checks the phone apps against our own server on a fresh home, with a stand-in agent.
# None of the parts needs a phone, and none shows that the apps run on one.
# usage: check.sh net              the Android app's network code, on this computer
#        check.sh bridge [PICTURES] the shared app through the functions the phones call: pairs,
#                                   writes, approves, answers, stops, loses the server, rotates,
#                                   starts again and disconnects. Draws into PICTURES.
# Build first: blood build server.main -o out/t3
#              blood build t3mobile_shots.main -o out/t3mobile-shots
set -euo pipefail
cd "$(dirname "$0")/.."
PART="${1:?net or bridge}"
case "$PART" in net) PORT="${PORT:-38731}" ;; bridge) PORT="${PORT:-38732}" ;; *) echo "net or bridge" >&2; exit 2 ;; esac
. mobile/check/server.sh
if [ "$PART" = net ]; then
    start_server
    JAVA="${JAVA_HOME:-/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home}/bin"
    "$JAVA/javac" -d "$ROOT/classes" mobile/android/java/dev/bloodcode/phone/Net.java mobile/check/NetCheck.java
    "$JAVA/java" -cp "$ROOT/classes" dev.bloodcode.phone.NetCheck "http://127.0.0.1:$PORT" "$(pairing_code)"
    exit
fi
PICTURES="${2:-out/mobile/pictures}"; mkdir -p "$PICTURES"
SHOTS=out/t3mobile-shots
[ -n "$(find $SHOTS -newer mobile/src/bridge.blood 2>/dev/null)" ] || { echo "$SHOTS is missing or old" >&2; exit 1; }
# It starts and stops the server itself, and ends after 100 seconds at the latest.
T3="$T3" HOME_DIR="$HOME_DIR" PORT="$PORT" REPO="$REPO" node mobile/check/bridge.mjs "$SHOTS" "$PICTURES" </dev/null
