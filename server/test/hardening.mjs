// Network lock-down and packaging tests: boots the real server several ways and tries to get past it.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SMTPServer } from 'smtp-server';
import { simpleParser } from 'mailparser';
import nodemailer from 'nodemailer';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HTTP = 18110, SMTP = 12540, MX = 12541, CFAPI = 19998;
const base = `http://127.0.0.1:${HTTP}`;
const PASS = 'correct horse battery';
const RIG = 'rig-token-0123456789-abcdefghij';

let fails = 0;
const ok = (cond, name) => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}`); if (!cond) fails++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 15000) { const t = Date.now(); while (Date.now() - t < ms) { const v = await fn(); if (v) return v; await sleep(200); } return null; }
const form = (o) => new URLSearchParams(o);

const mx = new SMTPServer({ authOptional: true, disabledCommands: ['STARTTLS', 'AUTH'], onData(stream, s, cb) { simpleParser(stream).then(() => cb()).catch(cb); } });
await new Promise((r) => mx.listen(MX, '127.0.0.1', r));

let log = '';
async function boot(extra = {}, dir, ports = [HTTP, SMTP]) {
  log = '';
  const child = spawn(process.execPath, ['src/index.js'], {
    cwd: root, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, DOMAIN: 'greysignal.uk', DATA_DIR: dir, SITE_DIR: path.resolve(root, '../site'), HTTP_PORT: ports[0], SMTP_PORT: ports[1],
      ADMIN_PASSWORD: PASS, FORWARD_TO: 'owner@gmail.test', DEV_MX_OVERRIDE: `127.0.0.1:${MX}`, SECURE_COOKIES: '0', SITE_URL: base, RIG_TOKEN: RIG, NO_BROWSER: '1', ...extra },
  });
  child.stdout.on('data', (d) => (log += d));
  child.stderr.on('data', (d) => (log += d));
  await until(() => (log.includes('[smtp] listening') && log.includes('[web] listening')) || log.includes('Cannot start'));
  return child;
}
const stop = (child) => new Promise((r) => { child.once('exit', r); child.kill(); });
const raw = (opts, body, port = HTTP) => new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port, agent: false, ...opts, headers: { 'user-agent': 'GSTest/1.0', ...opts.headers } }, (res) => { let t = ''; res.on('data', (c) => (t += c)); res.on('end', () => resolve({ status: res.statusCode, body: t, headers: res.headers })); });
  req.on('error', reject);
  if (body) req.write(body);
  req.end();
});
const csrfOf = (html) => (html.match(/name="csrf" value="([a-f0-9]+)"/) || [])[1];
const loginAt = async (p = HTTP, pass = PASS) => {
  const r = await fetch(`http://127.0.0.1:${p}/admin/login`, { method: 'POST', body: form({ password: pass }), redirect: 'manual', headers: { 'user-agent': 'GSTest/1.0' } });
  return { status: r.status, cookie: (r.headers.get('set-cookie') || '').split(';')[0] };
};

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gs-hard-'));
let child = await boot({}, dir);
const cleanup = [];

try {
  // --- a locked-down request pipeline
  ok((await raw({ path: '/', headers: { Host: 'evil.example.com' } })).status === 421, 'unknown Host header refused (421)');
  ok((await raw({ path: '/', headers: { Host: 'greysignal.uk' } })).status === 200, 'the real site name is accepted');
  ok((await raw({ path: '/', method: 'PUT' })).status === 405 && (await raw({ path: '/admin', method: 'DELETE' })).status === 405, 'odd HTTP methods refused');
  ok((await raw({ path: '/api/contact', method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'content-length': '999999' } }, 'x=1')).status === 413, 'oversized body refused before it is read');
  ok((await raw({ path: '/%E0%A4%A' })).status === 404, 'malformed URL escapes do not crash the server');
  ok((await raw({ path: '/_headers' })).status === 404 && (await raw({ path: '/build.ps1' })).status === 404 && (await raw({ path: '/.assetsignore' })).status === 404, 'build files and hidden files are never served');
  ok((await raw({ path: '/..%2f..%2fserver%2fpackage.json' })).status === 404 && (await raw({ path: '/assets/..%5c..%5cserver%5cpackage.json' })).status === 404, 'path traversal (including backslash tricks) is blocked');
  ok(!/at .*\.js:\d+/.test((await raw({ path: '/admin/t/abc' })).body), 'errors never leak stack traces');

  // --- admin session safety
  const lg = await loginAt();
  ok(lg.status === 303 && lg.cookie.startsWith('gs_sid='), 'login works');
  const adm = await raw({ path: '/admin', headers: { cookie: lg.cookie } });
  ok(adm.headers['x-frame-options'] === 'DENY' && adm.headers['cache-control'] === 'no-store' && adm.headers['cross-origin-resource-policy'] === 'same-origin', 'admin pages are never cached, framed or shared cross-site');
  ok(!!adm.headers['content-security-policy'] && adm.headers['cross-origin-opener-policy'] === 'same-origin', 'content security policy and cross-origin isolation headers set');
  const csrf = csrfOf((await raw({ path: '/admin/settings', headers: { cookie: lg.cookie } })).body);
  const post = (p, extra) => raw({ path: p, method: 'POST', headers: { cookie: lg.cookie, 'content-type': 'application/x-www-form-urlencoded', ...extra } }, `csrf=${csrf}`);
  ok((await post('/admin/test', { 'sec-fetch-site': 'cross-site' })).status === 403, 'cross-site admin POST refused even with a valid token');
  ok((await post('/admin/test', { origin: 'https://evil.example' })).status === 403 && (await post('/admin/test', { origin: 'null' })).status === 403, 'foreign or null Origin refused');
  ok((await post('/admin/test', { 'sec-fetch-site': 'same-origin' })).status === 303, 'a genuine same-site POST still works');
  ok((await raw({ path: '/admin', headers: { cookie: lg.cookie, 'user-agent': 'SomeOtherBrowser/1.0' } })).body.includes('Inbox login'), 'a stolen session cookie is useless from a different browser');
  ok((await raw({ path: '/admin/api/unread' })).status !== 200 || (await raw({ path: '/admin/api/unread' })).body.includes('Inbox login'), 'admin API needs a session');
  const st = (await raw({ path: '/admin/settings', headers: { cookie: lg.cookie } })).body;
  ok(st.includes('Network lock-down') && st.includes('127.0.0.1'), 'settings page shows the network lock-down status');

  // --- email server cannot be abused
  const smtp = nodemailer.createTransport({ host: '127.0.0.1', port: SMTP, secure: false, ignoreTLS: true });
  let relayed = true;
  try { await smtp.sendMail({ from: 'a@x.com', to: 'victim@other.com', subject: 's', text: 't' }); } catch { relayed = false; }
  ok(!relayed, 'the mail server refuses to relay for other domains');
  const flood = []; for (let i = 0; i < 40; i++) flood.push(smtp.sendMail({ from: `s${i}@x.com`, to: 'hello@greysignal.uk', subject: `n${i}`, text: 'hi' }).then(() => 'ok').catch(() => 'rej'));
  const fres = await Promise.all(flood);
  ok(fres.includes('rej'), `connection flood against the mail server is throttled (${fres.filter((x) => x === 'rej').length} of 40 refused)`);

  // --- first run of the packaged app: settings file with a generated password; localhost only
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'gs-first-'));
  cleanup.push(dir2);
  const child2 = await boot({ ADMIN_PASSWORD: '', RIG_TOKEN: '', FORWARD_TO: '', SITE_URL: '', CLOUDFLARE: '' }, dir2, [18111, 12542]);
  ok(log.includes('FIRST RUN') && fs.existsSync(path.join(dir2, 'settings.env')), 'first run creates settings.env and shows the generated login');
  const gen = fs.readFileSync(path.join(dir2, 'settings.env'), 'utf8');
  const genPass = (gen.match(/^ADMIN_PASSWORD=(.+)$/m) || [])[1];
  ok(genPass && genPass.length >= 12 && /^BIND_ADDRESS=127\.0\.0\.1/m.test(gen) && /^RIG_TOKEN=[a-f0-9]{48}$/m.test(gen), 'generated password and PC token are strong; binds to this computer only');
  ok((await loginAt(18111, genPass)).status === 303, 'the generated password logs in');
  const lan = Object.values(os.networkInterfaces()).flat().find((i) => i && i.family === 'IPv4' && !i.internal);
  if (lan) {
    let reachable = true;
    try { await raw({ path: '/', host: lan.address }, null, 18111); } catch { reachable = false; }
    ok(!reachable, `not reachable from the network address ${lan.address} (localhost only)`);
  }
  await stop(child2);

  // --- email through the Cloudflare Email Service API (same sending service the cloud version uses)
  const cfCalls = [];
  const cfApi = http.createServer((req, res) => {
    let b = '';
    req.on('data', (c) => (b += c));
    req.on('end', () => {
      const j = JSON.parse(b || '{}');
      cfCalls.push({ url: req.url, auth: req.headers.authorization, ...j });
      const bad = String(j.to).endsWith('@fail.test');
      res.writeHead(bad ? 400 : 200, { 'Content-Type': 'application/json' });
      res.end(bad ? '{"success":false,"errors":[{"code":10202,"message":"email.sending.error.email.invalid"}]}' : JSON.stringify({ success: true, errors: [], result: { delivered: [j.to], permanent_bounces: [], queued: [] } }));
    });
  });
  await new Promise((r) => cfApi.listen(CFAPI, '127.0.0.1', r));
  await stop(child);
  child = await boot({ CF_ACCOUNT_ID: 'acct123', CF_API_TOKEN: 'cf-token-xyz', CF_EMAIL_URL: `http://127.0.0.1:${CFAPI}` }, dir);
  const lg2 = await loginAt();
  const csrf2 = csrfOf((await raw({ path: '/admin/compose', headers: { cookie: lg2.cookie } })).body);
  const compose = (to, subject, body) => raw({ path: '/admin/compose', method: 'POST', headers: { cookie: lg2.cookie, 'content-type': 'application/x-www-form-urlencoded' } }, form({ csrf: csrf2, from: 'hello@greysignal.uk', to, subject, body }).toString());
  await compose('person@example.org', 'Via Cloudflare', 'Sent with the Cloudflare API');
  const cfm = await until(() => cfCalls.find((c) => c.to === 'person@example.org'));
  ok(!!cfm && cfm.url === '/client/v4/accounts/acct123/email/sending/send' && cfm.auth === 'Bearer cf-token-xyz', 'replies go out through the Cloudflare Email Service API');
  ok(cfm && cfm.from.email === 'hello@greysignal.uk' && cfm.subject === 'Via Cloudflare' && cfm.text.includes('Cloudflare API'), 'Cloudflare email payload is correct');
  const failRes = await compose('nobody@fail.test', 'Bad one', 'x');
  const failTid = (failRes.headers.location || '').match(/\/admin\/t\/(\d+)/)[1];
  const failPage = () => raw({ path: `/admin/t/${failTid}`, headers: { cookie: lg2.cookie } }).then((r) => r.body);
  await until(async () => (await failPage()).includes('st-failed'));
  ok((await failPage()).includes('st-failed'), 'a request Cloudflare rejects is marked failed, not retried forever');
  ok((await raw({ path: '/admin/settings', headers: { cookie: lg2.cookie } })).body.includes('Cloudflare Email Service'), 'settings page shows the Cloudflare mail mode');
  cfApi.close();

  // --- admin restricted to chosen addresses: everyone else just sees a normal 404
  await stop(child);
  child = await boot({ ADMIN_ALLOW_IPS: '10.9.9.9' }, dir);
  ok((await raw({ path: '/admin' })).status === 404 && (await loginAt()).status === 404, 'ADMIN_ALLOW_IPS hides the admin from other addresses');
  ok((await raw({ path: '/' })).status === 200, 'the public site still works');
  await stop(child);
  // public through a tunnel: the admin answers only to a browser on this PC
  child = await boot({ LOCAL_ADMIN_ONLY: '1', CLOUDFLARE: '1', ALLOWED_HOSTS: 'greysignal.uk' }, dir);
  const viaTunnel = { 'cf-connecting-ip': '203.0.113.9', 'cf-ray': 'abc', 'x-forwarded-for': '203.0.113.9' };
  ok((await raw({ path: '/admin' })).status === 200, 'admin opens from this PC (localhost)');
  ok((await raw({ path: '/admin', headers: viaTunnel })).status === 404 && (await raw({ path: '/admin', headers: { host: 'greysignal.uk' } })).status === 404, 'admin is invisible to anyone arriving through the tunnel / the domain');
  ok((await raw({ path: '/admin/login', method: 'POST', headers: { ...viaTunnel, 'content-type': 'application/x-www-form-urlencoded' } }, `password=${PASS}`)).status === 404, 'admin login cannot be tried from the internet');
  ok((await raw({ path: '/', headers: { host: 'greysignal.uk', ...viaTunnel } })).status === 200, 'the public site works through the tunnel');
  await stop(child);
  child = await boot({}, dir);

  // --- brute force: repeated wrong passwords lock the login, even for the right password
  for (let i = 0; i < 6; i++) await loginAt(HTTP, `wrong-password-${i}`);
  ok((await loginAt()).status === 429, 'repeated wrong passwords lock the login');

  // --- request flood from one address is throttled (the public site stays up for everyone else)
  const results = await Promise.all(Array.from({ length: 400 }, () => raw({ path: '/robots.txt' }).then((r) => r.status).catch(() => 0)));
  ok(results.includes(429) && results.includes(200), `a flood from one address is throttled (${results.filter((s) => s === 429).length} of 400 refused)`);
} catch (err) {
  console.error('TEST ERROR', err);
  fails++;
} finally {
  await stop(child).catch(() => {});
  mx.close();
  for (const d of [dir, ...cleanup]) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* best effort */ } }
  if (fails) console.log('\n--- server log ---\n' + log);
  console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
  process.exit(fails ? 1 : 0);
}
