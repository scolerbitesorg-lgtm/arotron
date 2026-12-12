# Deploy on a container host (no systemd, no cron)

These are the scripts that keep Aurotrone alive on the nova server (Debian container, PID 1 = tini).
They are copied verbatim from /root on that server.

- `keepalive-hub.sh` - starts the hub with a **clean env**. The SSH shell exports `SERVER_PORT`
  (the sandbox's ssh port) and `web.js` binds `SERVER_PORT`, so starting from an interactive shell
  crashes the hub with `EADDRINUSE`. This script sets `HUB_HTTP_PORT=8787` (channel) and
  `SERVER_PORT=8788` (panel) explicitly.
- `keepalive-tunnel.sh` - runs the named Cloudflare tunnel (ingress -> 127.0.0.1:8788).
- `aurotrone-watchdog.sh` - every 30s calls both of the above. This is the runtime supervisor:
  the host has no systemd (`systemctl is-system-running` -> offline) and no `crontab`.
- `start-nova.sh` - the host's boot script (the panel runs it on boot). It starts the watchdog only.

Copy them to /root, `chmod +x`, and start the watchdog:

    sh /root/aurotrone-watchdog.sh &
