#!/bin/bash
# Builds out/mobile/bloodcode.apk from a clean checkout: the app in Blood, the window in Java.
# No Gradle and no downloads. Override the variables for another machine.
set -euo pipefail
cd "$(dirname "$0")/../.."
export ANDROID_HOME="${ANDROID_HOME:-/Volumes/SSD/mac-offload/Library/Android/sdk}"
export ANDROID_NDK_HOME="${ANDROID_NDK_HOME:-$ANDROID_HOME/ndk/29.0.14206865}"
export JAVA_HOME="${JAVA_HOME:-/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home}"
TOOLS="${ANDROID_BUILD_TOOLS:-$ANDROID_HOME/build-tools/36.0.0}"
JAR="$ANDROID_HOME/platforms/android-36/android.jar"
SRC=mobile/android OUT=out/mobile/android APK=out/mobile/bloodcode.apk
mkdir -p "$OUT/lib/arm64-v8a" "$OUT/classes"

blood build mobile --emit cdylib --target android-arm64 -o "$OUT/lib/arm64-v8a/libt3mobile.so" --db .blood/android
"$ANDROID_NDK_HOME"/toolchains/llvm/prebuilt/*/bin/llvm-nm -D --defined-only "$OUT/lib/arm64-v8a/libt3mobile.so" | grep -q " T JNI_OnLoad$" || { echo "the library does not export JNI_OnLoad" >&2; exit 1; }
"$ANDROID_NDK_HOME"/toolchains/llvm/prebuilt/*/bin/llvm-strip --strip-debug "$OUT/lib/arm64-v8a/libt3mobile.so"

"$TOOLS/aapt2" compile --dir $SRC/res -o "$OUT/res.zip"
"$TOOLS/aapt2" link -o "$OUT/base.apk" -I "$JAR" --manifest $SRC/AndroidManifest.xml -A $SRC/assets \
    --min-sdk-version 28 --target-sdk-version 36 --version-code 1 --version-name 0.1 --java "$OUT/gen" "$OUT/res.zip"
rm -rf "$OUT/classes" && mkdir "$OUT/classes"
"$JAVA_HOME/bin/javac" -nowarn -Xlint:-options --release 17 -cp "$JAR" -d "$OUT/classes" $SRC/java/dev/bloodcode/phone/*.java
"$TOOLS/d8" --release --min-api 28 --lib "$JAR" --output "$OUT" $(find "$OUT/classes" -name '*.class')
(cd "$OUT" && "$JAVA_HOME/bin/jar" uf0 base.apk classes.dex lib/arm64-v8a/libt3mobile.so)
"$TOOLS/zipalign" -f -P 16 4 "$OUT/base.apk" "$OUT/aligned.apk"

# A key for this machine only. A phone that already has the app wants the same key for updates.
KEY="${ANDROID_KEYSTORE:-out/mobile/debug.keystore}"
[ -f "$KEY" ] || "$JAVA_HOME/bin/keytool" -genkeypair -keystore "$KEY" -storepass android -keypass android -alias bloodcode \
    -keyalg RSA -keysize 2048 -validity 10000 -dname "CN=bloodcode debug" 2>/dev/null
"$TOOLS/apksigner" sign --ks "$KEY" --ks-pass pass:android --out "$APK" "$OUT/aligned.apk"
"$TOOLS/apksigner" verify "$APK" && echo "ok: $APK"
