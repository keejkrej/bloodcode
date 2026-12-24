#!/bin/bash
# Makes the key that signs the Android app, once. It lies outside the repository and outside out/:
# whoever has it can make updates that the phone accepts, and without it an update is impossible;
# then the app has to be removed and installed anew. Keep a copy of the folder.
set -euo pipefail
umask 077
KEYS="${BLOODCODE_KEYS:-$HOME/.config/bloodcode-signing}"
JAVA_HOME="${JAVA_HOME:-/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home}"
[ ! -e "$KEYS/android.p12" ] || { echo "There is a key already: $KEYS/android.p12" >&2; exit 1; }
case "$KEYS/" in "$(cd "$(dirname "$0")/../.." && pwd -P)"/*) echo "Not in the repository." >&2; exit 1 ;; /*) ;; *) echo "Give a full path." >&2; exit 1 ;; esac
mkdir -p "$(dirname "$KEYS")"
[ -z "$(git -C "$(dirname "$KEYS")" rev-parse --show-toplevel 2>/dev/null)" ] || { echo "$KEYS lies in a git checkout." >&2; exit 1; }
mkdir -p "$KEYS" && chmod 700 "$KEYS"
openssl rand -hex 24 > "$KEYS/android.password"
"$JAVA_HOME/bin/keytool" -genkeypair -keystore "$KEYS/android.p12" -storetype PKCS12 -storepass:file "$KEYS/android.password" -alias bloodcode \
    -keyalg EC -groupname secp256r1 -sigalg SHA256withECDSA -validity 20000 -dname "CN=Bloodcode" 2>/dev/null
echo "ok: $KEYS/android.p12 and android.password. Keep a copy of both."
