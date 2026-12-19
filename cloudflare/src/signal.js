// Live status for the site: is the Twitch channel live, and what is happening in the game?
// Twitch publishes a public preview picture while a channel is live and redirects to a placeholder when it is not,
// so no Twitch key is needed. Workers AI reads that picture and may only answer with one of MOODS.
// Only the cron trigger does this work (once a minute, mood every 5), so visitors can never run up usage.
import { getSetting, setSetting } from './db.js';
import { now } from './util.js';

export const MOODS = ['lobby', 'calm', 'contact', 'down', 'win', 'break'];
const MODEL = '@cf/google/gemma-4-26b-a4b-it';
const MOOD_EVERY = 270;  // seconds; Twitch refreshes the picture about every 5 minutes
const STALE_AFTER = 600; // if checks stop working, go back to sleep rather than claim to be live

const PROMPT = `This is one frame from a live stream of a shooter game. Decide what is happening in the game right now.
lobby: a menu, loadout, inventory, map, shop or matchmaking screen.
calm: in a match, moving, looting, scouting or holding, with no fight on screen.
contact: a fight: firing, enemies close, explosions, or taking damage.
down: the player is dead, spectating or on a defeat screen.
win: a victory or successful extraction screen.
break: no game visible, such as a starting soon or be right back screen, or only a webcam.
Reply with JSON only.`;

// Anything that is not exactly one of the known moods becomes '' (shown as plain "On air")
export function parseMood(result) {
  try {
    const out = result?.choices?.[0]?.message?.content ?? result?.response ?? '';
    const mood = (typeof out === 'string' ? JSON.parse(out) : out).mood;
    return MOODS.includes(mood) ? mood : '';
  } catch { return ''; }
}

// null = offline; bytes = live; throws when Twitch cannot be read
async function previewFrame(env) {
  const url = `${env.TWITCH_PREVIEW || 'https://static-cdn.jtvnw.net/previews-ttv/live_user_'}${env.TWITCH_CHANNEL}-640x360.jpg?t=${now()}`;
  const res = await fetch(url, { redirect: 'manual' });
  if ((res.status >= 300 && res.status < 400) || res.status === 404) return null;
  if (!res.ok || !(res.headers.get('content-type') || '').startsWith('image/')) throw new Error(`preview returned ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}

async function readMood(env, bytes) {
  if (!env.AI || bytes.length > 400000) return '';
  let bin = '';
  for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return parseMood(await env.AI.run(MODEL, {
    messages: [{ role: 'user', content: [{ type: 'text', text: PROMPT }, { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${btoa(bin)}` } }] }],
    response_format: { type: 'json_schema', json_schema: { name: 'mood', strict: true, schema: { type: 'object', properties: { mood: { type: 'string', enum: MOODS } }, required: ['mood'], additionalProperties: false } } },
    chat_template_kwargs: { enable_thinking: false }, max_completion_tokens: 60, temperature: 0,
  }));
}

async function loadSignal(env) {
  try { return JSON.parse(await getSetting(env, 'signal')) || {}; } catch { return {}; }
}

export async function refreshSignal(env) {
  const old = await loadSignal(env);
  const frame = await previewFrame(env);
  const next = { live: !!frame, mood: '', moodAt: 0, checked: now() };
  if (frame) {
    if (old.live && now() - (old.moodAt || 0) < MOOD_EVERY) Object.assign(next, { mood: old.mood || '', moodAt: old.moodAt });
    else {
      next.moodAt = now();
      next.mood = await readMood(env, frame).catch((err) => { console.error('mood:', err.message); return ''; });
    }
  }
  await setSetting(env, 'signal', JSON.stringify(next));
  return next;
}

export async function currentSignal(env) {
  const s = await loadSignal(env);
  const live = !!s.live && now() - (s.checked || 0) < STALE_AFTER;
  return { live, mood: live ? s.mood || '' : 'sleeping' };
}
