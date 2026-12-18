import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Where everything lives. Packaged as an .exe the project root is the folder holding the exe;
// run from source the root is the folder above server/.
const isExe = !/^node(\.exe)?$/i.test(path.basename(process.execPath));
const root = isExe ? path.dirname(process.execPath) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

const procEnv = process.env;
const dataDir = path.resolve(procEnv.DATA_DIR || path.join(root, 'data'));
const settingsFile = path.join(dataDir, 'settings.env');

function parseEnvFile(text) {
  const out = {};
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*([A-Z][A-Z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!m) continue;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    out[m[1]] = v;
  }
  return out;
}

const rand = (bytes) => crypto.randomBytes(bytes).toString('hex');

// First run of the exe: create data/settings.env with a fresh admin password and PC token.
let firstRun = false;
if (!fs.existsSync(settingsFile) && !procEnv.ADMIN_PASSWORD && !procEnv.GS_NO_SETTINGS_FILE) {
  fs.mkdirSync(dataDir, { recursive: true });
  const adminPassword = `${rand(3)}-${rand(3)}-${rand(3)}-${rand(3)}`;
  fs.writeFileSync(settingsFile, `# Grey Signal settings. Edit, save, then restart "Grey Signal Server.exe".
# Lines starting with # are ignored: remove the # to switch a setting on.

# --- Your site ---
DOMAIN=greysignal.uk
# The address you open the site at. For local testing leave it as is.
SITE_URL=http://localhost:8080
HTTP_PORT=8080
STATS_TZ=Europe/London

# --- Logins (generated for you on first run: keep them private) ---
ADMIN_PASSWORD=${adminPassword}
RIG_TOKEN=${rand(24)}

# --- Email ---
# Your own Gmail: every message that arrives is also copied here.
FORWARD_TO=
# Addresses you can send FROM. (Any @yourdomain address can RECEIVE mail.)
FROM_ADDRESS=hello@greysignal.uk
ALIASES=contact@greysignal.uk,business@greysignal.uk

# How replies are sent. Pick ONE. Cloudflare Email Service (same as the Cloudflare version):
# CF_ACCOUNT_ID=
# CF_API_TOKEN=
# ...or an SMTP relay (Brevo, Resend, Gmail app password...):
# SMTP_RELAY_URL=smtps://username:password@smtp.example.com:465
# With neither, mail is sent directly from this computer (needs port 25 open and rarely works from home).

# --- Put this PC on the internet at your domain (Cloudflare Tunnel: no port forwarding, home IP stays hidden) ---
# 1. Cloudflare Zero Trust > Networks > Tunnels > Create tunnel > copy the token.  2. Set up your public hostname to this server.
# 3. Set SITE_URL to that HTTPS hostname above, paste the token below, restart.
# TUNNEL_TOKEN=

# --- OR host straight from your home broadband (Sky etc.): the app opens the router ports, keeps your domain pointed at
# your home address and gets a free HTTPS certificate. Easiest to switch on from the app window. Use EITHER this or the tunnel.
# HOME_HOSTING=1
# DDNS_CF_TOKEN=     (Cloudflare API token with DNS edit rights: keeps the domain pointing at your changing home IP)
# HOME_MAIL=1       (also receive email on port 25 at this PC; many ISPs block this)

# --- Folders of plain web pages to show the public at https://yourdomain/s/<name>/ ---
# name|folder pairs separated by ; . Read-only; only .html .css .js and images are ever served; no listings.
# SHARE_FOLDERS=demo|C:\Users\you\Documents\demo-site;portfolio|D:\web\portfolio

# --- Network safety (the defaults are the safe ones) ---
# Only this PC can open the site. Use 0.0.0.0 ONLY on a server behind a firewall / Cloudflare.
BIND_ADDRESS=127.0.0.1
# Optional: only these addresses may open /admin (comma separated), e.g. your home IP.
# ADMIN_ALLOW_IPS=
`, { mode: 0o600 });
  firstRun = true;
}

const fileVars = fs.existsSync(settingsFile) ? parseEnvFile(fs.readFileSync(settingsFile, 'utf8')) : {};
// real environment variables win over the settings file (handy for Docker and tests)
const env = { ...fileVars, ...Object.fromEntries(Object.entries(procEnv).filter(([, v]) => v !== '')) };

const num = (v, d) => (v === undefined || v === '' ? d : Number(v));
const list = (v) => String(v || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
const domain = (env.DOMAIN || 'greysignal.uk').toLowerCase();
const siteUrl = (env.SITE_URL || `https://${domain}`).replace(/\/$/, '');
const mailHost = (env.MAIL_HOST || `mail.${domain}`).toLowerCase();
let siteHost = '';
try { siteHost = new URL(siteUrl).host.toLowerCase(); } catch { /* validated by the checks in index.js */ }
const httpPort = num(env.HTTP_PORT, 8080);

export const config = {
  root, isExe, settingsFile, firstRun,
  domain, mailHost, siteUrl, siteHost,
  httpPort,
  smtpPort: num(env.SMTP_PORT, 2525),
  // safe by default: only this computer can reach the app. A server/Docker deployment sets 0.0.0.0 on purpose.
  bindAddress: env.BIND_ADDRESS || '127.0.0.1',
  smtpBind: env.SMTP_BIND || (env.HOME_HOSTING === '1' && env.HOME_MAIL === '1' ? '0.0.0.0' : env.BIND_ADDRESS) || '127.0.0.1',
  dataDir,
  siteDir: path.resolve(env.SITE_DIR || path.join(root, 'site')),
  adminPassword: env.ADMIN_PASSWORD || '',
  forwardTo: (env.FORWARD_TO || '').trim().toLowerCase(),
  fromAddress: (env.FROM_ADDRESS || `hello@${domain}`).toLowerCase(),
  aliases: list(env.ALIASES),
  relayUrl: env.SMTP_RELAY_URL || '',
  cfAccountId: env.CF_ACCOUNT_ID || '',
  cfApiToken: env.CF_API_TOKEN || '',
  cfEmailUrl: env.CF_EMAIL_URL || '',
  trustProxy: env.TRUST_PROXY === '1' || env.HOME_HOSTING === '1',
  cloudflare: env.CLOUDFLARE === '1' || !!env.TUNNEL_TOKEN,
  // Cloudflare Tunnel: puts this PC on the internet at your domain with no open ports. Admin then works from this PC only.
  tunnelToken: (env.TUNNEL_TOKEN || '').trim(),
  localAdminOnly: env.LOCAL_ADMIN_ONLY ? env.LOCAL_ADMIN_ONLY === '1' : (!!env.TUNNEL_TOKEN || env.HOME_HOSTING === '1'),
  // Hosting straight from your home broadband (e.g. Sky): Caddy takes ports 80/443 with a free certificate and passes traffic here.
  homeHosting: env.HOME_HOSTING === '1' && !env.TUNNEL_TOKEN,
  homeMail: env.HOME_MAIL === '1',
  homeNoDomain: env.HOME_NO_DOMAIN === '1', // domain not owned yet: serve on the bare public IP address
  homeUpnp: env.HOME_UPNP !== '0', // 0 = the router already forwards the ports (or uses a DMZ), so don't touch it
  shareFolders: env.SHARE_FOLDERS || '',
  ddnsToken: (env.DDNS_CF_TOKEN || env.CF_API_TOKEN || '').trim(),
  secureCookies: env.SECURE_COOKIES ? env.SECURE_COOKIES === '1' : siteUrl.startsWith('https') && !(env.LOCAL_ADMIN_ONLY ? env.LOCAL_ADMIN_ONLY === '1' : (!!env.TUNNEL_TOKEN || env.HOME_HOSTING === '1')),
  tlsCert: env.TLS_CERT || '',
  tlsKey: env.TLS_KEY || '',
  caddyCertDir: env.CADDY_CERT_DIR || (env.HOME_HOSTING === '1' ? path.join(dataDir, 'caddy', 'caddy', 'certificates', 'acme-v02.api.letsencrypt.org-directory') : '/caddy-data/caddy/certificates/acme-v02.api.letsencrypt.org-directory'),
  devMx: env.DEV_MX_OVERRIDE || '',
  statsTz: env.STATS_TZ || 'Europe/London',
  rigToken: env.RIG_TOKEN || '',
  // Host header allow-list: requests for any other name (direct-IP scans, forged Host headers) are refused
  allowedHosts: new Set([...list(env.ALLOWED_HOSTS), domain, `www.${domain}`, mailHost, 'localhost', '127.0.0.1', '[::1]', siteHost.replace(/:\d+$/, '')].filter(Boolean)),
  adminAllowIps: list(env.ADMIN_ALLOW_IPS),
  mailDriver: (env.MAIL_DRIVER || '').toLowerCase(),
};

config.sendFrom = [config.fromAddress, ...config.aliases.filter((a) => a !== config.fromAddress)];
