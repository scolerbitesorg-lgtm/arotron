#!/bin/sh
# This server now runs AUROTRONE. The old nova app, its Hermes gateway and the agy bridge are retired
# (their code was backed up to the private repo tobavuvel356/altare-server2-backup and deleted 12 Dec).
# Aurotrone watchdog keeps the hub (127.0.0.1:8788) and the named tunnel (aurotrone.studysher.eu.cc) alive.
pgrep -f aurotrone-watchdog.sh >/dev/null || setsid nohup /bin/sh /root/aurotrone-watchdog.sh >/tmp/watchdog.log 2>&1 < /dev/null &
# the older named tunnel for the agy bridge is left running; it points at a now-dead port, harmless.
pgrep -f cloudflared-keepalive >/dev/null || setsid nohup sh /root/cloudflared-keepalive.sh >/dev/null 2>&1 < /dev/null &
