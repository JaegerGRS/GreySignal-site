// Admin sessions: random id (only its hash is stored), CSRF token, 8-hour life, bound to the browser that logged in.
import crypto from 'node:crypto';
import { config } from '../config.js';
import { get, now, run } from '../db.js';
import { parseCookies, sha256 } from './http.js';

// The __Host- prefix makes browsers refuse the cookie unless it is Secure, Path=/ and has no Domain (stops subdomain/injection tricks).
const COOKIE = config.secureCookies ? '__Host-gs_sid' : 'gs_sid';
const flags = `Path=/; HttpOnly; SameSite=Strict${config.secureCookies ? '; Secure' : ''}`;
const uaHash = (req) => sha256(String(req.headers['user-agent'] || ''));

export function getSession(req) {
  const sid = parseCookies(req)[COOKIE];
  if (!sid || sid.length < 32 || sid.length > 128) return null;
  const s = get('SELECT * FROM sessions WHERE id = ? AND exp > ?', sha256(sid), now());
  if (!s || (s.ua && s.ua !== uaHash(req))) return null;
  return s;
}

export function createSession(req) {
  const sid = crypto.randomBytes(32).toString('hex');
  run('INSERT INTO sessions (id, csrf, exp, ua) VALUES (?, ?, ?, ?)', sha256(sid), crypto.randomBytes(16).toString('hex'), now() + 8 * 3600, uaHash(req));
  return `${COOKIE}=${sid}; ${flags}; Max-Age=28800`;
}

export const destroySession = (s) => run('DELETE FROM sessions WHERE id = ?', s.id);
export const clearCookie = () => `${COOKIE}=; ${flags}; Max-Age=0`;
// true when the request carries any admin session cookie (used to keep the owner's own visits out of the stats)
export const hasSessionCookie = (req) => !!parseCookies(req)[COOKIE];
