// Outgoing email: signing, three ways to send (Cloudflare Email Service, SMTP relay, direct), the retry queue, and
// the owner notification for every new message.
import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import nodemailer from 'nodemailer';
import { config } from '../config.js';
import { all, getSetting, now, rateAdd, rateCount, run, setSetting } from '../db.js';
import { addInbound, queueMail } from '../data/store.js';

export const DKIM_SELECTOR = 'mail';
const RETRY_DELAYS = [60, 300, 900, 3600, 10800, 21600, 43200, 43200];

// ---------- DKIM (proves mail really came from your domain when sending directly or through a relay) ----------
export function ensureDkim() {
  if (!getSetting('dkim_private')) {
    const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' },
    });
    setSetting('dkim_private', privateKey);
    setSetting('dkim_public', publicKey.replace(/-----[^-]+-----|\s+/g, ''));
  }
}
export const dkimPublic = () => getSetting('dkim_public') || '';
const dkimOpts = () => ({ domainName: config.domain, keySelector: DKIM_SELECTOR, privateKey: getSetting('dkim_private') });

// ---------- how mail is sent ----------
export function mailMode() {
  if (config.mailDriver === 'cloudflare' || (!config.mailDriver && config.cfAccountId && config.cfApiToken)) return 'cloudflare';
  if (config.relayUrl) return 'relay';
  return 'direct';
}

async function mxHosts(domain) {
  if (config.devMx) {
    const [host, port] = config.devMx.split(':');
    return [{ host, port: Number(port) || 25 }];
  }
  try {
    const mx = await dns.resolveMx(domain);
    if (mx.length) return mx.sort((a, b) => a.priority - b.priority).map((m) => ({ host: m.exchange, port: 25 }));
  } catch (e) {
    if (!['ENODATA', 'ENOTFOUND'].includes(e.code)) throw e;
  }
  return [{ host: domain, port: 25 }];
}

let relayTransport = null;
function getRelay() {
  if (!relayTransport) {
    const u = new URL(config.relayUrl);
    relayTransport = nodemailer.createTransport({
      host: u.hostname, port: Number(u.port) || (u.protocol === 'smtps:' ? 465 : 587), secure: u.protocol === 'smtps:',
      auth: u.username ? { user: decodeURIComponent(u.username), pass: decodeURIComponent(u.password) } : undefined,
      dkim: dkimOpts(),
    });
  }
  return relayTransport;
}

// Cloudflare Email Service REST API: the same sending service the Cloudflare version of this site uses.
async function sendViaCloudflare(msg, rcpt) {
  const headers = {};
  if (msg.in_reply_to) headers['In-Reply-To'] = msg.in_reply_to;
  if (msg.refs) headers.References = msg.refs;
  if (msg.kind === 'notify') headers['Auto-Submitted'] = 'auto-generated';
  const res = await fetch(`${config.cfEmailUrl || 'https://api.cloudflare.com'}/client/v4/accounts/${encodeURIComponent(config.cfAccountId)}/email/sending/send`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${config.cfApiToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      to: rcpt, from: { email: msg.from_email, name: msg.from_name || 'Grey Signal' }, subject: msg.subject, text: msg.body,
      ...(msg.reply_to ? { reply_to: msg.reply_to } : {}), ...(Object.keys(headers).length ? { headers } : {}),
    }),
    signal: AbortSignal.timeout(20000),
  });
  const body = await res.json().catch(() => ({}));
  if (res.ok && body.success !== false) {
    if ((body.result?.permanent_bounces || []).length) throw Object.assign(new Error(`${rcpt} bounced`), { responseCode: 550 });
    return;
  }
  const detail = (body.errors || []).map((e) => `${e.code} ${e.message}`).join('; ') || `HTTP ${res.status}`;
  // a rejected request will be rejected again, so only throttling and server trouble are retried
  throw Object.assign(new Error(`Cloudflare Email: ${detail}`), { responseCode: res.status >= 400 && res.status < 500 && res.status !== 429 ? 550 : 451 });
}

async function sendOne(msg, rcpt) {
  if (mailMode() === 'cloudflare') return sendViaCloudflare(msg, rcpt);

  const opts = {
    from: { name: msg.from_name || 'Grey Signal', address: msg.from_email },
    to: rcpt,
    subject: msg.subject,
    text: msg.body,
    messageId: msg.message_id,
    inReplyTo: msg.in_reply_to || undefined,
    references: msg.refs ? msg.refs.split(' ').filter(Boolean) : undefined,
    replyTo: msg.reply_to || undefined,
    envelope: { from: config.fromAddress, to: [rcpt] },
    headers: msg.kind === 'notify' ? { 'Auto-Submitted': 'auto-generated' } : undefined,
  };
  if (mailMode() === 'relay') return getRelay().sendMail(opts);

  let lastErr;
  for (const h of await mxHosts(rcpt.split('@').pop().toLowerCase())) {
    const transport = nodemailer.createTransport({
      host: h.host, port: h.port, secure: false, name: config.mailHost,
      connectionTimeout: 20000, greetingTimeout: 20000, socketTimeout: 60000,
      tls: { rejectUnauthorized: false }, dkim: dkimOpts(),
    });
    try {
      return await transport.sendMail(opts);
    } catch (e) {
      lastErr = e;
      if (e.responseCode >= 500 && e.responseCode < 600) throw e;
    } finally {
      transport.close();
    }
  }
  throw lastErr || new Error('No mail server found for recipient');
}

// ---------- the queue ----------
let working = false;
export async function processQueue() {
  if (working) return;
  working = true;
  try {
    for (const msg of all("SELECT * FROM messages WHERE direction = 'out' AND status = 'queued' AND next_try <= ? ORDER BY id LIMIT 20", now())) {
      run("UPDATE messages SET status = 'sending' WHERE id = ?", msg.id);
      const pending = JSON.parse(msg.pending_json);
      const still = [];
      let permanent = '';
      let temporary = '';
      for (const rcpt of pending) {
        try {
          await sendOne(msg, rcpt);
        } catch (e) {
          if (e.responseCode >= 500 && e.responseCode < 600) permanent += `${rcpt}: ${e.message} `;
          else { still.push(rcpt); temporary = `${rcpt}: ${e.message}`; }
        }
      }
      if (!still.length) {
        run('UPDATE messages SET status = ?, error = ?, pending_json = ? WHERE id = ?', permanent ? 'failed' : 'sent', permanent.trim(), '[]', msg.id);
      } else {
        const attempts = msg.attempts + 1;
        if (attempts >= RETRY_DELAYS.length) {
          run("UPDATE messages SET status = 'failed', error = ?, attempts = ?, pending_json = ? WHERE id = ?", `Gave up: ${temporary}`, attempts, JSON.stringify(still), msg.id);
        } else {
          run("UPDATE messages SET status = 'queued', error = ?, attempts = ?, next_try = ?, pending_json = ? WHERE id = ?",
            `Retrying: ${temporary}`, attempts, now() + RETRY_DELAYS[attempts - 1], JSON.stringify(still), msg.id);
        }
      }
    }
  } finally {
    working = false;
  }
}

export function resetStuck() {
  run("UPDATE messages SET status = 'queued' WHERE direction = 'out' AND status = 'sending'");
}

// ---------- new messages ----------
// Sends the owner a copy at their personal address (FORWARD_TO) with Reply-To set to the original sender.
function notifyOwner(m, threadId) {
  if (!config.forwardTo || m.fromEmail === config.forwardTo) return;
  if (/^(mailer-daemon|postmaster|no-?reply)@/i.test(m.fromEmail) || m.autoSubmitted) return;
  if (rateCount('notify', 'all', 3600) >= 30) return;
  rateAdd('notify', 'all');
  const via = m.source === 'web' ? 'website form' : 'email';
  queueMail({
    kind: 'notify', from: config.fromAddress, to: [config.forwardTo],
    replyTo: m.fromEmail,
    subject: `[Grey Signal] ${m.subject}`,
    text: `New ${via} message from ${m.fromName ? `${m.fromName} ` : ''}<${m.fromEmail}>\n\n${m.body}\n\n---\nReply from the site: ${config.siteUrl}/admin/t/${threadId}\n`,
  });
}

export function deliverInbound(m) {
  const { threadId } = addInbound(m);
  notifyOwner(m, threadId);
  return threadId;
}
