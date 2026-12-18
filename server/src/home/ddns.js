// Keeps your domain pointed at your home broadband address (it changes now and then) using the Cloudflare DNS API.
const API = 'https://api.cloudflare.com/client/v4';

export async function publicIp() {
  for (const url of ['https://api.ipify.org', 'https://icanhazip.com', 'https://ifconfig.me/ip']) {
    try {
      const ip = (await (await fetch(url, { signal: AbortSignal.timeout(5000) })).text()).trim();
      if (/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) return ip;
    } catch { /* next */ }
  }
  return '';
}

async function cf(token, path, init = {}) {
  const res = await fetch(`${API}${path}`, { ...init, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(10000) });
  const j = await res.json().catch(() => ({}));
  if (!j.success) throw new Error(j.errors?.[0]?.message || `Cloudflare API ${res.status}`);
  return j.result;
}

async function zoneFor(token, host) {
  const parts = host.split('.');
  for (let i = 0; i < parts.length - 1; i++) {
    const zones = await cf(token, `/zones?name=${parts.slice(i).join('.')}`);
    if (zones.length) return zones[0].id;
  }
  throw new Error(`no Cloudflare zone found for ${host} (is the domain on this Cloudflare account, and does the token have Zone:Read?)`);
}

// returns the names that were changed
export async function syncDns(token, hosts, ip) {
  const changed = [];
  const zone = await zoneFor(token, hosts[0]);
  for (const name of hosts) {
    const recs = await cf(token, `/zones/${zone}/dns_records?type=A&name=${name}`);
    const body = JSON.stringify({ type: 'A', name, content: ip, ttl: 120, proxied: false });
    if (!recs.length) { await cf(token, `/zones/${zone}/dns_records`, { method: 'POST', body }); changed.push(name); }
    else if (recs[0].content !== ip || recs[0].proxied) { await cf(token, `/zones/${zone}/dns_records/${recs[0].id}`, { method: 'PUT', body }); changed.push(name); }
  }
  return changed;
}
