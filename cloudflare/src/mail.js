// Email in and out on Cloudflare:
//  - inbound: Cloudflare Email Routing delivers to the Worker's email() handler (parsed here, stored in D1, and a copy forwarded to your Gmail)
//  - outbound: Cloudflare Email Service (env.EMAIL binding) or any Resend-compatible API, with automatic retries via the cron trigger.
import PostalMime from 'postal-mime';
import { all, first, rateAdd, rateCount, run } from './db.js';
import { addInbound, queueMail } from './store.js';
import { now, oneLine } from './util.js';

const RETRY_DELAYS = [60, 300, 900, 3600, 10800, 21600, 43200, 43200];
const PERMANENT = new Set(['E_VALIDATION_ERROR', 'E_FIELD_MISSING', 'E_TOO_MANY_RECIPIENTS', 'E_SENDER_NOT_VERIFIED', 'E_RECIPIENT_NOT_ALLOWED',
  'E_SENDER_DOMAIN_NOT_AVAILABLE', 'E_CONTENT_TOO_LARGE', 'E_HEADER_NOT_ALLOWED', 'E_HEADER_USE_API_FIELD', 'E_HEADER_VALUE_INVALID', 'E_HEADER_NAME_INVALID']);

export const mailDriver = (env) => env.MAIL_DRIVER || (env.EMAIL ? 'cloudflare' : env.RESEND_API_KEY ? 'resend' : 'none');
export const sendFromList = (env) => [env.FROM_ADDRESS, ...String(env.ALIASES || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)].filter((v, i, a) => v && a.indexOf(v) === i);

// Sends one email to one recipient. Throws an Error with .permanent set when retrying would not help.
async function sendOne(env, msg, rcpt) {
  const headers = {};
  if (msg.in_reply_to) headers['In-Reply-To'] = msg.in_reply_to;
  if (msg.refs) headers.References = msg.refs;
  if (msg.kind === 'notify') headers['Auto-Submitted'] = 'auto-generated';
  const driver = mailDriver(env);

  if (driver === 'cloudflare') {
    try {
      const res = await env.EMAIL.send({
        to: rcpt, from: { email: msg.from_email, name: msg.from_name || 'Grey Signal' }, subject: msg.subject, text: msg.body,
        ...(msg.reply_to ? { replyTo: msg.reply_to } : {}), ...(Object.keys(headers).length ? { headers } : {}),
      });
      return res?.messageId || null;
    } catch (err) {
      throw Object.assign(new Error(`${err.code ? err.code + ': ' : ''}${err.message}`), { permanent: PERMANENT.has(err.code) });
    }
  }

  if (driver === 'resend') {
    const res = await fetch(env.RESEND_URL || 'https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: `${msg.from_name || 'Grey Signal'} <${msg.from_email}>`, to: [rcpt], subject: msg.subject, text: msg.body, ...(msg.reply_to ? { reply_to: msg.reply_to } : {}), ...(Object.keys(headers).length ? { headers } : {}) }),
    });
    if (res.ok) return (await res.json().catch(() => ({}))).id || null;
    const body = (await res.text().catch(() => '')).slice(0, 200);
    throw Object.assign(new Error(`Mail API ${res.status}: ${body}`), { permanent: res.status >= 400 && res.status < 500 && res.status !== 429 });
  }

  throw Object.assign(new Error('No email sending is configured (add the EMAIL binding or RESEND_API_KEY).'), { permanent: false });
}

let working = false;
export async function processQueue(env) {
  if (working) return;
  working = true;
  try {
    const t = now();
    await run(env, "UPDATE messages SET status = 'queued' WHERE direction = 'out' AND status = 'sending' AND next_try < ?", t - 600);
    for (const msg of await all(env, "SELECT * FROM messages WHERE direction = 'out' AND status = 'queued' AND next_try <= ? ORDER BY id LIMIT 20", t)) {
      if ((await run(env, "UPDATE messages SET status = 'sending' WHERE id = ? AND status = 'queued'", msg.id)).changes !== 1) continue; // another run took it
      const pending = JSON.parse(msg.pending_json);
      const still = [];
      let permanent = '', temporary = '';
      for (const rcpt of pending) {
        try {
          const mid = await sendOne(env, msg, rcpt);
          if (mid && !msg.provider_id_set) {
            // keep the provider's Message-ID so replies thread back into this conversation
            const id = /^<.+>$/.test(mid) ? mid : `<${mid}>`;
            await run(env, 'UPDATE messages SET message_id = ? WHERE id = ?', id, msg.id);
            msg.provider_id_set = true;
          }
        } catch (err) {
          if (err.permanent) permanent += `${rcpt}: ${err.message} `;
          else { still.push(rcpt); temporary = `${rcpt}: ${err.message}`; }
        }
      }
      if (!still.length) {
        await run(env, 'UPDATE messages SET status = ?, error = ?, pending_json = ? WHERE id = ?', permanent ? 'failed' : 'sent', permanent.trim(), '[]', msg.id);
      } else {
        const attempts = msg.attempts + 1;
        if (attempts >= RETRY_DELAYS.length) {
          await run(env, "UPDATE messages SET status = 'failed', error = ?, attempts = ?, pending_json = ? WHERE id = ?", `Gave up: ${temporary}`, attempts, JSON.stringify(still), msg.id);
        } else {
          await run(env, "UPDATE messages SET status = 'queued', error = ?, attempts = ?, next_try = ?, pending_json = ? WHERE id = ?",
            `Retrying: ${temporary}`, attempts, now() + RETRY_DELAYS[attempts - 1], JSON.stringify(still), msg.id);
        }
      }
    }
  } finally {
    working = false;
  }
}

// Emails the owner (FORWARD_TO) about a new website-form message. Free to verified Email Routing destinations.
async function notifyOwner(env, m, threadId) {
  const to = String(env.FORWARD_TO || '').trim().toLowerCase();
  if (!to || m.fromEmail === to) return;
  if (/^(mailer-daemon|postmaster|no-?reply)@/i.test(m.fromEmail)) return;
  if ((await rateCount(env, 'notify', 'all', 3600)) >= 30) return;
  await rateAdd(env, 'notify', 'all');
  await queueMail(env, {
    kind: 'notify', from: env.FROM_ADDRESS, to: [to], replyTo: m.fromEmail, subject: `[Grey Signal] ${m.subject}`,
    text: `New website message from ${m.fromName ? `${m.fromName} ` : ''}<${m.fromEmail}>\n\n${m.body}\n\n---\nReply from the site: ${env.SITE_URL}/admin/t/${threadId}\n`,
  });
}

// A message from the website contact form.
export async function deliverWebMessage(env, m) {
  const { threadId } = await addInbound(env, m);
  await notifyOwner(env, m, threadId);
  return threadId;
}

const stripHtml = (h) => h.replace(/<(br|\/p|\/div|\/li|\/h\d)[^>]*>/gi, '\n').replace(/<(style|script)[\s\S]*?<\/\1>/gi, '').replace(/<[^>]+>/g, '')
  .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/\n{3,}/g, '\n\n');

// Cloudflare Email Routing -> Worker email() handler.
export async function handleInbound(message, env) {
  if (message.rawSize > 5 * 1024 * 1024) { message.setReject('Message too large'); return; }
  const raw = await new Response(message.raw).arrayBuffer();
  const parsed = await PostalMime.parse(raw);
  const fromEmail = String(parsed.from?.address || message.from || '').toLowerCase();
  if (!fromEmail) { message.setReject('Missing sender'); return; }
  const auto = String(message.headers.get('auto-submitted') || '').toLowerCase();
  const text = (parsed.text || (parsed.html ? stripHtml(parsed.html) : '')).trim().slice(0, 100000);
  const atts = (parsed.attachments || []).map((a) => oneLine(a.filename || a.mimeType, 80));
  const refs = String(parsed.references || '').split(/\s+/).filter(Boolean);

  await addInbound(env, {
    source: 'email', fromEmail, fromName: parsed.from?.name || '', subject: parsed.subject || '', body: text || '(empty message)',
    messageId: parsed.messageId, inReplyTo: parsed.inReplyTo, refs, to: [message.to],
    note: atts.length ? `${atts.length} attachment(s) not stored here (still in the copy sent to your Gmail): ${atts.join(', ')}` : '',
  });

  // forward the original (with attachments) to your own address, unless it is automated mail or from yourself
  const forwardTo = String(env.FORWARD_TO || '').trim();
  if (forwardTo && fromEmail !== forwardTo.toLowerCase() && !(auto && auto !== 'no') && !/^(mailer-daemon|postmaster)@/i.test(fromEmail)) {
    try { await message.forward(forwardTo); } catch (err) { console.error('forward failed:', err.message); }
  }
}
