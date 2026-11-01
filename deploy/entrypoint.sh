#!/bin/sh
# Runs as root only long enough to give the unprivileged node user a usable, correctly-permissioned SSH dir,
# then drops privileges. The mounted key (/ssh-src) stays read-only on the host.
set -e
mkdir -p /home/node/.ssh /app/data
if [ -d /ssh-src ]; then
  cp /ssh-src/* /home/node/.ssh/ 2>/dev/null || true
  chmod 700 /home/node/.ssh
  chmod 600 /home/node/.ssh/* 2>/dev/null || true
fi
chown -R node:node /home/node/.ssh /app/data
exec su-exec node "$@"
