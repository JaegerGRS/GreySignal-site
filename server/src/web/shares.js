// Shared folders: lets the public see chosen folders on this PC as plain web pages at /s/<name>/.
// Read-only, web file types only (no listing, no hidden files, no way out of the folder), and every page is sandboxed
// so a page in a shared folder can never touch the admin or your session.
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { baseHeaders, send } from './http.js';

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2',
};
const SHARE_CSP = "sandbox allow-scripts allow-popups; default-src 'none'; img-src 'self' data: https:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; script-src 'self' 'unsafe-inline'; connect-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i;

export const shares = new Map(); // name -> real folder

const norm = (p) => path.resolve(p).toLowerCase();
const inside = (child, parent) => { const c = norm(child), p = norm(parent); return c === p || c.startsWith(p + path.sep); };

// Never share places that hold secrets or system files, or anything above them.
function dangerous(root) {
  if (path.parse(root).root.toLowerCase() === root.toLowerCase() || root.split(path.sep).filter(Boolean).length < 2) return 'a whole drive or top-level folder cannot be shared';
  const system = [process.env.SystemRoot, process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.ProgramData, process.env.APPDATA, process.env.LOCALAPPDATA, config.dataDir, config.root].filter(Boolean);
  for (const s of system) if (inside(root, s) || inside(s, root)) return 'it contains or is inside a system, program or Grey Signal data folder';
  if (process.env.USERPROFILE && inside(process.env.USERPROFILE, root)) return 'it contains your whole user profile';
  return '';
}

export function loadShares() {
  shares.clear();
  for (const entry of String(config.shareFolders || '').split(';').map((s) => s.trim()).filter(Boolean)) {
    const i = entry.indexOf('|');
    const name = entry.slice(0, i).trim().toLowerCase();
    const dir = entry.slice(i + 1).trim();
    if (i < 1 || !/^[a-z0-9][a-z0-9-]{0,39}$/.test(name)) { console.log(`[share] skipped "${entry.slice(0, 60)}": use a short name (letters, numbers, dashes)`); continue; }
    try {
      const real = fs.realpathSync(dir);
      if (!fs.statSync(real).isDirectory()) throw new Error('not a folder');
      const why = dangerous(real);
      if (why) { console.log(`[share] skipped ${name}: ${why}`); continue; }
      shares.set(name, real);
      console.log(`[share] /s/${name}/ -> ${real}`);
    } catch (e) { console.log(`[share] skipped ${name}: ${e.code === 'ENOENT' ? 'folder not found' : e.message}`); }
  }
}

const redirect = (res, to) => { res.writeHead(301, baseHeaders({ Location: to, 'Cache-Control': 'no-store' })); res.end(); };

// Returns true when the request was for /s/<known share>/... and has been answered.
export function serveShare(req, res, urlPath) {
  const m = /^\/s\/([a-z0-9-]+)(\/.*)?$/.exec(urlPath);
  const root = m && shares.get(m[1]);
  if (!root) return false;
  if (req.method !== 'GET' && req.method !== 'HEAD') { send(res, 405, 'Method not allowed', { Allow: 'GET, HEAD' }); return true; }
  const miss = () => { send(res, 404, 'Not found', { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }); return true; };
  if (m[2] === undefined) { redirect(res, `/s/${m[1]}/`); return true; }

  let rel;
  try { rel = decodeURIComponent(m[2]); } catch { return miss(); }
  if (/[\0\\:*?"<>|]/.test(rel)) return miss(); // backslashes, drive letters, alternate data streams, wildcards
  const segs = rel.split('/').filter(Boolean);
  if (segs.some((s) => s === '..' || s === '.' || s.startsWith('.') || /[. ]$/.test(s) || s.length > 200 || RESERVED.test(s))) return miss();

  let full = path.join(root, ...segs);
  try {
    let st = fs.statSync(full);
    if (st.isDirectory()) {
      if (!rel.endsWith('/')) { redirect(res, `/s/${m[1]}${m[2]}/`); return true; }
      const idx = ['index.html', 'index.htm'].map((f) => path.join(full, f)).find((f) => fs.existsSync(f));
      if (!idx) return miss(); // never a folder listing
      full = idx; st = fs.statSync(full);
    }
    const real = fs.realpathSync(full); // a shortcut/junction inside the folder can't lead outside it
    const type = TYPES[path.extname(real).toLowerCase()];
    if (!type || !real.startsWith(root + path.sep) || !st.isFile()) return miss();
    const isPage = type.startsWith('text/html');
    const etag = `W/"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
    const headers = { 'Content-Type': type, 'Cache-Control': isPage ? 'no-cache' : 'public, max-age=300', ETag: etag, 'Content-Security-Policy': SHARE_CSP, 'Cross-Origin-Resource-Policy': 'cross-origin', 'X-Robots-Tag': 'noindex' };
    if (type.startsWith('font/')) headers['Access-Control-Allow-Origin'] = '*';
    if (req.headers['if-none-match'] === etag) { res.writeHead(304, baseHeaders(headers)); res.end(); return true; }
    res.writeHead(200, baseHeaders({ ...headers, 'Content-Length': st.size }));
    if (req.method === 'HEAD') { res.end(); return true; }
    fs.createReadStream(real).pipe(res);
    return true;
  } catch { return miss(); }
}
