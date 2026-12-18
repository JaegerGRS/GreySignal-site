import { e } from './views.js';
import { allTimeViews, availableMonths, logInfo, monthStats, monthlyHistory } from '../data/stats.js';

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
    const vh = Math.round((r.views / max) * H);
    const uh = Math.round((r.visitors / max) * H);
    const x = (d - 1) * bw;
    out += `<g><title>${d} ${e(monthLabel(month))}: ${n(r.visitors)} visitors, ${n(r.views)} views, ${n(r.clicks)} link clicks</title>`
      + `<rect x="${x + 1}" y="${H - vh}" width="${bw - 2}" height="${vh}" class="c-views"/><rect x="${x + 1}" y="${H - uh}" width="${bw - 2}" height="${uh}" class="c-vis"/>`
      + `${d === 1 || d % 5 === 0 ? `<text x="${x + bw / 2}" y="${H + 15}" text-anchor="middle">${d}</text>` : ''}</g>`;
  }
  return `${out}</svg><p class="hint"><i class="sw sv"></i> Unique visitors &nbsp; <i class="sw sp"></i> Page views</p>`;
}

export function renderStats(month) {
  const s = monthStats(month);
  const t = s.totals;
  const months = availableMonths();
  const hist = monthlyHistory();
  const log = logInfo(month);
  const sel = `<form class="bar" method="get" action="/admin/stats"><label class="inl">Month <select name="m">${months.map((m) => `<option value="${m}"${m === month ? ' selected' : ''}>${e(monthLabel(m))}</option>`).join('')}</select></label>
    <button class="chip" type="submit">Show</button>
    <a class="chip" href="/admin/stats/export.csv?m=${month}">Download CSV</a>${log ? `<a class="chip" href="/admin/stats/log?m=${month}">Download log</a>` : ''}</form>`;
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
<table class="dns"><tr><th>When</th><th>Platform</th><th>Link</th><th>From page</th></tr>${s.recent.length ? s.recent.map((r) => `<tr><td>${e(new Date(r.ts * 1000).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }))}</td><td>${e(r.platform)}</td><td><code>${e(r.url)}</code></td><td>${e(pageName(r.path))}</td></tr>`).join('') : '<tr><td colspan="4">Nothing yet.</td></tr>'}</table>
<p class="hint"><b>Privacy &amp; safety:</b> no cookies and no IP addresses are stored; each visitor is an irreversible hash that resets every month, and bots plus your own logged-in visits are excluded. "Unique visitors" are people per month, so months do not add up to a yearly total.
Every event is saved to <code>data/logs/stats-${e(month)}.jsonl</code> and flushed to disk immediately${log ? ` (${n(log.lines)} events, ${n(Math.round(log.bytes / 1024))} KB)` : ''}. After a power cut the database is rebuilt from these logs when the server starts. All-time page views: ${n(allTimeViews())}.</p>`;
}
