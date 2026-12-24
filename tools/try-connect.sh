#!/usr/bin/env bash
# Tries this build with your real T3 Connect account, next to the T3 you use, which stays as it is.
#
#   tools/try-connect.sh              set up "Blood try", sign in, run it until you stop it
#   tools/try-connect.sh --headless   the same, signing in with a code on another device
#   tools/try-connect.sh undo         sign out, check that T3 Connect forgot it, then delete it
#
# Add --live PORT if the T3 you use is not on port 3773. Everything is kept in ~/t3-blood-try.
# A person runs this at a terminal. It refuses programs and agents. For its own test there is
# T3_TRY_RIG, the folder of the stand-in relay (server/src/connect/check/try.exp).
set -u
here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
rig="${T3_TRY_RIG:-}"; try="$HOME/t3-blood-try"; port=3790; live=3773; signin_port=34338
mode=run; headless=""
if [ -n "$rig" ]; then try="${T3_TRY_HOME:?}"; port="${T3_TRY_PORT:?}"; live="${T3_TRY_LIVE:?}"; fi
while [ $# -gt 0 ]; do
  case "$1" in
    undo) mode=undo ;;
    --headless) headless=--headless ;;
    --live) shift; live="${1:-}"; case "$live" in ''|*[!0-9]*) echo "--live needs a port number." >&2; exit 2 ;; esac ;;
    *) sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//'; exit 2 ;;
  esac
  shift
done
mark="$try/.made-by-try-connect"; bin="$try/t3"; log="$try/server.log"; child=""

say() { printf '%s\n' "$*"; }
ok() { printf '  ✓ %s\n' "$*"; }
stop_here() { printf '\n✕ %s\n' "$1" >&2; shift; for l in "$@"; do printf '  %s\n' "$l" >&2; done; exit 1; }
answer=""
ask() { printf '\n%s ' "$1"; IFS= read -r answer || { say ""; stop_here "No answer. Nothing more was done."; }; }

# ---- who runs this -------------------------------------------------------------------------------

[ -t 0 ] && [ -t 1 ] || stop_here "This needs a person at a terminal." "It signs in to a real account, so no program may run it."
[ "$(id -u)" != 0 ] || stop_here "Do not run this as root."
if [ -z "$rig" ]; then
  for name in CLAUDECODE CLAUDE_CODE_ENTRYPOINT CODEX_SANDBOX CODEX_THREAD_ID CURSOR_AGENT OPENCODE GEMINI_CLI AI_AGENT; do
    [ -z "${!name:-}" ] || stop_here "An agent seems to run this ($name is set)." "Open a terminal yourself and run it there."
  done
  p=$$; while [ "$p" -gt 1 ]; do
    case "$(basename -- "$(ps -o comm= -p "$p" 2>/dev/null)" 2>/dev/null)" in
      claude|codex|cursor-agent|opencode|gemini|t3-stand-in) stop_here "An agent seems to run this." "Open a terminal yourself and run it there." ;;
    esac
    p="$(ps -o ppid= -p "$p" 2>/dev/null | tr -d ' ')"
    [ -n "$p" ] || stop_here "Cannot see which program started this, so it does not run."
  done
fi

# ---- the program, always on its own home and with nothing of this shell's settings ---------------

if [ -n "$rig" ]; then t3=("$here/server/src/connect/check/run.sh" "$rig" "$try" "$bin")
else
  t3=(env -i HOME="$HOME" USER="${USER:-}" LOGNAME="${LOGNAME:-}" SHELL="${SHELL:-/bin/sh}" PATH="$PATH" TERM="${TERM:-dumb}"
    LANG="${LANG:-en_US.UTF-8}" TMPDIR="${TMPDIR:-/tmp}" SSH_AUTH_SOCK="${SSH_AUTH_SOCK:-}"
    T3CODE_HOME="$try" BLOODCODE_HOME="$try" T3CODE_ENVIRONMENT_MACHINE_KIND=server BLOODCODE_ENVIRONMENT_MACHINE_KIND=server T3CODE_TELEMETRY_ENABLED=false DO_NOT_TRACK=1 "$bin")
fi
t3() { "${t3[@]}" "$@"; }

# What the T3 you use answers about itself. Only asked, never changed.
live_id() { curl -s -m 5 "http://127.0.0.1:$live/.well-known/t3/environment" | sed -n 's/.*"environmentId":"\([^"]*\)".*/\1/p'; }
live_was=""
live_same() {
  [ -n "$live_was" ] || return 0
  [ "$(live_id)" = "$live_was" ] || { sleep 3; [ "$(live_id)" = "$live_was" ]; }
}
check_live() { live_same || say "  ! The T3 you use (port $live) does not answer any more. This script did not touch it, but look at it."; }

busy() { (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }

# This folder is about to be written or deleted, so it must be ours and lie where it should.
check_folder() {
  case "$try" in /*/*) ;; *) stop_here "$try is no place for this." ;; esac
  [ ! -L "$try" ] || stop_here "$try is a link to another place." "Look at it and remove it yourself."
  local real parent; parent="$(cd "$(dirname "$try")" && pwd -P)" || exit 1
  real="$parent/$(basename "$try")"
  for l in "$HOME/.t3" "$(cd "$HOME/.t3" 2>/dev/null && pwd -P)"; do
    [ -z "$l" ] || case "$real/" in "$l"/userdata/*|"$l"/runtime/*|"$l/") stop_here "$try is inside the T3 you use." ;; esac
  done
  if [ -e "$try" ] && [ ! -f "$mark" ]; then stop_here "$try exists, but this script did not make it." "Look at it and move it away yourself."; fi
}

stage() { sed -n 's/^stage //p' "$mark" 2>/dev/null; }
set_stage() { printf 'Made by tools/try-connect.sh. Remove it with: tools/try-connect.sh undo\nstage %s\n' "$1" >"$mark"; }

# Processes whose program lies in the folder: the trial's server and its cloudflared, nothing else.
ours() { ps -axo pid=,command= | awk -v a="$try/" '{ pid = $1; sub(/^ *[0-9]+ +/, ""); if (index($0, a) == 1) print pid }'; }
stop_ours() {
  local pids i; pids="$(ours)"; [ -n "$pids" ] || return 0
  say "Stopping the trial's server…"; kill $pids 2>/dev/null
  for i in $(seq 1 60); do [ -n "$(ours)" ] || return 0; sleep 0.25; done
  stop_here "Some of it still runs: $(ours | tr '\n' ' ')" "Stop these processes, then run this again."
}

# ---- undo ----------------------------------------------------------------------------------------

# 0: T3 Connect says that it does not know this machine. The first request removes it, the second asks again.
forgotten() {
  local first second
  first="$(t3 connect unlink </dev/null 2>&1)"; second="$(t3 connect unlink </dev/null 2>&1)"
  printf '%s\n%s\n' "$first" "$second" >>"$try/undo.log"
  case "$second" in *"T3 Connect has no record of this machine."*) return 0 ;; esac
  return 1
}

undo() {
  check_folder
  if [ ! -e "$try" ]; then say "Nothing to undo: there is no $try."; return 0; fi
  live_was="$(live_id)"
  say "This removes \"Blood try\" from your T3 account and then deletes $try."
  local d work=""
  for d in worktrees projects scratch playground; do
    if [ -d "$try/$d" ] && [ -n "$(find "$try/$d" -mindepth 1 -not -path '*/.git' -not -path '*/.git/*' -print -quit)" ]; then work="$work $d"; fi
  done
  if [ -n "$work" ]; then
    say "Files made during the trial are in:"; for d in $work; do say "  $try/$d"; done
    ask "They are deleted too. Type \"delete\" to go on:"; [ "$answer" = delete ] || stop_here "Nothing was changed."
  else
    ask "Type \"yes\" to go on:"; [ "$answer" = yes ] || stop_here "Nothing was changed."
  fi
  case "$(stage)" in
    linked)
      # The server is still asked to end its tunnel, so it is stopped after this.
      if forgotten; then ok "T3 Connect says that it does not know this machine any more"
      else
        stop_ours
        say "T3 Connect could not be told, probably because the sign-in is gone. Sign in once more to remove it."
        if t3 connect login $headless && forgotten; then ok "T3 Connect says that it does not know this machine any more"
        else
          say ""; say "✕ T3 Connect still did not confirm it. Details: $try/undo.log"
          say "  Run this again later. Or open T3 Connect in the settings of your T3 app and remove \"Blood try\" there."
          ask "Type \"removed\" once it is gone from that list, or press Enter to keep the folder:"
          [ "$answer" = removed ] || stop_here "The folder stays, so that you can run undo again."
        fi
      fi ;;
    *) ok "It never got as far as linking, so T3 Connect does not know it" ;;
  esac
  stop_ours
  if [ -x "$bin" ]; then t3 connect logout </dev/null >>"$try/undo.log" 2>&1; ok "Signed out here"; fi
  [ -z "$(ours)" ] || stop_here "The trial's server started again. Run undo again."
  check_folder; rm -rf -- "$try" || stop_here "$try could not be deleted completely."
  ok "Deleted $try"
  check_live; [ -z "$live_was" ] || ! live_same || ok "The T3 you use still answers on port $live"
}

if [ $mode = undo ]; then undo; exit $?; fi

# ---- the trial -----------------------------------------------------------------------------------

say "This tries bloodcode, an unofficial server for T3 Code, with your real T3 Connect account."
say ""
say "  It makes      a new folder $try and a new machine \"Blood try\" in your account."
say "  It leaves     the T3 you use as it is: another folder, port, sign-in and tunnel."
say "  You should    know that it reaches T3 Connect through this computer's curl, but signs and checks"
say "                signatures with the Blood language's own code, which is new and which nobody audited."
say "                What that means is at the top of docs/status/connect.md."
say "  To end it     tools/try-connect.sh undo"
say ""
say "It needs one more place in your account than your machines use, for as long as it runs: with four machines,"
say "a fifth. In the T3 desktop or web app, Settings > Environments says \"4 of 10 tunnels in use\" or the like. A free"
say "account has 3. Machines that are off now need theirs again later, so count them too. If the trial took the last"
say "place, a machine of yours that restarts could not come back until the trial ends."
say "Look too whether your phone reaches the machine you use, so that you can compare afterwards."
ask "Type \"yes\" to begin:"; [ "$answer" = yes ] || stop_here "Nothing was changed."

say ""; say "1. Checks"
check_folder
if [ -e "$try" ]; then
  ok "Going on with the trial of before in $try"
  [ -z "$(ours)" ] || stop_here "The trial's server still runs, perhaps in another terminal." "Stop it there, or run: tools/try-connect.sh undo"
else ok "$try is free"; fi
for tool in curl ps awk git; do command -v "$tool" >/dev/null || stop_here "$tool is missing."; done
[ "$port" != "$live" ] || stop_here "Port $port is the one of the T3 you use."
if busy "$port"; then stop_here "Port $port is taken by another program." "Close it and run this again."; fi
ok "Port $port is free"
live_was="$(live_id)"
if [ -n "$live_was" ]; then ok "The T3 you use answers on port $live. It is asked again after each step"
else
  say "  ! No T3 answers on port $live, so this cannot watch the one you use."
  ask "Type \"yes\" to go on without that, or run this again with --live PORT:"; [ "$answer" = yes ] || stop_here "Nothing was changed."
fi

say ""; say "2. The program"
umask 077
rm -f "$try/userdata/logs/relay-client.ndjson" # What it said last time must not count now.
[ -e "$try" ] || { mkdir "$try" && set_stage new && mkdir "$try/userdata"; } || stop_here "Cannot make $try."
[ -f "$try/userdata/settings.json" ] || echo '{"environmentName":"Blood try"}' >"$try/userdata/settings.json"
if [ -x "$bin" ]; then ok "Already built"
elif [ -n "$rig" ]; then cp "${T3_TRY_T3:?}" "$bin"; ok "Copied"
else
  blood="$HOME/.blood/bin/blood"; [ -x "$blood" ] || stop_here "The Blood compiler is not in ~/.blood." "Version 0.0.20 is needed: https://github.com/anomalyco/blood/releases"
  # Without the command line tools macOS answers `clang` with a window that offers them.
  if [ "$(uname)" = Darwin ]; then xcode-select -p >/dev/null 2>&1 || stop_here "Apple's command line tools are missing." "Install them with: xcode-select --install"
  else command -v clang >/dev/null || stop_here "clang is missing. Blood needs version 16 or newer."; fi
  say "  Building it from $here ($(git -C "$here" log -1 --format=%h)). This takes one to three minutes."
  (cd "$here" && "$blood" pkg fetch && "$blood" build server -o "$bin.new") >"$try/build.log" 2>&1 || { tail -5 "$try/build.log"; stop_here "It could not be built."; }
  mv "$bin.new" "$bin"; ok "Built"
fi
t3 --version </dev/null >/dev/null 2>&1 || stop_here "The program does not start."
check_live

say ""; say "3. Sign-in"
signed_in() { case "$(t3 connect status --json </dev/null 2>/dev/null | tr -d ' \n')" in *'"desired":true,"authenticated":true'*) return 0 ;; esac; return 1; }
if signed_in; then ok "Signed in before"
else
  if [ -z "$headless" ] && busy "$signin_port"; then stop_here "Port $signin_port, where the browser comes back to, is taken." "Finish the other sign-in, or run this with --headless."; fi
  say "  It asks to download cloudflared, the program that makes the tunnel, unless this computer has it."
  say "  Then it asks you to sign in. Ctrl+C stops it, and your account has no new machine by then."; say ""
  trap : INT; t3 connect link $headless; trap - INT
  signed_in || stop_here "The sign-in did not work." "Run this again to retry, or remove what was made here: tools/try-connect.sh undo" \
    "If T3 Connect refuses this program as unofficial, stop here and report it."
  [ "$(stage)" = linked ] || set_stage signed-in
  ok "Signed in"
fi
check_live

say ""; say "4. The server"
finish() {
  trap : INT TERM HUP
  if [ -n "$child" ] && kill -0 "$child" 2>/dev/null; then say ""; say "Stopping the server…"; kill -TERM "$child" 2>/dev/null; wait "$child" 2>/dev/null; fi
  child=""
}
ended() {
  finish; stop_ours; check_live
  say ""; say "\"Blood try\" is stopped. It is still in your account, shown as offline, and takes no place there now."
  say "  Start it again:   tools/try-connect.sh"
  say "  Remove it:        tools/try-connect.sh undo"
}
trap 'ended; exit 130' INT TERM; trap 'finish; exit 129' HUP; trap finish EXIT
set_stage linked   # From here on T3 Connect may know it.
(cd "$try" && exec "${t3[@]}" serve --host 127.0.0.1 --port "$port" --no-browser) </dev/null >"$log" 2>&1 &
child=$!; say "  Waiting until T3 Connect reaches it. This can take three minutes."
reached=no; look=""
for _ in $(seq 1 60); do
  kill -0 "$child" 2>/dev/null || { child=""; tail -5 "$log" | cut -c1-300; stop_here "The server stopped by itself. More is in $log" "Remove the trial with: tools/try-connect.sh undo"; }
  # Not left running: it would take the place of a machine of yours that restarts.
  if grep -q 'tunnel limit reached' "$try/userdata/logs/relay-client.ndjson" 2>/dev/null; then
    finish; stop_ours; check_live
    stop_here "Your account has no place left for another machine, so nothing was added to it." "Your other machines keep theirs. Remove what was made here: tools/try-connect.sh undo"
  fi
  look="$(t3 connect status --json </dev/null 2>/dev/null)"
  case "$look" in *'"status": "reachable"'*) reached=yes; break ;; esac
  # The stand-in relay's names are in no DNS, so there this is as far as it gets.
  [ -z "$rig" ] || case "$look" in *'"cause": "dns_failed"'*) reached=yes; break ;; esac
  sleep 3
done
if [ $reached = yes ]; then ok "T3 Connect reaches it"
else
  say ""; t3 connect status </dev/null
  sed -n 's/.*"cause":"\([^"]*\)".*"level":"WARN".*/  It said: \1/p' "$try/userdata/logs/relay-client.ndjson" 2>/dev/null | tail -2
  say "  ! T3 Connect does not reach it yet. The server runs on and keeps trying."
fi
if [ ! -d "$try/playground" ]; then
  if mkdir "$try/playground" && git -C "$try/playground" init -q && t3 project add "$try/playground" --title Playground </dev/null >>"$try/project.log" 2>&1; then ok "Made an empty project, \"Playground\""
  else rm -rf "$try/playground"; say "  ! The empty project \"Playground\" could not be made. The rest works without it."; fi
fi
check_live
say ""; say "5. Your turn"
say "  Open T3 on your phone or in the desktop app. \"Blood try\" is among your machines."
say "  Look too whether your phone still reaches the machine you use. If not, press q here."
say "  Its project \"Playground\" is an empty folder. Agents there are real: they use this computer's accounts."

while :; do
  ask "s = how it stands, n = notifications on, m = off, q = stop:"
  kill -0 "$child" 2>/dev/null || { child=""; say "The server stopped by itself. Its last words:"; tail -5 "$log" | cut -c1-300; ended; exit 1; }
  case "$answer" in
    s) t3 connect status </dev/null; if [ -n "$live_was" ] && live_same; then ok "The T3 you use answers on port $live"; fi; check_live ;;
    n) t3 connect publish </dev/null ;;
    m) t3 connect publish --disable </dev/null ;;
    q) ended; exit 0 ;;
  esac
done
