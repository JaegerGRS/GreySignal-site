// Host straight from your home broadband (Sky etc.): open the router ports, keep DNS pointed here, serve HTTPS.
// The engine itself still only listens on 127.0.0.1; only Caddy (80/443) faces the internet.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { config } from '../config.js';
import { startCaddy, stopCaddy } from './caddy.js';
import { publicIp, syncDns } from './ddns.js';
import { externalIp, findGateway, isPrivateIp, mapPort, unmapPort } from './upnp.js';

const log = (m) => console.log(`[home] ${m}`);
const timers = [];
let gateway = null;
let mapped = [];

const lanIp = () => Object.values(os.networkInterfaces()).flat().find((i) => i && i.family === 'IPv4' && !i.internal)?.address || '';
const wanted = () => [[80, 80, 'Grey Signal web'], [443, 443, 'Grey Signal HTTPS'], ...(config.homeMail ? [[25, config.smtpPort, 'Grey Signal mail']] : [])];

async function openPorts() {
  if (!config.homeUpnp) { log(`ports: manual (your router forwards or uses a DMZ). TCP 443 must reach this PC (${lanIp() || 'its network address'}); 80 only redirects to HTTPS.`); return true; }
  if (!gateway) gateway = await findGateway();
  if (!gateway) {
    log(`ports: WARN your router did not answer automatic port opening (UPnP). Open ports 80 and 443${config.homeMail ? ' and 25' : ''} to this PC (${lanIp() || 'its network address'}) in your router, see docs\\7-host-from-home-sky.txt`);
    return false;
  }
  if (!gateway.localIp) gateway.localIp = lanIp();
  try {
    for (const [ext, int, name] of wanted()) await mapPort(gateway, ext, int, name);
    mapped = wanted().map((w) => w[0]);
    log(`ports: open (${mapped.join(', ')} -> ${gateway.localIp})`);
    return true;
  } catch (e) {
    log(`ports: WARN the router refused to open ports (${e.message}). Open 80 and 443 to ${gateway.localIp} by hand, see docs\\7-host-from-home-sky.txt`);
    return false;
  }
}

async function checkAddress() {
  const pub = await publicIp();
  const wan = gateway ? await externalIp(gateway) : '';
  if (wan && isPrivateIp(wan)) log(`address: WARN your broadband gives this router a shared/private address (${wan}), so the internet cannot reach it. Use the Cloudflare Tunnel option instead.`);
  else if (wan && pub && wan !== pub) log(`address: WARN the router says ${wan} but the internet sees ${pub}: your provider shares one address between customers. Use the Cloudflare Tunnel option instead.`);
  return pub;
}

// the app reads this to open the right address in your browser
const publishAddress = (url) => { try { fs.writeFileSync(path.join(config.dataDir, 'public-address.txt'), url); } catch { /* data folder missing */ } };

async function updateDns(pub) {
  if (config.homeNoDomain) { config.siteUrl = `http://${pub}`; publishAddress(config.siteUrl); log(`dns: skipped, no domain yet. Your site is at ${config.siteUrl}/ . When you own the domain, untick the box in the app and add an A record to ${pub}.`); return; }
  publishAddress(config.siteUrl);
  if (!config.ddnsToken) { log(`dns: WARN no Cloudflare API token, so your domain is not updated automatically. In your DNS add an A record for ${config.domain} (and www) pointing to ${pub}`); return; }
  const hosts = [config.domain, `www.${config.domain}`, ...(config.homeMail ? [config.mailHost] : [])];
  try {
    const changed = await syncDns(config.ddnsToken, hosts, pub);
    log(`dns: ok ${config.domain} -> ${pub}${changed.length ? ' (updated)' : ''}`);
  } catch (e) { log(`dns: WARN ${e.message}`); }
}

export async function startHome() {
  if (!config.homeHosting) return;
  if (!config.homeNoDomain && !config.siteUrl.startsWith('https://')) log(`WARN set the public address to https://${config.domain} (not http) so links and cookies work`);
  log(config.homeNoDomain ? 'starting: opening your router and serving the site on your public IP address (no domain needed)...' : 'starting: opening your router, pointing your domain at this PC, getting an HTTPS certificate...');
  await openPorts();
  let pub = await checkAddress();
  const allowAddress = (ip) => { if (ip) config.allowedHosts.add(ip); };
  allowAddress(pub);
  for (const i of Object.values(os.networkInterfaces()).flat()) if (i && i.family === 'IPv4' && !i.internal && !i.address.startsWith('169.254.')) allowAddress(i.address);
  if (pub) log(`address: the site also answers at http://${pub}/ (by address, no domain)`);
  if (pub) await updateDns(pub); else log('address: WARN could not find your public address (no internet?)');
  startCaddy().catch((e) => log(`https: WARN could not start Caddy: ${e.message}`));

  // renew the router lease and follow address changes
  timers.push(setInterval(async () => {
    if (gateway) { try { for (const [ext, int, name] of wanted()) await mapPort(gateway, ext, int, name); } catch { /* retried next time */ } }
    const now = await publicIp();
    if (now && now !== pub) { config.allowedHosts.delete(pub); pub = now; allowAddress(now); log(`address: your home address changed to ${now}`); await updateDns(now); }
  }, 5 * 60 * 1000).unref());
}

export function stopHome() {
  for (const t of timers) clearInterval(t);
  stopCaddy();
  if (gateway) for (const p of mapped) unmapPort(gateway, p).catch(() => {});
}
