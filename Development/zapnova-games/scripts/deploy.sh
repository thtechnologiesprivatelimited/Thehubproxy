#!/usr/bin/env bash
# Build + deploy the Zapnova Games site to netsphere-prod (same box as ByteBox).
#
# The site is a Next.js STATIC EXPORT (output: "export"), served directly by the
# host Caddy (systemd) from /srv/zapnovagame/site. No container, no Node runtime.
#
# Caddy vhost: /etc/caddy/sites/zapnovagame.caddy  ->  zapnova.netsphereglobal.com
# Go live: add a proxied Cloudflare DNS record for the hostname -> 91.99.100.173
#          (SSL/TLS mode = Full). Add the real domain to the site address line too.
#
# Usage:  bash scripts/deploy.sh
set -euo pipefail

HOST="root@91.99.100.173"
DEST="/srv/zapnovagame/site"

echo "▸ Building static export…"
npm run build

echo "▸ Uploading to ${HOST}:${DEST} …"
ssh "$HOST" "mkdir -p ${DEST}"
rsync -az --delete out/ "${HOST}:${DEST}/"

echo "✓ Deployed. Caddy serves the new files immediately (no reload needed)."
echo "  Staging: https://zapnova.netsphereglobal.com  (point Cloudflare DNS -> 91.99.100.173)"
