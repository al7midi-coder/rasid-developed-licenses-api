import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// The department rule Rasid's page and Collector use today when no KMZ was uploaded: the built-in reference routes with 50 metres
// (site: v35.66-smart-assistant-admin-scopes.js, classifySync). Both read these same two files.
const DATA = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../collector-extension/data');
const THRESHOLD = 50, CELL = 0.002;
const OWNERS = ['محمد صالح القرعاوي', 'مشعل محمد العبدالعزيز', 'سطام سلمان المطيري'];
type Segment = [number, number, number, number];
type Grid = Map<string, Segment[]>;
type Party = { contractor?: string; consultant?: string; relation?: string; department?: string };
let ready: { grids: Record<'administration' | 'transit' | 'main' | 'bridges', Grid>; bridgeParties: Party[] } | null = null;

const norm = (v: unknown) => String(v ?? '').normalize('NFKD').replace(/[\u064B-\u065F\u0670ـ]/g, '').replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').replace(/[،,;|/()\-–—]+/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
const match = (a: unknown, b: unknown) => { const x = norm(a), y = norm(b); return !!x && !!y && (x === y || x.includes(y) || y.includes(x)); };

function load() {
  if (ready) return ready;
  const read = (name: string) => JSON.parse(readFileSync(path.join(DATA, name), 'utf8')), routes = read('routes-reference.json');
  const grid = (lines: { points: { latitude: number; longitude: number }[] }[]) => {
    const g: Grid = new Map();
    for (const { points: p } of lines) for (let i = 1; i < p.length; i++) {
      const s: Segment = [+p[i - 1]!.longitude, +p[i - 1]!.latitude, +p[i]!.longitude, +p[i]!.latitude];
      if (!s.every(Number.isFinite)) continue;
      for (let x = Math.floor(Math.min(s[0], s[2]) / CELL); x <= Math.floor(Math.max(s[0], s[2]) / CELL); x++) for (let y = Math.floor(Math.min(s[1], s[3]) / CELL); y <= Math.floor(Math.max(s[1], s[3]) / CELL); y++) { const k = `${x}:${y}`, at = g.get(k); if (at) at.push(s); else g.set(k, [s]); }
    }
    return g;
  };
  return ready = { grids: { administration: grid(routes.administration), transit: grid(routes.transit), main: grid(routes.main), bridges: grid(routes.bridges) },
    bridgeParties: (read('project-classification.json').rules as Party[]).filter(x => /جسور|انفاق/.test(norm(x.department)) && norm(x.relation) === 'تابع') };
}
/** Metres to the closest line. One cell is about 200 metres, so the neighbours always hold every line within the threshold. */
function distance(g: Grid, lat: number, lng: number) {
  const mx = 111412.84 * Math.cos(lat * Math.PI / 180), my = 111132.92, X = Math.floor(lng / CELL), Y = Math.floor(lat / CELL);
  let best = Infinity;
  for (let x = X - 1; x <= X + 1; x++) for (let y = Y - 1; y <= Y + 1; y++) for (const s of g.get(`${x}:${y}`) ?? []) {
    const ax = (s[0] - lng) * mx, ay = (s[1] - lat) * my, vx = (s[2] - s[0]) * mx, vy = (s[3] - s[1]) * my, d = vx * vx + vy * vy, t = d ? Math.max(0, Math.min(1, -(ax * vx + ay * vy) / d)) : 0;
    best = Math.min(best, Math.hypot(ax + t * vx, ay + t * vy));
  }
  return Math.round(best * 10) / 10;
}

export function classifyByReference(p: { lat: number; lng: number; contractor?: string; consultant?: string; blockingOwner?: string }): { dependency: 'تابع' | 'غير تابع'; department: string } {
  const { grids, bridgeParties } = load(), at = (k: keyof typeof grids) => distance(grids[k], p.lat, p.lng);
  const hits = ([['محاور النقل العام', at('transit')], ['المحاور الرئيسية', at('main')],
    // A bridge line alone is not enough: the contractor and the consultant must be the bridges' own.
    ...(bridgeParties.some(x => match(p.contractor, x.contractor) && match(p.consultant, x.consultant)) ? [['الجسور والأنفاق', at('bridges')]] : [])] as [string, number][]).filter(h => h[1] <= THRESHOLD).sort((a, b) => a[1] - b[1]);
  if (OWNERS.some(n => match(p.blockingOwner, n))) return { dependency: 'تابع', department: hits[0]?.[0] ?? '' };
  return hits.length && at('administration') <= THRESHOLD ? { dependency: 'تابع', department: hits[0]![0] } : { dependency: 'غير تابع', department: '' };
}
