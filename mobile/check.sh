#!/bin/bash
# Checks the phone apps against our own server on a fresh home, with a stand-in agent.
# usage: check.sh net            the Android app's network code, on this computer; no phone needed
set -euo pipefail
cd "$(dirname "$0")/.."
PART="${1:?net}"
case "$PART" in net) PORT="${PORT:-38731}" ;; *) echo "net" >&2; exit 2 ;; esac
. mobile/check/server.sh
start_server
JAVA="${JAVA_HOME:-/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home}/bin"
"$JAVA/javac" -d "$ROOT/classes" mobile/android/java/dev/bloodcode/phone/Net.java mobile/check/NetCheck.java
"$JAVA/java" -cp "$ROOT/classes" dev.bloodcode.phone.NetCheck "http://127.0.0.1:$PORT" "$(pairing_code)"
