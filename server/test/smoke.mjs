// End-to-end smoke test: boots the real server, a fake "internet" MX, and exercises web, admin, mail and stats flows.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import nodemailer from 'nodemailer';
import { simpleParser } from 'mailparser';
import { SMTPServer } from 'smtp-server';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gs-'));
const HTTP = 18099, SMTP = 12526, MX = 12527;
const base = `http://127.0.0.1:${HTTP}`;
const PASS = 'correct horse battery';
const RIG = 'rig-token-0123456789-abcdefghij';
const BROWSER = { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0 Safari/537.36' };

let fails = 0;
const ok = (cond, name) => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}`); if (!cond) fails++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 15000) { const t = Date.now(); while (Date.now() - t < ms) { const v = await fn(); if (v) return v; await sleep(250); } return null; }

const captured = [];
const mx = new SMTPServer({ authOptional: true, disabledCommands: ['STARTTLS', 'AUTH'],
  onData(stream, session, cb) { simpleParser(stream).then((p) => { captured.push({ p, rcpt: session.envelope.rcptTo.map((r) => r.address) }); cb(); }).catch(cb); } });
await new Promise((r) => mx.listen(MX, '127.0.0.1', r));

let log = '';
async function boot() {
  log = '';
  const child = spawn(process.execPath, ['src/index.js'], {
    cwd: root, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, DOMAIN: 'greysignal.uk', DATA_DIR: dataDir, SITE_DIR: path.resolve(root, '../site'), HTTP_PORT: HTTP, SMTP_PORT: SMTP,
      ADMIN_PASSWORD: PASS, FORWARD_TO: 'owner@gmail.test', DEV_MX_OVERRIDE: `127.0.0.1:${MX}`, SECURE_COOKIES: '0', SITE_URL: 'https://vps.example.test', RIG_TOKEN: RIG, CLOUDFLARE: '1', NO_BROWSER: '1' },
  });
  child.stdout.on('data', (d) => (log += d));
  child.stderr.on('data', (d) => (log += d));
  await until(() => (log.includes('[smtp] listening') && log.includes('[web] listening')));
  return child;
}
const stop = (child) => new Promise((r) => { child.once('exit', r); child.kill(); });
let child = await boot();

const form = (o) => new URLSearchParams(o);
const post = (p, body, headers = {}) => fetch(base + p, { method: 'POST', body: form(body), redirect: 'manual', headers });
const login = async () => {
  const r = await post('/admin/login', { password: PASS });
  return { cookie: (r.headers.get('set-cookie') || '').split(';')[0], status: r.status };
};

try {
  // --- static site
  let r = await fetch(base + '/');
  ok(r.status === 200 && (await r.text()).includes('Good comms'), 'home page served');
  ok((await fetch(base + '/assets/style.css')).status === 200, 'css served');
  ok((await fetch(base + '/contact.html')).status === 200, 'contact page served');
  ok((await fetch(base + '/build.ps1')).status === 404, 'build script not exposed');
  ok((await fetch(base + '/%2e%2e/app/package.json')).status === 404, 'path traversal blocked');
  ok((await fetch(base + '/assets/admin.css')).status === 200 && (await fetch(base + '/assets/fonts/anton-latin.woff2')).status === 200, 'admin css and self-hosted font served');
  r = await fetch(base + '/contact.html');
  const etag = r.headers.get('etag');
  ok(r.headers.get('cache-control') === 'no-cache' && !!etag, 'html revalidates with an ETag');
  ok((await fetch(base + '/contact.html', { headers: { 'if-none-match': etag } })).status === 304, 'unchanged html answers 304 Not Modified');
  r = await fetch(base + '/no/such/page');
  ok(r.status === 404 && (await r.text()).includes('Signal'), 'custom 404 page with a 404 status');
  const robots = await (await fetch(base + '/robots.txt')).text();
  const sitemap = await (await fetch(base + '/sitemap.xml')).text();
  ok(robots.includes('Disallow: /admin') && robots.includes('https://vps.example.test/sitemap.xml')
    && sitemap.includes('<loc>https://vps.example.test/</loc>') && !sitemap.includes('ops.html'), 'robots.txt and sitemap use the configured public site URL; private ops page left out');
  ok((await fetch(base + '/api/rig.json')).status === 200, 'rig.json is 200 even before anything is published');
  r = await fetch(base + '/');
  ok(!!r.headers.get('content-security-policy') && r.headers.get('x-content-type-options') === 'nosniff', 'security headers set');

  // --- contact form
  const t0 = Date.now() - 10000;
  r = await post('/api/contact', { name: 'Fan', email: 'fan@example.com', topic: 'Collab', message: 'Hello <b>Grey</b>', t: Date.now() });
  ok((await r.json()).ok === false, 'too-fast submission rejected');
  r = await post('/api/contact', { name: 'Fan', email: 'bad', message: 'x', t: t0 });
  ok(r.status === 422, 'bad email rejected');
  r = await post('/api/contact', { name: 'Bot', email: 'b@b.co', message: 'x', website: 'spam', t: t0 });
  ok((await r.json()).ok === true, 'honeypot silently accepted');
  r = await post('/api/contact', { name: 'Fan', email: 'fan@example.com', topic: 'Collab', message: 'Hello <b>Grey</b>', t: t0 });
  ok((await r.json()).ok === true, 'valid submission accepted');
  ok((await fetch(base + '/api/contact')).status === 405, 'GET contact api rejected');

  // --- notification forwarded to owner's Gmail via the outbound pipeline
  const note = await until(() => captured.find((c) => c.rcpt.includes('owner@gmail.test')));
  ok(!!note, 'owner notification delivered');
  ok(note && note.p.replyTo?.value?.[0]?.address === 'fan@example.com', 'notification Reply-To is the visitor');
  ok(note && !!note.p.headers.get('dkim-signature'), 'outbound mail is DKIM signed');
  ok(note && note.p.from.value[0].address === 'hello@greysignal.uk', 'sent from hello@greysignal.uk');

  // --- admin auth
  r = await fetch(base + '/admin');
  ok((await r.text()).includes('Inbox login'), 'admin requires login');
  r = await post('/admin/login', { password: 'wrong' });
  ok(r.status === 401, 'wrong password rejected');
  const lg = await login();
  ok(lg.status === 303 && lg.cookie.startsWith('gs_sid='), 'login succeeds and sets session cookie');
  const authed = { cookie: lg.cookie };
  const get = (p) => fetch(base + p, { headers: authed });

  let page = await (await get('/admin?f=inbox')).text();
  ok(page.includes('Fan') && page.includes('[Collab] Fan'), 'inbox lists the website message');
  ok(!page.includes('<b>Grey</b>'), 'message content is escaped in list');
  const tid = page.match(/\/admin\/t\/(\d+)/)[1];
  page = await (await get(`/admin/t/${tid}`)).text();
  ok(page.includes('Hello &lt;b&gt;Grey&lt;/b&gt;') && !page.includes('Hello <b>Grey</b>'), 'thread view escapes HTML');
  const csrf = page.match(/name="csrf" value="([a-f0-9]+)"/)[1];

  // --- csrf + reply
  r = await post(`/admin/t/${tid}/reply`, { body: 'x' }, authed);
  ok(r.status === 403, 'reply without CSRF token rejected');
  captured.length = 0;
  r = await post(`/admin/t/${tid}/reply`, { csrf, body: 'Thanks for reaching out!' }, authed);
  ok(r.status === 303, 'reply accepted');
  const rep = await until(() => captured.find((c) => c.rcpt.includes('fan@example.com')));
  ok(!!rep, 'reply delivered to visitor');
  ok(rep && rep.p.subject.startsWith('Re: [Collab] Fan'), 'reply subject threaded');
  ok(rep && rep.p.text.includes('Thanks for reaching out!'), 'reply body delivered');
  ok(rep && !!rep.p.headers.get('dkim-signature'), 'reply is DKIM signed');
  await until(async () => (await (await get(`/admin/t/${tid}`)).text()).includes('st-sent'));
  ok((await (await get(`/admin/t/${tid}`)).text()).includes('st-sent'), 'reply shows as sent in thread');

  // --- inbound SMTP
  const tx = nodemailer.createTransport({ host: '127.0.0.1', port: SMTP, secure: false, ignoreTLS: true });
  let denied = false;
  try { await tx.sendMail({ from: 'a@x.com', to: 'someone@other.com', subject: 's', text: 't' }); } catch { denied = true; }
  ok(denied, 'relaying to other domains refused');
  await tx.sendMail({ from: 'Fan <fan@example.com>', to: 'hello@greysignal.uk', subject: 'Re: [Collab] Fan', text: 'Great, lets talk!', inReplyTo: rep.p.messageId, references: [rep.p.messageId] });
  await until(async () => (await (await get(`/admin/t/${tid}`)).text()).includes('Great, lets talk!'));
  ok((await (await get(`/admin/t/${tid}`)).text()).includes('Great, lets talk!'), 'inbound email threads under the same conversation');
  await tx.sendMail({ from: 'New Person <new@example.org>', to: 'contact@greysignal.uk', subject: 'Brand deal', text: 'Hi Grey, partner up?' });
  page = await until(async () => { const t = await (await get('/admin?f=inbox')).text(); return t.includes('Brand deal') ? t : ''; });
  ok(!!page, 'new inbound email appears as its own thread (catch-all address)');

  // --- stats: page views
  const visit = (p, h = {}) => fetch(base + p, { headers: { ...BROWSER, ...h } }).then((x) => x.text());
  await visit('/');
  await visit('/', { 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) Safari/604.1', referer: 'https://www.youtube.com/watch?v=abc' });
  await visit('/videos.html');
  await visit('/', { 'user-agent': 'Googlebot/2.1 (+http://www.google.com/bot.html)' });
  await visit('/', { 'sec-fetch-dest': 'image' });
  await fetch(base + '/', { headers: { ...BROWSER, cookie: lg.cookie } }).then((x) => x.text()); // logged-in admin: not counted
  await visit('/assets/style.css');

  // --- stats: outbound clicks
  const click = (url, h = {}) => fetch(base + '/api/click', { method: 'POST', body: form({ url, page: '/' }), headers: { ...BROWSER, ...h } });
  r = await click('https://www.youtube.com/@GreySignalYT');
  ok(r.status === 204, 'click beacon accepted');
  await click('https://www.twitch.tv/grey_signal');
  await click('https://www.twitch.tv/grey_signal', { 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) Safari/604.1' });
  await click('https://evil.example.com/spam'); // not a link on the site: ignored
  await click('https://www.youtube.com/@GreySignalYT', { 'user-agent': 'Googlebot/2.1' }); // bot: ignored

  const month = new Date().toISOString().slice(0, 7);
  const stats = await (await get(`/admin/stats?m=${month}`)).text();
  const card = (label) => (stats.match(new RegExp(`<small>${label}</small><b>([^<]*)</b>`)) || [])[1];
  ok(card('Unique visitors') === '2', `unique visitors counted (got ${card('Unique visitors')})`);
  ok(card('Page views') === '3', `page views counted, bots/prefetch/admin excluded (got ${card('Page views')})`);
  ok(card('Outbound clicks') === '3', `outbound clicks counted, unknown/bot excluded (got ${card('Outbound clicks')})`);
  ok(stats.includes('YouTube') && stats.includes('Twitch'), 'stats break clicks down by platform');
  ok(stats.includes('youtube.com') && stats.includes('Videos'), 'stats list referrers and top pages');
  ok(!stats.includes('evil.example.com'), 'unknown links are not recorded');
  r = await get(`/admin/stats/export.csv?m=${month}`);
  const csv = await r.text();
  ok(r.status === 200 && csv.includes('page_view') && csv.includes('link_click'), 'CSV export works');
  ok(!/127\.0\.0\.1|::1/.test(csv), 'no IP addresses in exported data');
  r = await get(`/admin/stats/log?m=${month}`);
  const logText = await r.text();
  const logLines = logText.split('\n').filter(Boolean);
  ok(r.status === 200 && logLines.length === 6 && logLines.every((l) => JSON.parse(l).id), `log file holds every event (${logLines.length} lines)`);
  ok((await fetch(base + '/admin/stats')).status === 200 && (await (await fetch(base + '/admin/stats')).text()).includes('Inbox login'), 'stats require login');

  // --- dashboard ties everything together
  const dash = await (await get('/admin')).text();
  ok(dash.includes('Dashboard') && dash.includes('Unread messages') && dash.includes('Visitors this month') && dash.includes('Where people click out'), 'dashboard shows mail, traffic and clicks in one place');
  ok(dash.includes('Brand deal') || dash.includes('Fan'), 'dashboard lists latest messages');

  // --- real-time rig stream
  const liveHdr = { authorization: `Bearer ${RIG}`, 'content-type': 'application/json' };
  const postLive = (o, h = liveHdr) => fetch(base + '/api/rig/live', { method: 'POST', headers: h, body: JSON.stringify(o) });
  ok((await postLive({ cpuLoad: 5 }, { 'content-type': 'application/json' })).status === 401, 'live sample without token rejected');
  ok((await postLive({ cpuLoad: 5 }, { ...liveHdr, authorization: 'Bearer nope-nope-nope-nope-nope-nope' })).status === 401, 'live sample with wrong token rejected');
  const ctl = new AbortController();
  const sse = await fetch(base + '/api/rig/stream', { signal: ctl.signal });
  ok(sse.status === 200 && (sse.headers.get('content-type') || '').startsWith('text/event-stream'), 'event stream opens');
  const reader = sse.body.getReader();
  let sseText = '';
  const pump = (async () => { const dec = new TextDecoder(); try { for (;;) { const { value, done } = await reader.read(); if (done) break; sseText += dec.decode(value); } } catch { /* aborted */ } })();
  r = await postLive({ cpuLoad: 42.46, gpuTemp: 61, gpuLoad: 999, evil: '<script>', ramPct: 'abc', netDown: 12.5 });
  ok(r.status === 200 && (await r.json()).viewers >= 1, 'authorised live sample accepted and reports the viewer count');
  await until(() => sseText.includes('event: live'));
  const ev = (sseText.match(/event: live\ndata: (.*)\n/) || [])[1];
  const sample = ev ? JSON.parse(ev) : {};
  ok(sample.cpuLoad === 42.5 && sample.gpuTemp === 61 && sample.netDown === 12.5, 'viewers receive the live sample instantly');
  ok(!('gpuLoad' in sample) && !('evil' in sample) && !('ramPct' in sample), 'out-of-range and unknown fields are dropped');
  r = await postLive({ cpuLoad: 50 });
  ok(r.status === 429, 'samples faster than 2.5/s are throttled');
  await sleep(500);
  ok((await postLive({ cpuLoad: 50 })).status === 200, 'next sample accepted after the throttle window');
  ok((await postLive({ nothing: 'useful' })).status === 422, 'sample with no valid fields rejected');
  ctl.abort(); await pump;
  const late = await fetch(base + '/api/rig/stream'); const lr = late.body.getReader();
  const first = new TextDecoder().decode((await lr.read()).value) + new TextDecoder().decode((await lr.read()).value);
  ok(first.includes('event: hello') && first.includes('event: live'), 'new viewers get the latest sample immediately');
  await lr.cancel();

  // --- Cloudflare mode: real visitor address comes from CF-Connecting-IP
  const cfPost = (ip) => post('/api/contact', { name: 'Fan', email: 'cf@example.com', message: 'hi', t: Date.now() - 10000 }, { 'cf-connecting-ip': ip });
  let accepted = 0;
  for (let i = 0; i < 7; i++) if ((await (await cfPost('203.0.113.7')).json()).ok) accepted++;
  ok(accepted === 5, `rate limit is per real visitor behind Cloudflare (accepted ${accepted} of 7 from one visitor)`);
  ok((await (await cfPost('203.0.113.8')).json()).ok === true, 'a different visitor behind Cloudflare is not affected');
  r = await cfPost('not-an-ip, 1.2.3.4');
  ok((await r.json()).ok === true, 'a malformed CF-Connecting-IP is ignored instead of trusted');

  // --- PC app connection check (/api/rig/ping)
  const ping = (h) => fetch(base + '/api/rig/ping', { headers: h });
  ok((await ping({})).status === 401, 'ping without token rejected');
  r = await ping({ authorization: `Bearer ${RIG}` });
  const pj = await r.json();
  ok(r.status === 200 && pj.ok === true && pj.domain === 'greysignal.uk', 'ping with the right token confirms the connection');
  const st = await (await get('/admin/settings')).text();
  ok(st.includes('Connect your PC') && st.includes('Create one-time pairing key') && !st.includes('GS1.') && st.includes('Grey Signal') && st.includes('Cloudflare mode is ON') && st.includes('GREY cloud'), 'settings page shows secure pairing help and Cloudflare notes');
  ok(!st.includes('YOUR_SERVER_IP</code><br><small class="hint"></small>'), 'settings page renders DNS notes');

  // --- other admin pages
  ok((await (await get('/admin/settings')).text()).includes('v=DKIM1'), 'settings shows DKIM record');
  ok((await (await get('/admin/compose')).text()).includes('Compose'), 'compose page renders');
  r = await post('/admin/compose', { csrf, from: 'hello@greysignal.uk', to: 'friend@example.net', subject: 'Hello there', body: 'Fresh message' }, authed);
  ok(r.status === 303, 'compose queues a new message');
  ok(!!(await until(() => captured.find((c) => c.rcpt.includes('friend@example.net')))), 'composed message delivered');

  // --- power-cut recovery: wipe the database, keep the logs, restart
  await stop(child);
  for (const f of fs.readdirSync(dataDir).filter((n) => n.startsWith('app.db'))) fs.rmSync(path.join(dataDir, f));
  const logPath = path.join(dataDir, 'logs', `stats-${month}.jsonl`);
  fs.appendFileSync(logPath, '{"id":"half-written-line","ts":17'); // simulate power cut mid-write
  child = await boot();
  ok(log.includes('restored 6 events'), 'stats rebuilt from logs after database loss');
  const lg2 = await login();
  const stats2 = await (await fetch(`${base}/admin/stats?m=${month}`, { headers: { cookie: lg2.cookie } })).text();
  const card2 = (label) => (stats2.match(new RegExp(`<small>${label}</small><b>([^<]*)</b>`)) || [])[1];
  ok(card2('Unique visitors') === '2' && card2('Page views') === '3' && card2('Outbound clicks') === '3', 'restored stats match the originals');
  await visit('/about.html');
  const after = fs.readFileSync(logPath, 'utf8').split('\n').filter(Boolean);
  ok(after.length === 8 && JSON.parse(after[after.length - 1]).p === '/about.html', 'new events append cleanly after a half-written line');

  const lg3 = await login();
  r = await post('/admin/logout', { csrf: (await (await fetch(base + '/admin', { headers: { cookie: lg3.cookie } })).text()).match(/name="csrf" value="([a-f0-9]+)"/)[1] }, { cookie: lg3.cookie });
  ok(r.status === 303, 'logout works');
  ok((await (await fetch(base + '/admin', { headers: { cookie: lg3.cookie } })).text()).includes('Inbox login'), 'session invalid after logout');
} catch (e) {
  console.error('TEST ERROR', e);
  fails++;
} finally {
  await stop(child);
  mx.close();
  try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* temp dir cleanup is best effort */ }
  if (fails) console.log('\n--- server log ---\n' + log);
  console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
  process.exit(fails ? 1 : 0);
}
