#!/bin/sh
# Keep the Aurotrone hub alive on nova. The SSH shell sets SERVER_PORT=25362 and web.js binds
# SERVER_PORT, so the hub MUST start with a clean env or it dies with EADDRINUSE.
cd /root/aurotrone || exit 1
if pgrep -f '^node start.mjs' >/dev/null 2>&1; then exit 0; fi
TOK=$(grep '^HUB_HTTP_TOKEN=' /root/aurotrone/.env | cut -d= -f2-)
exec setsid nohup env -i PATH=/usr/local/bin:/usr/bin:/bin HOME=/root NODE_ENV=production \
  HUB_HTTP_PORT=8787 HUB_HTTP_HOST=127.0.0.1 SERVER_PORT=8788 \
  HUB_HTTP_TOKEN="$TOK" OWNER_ID=owner \
  GEMINI_API_KEY="$(cat /root/keys/gemini)" OPENROUTER_API_KEY="$(cat /root/keys/openrouter)" \
  node start.mjs >> /tmp/aurotrone.log 2>&1 < /dev/null
