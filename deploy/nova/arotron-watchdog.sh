#!/bin/sh
# Aurotrone watchdog: every 30s make sure the hub and its named tunnel are alive.
while true; do
  /bin/sh /root/keepalive-hub.sh
  /bin/sh /root/keepalive-tunnel.sh
  sleep 30
done
