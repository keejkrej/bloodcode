#!/bin/bash
# Checks the phone apps against our own server on a fresh home, with a stand-in agent.
# None of the parts needs a phone, and none shows that the apps run on one.
# usage: check.sh net              Android network code on the JVM against a signed local provider,
#                                   relay, connectors and four servers, all over test TLS
#        check.sh bridge [PICTURES] the shared app through the functions the phones call: signs in,
#                                   writes, approves, answers, stops, loses the server, rotates,
#                                   starts again and signs out. Draws into PICTURES.
#        check.sh apk [PATH]       latest local Android build, native libraries and offline lint
# Build first: blood build server -o out/t3
#              blood build relayd.main -o out/t3-relay
#              blood build t3mobile_shots.main -o out/t3mobile-shots
set -euo pipefail
cd "$(dirname "$0")/.."
PART="${1:?net, bridge or apk}"
case "$PART" in
    apk) exec mobile/check/apk.sh "${2:-out/mobile/Bloodcode-test.apk}" ;;
    net) PORT="${PORT:-38731}" ;;
    bridge) PORT="${PORT:-38732}" ;;
    *) echo "net, bridge or apk" >&2; exit 2 ;;
esac
if [ "$PART" = net ]; then
    . mobile/android/env.sh
    bloodcode_java_home
    bloodcode_android_home
fi
. mobile/check/server.sh
if [ "$PART" = net ]; then
    JAVA="$JAVA_HOME/bin"
    SDK="$ANDROID_HOME"
    GSON=$(find "$SDK/cmdline-tools" -type f -name 'gson-[0-9]*.jar' | sort | tail -1)
    [ -n "$GSON" ] || { echo "missing the Android SDK's Gson (JVM check only)" >&2; exit 1; }
    SRC=mobile/android/java/dev/bloodcode/phone
    "$JAVA/javac" --release 17 -Xlint:all -cp "$GSON" -d "$ROOT/classes" "$SRC"/{Net,Login,Proof,Directory,Feed,Relay,NoticeQueue,Logout}.java mobile/check/NetCheck.java
    T3="$T3" HOME_DIR="$HOME_DIR" REPO="$REPO" JAVA="$JAVA" CLASSES="$ROOT/classes:$GSON" node mobile/check/android.mjs </dev/null
    exit
fi
PICTURES="${2:-out/mobile/pictures}"; mkdir -p "$PICTURES"
SHOTS=out/t3mobile-shots
[ -n "$(find $SHOTS -newer mobile/src/bridge.blood 2>/dev/null)" ] || { echo "$SHOTS is missing or old" >&2; exit 1; }
# It starts and stops the server itself, and ends after 100 seconds at the latest.
T3="$T3" HOME_DIR="$HOME_DIR" PORT="$PORT" REPO="$REPO" node mobile/check/bridge.mjs "$SHOTS" "$PICTURES" </dev/null
