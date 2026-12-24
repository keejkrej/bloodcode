#!/bin/bash
# Builds the iPhone app from a clean checkout. No downloads, no package manager.
#   build.sh simulator             out/mobile/ios/build/Release-iphonesimulator/bloodcode.app
#   build.sh device TEAM [ID]      the same for a phone, signed by Xcode for your team. ID is a
#                                  bundle id of your own, needed when dev.bloodcode.phone is taken.
set -euo pipefail
cd "$(dirname "$0")/../.."
case "${1:-simulator}" in
    simulator) SDK=iphonesimulator TARGET=ios-sim-arm64 TRIPLE=arm64-apple-ios18.0-simulator ;;
    device) SDK=iphoneos TARGET=ios-arm64 TRIPLE=arm64-apple-ios18.0; : "${2:?Give the id of your Apple developer team}" ;;
    *) echo "simulator or device" >&2; exit 2 ;;
esac
OUT=out/mobile/ios LIB="$OUT/$SDK"
mkdir -p "$LIB" "$OUT/include"
blood build mobile --emit staticlib --target $TARGET -o "$LIB/libt3mobile.a" --db "${BLOOD_DB:-.blood/$SDK}"

# The renderer comes from the UI library, at the version package.lock names.
UI=".blood/pkgs/$(python3 -I -c '
import re
lock = open("package.lock").read()
print(re.search(r"name: \"ui\"[^}]*?\b([0-9a-f]{64})\b", lock).group(1))')"
[ "$OUT/include/ui_abi.h" -nt "$UI/mac/ui_abi.h" ] || printf '#include "%s"\n' "$PWD/$UI/mac/ui_abi.h" > "$OUT/include/ui_abi.h"
if [ ! "$LIB/librenderer.a" -nt "$UI/mac/metal_mac.m" ]; then
    xcrun --sdk $SDK clang -target $TRIPLE -std=c23 -fobjc-arc -Os -w -c "$UI/mac/metal_mac.m" -o "$LIB/renderer.o"
    rm -f "$LIB/librenderer.a" && xcrun --sdk $SDK ar rcs "$LIB/librenderer.a" "$LIB/renderer.o" 2>/dev/null
fi

SIGN=(CODE_SIGN_IDENTITY=- CODE_SIGN_STYLE=Manual)
[ $SDK = iphoneos ] && SIGN=(BLOODCODE_TEAM="$2" -allowProvisioningUpdates)
[ -n "${3:-}" ] && SIGN+=(BLOODCODE_ID="$3")
xcodebuild -jobs "${BLOOD_JOBS:-1}" -project mobile/ios/bloodcode.xcodeproj -target bloodcode -configuration Release -sdk $SDK -quiet \
    SYMROOT="$PWD/$OUT/build" OBJROOT="$PWD/$OUT/objects" "${SIGN[@]}" build
echo "ok: $OUT/build/Release-$SDK/bloodcode.app"
