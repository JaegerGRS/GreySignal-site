// Cloudflare Tunnel: runs cloudflared so the world can reach this PC at your domain with no open ports.
// Only starts when TUNNEL_TOKEN is set in data\settings.env. The app itself keeps listening on 127.0.0.1 only.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';

const URL_EXE = 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe';
let child = null;
let stopping = false;

function findExe() {
  const local = [path.join(config.root, 'cloudflared.exe'), path.join(config.dataDir, 'cloudflared.exe')];
  return local.find((p) => fs.existsSync(p)) || null;
}

async function download(dest) {
  console.log('[tunnel] downloading cloudflared (one time, from Cloudflare)...');
  const res = await fetch(URL_EXE, { redirect: 'follow' });
  if (!res.ok) throw new Error(`download failed (HTTP ${res.status})`);
  const buf = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(`${dest}.part`, buf);
  fs.renameSync(`${dest}.part`, dest);
}

function launch(exe, delay = 2000) {
  if (stopping) return;
  // the token goes in the environment, not the command line, so it can't be read from the process list
  child = spawn(exe, ['tunnel', '--no-autoupdate', 'run'], {
    env: { ...process.env, TUNNEL_TOKEN: config.tunnelToken }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const onLine = (d) => {
    for (const line of String(d).split(/\r?\n/)) {
      if (/Registered tunnel connection|Unauthorized|error|failed/i.test(line)) console.log(`[tunnel] ${line.replace(/^\S+\s+/, '').slice(0, 160)}`);
    }
  };
  child.stdout.on('data', onLine);
  child.stderr.on('data', onLine);
  child.on('exit', (code) => {
    child = null;
    if (stopping) return;
    console.log(`[tunnel] stopped (${code}); restarting in ${Math.round(delay / 1000)}s`);
    setTimeout(() => launch(exe, Math.min(delay * 2, 60000)), delay).unref();
  });
}

export async function startTunnel() {
  if (!config.tunnelToken) return;
  try {
    let exe = findExe();
    if (!exe) { exe = path.join(config.dataDir, 'cloudflared.exe'); await download(exe); }
    launch(exe);
    console.log('[tunnel] connecting to Cloudflare...');
  } catch (e) {
    console.log(`[tunnel] could not start: ${e.message}. Put cloudflared.exe next to this app and restart.`);
  }
}

export function stopTunnel() {
  stopping = true;
  try { child?.kill(); } catch { /* already gone */ }
}
