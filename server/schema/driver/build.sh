#!/bin/sh
# Builds the orchestration test driver. usage: build.sh WORK_DIR OUT [BLOOD_BUILD_OPTIONS…]
# Only a package's own main may open a database, so the driver is a package of a workspace made in WORK_DIR.
set -e
root=$(cd "$(dirname "$0")/../../.." && pwd)
mkdir -p "$1/driver/src"
for part in server wire transport sqlite; do rm -rf "${1:?}/$part"; cp -Rp "$root/$part" "$1/"; done
mkdir -p "$1/vendor"; rm -rf "$1/vendor/httpd"; cp -Rp "$root/vendor/httpd" "$1/vendor/"
mkdir -p "$1/relay"
for part in shared crypto; do rm -rf "${1:?}/relay/$part"; cp -Rp "$root/relay/$part" "$1/relay/"; done
rm -rf "$1/server/schema/driver"
cp "$root"/server/schema/driver/*.blood "$1/driver/src/"
sed -E 's/members: \[[^]]*\]/members: ["vendor\/httpd", "wire", "transport", "sqlite", "relay\/shared", "relay\/crypto", "server", "driver"]/' "$root/workspace.blood" > "$1/workspace.blood"
# Keep the workspace's pinned revisions. Blood narrows the lock to the driver's dependencies.
rm -f "${1:?}/package.lock"
cp "$root/package.lock" "$1/package.lock"
cat > "$1/driver/package.blood" <<'P'
Package {
    name: "orch_driver"
    src: "src"
    entry: "orch_driver.main"
    deps: [
        Dep { name: "t3", caps: [.Clock, .Env, .Fs, .Net, .Process, .Random, .Scheduler], allow_ffi: true }
        Dep { name: "sqlite", allow_ffi: true }
    ]
}
P
cd "$1"
# The compiler binds its database to the first workspace that opened it.
export BLOOD_DB="$PWD/.blood/store-driver"
out=$2
shift 2
blood pkg lock >/dev/null
blood build driver -o "$out" "$@"
