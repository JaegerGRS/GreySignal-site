// Visitor and click statistics, stored in D1 (durable and replicated; D1 Time Travel can restore any point in the last 30 days).
// The Node app's JSONL logs can be imported through Admin > Stats > Import, and exported back out the same way.
import { all, first, getSetting, run, setSetting, stmt } from './db.js';
import { hmacHex, now, randomHex } from './util.js';

export const BOT_RE = /bot|crawl|spider|slurp|facebookexternalhit|headless|curl\/|wget|python-requests|httpclient|monitor|uptime|preview|lighthouse|go-http|node-fetch|axios|okhttp|scrapy/i;
// Real browsers all identify as Mozilla/5.0; anything else (scripts, uptime checkers) is not a visitor.
export const isBrowser = (ua) => /^Mozilla\//.test(ua);

const PLATFORMS = [
  [/(^|\.)(youtube\.com|youtu\.be)$/, 'YouTube'], [/(^|\.)twitch\.tv$/, 'Twitch'], [/(^|\.)(x\.com|twitter\.com)$/, 'X / Twitter'],
  [/(^|\.)instagram\.com$/, 'Instagram'], [/(^|\.)tiktok\.com$/, 'TikTok'], [/(^|\.)(discord\.gg|discord\.com)$/, 'Discord'],
  [/(^|\.)(facebook\.com|fb\.com)$/, 'Facebook'], [/(^|\.)reddit\.com$/, 'Reddit'], [/(^|\.)kick\.com$/, 'Kick'],
  [/(^|\.)(steamcommunity\.com|steampowered\.com)$/, 'Steam'], [/(^|\.)bsky\.app$/, 'Bluesky'], [/(^|\.)threads\.net$/, 'Threads'],
  [/(^|\.)patreon\.com$/, 'Patreon'], [/(^|\.)ko-fi\.com$/, 'Ko-fi'],
];
export const platformOf = (host) => (PLATFORMS.find(([re]) => re.test(host)) || [, 'Other'])[1];

const fmtCache = new Map();
function dayOf(env, ts) {
  const tz = env.STATS_TZ || 'Europe/London';
  let f = fmtCache.get(tz);
  if (!f) { f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }); fmtCache.set(tz, f); }
  return f.format(new Date(ts * 1000));
}
export const monthOf = (env, ts) => dayOf(env, ts).slice(0, 7);

// Per-install secret kept in D1, so visitor hashes stay stable. No cookies and no stored IPs: a visitor is an
// HMAC of ip+browser+month, which cannot be reversed or followed across months.
let secretCache = null;
async function secret(env) {
  if (secretCache) return secretCache;
  let s = await getSetting(env, 'stats_secret');
  if (!s) {
    await run(env, 'INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)', 'stats_secret', randomHex(24));
    s = await getSetting(env, 'stats_secret');
  }
  secretCache = s;
  return s;
}
const visitorHash = async (env, ip, ua, month) => (await hmacHex(await secret(env), `${ip}|${ua}|${month}`)).slice(0, 16);

const insertSql = 'INSERT OR IGNORE INTO hits (id, ts, day, month, kind, path, visitor, referrer, url, host, platform) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)';
const insertHit = (env, h) => run(env, insertSql, h.id, h.ts, dayOf(env, h.ts), monthOf(env, h.ts), h.k, h.p || '', h.v, h.r || '', h.u || '', h.h || '', h.pl || '');
const newId = (ts) => `${ts}-${randomHex(4)}`;

export async function recordView(env, { path, referrer, ip, ua }) {
  const ts = now();
  let r = '';
  try {
    if (referrer) { const h = new URL(referrer).hostname.replace(/^www\./, ''); if (h !== env.DOMAIN) r = h; }
  } catch { /* ignore a bad referrer */ }
  await insertHit(env, { id: newId(ts), ts, k: 'view', p: path.slice(0, 200), v: await visitorHash(env, ip, ua, monthOf(env, ts)), r: r.slice(0, 120) });
}

export async function recordClick(env, { url, host, page, ip, ua }) {
  const ts = now();
  await insertHit(env, { id: newId(ts), ts, k: 'click', p: page.slice(0, 200), v: await visitorHash(env, ip, ua, monthOf(env, ts)), u: url.slice(0, 400), h: host, pl: platformOf(host) });
}

// ---------- known outbound links: only links that really exist on the site are counted ----------
export const normUrl = (u) => { try { const x = new URL(u); x.hash = ''; return x.toString(); } catch { return ''; } };
const PAGES = ['/index.html', '/videos.html', '/ops.html', '/rig.html', '/about.html', '/contact.html', '/guides.html', '/store.html'];
let known = { at: 0, set: new Set() };
export async function knownLinks(env, origin) {
  if (Date.now() - known.at < 600000 && known.set.size) return known.set;
  const set = new Set();
  await Promise.all(PAGES.map(async (p) => {
    try {
      const text = await (await env.ASSETS.fetch(new Request(origin + p))).text();
      for (const m of text.matchAll(/href="(https?:\/\/[^"]+)"/g)) { const u = normUrl(m[1].replace(/&amp;/g, '&')); if (u) set.add(u); }
    } catch { /* page unreadable: skip */ }
  }));
  known = { at: Date.now(), set };
  return set;
}

// ---------- reading ----------
export async function availableMonths(env) {
  const set = new Set([monthOf(env, now()), ...(await all(env, 'SELECT DISTINCT month FROM hits')).map((r) => r.month)]);
  return [...set].sort().reverse();
}

export async function monthStats(env, month) {
  const q = (sql) => stmt(env, sql, month);
  const [totals, daily, pages, referrers, direct, platforms, links, recent] = await env.DB.batch([
    q("SELECT SUM(kind = 'view') AS views, COUNT(DISTINCT CASE WHEN kind = 'view' THEN visitor END) AS visitors, SUM(kind = 'click') AS clicks, COUNT(DISTINCT CASE WHEN kind = 'click' THEN visitor END) AS clickers FROM hits WHERE month = ?"),
    q("SELECT day, SUM(kind = 'view') AS views, COUNT(DISTINCT CASE WHEN kind = 'view' THEN visitor END) AS visitors, SUM(kind = 'click') AS clicks FROM hits WHERE month = ? GROUP BY day ORDER BY day"),
    q("SELECT path, COUNT(*) AS views, COUNT(DISTINCT visitor) AS visitors FROM hits WHERE month = ? AND kind = 'view' GROUP BY path ORDER BY views DESC LIMIT 10"),
    q("SELECT referrer, COUNT(*) AS views FROM hits WHERE month = ? AND kind = 'view' AND referrer != '' GROUP BY referrer ORDER BY views DESC LIMIT 10"),
    q("SELECT COUNT(*) AS c FROM hits WHERE month = ? AND kind = 'view' AND referrer = ''"),
    q("SELECT platform, COUNT(*) AS clicks, COUNT(DISTINCT visitor) AS people FROM hits WHERE month = ? AND kind = 'click' GROUP BY platform ORDER BY clicks DESC"),
    q("SELECT url, platform, COUNT(*) AS clicks, COUNT(DISTINCT visitor) AS people FROM hits WHERE month = ? AND kind = 'click' GROUP BY url ORDER BY clicks DESC LIMIT 20"),
    q("SELECT ts, path, url, platform FROM hits WHERE month = ? AND kind = 'click' ORDER BY ts DESC, id DESC LIMIT 15"),
  ]);
  const today = await first(env, "SELECT COUNT(DISTINCT visitor) AS visitors, COUNT(*) AS views FROM hits WHERE day = ? AND kind = 'view'", dayOf(env, now()));
  return { totals: totals.results[0], daily: daily.results, pages: pages.results, referrers: referrers.results, direct: direct.results[0].c, platforms: platforms.results, links: links.results, recent: recent.results, today };
}

export const monthlyHistory = (env) => all(env, `SELECT month, SUM(kind = 'view') AS views, COUNT(DISTINCT CASE WHEN kind = 'view' THEN visitor END) AS visitors, SUM(kind = 'click') AS clicks
  FROM hits GROUP BY month ORDER BY month DESC LIMIT 12`);
export const allTimeViews = async (env) => (await first(env, "SELECT COUNT(*) AS c FROM hits WHERE kind = 'view'")).c;
export const monthEventCount = async (env, month) => (await first(env, 'SELECT COUNT(*) AS c FROM hits WHERE month = ?', month)).c;

const csvCell = (v) => {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // stop spreadsheet formula injection from visitor-controlled text
  return `"${s.replace(/"/g, '""')}"`;
};
export async function exportCsv(env, month) {
  const rows = await all(env, 'SELECT ts, kind, path, visitor, referrer, url, platform FROM hits WHERE month = ? ORDER BY ts, id', month);
  return 'time_iso,type,page,visitor_id,referrer,link,platform\n' + rows.map((r) => [new Date(r.ts * 1000).toISOString(), r.kind === 'view' ? 'page_view' : 'link_click', r.path, r.visitor, r.referrer, r.url, r.platform].map(csvCell).join(',')).join('\n') + '\n';
}

// Same JSONL format as the Node app's saved logs, so data can move either way.
export async function exportJsonl(env, month) {
  const rows = await all(env, 'SELECT * FROM hits WHERE month = ? ORDER BY ts, id', month);
  return rows.map((r) => JSON.stringify({ id: r.id, ts: r.ts, k: r.kind, p: r.path, v: r.visitor, r: r.referrer || undefined, u: r.url || undefined, h: r.host || undefined, pl: r.platform || undefined })).join('\n') + '\n';
}

export async function importJsonl(env, text) {
  let added = 0;
  const batch = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const h = JSON.parse(line);
      if (h && typeof h.id === 'string' && Number.isInteger(h.ts) && (h.k === 'view' || h.k === 'click') && typeof h.v === 'string') {
        batch.push(stmt(env, insertSql, h.id.slice(0, 60), h.ts, dayOf(env, h.ts), monthOf(env, h.ts), h.k, String(h.p || '').slice(0, 200), h.v.slice(0, 32), String(h.r || '').slice(0, 120), String(h.u || '').slice(0, 400), String(h.h || '').slice(0, 120), String(h.pl || '').slice(0, 40)));
      }
    } catch { /* skip a damaged line */ }
    if (batch.length >= 90) { added += (await env.DB.batch(batch.splice(0))).reduce((n, r) => n + r.meta.changes, 0); }
  }
  if (batch.length) added += (await env.DB.batch(batch)).reduce((n, r) => n + r.meta.changes, 0);
  return added;
}
export { dayOf };
