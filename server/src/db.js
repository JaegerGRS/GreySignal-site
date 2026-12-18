import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';

fs.mkdirSync(config.dataDir, { recursive: true });
export const db = new DatabaseSync(path.join(config.dataDir, 'app.db'));

db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA synchronous = FULL;
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS threads (
  id INTEGER PRIMARY KEY AUTOINCREMENT, subject TEXT NOT NULL, subject_norm TEXT NOT NULL,
  contact_email TEXT NOT NULL, contact_name TEXT NOT NULL DEFAULT '',
  folder TEXT NOT NULL DEFAULT 'inbox', unread INTEGER NOT NULL DEFAULT 0,
  last_at INTEGER NOT NULL, created INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS th_folder ON threads(folder, last_at);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT, thread_id INTEGER,
  direction TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'mail', source TEXT NOT NULL DEFAULT 'smtp',
  from_name TEXT NOT NULL DEFAULT '', from_email TEXT NOT NULL, to_json TEXT NOT NULL DEFAULT '[]',
  reply_to TEXT, subject TEXT NOT NULL DEFAULT '', body TEXT NOT NULL DEFAULT '',
  message_id TEXT, in_reply_to TEXT, refs TEXT NOT NULL DEFAULT '', created INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'received', error TEXT NOT NULL DEFAULT '',
  attempts INTEGER NOT NULL DEFAULT 0, next_try INTEGER NOT NULL DEFAULT 0,
  pending_json TEXT NOT NULL DEFAULT '[]', ip TEXT, note TEXT NOT NULL DEFAULT '');
CREATE INDEX IF NOT EXISTS msg_thread ON messages(thread_id);
CREATE INDEX IF NOT EXISTS msg_mid ON messages(message_id);
CREATE INDEX IF NOT EXISTS msg_queue ON messages(status, next_try);
CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, csrf TEXT NOT NULL, exp INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS hits (
  id TEXT PRIMARY KEY, ts INTEGER NOT NULL, day TEXT NOT NULL, month TEXT NOT NULL, kind TEXT NOT NULL,
  path TEXT NOT NULL DEFAULT '', visitor TEXT NOT NULL, referrer TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL DEFAULT '', host TEXT NOT NULL DEFAULT '', platform TEXT NOT NULL DEFAULT '');
CREATE INDEX IF NOT EXISTS hits_month ON hits(month, kind);
CREATE INDEX IF NOT EXISTS hits_day ON hits(day);
CREATE TABLE IF NOT EXISTS events (kind TEXT NOT NULL, ip TEXT NOT NULL, ts INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS ev_idx ON events(kind, ip, ts);
CREATE TABLE IF NOT EXISTS rig_pairings (
  id TEXT PRIMARY KEY, code_hash TEXT NOT NULL UNIQUE, created INTEGER NOT NULL,
  expires INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS rig_devices (
  id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, label TEXT NOT NULL,
  created INTEGER NOT NULL, revoked INTEGER NOT NULL DEFAULT 0
);
`);

// databases created before sessions were bound to the browser get the extra column
try { db.exec("ALTER TABLE sessions ADD COLUMN ua TEXT NOT NULL DEFAULT ''"); } catch { /* already there */ }

export const now = () => Math.floor(Date.now() / 1000);

const cache = new Map();
function prep(sql) {
  let s = cache.get(sql);
  if (!s) { s = db.prepare(sql); cache.set(sql, s); }
  return s;
}
export const get = (sql, ...p) => prep(sql).get(...p);
export const all = (sql, ...p) => prep(sql).all(...p);
export const run = (sql, ...p) => {
  const r = prep(sql).run(...p);
  return { id: Number(r.lastInsertRowid), changes: Number(r.changes) };
};

export const getSetting = (k) => get('SELECT value FROM settings WHERE key = ?', k)?.value;
export const setSetting = (k, v) => run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', k, v);

export function rateCount(kind, ip, windowSec) {
  return get('SELECT COUNT(*) AS c FROM events WHERE kind = ? AND ip = ? AND ts > ?', kind, ip, now() - windowSec).c;
}
export function rateAdd(kind, ip) {
  run('DELETE FROM events WHERE ts < ?', now() - 86400);
  run('INSERT INTO events (kind, ip, ts) VALUES (?, ?, ?)', kind, ip, now());
}
// Returns false (and records nothing) once the limit is reached.
export function rateHit(kind, ip, limit, windowSec) {
  if (rateCount(kind, ip, windowSec) >= limit) return false;
  rateAdd(kind, ip);
  return true;
}
