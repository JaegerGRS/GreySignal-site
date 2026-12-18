// Incoming email: a small, locked-down SMTP server that only accepts mail for your own domain.
import fs from 'node:fs';
import path from 'node:path';
import { SMTPServer } from 'smtp-server';
import { simpleParser } from 'mailparser';
import { config } from '../config.js';
import { rateHit } from '../db.js';
import { oneLine } from '../data/store.js';
import { deliverInbound } from './outbound.js';

const stripHtml = (h) => h.replace(/<(br|\/p|\/div|\/li|\/h\d)[^>]*>/gi, '\n').replace(/<(style|script)[\s\S]*?<\/\1>/gi, '').replace(/<[^>]+>/g, '')
  .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/\n{3,}/g, '\n\n');

function loadCert() {
  if (config.tlsCert && config.tlsKey) return { cert: fs.readFileSync(config.tlsCert), key: fs.readFileSync(config.tlsKey) };
  const d = path.join(config.caddyCertDir, config.mailHost);
  const cert = path.join(d, `${config.mailHost}.crt`);
  const key = path.join(d, `${config.mailHost}.key`);
  return fs.existsSync(cert) && fs.existsSync(key) ? { cert: fs.readFileSync(cert), key: fs.readFileSync(key) } : null;
}

const reject = (code, text) => Object.assign(new Error(text), { responseCode: code });
const LOOPBACK = /^(127\.|::1$|::ffff:127\.)/;

export function startSmtp() {
  let tls = null;
  try { tls = loadCert(); } catch { /* run without STARTTLS */ }
  const open = new Map(); // connections per address right now

  const server = new SMTPServer({
    name: config.mailHost,
    banner: 'Grey Signal mail',
    authOptional: true,
    disabledCommands: tls ? ['AUTH'] : ['AUTH', 'STARTTLS'],
    disableReverseLookup: true,
    size: 10 * 1024 * 1024,
    maxClients: 50,
    socketTimeout: 60000,
    closeTimeout: 5000,
    ...(tls || {}),
    onConnect(session, cb) {
      const ip = session.remoteAddress || '';
      if ((open.get(ip) || 0) >= 5 || !rateHit('smtp-conn', ip, 30, 60)) return cb(reject(421, 'Too many connections, try later'));
      open.set(ip, (open.get(ip) || 0) + 1);
      cb();
    },
    onClose(session) {
      const ip = session.remoteAddress || '';
      const n = (open.get(ip) || 1) - 1;
      if (n <= 0) open.delete(ip); else open.set(ip, n);
    },
    onMailFrom(address, session, cb) {
      // nobody outside this machine may send mail pretending to be your own domain
      const d = String(address.address || '').split('@').pop().toLowerCase();
      if (d === config.domain && !LOOPBACK.test(session.remoteAddress || '')) return cb(reject(550, 'Sender address rejected'));
      cb();
    },
    onRcptTo(address, session, cb) {
      const domain = address.address.split('@').pop().toLowerCase();
      if (domain !== config.domain) return cb(reject(550, 'Relay access denied'));
      if (session.envelope.rcptTo.length >= 20) return cb(reject(452, 'Too many recipients'));
      cb();
    },
    onData(stream, session, cb) {
      simpleParser(stream).then((parsed) => {
        if (stream.sizeExceeded) return cb(reject(552, 'Message too large'));
        const ip = session.remoteAddress || '';
        if (!rateHit('smtp', ip, 60, 3600) || !rateHit('smtp-all', 'all', 600, 3600)) return cb(reject(450, 'Too many messages, try later'));
        const from = parsed.from?.value?.[0];
        const fromEmail = (from?.address || session.envelope.mailFrom?.address || '').toLowerCase();
        if (!fromEmail) return cb(reject(550, 'Missing sender'));
        const text = (parsed.text || (parsed.html ? stripHtml(parsed.html) : '')).trim().slice(0, 100000);
        const atts = (parsed.attachments || []).map((a) => oneLine(a.filename || a.contentType, 80));
        deliverInbound({
          source: 'smtp', fromEmail, fromName: from?.name || '', subject: parsed.subject || '',
          body: text || '(empty message)', messageId: parsed.messageId, inReplyTo: parsed.inReplyTo,
          refs: Array.isArray(parsed.references) ? parsed.references : parsed.references ? [parsed.references] : [],
          to: session.envelope.rcptTo.map((r) => r.address), ip,
          autoSubmitted: /auto-(replied|generated)/i.test(String(parsed.headers.get('auto-submitted') || '')),
          note: atts.length ? `${atts.length} attachment(s) not stored: ${atts.join(', ')}` : '',
        });
        cb();
      }).catch((e) => cb(e));
    },
  });
  server.on('error', (e) => console.error('[smtp]', e.message));
  server.listen(config.smtpPort, config.smtpBind, () => console.log(`[smtp] listening on ${config.smtpBind}:${config.smtpPort} (${tls ? 'STARTTLS on' : 'no TLS certificate, STARTTLS off'})`));

  // pick up renewed certificates
  setInterval(() => {
    try { const c = loadCert(); if (c) server.updateSecureContext(c); } catch { /* keep the old one */ }
  }, 12 * 3600 * 1000).unref();
  return server;
}
