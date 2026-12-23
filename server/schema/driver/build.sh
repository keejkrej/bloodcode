#!/bin/sh
# Builds the orchestration test driver. usage: build.sh WORK_DIR OUT
# Only a package's own main may open a database, so the driver is a package of a workspace made in WORK_DIR.
set -e
root=$(cd "$(dirname "$0")/../../.." && pwd)
mkdir -p "$1/driver/src"
for part in server wire sqlite; do rsync -a --delete "$root/$part" "$1/"; done
rm -rf "$1/server/schema/driver"
cp "$root"/server/schema/driver/*.blood "$1/driver/src/"
sed -E 's/, "desktop[^"]*"//g; s/(members: \[[^]]*)\]/\1, "driver"]/' "$root/workspace.blood" > "$1/workspace.blood"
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
[ -f package.lock ] || blood pkg lock >/dev/null
blood build driver -o "$2"
