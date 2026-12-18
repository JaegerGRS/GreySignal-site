#!/usr/bin/env bash
# Grey Signal: one-command setup (and update) for an Ubuntu VPS.
#
#   sudo bash deploy/setup-vps.sh                  first install or update, direct HTTPS for greysignal.uk
#   sudo bash deploy/setup-vps.sh --firewall       also lock the firewall to SSH + web (asks nothing, keeps SSH open)
#   sudo bash deploy/setup-vps.sh --cloudflare     site behind Cloudflare's proxy (orange cloud, SSL Full (strict))
#   options: --domain example.com   --ssh-from YOUR_HOME_IP (only with --firewall)
#
# Safe to run again: it keeps deploy/.env (your admin password and keys) and the appdata volume,
# rebuilds the site from the current files and restarts it.
set -euo pipefail

DOMAIN=""
CLOUDFLARE=0
FIREWALL=0
SSH_FROM=""
while [ $# -gt 0 ]; do
  case "$1" in
    --domain) DOMAIN="${2:?--domain needs a value}"; shift 2 ;;
    --cloudflare) CLOUDFLARE=1; shift ;;
    --firewall) FIREWALL=1; shift ;;
    --ssh-from) SSH_FROM="${2:?--ssh-from needs an IP}"; shift 2 ;;
    -h|--help) sed -n '2,11p' "$0"; exit 0 ;;
    *) echo "Unknown option: $1 (see --help)"; exit 2 ;;
  esac
done

[ "$(id -u)" -eq 0 ] || { echo "Please run with sudo:  sudo bash $0 $*"; exit 1; }
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEPLOY="$ROOT/deploy"
ENV_FILE="$DEPLOY/.env"
if [ ! -f "$DEPLOY/docker-compose.yml" ] || [ ! -d "$ROOT/server" ] || [ ! -d "$ROOT/site" ]; then
  echo "Run this from the unzipped Grey Signal folder (it needs deploy/, server/ and site/)."; exit 1
fi
. /etc/os-release
[ "${ID:-}" = ubuntu ] || echo "WARNING: written for Ubuntu; this is ${PRETTY_NAME:-an unknown system}."

step() { printf '\n== %s\n' "$*"; }
set_env() { # set_env KEY VALUE: replace "KEY=..." or "# KEY=..." in .env, or append it
  if grep -qE "^#? *$1=" "$ENV_FILE"; then sed -i -E "0,/^#? *$1=.*/s||$1=$2|" "$ENV_FILE"; else echo "$1=$2" >> "$ENV_FILE"; fi
}
get_env() { grep -E "^$1=" "$ENV_FILE" | tail -n1 | cut -d= -f2- || true; }

# Files copied from Windows can carry CRLF line endings, which break .env values and shell scripts.
find "$DEPLOY" -maxdepth 1 -type f \( -name '*.sh' -o -name '*.yml' -o -name 'Caddyfile*' -o -name '.env*' \) -exec sed -i 's/\r$//' {} +

step "1/5 Docker"
if command -v docker >/dev/null && docker compose version >/dev/null 2>&1; then
  echo "Docker is already installed."
else
  apt-get update -qq
  apt-get install -y -qq ca-certificates curl
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu ${UBUNTU_CODENAME:-$VERSION_CODENAME} stable" > /etc/apt/sources.list.d/docker.list
  apt-get update -qq
  apt-get install -y -qq docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
  systemctl enable --now docker
fi
docker compose version

step "2/5 Settings (deploy/.env)"
NEW_ENV=0
if [ ! -f "$ENV_FILE" ]; then
  cp "$DEPLOY/.env.example" "$ENV_FILE"
  NEW_ENV=1
  DOMAIN="${DOMAIN:-greysignal.uk}"
  set_env ADMIN_PASSWORD "$(head -c 32 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | cut -c1-24)"
fi
if [ -n "$DOMAIN" ]; then
  set_env DOMAIN "$DOMAIN"
  set_env MAIL_HOST "mail.$DOMAIN"
  set_env SITE_URL "https://$DOMAIN"
  set_env FROM_ADDRESS "hello@$DOMAIN"
  set_env ALIASES "contact@$DOMAIN,business@$DOMAIN"
fi
if [ "$CLOUDFLARE" = 1 ]; then
  set_env CLOUDFLARE 1
  set_env CADDYFILE Caddyfile.cloudflare
fi
chmod 600 "$ENV_FILE"
DOMAIN="$(get_env DOMAIN)"
[ "$(get_env CADDYFILE)" = Caddyfile.cloudflare ] && CLOUDFLARE=1
PW="$(get_env ADMIN_PASSWORD)"
[ "${#PW}" -ge 12 ] || { echo "ADMIN_PASSWORD in $ENV_FILE must be at least 12 characters."; exit 1; }
unset PW
if [ "$CLOUDFLARE" = 1 ] && [ "$DOMAIN" != greysignal.uk ]; then
  echo "NOTE: deploy/Caddyfile.cloudflare names greysignal.uk; edit it for $DOMAIN."
fi
echo "Site: https://$DOMAIN   Mode: $([ "$CLOUDFLARE" = 1 ] && echo 'Cloudflare proxy' || echo 'direct HTTPS')"

step "3/5 DNS check"
MY_IP="$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{for (i=1;i<=NF;i++) if ($i=="src") {print $(i+1); exit}}' || true)"
DNS_IP="$(getent ahostsv4 "$DOMAIN" 2>/dev/null | awk 'NR==1 {print $1}' || true)"
echo "This server: ${MY_IP:-unknown}    $DOMAIN points to: ${DNS_IP:-nothing yet}"
if [ "$CLOUDFLARE" = 0 ] && [ "${DNS_IP:-x}" != "${MY_IP:-y}" ]; then
  echo "WARNING: $DOMAIN does not point at this server's address yet. Add a DNS A record for $DOMAIN"
  echo "         (and www, mail) pointing at the VPS public IPv4, DNS only. HTTPS starts working once it does."
  echo "         (If the VPS sits behind provider NAT, the address above may be private; then ignore this.)"
fi

step "4/5 Firewall"
if [ "$FIREWALL" = 1 ]; then
  command -v ufw >/dev/null || apt-get install -y -qq ufw
  SSH_PORT="$(ss -ltnpH 2>/dev/null | awk '/"sshd"/ {n=split($4,a,":"); print a[n]; exit}' || true)"
  SSH_PORT="${SSH_PORT:-22}"
  ufw default deny incoming >/dev/null
  ufw default allow outgoing >/dev/null
  if [ -n "$SSH_FROM" ]; then ufw allow from "$SSH_FROM" to any port "$SSH_PORT" proto tcp comment 'SSH admin'
  else ufw limit "$SSH_PORT"/tcp comment 'SSH (rate limited)'; fi
  # Keep a self-hosted RustDesk server on this VPS reachable, if one is running.
  if ss -ltnuH 2>/dev/null | awk '{print $5}' | grep -qE ':2111[5-9]$'; then
    ufw allow 21115:21119/tcp comment 'RustDesk server'; ufw allow 21116/udp comment 'RustDesk server'
  fi
  ufw allow 80/tcp comment 'HTTP (certificates, redirect)'
  ufw allow 443/tcp comment 'HTTPS'
  ufw allow 443/udp comment 'HTTP/3'
  ufw --force enable
  ufw status numbered
else
  echo "Skipped (add --firewall to set it). Make sure ports 80 and 443 are open in your VPS provider's panel."
fi

step "5/5 Build and start"
cd "$DEPLOY"
docker compose up -d --build --remove-orphans
printf 'Waiting for the app'
ok=0
for _ in $(seq 1 30); do
  if docker compose exec -T app node -e "fetch('http://127.0.0.1:8080/').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))" >/dev/null 2>&1; then ok=1; break; fi
  printf '.'; sleep 2
done
echo
if [ "$ok" != 1 ]; then
  echo "The app did not start. Last log lines:"; docker compose logs --tail 40 app; exit 1
fi
echo "App is running."
if [ "$CLOUDFLARE" = 0 ]; then
  printf 'Checking HTTPS for %s' "$DOMAIN"
  code=000
  for _ in $(seq 1 20); do
    code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 --resolve "$DOMAIN:443:127.0.0.1" "https://$DOMAIN/" || true)"
    [ "$code" = 200 ] && break
    printf '.'; sleep 3
  done
  echo
  if [ "$code" = 200 ]; then echo "HTTPS works: https://$DOMAIN/"
  else
    echo "HTTPS is not ready yet (code $code). Usually DNS or ports 80/443. Caddy's last lines:"
    docker compose logs --tail 20 caddy
  fi
fi

cat <<EOF

== Done
  Website:   https://$DOMAIN/
  Admin:     https://$DOMAIN/admin
EOF
if [ "$NEW_ENV" = 1 ]; then
  echo "  Password:  a new admin password was generated. Show it with:"
  echo "               sudo grep ADMIN_PASSWORD $ENV_FILE"
fi
cat <<EOF
  Pair the gaming PC: Admin > Settings > Create one-time pairing key, then paste it into the Grey Signal app.
  Update later: copy the new files over this folder and run this script again.
  Logs:      cd $DEPLOY && sudo docker compose logs -f caddy app
EOF
