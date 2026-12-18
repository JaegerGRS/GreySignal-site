// Admin pages that are mostly data tables: stats and the dashboard overview.
import { all, first } from './db.js';
import { e, fmtDate, now } from './util.js';
import { allTimeViews, availableMonths, dayOf, monthEventCount, monthOf, monthStats, monthlyHistory } from './stats.js';
import { listThreads, unreadCount } from './store.js';

const n = (v) => Number(v || 0).toLocaleString('en-GB');
const pageName = (p) => (p === '/' ? 'Home' : p.replace(/^\//, '').replace(/\.html$/, '').replace(/^./, (c) => c.toUpperCase()));
const monthLabel = (m) => new Date(`${m}-01T12:00:00Z`).toLocaleString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });

function bars(rows, max, label, val, sub) {
  if (!rows.length) return '<p class="hint">No data yet.</p>';
  return `<div class="hbars">${rows.map((r) => `<div class="hb"><span class="hl">${label(r)}</span><span class="hv"><i style="width:${Math.max(2, Math.round((val(r) / max) * 100))}%"></i></span><span class="hn">${n(val(r))}${sub ? ` <small>${sub(r)}</small>` : ''}</span></div>`).join('')}</div>`;
}

function chart(month, daily) {
  const [y, m] = month.split('-').map(Number);
  const days = new Date(y, m, 0).getDate();
  const by = new Map(daily.map((d) => [d.day, d]));
  const max = Math.max(1, ...daily.map((d) => d.views || 0));
  const W = 900, H = 150, bw = W / days;
  let out = `<svg class="chart" viewBox="0 0 ${W} ${H + 22}" role="img" aria-label="Daily visitors and page views">`;
  for (let d = 1; d <= days; d++) {
    const key = `${month}-${String(d).padStart(2, '0')}`;
    const r = by.get(key) || { views: 0, visitors: 0, clicks: 0 };
    const vh = Math.round(((r.views || 0) / max) * H);
    const uh = Math.round(((r.visitors || 0) / max) * H);
    const x = (d - 1) * bw;
    out += `<g><title>${d} ${e(monthLabel(month))}: ${n(r.visitors)} visitors, ${n(r.views)} views, ${n(r.clicks)} link clicks</title>`
      + `<rect x="${x + 1}" y="${H - vh}" width="${bw - 2}" height="${vh}" class="c-views"/><rect x="${x + 1}" y="${H - uh}" width="${bw - 2}" height="${uh}" class="c-vis"/>`
      + `${d === 1 || d % 5 === 0 ? `<text x="${x + bw / 2}" y="${H + 15}" text-anchor="middle">${d}</text>` : ''}</g>`;
  }
  return `${out}</svg><p class="hint"><i class="sw sv"></i> Unique visitors &nbsp; <i class="sw sp"></i> Page views</p>`;
}

export async function renderStats(env, month) {
  const [s, months, hist, events, allTime] = await Promise.all([monthStats(env, month), availableMonths(env), monthlyHistory(env), monthEventCount(env, month), allTimeViews(env)]);
  const t = s.totals;
  const sel = `<form class="bar" method="get" action="/admin/stats"><label class="inl">Month <select name="m">${months.map((m) => `<option value="${m}"${m === month ? ' selected' : ''}>${e(monthLabel(m))}</option>`).join('')}</select></label>
    <button class="chip" type="submit">Show</button>
    <a class="chip" href="/admin/stats/export.csv?m=${month}">Download CSV</a><a class="chip" href="/admin/stats/log?m=${month}">Download log</a></form>`;
  const maxPlat = Math.max(1, ...s.platforms.map((p) => p.clicks));
  const maxPage = Math.max(1, ...s.pages.map((p) => p.views));
  const maxRef = Math.max(1, ...s.referrers.map((p) => p.views), s.direct);
  const rate = t.visitors ? Math.round((t.clickers / t.visitors) * 100) : 0;
  const cards = [
    ['Unique visitors', n(t.visitors), `${n(s.today.visitors)} today`],
    ['Page views', n(t.views), `${n(s.today.views)} today`],
    ['Outbound clicks', n(t.clicks), `${n(t.clickers)} people`],
    ['Visitors who clicked out', `${rate}%`, 'of unique visitors'],
  ].map(([k, v, sub]) => `<div class="scard"><small>${k}</small><b>${v}</b><span>${sub}</span></div>`).join('');

  return `<h1 class="ah1">Stats</h1>${sel}
<div class="scards">${cards}</div>
<h2 class="ah2">Daily — ${e(monthLabel(month))}</h2>${chart(month, s.daily)}
<h2 class="ah2">Where people go next</h2>
<p class="hint">Clicks on links that leave the site, counted by platform.</p>
${bars(s.platforms, maxPlat, (r) => e(r.platform), (r) => r.clicks, (r) => `${n(r.people)} people`)}
<table class="dns"><tr><th>Link</th><th>Platform</th><th>Clicks</th><th>People</th></tr>${s.links.length ? s.links.map((l) => `<tr><td><code>${e(l.url)}</code></td><td>${e(l.platform)}</td><td>${n(l.clicks)}</td><td>${n(l.people)}</td></tr>`).join('') : '<tr><td colspan="4">No outbound clicks yet.</td></tr>'}</table>
<div class="two"><div><h2 class="ah2">Top pages</h2>${bars(s.pages, maxPage, (r) => e(pageName(r.path)), (r) => r.views, (r) => `${n(r.visitors)} visitors`)}</div>
<div><h2 class="ah2">Where visitors come from</h2>${bars([{ referrer: 'Direct / unknown', views: s.direct }, ...s.referrers].filter((r) => r.views), maxRef, (r) => e(r.referrer), (r) => r.views)}</div></div>
<h2 class="ah2">Monthly visitors</h2>
<table class="dns"><tr><th>Month</th><th>Unique visitors</th><th>Page views</th><th>Outbound clicks</th></tr>${hist.length ? hist.map((h) => `<tr><td><a class="text-link" href="/admin/stats?m=${h.month}">${e(monthLabel(h.month))}</a></td><td>${n(h.visitors)}</td><td>${n(h.views)}</td><td>${n(h.clicks)}</td></tr>`).join('') : '<tr><td colspan="4">No traffic recorded yet.</td></tr>'}</table>
<h2 class="ah2">Latest outbound clicks</h2>
<table class="dns"><tr><th>When</th><th>Platform</th><th>Link</th><th>From page</th></tr>${s.recent.length ? s.recent.map((r) => `<tr><td>${e(fmtDate(r.ts))}</td><td>${e(r.platform)}</td><td><code>${e(r.url)}</code></td><td>${e(pageName(r.path))}</td></tr>`).join('') : '<tr><td colspan="4">Nothing yet.</td></tr>'}</table>
<form class="form panel" method="post" action="/admin/stats/import" enctype="application/x-www-form-urlencoded" style="margin-top:22px">
<input type="hidden" name="csrf" value="__CSRF__"><label>Import saved log lines (paste the contents of a stats-YYYY-MM.jsonl from the old server; duplicates are skipped)<textarea name="log" rows="3" maxlength="200000"></textarea></label>
<div><button class="chip" type="submit">Import</button></div></form>
<p class="hint"><b>Privacy &amp; safety:</b> no cookies and no IP addresses are stored; each visitor is an irreversible hash that resets every month, and bots plus your own logged-in visits are excluded. "Unique visitors" are people per month, so months do not add up to a yearly total.
Every event is saved in Cloudflare D1 (${n(events)} events this month). D1 keeps 30 days of point-in-time backups (Time Travel), and you can download the full log or CSV above at any time. All-time page views: ${n(allTime)}.</p>`;
}

export async function renderDashboard(env) {
  const month = monthOf(env, now());
  const [s, unread, recent, health, lastSent] = await Promise.all([
    monthStats(env, month), unreadCount(env), listThreads(env, 'inbox', ''),
    all(env, "SELECT status, COUNT(*) AS c FROM messages WHERE direction = 'out' AND created > ? GROUP BY status", now() - 7 * 86400),
    first(env, "SELECT created FROM messages WHERE direction = 'out' AND status = 'sent' ORDER BY created DESC LIMIT 1"),
  ]);
  const h = Object.fromEntries(health.map((r) => [r.status, r.c]));
  const failed = h.failed || 0;
  const queued = (h.queued || 0) + (h.sending || 0);
  const maxPlat = Math.max(1, ...s.platforms.map((p) => p.clicks));
  const cards = [
    ['Unread messages', n(unread), '<a class="text-link" href="/admin?f=inbox">Open inbox <span>→</span></a>'],
    ['Visitors this month', n(s.totals.visitors), `${n(s.today.visitors)} today`],
    ['Outbound clicks', n(s.totals.clicks), `${n(s.totals.clickers)} people`],
    ['Mail delivery', failed ? `${failed} failed` : queued ? `${queued} sending` : 'OK', failed ? '<a class="text-link" href="/admin?f=sent">Check Sent <span>→</span></a>' : lastSent ? `Last sent ${e(fmtDate(lastSent.created))}` : 'Nothing sent yet'],
  ].map(([k, v, sub]) => `<div class="scard"><small>${k}</small><b>${v}</b><span>${sub}</span></div>`).join('');
  const rows = recent.length ? recent.slice(0, 6).map((t) => `<a class="row" href="/admin/t/${t.id}"><span class="dot${t.unread ? '' : ' off'}"></span>
    <span><b>${e(t.contact_name || t.contact_email)}</b> <small>· ${e(t.subject)}</small><small class="pv">${e((t.preview || '').replace(/\s+/g, ' ').slice(0, 120))}</small></span><small>${e(fmtDate(t.last_at))}</small></a>`).join('')
    : '<p class="hint">No messages yet. Website form messages and emails to your greysignal.uk addresses will show here.</p>';
  const plats = s.platforms.length
    ? `<div class="hbars">${s.platforms.map((p) => `<div class="hb"><span class="hl">${e(p.platform)}</span><span class="hv"><i style="width:${Math.max(2, Math.round((p.clicks / maxPlat) * 100))}%"></i></span><span class="hn">${n(p.clicks)}</span></div>`).join('')}</div>`
    : '<p class="hint">No outbound clicks yet this month.</p>';
  return `<h1 class="ah1">Dashboard</h1>
<div class="scards">${cards}</div>
<div class="bar"><a class="button" href="/admin/compose">Compose email</a><a class="chip" href="/admin/stats">Full stats</a><a class="chip" href="/admin/settings">Setup &amp; PC connection</a><a class="chip" href="/" target="_blank" rel="noopener">View site ↗</a></div>
<div class="two"><div><h2 class="ah2">Latest messages</h2>${rows}</div>
<div><h2 class="ah2">Where people click out</h2>${plats}
<p class="hint">Runs on Cloudflare · copies go to <b>${e(env.FORWARD_TO ? 'your forwarding address' : 'nobody (set FORWARD_TO)')}</b></p></div></div>`;
}
export { dayOf };
