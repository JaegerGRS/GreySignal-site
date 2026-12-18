// Admin area (/admin): login, dashboard, inbox, compose, stats and settings. D1-backed, CSRF-protected.
import { all, first, rateAdd, rateCount, rateHit, run } from './db.js';
import { renderDashboard, renderStats } from './admin-pages.js';
import { mailDriver, processQueue, sendFromList } from './mail.js';
import { createThread, listThreads, queueMail, unreadCount } from './store.js';
import { exportCsv, exportJsonl, importJsonl, monthOf } from './stats.js';
import { layout, loginPage } from './views.js';
import { EMAIL_RE, clientIp, cleanText, e, fmtDate, html, json, now, oneLine, parseCookies, randomHex, readForm, redirect, safeEqual, secure, sha256hex } from './util.js';

const FLASH = {
  queued: 'Reply queued. It is being delivered now.', composed: 'Message queued for delivery.', moved: 'Thread moved.',
  deleted: 'Thread deleted.', empty: 'Write a message first.', limit: 'Sending limit reached. Try again later.',
  test: 'Test email queued. Check your inbox shortly.', notest: 'Set FORWARD_TO to send a test.', imported: 'Log imported.',
};

const uaHash = (request) => sha256hex(request.headers.get('user-agent') || '');
async function getSession(request, env) {
  const sid = parseCookies(request).gs_sid;
  if (!sid || sid.length < 32) return null;
  // a session cookie only works in the browser it was issued to
  return (await first(env, 'SELECT * FROM sessions WHERE id = ? AND exp > ? AND ua = ?', await sha256hex(sid), now(), await uaHash(request))) || null;
}
async function newSessionCookie(env, request, secureCookie) {
  const sid = randomHex(32);
  await run(env, 'INSERT INTO sessions (id, csrf, exp, ua) VALUES (?, ?, ?, ?)', await sha256hex(sid), randomHex(16), now() + 8 * 3600, await uaHash(request));
  return `gs_sid=${sid}; Path=/; HttpOnly; SameSite=Strict; Max-Age=28800${secureCookie ? '; Secure' : ''}`;
}
const clearCookie = (secureCookie) => `gs_sid=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secureCookie ? '; Secure' : ''}`;

const flashOf = (url) => (FLASH[url.searchParams.get('m')] ? `<div class="flash" role="status">${e(FLASH[url.searchParams.get('m')])}</div>` : '');
const csrfField = (s) => `<input type="hidden" name="csrf" value="${e(s.csrf)}">`;
const folderOf = (f) => (['inbox', 'sent', 'archive', 'trash'].includes(f) ? f : 'inbox');
const monthParam = (url, env) => (/^\d{4}-\d{2}$/.test(url.searchParams.get('m') || '') ? url.searchParams.get('m') : monthOf(env, now()));
const ctx = async (env, s, extra = {}) => ({ csrf: s.csrf, unread: await unreadCount(env), ...extra });

async function listPage(env, s, url) {
  const q = oneLine(url.searchParams.get('q') || '', 100);
  const folder = folderOf(url.searchParams.get('f'));
  const rows = await listThreads(env, folder, q);
  const title = q ? `Search: ${q}` : folder[0].toUpperCase() + folder.slice(1);
  const list = rows.length ? rows.map((t) => `<a class="row" href="/admin/t/${t.id}"><span class="dot${t.unread ? '' : ' off'}"></span>
    <span><b>${e(t.contact_name || t.contact_email)}</b> <small>· ${e(t.subject)}${t.n > 1 ? ` · ${t.n}` : ''}</small><small class="pv">${e((t.preview || '').replace(/\s+/g, ' ').slice(0, 140))}</small></span>
    <small>${e(fmtDate(t.last_at))}</small></a>`).join('')
    : '<p class="hint">Nothing here yet. Messages from the website form and emails to your greysignal.uk addresses land here.</p>';
  return html(layout(title, `${flashOf(url)}<h1 class="ah1">${e(title)}</h1>${list}`, await ctx(env, s, { folder: q ? '' : folder, q })));
}

async function threadPage(env, s, url, id) {
  const t = await first(env, 'SELECT * FROM threads WHERE id = ?', id);
  if (!t) return html(layout('Not found', '<p>Thread not found.</p>', await ctx(env, s)), 404);
  await run(env, 'UPDATE threads SET unread = 0 WHERE id = ?', id);
  const msgs = await all(env, "SELECT * FROM messages WHERE thread_id = ? AND kind = 'mail' ORDER BY created, id", id);
  const bubbles = msgs.map((m) => {
    const out = m.direction === 'out';
    const who = out ? `You (${e(m.from_email)}) → ${e(JSON.parse(m.to_json).join(', '))}` : `${e(m.from_name || m.from_email)} &lt;${e(m.from_email)}&gt;${m.source === 'web' ? ' · website form' : ''}`;
    const st = out ? ` · <span class="st-${e(m.status)}">${e(m.status)}</span>${m.error ? ` — ${e(m.error)}` : ''}` : '';
    return `<div class="bubble${out ? ' out' : ''}"><small>${who} · ${e(fmtDate(m.created))}${st}</small><div class="msg">${e(m.body)}</div>${m.note ? `<small>${e(m.note)}</small>` : ''}</div>`;
  }).join('');
  const sub = /^re:/i.test(t.subject) ? t.subject : `Re: ${t.subject}`;
  const moveBtn = (to, label) => `<form method="post" action="/admin/t/${id}/move">${csrfField(s)}<input type="hidden" name="to" value="${to}"><button class="chip" type="submit">${label}</button></form>`;
  const from = sendFromList(env);
  const sel = from.length > 1 ? `<label>From<select name="from">${from.map((a) => `<option>${e(a)}</option>`).join('')}</select></label>` : '';
  return html(layout(t.subject, `${flashOf(url)}<p><a class="text-link" href="/admin?f=inbox">← Inbox</a></p>
<div class="eyebrow">${e(t.folder)}</div><h1 class="ah1" style="font-size:clamp(28px,5vw,44px)">${e(t.subject)}</h1>
<p class="hint">${e(t.contact_name ? `${t.contact_name} · ` : '')}${e(t.contact_email)}</p>${bubbles}
<form class="form" method="post" action="/admin/t/${id}/reply" style="margin-top:22px">${csrfField(s)}${sel}
<label>Reply to ${e(t.contact_email)} — “${e(sub)}”<textarea name="body" rows="8" required maxlength="20000"></textarea></label>
<div><button class="button" type="submit">Send reply <span class="arrow">↗</span></button></div></form>
<div class="bar">${t.folder !== 'archive' ? moveBtn('archive', 'Archive') : ''}${t.folder !== 'inbox' ? moveBtn('inbox', 'Move to inbox') : ''}${t.folder !== 'trash' ? moveBtn('trash', 'Trash') : ''}
<form method="post" action="/admin/t/${id}/unread">${csrfField(s)}<button class="chip" type="submit">Mark unread</button></form>
${t.folder === 'trash' ? `<form method="post" action="/admin/t/${id}/delete" data-confirm="Delete this thread permanently?">${csrfField(s)}<button class="chip" type="submit">Delete forever</button></form>` : ''}</div>`, await ctx(env, s)));
}

async function composePage(env, s, url, err = '') {
  const sel = sendFromList(env).map((a) => `<option>${e(a)}</option>`).join('');
  return html(layout('Compose', `${flashOf(url)}<h1 class="ah1">Compose</h1>${err ? `<p class="err">${e(err)}</p>` : ''}
<form class="form" method="post" action="/admin/compose">${csrfField(s)}
<label>From<select name="from">${sel}</select></label>
<label>To (comma separated, up to 5)<input name="to" required maxlength="400"></label>
<label>Subject<input name="subject" required maxlength="300"></label>
<label>Message<textarea name="body" rows="10" required maxlength="20000"></textarea></label>
<div><button class="button" type="submit">Send <span class="arrow">↗</span></button></div></form>`, await ctx(env, s, { folder: 'compose' })));
}

async function settingsPage(env, s, url, hubStatus) {
  const rec = (type, host, val, note = '') => `<tr><td>${type}</td><td><code>${e(host)}</code></td><td><code class="val">${e(val)}</code>${note ? `<br><small class="hint">${e(note)}</small>` : ''}</td></tr>`;
  const driver = mailDriver(env);
  const ok = (v, good, bad) => (v ? `<span class="ok">✓ ${good}</span>` : `<span class="bad">✗ ${bad}</span>`);
  const status = `<table class="dns"><tr><th>Check</th><th>Status</th></tr>
<tr><td>Outgoing email</td><td>${ok(driver !== 'none', `sending with <b>${e(driver)}</b>`, 'not configured: add the EMAIL binding (Cloudflare Email Service) or RESEND_API_KEY')}</td></tr>
<tr><td>Copy of every message goes to</td><td>${ok(env.FORWARD_TO, 'FORWARD_TO is set', 'FORWARD_TO is not set (secret)')}</td></tr>
<tr><td>Admin password</td><td>${ok(env.ADMIN_PASSWORD && env.ADMIN_PASSWORD.length >= 12, 'set', 'ADMIN_PASSWORD missing or shorter than 12 characters')}</td></tr>
<tr><td>PC app token</td><td>${ok(env.RIG_TOKEN && env.RIG_TOKEN.length >= 24, 'RIG_TOKEN is set', 'RIG_TOKEN missing or shorter than 24 characters')}</td></tr></table>`;
  const ls = hubStatus;
  const rigState = !env.RIG_TOKEN || env.RIG_TOKEN.length < 24 ? '<span class="bad">RIG_TOKEN is not set (or shorter than 24 characters)</span>'
    : ls.lastAgeSec === null ? '<span class="bad">No PC has connected recently</span>'
    : ls.lastAgeSec <= 10 ? `<span class="ok">✓ PC connected, last sample ${ls.lastAgeSec}s ago</span>` : `<span class="bad">PC last seen ${ls.lastAgeSec}s ago</span>`;
  const pcCmd = env.RIG_TOKEN ? `GS1.${btoa(JSON.stringify({ u: env.SITE_URL, t: env.RIG_TOKEN })).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}` : 'Set the RIG_TOKEN secret first';
  return html(layout('Settings', `${flashOf(url)}<h1 class="ah1">Settings</h1>
<p class="hint">Domain <b>${e(env.DOMAIN)}</b> · Running on <b>Cloudflare Workers</b> · Send as: <b>${e(sendFromList(env).join(', '))}</b></p>
<div class="bar"><form method="post" action="/admin/test">${csrfField(s)}<button class="chip" type="submit">Send test email to ${e(env.FORWARD_TO ? 'FORWARD_TO' : 'FORWARD_TO (not set)')}</button></form></div>
${status}
<h2 class="ah1" style="font-size:30px">Connect your PC</h2>
<p class="hint">Status: ${rigState} · ${Number(ls.viewers || 0)} viewer(s) watching the Rig page right now.</p>
<p class="hint">This legacy Worker connection code is for compatible rig clients. The lightweight Windows Grey Signal companion in this project pairs to the Ubuntu VPS using a one-time GSP1 key; it does not connect directly to this Worker.</p>
<code class="val" style="display:block;padding:12px;border:1px solid var(--line);background:#141517">${e(pcCmd)}</code>
<p class="hint">Keep this code private: it is what allows your PC to publish to the site.</p>
<h2 class="ah1" style="font-size:30px">Email setup (Cloudflare)</h2>
<p class="hint">Cloudflare dashboard &gt; Email &gt; Email Routing: enable it for <b>${e(env.DOMAIN)}</b> (Cloudflare adds the MX and SPF records for you), add your Gmail as a verified destination, then create a <b>catch-all</b> rule with action <b>Send to a Worker</b> and pick this Worker. Outgoing email: Email &gt; Email Sending, onboard the domain (Cloudflare adds DKIM). No DNS records need to be copied by hand.</p>`, await ctx(env, s, { folder: 'settings' })));
}

export async function handleAdmin(request, env, ctxw, url, hub) {
  const p = url.pathname;
  const ip = clientIp(request);
  const secureCookie = url.protocol === 'https:';

  if (p === '/admin/login' && request.method === 'POST') {
    const f = await readForm(request, 4096);
    if (!env.ADMIN_PASSWORD || env.ADMIN_PASSWORD.length < 12) return html(loginPage(env.DOMAIN, 'Admin password is not configured (ADMIN_PASSWORD secret, 12+ characters).'), 503);
    if ((await rateCount(env, 'login', ip, 900)) >= 6 || (await rateCount(env, 'login', 'all', 3600)) >= 40) return html(loginPage(env.DOMAIN, 'Too many attempts. Wait 15 minutes.'), 429);
    if (await safeEqual(f.password || '', env.ADMIN_PASSWORD)) return redirect('/admin', { 'Set-Cookie': await newSessionCookie(env, request, secureCookie) });
    await rateAdd(env, 'login', ip);
    await rateAdd(env, 'login', 'all');
    return html(loginPage(env.DOMAIN, 'Wrong password.'), 401);
  }

  const s = await getSession(request, env);
  if (!s) return request.method === 'GET' ? html(loginPage(env.DOMAIN)) : redirect('/admin');

  if (request.method === 'POST') {
    const site = request.headers.get('sec-fetch-site');
    if (site && site !== 'same-origin' && site !== 'none') return secure(new Response('Bad origin', { status: 403 }));
    const origin = request.headers.get('origin');
    let originOk = !origin;
    try { if (origin) originOk = new URL(origin).host === url.host; } catch { /* junk origins are refused */ }
    if (!originOk) return secure(new Response('Bad origin', { status: 403 }));
  }

  if (p === '/admin/api/unread') return json({ unread: await unreadCount(env) });
  if (p === '/admin' || p === '/admin/') {
    if (!url.searchParams.has('f') && !url.searchParams.has('q')) return html(layout('Dashboard', `${flashOf(url)}${await renderDashboard(env)}`, await ctx(env, s, { folder: 'dashboard' })));
    return listPage(env, s, url);
  }
  if (p === '/admin/stats' && request.method === 'GET') return html(layout('Stats', (await renderStats(env, monthParam(url, env))).replace('__CSRF__', e(s.csrf)), await ctx(env, s, { folder: 'stats' })));
  if (p === '/admin/stats/export.csv' && request.method === 'GET') {
    const m = monthParam(url, env);
    return secure(new Response(await exportCsv(env, m), { headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="greysignal-stats-${m}.csv"`, 'Cache-Control': 'no-store' } }));
  }
  if (p === '/admin/stats/log' && request.method === 'GET') {
    const m = monthParam(url, env);
    return secure(new Response(await exportJsonl(env, m), { headers: { 'Content-Type': 'application/x-ndjson', 'Content-Disposition': `attachment; filename="stats-${m}.jsonl"`, 'Cache-Control': 'no-store' } }));
  }
  if (p === '/admin/compose' && request.method === 'GET') return composePage(env, s, url);
  if (p === '/admin/settings' && request.method === 'GET') return settingsPage(env, s, url, await hub('/status'));
  const tm = p.match(/^\/admin\/t\/(\d+)$/);
  if (tm && request.method === 'GET') return threadPage(env, s, url, Number(tm[1]));

  if (request.method !== 'POST') return secure(new Response('Not found', { status: 404 }));
  const f = await readForm(request, 400000);
  if (!f.csrf || !(await safeEqual(f.csrf, s.csrf))) return secure(new Response('Bad token', { status: 403 }));

  if (p === '/admin/logout') {
    await run(env, 'DELETE FROM sessions WHERE id = ?', s.id);
    return redirect('/admin', { 'Set-Cookie': clearCookie(secureCookie) });
  }
  if (p === '/admin/test') {
    if (!env.FORWARD_TO) return redirect('/admin/settings?m=notest');
    await queueMail(env, { kind: 'notify', from: env.FROM_ADDRESS, to: [env.FORWARD_TO.trim().toLowerCase()], subject: '[Grey Signal] Test email', text: 'If you can read this, your site can send email.\n' });
    ctxw.waitUntil(processQueue(env));
    return redirect('/admin/settings?m=test');
  }
  if (p === '/admin/stats/import') {
    await importJsonl(env, String(f.log || ''));
    return redirect('/admin/stats?m=imported');
  }
  if (p === '/admin/compose') {
    const to = [...new Set(String(f.to || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean))];
    const subject = oneLine(f.subject, 300);
    const body = cleanText(f.body, 20000);
    if (!body || !subject) return composePage(env, s, url, 'Subject and message are required.');
    if (!to.length || to.length > 5 || !to.every((a) => EMAIL_RE.test(a))) return composePage(env, s, url, 'Check the recipient addresses.');
    if (!(await rateHit(env, 'send', 'all', 100, 3600))) return composePage(env, s, url, 'Sending limit reached. Try again later.');
    const from = sendFromList(env).includes(f.from) ? f.from : env.FROM_ADDRESS;
    const threadId = await createThread(env, { subject, toEmail: to[0] });
    await queueMail(env, { threadId, from, to, subject, text: body });
    ctxw.waitUntil(processQueue(env));
    return redirect(`/admin/t/${threadId}?m=composed`);
  }

  const am = p.match(/^\/admin\/t\/(\d+)\/(reply|move|unread|delete)$/);
  if (!am) return secure(new Response('Not found', { status: 404 }));
  const id = Number(am[1]);
  const t = await first(env, 'SELECT * FROM threads WHERE id = ?', id);
  if (!t) return secure(new Response('Not found', { status: 404 }));
  if (am[2] === 'move' && ['inbox', 'archive', 'trash'].includes(f.to)) {
    await run(env, 'UPDATE threads SET folder = ? WHERE id = ?', f.to, id);
    return redirect(f.to === 'inbox' ? `/admin/t/${id}?m=moved` : '/admin?f=inbox&m=moved');
  }
  if (am[2] === 'unread') { await run(env, 'UPDATE threads SET unread = 1 WHERE id = ?', id); return redirect('/admin?f=inbox'); }
  if (am[2] === 'delete' && t.folder === 'trash') {
    await env.DB.batch([env.DB.prepare('DELETE FROM messages WHERE thread_id = ?').bind(id), env.DB.prepare('DELETE FROM threads WHERE id = ?').bind(id)]);
    return redirect('/admin?f=trash&m=deleted');
  }
  if (am[2] === 'reply') {
    const body = cleanText(f.body, 20000);
    if (!body) return redirect(`/admin/t/${id}?m=empty`);
    if (!(await rateHit(env, 'send', 'all', 100, 3600))) return redirect(`/admin/t/${id}?m=limit`);
    const last = await first(env, "SELECT message_id, refs FROM messages WHERE thread_id = ? AND direction = 'in' AND kind = 'mail' ORDER BY id DESC LIMIT 1", id);
    const refs = [...(last?.refs ? last.refs.split(' ') : []), ...(last?.message_id ? [last.message_id] : [])].filter(Boolean).slice(-10);
    const from = sendFromList(env).includes(f.from) ? f.from : env.FROM_ADDRESS;
    const subject = /^re:/i.test(t.subject) ? t.subject : `Re: ${t.subject}`;
    await queueMail(env, { threadId: id, from, to: [t.contact_email], subject, text: body, inReplyTo: last?.message_id || null, refs });
    ctxw.waitUntil(processQueue(env));
    return redirect(`/admin/t/${id}?m=queued`);
  }
  return secure(new Response('Not found', { status: 404 }));
}
