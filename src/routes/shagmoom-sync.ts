import { ask } from '../collector/bridge.js';
import { audit, bare, norm, rasid, store } from './shagmoom-common.js';

// Rasid follows the Center: whatever Shagmoom reads there, for any order, is compared with Rasid and saved in the background.
// It never decides anything in the Center, never adds a licence, and never marks one as referred.
const ACTOR = 'شغموم (تحديث من المركز)';
export type Saved = { number: string; id: string | null; dependency: string | null; department: string | null; status: string | null; closure: string | null; license_status: string | null };
export type Center = { closure?: string; reason?: string; flowId?: string; license?: string };
export type Change = { saved: Saved; how: 'decision' | 'commit' | 'refer'; decision?: 'مقبول' | 'مرفوض'; closure?: string; license?: string; reason?: string; flowId?: string };

/** The page's own rule (v35.77): which final decision a Center status stands for. */
export const decisionOf = (status: string) => { const s = norm(status); return /معاد|اعاده|اعيد|مرفوض|رفض/.test(s) ? 'مرفوض' as const : /مقبول|تم القبول|مغلق/.test(s) ? 'مقبول' as const : null; };
export const waiting = (status: string) => /تحت معالجه الجهه (المالكه|المشرفه|الاشرافيه)/.test(norm(status));

/** What one licence needs, or null. Pure, so the rules can be tested without a Center. */
export function changeFor(saved: Saved, center: Center): Change | null {
  const old = saved.closure ?? '', now = (center.closure ?? '').trim(), decided = decisionOf(now), dependent = norm(saved.dependency) === 'تابع' && Boolean(saved.id);
  const closureMoved = Boolean(now) && norm(now) !== norm(old) && !(decided && decided === decisionOf(old));
  if (closureMoved && dependent && decided && waiting(old)) return { saved, how: 'decision', decision: decided, closure: now, reason: center.reason, flowId: center.flowId };
  // A licence now waiting for our side that was never referred: saving it here would mark it as referred, so the owner is told instead.
  if (closureMoved && dependent && waiting(now) && norm(saved.status) !== 'تحت الاجراء') return { saved, how: 'refer', closure: now };
  const lic = (center.license ?? '').trim(), had = (saved.license_status ?? '').trim();
  // The sheet's licence status replaces Rasid's own status column, where «تحت الإجراء» means referred. An empty one stays empty while the request waits for us.
  const licenceMoved = Boolean(lic) && norm(lic) !== norm(had) && (Boolean(had) || !waiting(now || old));
  if (!closureMoved && !licenceMoved) return null;
  return { saved, how: 'commit', ...(closureMoved && { closure: now }), ...(licenceMoved && { license: lic }) };
}

export const chunks = <T,>(all: T[], size: number) => Array.from({ length: Math.ceil(all.length / size) }, (_, i) => all.slice(i * size, (i + 1) * size));
export async function savedState(numbers: string[]) {
  const out = new Map<string, Saved>();
  for (const part of chunks(numbers, 4000)) for (const r of (await store('syncState', { licenseNumbers: part })).rows as Saved[]) out.set(bare(r.number), r);
  return out;
}

/** Writes the changes the way the Rasid page does: final decisions one by one with their history, the rest in batches. */
export async function write(changes: Change[], step: (text: string) => void) {
  const failed: string[] = []; let written = 0, sheet = true;
  const decisions = changes.filter(c => c.how === 'decision'), commits = changes.filter(c => c.how === 'commit'), total = decisions.length + commits.length;
  for (const c of decisions) {
    step(`حفظت ${written} من ${total}`);
    let reason = c.reason?.trim() ?? '';
    if (c.decision === 'مرفوض' && !reason && c.flowId) reason = String((await ask('collector.job.licenseView', { flowId: c.flowId }, undefined, 60000).catch(() => null))?.returnReason ?? '');
    const r = await rasid(`/developed-licenses/exports/closure-decision-synced/${c.saved.id}`, { decision: c.decision, rejectionReason: c.decision === 'مرفوض' ? (reason || 'سبب الإعادة حسب المركز').slice(0, 500) : undefined, actor: ACTOR, centerApplied: true, centerStatus: c.closure, centerReason: reason.slice(0, 500), source: 'shagmoom' }, { timeoutMs: 95000 });
    if (r.status === 200) { written++; if (r.data?.sheetSync?.ok === false) sheet = false; } else failed.push(c.saved.number);
  }
  for (const part of chunks(commits, 100)) {
    step(`حفظت ${written} من ${total}`);
    const rows = part.map(({ saved: s, closure, license }) => ({ licenseNumber: s.number, dependency: norm(s.dependency) === 'تابع' ? 'تابع' : 'غير تابع', department: s.department || undefined,
      // Rasid's own status follows the licence status only where it already mirrored it.
      internalStatus: (license && norm(s.status) === norm(s.license_status) ? license : s.status) || 'غير محال', closureRequestStatus: closure,
      rawData: { 'رقم الرخصة': s.number, ...(closure && { 'حالة طلب الإغلاق': closure }), ...(license && { 'حالة الرخصة': license, 'حالة الرخصة السابقة': s.license_status ?? '' }), 'آخر تحديث من المركز': new Date().toISOString() } }));
    const r = await rasid('/developed-licenses/google-sheet/commit', { rows }, { timeoutMs: 95000 });
    if (r.status === 200) { written += part.length; if (r.data?.sheetSynced === false) sheet = false; continue; }
    // Rasid stores first and waits for the Google sheet after, so a cut-off answer may still have been saved: look before calling it a failure.
    console.log(JSON.stringify({ sync: 'commit refused', status: r.status, message: String(r.data?.message ?? '').slice(0, 200) }));
    const now = await savedState(part.map(c => c.saved.number)).catch(() => new Map<string, Saved>());
    for (const c of part) { const s = now.get(bare(c.saved.number)); if (s && !changeFor(s, c)) written++; else failed.push(c.saved.number); }
    sheet = false;
  }
  return { written, failed, sheet };
}

// ---- The background part. Kept in memory: after a restart the next reading of the licence saves it.
export type Reading = { number: string; closure?: string; reason?: string; flowId?: string };
const DELAYS = [5_000, 30_000, 120_000, 600_000, 1_800_000];
const pending = new Map<string, Reading & { tries: number; due: number }>();
const gaveUp = new Set<string>();
/** When Shagmoom last decided on a licence: a reading that began before that is out of date. */
const decidedAt = new Map<string, number>();
let chain: Promise<unknown> = Promise.resolve(), timer: NodeJS.Timeout | null = null, last: { at: number; written: number } | null = null;
/** One writer at a time, so an older reading can never land on top of a newer decision. */
function exclusive<T>(work: () => Promise<T>): Promise<T> { const next = chain.then(work, work); chain = next.catch(() => {}); return next; }
/** A decision Shagmoom just carried out: any older reading of the licence is dropped first. */
export function saveDecision<T>(number: string, work: () => Promise<T>) {
  const mark = () => { pending.delete(bare(number)); decidedAt.set(bare(number), Date.now()); };
  mark(); return exclusive(() => { mark(); return work(); });
}

function schedule() {
  if (timer || !pending.size) return;
  timer = setTimeout(() => void exclusive(drain).catch(() => {}).finally(() => { timer = null; schedule(); }), Math.max(0, Math.min(...[...pending.values()].map(p => p.due)) - Date.now()));
  timer.unref();
}
async function drain() {
  // Few at a time: a decision by the owner waits for one round at most.
  const round = [...pending].filter(([, p]) => p.due <= Date.now()).slice(0, 5);
  if (!round.length) return;
  let failed: Set<string>;
  try {
    const saved = await savedState(round.map(([, p]) => p.number)), changes = round.flatMap(([k, p]) => { const s = saved.get(k), c = s && changeFor(s, p); return c && c.how !== 'refer' ? [c] : []; });
    const w = await write(changes, () => {});
    failed = new Set(w.failed.map(bare));
    if (w.written) { last = { at: Date.now(), written: (last && Date.now() - last.at < 600_000 ? last.written : 0) + w.written }; void audit('sync.saved', String(w.written)); }
  } catch { failed = new Set(round.map(([k]) => k)); }
  for (const [k, p] of round) {
    if (pending.get(k) !== p) continue; // read again meanwhile: the newer reading has its own turn
    if (!failed.has(k)) { pending.delete(k); gaveUp.delete(k); continue; }
    const delay = DELAYS[++p.tries];
    if (delay === undefined) { pending.delete(k); gaveUp.add(k); void audit('sync.gave-up', p.number); } else p.due = Date.now() + delay;
  }
}
/** Hands over what the Center just said. Returns how many licences differ from Rasid, or null when Rasid cannot be read now. Never throws. */
export async function observe(readings: Reading[], delay = 0): Promise<number | null> {
  const began = Date.now(), real = readings.filter(r => r.closure?.trim() && bare(r.number));
  if (!real.length) return 0;
  const add = (r: Reading) => (decidedAt.get(bare(r.number)) ?? 0) > began ? undefined : pending.set(bare(r.number), { ...r, tries: 0, due: Date.now() + delay });
  try {
    const saved = await savedState(real.map(r => r.number)), moved = real.filter(r => { const s = saved.get(bare(r.number)), c = s && changeFor(s, r); return c && c.how !== 'refer'; });
    // A reading that matches Rasid also replaces an older one still waiting.
    for (const r of real) if ((decidedAt.get(bare(r.number)) ?? 0) <= began) pending.delete(bare(r.number));
    moved.forEach(add); schedule(); return moved.length;
  } catch { real.forEach(add); schedule(); return null; }
}
export function syncState() {
  return [pending.size ? `أحدّث راصد بالخلفية: باقي ${pending.size} رخصة.` : last ? `آخر تحديث لراصد بالخلفية: ${last.written} رخصة، قبل ${Math.round((Date.now() - last.at) / 60000)} دقيقة.` : '',
    gaveUp.size ? `تعذر تحديث راصد لهذه الرخص بعد عدة محاولات: ${[...gaveUp].slice(0, 20).join('، ')}` : ''].filter(Boolean).join('\n');
}
