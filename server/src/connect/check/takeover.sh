#!/bin/sh
# takeover.sh DIR RELAYSRC HOME PORT STEP...: servers take over one linked home from each other.
# STEP is NAME=BINARY. The first one signs in and links, every later one must go on with that link:
# no person signs in, the same machine, keys and public name, and the phone's old sign-in still good.
# (A server in a terminal gives its tunnel back when it stops, and the next one gets another tunnel
# under the same name with the stored sign-in.) At the end the last server's program unlinks.
# A NAME that begins with "service" runs our program as the background service, with a stand-in for
# launchctl and a made-up user. "restore=MIGRATION" puts back the copy of the database that our
# server kept before it upgraded it, "restore=backup" the copy made after the first server, both as
# docs/SWITCH.md says. LINK_BY=app: an app links the first server, not `t3 connect`. KEEP_LINK=1
# leaves the machine linked at the end.
# A NAME that begins with "desktop" is started as the desktop apps start their server (desktop.mjs), with
# the short PATH of an app opened from the Finder. "desktop+2-…" listens two ports further on, as when
# the usual one was taken. With "crash" in the name the server is killed at the end instead of
# stopped, with "appcrash" only the app: what is left of the tunnel must not disturb the next one.
# Needs setup.sh to be running. HOME must not exist.
set -eu
here="$(cd "$(dirname "$0")" && pwd)"; dir="$1"; src="$2"; home="$3"; port="$4"; shift 4
[ ! -e "$home" ] || { echo "takeover.sh: $home exists" >&2; exit 2; }
. "$dir/env.sh"; control="http://127.0.0.1:$STAND_IN_CONTROL"; base=$((STAND_IN_CONTROL - 2)); data="$home/userdata"
umask 077; mkdir -p "$home.check/bin"; user="$home.check/user"; cp "$here/launchctl" "$home.check/bin/"
if ! cmp -s "$here/phone.ts" "$src/infra/relay/stand/phone.ts"; then cp "$here/phone.ts" "$src/infra/relay/stand/"; fi
pid=""; app=""; service=""; bad=0; first_port="$port"; killed=""
t3() { "$here/run.sh" "$dir" "$home" "$@"; }
# What a service of a user who does not exist would do. Its server inherits run.sh's sandbox.
as_service() { mkdir -p "$user"; RUN_ENV="HOME=$user PATH=$home.check/bin:$(dirname "$(command -v node)"):/usr/bin:/bin:/usr/sbin:/sbin" t3 "$bin" service "$1" >>"$home.check/$name.log" 2>&1; }
phone() { (cd "$src/infra/relay" && node stand/phone.ts "$dir" "$base" "$home.check/phone.pem" user_one "$@" 2>&1); }
connectors() { curl -s -d '{}' "$control/state" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const v=JSON.parse(s),t=v.tunnels.filter(t=>t.ingress.some(i=>i.hostname===process.argv[1])).map(t=>t.id);console.log(v.connectors.filter(c=>t.includes(c.tunnelId)).map(c=>c.pid).join(" "))})' "$(printf '%s\n' "$before" | tail -1)"; }
crash() {
  killed=$(connectors)
  if [ "$1" = app ]; then # The server must see by itself that its app is gone.
    kill -9 "$app"; i=0; while kill -0 "$pid" 2>/dev/null && [ $i -lt 80 ]; do sleep 0.1; i=$((i + 1)); done
    want "server ended with its app" "$(kill -0 "$pid" 2>/dev/null && echo no || echo yes)" yes
  else kill -9 "$pid"; wait "$app" 2>/dev/null || :; fi
  app=""; pid=""
}
stop() {
  if [ -n "$app" ]; then kill "$app" 2>/dev/null || :; wait "$app" 2>/dev/null || :; app=""; pid=""; return; fi
  if [ -n "$service" ]; then bin="$service"; service=""; as_service uninstall; pid=""; fi
  [ -z "$pid" ] || { kill "$pid" 2>/dev/null || :; while kill -0 "$pid" 2>/dev/null; do sleep 0.1; done; pid=""; }
}
trap stop EXIT; trap 'exit 1' INT TERM
want() { if [ "$2" = "$3" ]; then echo "  ok    $1: $2"; else echo "  WRONG $1: $2, not $3"; bad=$((bad + 1)); fi; }
facts() { # what must never change: the machine, its keys and its public name
  cat "$data/environment-id"; for f in cloud-link-ed25519-key-pair server-signing-key; do shasum -a 256 <"$data/secrets/$f.bin"; done
  curl -s -d '{}' "$control/state" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log([...new Set(JSON.parse(s).tunnels.filter(t=>t.connections).flatMap(t=>t.ingress).filter(i=>i.service?.endsWith(":"+process.argv[1])).map(i=>i.hostname))].join()))' "$port"
}
first=1; id=""; before=""
for step in "$@"; do
  name="${step%%=*}"; bin="${step#*=}"; since=$(wc -l <"$dir/relay.jsonl"); echo "$name"
  if [ "$name" = restore ]; then
    mkdir "$data/after-switch"; mv "$data"/statev2.sqlite* "$data/after-switch/"
    if [ "$bin" = backup ]; then cp -p "$home.check/before/userdata"/statev2.sqlite* "$data/"; else cp "$data/statev2.migration-$bin.backup.sqlite" "$data/statev2.sqlite"; fi
    continue
  fi
  if [ $first = 1 ] && [ "${LINK_BY:-}" != app ]; then t3 "$bin" connect link --headless </dev/null >"$home.check/link.log" 2>&1 || { tail -5 "$home.check/link.log"; exit 1; }; fi
  if [ $first = 1 ] && [ "${LINK_BY:-}" = app ]; then # Before the start, while the database is nobody's.
    token=$(t3 "$bin" auth session issue --token-only --scope relay:configure --scope relay:write --scope relay:read 2>>"$home.check/link.log") || { cat "$home.check/link.log"; exit 1; }
  fi
  port="$first_port"; case "$name" in desktop+[1-9]*) port="${name#desktop+}"; port=$((first_port + ${port%%-*})) ;; esac
  case "$name" in
    desktop*)
      cloud=$(sed -n 's/.*T3CODE_CLOUDFLARED_PATH=\([^ ]*\).*/\1/p' "$dir/env.sh")
# One program from the start, as the real one: the servers know it again by its command line.
      { echo "#!$(command -v node)"; tail -n +2 "$cloud"; } >"$home.check/bin/cloudflared"; chmod +x "$home.check/bin/cloudflared"
      mkdir -p "$home"; : >"$home.check/$name.log"
      RUN_ENV="PATH=/usr/bin:/bin:/usr/sbin:/sbin T3CODE_CLOUDFLARED_PATH=$home.check/bin/cloudflared" node "$here/desktop.mjs" "$port" "$home" "$here/run.sh" "$dir" "$home" "$bin" </dev/null >"$home.check/$name.log" 2>&1 & app=$!
      until pid=$(sed -n 's/^desktop: server pid //p' "$home.check/$name.log") && [ -n "$pid" ]; do sleep 0.05; done ;;
    service*)
      printf 'T3CODE_PORT=%s\nT3CODE_HOST=127.0.0.1\nBLOODCODE_PORT=%s\nBLOODCODE_HOST=127.0.0.1\n' "$port" "$port" >"$home/service.env"; service="$bin"
      as_service install || { tail -3 "$home.check/$name.log"; service=""; exit 1; }
      pid=$(cat "$user/launchd/pid") ;;
    *) "$here/run.sh" "$dir" "$home" "$bin" serve --host 127.0.0.1 --port "$port" --no-browser </dev/null >"$home.check/$name.log" 2>&1 & pid=$! ;;
  esac
  if [ $first = 1 ] && [ "${LINK_BY:-}" = app ]; then
    until curl -s -m 1 -o /dev/null "http://127.0.0.1:$port/.well-known/t3/environment"; do kill -0 "$pid" || exit 1; sleep 0.25; done
    phone "link:$port:$token" >"$home.check/link.log" || { cat "$home.check/link.log"; exit 1; }
  fi
  id=""; up=no; i=0
  while [ $i -lt 120 ]; do
    kill -0 "$pid" 2>/dev/null || { echo "  stopped by itself: $(grep -v '^ *at ' "$home.check/$name.log" | tail -2 | cut -c1-300)"; pid=""; break; }
    id=$(cat "$data/environment-id" 2>/dev/null || :)
    if [ -n "$id" ] && PHONE_MACHINE="$id" phone status | grep -q '"status":"online"'; then up=yes; break; fi
    sleep 0.5; i=$((i + 1))
  done
  want "reachable through the relay" $up yes
  [ $up = yes ] || { stop; continue; }
  export PHONE_MACHINE="$id"
  if [ $first = 1 ]; then
    export PHONE_SAVE="$home.check/phone.json"; phone register connect exchange socket "rpc:projects.mutate:{\"type\":\"project.create\",\"commandId\":\"p\",\"projectId\":\"p\",\"title\":\"Kept\",\"workspaceRoot\":\"$home.check\"}" >"$home.check/phone.log"
    unset PHONE_SAVE; before=$(facts)
  else
    want "phone goes on with its first sign-in" "$(export PHONE_RESUME="$home.check/phone.json"; phone session socket | tee "$home.check/$name-phone.log" | grep -c '"authenticated":true\|^socket: "open"')" 2
    want "phone connects anew" "$(phone connect exchange socket | grep -c '^socket: "open"')" 1
    want "same machine, keys and public name" "$([ "$(facts)" = "$before" ] && echo yes || echo no)" yes
    want "times a person had to sign in" "$(tail -n +$((since + 1)) "$dir/relay.jsonl" | grep -c 'device_authorization\|"path":"/oauth/authorize')" 0
  fi
  want "project from the first server" "$(sqlite3 "file:$data/statev2.sqlite?mode=ro" "select count(*) from projection_projects where title='Kept'")" 1
  if [ -n "$killed" ]; then want "tunnel programs of the crashed server still there" "$(for p in $killed; do kill -0 "$p" 2>/dev/null && echo "$p"; done)" ""; killed=""; fi
  want "tunnel programs for this machine" "$(connectors | wc -w | tr -d ' ')" 1
  echo "        database $(sqlite3 "file:$data/statev2.sqlite?mode=ro" 'select max(migration_id) from effect_sql_migrations'), stopping"
  last_app="$app"; case "$name" in *appcrash*) crash app ;; *crash*) crash server ;; *) stop ;; esac
  [ -z "$last_app" ] || sed -nE 's/^desktop: (answers|KILLED|server ended)/        \1/p' "$home.check/$name.log"
  [ $first = 0 ] || { mkdir "$home.check/before"; cp -Rp "$data" "$home.check/before/"; }; first=0; last="$bin"
done
[ -z "${KEEP_LINK:-}" ] || { [ $bad = 0 ]; exit; }
if [ "${LINK_BY:-}" = app ]; then phone unlink >"$home.check/unlink.log"; else t3 "$last" connect unlink </dev/null >"$home.check/unlink.log" 2>&1 || :; fi
want "machines the relay still knows under this id" "$(phone list | grep -c "\"$PHONE_MACHINE\"")" 0
[ $bad = 0 ] && echo "all as wanted" || { echo "$bad wrong"; exit 1; }
