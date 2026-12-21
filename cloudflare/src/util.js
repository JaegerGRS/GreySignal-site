// Small shared helpers: escaping, input cleaning, hashing, cookies and security headers.

export const e = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export const EMAIL_RE = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/;
export const now = () => Math.floor(Date.now() / 1000);

export const oneLine = (s, max) => String(s ?? '').replace(/[\x00-\x1F\x7F]+/g, ' ').trim().slice(0, max);
export const cleanText = (s, max) => String(s ?? '').replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '').trim().slice(0, max);

export function normSubject(s) {
  let x = (s || '').trim();
  for (;;) {
    const y = x.replace(/^(re|fwd?|aw|sv)\s*:\s*/i, '');
    if (y === x) break;
    x = y;
  }
  return x.toLowerCase().replace(/\s+/g, ' ').slice(0, 200);
}

export const fmtDate = (ts) => new Date(ts * 1000).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' });

const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
export const sha256hex = async (s) => hex(await crypto.subtle.digest('SHA-256', enc.encode(s)));
export async function hmacHex(secret, data) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, enc.encode(data)));
}
export const randomHex = (bytes) => hex(crypto.getRandomValues(new Uint8Array(bytes)));

// Constant-time comparison (compares SHA-256 digests so lengths never leak).
export async function safeEqual(a, b) {
  const [x, y] = await Promise.all([sha256hex(String(a)), sha256hex(String(b))]);
  let d = 0;
  for (let i = 0; i < x.length; i++) d |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return d === 0;
}

export function parseCookies(request) {
  const out = {};
  for (const part of String(request.headers.get('cookie') || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

export function clientIp(request) {
  return request.headers.get('cf-connecting-ip') || '0.0.0.0';
}

export async function readForm(request, limit = 262144) {
  const text = await request.text();
  if (text.length > limit) throw Object.assign(new Error('Too large'), { status: 413 });
  return Object.fromEntries(new URLSearchParams(text));
}

const CSP = "default-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; script-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'self'; object-src 'none'";

// Returns a copy of the response with the site's security headers applied.
export function secure(response, extra = {}) {
  const r = new Response(response.body, response);
  const h = r.headers;
  h.set('X-Content-Type-Options', 'nosniff');
  h.set('X-Frame-Options', 'DENY');
  h.set('Cross-Origin-Opener-Policy', 'same-origin');
  h.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  h.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
  h.set('Content-Security-Policy', CSP);
  h.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  for (const [k, v] of Object.entries(extra)) h.set(k, v);
  return r;
}

export const json = (obj, status = 200, extra = {}) =>
  secure(new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extra } }));
export const html = (body, status = 200) =>
  secure(new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } }));
export const text = (body, status = 200, extra = {}) => secure(new Response(body, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', ...extra } }));
export const redirect = (to, extra = {}) => secure(new Response(null, { status: 303, headers: { Location: to, ...extra } }));
