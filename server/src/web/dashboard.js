import { all, get, now } from '../db.js';
import { config } from '../config.js';
import { e, fmtDate } from './views.js';
import { monthOf, monthStats } from '../data/stats.js';
import { listThreads, unreadCount } from '../data/store.js';

const n = (v) => Number(v || 0).toLocaleString('en-GB');

// One-screen overview of the whole app: mail, traffic, outbound clicks and mail-delivery health.
export function renderDashboard() {
  const month = monthOf(now());
  const s = monthStats(month);
  const unread = unreadCount();
  const recent = listThreads('inbox', '').slice(0, 6);
  const health = Object.fromEntries(all("SELECT status, COUNT(*) AS c FROM messages WHERE direction = 'out' AND created > ? GROUP BY status", now() - 7 * 86400).map((r) => [r.status, r.c]));
  const failed = health.failed || 0;
  const queued = (health.queued || 0) + (health.sending || 0);
  const lastSent = get("SELECT created FROM messages WHERE direction = 'out' AND status = 'sent' ORDER BY created DESC LIMIT 1");
  const maxPlat = Math.max(1, ...s.platforms.map((p) => p.clicks));

  const cards = [
    ['Unread messages', n(unread), '<a class="text-link" href="/admin?f=inbox">Open inbox <span>→</span></a>'],
    ['Visitors this month', n(s.totals.visitors), `${n(s.today.visitors)} today`],
    ['Outbound clicks', n(s.totals.clicks), `${n(s.totals.clickers)} people`],
    ['Mail delivery', failed ? `${failed} failed` : queued ? `${queued} sending` : 'OK', failed ? '<a class="text-link" href="/admin?f=sent">Check Sent <span>→</span></a>' : lastSent ? `Last sent ${e(fmtDate(lastSent.created))}` : 'Nothing sent yet'],
  ].map(([k, v, sub]) => `<div class="scard"><small>${k}</small><b>${v}</b><span>${sub}</span></div>`).join('');

  const rows = recent.length ? recent.map((t) => `<a class="row" href="/admin/t/${t.id}"><span class="dot${t.unread ? '' : ' off'}"></span>
    <span><b>${e(t.contact_name || t.contact_email)}</b> <small>· ${e(t.subject)}</small><small class="pv">${e((t.preview || '').replace(/\s+/g, ' ').slice(0, 120))}</small></span><small>${e(fmtDate(t.last_at))}</small></a>`).join('')
    : '<p class="hint">No messages yet. Website form messages and emails to your greysignal.uk addresses will show here.</p>';

  const plats = s.platforms.length
    ? `<div class="hbars">${s.platforms.map((p) => `<div class="hb"><span class="hl">${e(p.platform)}</span><span class="hv"><i style="width:${Math.max(2, Math.round((p.clicks / maxPlat) * 100))}%"></i></span><span class="hn">${n(p.clicks)}</span></div>`).join('')}</div>`
    : '<p class="hint">No outbound clicks yet this month.</p>';

  return `<h1 class="ah1">Dashboard</h1>
<div class="scards">${cards}</div>
<div class="bar"><a class="button" href="/admin/compose">Compose email</a><a class="chip" href="/admin/stats">Full stats</a><a class="chip" href="/admin/settings">DNS &amp; mail setup</a><a class="chip" href="/" target="_blank" rel="noopener">View site ↗</a></div>
<div class="two"><div><h2 class="ah2">Latest messages</h2>${rows}</div>
<div><h2 class="ah2">Where people click out</h2>${plats}
<p class="hint">Mail: <b>${e(config.relayUrl ? 'SMTP relay' : 'direct from this server')}</b> · addresses: ${config.sendFrom.map(e).join(', ')} (any @${e(config.domain)} address is received) · copies go to <b>${e(config.forwardTo || 'nobody (set FORWARD_TO)')}</b></p></div></div>`;
}
