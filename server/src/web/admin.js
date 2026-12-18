// Admin area (/admin): login, dashboard, inbox, compose, stats and settings.
import fs from 'node:fs';
import { config } from '../config.js';
import { all, get, now, rateAdd, rateCount, rateHit, run } from '../db.js';
import { dnsChecks } from '../mail/dns-checks.js';
import { DKIM_SELECTOR, dkimPublic, mailMode } from '../mail/outbound.js';
import { createPairingCode, pairedDevices, revokePairedDevice } from '../data/rig.js';
import { liveStatus } from '../data/live.js';
import { exportCsv, logFile, logInfo, monthOf } from '../data/stats.js';
import { EMAIL_RE, cleanText, createThread, listThreads, oneLine, queueMail, unreadCount } from '../data/store.js';
import { renderDashboard } from './dashboard.js';
import { renderStats } from './stats-view.js';
import { PRIVATE, html, json, readForm, redirect, safeEq, send } from './http.js';
import { clearCookie, createSession, destroySession, getSession } from './session.js';
import { kick } from './public.js';
import { e, fmtDate, layout, loginPage } from './views.js';

const FLASH = {
  queued: 'Reply queued. It is being delivered now.', composed: 'Message queued for delivery.', moved: 'Thread moved.',
  deleted: 'Thread deleted.', empty: 'Write a message first.', limit: 'Sending limit reached. Try again later.',
  test: 'Test email queued. Check your inbox shortly.', notest: 'Set FORWARD_TO to send a test.',
};
const n0 = (v) => Number(v || 0).toLocaleString('en-GB');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const flashOf = (url) => (FLASH[url.searchParams.get('m')] ? `<div class="flash" role="status">${e(FLASH[url.searchParams.get('m')])}</div>` : '');
const ctx = (s, extra = {}) => ({ csrf: s.csrf, unread: unreadCount(), ...extra });
const csrfField = (s) => `<input type="hidden" name="csrf" value="${e(s.csrf)}">`;
const folderOf = (f) => (['inbox', 'sent', 'archive', 'trash'].includes(f) ? f : 'inbox');
const monthParam = (url) => (/^\d{4}-\d{2}$/.test(url.searchParams.get('m') || '') ? url.searchParams.get('m') : monthOf(now()));

function listPage(res, s, url) {
  const q = oneLine(url.searchParams.get('q') || '', 100);
  const folder = folderOf(url.searchParams.get('f'));
  const rows = listThreads(folder, q);
  const title = q ? `Search: ${q}` : folder[0].toUpperCase() + folder.slice(1);
  const list = rows.length ? rows.map((t) => `<a class="row" href="/admin/t/${t.id}"><span class="dot${t.unread ? '' : ' off'}"></span>
    <span><b>${e(t.contact_name || t.contact_email)}</b> <small>· ${e(t.subject)}${t.n > 1 ? ` · ${t.n}` : ''}</small><small class="pv">${e((t.preview || '').replace(/\s+/g, ' ').slice(0, 140))}</small></span>
    <small>${e(fmtDate(t.last_at))}</small></a>`).join('')
    : '<p class="hint">Nothing here yet. Messages from the website form and emails to your greysignal.uk addresses land here.</p>';
  html(res, layout(title, `${flashOf(url)}<h1 class="ah1">${e(title)}</h1>${list}`, ctx(s, { folder: q ? '' : folder, q })));
}

function threadPage(res, s, url, id) {
  const t = get('SELECT * FROM threads WHERE id = ?', id);
  if (!t) return html(res, layout('Not found', '<p>Thread not found.</p>', ctx(s)), 404);
  run('UPDATE threads SET unread = 0 WHERE id = ?', id);
  const msgs = all("SELECT * FROM messages WHERE thread_id = ? AND kind = 'mail' ORDER BY created, id", id);
  const bubbles = msgs.map((m) => {
    const out = m.direction === 'out';
    const who = out ? `You (${e(m.from_email)}) → ${e(JSON.parse(m.to_json).join(', '))}` : `${e(m.from_name || m.from_email)} &lt;${e(m.from_email)}&gt;${m.source === 'web' ? ' · website form' : ''}`;
    const st = out ? ` · <span class="st-${e(m.status)}">${e(m.status)}</span>${m.error ? ` — ${e(m.error)}` : ''}` : '';
    return `<div class="bubble${out ? ' out' : ''}"><small>${who} · ${e(fmtDate(m.created))}${st}</small><div class="msg">${e(m.body)}</div>${m.note ? `<small>${e(m.note)}</small>` : ''}</div>`;
  }).join('');
  const sub = /^re:/i.test(t.subject) ? t.subject : `Re: ${t.subject}`;
  const moveBtn = (to, label) => `<form method="post" action="/admin/t/${id}/move">${csrfField(s)}<input type="hidden" name="to" value="${to}"><button class="chip" type="submit">${label}</button></form>`;
  const sel = config.sendFrom.length > 1 ? `<label>From<select name="from">${config.sendFrom.map((a) => `<option>${e(a)}</option>`).join('')}</select></label>` : '';
  html(res, layout(t.subject, `${flashOf(url)}<p><a class="text-link" href="/admin?f=inbox">← Inbox</a></p>
<div class="eyebrow">${e(t.folder)}</div><h1 class="ah1" style="font-size:clamp(28px,5vw,44px)">${e(t.subject)}</h1>
<p class="hint">${e(t.contact_name ? `${t.contact_name} · ` : '')}${e(t.contact_email)}</p>${bubbles}
<form class="form" method="post" action="/admin/t/${id}/reply" style="margin-top:22px">${csrfField(s)}${sel}
<label>Reply to ${e(t.contact_email)} — “${e(sub)}”<textarea name="body" rows="8" required maxlength="20000"></textarea></label>
<div><button class="button" type="submit">Send reply <span class="arrow">↗</span></button></div></form>
<div class="bar">${t.folder !== 'archive' ? moveBtn('archive', 'Archive') : ''}${t.folder !== 'inbox' ? moveBtn('inbox', 'Move to inbox') : ''}${t.folder !== 'trash' ? moveBtn('trash', 'Trash') : ''}
<form method="post" action="/admin/t/${id}/unread">${csrfField(s)}<button class="chip" type="submit">Mark unread</button></form>
${t.folder === 'trash' ? `<form method="post" action="/admin/t/${id}/delete" data-confirm="Delete this thread permanently?">${csrfField(s)}<button class="chip" type="submit">Delete forever</button></form>` : ''}</div>`, ctx(s)));
}

function composePage(res, s, url, err = '') {
  const sel = config.sendFrom.map((a) => `<option>${e(a)}</option>`).join('');
  html(res, layout('Compose', `${flashOf(url)}<h1 class="ah1">Compose</h1>${err ? `<p class="err">${e(err)}</p>` : ''}
<form class="form" method="post" action="/admin/compose">${csrfField(s)}
<label>From<select name="from">${sel}</select></label>
<label>To (comma separated, up to 5)<input name="to" required maxlength="400"></label>
<label>Subject<input name="subject" required maxlength="300"></label>
<label>Message<textarea name="body" rows="10" required maxlength="20000"></textarea></label>
<div><button class="button" type="submit">Send <span class="arrow">↗</span></button></div></form>`, ctx(s, { folder: 'compose' })));
}

const MAIL_LABEL = { cloudflare: 'Cloudflare Email Service', relay: 'SMTP relay', direct: 'Direct delivery from this computer/server' };

async function settingsPage(res, s, url, pairingCode = '') {
  const rec = (type, host, val, note = '') => `<tr><td>${type}</td><td><code>${e(host)}</code></td><td><code class="val">${e(val)}</code>${note ? `<br><small class="hint">${e(note)}</small>` : ''}</td></tr>`;
  const cf = config.cloudflare;
  const table = `<table class="dns"><tr><th>Type</th><th>Host</th><th>Value</th></tr>
${rec('A', '@', 'YOUR_SERVER_IP', cf ? 'Cloudflare: Proxied (orange cloud). Points the site at your server' : 'Points the site at your server')}${rec('A', 'mail', 'YOUR_SERVER_IP', cf ? 'Cloudflare: DNS only (GREY cloud). Email cannot go through Cloudflare\'s proxy' : '')}${rec('A', 'www', 'YOUR_SERVER_IP', cf ? 'Cloudflare: Proxied (orange cloud)' : '')}
${rec('MX', '@', `10 ${config.mailHost}`, 'Where incoming mail is delivered')}${rec('TXT', '@', 'v=spf1 mx ~all', 'SPF: which servers may send for the domain')}
${rec('TXT', `${DKIM_SELECTOR}._domainkey`, `v=DKIM1; k=rsa; p=${dkimPublic()}`, 'DKIM: proves mail really came from you')}
${rec('TXT', '_dmarc', `v=DMARC1; p=quarantine; rua=mailto:${config.fromAddress}`, 'DMARC: tells receivers to junk forgeries')}</table>
<p class="hint"><b>Reverse DNS (PTR):</b> in your VPS provider's panel, set the reverse DNS of the server IP to <code>${e(config.mailHost)}</code>. Big mailbox providers (Gmail, Outlook) expect this.</p>`;
  const ls = liveStatus();
  const rigState = ls.lastAgeSec === null ? '<span class="bad">No PC has connected since the server started</span>'
    : ls.lastAgeSec <= 10 ? `<span class="ok">✓ PC connected, last sample ${ls.lastAgeSec}s ago</span>` : `<span class="bad">PC last seen ${ls.lastAgeSec}s ago</span>`;
  const devices = pairedDevices();
  const deviceList = devices.length ? `<ul>${devices.map((d) => `<li>${e(d.label)} · paired ${e(fmtDate(d.created))}<form method="post" action="/admin/rig-device/${e(d.id)}/revoke" style="display:inline">${csrfField(s)}<button class="chip" type="submit">Revoke</button></form></li>`).join('')}</ul>` : '<p class="hint">No paired PCs yet.</p>';
  const pairPanel = config.siteUrl.startsWith('https://')
    ? `<form method="post" action="/admin/rig-pair">${csrfField(s)}<button class="button" type="submit">Create one-time pairing key</button></form>
${pairingCode ? `<p class="hint">Expires in 10 minutes and can be used once. Copy it into Grey Signal on the PC you want to pair. The PC gets its own revocable credential; this key will not be shown again.</p><code class="val" style="display:block;padding:12px;user-select:all;overflow-wrap:anywhere">${e(pairingCode)}</code>` : ''}`
    : '<p class="bad">Pairing keys are disabled because SITE_URL is not HTTPS. Put the VPS behind Caddy or another trusted HTTPS reverse proxy, set SITE_URL=https://your-domain, and restart.</p>';
  const pcSection = `<h2 class="ah1" style="font-size:30px">Connect your PC</h2>
<p class="hint">Status: ${rigState} · ${n0(ls.viewers)} viewer(s) watching the Rig page right now.</p>
<p class="hint">On the VPS, open the Grey Signal app on your PC, choose <b>VPS / Cloudflare</b>, and paste the one-time pairing key below. Each PC receives its own revocable token.</p>${pairPanel}
<h3>Paired PCs</h3>${deviceList}`;
  const cfSection = cf ? `<p class="hint"><b>Cloudflare mode is ON.</b> Real visitor addresses come from Cloudflare. The web port only accepts Cloudflare traffic, so keep the <b>site</b> records proxied (orange) and the <b>mail</b> record DNS-only (grey).</p>` : '<p class="hint">Using Cloudflare in front of this server? Set <code>CLOUDFLARE=1</code> and see docs/5-self-host-on-a-server.txt.</p>';
  let checks = '';
  if (url.searchParams.get('check')) {
    const res2 = await dnsChecks();
    checks = `<table class="dns"><tr><th>Check</th><th>Result</th></tr>${res2.map((c) => `<tr><td>${e(c.name)}</td><td class="${c.ok ? 'ok' : 'bad'}">${c.ok ? '✓' : '✗'} <small>${e(c.detail)}</small></td></tr>`).join('')}</table>`;
  }
  const net = `<p class="hint"><b>Network lock-down:</b> listening on <code>${e(config.bindAddress)}</code>${config.bindAddress === '127.0.0.1' ? ' (this computer only)' : ''} · allowed host names: ${[...config.allowedHosts].map((h) => `<code>${e(h)}</code>`).join(' ')} · admin restricted to ${config.adminAllowIps.length ? config.adminAllowIps.map((i) => `<code>${e(i)}</code>`).join(' ') : 'any address that has the password'}.</p>`;
  html(res, layout('Settings', `${flashOf(url)}<h1 class="ah1">Settings</h1>
<p class="hint">Domain <b>${e(config.domain)}</b> · Mail host <b>${e(config.mailHost)}</b> · Sending: <b>${e(MAIL_LABEL[mailMode()])}</b> · Copies forwarded to: <b>${e(config.forwardTo || 'not set')}</b></p>${net}
<div class="bar"><a class="button" href="/admin/settings?check=1">Run live checks</a>
<form method="post" action="/admin/test">${csrfField(s)}<button class="chip" type="submit">Send test email to ${e(config.forwardTo || 'FORWARD_TO')}</button></form></div>${checks}
${pcSection}
<h2 class="ah1" style="font-size:30px">DNS records for ${e(config.domain)} (own mail server only)</h2>${cfSection}${table}`, ctx(s, { folder: 'settings' })));
}

export async function handleAdmin(req, res, url, ip) {
  const p = url.pathname;

  if (p === '/admin/login' && req.method === 'POST') {
    const f = await readForm(req, 4096);
    if (rateCount('login', ip, 900) >= 6 || rateCount('login', 'all', 3600) >= 40) return html(res, loginPage('Too many attempts. Wait 15 minutes.'), 429);
    if (config.adminPassword && safeEq(f.password || '', config.adminPassword)) return redirect(res, '/admin', { 'Set-Cookie': createSession(req) });
    rateAdd('login', ip);
    rateAdd('login', 'all');
    await sleep(500); // makes every wrong guess cost time
    return html(res, loginPage('Wrong password.'), 401);
  }

  const s = getSession(req);
  if (!s) return req.method === 'GET' ? html(res, loginPage(), 200) : redirect(res, '/admin');

  if (req.method === 'POST') {
    // same-site requests only: the browser tells us where the request came from, and the form token proves it below
    const site = req.headers['sec-fetch-site'];
    if (site && site !== 'same-origin' && site !== 'none') return send(res, 403, 'Bad origin', PRIVATE);
    const origin = req.headers.origin;
    if (origin) {
      let ok = false;
      try { ok = new URL(origin).host === req.headers.host; } catch { /* "null" and junk origins are refused */ }
      if (!ok) return send(res, 403, 'Bad origin', PRIVATE);
    }
  }

  if (p === '/admin/api/unread') return json(res, { unread: unreadCount() });
  if (p === '/admin' || p === '/admin/') {
    if (!url.searchParams.has('f') && !url.searchParams.has('q')) return html(res, layout('Dashboard', `${flashOf(url)}${renderDashboard()}`, ctx(s, { folder: 'dashboard' })));
    return listPage(res, s, url);
  }
  if (p === '/admin/stats' && req.method === 'GET') return html(res, layout('Stats', renderStats(monthParam(url)), ctx(s, { folder: 'stats' })));
  if (p === '/admin/stats/export.csv' && req.method === 'GET') {
    const m = monthParam(url);
    return send(res, 200, exportCsv(m), { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="greysignal-stats-${m}.csv"`, ...PRIVATE });
  }
  if (p === '/admin/stats/log' && req.method === 'GET') {
    const m = url.searchParams.get('m') || '';
    if (!/^\d{4}-\d{2}$/.test(m) || !logInfo(m)) return send(res, 404, 'No log for that month', PRIVATE);
    return send(res, 200, fs.readFileSync(logFile(m)), { 'Content-Type': 'application/x-ndjson', 'Content-Disposition': `attachment; filename="stats-${m}.jsonl"`, ...PRIVATE });
  }
  if (p === '/admin/compose' && req.method === 'GET') return composePage(res, s, url);
  if (p === '/admin/settings' && req.method === 'GET') return settingsPage(res, s, url);
  const tm = p.match(/^\/admin\/t\/(\d+)$/);
  if (tm && req.method === 'GET') return threadPage(res, s, url, Number(tm[1]));

  if (req.method !== 'POST') return send(res, 404, 'Not found', PRIVATE);
  const f = await readForm(req);
  if (!f.csrf || !safeEq(f.csrf, s.csrf)) return send(res, 403, 'Bad token', PRIVATE);

  if (p === '/admin/rig-pair') {
    if (!config.siteUrl.startsWith('https://')) return settingsPage(res, s, url);
    try {
      const { code } = createPairingCode(config.siteUrl);
      return settingsPage(res, s, url, code);
    } catch (err) {
      console.error('[admin] pairing key creation failed:', err);
      return send(res, 500, 'Could not create pairing key', PRIVATE);
    }
  }
  const revoke = p.match(/^\/admin\/rig-device\/([a-f0-9]{24})\/revoke$/);
  if (revoke) {
    revokePairedDevice(revoke[1]);
    return redirect(res, '/admin/settings');
  }

  if (p === '/admin/logout') {
    destroySession(s);
    return redirect(res, '/admin', { 'Set-Cookie': clearCookie() });
  }
  if (p === '/admin/test') {
    if (!config.forwardTo) return redirect(res, '/admin/settings?m=notest');
    queueMail({ kind: 'notify', from: config.fromAddress, to: [config.forwardTo], subject: '[Grey Signal] Test email', text: 'If you can read this, your site can send email.\n' });
    kick();
    return redirect(res, '/admin/settings?m=test');
  }
  if (p === '/admin/compose') {
    const to = [...new Set(String(f.to || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean))];
    const subject = oneLine(f.subject, 300);
    const body = cleanText(f.body, 20000);
    if (!body || !subject) return composePage(res, s, url, 'Subject and message are required.');
    if (!to.length || to.length > 5 || !to.every((a) => EMAIL_RE.test(a))) return composePage(res, s, url, 'Check the recipient addresses.');
    if (!rateHit('send', 'all', 100, 3600)) return composePage(res, s, url, 'Sending limit reached. Try again later.');
    const from = config.sendFrom.includes(f.from) ? f.from : config.fromAddress;
    const threadId = createThread({ subject, toEmail: to[0] });
    queueMail({ threadId, from, to, subject, text: body });
    kick();
    return redirect(res, `/admin/t/${threadId}?m=composed`);
  }

  const am = p.match(/^\/admin\/t\/(\d+)\/(reply|move|unread|delete)$/);
  if (!am) return send(res, 404, 'Not found', PRIVATE);
  const id = Number(am[1]);
  const t = get('SELECT * FROM threads WHERE id = ?', id);
  if (!t) return send(res, 404, 'Not found', PRIVATE);
  if (am[2] === 'move' && ['inbox', 'archive', 'trash'].includes(f.to)) {
    run('UPDATE threads SET folder = ? WHERE id = ?', f.to, id);
    return redirect(res, f.to === 'inbox' ? `/admin/t/${id}?m=moved` : '/admin?f=inbox&m=moved');
  }
  if (am[2] === 'unread') { run('UPDATE threads SET unread = 1 WHERE id = ?', id); return redirect(res, '/admin?f=inbox'); }
  if (am[2] === 'delete' && t.folder === 'trash') {
    run('DELETE FROM messages WHERE thread_id = ?', id);
    run('DELETE FROM threads WHERE id = ?', id);
    return redirect(res, '/admin?f=trash&m=deleted');
  }
  if (am[2] === 'reply') {
    const body = cleanText(f.body, 20000);
    if (!body) return redirect(res, `/admin/t/${id}?m=empty`);
    if (!rateHit('send', 'all', 100, 3600)) return redirect(res, `/admin/t/${id}?m=limit`);
    const last = get("SELECT message_id, refs FROM messages WHERE thread_id = ? AND direction = 'in' AND kind = 'mail' ORDER BY id DESC LIMIT 1", id);
    const refs = [...(last?.refs ? last.refs.split(' ') : []), ...(last?.message_id ? [last.message_id] : [])].filter(Boolean).slice(-10);
    const from = config.sendFrom.includes(f.from) ? f.from : config.fromAddress;
    const subject = /^re:/i.test(t.subject) ? t.subject : `Re: ${t.subject}`;
    queueMail({ threadId: id, from, to: [t.contact_email], subject, text: body, inReplyTo: last?.message_id || null, refs });
    kick();
    return redirect(res, `/admin/t/${id}?m=queued`);
  }
  return send(res, 404, 'Not found', PRIVATE);
}
