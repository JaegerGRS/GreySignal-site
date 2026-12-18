// The PC app's API: token-protected endpoints plus the public live stream and spec reading.
import { config } from '../config.js';
import { rateAdd, rateCount, rateHit } from '../db.js';
import { exchangePairingCode, loadRig, rigTokenOk, saveRig } from '../data/rig.js';
import { addClient, clientCount, liveStatus, pushLive, sanitizeLive } from '../data/live.js';
import { baseHeaders, clientIp, json, readJson, send } from './http.js';

const streamsByIp = new Map();
export function handleStream(req, res) {
  const ip = clientIp(req);
  if (clientCount() >= 300 || (streamsByIp.get(ip) || 0) >= 6) return send(res, 429, 'Too many streams');
  streamsByIp.set(ip, (streamsByIp.get(ip) || 0) + 1);
  res.writeHead(200, baseHeaders({ 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no' }));
  res.write('retry: 3000\n\n');
  addClient(res);
  res.on('close', () => {
    const n = (streamsByIp.get(ip) || 1) - 1;
    if (n <= 0) streamsByIp.delete(ip); else streamsByIp.set(ip, n);
  });
}

// Checks the PC app's bearer token. Failed attempts are rate limited per visitor address. Returns true when allowed.
function authorised(req, res) {
  if (rigTokenOk(req.headers.authorization)) return true;
  const ip = clientIp(req);
  if (rateCount('rig-auth', ip, 3600) >= 60) json(res, { ok: false }, 429);
  else { rateAdd('rig-auth', ip); json(res, { ok: false }, 401); }
  return false;
}

// A one-time admin-generated key exchanges for a unique, revocable PC token.
export async function handlePair(req, res) {
  const ip = clientIp(req);
  if (!rateHit('rig-pair', ip, 10, 3600)) return json(res, { ok: false }, 429);
  if (!config.siteUrl.startsWith('https://')) return json(res, { ok: false, error: 'Pairing requires HTTPS on the VPS.' }, 503);
  const forwardedProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  if (!req.socket.encrypted && forwardedProto !== 'https') return json(res, { ok: false, error: 'Pairing keys must be exchanged over HTTPS.' }, 400);
  const body = await readJson(req, 2048);
  const paired = exchangePairingCode(body.key, body.label);
  if (!paired) return json(res, { ok: false }, 401);
  return json(res, { ok: true, server: config.siteUrl, token: paired.token, deviceId: paired.deviceId });
}

// Lets the PC app verify its address and token (and see a clear error) before it starts streaming.
export function handlePing(req, res) {
  if (!authorised(req, res)) return;
  json(res, { ok: true, domain: config.domain, serverTime: Date.now(), lastSampleAgeSec: liveStatus().lastAgeSec });
}

export async function handleLive(req, res) {
  if (!authorised(req, res)) return;
  const sample = sanitizeLive(await readJson(req, 4096));
  if (!sample) return json(res, { ok: false }, 422);
  const viewers = liveStatus().viewers;
  return pushLive(sample) ? json(res, { ok: true, viewers }) : json(res, { ok: false, error: 'Slow down', viewers }, 429);
}

export async function handleSpecs(req, res) {
  if (!authorised(req, res)) return;
  return saveRig(await readJson(req, 65536)) ? json(res, { ok: true }) : json(res, { ok: false }, 422);
}

export function handleSpecsJson(req, res) {
  send(res, 200, JSON.stringify(loadRig() || { published: false }), { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=20' });
}
