#!/bin/sh
# The container needs root only to hand the dedicated mount to the relay user.
set -eu
umask 077
if [ "$(id -u)" != 0 ]; then exec t3-relay serve; fi

volume=/data
data=${RELAY_DATA:-${RAILWAY_VOLUME_MOUNT_PATH:-}}
if [ "$data" != "$volume" ] || [ ! -d "$volume" ] || [ -L "$volume" ]; then
    echo "start-relay: mount the dedicated relay volume at $volume" >&2
    exit 2
fi
# Never recurse into existing data or follow a replaced link.
chown -h relay:relay "$volume"
exec su relay -s /bin/sh -c 'exec t3-relay serve'
