#!/bin/bash
# Builds the Android app from a clean checkout: the app in Blood, the window in Java. No Gradle and
# no downloads.
#   build.sh [--relay https://NAME]             out/mobile/Bloodcode-test.apk, for an emulator
#   build.sh --release --relay https://NAME     out/mobile/Bloodcode.apk, to give away
# A release is signed with the key that key.sh made once. Android takes an update only when it is
# signed with the key of the app that is there. The two kinds have different package names, so a
# test never meets the real one. The relay's address goes into the app and into nothing else here.
set -euo pipefail
umask 022
RELEASE= RELAY=
while [ $# -gt 0 ]; do
    case "$1" in
        --release) RELEASE=1; shift ;;
        --relay) RELAY="${2:?an address follows --relay}"; shift 2 ;;
        *) echo "usage: build.sh [--release] [--relay https://NAME]" >&2; exit 2 ;;
    esac
done
if [ -n "$RELAY" ]; then
    RELAY=$(python3 -I - "$RELAY" <<'PY_ORIGIN'
import re, sys
label = r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"
match = re.fullmatch(r"https://(" + label + r"(?:\." + label + r")*)(?::([1-9][0-9]{0,4}))?", sys.argv[1])
if not match or len(match[1]) > 253 or int(match[2] or 443) > 65535:
    sys.exit("Use an HTTPS relay name with an optional port and no path.")
print("https://" + match[1] + (":" + match[2] if match[2] and match[2] != "443" else ""))
PY_ORIGIN
)
elif [ -n "$RELEASE" ]; then
    echo "A release needs --relay https://NAME." >&2; exit 2
fi
cd "$(dirname "$0")/../.."
. mobile/android/env.sh
bloodcode_java_home
bloodcode_android_home
export ANDROID_NDK_HOME="${ANDROID_NDK_HOME:-${ANDROID_NDK_ROOT:-$ANDROID_HOME/ndk/29.0.14206865}}"
TOOLS="${ANDROID_BUILD_TOOLS:-$ANDROID_HOME/build-tools/36.0.0}"
JAR="$ANDROID_HOME/platforms/android-36/android.jar"
SRC=mobile/android OUT=out/mobile/android
VERSION=0.2.0
# A source archive has no Git history. Distributors can supply an increasing code.
CODE="${BLOODCODE_VERSION_CODE:-$(git rev-list --count HEAD 2>/dev/null || echo 1)}"
[[ "$CODE" =~ ^[1-9][0-9]{0,9}$ ]] && [ "$CODE" -le 2100000000 ] || { echo "Invalid Android version code." >&2; exit 2; }
if [ -n "$RELEASE" ]; then
    KEYS="${BLOODCODE_KEYS:-$HOME/.config/bloodcode-signing}" APK=out/mobile/Bloodcode.apk ID=dev.bloodcode.phone
    KEY="$KEYS/android.p12" PASS="file:$KEYS/android.password"
    [ -f "$KEY" ] || { echo "There is no signing key at $KEY. Copy the one you have there, or make the first with mobile/android/key.sh" >&2; exit 1; }
else
    APK=out/mobile/Bloodcode-test.apk ID=dev.bloodcode.phone.test KEY=out/mobile/test.p12 PASS=pass:test-only
fi
mkdir -p "$OUT/lib/arm64-v8a" "$OUT/classes"

blood build mobile --emit cdylib --target android-arm64 -o "$OUT/lib/arm64-v8a/libt3mobile.so" --db "${BLOOD_DB:-.blood/android}"
"$ANDROID_NDK_HOME"/toolchains/llvm/prebuilt/*/bin/llvm-nm -D --defined-only "$OUT/lib/arm64-v8a/libt3mobile.so" | grep -q " T JNI_OnLoad$" || { echo "the library does not export JNI_OnLoad" >&2; exit 1; }
"$ANDROID_NDK_HOME"/toolchains/llvm/prebuilt/*/bin/llvm-strip --strip-debug "$OUT/lib/arm64-v8a/libt3mobile.so"

rm -rf "$OUT/more" "$OUT/gen" && mkdir -p "$OUT/more/values" "$OUT/gen"
sed "s/dev\\.bloodcode\\.phone\\.photos/$ID.photos/g" "$SRC/AndroidManifest.xml" >"$OUT/AndroidManifest.xml"
printf '<resources><string name="relay" translatable="false">%s</string><string name="app" translatable="false">Bloodcode%s</string></resources>\n' "$RELAY" "$([ -n "$RELEASE" ] || echo ' test')" > "$OUT/more/values/build.xml"
"$TOOLS/aapt2" compile --dir $SRC/res -o "$OUT/res.zip"
"$TOOLS/aapt2" compile --dir "$OUT/more" -o "$OUT/more.zip"
"$TOOLS/aapt2" link -o "$OUT/base.apk" -I "$JAR" --manifest "$OUT/AndroidManifest.xml" --java "$OUT/gen" --custom-package dev.bloodcode.phone -A $SRC/assets \
    --min-sdk-version 28 --target-sdk-version 36 --version-code "$CODE" --version-name "$VERSION" --rename-manifest-package $ID $([ -n "$RELEASE" ] || echo --debug-mode) "$OUT/res.zip" "$OUT/more.zip"
rm -rf "$OUT/classes" && mkdir "$OUT/classes"
"$JAVA_HOME/bin/javac" -nowarn -Xlint:-options --release 17 -cp "$JAR" -d "$OUT/classes" $SRC/java/dev/bloodcode/phone/*.java "$OUT/gen/dev/bloodcode/phone/R.java"
"$TOOLS/d8" --release --min-api 28 --lib "$JAR" --output "$OUT" $(find "$OUT/classes" -name '*.class')
(cd "$OUT" && "$JAVA_HOME/bin/jar" uf0 base.apk classes.dex lib/arm64-v8a/libt3mobile.so)
"$TOOLS/zipalign" -f -P 16 4 "$OUT/base.apk" "$OUT/aligned.apk"

[ -n "$RELEASE" ] || [ -f "$KEY" ] || "$JAVA_HOME/bin/keytool" -genkeypair -keystore "$KEY" -storetype PKCS12 -storepass test-only -alias bloodcode \
    -keyalg EC -groupname secp256r1 -validity 10000 -dname "CN=Bloodcode test" 2>/dev/null
"$TOOLS/apksigner" sign --ks "$KEY" --ks-pass "$PASS" --v4-signing-enabled false --out "$APK" "$OUT/aligned.apk"
"$TOOLS/apksigner" verify --min-sdk-version 28 "$APK" && echo "ok: $APK, version $VERSION ($CODE), $ID"
