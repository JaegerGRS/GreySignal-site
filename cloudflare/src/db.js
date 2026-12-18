// D1 helpers (async equivalents of the Node app's SQLite helpers).
import { now } from './util.js';

export const first = (env, sql, ...p) => env.DB.prepare(sql).bind(...p).first();
export async function all(env, sql, ...p) { return (await env.DB.prepare(sql).bind(...p).all()).results; }
export async function run(env, sql, ...p) {
  const r = await env.DB.prepare(sql).bind(...p).run();
  return { id: r.meta.last_row_id, changes: r.meta.changes };
}
export const stmt = (env, sql, ...p) => env.DB.prepare(sql).bind(...p);

export async function getSetting(env, key) { return (await first(env, 'SELECT value FROM settings WHERE key = ?', key))?.value; }
export const setSetting = (env, key, value) => run(env, 'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, value);

export async function rateCount(env, kind, ip, windowSec) {
  return (await first(env, 'SELECT COUNT(*) AS c FROM events WHERE kind = ? AND ip = ? AND ts > ?', kind, ip, now() - windowSec)).c;
}
export const rateAdd = (env, kind, ip) => run(env, 'INSERT INTO events (kind, ip, ts) VALUES (?, ?, ?)', kind, ip, now());
// Returns false (and records nothing) once the limit is reached.
export async function rateHit(env, kind, ip, limit, windowSec) {
  if ((await rateCount(env, kind, ip, windowSec)) >= limit) return false;
  await rateAdd(env, kind, ip);
  return true;
}
