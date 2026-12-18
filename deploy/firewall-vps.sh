#!/usr/bin/env bash
# Locks a Linux VPS down for Grey Signal: web ports only from Cloudflare, mail port open, SSH only from your address.
# Usage: sudo bash deploy/firewall-vps.sh YOUR_HOME_IP     (YOUR_HOME_IP is optional but strongly recommended)
set -euo pipefail
ADMIN_IP="${1:-}"
command -v ufw >/dev/null || { apt-get update -qq && apt-get install -y -qq ufw curl; }

ufw --force reset >/dev/null
ufw default deny incoming
ufw default allow outgoing

if [ -n "$ADMIN_IP" ]; then ufw allow from "$ADMIN_IP" to any port 22 proto tcp comment 'ssh (you)'
else echo "WARNING: no admin IP given, SSH stays open to everyone (rate limited)"; ufw limit 22/tcp; fi

ufw allow 25/tcp comment 'inbound mail'
for range in $(curl -fsS https://www.cloudflare.com/ips-v4) $(curl -fsS https://www.cloudflare.com/ips-v6); do
  ufw allow from "$range" to any port 80,443 proto tcp comment 'cloudflare'
  ufw allow from "$range" to any port 443 proto udp comment 'cloudflare'
done
ufw --force enable
ufw status verbose
