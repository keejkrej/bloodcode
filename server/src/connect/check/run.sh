#!/bin/sh
# run.sh DIR HOME BINARY ARGS...: runs a T3 server or command against the stand-in relay only.
# The sandbox refuses every connection that leaves this machine, launchctl, and the real T3 home.
set -eu
dir="$1"; home="$2"; bin="$3"; shift 3
. "$dir/env.sh"
case "${T3CODE_RELAY_URL:-}" in https://localhost:*) ;; *) echo "run.sh: no local relay" >&2; exit 90 ;; esac
[ "$T3CODE_CLERK_PUBLISHABLE_KEY" != "${T3CODE_CLERK_PUBLISHABLE_KEY#pk_test_}" ] || { echo "run.sh: no local sign-in" >&2; exit 90; }
live="$(cd "$HOME/.t3" 2>/dev/null && pwd -P || echo /nonexistent)"
case "$home" in "$live"|"$live"/userdata*|"$HOME"/.t3|"$HOME"/.t3/userdata*) echo "run.sh: not the real home" >&2; exit 90 ;; esac
profile="(version 1)(allow default)
(deny network-outbound)(allow network-outbound (remote ip \"localhost:*\") (remote unix-socket (path-regex #\"^/private/(tmp|var/folders)\")))
(deny process-exec (literal \"/bin/launchctl\"))(allow process-exec (literal \"/bin/ps\") (with no-sandbox))
(deny file-write* (subpath \"$HOME/Library/LaunchAgents\") (subpath \"$live/userdata\") (subpath \"$live/runtime\"))
(deny file-read* (subpath \"$live/userdata\"))${RUN_PROFILE:-}"
exec env -i HOME="$HOME" USER="${USER:-}" PATH="$PATH" SHELL=/bin/zsh TMPDIR="${TMPDIR:-/tmp}" TERM="${TERM:-dumb}" \
  BLOODCODE_TEST_CONNECT=1 T3CODE_HOME="$home" BLOODCODE_HOME="$home" T3CODE_TELEMETRY_ENABLED=false DO_NOT_TRACK=1 OTEL_SDK_DISABLED=true \
  T3CODE_RELAY_URL="$T3CODE_RELAY_URL" T3CODE_CLERK_PUBLISHABLE_KEY="$T3CODE_CLERK_PUBLISHABLE_KEY" \
  T3CODE_CLERK_JWT_TEMPLATE="$T3CODE_CLERK_JWT_TEMPLATE" T3CODE_CLERK_CLI_OAUTH_CLIENT_ID="$T3CODE_CLERK_CLI_OAUTH_CLIENT_ID" \
  T3CODE_HOSTED_APP_URL="$T3CODE_HOSTED_APP_URL" NODE_EXTRA_CA_CERTS="$NODE_EXTRA_CA_CERTS" \
  T3CODE_CLOUDFLARED_PATH="$T3CODE_CLOUDFLARED_PATH" STAND_IN_CONTROL="$STAND_IN_CONTROL" STAND_IN_ARGS="$STAND_IN_ARGS" \
  ${RUN_ENV:-} /usr/bin/sandbox-exec -p "$profile" "$bin" "$@"
