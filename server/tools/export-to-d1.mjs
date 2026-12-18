// Exports the Node app's data (inbox, stats, published specs) as an SQL file for Cloudflare D1.
//
//   node tools/export-to-d1.mjs [dataDir] [outFile]
//   cd ../cloudflare && npx wrangler d1 execute grey-signal --remote --file=../server/d1-import.sql
//
// Run it against an EMPTY D1 database (right after the first deploy), because row ids are copied as they are.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

const dataDir = path.resolve(process.argv[2] || process.env.DATA_DIR || './data');
const outFile = path.resolve(process.argv[3] || './d1-import.sql');
const dbFile = path.join(dataDir, 'app.db');
if (!fs.existsSync(dbFile)) { console.error(`No database found at ${dbFile}`); process.exit(1); }

const db = new DatabaseSync(dbFile, { readOnly: true });
const lit = (v) => (v === null || v === undefined ? 'NULL' : typeof v === 'number' || typeof v === 'bigint' ? String(v) : `'${String(v).replace(/'/g, "''")}'`);
const out = ['-- Grey Signal data exported from the Node app', ''];
const counts = {};

function dump(table, cols, order = '') {
  const rows = db.prepare(`SELECT ${cols.join(', ')} FROM ${table} ${order}`).all();
  counts[table] = rows.length;
  for (const r of rows) out.push(`INSERT OR IGNORE INTO ${table} (${cols.join(', ')}) VALUES (${cols.map((c) => lit(r[c])).join(', ')});`);
}

dump('threads', ['id', 'subject', 'subject_norm', 'contact_email', 'contact_name', 'folder', 'unread', 'last_at', 'created'], 'ORDER BY id');
dump('messages', ['id', 'thread_id', 'direction', 'kind', 'source', 'from_name', 'from_email', 'to_json', 'reply_to', 'subject', 'body', 'message_id', 'in_reply_to', 'refs', 'created', 'status', 'error', 'attempts', 'next_try', 'pending_json', 'ip', 'note'], 'ORDER BY id');
// anything still waiting to be sent when you switch over will be retried by the Worker
dump('hits', ['id', 'ts', 'day', 'month', 'kind', 'path', 'visitor', 'referrer', 'url', 'host', 'platform'], 'ORDER BY ts, id');

const rigFile = path.join(dataDir, 'rig.json');
if (fs.existsSync(rigFile)) { out.push(`INSERT OR REPLACE INTO settings (key, value) VALUES ('rig_json', ${lit(fs.readFileSync(rigFile, 'utf8'))});`); counts.rig = 1; }

fs.writeFileSync(outFile, out.join('\n') + '\n');
console.log(`Wrote ${outFile}`);
for (const [k, v] of Object.entries(counts)) console.log(`  ${k}: ${v}`);
