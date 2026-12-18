// Grey Signal server: the website, contact form, admin inbox, stats, live PC feed and email, in one program.
import { spawn, spawnSync } from 'node:child_process';
import { config } from './config.js';
import { db, now, run } from './db.js';
import { removeExpiredPairings } from './data/rig.js';
import { importLogs } from './data/stats.js';
import { ensureDkim, processQueue, resetStuck } from './mail/outbound.js';
import { startSmtp } from './mail/smtp-in.js';
import { startHome, stopHome } from './home/home.js';
import { startTunnel, stopTunnel } from './tunnel.js';
import { loadShares } from './web/shares.js';
import { startWeb } from './web/server.js';

// in the packaged app the window waits for a key, so the message can be read before it closes
const fatal = (msg) => {
  console.error(`\nCannot start: ${msg}\nSettings file: ${config.settingsFile}\n`);
  if (config.isExe && process.platform === 'win32' && !process.env.GS_NO_PAUSE) spawnSync('cmd', ['/c', 'pause'], { stdio: 'inherit' });
  process.exit(1);
};
process.on('uncaughtException', (e) => {
  if (e?.code === 'EADDRINUSE') return fatal(`port ${e.port} is already in use. Is Grey Signal already running? (Change HTTP_PORT in settings.env if not.)`);
  console.error('[error]', e);
});
process.on('unhandledRejection', (e) => console.error('[error]', e));

if (config.adminPassword.length < 12) fatal('ADMIN_PASSWORD must be at least 12 characters (set it in settings.env).');
if (config.rigToken && config.rigToken.length < 24) fatal('RIG_TOKEN must be at least 24 characters (or leave it empty to switch the PC app off).');
try { new URL(config.siteUrl); } catch { fatal(`SITE_URL "${config.siteUrl}" is not a valid address.`); }

const open = config.bindAddress === '0.0.0.0' ? config.siteUrl : `http://localhost:${config.httpPort}`;

if (config.firstRun) {
  console.log(`
==================== FIRST RUN ====================
A settings file was created for you:
  ${config.settingsFile}

  Admin address : ${open}/admin
  Admin password: ${config.adminPassword}
Write the password down, then change anything you like in that file.
===================================================
`);
}

ensureDkim();
resetStuck();
const restored = importLogs();
if (restored) console.log(`[stats] restored ${restored} events from the saved logs`);
loadShares();
startWeb();
startSmtp();
startTunnel();
startHome();

const tick = () => processQueue().catch((e) => console.error('[queue]', e.message));
setInterval(tick, 15000).unref();
setInterval(() => run('DELETE FROM sessions WHERE exp < ?', now()), 3600 * 1000).unref();
setInterval(removeExpiredPairings, 3600 * 1000).unref();
tick();

console.log(`Grey Signal is running for ${config.domain}`);
console.log(`  Site : ${open}`);
console.log(`  Admin: ${config.localAdminOnly ? `http://localhost:${config.httpPort}/admin (this PC only)` : `${open}/admin`}`);
if (config.homeHosting) console.log(`  Public: ${config.siteUrl} (from your home broadband, HTTPS by Caddy)`);
if (config.tunnelToken) console.log(`  Public: ${config.siteUrl} (through your Cloudflare Tunnel)`);
console.log(`  Data : ${config.dataDir}`);
console.log('Close this window (or press Ctrl+C) to stop.');

// the packaged app opens the site for you
if (config.isExe && !process.env.NO_BROWSER && process.platform === 'win32') {
  spawn('cmd', ['/c', 'start', '""', `${open}/admin`], { stdio: 'ignore', detached: true, windowsHide: true }).unref();
}

const stop = () => { stopTunnel(); stopHome(); try { db.close(); } catch { /* already closed */ } process.exit(0); };
for (const sig of ['SIGINT', 'SIGTERM', 'SIGBREAK']) process.on(sig, stop);
