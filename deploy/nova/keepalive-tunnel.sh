#!/bin/sh
# Keep the arotron named tunnel alive. URL: https://arotron.studysher.eu.cc -> 127.0.0.1:8788
if pgrep -f '^/root/cloudflared tunnel --config' >/dev/null 2>&1; then exit 0; fi
exec setsid nohup /root/cloudflared tunnel --config /root/.cloudflared/arotron.yml run arotron >> /tmp/cf-arotron.log 2>&1 < /dev/null
