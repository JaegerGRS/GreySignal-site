#!/usr/bin/env bash
# Direct VPS hosting (no Cloudflare proxy, no Tailscale): allow web traffic from the public internet.
# Usage: sudo bash deploy/firewall-direct-vps.sh YOUR_HOME_IP [--mail]
set -euo pipefail
ADMIN_IP="${1:-}"
MAIL="${2:-}"
command -v ufw >/dev/null || { apt-get update -qq && apt-get install -y -qq ufw; }

ufw default deny incoming
ufw default allow outgoing
if [ -n "$ADMIN_IP" ]; then
  ufw allow from "$ADMIN_IP" to any port 22 proto tcp comment 'SSH admin IP'
else
  echo "WARNING: no SSH source IP supplied. Restrict SSH in your VPS provider firewall before continuing."
  ufw limit 22/tcp comment 'SSH rate limit'
fi
ufw allow 80/tcp comment 'HTTP for redirect and ACME'
ufw allow 443/tcp comment 'HTTPS website'
if [ "$MAIL" = "--mail" ]; then ufw allow 25/tcp comment 'inbound mail'; fi
ufw --force enable
ufw status verbose
