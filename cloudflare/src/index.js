// Grey Signal on Cloudflare: website, contact form, click/view stats, admin inbox, live PC stats and email, in one Worker.
import { rateAdd, rateCount, rateHit } from './db.js';
import { deliverWebMessage, handleInbound, processQueue } from './mail.js';
import { handleAdmin } from './admin.js';
import { loadRig, rigTokenOk, sanitizeLive, saveRig } from './rig.js';
import { BOT_RE, isBrowser, knownLinks, normUrl, recordClick, recordView } from './stats.js';
import { EMAIL_RE, clientIp, cleanText, html, json, now, oneLine, parseCookies, readForm, secure, text } from './util.js';
import { run } from './db.js';
import { currentSignal, refreshSignal } from './signal.js';

import { Chat, handleChat, startChat } from './chat.js';

export { RigHub } from './rig-hub.js';
export { Chat };

const TOPICS = ['Collab', 'Business', 'Feedback', 'Just saying hi'];

const hubStub = (env) => env.RIG_HUB.get(env.RIG_HUB.idFromName('main'));
const hubFetch = async (env, path, init) => hubStub(env).fetch(`https://rig-hub${path}`, init);

// ---------- public contact form ----------
async function handleContact(request, env, ctx) {
  const ip = clientIp(request);
  const f = await readForm(request, 32768);
  if (String(f.website || '').trim()) return json({ ok: true }); // honeypot: pretend it worked
  const age = Date.now() - Number(f.t || 0);
  if (!(age >= 3000 && age < 86400000)) return json({ ok: false, error: 'Please try again.' }, 400);
  const name = oneLine(f.name, 80);
  const email = oneLine(f.email, 254).toLowerCase();
  const message = cleanText(f.message, 5000);
  const topic = TOPICS.includes(f.topic) ? f.topic : 'Just saying hi';
  if (!name || !message) return json({ ok: false, error: 'Name and message are required.' }, 422);
  if (!EMAIL_RE.test(email)) return json({ ok: false, error: 'A valid email is required so Grey can reply.' }, 422);
  // A contact page left open from before the private reply page existed
  if (env.CHAT_KEY) { const r = await startChat(env, { name, email, topic, text: message }, ip); return r.ok ? json({ ok: true }) : json({ ok: false, error: r.error }, r.status); }
  if (!(await rateHit(env, 'contact', ip, 5, 3600))) return json({ ok: false, error: 'Too many messages. Try again later.' }, 429);
  await deliverWebMessage(env, { source: 'web', fromEmail: email, fromName: name, subject: `[${topic}] ${name}`, body: message, to: [env.FROM_ADDRESS], ip });
  ctx.waitUntil(processQueue(env));
  return json({ ok: true });
}

// ---------- tracking ----------
function shouldCount(request) {
  const ua = request.headers.get('user-agent') || '';
  const dest = request.headers.get('sec-fetch-dest');
  if (request.method !== 'GET' || !isBrowser(ua) || BOT_RE.test(ua)) return false;
  if (dest && dest !== 'document') return false;
  if (request.headers.get('sec-purpose') || request.headers.get('purpose') === 'prefetch') return false;
  return !parseCookies(request).gs_sid; // not the logged-in admin
}

async function handleClick(request, env, url) {
  const ip = clientIp(request);
  const ua = request.headers.get('user-agent') || '';
  const f = await readForm(request, 4096);
  const target = normUrl(String(f.url || ''));
  if (!target || !isBrowser(ua) || BOT_RE.test(ua) || parseCookies(request).gs_sid) return secure(new Response(null, { status: 204 }));
  if (!(await knownLinks(env, url.origin)).has(target)) return secure(new Response(null, { status: 204 }));
  if (!(await rateHit(env, 'click', ip, 200, 3600))) return secure(new Response(null, { status: 204 }));
  const page = String(f.page || '/').startsWith('/') ? String(f.page).slice(0, 200) : '/';
  await recordClick(env, { url: target, host: new URL(target).hostname, page, ip, ua });
  return secure(new Response(null, { status: 204 }));
}

// ---------- PC app (token protected) ----------
async function rigAuth(request, env) {
  if (await rigTokenOk(env, request.headers.get('authorization'))) return null;
  const ip = clientIp(request);
  if ((await rateCount(env, 'rig-auth', ip, 3600)) >= 60) return json({ ok: false }, 429);
  await rateAdd(env, 'rig-auth', ip);
  return json({ ok: false }, 401);
}

async function handleRig(request, env, url) {
  const p = url.pathname;
  if (p === '/api/rig.json') {
    const rig = await loadRig(env);
    return json(rig || { published: false }, 200, { 'Cache-Control': 'public, max-age=20' });
  }
  if (p === '/api/rig/stream') {
    if (request.method !== 'GET') return text('GET only', 405, { Allow: 'GET' });
    const res = await hubFetch(env, '/stream', { method: 'GET' });
    return secure(new Response(res.body, { status: res.status, headers: res.headers }));
  }
  if (request.method !== 'POST' && p !== '/api/rig/ping') return text('POST only', 405, { Allow: 'POST' });
  const denied = await rigAuth(request, env);
  if (denied) return denied;

  if (p === '/api/rig/ping') {
    const st = await (await hubFetch(env, '/status')).json();
    return json({ ok: true, domain: env.DOMAIN, serverTime: Date.now(), lastSampleAgeSec: st.lastAgeSec });
  }
  const raw = await request.text();
  if (raw.length > (p === '/api/rig/live' ? 4096 : 65536)) return json({ ok: false, error: 'Too large' }, 413);
  let body;
  try { body = JSON.parse(raw); } catch { return json({ ok: false, error: 'Bad JSON' }, 400); }

  if (p === '/api/rig/live') {
    const sample = sanitizeLive(body);
    if (!sample) return json({ ok: false }, 422);
    const res = await hubFetch(env, '/live', { method: 'POST', body: JSON.stringify(sample) });
    return json(await res.json(), res.status);
  }
  if (p === '/api/rig') return (await saveRig(env, body)) ? json({ ok: true }) : json({ ok: false }, 422);
  return text('Not found', 404);
}

// ---------- website (static assets) ----------
async function serveSite(request, env, ctx, url) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return text('Method not allowed', 405);
  let path = url.pathname;
  const siteUrl = String(env.SITE_URL || url.origin).replace(/\/+$/, '');
  if (path === '/robots.txt') {
    return secure(new Response(`User-agent: *\nAllow: /\nDisallow: /admin\nDisallow: /api/\n\nSitemap: ${siteUrl}/sitemap.xml\n`, {
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=3600' },
    }));
  }
  // Clean addresses: /about, never /about.html or /about/; the home page is just /
  const clean = path.replace(/\.html$/, '').replace(/\/index$/, '/').replace(/(.)\/+$/, '$1');
  if (clean !== path) return secure(new Response(null, { status: 301, headers: { Location: `${clean.replace(/^\/{2,}/, '/')}${url.search}` } }));
  if (path === '/') path = '/index.html';
  else if (!/\.[a-z0-9]+$/i.test(path)) path += '.html';
  const assetUrl = new URL(path, url.origin);
  let res = await env.ASSETS.fetch(new Request(assetUrl, request));
  const isHtml = path.endsWith('.html');

  if (res.status === 404 || res.status >= 500) {
    const nf = await env.ASSETS.fetch(new Request(new URL('/404.html', url.origin)));
    return secure(new Response(nf.ok ? nf.body : 'Not found', { status: 404, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } }));
  }
  if (isHtml && shouldCount(request)) {
    ctx.waitUntil(recordView(env, { path: clean, referrer: request.headers.get('referer'), ip: clientIp(request), ua: request.headers.get('user-agent') || '' }).catch((e) => console.error('stats', e.message)));
  }
  // HTML always revalidates (edits show at once and every visit reaches the counter); assets are cached for a day
  const cache = isHtml ? 'no-cache' : /\.(css|js)$/.test(path) ? 'public, max-age=300' : path.startsWith('/assets/') ? 'public, max-age=86400' : 'public, max-age=3600';
  return secure(res, { 'Cache-Control': cache });
}

async function route(request, env, ctx) {
  const url = new URL(request.url);
  const p = url.pathname;

  // One address for visitors and search engines: https://greysignal.uk (no www, no plain http)
  const www = url.hostname === `www.${env.DOMAIN}`;
  if ((www || request.headers.get('x-forwarded-proto') === 'http') && ['GET', 'HEAD'].includes(request.method) && !p.startsWith('/api/')) {
    return secure(new Response(null, { status: 301, headers: { Location: `https://${www ? env.DOMAIN : url.host}${p}${url.search}` } }));
  }

  // Messages: the contact form, the private reply page, and the link to the VPS that keeps them
  if (p.startsWith('/api/chat/')) return handleChat(request, env);
  if (p === '/api/contact') return request.method === 'POST' ? handleContact(request, env, ctx) : text('POST only', 405, { Allow: 'POST' });
  if (p === '/api/click') return request.method === 'POST' ? handleClick(request, env, url) : text('POST only', 405, { Allow: 'POST' });
  if (p === '/api/signal') return json(await currentSignal(env), 200, { 'Cache-Control': 'public, max-age=20' });
  if (p === '/api/rig.json' || p.startsWith('/api/rig')) return handleRig(request, env, url);
  if (p === '/admin' || p.startsWith('/admin/')) return handleAdmin(request, env, ctx, url, (path) => hubFetch(env, path).then((r) => r.json()));
  return serveSite(request, env, ctx, url);
}

export default {
  async fetch(request, env, ctx) {
    try {
      return await route(request, env, ctx);
    } catch (err) {
      if (err.status === 413) return text('Too large', 413);
      console.error('fetch error:', err.stack || err.message);
      return text('Server error', 500);
    }
  },

  // Cloudflare Email Routing delivers incoming mail here
  async email(message, env, ctx) {
    try {
      await handleInbound(message, env);
    } catch (err) {
      console.error('inbound email failed:', err.stack || err.message);
      message.setReject('Temporary failure, please retry later');
    }
  },

  // every minute: check the stream; every 5 minutes: retry failed emails and tidy old rows
  async scheduled(event, env, ctx) {
    if (event.cron === '* * * * *') return refreshSignal(env).catch((err) => console.error('signal:', err.message));
    ctx.waitUntil((async () => {
      await processQueue(env);
      await run(env, 'DELETE FROM sessions WHERE exp < ?', now());
      await run(env, 'DELETE FROM events WHERE ts < ?', now() - 86400);
    })());
  },
};
