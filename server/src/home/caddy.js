// Caddy: the small web server that takes ports 80/443, gets and renews a free HTTPS certificate for your domain,
// and hands traffic to the Grey Signal engine on this PC. Downloaded once from caddyserver.com.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';

const DOWNLOAD = 'https://caddyserver.com/api/download?os=windows&arch=amd64';
const dir = path.join(config.dataDir, 'caddy');
let child = null;
let stopping = false;

const proxy = () => `	@admin path /admin /admin/*
	respond @admin 404

	# the live rig stream must not be compressed or buffered
	handle /api/rig/stream {
		reverse_proxy 127.0.0.1:${config.httpPort} {
			flush_interval -1
		}
	}
	handle {
		encode zstd gzip
		reverse_proxy 127.0.0.1:${config.httpPort}
	}`;

export function caddyfile() {
  const d = config.domain;
  const head = `{
	admin off
	${config.forwardTo ? `email ${config.forwardTo}` : ''}
}
`;
  // reaching the PC by its bare address (no domain, so no certificate is possible): plain http, same site, still no admin
  const byAddress = `
http:// {
${proxy()}
}
`;
  if (config.homeNoDomain) return head.replace(/\n\t\n/, '\n') + byAddress; // domain not owned yet: don't ask for certificates for it
  return `${head}
${d}, www.${d} {
	# the admin is never served to the internet, only to a browser on this PC
${proxy()}
}
${byAddress}
# the mail host only needs a certificate (the mail server reuses it for encrypted delivery)
${config.mailHost} {
	respond "Grey Signal mail server" 200
}
`;
}
async function ensureExe() {
  for (const bundled of [path.join(config.root, 'caddy.exe'), path.join(config.dataDir, 'caddy.exe')]) if (fs.existsSync(bundled)) return bundled; // installed with the app
  const exe = path.join(config.dataDir, 'caddy.exe');
  console.log('[home] downloading Caddy (one time, from caddyserver.com)...');
  const res = await fetch(DOWNLOAD, { redirect: 'follow' });
  if (!res.ok) throw new Error(`download failed (HTTP ${res.status})`);
  fs.writeFileSync(`${exe}.part`, Buffer.from(await res.arrayBuffer()));
  fs.renameSync(`${exe}.part`, exe);
  return exe;
}

function launch(exe, delay = 2000) {
  if (stopping) return;
  child = spawn(exe, ['run', '--config', path.join(dir, 'Caddyfile'), '--adapter', 'caddyfile'], {
    cwd: dir, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, XDG_DATA_HOME: dir, XDG_CONFIG_HOME: dir },
  });
  const onData = (d) => {
    for (const line of String(d).split(/\r?\n/)) {
      if (/certificate obtained successfully|certificate is still valid|serving initial configuration/i.test(line)) console.log('[home] https: ready');
      else if (/requires TLS|endpoint disabled|no automatic HTTPS/i.test(line)) continue; // expected when serving by address (no domain)
      else if (/"level":"(error|warn)"|error|failed/i.test(line)) console.log(`[home] https: ${line.replace(/^\S+\s+/, '').slice(0, 220)}`);
    }
  };
  child.stdout.on('data', onData);
  child.stderr.on('data', onData);
  child.on('exit', (code) => {
    child = null;
    if (stopping) return;
    console.log(`[home] https: Caddy stopped (${code}); restarting in ${Math.round(delay / 1000)}s`);
    setTimeout(() => launch(exe, Math.min(delay * 2, 60000)), delay).unref();
  });
}

export async function startCaddy() {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'Caddyfile'), caddyfile());
  launch(await ensureExe());
}

export function stopCaddy() {
  stopping = true;
  try { child?.kill(); } catch { /* gone */ }
}
