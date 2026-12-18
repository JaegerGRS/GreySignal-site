// PC spec reading (static hardware details) and the live-sample whitelist. Everything is rebuilt from a whitelist,
// so nothing unexpected can ever be published on the Rig page.
import { getSetting, setSetting } from './db.js';
import { safeEqual } from './util.js';

const str = (v, max = 120) => String(v ?? '').replace(/[\x00-\x1F\x7F<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const num = (v, min, max) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= min && n <= max ? Math.round(n * 10) / 10 : undefined;
};
const strip = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== ''));

export function sanitizeRig(r) {
  if (!r || typeof r !== 'object') return null;
  const arr = (a, n) => (Array.isArray(a) ? a.slice(0, n) : []);
  const cpu = r.cpu || {}, ram = r.ram || {}, board = r.board || {}, os = r.os || {}, st = r.storage || {}, dp = r.display || {};
  return {
    updated: Number.isFinite(Date.parse(r.updated)) ? new Date(r.updated).toISOString() : new Date().toISOString(),
    cpu: strip({ name: str(cpu.name), cores: num(cpu.cores, 1, 512), threads: num(cpu.threads, 1, 1024), baseMhz: num(cpu.baseMhz, 100, 10000), loadPct: num(cpu.loadPct, 0, 100) }),
    gpus: arr(r.gpus, 4).map((g) => strip({ name: str(g?.name), vramMb: num(g?.vramMb, 0, 1048576), vramUsedMb: num(g?.vramUsedMb, 0, 1048576), loadPct: num(g?.loadPct, 0, 100),
      tempC: num(g?.tempC, 0, 150), driver: str(g?.driver, 40), coreMhz: num(g?.coreMhz, 0, 10000), memMhz: num(g?.memMhz, 0, 50000) })),
    ram: strip({ totalGb: num(ram.totalGb, 1, 16384), modules: num(ram.modules, 1, 64), type: str(ram.type, 12), speedMhz: num(ram.speedMhz, 100, 20000), brand: str(ram.brand, 40), usedPct: num(ram.usedPct, 0, 100) }),
    board: strip({ maker: str(board.maker, 60), model: str(board.model, 80), bios: str(board.bios, 40) }),
    os: strip({ name: str(os.name, 60), build: str(os.build, 20), arch: str(os.arch, 12), uptimeHours: num(os.uptimeHours, 0, 100000) }),
    storage: strip({
      totalGb: num(st.totalGb, 0, 10000000), usedGb: num(st.usedGb, 0, 10000000), volumeGb: num(st.volumeGb, 0, 10000000),
      drives: arr(st.drives, 24).map((d) => strip({ model: str(d?.model, 80), type: str(d?.type, 12), bus: str(d?.bus, 12), sizeGb: num(d?.sizeGb, 0, 1000000), count: num(d?.count, 1, 64) })),
    }),
    display: strip({ monitors: arr(dp.monitors, 6).map((m) => str(m, 60)).filter(Boolean), width: num(dp.width, 0, 20000), height: num(dp.height, 0, 20000), refreshHz: num(dp.refreshHz, 0, 1000) }),
    gear: Object.fromEntries(Object.entries(r.gear && typeof r.gear === 'object' ? r.gear : {}).slice(0, 16).map(([k, v]) => [str(k, 30), str(v, 100)]).filter(([k, v]) => k && v)),
  };
}

export async function saveRig(env, reading) {
  const clean = sanitizeRig(reading);
  if (!clean) return false;
  await setSetting(env, 'rig_json', JSON.stringify(clean));
  return true;
}
export async function loadRig(env) {
  const v = await getSetting(env, 'rig_json');
  try { return v ? JSON.parse(v) : null; } catch { return null; }
}

export async function rigTokenOk(env, header) {
  if (!env.RIG_TOKEN || env.RIG_TOKEN.length < 24) return false;
  const m = /^Bearer (.+)$/.exec(String(header || ''));
  return !!m && (await safeEqual(m[1], env.RIG_TOKEN));
}

const LIVE = {
  cpuLoad: [0, 100], cpuTemp: [0, 150], cpuClock: [0, 10000], cpuPower: [0, 1000],
  gpuLoad: [0, 100], gpuTemp: [0, 150], gpuClock: [0, 5000], gpuPower: [0, 1500], gpuFan: [0, 100],
  gpuVramUsedMb: [0, 1048576], gpuVramMb: [0, 1048576],
  ramPct: [0, 100], ramUsedGb: [0, 16384], diskPct: [0, 100], netDown: [0, 1000000], netUp: [0, 1000000],
};
export function sanitizeLive(o) {
  if (!o || typeof o !== 'object') return null;
  const out = {};
  for (const [k, [min, max]] of Object.entries(LIVE)) {
    const n = Number(o[k]);
    if (o[k] !== null && o[k] !== undefined && o[k] !== '' && Number.isFinite(n) && n >= min && n <= max) out[k] = Math.round(n * 10) / 10;
  }
  return Object.keys(out).length ? out : null;
}
