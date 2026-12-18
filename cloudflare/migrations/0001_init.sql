-- Grey Signal on Cloudflare D1: inbox, stats, sessions, rate limits and small settings.

CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE threads (
  id INTEGER PRIMARY KEY AUTOINCREMENT, subject TEXT NOT NULL, subject_norm TEXT NOT NULL,
  contact_email TEXT NOT NULL, contact_name TEXT NOT NULL DEFAULT '',
  folder TEXT NOT NULL DEFAULT 'inbox', unread INTEGER NOT NULL DEFAULT 0,
  last_at INTEGER NOT NULL, created INTEGER NOT NULL);
CREATE INDEX th_folder ON threads(folder, last_at);
CREATE INDEX th_contact ON threads(contact_email, subject_norm, last_at);

CREATE TABLE messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT, thread_id INTEGER,
  direction TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'mail', source TEXT NOT NULL DEFAULT 'email',
  from_name TEXT NOT NULL DEFAULT '', from_email TEXT NOT NULL, to_json TEXT NOT NULL DEFAULT '[]',
  reply_to TEXT, subject TEXT NOT NULL DEFAULT '', body TEXT NOT NULL DEFAULT '',
  message_id TEXT, in_reply_to TEXT, refs TEXT NOT NULL DEFAULT '', created INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'received', error TEXT NOT NULL DEFAULT '',
  attempts INTEGER NOT NULL DEFAULT 0, next_try INTEGER NOT NULL DEFAULT 0,
  pending_json TEXT NOT NULL DEFAULT '[]', ip TEXT, note TEXT NOT NULL DEFAULT '');
CREATE INDEX msg_thread ON messages(thread_id);
CREATE INDEX msg_mid ON messages(message_id);
CREATE INDEX msg_queue ON messages(status, next_try);

CREATE TABLE sessions (id TEXT PRIMARY KEY, csrf TEXT NOT NULL, exp INTEGER NOT NULL, ua TEXT NOT NULL DEFAULT '');

CREATE TABLE events (kind TEXT NOT NULL, ip TEXT NOT NULL, ts INTEGER NOT NULL);
CREATE INDEX ev_idx ON events(kind, ip, ts);

CREATE TABLE hits (
  id TEXT PRIMARY KEY, ts INTEGER NOT NULL, day TEXT NOT NULL, month TEXT NOT NULL, kind TEXT NOT NULL,
  path TEXT NOT NULL DEFAULT '', visitor TEXT NOT NULL, referrer TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL DEFAULT '', host TEXT NOT NULL DEFAULT '', platform TEXT NOT NULL DEFAULT '');
CREATE INDEX hits_month ON hits(month, kind);
CREATE INDEX hits_day ON hits(day);
