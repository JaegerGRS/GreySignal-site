// The public side of the site: static files, page-view counting, the contact form and outbound-link clicks.
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { rateHit } from '../db.js';
import { deliverInbound, processQueue } from '../mail/outbound.js';
import { BOT_RE, isBrowser, knownLinks, normUrl, recordClick, recordView } from '../data/stats.js';
import { EMAIL_RE, cleanText, oneLine } from '../data/store.js';
import { MIME, baseHeaders, clientIp, json, readForm, send } from './http.js';
import { hasSessionCookie } from './session.js';

export const kick = () => { processQueue().catch((err) => console.error('[queue]', err.message)); };

// Serves a file from the site folder. Returns false when there is nothing to serve.
export function serveStatic(req, res, urlPath, onHtml) {
  if (urlPath === '/robots.txt') {
    const body = `User-agent: *\nAllow: /\nDisallow: /admin\nDisallow: /api/\n\nSitemap: ${config.siteUrl}/sitemap.xml\n`;
    send(res, 200, body, { 'Content-Type': MIME['.txt'], 'Cache-Control': 'public, max-age=3600' });
    return true;
  }
  if (urlPath === '/sitemap.xml') {
    const pages = ['', 'videos.html', 'rig.html', 'about.html', 'contact.html'];
    const urls = pages.map((page) => {
      const loc = `${config.siteUrl}/${page}`.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      return `  <url><loc>${loc}</loc></url>`;
    });
    const body = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`;
    send(res, 200, body, { 'Content-Type': MIME['.xml'], 'Cache-Control': 'public, max-age=3600' });
    return true;
  }
  let rel;
  try { rel = decodeURIComponent(urlPath); } catch { return false; }
  if (rel.endsWith('/')) rel += 'index.html';
  if (rel === '') rel = '/index.html';
  const root = config.siteDir;
  const full = path.resolve(root, '.' + path.posix.normalize(rel));
  const ext = path.extname(full).toLowerCase();
  // only known web file types, never hidden files, never build scripts
  if (!full.startsWith(root + path.sep) || !MIME[ext] || path.basename(full).startsWith('.') || path.basename(full).startsWith('_')) return false;
  let st;
  try { st = fs.statSync(full); } catch { return false; }
  if (!st.isFile()) return false;
  const isHtml = ext === '.html';
  // HTML always revalidates (edits show up at once and every visit reaches the stats counter); assets are cached.
  const cache = isHtml ? 'no-cache' : /\.(css|js)$/.test(rel) ? 'public, max-age=300' : rel.startsWith('/assets/') ? 'public, max-age=86400' : 'public, max-age=3600';
  const etag = `W/"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
  if (isHtml && onHtml) onHtml(rel === '/index.html' ? '/' : rel);
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, baseHeaders({ ETag: etag, 'Cache-Control': cache }));
    return res.end(), true;
  }
  res.writeHead(200, baseHeaders({ 'Content-Type': MIME[ext], 'Content-Length': st.size, 'Cache-Control': cache, ETag: etag, 'Last-Modified': st.mtime.toUTCString() }));
  if (req.method === 'HEAD') return res.end(), true;
  fs.createReadStream(full).pipe(res);
  return true;
}

export function notFound(req, res) {
  const nf = path.join(config.siteDir, '404.html');
  if (req.method !== 'HEAD' && fs.existsSync(nf)) return send(res, 404, fs.readFileSync(nf), { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-store' });
  send(res, 404, 'Not found', { 'Content-Type': 'text/plain; charset=utf-8' });
}

// Counts a page view for real visitors only: no bots, no prefetches, not the logged-in admin.
export function trackView(req, pagePath, ip) {
  if (req.method !== 'GET') return;
  const ua = String(req.headers['user-agent'] || '');
  const dest = req.headers['sec-fetch-dest'];
  if (!isBrowser(ua) || BOT_RE.test(ua) || (dest && dest !== 'document') || req.headers['sec-purpose'] || req.headers.purpose === 'prefetch') return;
  if (hasSessionCookie(req)) return;
  try { recordView({ path: pagePath, referrer: req.headers.referer, ip, ua }); } catch (err) { console.error('[stats]', err.message); }
}

const TOPICS = ['Collab', 'Business', 'Feedback', 'Just saying hi'];
export async function handleContact(req, res) {
  const ip = clientIp(req);
  const f = await readForm(req, 32768);
  if (String(f.website || '').trim()) return json(res, { ok: true }); // honeypot: pretend it worked
  const age = Date.now() - Number(f.t || 0);
  if (!(age >= 3000 && age < 86400000)) return json(res, { ok: false, error: 'Please try again.' }, 400);
  const name = oneLine(f.name, 80);
  const email = oneLine(f.email, 254).toLowerCase();
  const message = cleanText(f.message, 5000);
  const topic = TOPICS.includes(f.topic) ? f.topic : 'Just saying hi';
  if (!name || !message) return json(res, { ok: false, error: 'Name and message are required.' }, 422);
  if (!EMAIL_RE.test(email)) return json(res, { ok: false, error: 'A valid email is required so Grey can reply.' }, 422);
  if (!rateHit('contact', ip, 5, 3600) || !rateHit('contact-all', 'all', 200, 3600)) return json(res, { ok: false, error: 'Too many messages. Try again later.' }, 429);
  deliverInbound({ source: 'web', fromEmail: email, fromName: name, subject: `[${topic}] ${name}`, body: message, to: [config.fromAddress], ip });
  kick();
  return json(res, { ok: true });
}

// Outbound link click beacon from the site's JavaScript. Only links that really exist on the site are accepted.
export async function handleClick(req, res) {
  const ip = clientIp(req);
  const ua = String(req.headers['user-agent'] || '');
  const f = await readForm(req, 4096);
  const url = normUrl(String(f.url || ''));
  if (!url || !isBrowser(ua) || BOT_RE.test(ua) || !knownLinks().has(url) || hasSessionCookie(req)) return send(res, 204, '');
  if (!rateHit('click', ip, 200, 3600)) return send(res, 204, '');
  const page = String(f.page || '/').startsWith('/') ? String(f.page).slice(0, 200) : '/';
  recordClick({ url, host: new URL(url).hostname, page, ip, ua });
  return send(res, 204, '');
}
