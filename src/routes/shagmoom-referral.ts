import { createHash, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ask } from '../collector/bridge.js';
import { config } from '../config.js';
import { htmlToPdf } from '../services/coordination-pdf.js';
import { classifyByReference } from '../services/route-reference.js';
import { buildXlsx } from '../services/simple-xlsx.js';
import { audit, bare, fail, lookup, norm, parse, rasid, store } from './shagmoom-common.js';
import { observe } from './shagmoom-sync.js';
export { norm };

// Licences under processing: fetch (feature 3), classify by department, let the owner sort the ones without
// coordinates, then save and refer. The same rules as referFlow in the site's rasid-fetch-center.js.
// Nothing is written to Rasid before /referral/run, and that call must name the exact summary the owner saw.
export const DEPARTMENTS = ['المحاور الرئيسية', 'محاور النقل العام', 'الجسور والأنفاق'] as const;
type Department = typeof DEPARTMENTS[number];
type Row = { number: string; dependency: 'تابع' | 'غير تابع' | null; department: string; lat?: number; lng?: number; info: Record<string, any>; manual: boolean; referred?: boolean };
type Gathered = { jobId: string; rows: Row[] };

const LAYERS = { transport: 'transit', main: 'main', bridge: 'bridges' } as const;
const UNDER_PROCESSING = /تحت معالجه الجهه (المشرفه|الاشرافيه|المالكه)/;
const FINISHED = ['completed', 'partial'];
const text = (v: unknown) => { const t = v == null || typeof v === 'object' ? '' : String(v).trim(); return ['undefined', 'null', 'NaN', '-', '—'].includes(t) ? '' : t; };
const pick = (r: Row, ...keys: string[]) => { for (const k of keys) { const t = text(r.info._summary?.[k]) || text(r.info[k]); if (t) return t; } return ''; };
const isDepartment = (d: string): d is Department => (DEPARTMENTS as readonly string[]).includes(d);
const eligible = (r: Row) => !r.referred && r.dependency === 'تابع' && isDepartment(r.department) && UNDER_PROCESSING.test(norm(pick(r, 'حالة طلب الإغلاق')));

let jobId = '';
let cache: Gathered | null = null;
let incomplete = false;
let manual = new Map<string, { dependency: 'تابع' | 'غير تابع'; department?: Department }>();
type Run = { state: 'running' | 'done' | 'failed' | 'unknown'; step: string; prompt: string; counts?: Record<string, number>; rows?: Row[]; at: number };
let run: Run | null = null;
/** Set when the licences came from the owner's own list (typed, a photo, a workbook) instead of the feature 3 fetch. */
type List = { id: string; state: 'fetching' | 'ready' | 'failed'; total: number; done: number; missing: string[]; unverified: string[]; prompt: string; moved?: number | null };
let list: List | null = null;

const complete = (saved: any) => Boolean(saved?.stamp) && Object.keys(LAYERS).every(k => saved.scopes?.[k] && (!saved.scopes[k].enabled || saved.layers?.[LAYERS[k as keyof typeof LAYERS]]?.length));
/** The boundaries uploaded in Settings when all departments have them, else null: then the built-in reference decides, as on Rasid's page. */
async function boundaries() {
  const r = await rasid('/developed-licenses/governance/collector-scopes');
  if (r.status !== 200) throw fail('تعذرت قراءة حدود الإدارات من راصد الآن. حاول بعد قليل.', 409);
  return complete(r.data) ? r.data : null;
}
type Saved = { license_number: string; dependency: string | null; department: string | null; status: string | null };
async function savedInRasid(numbers: string[]) {
  const out = new Map<string, Saved>();
  for (let i = 0; i < numbers.length; i += 2000) for (const r of (await store('saved', { licenseNumbers: numbers.slice(i, i + 2000) })).rows as Saved[]) out.set(bare(r.license_number), r);
  return out;
}
/** What Rasid already says comes first; analysis decides the rest, and names the department of a dependent licence saved without one. */
export function decide(known: Pick<Saved, 'dependency' | 'department'> | undefined, analysed: { dependency: 'تابع' | 'غير تابع'; department: string } | null): { dependency: Row['dependency']; department: string } {
  if (known?.dependency === 'غير تابع') return { dependency: 'غير تابع', department: '' };
  if (known?.dependency === 'تابع' && isDepartment(known.department ?? '')) return { dependency: 'تابع', department: known.department! };
  if (known?.dependency !== 'تابع') return analysed?.dependency === 'تابع' && !analysed.department ? { dependency: null, department: '' } : analysed ?? { dependency: null, department: '' };
  // Saved as dependent, yet no department line is near: the owner names the department instead of a guess.
  return analysed?.department ? { dependency: 'تابع', department: analysed.department } : { dependency: null, department: '' };
}
function analyse(r: Row, saved: any) {
  if (r.lat === undefined || r.lng === undefined) return null;
  return saved ? classify(r.lat, r.lng, saved) : classifyByReference({ lat: r.lat, lng: r.lng, contractor: pick(r, 'اسم المقاول'), consultant: pick(r, 'اسم الاستشاري'), blockingOwner: pick(r, 'اسم صاحب الحظر', 'الجهات الحاضرة') });
}

/** The server's browser starts empty, so it gets the owner's own department boundaries before every fetch. Without them the reference decides after it. */
async function loadScopes() {
  const saved = await boundaries();
  if (!saved) return;
  const { layers, scopes, distanceMeters, adminFileName } = saved;
  const line = (l: any) => l.points.map((p: any) => [p.longitude, p.latitude]);
  const features = (lines: any[]) => ({ type: 'FeatureCollection', features: lines.map(l => {
    const c = line(l), closed = c.length > 3 && c[0][0] === c.at(-1)[0] && c[0][1] === c.at(-1)[1];
    return { type: 'Feature', properties: { name: l.name }, geometry: closed ? { type: 'Polygon', coordinates: [c] } : { type: 'LineString', coordinates: c } };
  }) });
  const current = await ask('collector-admin-config-get', {}, 'collector-admin-config-response', 40000);
  if (!current?.ok) throw fail('تعذر تجهيز إعدادات التحليل في الخادم. حاول بعد قليل.', 409);
  const next = current.config, admin = layers.administration?.length;
  Object.assign(next.dependentScopes.admin, { enabled: true, thresholdM: distanceMeters, fileName: admin ? adminFileName || 'نطاق الإدارة' : '', geojson: admin ? features(layers.administration) : null });
  for (const [k, layer] of Object.entries(LAYERS)) Object.assign(next.dependentScopes[k], { enabled: scopes[k].enabled, thresholdM: scopes[k].thresholdM, fileName: scopes[k].fileName || k, geojson: scopes[k].enabled ? features(layers[layer]) : null });
  const done = await ask('collector-admin-config-save', { config: next }, 'collector-admin-config-save-response', 90000);
  if (!done?.ok) throw fail('تعذر تحميل حدود الإدارات في الخادم. حاول بعد قليل.', 409);
}

const COLLECTOR_ORDER = ['transport', 'main', 'bridge'] as const, LABELS = { transport: 'محاور النقل العام', main: 'المحاور الرئيسية', bridge: 'الجسور والأنفاق' } as const;
/** The Collector's own rule (configuredNearest): inside the administration, then the closest department line within its distance. */
export function classify(lat: number, lng: number, saved: any): { dependency: 'تابع' | 'غير تابع'; department: string } {
  const kx = 111320 * Math.cos(lat * Math.PI / 180), ky = 110574, closed = (l: any) => l.points.length > 3 && l.points[0].longitude === l.points.at(-1).longitude && l.points[0].latitude === l.points.at(-1).latitude;
  const areas = (saved.layers.administration ?? []).filter(closed);
  const inside = (l: any) => { let hit = false; for (let i = 0, j = l.points.length - 1; i < l.points.length; j = i++) { const a = l.points[i], b = l.points[j]; if ((a.latitude > lat) !== (b.latitude > lat) && lng < (b.longitude - a.longitude) * (lat - a.latitude) / (b.latitude - a.latitude) + a.longitude) hit = !hit; } return hit; };
  if (areas.length && !areas.some(inside)) return { dependency: 'غير تابع', department: '' };
  let best = { distance: Infinity, department: '' };
  for (const k of COLLECTOR_ORDER) {
    if (!saved.scopes[k]?.enabled) continue;
    let near = Infinity;
    for (const l of saved.layers[LAYERS[k]] ?? []) for (let i = 1; i < l.points.length; i++) {
      const ax = (l.points[i - 1].longitude - lng) * kx, ay = (l.points[i - 1].latitude - lat) * ky, vx = (l.points[i].longitude - lng) * kx - ax, vy = (l.points[i].latitude - lat) * ky - ay, len = vx * vx + vy * vy, t = len ? Math.min(1, Math.max(0, -(ax * vx + ay * vy) / len)) : 0;
      near = Math.min(near, Math.hypot(ax + t * vx, ay + t * vy));
    }
    if (near <= saved.scopes[k].thresholdM && near < best.distance) best = { distance: near, department: LABELS[k] };
  }
  return best.department ? { dependency: 'تابع', department: best.department } : { dependency: 'غير تابع', department: '' };
}
export function point(v: unknown) {
  const n = String(v ?? '').match(/-?\d+(?:\.\d+)?/g)?.map(Number) ?? [];
  for (let i = 1; i < n.length; i++) for (const [lat, lng] of [[n[i - 1]!, n[i]!], [n[i]!, n[i - 1]!]] as const) if (lat >= 15 && lat <= 33 && lng >= 34 && lng <= 56) return { lat, lng };
  return null;
}

/** Feature 1 for the whole list, then feature 4 for whatever it did not find. */
async function search(numbers: string[], state: List) {
  const found = new Map<string, any>(), sure = new Set<string>();
  const pass = async (part: string[], fast: boolean, size: number) => {
    for (let i = 0; i < part.length; i += size) {
      const chunk = part.slice(i, i + size), rows = await lookup(chunk, fast, 120_000 + chunk.length * 3000);
      if (list !== state) return;
      for (const n of chunk) { const row = rows.find(x => bare(x?.licenseNumber) === bare(n)); if (row?.found) found.set(n, row); else if (!fast && row?.verifiedMissing) sure.add(n); }
      state.done = Math.max(state.done, Math.min(numbers.length, fast ? i + chunk.length : found.size + sure.size));
    }
  };
  await pass(numbers, true, 200); if (list === state) await pass(numbers.filter(n => !found.has(n)), false, 50);
  if (list !== state) return;
  const saved = await savedInRasid(numbers), scopes = await boundaries();
  const rows = [...found].map(([asked, x]): Row => {
    const info = { ...x.details, 'حالة طلب الإغلاق': x.closureRequestStatus || x.details?.['حالة طلب الإغلاق'] || '', 'انتهاء فترة المعالجة': x.processingDeadline || x.details?.['انتهاء فترة المعالجة'] || '', 'رقم أمر الإغلاق': x.closureOrderNumber || x.details?.['رقم أمر الإغلاق'] || '' };
    const known = saved.get(bare(asked)), at = point(info['إحداثيات الموقع']), base = { number: String(known?.license_number ?? (text(info['رقم الرخصة']) || asked)), info: { ...info, _summary: info }, manual: false, ...(at ?? {}) };
    const row: Row = { ...base, dependency: null, department: '', referred: known?.dependency === 'تابع' && norm(known.status) === 'تحت الاجراء' };
    return { ...row, ...decide(known, analyse(row, scopes)) };
  });
  // What the search found is saved in Rasid too, so its counts and lists stop showing licences that are already decided.
  const moved = await observe([...found].map(([n, x]) => ({ number: n, closure: text(x.closureRequestStatus) || text(x.details?.['حالة طلب الإغلاق']), reason: text(x.centerReason) || text(x.details?.['سبب الإعادة']), flowId: String(x.closureOrderNumber || x.details?.['رقم أمر الإغلاق'] || '').replace(/\D/g, '') })));
  if (list !== state) return;
  state.moved = moved;
  cache = { jobId, rows: [...new Map(rows.map(r => [r.number, r])).values()].sort((a, b) => a.number.localeCompare(b.number)) };
  Object.assign(state, { state: 'ready', missing: numbers.filter(n => sure.has(n)), unverified: numbers.filter(n => !found.has(n) && !sure.has(n)) });
}

async function gather(): Promise<Gathered> {
  if (cache?.jobId === jobId) return cache;
  if (list) throw fail('البحث لم يكتمل. انتظر النتيجة.', 409);
  let r = await ask('collector.job.results', { jobId, sample: 50000 }, undefined, 120000);
  if (!r?.ok && /NO_CLASSIFICATION/.test(String(r?.error))) {
    await ask('collector.job.classify', { jobId, mode: 'auto' }, undefined, 300000);
    r = await ask('collector.job.results', { jobId, sample: 50000 }, undefined, 120000);
  }
  if (!r?.ok) throw fail('لا توجد نتائج تحليل لهذا الجلب. ابدأ الجلب من جديد.', 409);
  const found = [...(r.samples?.dependent ?? []), ...(r.samples?.nonDependent ?? []), ...(r.unclassified ?? []), ...(r.errored ?? [])];
  const o = await ask('collector.job.info', { jobId, numbers: [...new Set(found.map((x: any) => String(x.licenseNumber)))], full: true }, undefined, 180000);
  if (!o?.ok) throw fail('تعذرت قراءة تفاصيل الرخص المجلوبة. حاول بعد قليل.', 409);
  const rows = new Map<string, Row>();
  for (const x of found) {
    const number = String(x.licenseNumber ?? '').trim().replace(/\.0$/, ''), info = o.info?.[String(x.licenseNumber)];
    // A licence whose newest request is no longer under processing has no record here, so it is not part of this work.
    if (!number || !info) continue;
    const row: Row = { number, dependency: ['تابع', 'غير تابع'].includes(x.dependency) ? x.dependency : null, department: String(x.department ?? '').replace(/\.(kmz|kml)$/i, '').trim(), info, manual: false,
      ...(Number.isFinite(x.lat) && Number.isFinite(x.lng) ? { lat: x.lat, lng: x.lng } : {}) };
    const had = rows.get(number);
    if (!had || (row.dependency === 'تابع' && had.dependency !== 'تابع') || (!had.dependency && row.dependency)) rows.set(number, row);
  }
  const saved = await savedInRasid([...rows.keys()]), scopes = await boundaries();
  for (const r of rows.values()) {
    const known = saved.get(bare(r.number));
    // With uploaded boundaries the Collector has already analysed each licence with them; without them the reference does it here.
    Object.assign(r, decide(known, scopes ? r.dependency && { dependency: r.dependency, department: isDepartment(r.department) ? r.department : '' } : analyse(r, null)));
  }
  void observe([...rows.values()].map(r => ({ number: r.number, closure: pick(r, 'حالة طلب الإغلاق'), flowId: pick(r, 'رقم أمر الإغلاق').replace(/\D/g, '') })));
  return cache = { jobId, rows: [...rows.values()].sort((a, b) => a.number.localeCompare(b.number)) };
}
/** The gathered rows with the owner's own answers on top. */
async function sorted(): Promise<Row[]> {
  return (await gather()).rows.map(r => { const m = manual.get(r.number); return m ? { ...r, dependency: m.dependency, department: m.department ?? '', manual: true } : r; });
}
const byDepartment = (rows: Row[]) => Object.fromEntries(DEPARTMENTS.map(d => [d, rows.filter(r => r.department === d).length]));
const closable = (r: Row) => r.dependency === 'تابع' && /تحت معالجه الجهه (المشرفه|الاشرافيه|المالكه)/.test(norm(pick(r, 'حالة طلب الإغلاق')));
// Accepting these needs a rating of the contractor and passes the request on to the Center instead of closing the licence.
const ownerStage = (rows: Row[]) => rows.filter(r => closable(r) && /المالكه/.test(norm(pick(r, 'حالة طلب الإغلاق')))).map(r => r.number);
const describe = (r: Row) => ({ licenseNumber: r.number, contractor: pick(r, 'اسم المقاول'), work: pick(r, 'وصف العمل', 'اسم المشروع'), street: pick(r, 'اسم الشارع') });

async function summary() {
  const rows = await sorted(), refer = rows.filter(eligible), open = rows.filter(r => !r.dependency);
  const counts = byDepartment(refer), dependent = rows.filter(r => r.dependency === 'تابع'), outside = dependent.filter(r => !eligible(r) && !r.referred);
  const version = createHash('sha256').update(jobId + refer.map(r => `${r.number}:${r.department}`).join() + '|' + open.map(r => r.number).join() + '|' + [...manual].map(([n, m]) => n + m.dependency).sort().join()).digest('hex').slice(0, 16);
  if (list) {
    const status = new Map<string, number>(), some = (label: string, numbers: string[]) => numbers.length ? [`${label} (${numbers.length}): ${numbers.slice(0, 15).join('، ')}${numbers.length > 15 ? '…' : ''}`] : [];
    for (const r of rows) { const s = pick(r, 'حالة طلب الإغلاق') || 'بلا طلب إغلاق'; status.set(s, (status.get(s) ?? 0) + 1); }
    const one = rows.length === 1 && list.total === 1 ? rows[0]! : null, all = byDepartment(dependent), before = dependent.filter(r => r.referred).length, ready = rows.filter(closable);
    const lines = one ? [`الرخصة ${one.number}: ${pick(one, 'حالة طلب الإغلاق') || 'بلا طلب إغلاق'}`, ...(['اسم المقاول', 'اسم الشارع', 'الحي', 'انتهاء فترة المعالجة'] as const).flatMap(k => pick(one, k) ? [`${k}: ${pick(one, k)}`] : []), `التبعية: ${one.dependency ? [one.dependency, one.department].filter(Boolean).join(' - ') : 'غير معروفة'}${one.referred ? '، ومحالة من قبل' : ''}`]
      : [`وجدت في المركز ${rows.length} من ${list.total} رخصة`, ...[...status].sort((a, b) => b[1] - a[1]).map(([s, n]) => `• ${s}: ${n}`), '', `تابعة: ${dependent.length}`, ...DEPARTMENTS.map(d => `• ${d}: ${all[d]}`), `غير تابعة: ${rows.filter(r => r.dependency === 'غير تابع').length}`,
        ...(before ? [`محالة من قبل: ${before}`] : []), ...(refer.length ? [`تابعة وتحت إجراءات الإغلاق ولم تُحل: ${refer.length}`] : [])];
    if (open.length && !one) lines.push(`غير معروفة التبعية: ${open.length} (بلا إحداثيات، أو تابعة وليست قرب مسار أي إدارة)`);
    lines.push(...some('غير موجودة في المركز', list.missing), ...some('ما اكتمل التحقق منها', list.unverified));
    if (list.moved) lines.push('', one ? 'حالتها في راصد كانت قديمة، وأحدّثها الآن بالخلفية.' : `(${list.moved}) منها حالتها في راصد كانت قديمة، وأحدّثها الآن بالخلفية.`);
    else if (list.moved === null) lines.push('', 'راصد ما رد الآن. أحدّث حالاتها فيه بالخلفية أول ما يرد.');
    return { ok: true, state: 'ready', source: 'list', version, total: rows.length, toRefer: refer.length, departments: counts, closable: ready.map(r => r.number), ownerStage: ownerStage(ready), unresolved: open.map(describe), prompt: lines.join('\n') };
  }
  const lines = [`المجلوب: ${rows.length} رخصة`, `ستُحال: ${refer.length}`, ...DEPARTMENTS.map(d => `• ${d}: ${counts[d]}`), `غير تابعة: ${rows.filter(r => r.dependency === 'غير تابع').length}`];
  if (incomplete) lines.unshift('تنبيه: الجلب ناقص، فبعض الرخص لم تصل من المركز.');
  if (outside.length) lines.push(`تابعة ولن تُحال (بلا إدارة فرعية أو حالتها تغيرت): ${outside.length}`);
  if (open.length) lines.push(`غير مفسرة وتحتاج تحديدك: ${open.length}`);
  return { ok: true, state: 'ready', version, total: rows.length, toRefer: refer.length, departments: counts, closable: rows.filter(closable).map(r => r.number), ownerStage: ownerStage(rows), unresolved: open.map(describe), prompt: lines.join('\n') };
}

/** The Collector writes Riyadh time without a zone; the server's own clock is UTC. */
export const riyadh = (v: string) => new Date(/^\d{4}-\d\d-\d\d[ T]\d\d:\d\d(:\d\d)?$/.test(v) ? v.replace(' ', 'T') + '+03:00' : v);

/** The save payload of one licence. Rasid reads «تحت الإجراء» as already referred, so only a licence that really was keeps it. */
const toRasidRow = (r: Row, referred: Set<string>) => {
  const cut = (t: string) => t.slice(0, 300) || undefined, deadline = riyadh(pick(r, 'انتهاء فترة المعالجة'));
  return { licenseNumber: r.number, dependency: r.dependency, department: r.dependency === 'تابع' && isDepartment(r.department) ? r.department : undefined,
    internalStatus: referred.has(r.number) ? 'تحت الإجراء' : 'غير محال', closureRequestStatus: pick(r, 'حالة طلب الإغلاق').slice(0, 120) || undefined, contractor: cut(pick(r, 'اسم المقاول')), ownerEntity: cut(pick(r, 'اسم الجهة المالكة', 'الجهة المالكة')), consultant: cut(pick(r, 'اسم الاستشاري')), roadName: cut(pick(r, 'اسم الشارع')),
    latitude: r.lat, longitude: r.lng, processingDeadline: Number.isNaN(deadline.getTime()) ? undefined : deadline.toISOString(), rawData: r.info._summary ?? {} };
};

async function execute(rows: Row[], state: Run) {
  const bad = (step: string, r: { status: number; data: any }) => fail(`${step} (${r.status || 'انقطع الاتصال'}). ${String(r.data?.message ?? r.data?.error ?? '').slice(0, 200)}`.trim(), 409);
  // The owner's answers first: Rasid then keeps them over any later automatic analysis.
  state.step = 'حفظ تحديدك';
  for (const [number, m] of manual) {
    const r = await rasid(`/developed-licenses/classification/by-license/${encodeURIComponent(number)}`, { dependency: m.dependency, department: m.department, actor: 'shagmoom', source: 'shagmoom' }, { method: 'PATCH' });
    if (r.status !== 200) throw bad('تعذر حفظ تحديدك', r);
  }
  state.step = 'حفظ الرخص في راصد';
  const saved = await rasid('/developed-licenses/exports/rows?scope=related&limit=120000', undefined, { timeoutMs: 120000 });
  if (saved.status !== 200) throw bad('تعذرت قراءة الرخص المحفوظة في راصد', saved);
  const referred = new Set<string>((saved.data.rows as any[]).filter(x => /^تحت الاجراء$/.test(norm(x.internal_status ?? x.status))).map(x => String(x.license_number)));
  // The owner's own list may hold closed or returned licences: saving those here would reset their status, so only the referred ones are saved.
  const refer = rows.filter(eligible), payload = (list ? refer : rows.filter(r => r.dependency && (r.dependency === 'غير تابع' || isDepartment(r.department)))).map(r => toRasidRow(r, referred));
  for (let i = 0; i < payload.length; i += 500) {
    const r = await rasid('/developed-licenses/upload', { rows: payload.slice(i, i + 500) }, { timeoutMs: 120000 });
    if (r.status !== 200) throw bad('تعذر حفظ الرخص في راصد', r);
  }
  state.step = 'الإحالة';
  let numbers = refer.map(r => r.number), skipped: string[] = [], answer: any = null;
  while (numbers.length && !answer) {
    const r = await rasid('/developed-licenses/referrals', { licenseNumbers: numbers, actor: 'shagmoom', actorEmail: config.SHAGMOOM_OWNER_EMAIL }, { timeoutMs: 120000 });
    if (r.status === 200) { answer = r.data; break; }
    // Rasid refuses the whole batch when a licence is stored as not dependent there (an earlier manual decision). Leave those out.
    const refused = new Set([...(r.data?.missingNumbers ?? []), ...(r.data?.ineligibleNumbers ?? [])].map(String));
    if (r.status === 0 || r.status >= 500) { state.state = 'unknown'; throw fail('انقطع الاتصال أثناء الإحالة ولم أعرف النتيجة. راجع صفحة إغلاق التراخيص في راصد قبل أي إعادة.', 409); }
    if (r.status !== 409 || !refused.size) throw bad('تعذرت الإحالة', r);
    skipped = [...skipped, ...refused]; numbers = numbers.filter(n => !refused.has(n));
  }
  const sent = new Set(numbers), done = refer.filter(r => sent.has(r.number)), counts = byDepartment(done);
  const lines = [`تم تحديث التراخيص وإحالة عدد (${done.length}) رخصة، منها:`, ...DEPARTMENTS.map(d => `• (${counts[d]}) رخصة ل${d.startsWith('ال') ? 'ل' + d.slice(2) : d}`)];
  if (answer?.alreadyReferred) lines.push(`منها (${answer.alreadyReferred}) كانت محالة من قبل.`);
  if (answer) lines.push(answer.notificationQueued ? 'بدأ إرسال إشعار الإدارات بالبريد والمنصة.' : 'لم يُرسل إشعار.');
  if (skipped.length) lines.push(`لم تُحل (${skipped.length}) لأنها محفوظة في راصد غير تابعة: ${skipped.slice(0, 20).join('، ')}`);
  Object.assign(state, { state: 'done', step: '', prompt: lines.join('\n'), counts, rows: done });
}

export const esc = (v: string) => v.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
/** A licence number that opens its page in Rasid and can still be selected and copied. */
export const licenceLink = (number: string) => `<a href="https://sustaqua.com/rasid/v2-permits/view/${encodeURIComponent(number)}">${esc(number)}</a>`;
export const today = () => new Intl.DateTimeFormat('ar-SA-u-ca-gregory-nu-latn', { timeZone: 'Asia/Riyadh', day: 'numeric', month: 'long', year: 'numeric' }).format(new Date());
const COLUMNS: [string, number, (r: Row) => string][] = [['رقم الرخصة', 7, r => r.number], ['رقم طلب الإغلاق', 7, r => pick(r, 'رقم أمر الإغلاق', 'رقم الإغلاق')], ['اسم المقاول', 13, r => pick(r, 'اسم المقاول')], ['اسم المشروع', 13, r => pick(r, 'اسم المشروع')],
  ['وصف العمل', 14, r => pick(r, 'وصف العمل')], ['اسم الاستشاري', 11, r => pick(r, 'اسم الاستشاري')], ['الجهة المالكة', 10, r => pick(r, 'اسم الجهة المشرفة / الجهة المالكة', 'اسم الجهة المالكة', 'اسم الجهة المشرفة')], ['الحي', 7, r => pick(r, 'الحي')], ['الشارع', 8, r => pick(r, 'اسم الشارع')], ['الإدارة', 7, r => r.department]];
const RESULT_COLUMNS: typeof COLUMNS = [...COLUMNS.slice(0, -2).map(([h, w, f]): typeof COLUMNS[number] => [h, w - 1, f]), ['الشارع', 8, r => pick(r, 'اسم الشارع')], ['حالة طلب الإغلاق', 15, r => pick(r, 'حالة طلب الإغلاق')]];
const LIST_COLUMNS: typeof COLUMNS = [['رقم الرخصة', 12, r => r.number], ['اسم المقاول', 28, r => pick(r, 'اسم المقاول')], ['وصف العمل', 34, r => pick(r, 'وصف العمل', 'اسم المشروع')], ['الشارع', 22, r => pick(r, 'اسم الشارع')]];
function table(title: string, rows: Row[], columns: typeof COLUMNS) {
  const body = rows.map((r, i) => `<tr><td>${i + 1}</td>${columns.map(([h, , f]) => `<td>${h === 'رقم الرخصة' ? licenceLink(f(r)) : esc(f(r).slice(0, 220)) || '—'}</td>`).join('')}</tr>`).join('');
  return `<section><h1>${esc(title)}</h1><p>العدد: ${rows.length} — ${today()}</p>${rows.length ? `<table><colgroup><col style="width:3%">${columns.map(([, w]) => `<col style="width:${w}%">`).join('')}</colgroup><thead><tr><th>#</th>${columns.map(([n]) => `<th>${n}</th>`).join('')}</tr></thead><tbody>${body}</tbody></table>` : '<p class="none">لا توجد رخص.</p>'}</section>`;
}
export async function pdf(sections: string) {
  const file = await htmlToPdf(`<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><style>body{font-family:'Noto Sans Arabic','Noto Naskh Arabic',Tahoma,FreeSerif,sans-serif;font-size:10px;color:#0f172a;margin:0}section+section{break-before:page}h1{font-size:16px;color:#004d35;margin:0 0 2px}p{margin:0 0 8px;color:#475569;font-size:10px}a{color:#0b5fa5;text-decoration:underline}h2{font-size:13px;color:#0f172a;margin:14px 0 4px;break-after:avoid}.copy{font-size:11px;line-height:1.9;color:#0f172a;direction:ltr;text-align:left;word-spacing:4px}.none{font-size:12px;margin-top:20px}table{width:100%;border-collapse:collapse;table-layout:fixed}th{background:#005845;color:#fff;font-weight:600;padding:5px 3px}td{padding:4px 3px;vertical-align:top;overflow-wrap:anywhere}th,td{border:1px solid #cbd5e1;text-align:right}tr{break-inside:avoid}tbody tr:nth-child(even){background:#f4f8f6}</style>${sections}</html>`, true);
  if (!file) throw fail('تعذر تجهيز ملف PDF الآن. الإحالة نفسها لا تتأثر.', 409);
  return file;
}

const number = z.string().trim().min(3).max(40);
const answer = z.union([z.object({ dependency: z.literal('غير تابع') }).strict(), z.object({ dependency: z.literal('تابع'), department: z.enum(DEPARTMENTS) }).strict()]);
const needJob = () => { if (!jobId) throw fail('لا يوجد جلب للرخص تحت الإجراء. أرسل «اجلب الرخص تحت الإجراء».', 409); };
const notRunning = () => { if (run?.state === 'running') throw fail('الإحالة تعمل الآن. انتظر نتيجتها.', 409); };

export function shagmoomReferralRoutes(app: FastifyInstance, requireCenter: () => Promise<unknown>, useCenter: () => Promise<unknown>) {
  app.post('/referral/start', async () => {
    notRunning();
    await requireCenter(); await loadScopes(); await audit('referral.fetch');
    const r = await ask('collector.job.start', { feature: 3 }, undefined, 80000);
    if (!r?.ok || !r.jobId) throw fail(String(r?.error || 'تعذر بدء الجلب.').slice(0, 200), 409);
    jobId = String(r.jobId); cache = null; list = null; manual = new Map(); run = null;
    return { ok: true, state: 'fetching', prompt: 'بدأ جلب الرخص تحت الإجراء وتحليل تبعيتها.' };
  });

  // The owner's own licences: typed, read from a photo, or from a workbook. The answer has the same shape as the fetch above.
  app.post('/referral/lookup', async request => {
    const { licenseNumbers } = parse(z.object({ licenseNumbers: z.array(z.string().regex(/^\d{3,15}$/)).min(1).max(2000) }).strict(), request.body);
    notRunning();
    await requireCenter(); await audit('referral.lookup', String(licenseNumbers.length));
    const numbers = [...new Map(licenseNumbers.map(n => [bare(n), n])).values()], state: List = list = { id: randomUUID(), state: 'fetching', total: numbers.length, done: 0, missing: [], unverified: [], prompt: '' };
    jobId = state.id; cache = null; manual = new Map(); run = null; incomplete = false;
    void search(numbers, state).catch(e => {
      state.state = 'failed'; state.prompt = Number(e?.statusCode) ? e.message : 'تعذر إكمال البحث. حاول بعد قليل.';
      console.log(JSON.stringify({ audit: 'shagmoom', operation: 'referral.lookup.failed', status: e?.statusCode ?? null }));
    });
    return { ok: true, state: 'fetching', prompt: `أبحث عن ${numbers.length === 1 ? 'الرخصة' : numbers.length + ' رخصة'} في المركز.` };
  });

  app.get('/referral', async () => {
    needJob(); await useCenter();
    if (list) return list.state === 'ready' ? summary() : { ok: true, state: list.state, processed: list.done, target: list.total, prompt: list.prompt || 'البحث يعمل.' };
    const s = await ask('collector.job.status', { feature: 3, jobId }, undefined, 40000);
    if (!s?.ok) { jobId = ''; throw fail('ضاع الجلب بسبب إعادة تشغيل الخادم. ابدأه من جديد.', 409); }
    if (FINISHED.includes(s.status) && !s.classification?.pending) { incomplete = s.status === 'partial'; return summary(); }
    if (['failed', 'stopped', 'stale'].includes(s.status)) { jobId = ''; return { ok: true, state: 'failed', prompt: 'توقف جلب الرخص تحت الإجراء. تأكد من اتصال المركز ثم أعد الطلب.' }; }
    return { ok: true, state: 'fetching', processed: s.processed ?? null, target: s.target ?? null, prompt: 'الجلب يعمل.' };
  });

  app.post('/referral/classify', async request => {
    const b = parse(z.object({ items: z.array(z.object({ licenseNumber: number, answer }).strict()).max(5000).default([]), rest: answer.optional() }).strict(), request.body);
    needJob(); notRunning(); if (run?.state === 'done') throw fail('أُحيلت هذه الدفعة. ابدأ جلبًا جديدًا.', 409);
    // Only licences the analysis could not explain: the others were decided by the owner's own boundaries.
    const open = new Set((await gather()).rows.filter(r => !r.dependency).map(r => r.number)), unknown = b.items.filter(i => !open.has(i.licenseNumber)).map(i => i.licenseNumber);
    if (unknown.length) throw fail(`هذه الأرقام ليست ضمن غير المفسرة: ${unknown.slice(0, 20).join('، ')}. لم أغيّر شيئًا.`, 409);
    for (const i of b.items) manual.set(i.licenseNumber, i.answer);
    if (b.rest) for (const n of open) if (!manual.has(n)) manual.set(n, b.rest);
    await audit('referral.classify', String(manual.size));
    return summary();
  });

  app.post('/referral/run', async request => {
    const { version } = parse(z.object({ version: z.string().length(16) }).strict(), request.body);
    needJob(); notRunning(); if (run?.state === 'done') throw fail('أُحيلت هذه الدفعة من قبل. ابدأ جلبًا جديدًا.', 409);
    if (run?.state === 'unknown') throw fail(run.prompt, 409);
    const now = await summary();
    if (now.version !== version) throw fail('تغيّرت القائمة بعد آخر ملخص. راجع الملخص الجديد ثم اعتمد.', 409);
    if (now.unresolved.length) throw fail(`باقي ${now.unresolved.length} رخصة غير مفسرة بلا تحديد.`, 409);
    if (!now.toRefer) throw fail('لا توجد رخص تابعة تحت المعالجة لإحالتها.', 409);
    await audit('referral.run', `${jobId} ${now.toRefer}`);
    const state: Run = run = { state: 'running', step: 'بدء', prompt: `أحفظ وأحيل ${now.toRefer} رخصة…`, at: Date.now() };
    void sorted().then(rows => execute(rows, state)).catch(e => {
      if (state.state === 'running') state.state = 'failed';
      state.prompt = Number(e?.statusCode) ? e.message : 'تعذر إكمال الإحالة. حاول بعد قليل.';
      console.log(JSON.stringify({ audit: 'shagmoom', operation: 'referral.failed', target: state.step, status: e?.statusCode ?? null }));
    }).then(() => audit('referral.' + state.state, state.rows ? String(state.rows.length) : ''));
    return { ok: true, state: 'running', prompt: state.prompt };
  });

  app.get('/referral/run', async () => {
    if (!run) throw fail('لا توجد إحالة.', 404);
    return { ok: true, state: run.state, step: run.step, prompt: run.prompt, departments: run.counts ?? null, report: run.state === 'done' };
  });

  app.get('/referral/report.pdf', async (_request, reply) => {
    if (run?.state !== 'done') throw fail('لا يوجد ملف إحالة.', 404);
    return reply.type('application/pdf').send(await pdf(DEPARTMENTS.map(d => table(`الرخص المحالة — ${d}`, run!.rows!.filter(r => r.department === d), COLUMNS)).join('')));
  });

  // The whole result, before anything is saved or referred: each department on its own pages.
  app.get('/referral/result.pdf', async (_request, reply) => {
    needJob();
    const rows = await sorted(), missing = [...list?.missing ?? [], ...list?.unverified ?? []].map((number): Row => ({ number, dependency: null, department: '', info: {}, manual: false }));
    const rest: [string, Row[], typeof COLUMNS][] = [['تابعة بلا إدارة فرعية', rows.filter(r => r.dependency === 'تابع' && !isDepartment(r.department)), RESULT_COLUMNS], ['غير تابعة', rows.filter(r => r.dependency === 'غير تابع'), RESULT_COLUMNS], ['غير معروفة التبعية', rows.filter(r => !r.dependency), RESULT_COLUMNS], ['لم توجد في المركز أو لم يكتمل التحقق منها', missing, [['رقم الرخصة', 97, r => r.number]]]];
    return reply.type('application/pdf').send(await pdf([...DEPARTMENTS.map(d => table(`نتيجة البحث — ${d}`, rows.filter(r => r.department === d), RESULT_COLUMNS)), ...rest.filter(([, r]) => r.length).map(([t, r, c]) => table(`نتيجة البحث — ${t}`, r, c))].join('')));
  });
  app.get('/referral/result.xlsx', async (_request, reply) => {
    needJob();
    const rows = (await sorted()).map(r => [...RESULT_COLUMNS.map(([, , f]) => f(r)), r.dependency ?? 'غير معروفة', r.department, 'موجودة']), blank = RESULT_COLUMNS.slice(1).map(() => '');
    for (const [label, numbers] of [['غير موجودة', list?.missing ?? []], ['لم يكتمل التحقق', list?.unverified ?? []]] as const) for (const n of numbers) rows.push([n, ...blank, '', '', label]);
    return reply.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').send(buildXlsx('نتيجة البحث', [...RESULT_COLUMNS.map(([h]) => h), 'التبعية', 'الإدارة', 'الوجود بالمركز'], rows));
  });

  app.get('/referral/unresolved.pdf', async (_request, reply) => {
    needJob();
    return reply.type('application/pdf').send(await pdf(table('رخص غير مفسرة تحتاج تحديد التبعية', (await sorted()).filter(r => !r.dependency), LIST_COLUMNS)));
  });
}
