// End-to-end test of the Cloudflare Worker: boots the real thing with `wrangler dev` (local D1, Durable Object and
// assets), a fake email API, and exercises the site, contact form, admin, email in/out, stats and live rig stream.
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const wrangler = path.join(root, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
const persist = fs.mkdtempSync(path.join(os.tmpdir(), 'gs-cf-'));
const PORT = 18787, API = 19999;
const base = `http://127.0.0.1:${PORT}`;
const PASS = 'correct horse battery';
const RIG = 'rig-token-0123456789-abcdefghij';
const BROWSER = { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0 Safari/537.36' };

let fails = 0;
const ok = (cond, name) => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}`); if (!cond) fails++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 20000) { const t = Date.now(); while (Date.now() - t < ms) { const v = await fn(); if (v) return v; await sleep(250); } return null; }

// fake email API (Resend-compatible) that records everything the Worker sends
const sent = [];
let sentCounter = 0;
let stream = 'offline'; // fake Twitch preview: redirects while offline, a picture while live
const api = http.createServer((req, res) => {
  if (req.url.startsWith('/preview/')) {
    if (stream === 'broken') { res.writeHead(503); return res.end(); }
    if (stream === 'offline') { res.writeHead(302, { Location: '/404_preview.jpg' }); return res.end(); }
    res.writeHead(200, { 'Content-Type': 'image/jpeg' });
    return res.end(Buffer.from([255, 216, 255, 217]));
  }
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    const b = JSON.parse(body || '{}');
    sent.push({ auth: req.headers.authorization, ...b });
    if ((b.to || []).some((a) => a.endsWith('@fail.test'))) { res.writeHead(422, { 'Content-Type': 'application/json' }); return res.end('{"message":"invalid recipient"}'); }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ id: `fake-${++sentCounter}@mail.test` }));
  });
});
await new Promise((r) => api.listen(API, '127.0.0.1', r));

const env = { ...process.env, TEMP: persist, TMP: persist, TMPDIR: persist, WRANGLER_SEND_METRICS: 'false', CI: '1', NO_COLOR: '1' };
execFileSync(process.execPath, [wrangler, 'd1', 'migrations', 'apply', 'grey-signal', '--local', '--persist-to', persist], { cwd: root, env, stdio: 'ignore' });

let log = '';
const child = spawn(process.execPath, [wrangler, 'dev', '--port', String(PORT), '--local', '--persist-to', persist, '--var', 'CHAT_KEY:', // empty: this tests the older form and inbox, which still work without the VPS
 
  '--var', `ADMIN_PASSWORD:${PASS}`, '--var', `RIG_TOKEN:${RIG}`, '--var', 'FORWARD_TO:owner@gmail.test',
  '--var', 'MAIL_DRIVER:resend', '--var', 'RESEND_API_KEY:test-key', '--var', `RESEND_URL:http://127.0.0.1:${API}/emails`, '--var', `TWITCH_PREVIEW:http://127.0.0.1:${API}/preview/`],
{ cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
child.stdout.on('data', (d) => (log += d));
child.stderr.on('data', (d) => (log += d));
const ready = await until(() => log.includes('Ready on'), 90000);
if (!ready) { console.error('wrangler did not start:\n' + log); process.exit(1); }

const killTree = () => { try { execFileSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* already gone */ } };
const form = (o) => new URLSearchParams(o);
const post = (p, body, headers = {}) => fetch(base + p, { method: 'POST', body: form(body), redirect: 'manual', headers });

try {
  // --- static site
  let r = await fetch(base + '/');
  const homeHtml = await r.text();
  ok(r.status === 200 && homeHtml.includes('Good comms'), 'home page served');
  ok((r.headers.get('content-security-policy') || '').includes("font-src 'self'") && r.headers.get('x-content-type-options') === 'nosniff', 'security headers set');
  ok(r.headers.get('cache-control') === 'no-cache', 'html revalidates');
  r = await fetch(base + '/assets/style.css');
  ok(r.status === 200 && (await fetch(base + '/assets/fonts/anton-latin.woff2')).status === 200, 'css and self-hosted font served');
  ok(r.headers.get('x-content-type-options') === 'nosniff' && (r.headers.get('content-security-policy') || '').includes("font-src 'self'"), 'static files get the security headers from _headers');
  ok((await fetch(base + '/contact.html')).status === 200 && (await fetch(base + '/rig.html')).status === 200, 'other pages served');
  ok((await fetch(base + '/build.ps1')).status === 404, 'build script not published');
  r = await fetch(base + '/no/such/page');
  ok(r.status === 404 && (await r.text()).includes('Signal'), 'custom 404 page with a 404 status');
  ok((await (await fetch(base + '/robots.txt')).text()).includes('Disallow: /admin'), 'robots.txt blocks the admin');
  ok((await (await fetch(base + '/sitemap.xml')).text()).includes('https://greysignal.uk/videos</loc>'), 'sitemap served with clean addresses');
  for (const [from, to] of [['/index.html', '/'], ['/about.html', '/about'], ['/about/', '/about'], ['/guides/tactical-comms.html?x=1', '/guides/tactical-comms?x=1'], ['//evil.test/x.html', '/evil.test/x']]) {
    r = await fetch(base + from, { redirect: 'manual' });
    ok(r.status === 301 && r.headers.get('location') === to, `${from} moves to ${to}`);
  }
  ok((await fetch(base + '/about')).status === 200 && (await fetch(base + '/guides/tactical-comms')).status === 200 && (await fetch(base + '/store')).status === 200, 'clean addresses served');
  ok((await fetch(base + '/store.json')).status === 404 && (await fetch(base + '/content/guide-tactical-comms')).status === 404, 'source files not published');

  // --- live status
  const signal = async () => (await fetch(base + '/api/signal')).json();
  const tick = () => fetch(base + '/cdn-cgi/handler/scheduled?cron=*+*+*+*+*').then((x) => x.text());
  let sig = await signal();
  ok(sig.live === false && sig.mood === 'sleeping', 'asleep before any check');
  await tick(); sig = await signal();
  ok(sig.live === false && sig.mood === 'sleeping', 'asleep while the stream is offline');
  stream = 'live'; await tick(); sig = await signal();
  ok(sig.live === true && sig.mood === '', 'active once the stream is live, even if the mood cannot be read');
  stream = 'broken'; await tick(); sig = await signal();
  ok(sig.live === true, 'one failed Twitch check does not end the stream');
  stream = 'offline'; await tick(); sig = await signal();
  ok(sig.live === false && sig.mood === 'sleeping', 'asleep again when the stream ends');
  const { parseMood } = await import('../src/signal.js');
  const reply = (content) => ({ choices: [{ message: { content } }] });
  ok(parseMood(reply('{"mood":"contact"}')) === 'contact' && parseMood(reply('{"mood":"<b>hi</b>"}')) === '' && parseMood(reply('nonsense')) === '' && parseMood(null) === '', 'only known moods are ever shown');
  ok((await fetch(base + '/api/rig.json')).status === 200, 'rig.json is 200 even before anything is published');

  // --- contact form
  const t0 = Date.now() - 10000;
  r = await post('/api/contact', { name: 'Fan', email: 'fan@example.com', message: 'hi', t: Date.now() });
  ok((await r.json()).ok === false, 'too-fast submission rejected');
  r = await post('/api/contact', { name: 'Fan', email: 'bad', message: 'x', t: t0 });
  ok(r.status === 422, 'bad email rejected');
  r = await post('/api/contact', { name: 'Bot', email: 'b@b.co', message: 'x', website: 'spam', t: t0 });
  ok((await r.json()).ok === true && sent.length === 0, 'honeypot silently accepted and ignored');
  r = await post('/api/contact', { name: 'Fan', email: 'fan@example.com', topic: 'Collab', message: 'Hello <b>Grey</b>', t: t0 });
  ok((await r.json()).ok === true, 'valid submission accepted');
  ok((await fetch(base + '/api/contact')).status === 405, 'GET contact api rejected');

  const note = await until(() => sent.find((m) => (m.to || []).includes('owner@gmail.test')));
  ok(!!note, 'owner notification sent through the email API');
  ok(note && note.reply_to === 'fan@example.com' && note.from.includes('hello@greysignal.uk') && note.auth === 'Bearer test-key', 'notification Reply-To is the visitor, sent from hello@greysignal.uk');

  // --- admin auth
  r = await fetch(base + '/admin');
  ok((await r.text()).includes('Inbox login'), 'admin requires login');
  ok((await post('/admin/login', { password: 'wrong' })).status === 401, 'wrong password rejected');
  r = await post('/admin/login', { password: PASS });
  const cookie = (r.headers.get('set-cookie') || '').split(';')[0];
  ok(r.status === 303 && cookie.startsWith('gs_sid='), 'login succeeds and sets a session cookie');
  const authed = { cookie };
  const get = (p) => fetch(base + p, { headers: authed });

  let page = await (await get('/admin?f=inbox')).text();
  ok(page.includes('Fan') && page.includes('[Collab] Fan'), 'inbox lists the website message');
  ok(!page.includes('<b>Grey</b>'), 'message content is escaped in the list');
  const tid = page.match(/\/admin\/t\/(\d+)/)[1];
  page = await (await get(`/admin/t/${tid}`)).text();
  ok(page.includes('Hello &lt;b&gt;Grey&lt;/b&gt;') && !page.includes('Hello <b>Grey</b>'), 'thread view escapes HTML');
  const csrf = page.match(/name="csrf" value="([a-f0-9]+)"/)[1];

  // --- reply
  ok((await post(`/admin/t/${tid}/reply`, { body: 'x' }, authed)).status === 403, 'reply without a CSRF token rejected');
  sent.length = 0;
  ok((await post(`/admin/t/${tid}/reply`, { csrf, body: 'Thanks for reaching out!' }, authed)).status === 303, 'reply accepted');
  const rep = await until(() => sent.find((m) => (m.to || []).includes('fan@example.com')));
  ok(!!rep, 'reply sent to the visitor');
  ok(rep && rep.subject.startsWith('Re: [Collab] Fan') && rep.text.includes('Thanks for reaching out!'), 'reply subject and body correct');
  ok(rep && rep.headers && rep.headers['In-Reply-To'], 'reply carries In-Reply-To for threading');
  await until(async () => (await (await get(`/admin/t/${tid}`)).text()).includes('st-sent'));
  ok((await (await get(`/admin/t/${tid}`)).text()).includes('st-sent'), 'reply shows as sent in the thread');

  // --- inbound email through Email Routing (local simulator)
  const mail = (from, to, subject, text, extra = '') => fetch(`${base}/cdn-cgi/local/email?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`, {
    method: 'POST', body: `From: "Fan" <${from}>\r\nTo: ${to}\r\nSubject: ${subject}\r\nMessage-ID: <in-${Math.random().toString(36).slice(2)}@example.com>\r\nDate: Wed, 07 Oct 2026 12:00:00 +0000\r\n${extra}Content-Type: text/plain; charset=utf-8\r\n\r\n${text}\r\n`,
  });
  r = await mail('fan@example.com', 'hello@greysignal.uk', 'Re: [Collab] Fan', 'Great, lets talk!', 'In-Reply-To: <fake-1@mail.test>\r\nReferences: <fake-1@mail.test>\r\n');
  ok(r.status === 200, `inbound email accepted (HTTP ${r.status})`);
  await until(async () => (await (await get(`/admin/t/${tid}`)).text()).includes('Great, lets talk!'));
  ok((await (await get(`/admin/t/${tid}`)).text()).includes('Great, lets talk!'), 'inbound email threads under the same conversation');
  await mail('new@example.org', 'contact@greysignal.uk', 'Brand deal', 'Hi Grey, partner up?');
  page = await until(async () => { const t = await (await get('/admin?f=inbox')).text(); return t.includes('Brand deal') ? t : ''; });
  ok(!!page, 'new inbound email appears as its own thread (catch-all address)');

  // --- compose + failure handling
  r = await post('/admin/compose', { csrf, from: 'hello@greysignal.uk', to: 'friend@example.net', subject: 'Hello there', body: 'Fresh message' }, authed);
  ok(r.status === 303, 'compose queues a new message');
  ok(!!(await until(() => sent.find((m) => (m.to || []).includes('friend@example.net')))), 'composed message sent');
  r = await post('/admin/compose', { csrf, from: 'hello@greysignal.uk', to: 'nobody@fail.test', subject: 'Will fail', body: 'x' }, authed);
  const failTid = (r.headers.get('location') || '').match(/\/admin\/t\/(\d+)/)[1];
  await until(async () => (await (await get(`/admin/t/${failTid}`)).text()).includes('st-failed'));
  ok((await (await get(`/admin/t/${failTid}`)).text()).includes('st-failed'), 'a rejected recipient is marked failed (not retried forever)');

  // --- stats: page views
  const visit = (p, h = {}) => fetch(base + p, { headers: { ...BROWSER, ...h } }).then((x) => x.text());
  await visit('/');
  await visit('/', { 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) Safari/604.1', referer: 'https://www.youtube.com/watch?v=abc' });
  await visit('/videos');
  await visit('/', { 'user-agent': 'Googlebot/2.1 (+http://www.google.com/bot.html)' });
  await visit('/', { 'sec-fetch-dest': 'image' });
  await fetch(base + '/', { headers: { ...BROWSER, cookie } }).then((x) => x.text());
  await visit('/assets/style.css');
  const click = (url, h = {}) => fetch(base + '/api/click', { method: 'POST', body: form({ url, page: '/' }), headers: { ...BROWSER, ...h } });
  ok((await click('https://www.youtube.com/@GreySignalYT')).status === 204, 'click beacon accepted');
  await click('https://www.twitch.tv/grey_signal');
  await click('https://www.twitch.tv/grey_signal', { 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) Safari/604.1' });
  await click('https://evil.example.com/spam');
  await click('https://www.youtube.com/@GreySignalYT', { 'user-agent': 'Googlebot/2.1' });
  await sleep(800);

  const month = new Date().toISOString().slice(0, 7);
  const stats = await (await get(`/admin/stats?m=${month}`)).text();
  const card = (label) => (stats.match(new RegExp(`<small>${label}</small><b>([^<]*)</b>`)) || [])[1];
  ok(card('Unique visitors') === '2', `unique visitors counted (got ${card('Unique visitors')})`);
  ok(card('Page views') === '3', `page views counted, bots/prefetch/admin excluded (got ${card('Page views')})`);
  ok(card('Outbound clicks') === '3', `outbound clicks counted, unknown/bot excluded (got ${card('Outbound clicks')})`);
  ok(stats.includes('YouTube') && stats.includes('Twitch') && stats.includes('youtube.com'), 'stats break clicks down by platform and list referrers');
  ok(!stats.includes('evil.example.com'), 'unknown links are not recorded');
  r = await get(`/admin/stats/export.csv?m=${month}`);
  const csv = await r.text();
  ok(r.status === 200 && csv.includes('page_view') && csv.includes('link_click') && !/127\.0\.0\.1/.test(csv), 'CSV export works and holds no IP addresses');
  const jsonl = await (await get(`/admin/stats/log?m=${month}`)).text();
  const lines = jsonl.split('\n').filter(Boolean);
  ok(lines.length === 6 && lines.every((l) => JSON.parse(l).id), `log export holds every event (${lines.length} lines)`);
  r = await post('/admin/stats/import', { csrf, log: jsonl + '{"id":"imp-1","ts":1760000000,"k":"view","p":"/","v":"abc123"}\n{broken' }, authed);
  ok(r.status === 303, 'log import accepted');
  const after = await (await get(`/admin/stats/log?m=2025-10`)).text();
  ok(after.includes('imp-1'), 'imported events are stored (and damaged lines are skipped)');
  ok((await (await fetch(base + '/admin/stats')).text()).includes('Inbox login'), 'stats require login');

  // --- dashboard + settings
  const dash = await (await get('/admin')).text();
  ok(dash.includes('Unread messages') && dash.includes('Visitors this month') && dash.includes('Where people click out'), 'dashboard shows mail, traffic and clicks');
  const st = await (await get('/admin/settings')).text();
  ok(st.includes('Connect your PC') && st.includes('GS1.') && st.includes('Grey Signal') && st.includes('Email Routing'), 'settings page shows PC connection and email setup');

  // --- PC app + live stream
  ok((await fetch(base + '/api/rig/ping')).status === 401, 'ping without token rejected');
  r = await fetch(base + '/api/rig/ping', { headers: { authorization: `Bearer ${RIG}` } });
  ok(r.status === 200 && (await r.json()).domain === 'greysignal.uk', 'ping with the right token confirms the connection');
  const liveHdr = { authorization: `Bearer ${RIG}`, 'content-type': 'application/json' };
  const postLive = (o, h = liveHdr) => fetch(base + '/api/rig/live', { method: 'POST', headers: h, body: JSON.stringify(o) });
  ok((await postLive({ cpuLoad: 5 }, { 'content-type': 'application/json' })).status === 401, 'live sample without token rejected');
  const ctl = new AbortController();
  const sse = await fetch(base + '/api/rig/stream', { signal: ctl.signal });
  ok(sse.status === 200 && (sse.headers.get('content-type') || '').startsWith('text/event-stream'), 'event stream opens');
  let sseText = '';
  const pump = (async () => { const dec = new TextDecoder(); try { for await (const chunk of sse.body) sseText += dec.decode(chunk); } catch { /* aborted */ } })();
  await until(() => sseText.includes('event: hello'));
  r = await postLive({ cpuLoad: 42.46, gpuTemp: 61, gpuLoad: 999, evil: '<script>', ramPct: 'abc', netDown: 12.5 });
  const lj = await r.json();
  ok(r.status === 200 && lj.ok && lj.viewers >= 1, 'authorised live sample accepted and reports the viewer count');
  await until(() => sseText.includes('event: live'));
  const sample = JSON.parse((sseText.match(/event: live\ndata: (.*)\n/) || [])[1] || '{}');
  ok(sample.cpuLoad === 42.5 && sample.gpuTemp === 61 && sample.netDown === 12.5, 'viewers receive the live sample instantly');
  ok(!('gpuLoad' in sample) && !('evil' in sample) && !('ramPct' in sample), 'out-of-range and unknown fields are dropped');
  ok((await postLive({ cpuLoad: 50 })).status === 429, 'samples faster than 2.5/s are throttled');
  await sleep(600);
  ok((await postLive({ cpuLoad: 50 })).status === 200, 'next sample accepted after the throttle window');
  ok((await postLive({ nothing: 'useful' })).status === 422, 'sample with no valid fields rejected');
  ctl.abort(); await pump;
  const late = await fetch(base + '/api/rig/stream');
  let first = '';
  for await (const chunk of late.body) { first += new TextDecoder().decode(chunk); if (first.includes('event: live')) break; }
  ok(first.includes('event: hello') && first.includes('event: live'), 'new viewers get the latest sample immediately');
  await late.body.cancel();

  r = await fetch(base + '/api/rig', { method: 'POST', headers: liveHdr, body: JSON.stringify({ updated: new Date().toISOString(), cpu: { name: 'Test CPU <b>', cores: 8 }, gpus: [{ name: 'GPU', vramMb: 6144 }], evil: 'x' }) });
  ok(r.status === 200, 'spec reading accepted');
  const rig = await (await fetch(base + '/api/rig.json')).json();
  ok(rig.cpu.name === 'Test CPU b' && !('evil' in rig) && rig.gpus[0].vramMb === 6144, 'published specs are sanitised');

  // --- Cloudflare visitor addresses: rate limits are per real visitor (CF-Connecting-IP)
  const cfPost = (ip) => post('/api/contact', { name: 'Fan', email: 'cf@example.com', message: 'hi', t: Date.now() - 10000 }, { 'cf-connecting-ip': ip });
  let accepted = 0;
  for (let i = 0; i < 7; i++) if ((await (await cfPost('203.0.113.7')).json()).ok) accepted++;
  ok(accepted === 5, `contact rate limit is per visitor (accepted ${accepted} of 7 from one visitor)`);
  ok((await (await cfPost('203.0.113.8')).json()).ok === true, 'a different visitor is not affected');

  // --- logout
  const lg = await post('/admin/login', { password: PASS });
  const c2 = (lg.headers.get('set-cookie') || '').split(';')[0];
  const pg = await (await fetch(base + '/admin/settings', { headers: { cookie: c2 } })).text();
  r = await post('/admin/logout', { csrf: pg.match(/name="csrf" value="([a-f0-9]+)"/)[1] }, { cookie: c2 });
  ok(r.status === 303, 'logout works');
  ok((await (await fetch(base + '/admin', { headers: { cookie: c2 } })).text()).includes('Inbox login'), 'session invalid after logout');

  const bad = log.split('\n').filter((l) => /Uncaught|TypeError|ReferenceError|fetch error|inbound email failed/.test(l));
  ok(bad.length === 0, `no unexpected errors in the Worker log${bad.length ? ': ' + bad[0] : ''}`);
} catch (err) {
  console.error('TEST ERROR', err);
  fails++;
} finally {
  killTree();
  api.close();
  await sleep(500);
  try { fs.rmSync(persist, { recursive: true, force: true }); } catch { /* best effort */ }
  if (fails) console.log('\n--- worker log (tail) ---\n' + log.split('\n').slice(-40).join('\n'));
  console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
  process.exit(fails ? 1 : 0);
}
