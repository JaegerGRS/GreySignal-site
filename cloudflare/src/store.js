// Inbox storage: threads and messages (inbound website/email messages, outbound replies).
import { all, first, run } from './db.js';
import { normSubject, now, oneLine, randomHex } from './util.js';

export const newMessageId = (domain) => `<${randomHex(16)}@${domain}>`;

// Stores an incoming message (from email or the website form), threading it by headers or sender+subject.
export async function addInbound(env, m) {
  const t = now();
  const email = m.fromEmail.toLowerCase();
  const subject = oneLine(m.subject, 300) || '(no subject)';
  const norm = normSubject(subject);
  const ids = [m.inReplyTo, ...(m.refs || [])].filter(Boolean).slice(0, 12);
  let threadId = null;

  if (ids.length) {
    const r = await first(env, `SELECT thread_id FROM messages WHERE message_id IN (${ids.map(() => '?').join(',')}) AND thread_id IS NOT NULL LIMIT 1`, ...ids);
    if (r) threadId = r.thread_id;
  }
  if (!threadId && m.source === 'email') {
    const r = await first(env, 'SELECT id FROM threads WHERE contact_email = ? AND subject_norm = ? AND last_at > ? ORDER BY last_at DESC LIMIT 1', email, norm, t - 30 * 86400);
    if (r) threadId = r.id;
  }
  if (threadId) {
    await run(env, "UPDATE threads SET last_at = ?, unread = 1, folder = CASE WHEN folder IN ('archive','trash','sent') THEN 'inbox' ELSE folder END WHERE id = ?", t, threadId);
  } else {
    threadId = (await run(env, 'INSERT INTO threads (subject, subject_norm, contact_email, contact_name, folder, unread, last_at, created) VALUES (?, ?, ?, ?, ?, 1, ?, ?)',
      subject, norm, email, oneLine(m.fromName, 120), 'inbox', t, t)).id;
  }
  const id = (await run(env, `INSERT INTO messages (thread_id, direction, kind, source, from_name, from_email, to_json, reply_to, subject, body, message_id, in_reply_to, refs, created, status, ip, note)
    VALUES (?, 'in', 'mail', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'received', ?, ?)`,
    threadId, m.source, oneLine(m.fromName, 120), email, JSON.stringify(m.to || []), null, subject, m.body || '',
    m.messageId || newMessageId(env.DOMAIN), m.inReplyTo || null, (m.refs || []).join(' '), t, m.ip || null, m.note || '')).id;
  return { threadId, messageId: id };
}

// Queues an outgoing message for the delivery worker (see mail.js processQueue).
export async function queueMail(env, { threadId = null, kind = 'mail', from, to, subject, text, replyTo = null, inReplyTo = null, refs = [] }) {
  const t = now();
  const id = (await run(env, `INSERT INTO messages (thread_id, direction, kind, source, from_name, from_email, to_json, reply_to, subject, body, message_id, in_reply_to, refs, created, status, next_try, pending_json)
    VALUES (?, 'out', ?, 'admin', 'Grey Signal', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?)`,
    threadId, kind, from, JSON.stringify(to), replyTo, subject, text, newMessageId(env.DOMAIN), inReplyTo, refs.join(' '), t, t, JSON.stringify(to))).id;
  if (threadId && kind === 'mail') await run(env, 'UPDATE threads SET last_at = ?, unread = 0 WHERE id = ?', t, threadId);
  return id;
}

export async function createThread(env, { subject, toEmail }) {
  const t = now();
  const s = oneLine(subject, 300) || '(no subject)';
  return (await run(env, 'INSERT INTO threads (subject, subject_norm, contact_email, folder, unread, last_at, created) VALUES (?, ?, ?, ?, 0, ?, ?)',
    s, normSubject(s), toEmail.toLowerCase(), 'sent', t, t)).id;
}

export async function unreadCount(env) {
  return (await first(env, "SELECT COUNT(*) AS c FROM threads WHERE folder = 'inbox' AND unread = 1")).c;
}

const LIST_COLS = `t.*, (SELECT body FROM messages WHERE thread_id = t.id AND kind = 'mail' ORDER BY created DESC, id DESC LIMIT 1) AS preview,
  (SELECT COUNT(*) FROM messages WHERE thread_id = t.id AND kind = 'mail') AS n`;

export function listThreads(env, folder, q) {
  if (q) {
    const like = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
    return all(env, `SELECT ${LIST_COLS} FROM threads t WHERE t.folder != 'trash' AND (t.subject LIKE ? ESCAPE '\\' OR t.contact_email LIKE ? ESCAPE '\\' OR t.contact_name LIKE ? ESCAPE '\\'
      OR EXISTS (SELECT 1 FROM messages m WHERE m.thread_id = t.id AND m.body LIKE ? ESCAPE '\\')) ORDER BY t.last_at DESC LIMIT 200`, like, like, like, like);
  }
  if (folder === 'sent') {
    return all(env, `SELECT ${LIST_COLS} FROM threads t WHERE t.folder != 'trash' AND EXISTS (SELECT 1 FROM messages m WHERE m.thread_id = t.id AND m.direction = 'out' AND m.kind = 'mail') ORDER BY t.last_at DESC LIMIT 200`);
  }
  return all(env, `SELECT ${LIST_COLS} FROM threads t WHERE t.folder = ? ORDER BY t.last_at DESC LIMIT 200`, folder);
}
