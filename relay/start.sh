#!/bin/sh
# Starts the relay as a user without rights. Volumes belong to root when they are new, so this gives
# the data folder away first; that is all it needs root for.
set -eu
umask 077
data=${RELAY_DATA:-${RAILWAY_VOLUME_MOUNT_PATH:-}}
if [ "$(id -u)" != 0 ] || [ -z "$data" ]; then exec t3-relay serve; fi
mkdir -p "$data"
chown -R relay:relay "$data"
exec su relay -s /bin/sh -c 'exec t3-relay serve'
