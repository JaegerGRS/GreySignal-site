import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gs-pair-'));
const port = 18871, smtp = 12871;
const child = spawn(process.execPath, ['src/index.js'], {
  cwd: root, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, DATA_DIR: dir, SITE_DIR: path.resolve(root, '../site'), HTTP_PORT: String(port), SMTP_PORT: String(smtp),
    DOMAIN: 'greysignal.uk', SITE_URL: 'https://vps.example.test', ADMIN_PASSWORD: 'pair-test-password-long', RIG_TOKEN: '', NO_BROWSER: '1', SECURE_COOKIES: '0' },
});
let log = '';
child.stdout.on('data', (d) => (log += d)); child.stderr.on('data', (d) => (log += d));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
for (let i = 0; i < 100 && !log.includes('[web] listening'); i++) await wait(100);

let failed = 0;
const ok = (v, s) => { console.log(`${v ? 'PASS' : 'FAIL'}  ${s}`); if (!v) failed++; };
const base = `http://127.0.0.1:${port}`;
const browser = { 'user-agent': 'GreySignalPairTests/1.0' };
const login = await fetch(`${base}/admin/login`, { method: 'POST', headers: browser, body: new URLSearchParams({ password: 'pair-test-password-long' }), redirect: 'manual' });
const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
const settings = await (await fetch(`${base}/admin/settings`, { headers: { ...browser, cookie } })).text();
const csrf = (settings.match(/name="csrf" value="([a-f0-9]+)"/) || [])[1];
const formPost = (url, body = {}) => fetch(`${base}${url}`, { method: 'POST', headers: { ...browser, cookie, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ csrf, ...body }), redirect: 'manual' });
try {
  if (login.status !== 303 || !cookie || !csrf) console.log({ login: login.status, cookie: !!cookie, csrf: !!csrf, log });
  ok(login.status === 303 && !!cookie && !!csrf, 'admin login and CSRF setup');
  ok(!settings.includes('GS1.'), 'legacy shared rig token is not shown in admin settings');
  if (!csrf) throw new Error('admin login/session failed');
  const created = await formPost('/admin/rig-pair');
  const createdHtml = await created.text();
  const code = (createdHtml.match(/GSP1\.[A-Za-z0-9_-]+/) || [])[0];
  ok(created.status === 200 && !!code, 'admin creates and displays a one-time pairing key');
  if (!code) throw new Error('pairing code missing');
  const encoded = code.slice(5).replace(/-/g, '+').replace(/_/g, '/');
  const payload = JSON.parse(Buffer.from(encoded + '='.repeat((4 - encoded.length % 4) % 4), 'base64').toString('utf8'));
  ok(payload.u === 'https://vps.example.test' && payload.k.length >= 32, 'pairing code carries the HTTPS VPS address and high-entropy secret');
  const checkDb = new DatabaseSync(path.join(dir, 'app.db'));
  const storedPair = checkDb.prepare('SELECT code_hash, created, expires, used FROM rig_pairings').get();
  checkDb.close();
  ok(storedPair.code_hash === crypto.createHash('sha256').update(payload.k).digest('hex') && storedPair.expires - storedPair.created === 600 && storedPair.used === 0, 'only a hash is stored; the key expires after exactly 10 minutes');
  const exchange = (https = true) => fetch(`${base}/api/rig/pair`, { method: 'POST', headers: { 'content-type': 'application/json', ...(https ? { 'x-forwarded-proto': 'https' } : {}) }, body: JSON.stringify({ key: payload.k, label: '<My PC>' }) });
  ok((await exchange(false)).status === 400, 'pairing refuses a key exchange without HTTPS');
  const paired = await exchange(); const pairText = await paired.text();
  if (paired.status !== 200) console.log({ pairStatus: paired.status, pairText, log });
  const pairedBody = JSON.parse(pairText);
  ok(paired.status === 200 && pairedBody.ok && pairedBody.token.length >= 40, 'valid key exchanges for a unique per-device token');
  const ping = await fetch(`${base}/api/rig/ping`, { headers: { authorization: `Bearer ${pairedBody.token}` } });
  ok(ping.status === 200, 'paired token can authenticate the rig API');
  const repeated = await exchange();
  ok(repeated.status === 401, 'pairing key cannot be reused');
  const listed = await (await fetch(`${base}/admin/settings`, { headers: { ...browser, cookie } })).text();
  ok(listed.includes('My PC') && listed.includes(pairedBody.deviceId), 'admin lists the sanitized paired device');
  const revoked = await formPost(`/admin/rig-device/${pairedBody.deviceId}/revoke`);
  const revokedPing = await fetch(`${base}/api/rig/ping`, { headers: { authorization: `Bearer ${pairedBody.token}` } });
  ok(revoked.status === 303 && revokedPing.status === 401, 'admin revocation immediately disables that device');
  ok(log.includes('[web] listening'), 'pairing server remained healthy');
} finally {
  const exited = new Promise((r) => child.once('exit', r));
  child.kill();
  await exited;
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
process.exit(failed ? 1 : 0);
