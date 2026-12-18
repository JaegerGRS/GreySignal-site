// Shared HTTP helpers: security headers, responses, body reading, client address, per-address rate limiting.
import crypto from 'node:crypto';
import net from 'node:net';
import { config } from '../config.js';

export const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
  '.webp': 'image/webp', '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml; charset=utf-8',
  '.webmanifest': 'application/manifest+json', '.json': 'application/json', '.woff2': 'font/woff2',
};

const CSP = "default-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; script-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'self'; base-uri 'self'; object-src 'none'";

export function baseHeaders(extra = {}) {
  const h = {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'SAMEORIGIN',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'X-Permitted-Cross-Domain-Policies': 'none',
    'Content-Security-Policy': CSP,
    ...extra,
  };
  if (config.secureCookies || config.siteUrl.startsWith('https://')) h['Strict-Transport-Security'] = 'max-age=31536000; includeSubDomains';
  return h;
}

// Extra headers for private responses (admin pages and the token-protected API): never cached, never embedded, never shared cross-site.
export const PRIVATE = { 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY', 'Cross-Origin-Resource-Policy': 'same-origin', 'X-Robots-Tag': 'noindex, nofollow' };

export function send(res, status, body, headers = {}) {
  res.writeHead(status, baseHeaders(headers));
  res.end(body);
}
export const html = (res, body, status = 200) => send(res, status, body, { 'Content-Type': 'text/html; charset=utf-8', ...PRIVATE });
export const json = (res, obj, status = 200) => send(res, status, JSON.stringify(obj), { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Cross-Origin-Resource-Policy': 'same-origin' });
export const redirect = (res, to, headers = {}) => send(res, 303, '', { Location: to, ...PRIVATE, ...headers });

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
export { HttpError };

// Reads a request body up to `limit` bytes (refuses early when Content-Length already says it is too big).
export function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length'] || 0);
    if (declared > limit) { reject(new HttpError(413, 'Too large')); req.resume(); return; }
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new HttpError(413, 'Too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
export async function readForm(req, limit = 262144) {
  return Object.fromEntries(new URLSearchParams(await readBody(req, limit)));
}
export async function readJson(req, limit) {
  try { return JSON.parse(await readBody(req, limit)); } catch (err) { if (err instanceof HttpError) throw err; throw new HttpError(400, 'Bad JSON'); }
}

export function parseCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

export function clientIp(req) {
  // Behind Cloudflare the real visitor address is in CF-Connecting-IP. It is only trusted when CLOUDFLARE=1,
  // which also means the proxy (Caddy) only accepts traffic from Cloudflare's own ranges, so it cannot be forged.
  if (config.cloudflare) {
    const cf = String(req.headers['cf-connecting-ip'] || '').trim();
    if (net.isIP(cf)) return cf;
  }
  if (config.trustProxy) {
    const xf = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    if (net.isIP(xf)) return xf;
  }
  return (req.socket.remoteAddress || '0.0.0.0').replace(/^::ffff:/, '');
}

// Only the names this site is meant to be reached by. Anything else (direct-IP scans, forged Host headers, DNS rebinding) is refused.
export function hostAllowed(req) {
  const host = String(req.headers.host || '').toLowerCase().replace(/:\d+$/, '');
  return config.allowedHosts.has(host);
}

export const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const HMAC_KEY = crypto.randomBytes(32);
const mac = (s) => crypto.createHmac('sha256', HMAC_KEY).update(s).digest();
export const safeEq = (a, b) => crypto.timingSafeEqual(mac(String(a)), mac(String(b)));

// In-memory token bucket per address: smooths floods without touching normal visitors (a page load is ~15 requests).
const buckets = new Map();
export function allowRequest(ip, perSecond = 25, burst = 150) {
  const t = Date.now();
  let b = buckets.get(ip);
  if (!b) { if (buckets.size > 50000) buckets.clear(); b = { tokens: burst, ts: t }; buckets.set(ip, b); }
  b.tokens = Math.min(burst, b.tokens + ((t - b.ts) / 1000) * perSecond);
  b.ts = t;
  if (b.tokens < 1) return false;
  b.tokens -= 1;
  return true;
}
setInterval(() => { const cutoff = Date.now() - 120000; for (const [k, v] of buckets) if (v.ts < cutoff) buckets.delete(k); }, 60000).unref();

// Is `ip` allowed by the ADMIN_ALLOW_IPS list? (exact addresses; empty list = everyone)
// With a tunnel the whole world reaches the app through cloudflared on this PC, so the admin only answers requests that
// really come from this PC's browser: loopback socket, a localhost Host header, and none of the headers a proxy adds.
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const PROXY_HEADERS = ['cf-connecting-ip', 'cf-ray', 'x-forwarded-for', 'x-forwarded-host', 'forwarded', 'cf-visitor'];
export const isLocalRequest = (req) => {
  const addr = (req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  const host = String(req.headers.host || '').toLowerCase().replace(/:\d+$/, '');
  return (addr === '127.0.0.1' || addr === '::1') && LOCAL_HOSTS.has(host) && !PROXY_HEADERS.some((h) => req.headers[h] !== undefined);
};
export const adminIpAllowed = (ip, req) => (!config.localAdminOnly || isLocalRequest(req)) && (!config.adminAllowIps.length || config.adminAllowIps.includes(ip));
