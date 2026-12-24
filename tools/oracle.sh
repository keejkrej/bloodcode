#!/bin/sh
# Runs the official T3 server against a fresh, isolated home. usage: oracle.sh PORT HOME_DIR
# T3_OFFICIAL names another official executable, such as `server/schema/release/follow.mjs official VERSION` prints.
set -eu
T=${T3_OFFICIAL:-/Volumes/SSD/mac-offload/.t3/runtime/versions/0.1.18-nightly.20261222.6627/t3}
case "$2" in *"/.t3"|*"/.t3/"*) echo "refusing the live home" >&2; exit 1;; esac
mkdir -p "$2"
exec env -i HOME="$HOME" PATH="$PATH" USER="$USER" SHELL=/bin/zsh TMPDIR="${TMPDIR:-/tmp}" \
  T3CODE_HOME="$2" T3CODE_TELEMETRY_ENABLED=false DO_NOT_TRACK=1 OTEL_SDK_DISABLED=true \
  "$T" serve --host 127.0.0.1 --port "$1" --base-dir "$2" --no-browser "$2"
