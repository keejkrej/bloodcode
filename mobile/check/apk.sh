#!/bin/bash
# Verify the most recent local Android build without opening a device or using signing keys.
set -euo pipefail
cd "$(dirname "$0")/../.."
. mobile/android/env.sh
bloodcode_java_home
bloodcode_android_home
tools="${ANDROID_BUILD_TOOLS:-$ANDROID_HOME/build-tools/36.0.0}"
ndk="${ANDROID_NDK_HOME:-${ANDROID_NDK_ROOT:-$ANDROID_HOME/ndk/29.0.14206865}}"
lint="${ANDROID_LINT:-$ANDROID_HOME/cmdline-tools/latest/bin/lint}"
apk="${1:-out/mobile/Bloodcode-test.apk}"
out="$PWD/out/mobile/android"
[[ -f "$apk" && -d "$out/classes" && -f "$out/more/values/build.xml" ]] || { echo "Run mobile/android/build.sh first." >&2; exit 1; }
[[ -x "$lint" ]] || { echo "Set ANDROID_LINT to the SDK's lint executable." >&2; exit 1; }

tmp=$(mktemp -d "${TMPDIR:-/tmp}/bloodcode-apk.XXXXXX")
trap 'rm -rf "$tmp"' EXIT
export HOME="$tmp/home" ANDROID_USER_HOME="$tmp/android"
export JAVA_TOOL_OPTIONS="${JAVA_TOOL_OPTIONS:-} -Duser.home=\"$HOME\""
unset ANDROID_SDK_HOME ANDROID_PREFS_ROOT
mkdir -p "$HOME" "$ANDROID_USER_HOME" "$tmp/project"
"$tools/apksigner" verify --min-sdk-version 28 "$apk"
"$tools/zipalign" -P 16 -c 4 "$apk"
"$tools/aapt2" dump badging "$apk" > "$tmp/badging"
"$tools/aapt2" dump xmltree "$apk" --file AndroidManifest.xml > "$tmp/manifest"
unzip -p "$apk" lib/arm64-v8a/libt3mobile.so > "$tmp/mobile.so"
"$ndk"/toolchains/llvm/prebuilt/*/bin/llvm-readelf -lWd "$tmp/mobile.so" > "$tmp/elf"
python3 -I - "$tmp" <<'PY'
from pathlib import Path
import re, sys
root = Path(sys.argv[1])
badging, manifest, elf = [(root / f).read_text() for f in ("badging", "manifest", "elf")]
match = re.search(r"package: name='(dev\.bloodcode\.phone(?:\.test)?)' versionCode='(\d+)' versionName='([\d.]+)'", badging)
assert match and "minSdkVersion:'28'" in badging and "targetSdkVersion:'36'" in badging
package, code, version = match.groups()
assert ("application-debuggable" in badging) == package.endswith(".test")
assert ":networkSecurityConfig(" not in manifest, "The packaged app must use stock Android trust."
assert set(re.findall(r"uses-permission: name='android\.permission\.(\w+)'", badging)) == {
    "INTERNET", "ACCESS_NETWORK_STATE", "POST_NOTIFICATIONS", "FOREGROUND_SERVICE", "FOREGROUND_SERVICE_REMOTE_MESSAGING"
}
for key, value in (("allowBackup", "false"), ("usesCleartextTraffic", "false"), ("scheme", '"bloodcode"'),
                   ("host", '"signin"'), ("authorities", '"' + package + '.photos"')):
    assert re.search(r":" + key + r"\([^)]+\)=" + re.escape(value), manifest), key
assert re.findall(r":exported\([^)]+\)=(true|false)", manifest) == ["true", "false", "false"]
loads = [int(line.split()[-1], 0) for line in elf.splitlines() if line.strip().startswith("LOAD ")]
assert loads and min(loads) >= 16384, loads
needed = re.findall(r"Shared library: \[(.*?)\]", elf)
assert needed and set(needed) <= {"libc.so", "libdl.so"}, needed
print("Verified", package, version, code, "and 16 KiB alignment. Native libraries", *needed)
# Give standalone lint the same SDK and version fields that aapt2 adds at link time.
xml = Path("mobile/android/AndroidManifest.xml").read_text()
xml = xml.replace('package="dev.bloodcode.phone">', f'package="dev.bloodcode.phone" android:versionCode="{code}" android:versionName="{version}">\n    <uses-sdk android:minSdkVersion="28" android:targetSdkVersion="36" />')
(root / "project/AndroidManifest.xml").write_text(xml)
PY
cp -R mobile/android/java "$tmp/project/src"
cp -R mobile/android/res "$tmp/project/res"
cp "$out/more/values/build.xml" "$tmp/project/res/values/"
"$lint" --offline --quiet --exitcode --sdk-home "$ANDROID_HOME" --jdk-home "$JAVA_HOME" --compile-sdk-version 36 \
    --sources "$tmp/project/src" --classpath "$out/classes" --resources "$tmp/project/res" "$tmp/project"
