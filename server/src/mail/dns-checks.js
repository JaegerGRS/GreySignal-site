// Live checks shown on the admin Settings page: are the DNS records and network ready for your own mail server?
import dns from 'node:dns/promises';
import net from 'node:net';
import { config } from '../config.js';
import { DKIM_SELECTOR, dkimPublic } from './outbound.js';

export async function dnsChecks() {
  const out = [];
  const add = (name, ok, detail) => out.push({ name, ok, detail });
  const txt = async (host) => (await dns.resolveTxt(host)).map((r) => r.join(''));
  const safe = async (fn) => { try { return await fn(); } catch (e) { return { err: e.code || e.message }; } };

  const a = await safe(() => dns.resolve4(config.mailHost));
  add(`A record for ${config.mailHost}`, !a.err, a.err ? a.err : a.join(', '));
  if (!a.err) {
    const ptr = await safe(() => dns.reverse(a[0]));
    add('Reverse DNS (PTR) matches mail host', !ptr.err && ptr.some((h) => h.toLowerCase() === config.mailHost), ptr.err ? `${ptr.err} (set at your VPS provider)` : ptr.join(', '));
  }
  const mx = await safe(() => dns.resolveMx(config.domain));
  add(`MX for ${config.domain}`, !mx.err && mx.some((m) => m.exchange.toLowerCase() === config.mailHost), mx.err ? mx.err : mx.map((m) => `${m.priority} ${m.exchange}`).join(', '));
  const spf = await safe(() => txt(config.domain));
  add('SPF record', !spf.err && spf.some((t) => t.startsWith('v=spf1')), spf.err ? spf.err : spf.filter((t) => t.startsWith('v=spf1')).join(' ') || 'none found');
  const dk = await safe(() => txt(`${DKIM_SELECTOR}._domainkey.${config.domain}`));
  add('DKIM record', !dk.err && dk.some((t) => t.replace(/\s+/g, '').includes(dkimPublic().slice(0, 60))), dk.err ? dk.err : dk.length ? 'found' : 'none found');
  const dm = await safe(() => txt(`_dmarc.${config.domain}`));
  add('DMARC record', !dm.err && dm.some((t) => t.startsWith('v=DMARC1')), dm.err ? dm.err : dm.join(' ') || 'none found');

  const port25 = await new Promise((resolve) => {
    const s = net.connect({ host: 'gmail-smtp-in.l.google.com', port: 25, timeout: 8000 });
    s.once('data', (d) => { s.destroy(); resolve(String(d).startsWith('220')); });
    s.once('timeout', () => { s.destroy(); resolve(false); });
    s.once('error', () => resolve(false));
  });
  add('Outbound port 25 open (needed to send mail directly)', port25, port25 ? 'reachable' : 'blocked: ask your VPS host to unblock it, or use Cloudflare Email / an SMTP relay');
  return out;
}
