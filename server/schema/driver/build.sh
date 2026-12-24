#!/bin/sh
# Builds the orchestration test driver. usage: build.sh WORK_DIR OUT [BLOOD_BUILD_OPTIONS…]
# Only a package's own main may open a database, so the driver is a package of a workspace made in WORK_DIR.
set -e
root=$(cd "$(dirname "$0")/../../.." && pwd)
mkdir -p "$1/driver/src"
for part in server wire sqlite; do rm -rf "${1:?}/$part"; cp -Rp "$root/$part" "$1/"; done
rm -rf "$1/server/schema/driver"
cp "$root"/server/schema/driver/*.blood "$1/driver/src/"
# The relay, which is not among these members, is what else allows `http` its TLS.
sed -E -e 's/members: \[[^]]*\]/members: ["wire", "sqlite", "server", "driver"]/' \
    -e '/via: \["http", "tls/d' \
    -e 's/^( *)grants: \[/&\
        Grant { via: ["http", "tls"], caps: [.Fs] }\
        Grant { via: ["http", "tls.io"], caps: [.Fs, .Net] }/' "$root/workspace.blood" > "$1/workspace.blood"
cat > "$1/driver/package.blood" <<'P'
Package {
    name: "orch_driver"
    src: "src"
    entry: "orch_driver.main"
    deps: [
        Dep { name: "t3", caps: [.Clock, .Env, .Fs, .Net, .Process, .Random, .Scheduler], allow_ffi: true }
        Dep { name: "wire", caps: [.Env, .Fs] }
        Dep { name: "sqlite", allow_ffi: true }
    ]
}
P
cd "$1"
out=$2
shift 2
[ -f package.lock ] || blood pkg lock >/dev/null
blood build driver -o "$out" "$@"
