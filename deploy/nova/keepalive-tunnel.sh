#!/bin/sh
# Keep the aurotrone named tunnel alive. URL: https://aurotrone.studysher.eu.cc -> 127.0.0.1:8788
if pgrep -f '^/root/cloudflared tunnel --config' >/dev/null 2>&1; then exit 0; fi
exec setsid nohup /root/cloudflared tunnel --config /root/.cloudflared/aurotrone.yml run aurotrone >> /tmp/cf-aurotrone.log 2>&1 < /dev/null
