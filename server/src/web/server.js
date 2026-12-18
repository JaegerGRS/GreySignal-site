// HTTP server: the guards every request passes through, then the router.
import http from 'node:http';
import { config } from '../config.js';
import { handleAdmin } from './admin.js';
import { HttpError, adminIpAllowed, allowRequest, clientIp, hostAllowed, json, send } from './http.js';
import { handleClick, handleContact, notFound, serveStatic, trackView } from './public.js';
import { serveShare } from './shares.js';
import { handleLive, handlePair, handlePing, handleSpecs, handleSpecsJson, handleStream } from './rig-api.js';

const needPost = (req, res) => (req.method === 'POST' ? true : (send(res, 405, 'POST only', { Allow: 'POST' }), false));

async function route(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;
  const ip = clientIp(req);

  if (p === '/api/contact') return needPost(req, res) && handleContact(req, res);
  if (p === '/api/click') return needPost(req, res) && handleClick(req, res);
  if (p === '/api/rig.json') return handleSpecsJson(req, res);
  if (p === '/api/rig/stream') return req.method === 'GET' ? handleStream(req, res) : send(res, 405, 'GET only', { Allow: 'GET' });
  if (p === '/api/rig/pair') return needPost(req, res) && handlePair(req, res);
  if (p === '/api/rig/ping') return handlePing(req, res);
  if (p === '/api/rig/live') return needPost(req, res) && handleLive(req, res);
  if (p === '/api/rig') return needPost(req, res) && handleSpecs(req, res);

  if (p === '/admin' || p.startsWith('/admin/')) {
    // optional: only your own address(es) may even see the admin; everyone else gets an ordinary 404
    if (!adminIpAllowed(ip, req)) return notFound(req, res);
    return handleAdmin(req, res, url, ip);
  }

  if (serveShare(req, res, p)) return;
  if (req.method === 'POST') return send(res, 405, 'Method not allowed', { Allow: 'GET, HEAD' });
  if (!serveStatic(req, res, p, (page) => trackView(req, page, ip))) notFound(req, res);
}

export function startWeb() {
  const server = http.createServer({ maxHeaderSize: 16384 }, async (req, res) => {
    try {
      if (!hostAllowed(req)) return send(res, 421, 'Misdirected Request', { Connection: 'close' });
      if (!allowRequest(clientIp(req))) return send(res, 429, 'Too many requests', { 'Retry-After': '5' });
      if (!['GET', 'HEAD', 'POST'].includes(req.method)) return send(res, 405, 'Method not allowed', { Allow: 'GET, HEAD, POST' });
      if (!req.url.startsWith('/')) return send(res, 400, 'Bad request');
      await route(req, res);
    } catch (err) {
      if (err instanceof HttpError) { if (!res.headersSent) json(res, { ok: false, error: err.message }, err.status); return; }
      console.error('[web]', err);
      if (!res.headersSent) send(res, 500, 'Server error', { 'Content-Type': 'text/plain; charset=utf-8' });
    }
  });
  // slow-client defences: nobody gets to hold a connection open without sending data
  server.headersTimeout = 15000;
  server.requestTimeout = 30000;
  server.keepAliveTimeout = 5000;
  server.maxRequestsPerSocket = 1000;
  server.maxConnections = 2000;
  server.on('clientError', (err, socket) => {
    if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n'); else socket.destroy();
  });
  server.listen(config.httpPort, config.bindAddress, () => console.log(`[web] listening on ${config.bindAddress}:${config.httpPort}`));
  return server;
}
