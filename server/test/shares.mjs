// Shared folders: the public can read plain web pages from a chosen folder, and nothing else on the PC.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const share = fs.mkdtempSync(path.join(os.homedir(), 'gs-share-test-'));
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gs-share-data-'));
const write = (rel, text) => { const f = path.join(share, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
write('index.html', '<h1>hello</h1>'); write('about.html', '<p>about</p>'); write('css/site.css', 'body{}'); write('sub/index.html', 'sub');
write('secret.txt', 'nope'); write('run.exe', 'MZ'); write('.hidden.html', 'hidden'); write('data.json', '{}'); write('empty/readme.md', 'x');
const PORT = 18600;
let log = '';
const env = { ...process.env, DOMAIN: 'greysignal.uk', DATA_DIR: dataDir, SITE_DIR: path.resolve(root, '../site'), HTTP_PORT: String(PORT), SMTP_PORT: '12950', ADMIN_PASSWORD: 'a-long-test-password', NO_BROWSER: '1', SITE_URL: `http://localhost:${PORT}`,
  SHARE_FOLDERS: `demo|${share};bad|C:\\;bad2|${process.env.SystemRoot};bad3|${process.env.APPDATA};Bad Name|${share}` };
const child = spawn(process.execPath, ['src/index.js'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
child.stdout.on('data', (d) => (log += d)); child.stderr.on('data', (d) => (log += d));
for (let i = 0; i < 100 && !log.includes('[web] listening'); i++) await new Promise((r) => setTimeout(r, 100));

let failed = 0;
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'}  ${m}`); if (!c) failed++; };
const get = (p) => fetch(`http://127.0.0.1:${PORT}${p}`, { redirect: 'manual' });
try {
  const idx = await get('/s/demo/');
  ok(idx.status === 200 && (await idx.text()).includes('hello'), 'a shared folder serves its index.html');
  ok((await get('/s/demo/about.html')).status === 200 && (await get('/s/demo/css/site.css')).status === 200 && (await get('/s/demo/sub/')).status === 200, 'pages, styles and sub-folders are served');
  ok((await get('/s/demo')).status === 301, '/s/name redirects to /s/name/');
  const h = idx.headers;
  ok(/sandbox/.test(h.get('content-security-policy') || '') && h.get('x-content-type-options') === 'nosniff' && h.get('x-robots-tag') === 'noindex', 'shared pages are sandboxed (cannot reach the admin or cookies)');
  for (const p of ['/s/demo/secret.txt', '/s/demo/run.exe', '/s/demo/data.json', '/s/demo/.hidden.html', '/s/demo/empty/', '/s/demo/empty/readme.md']) ok((await get(p)).status === 404, `not served: ${p}`);
  for (const p of ['/s/demo/..%2f..%2fserver%2fpackage.json', '/s/demo/%2e%2e/%2e%2e/package.json', '/s/demo/..%5c..%5cpackage.json', '/s/demo/C:/Windows/win.ini', '/s/demo/about.html::$DATA', '/s/demo/con', '/s/demo/%00.html', '/s/demo/about.html.']) ok((await get(p)).status === 404, `escape attempt blocked: ${p}`);
  ok((await get('/s/bad/')).status === 404 && (await get('/s/bad2/')).status === 404 && (await get('/s/bad3/')).status === 404, 'drives, Windows and AppData folders can never be shared');
  ok((await get('/s/nothing/')).status === 404, 'unknown share names are 404');
  ok((await fetch(`http://127.0.0.1:${PORT}/s/demo/`, { method: 'POST' })).status === 405, 'read-only: POST refused');
  ok((await get('/')).status === 200, 'the normal site still works');
  ok(log.includes('[share] /s/demo/') && !log.includes('/s/bad/'), 'the app log lists what is shared');
} finally {
  await new Promise((r) => { child.once('exit', r); child.kill(); });
  fs.rmSync(share, { recursive: true, force: true });
  try { fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* temp folder, cleaned up later */ }
}
if (failed) console.log(log);
process.exit(failed ? 1 : 0);
