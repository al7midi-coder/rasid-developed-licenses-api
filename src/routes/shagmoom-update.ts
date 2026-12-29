import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ask } from '../collector/bridge.js';
import { trimCenterTabs } from '../collector/browser.js';
import { memory, serviceState } from './shagmoom-common.js';
import { audit, bare, digits, fail, lookup, parse, rasid, store } from './shagmoom-common.js';
import { DEPARTMENTS, esc, licenceLink, norm, pdf, today } from './shagmoom-referral.js';
import { departmentOf, OTHER, OUTSIDE } from './shagmoom-queue.js';

// Brings what Rasid holds up to date with the Center. Two jobs, one at a time:
// - closure: the licences of the page «إغلاق التراخيص | مطور», like its button «تحديث بيانات التراخيص»;
// - all: the licence and closure-request lists of the Collector's feature 11, compared first and written only after the owner agrees.
// Neither one decides anything in the Center, and neither adds a licence that Rasid does not hold.
const ACTOR = 'شغموم (تحديث من المركز)';
export type Saved = { number: string; id: string | null; dependency: string | null; department: string | null; status: string | null; closure: string | null; license_status: string | null };
export type Center = { closure?: string; reason?: string; flowId?: string; license?: string };
export type Change = { saved: Saved; how: 'decision' | 'commit' | 'refer'; decision?: 'مقبول' | 'مرفوض'; closure?: string; license?: string; reason?: string; flowId?: string };

/** The page's own rule (v35.77): which final decision a Center status stands for. */
export const decisionOf = (status: string) => { const s = norm(status); return /معاد|اعاده|اعيد|مرفوض|رفض/.test(s) ? 'مرفوض' as const : /مقبول|تم القبول|مغلق/.test(s) ? 'مقبول' as const : null; };
const waiting = (status: string) => /تحت معالجه الجهه (المالكه|المشرفه|الاشرافيه)/.test(norm(status));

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

const chunks = <T,>(all: T[], size: number) => Array.from({ length: Math.ceil(all.length / size) }, (_, i) => all.slice(i * size, (i + 1) * size));
async function savedState(numbers: string[]) {
  const out = new Map<string, Saved>();
  for (const part of chunks(numbers, 4000)) for (const r of (await store('syncState', { licenseNumbers: part })).rows as Saved[]) out.set(bare(r.number), r);
  return out;
}

/** Writes the changes the way the Rasid page does: final decisions one by one with their history, the rest in batches. */
async function write(changes: Change[], step: (text: string) => void) {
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
    if (r.status === 200) { written += part.length; if (r.data?.sheetSynced === false) sheet = false; } else failed.push(...part.map(c => c.saved.number));
  }
  return { written, failed, sheet };
}
const tail = (w: { failed: string[]; sheet: boolean }, refer: Change[]) => [
  refer.length ? `\nصارت بانتظارنا ولم تُحل بعد (${refer.length}): ${refer.slice(0, 20).map(c => c.saved.number).join('، ')}${refer.length > 20 ? '…' : ''}\nأرسل «اجلب الرخص تحت الإجراء» لأحللها وأحيلها.` : '',
  w.failed.length ? `\nتعذر حفظ (${w.failed.length}): ${w.failed.slice(0, 20).join('، ')}${w.failed.length > 20 ? '…' : ''}` : '',
  w.sheet ? '' : '\nتحدّثت قاعدة راصد، وتعذر تحديث بعض شيت الجامع. قد ترجع الحالة القديمة مع المزامنة القادمة، فأعد التحديث لاحقًا.'].filter(Boolean);

// ---- The report: what became of every licence, for each sub-department.
export const GROUPS = { closed: 'أُغلقت (مقبول)', returned: 'معادة إلى المقاول', elsewhere: 'انتقلت إلى جهة أخرى', refer: 'صارت بانتظارنا ولم تُحل', licence: 'تغيّرت حالة الرخصة', supervisor: 'باقية لدى الجهة المشرفة', owner: 'باقية لدى الجهة المالكة', failed: 'تعذر حفظها', unread: 'لم تُقرأ من المركز' } as const;
export type Group = keyof typeof GROUPS;
export type Line = { number: string; department: string; contractor?: string; street?: string; before: string; after: string; group: Group };
const KEYS = Object.keys(GROUPS) as Group[], ALL_DEPARTMENTS = [...DEPARTMENTS, OTHER, OUTSIDE];
/** Always the three sub-departments; the other two only when they hold something. */
const departmentsIn = (lines: Line[]) => ALL_DEPARTMENTS.filter(d => (DEPARTMENTS as readonly string[]).includes(d) || lines.some(l => l.department === d));
export const distribution = (lines: Line[]) => departmentsIn(lines).flatMap(d => {
  const mine = lines.filter(l => l.department === d), parts = KEYS.map(k => [GROUPS[k], mine.filter(l => l.group === k).length] as const).filter(([, n]) => n);
  return [`*${d}* (${mine.length})`, ...parts.map(([label, n]) => `• ${label}: ${n}`)];
});
const groupOf = (closure: string): Group => { const d = decisionOf(closure); return d === 'مقبول' ? 'closed' : d ? 'returned' : /المالكه/.test(norm(closure)) ? 'owner' : waiting(closure) ? 'supervisor' : 'elsewhere'; };
export function reportHtml(title: string, lines: Line[]) {
  const departments = departmentsIn(lines), used = KEYS.filter(k => lines.some(l => l.group === k)), cell = (v: unknown) => `<td>${esc(String(v ?? '').slice(0, 160)) || '—'}</td>`;
  const count = (d: string | null, k: Group | null) => lines.filter(l => (!d || l.department === d) && (!k || l.group === k)).length, wide = lines.some(l => l.contractor || l.street);
  const summary = `<section><h1>${esc(title)}</h1><p>العدد: ${lines.length} — ${today()}. اضغط رقم الرخصة لفتحها في راصد.</p><table><thead><tr><th>الإدارة</th>${used.map(k => `<th>${GROUPS[k]}</th>`).join('')}<th>المجموع</th></tr></thead><tbody>${[...departments, null].map(d => `<tr>${cell(d ?? 'المجموع')}${used.map(k => cell(count(d, k))).join('')}${cell(count(d, null))}</tr>`).join('')}</tbody></table></section>`;
  const head = ['#', 'رقم الرخصة', ...(wide ? ['اسم المقاول', 'الشارع'] : []), 'في راصد قبل التحديث', 'في المركز الآن'], widths = wide ? [4, 11, 27, 18, 20, 20] : [6, 16, 39, 39];
  const pages = departments.filter(d => count(d, null)).map(d => `<section><h1>${esc(d)}</h1><p>العدد: ${count(d, null)}</p>${used.filter(k => count(d, k)).map(k => {
    const rows = lines.filter(l => l.department === d && l.group === k);
    return `<h2>${GROUPS[k]}: ${rows.length}</h2><table><colgroup>${widths.map(w => `<col style="width:${w}%">`).join('')}</colgroup><thead><tr>${head.map(h => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.map((l, i) => `<tr>${cell(i + 1)}<td>${licenceLink(l.number)}</td>${wide ? cell(l.contractor) + cell(l.street) : ''}${cell(l.before)}${cell(l.after)}</tr>`).join('')}</tbody></table><p style="margin-top:4px">الأرقام للنسخ:</p><p class="copy">${rows.map(l => esc(l.number)).join(' ')}</p>`;
  }).join('')}</section>`);
  return summary + pages.join('');
}

type Kind = 'closure' | 'all';
type Job = { id: string; kind: Kind; state: 'running' | 'ready' | 'done' | 'failed'; step: string; prompt: string; at: number; changes: Change[]; lines: Line[] };
let job: Job | null = null;
const READY_MS = 30 * 60 * 1000;
const NAMES: Record<Kind, string> = { closure: 'تحديث رخص صفحة الإغلاق', all: 'التحديث الشامل' };
const show = (j: Job) => ({ ok: j.state !== 'failed', id: j.id, kind: j.kind, state: j.state, prompt: j.state === 'running' ? `${NAMES[j.kind]} يعمل. ${j.step}` : j.prompt, changes: j.state === 'ready' ? j.changes.filter(c => c.how !== 'refer').length : undefined, report: j.state === 'done' && j.lines.length > 0 });
function run(j: Job, work: () => Promise<void>) {
  j.state = 'running';
  void work().catch(e => { j.state = 'failed'; j.prompt = `توقف ${NAMES[j.kind]}. ${Number(e?.statusCode) >= 400 && Number(e?.statusCode) < 500 ? e.message : 'عطل غير متوقع في بوابة راصد.'}`; if (!e?.statusCode) console.error(e); })
    .finally(() => { j.at = Date.now(); void audit(`update.${j.kind}.${j.state}`).catch(() => {}); });
}
function begin(kind: Kind) {
  if (job?.state === 'running') throw fail(`${NAMES[job.kind]} يعمل الآن. أبلغك إذا انتهى.`, 409);
  return job = { id: randomUUID(), kind, state: 'running', step: '', prompt: '', at: Date.now(), changes: [], lines: [] };
}

const flowOf = (row: any) => digits(String(row?.closure_number ?? ''));
/** A saved request settles a licence only while it waits for us or is accepted: after a return the contractor may have raised a newer one. */
export const settles = (number: string, view: { licenseNumber?: string; closureStatus?: string }) => bare(view.licenseNumber) === bare(number) && (waiting(view.closureStatus ?? '') || decisionOf(view.closureStatus ?? '') === 'مقبول');

async function refreshClosure(j: Job) {
  const queue = new Map(((await store('closureQueue')).rows as any[]).filter(r => waiting(r.closure_status)).map(r => [String(r.license_number), r])), numbers = [...queue.keys()];
  if (!numbers.length) { j.state = 'done'; j.prompt = 'ما فيه رخص في صفحة الإغلاق تحتاج تحديث.'; return; }
  const saved = await savedState(numbers), seen = new Map<string, any>(); let checked = 0;
  console.log(JSON.stringify({ update: 'closure', licences: numbers.length, ...memory() }));
  // First each saved request by its own number: one small read, no Center page. The number search opens one and doubles the browser's memory.
  const direct = numbers.filter(n => /^\d+$/.test(flowOf(queue.get(n)))), next = direct.values();
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (const n of next) {
      const v = await ask('collector.job.licenseView', { flowId: flowOf(queue.get(n)) }, undefined, 45000).catch(() => null);
      if (v?.ok && settles(n, v)) seen.set(bare(n), { closureRequestStatus: v.closureStatus, centerReason: v.returnReason || v.rejectionReason, closureOrderNumber: v.flowId });
      j.step = `قرأت ${++checked} من ${numbers.length}`;
    }
  }));
  // Then a search by licence number, in small parts, only for what that does not settle; asked for twice at most.
  const open = numbers.filter(n => !seen.has(bare(n))); checked = 0;
  for (const part of chunks(open, 25)) {
    let left = part;
    for (let i = 0; i < 2 && left.length; i++) {
      j.step = `أبحث برقم الرخصة: ${checked} من ${open.length}`;
      try { for (const x of await lookup(left, true, 240000)) if (x?.found && (x.closureRequestStatus || x.details?.['حالة طلب الإغلاق'])) seen.set(bare(x.licenseNumber), x); } catch (e) { if (i && !seen.size) throw e; }
      left = left.filter(n => !seen.has(bare(n)));
    }
    checked += part.length; await trimCenterTabs();
  }
  console.log(JSON.stringify({ update: 'closure', read: seen.size, searched: open.length, ...memory() }));
  const unread: string[] = [];
  for (const n of numbers) {
    const x = seen.get(bare(n)), s = saved.get(bare(n)), q = queue.get(n);
    const line = { number: n, department: departmentOf(q.dependency, q.department), contractor: String(q.contractor ?? '').trim(), street: String(q.street ?? '').trim(), before: String(q.closure_status) };
    if (!x || !s) { unread.push(n); j.lines.push({ ...line, after: '—', group: 'unread' }); continue; }
    const closure = String(x.closureRequestStatus || x.details?.['حالة طلب الإغلاق']);
    j.lines.push({ ...line, after: closure, group: groupOf(closure) });
    const c = changeFor(s, { closure, reason: String(x.centerReason || x.details?.['سبب الإعادة'] || ''), flowId: digits(String(x.closureOrderNumber || x.details?.['رقم أمر الإغلاق'] || '')).replace(/\D/g, '') });
    if (c) j.changes.push(c);
  }
  const refer = j.changes.filter(c => c.how === 'refer'), w = await write(j.changes, t => { j.step = t; });
  settle(j, w, refer);
  j.state = 'done';
  const n = (...k: Group[]) => j.lines.filter(l => k.includes(l.group)).length;
  j.prompt = [`فحصت (${numbers.length}) رخصة من صفحة الإغلاق في المركز، وتغيّرت حالة (${w.written}) في راصد.`, `• أُغلقت أو قُبل إغلاقها: ${n('closed')}`, `• معادة إلى المقاول: ${n('returned')}`, `• انتقلت إلى جهة أخرى: ${n('elsewhere')}`, `• باقية بانتظارنا: ${n('supervisor', 'owner', 'refer')}`, '', 'التوزيع على الإدارات:', ...distribution(j.lines),
    ...(unread.length ? [`\nلم أتمكن من قراءتها ولم أغيرها (${unread.length}): ${unread.slice(0, 20).join('، ')}${unread.length > 20 ? '…' : ''}`] : []), ...tail(w, refer)].join('\n');
}

/** After saving: a change that was refused or left for a referral is listed as such, not as done. */
function settle(j: Job, w: { failed: string[] }, refer: Change[]) {
  const failed = new Set(w.failed), left = new Set(refer.map(c => c.saved.number));
  j.lines = j.lines.map(l => failed.has(l.number) ? { ...l, group: 'failed' } : left.has(l.number) ? { ...l, group: 'refer' } : l);
}
const lineOf = (c: Change): Line => ({ number: c.saved.number, department: departmentOf(c.saved.dependency, c.saved.department), before: (c.closure ? c.saved.closure : c.saved.license_status) || '—', after: c.closure || c.license || '—', group: c.closure ? groupOf(c.closure) : 'licence' });

const SECTIONS = [['licenses', 'التراخيص'], ['managementRequests', 'طلبات إدارة التراخيص']] as const;
type Listed = { n?: string; s?: string; i?: string; d?: string; r?: string };
/** The newest closure request of each licence, and the licence's own status. */
export function merge(licences: Listed[], requests: Listed[]) {
  const out = new Map<string, Center>(), newest = new Map<string, Listed>();
  for (const x of licences) if (x.n && x.s) out.set(bare(x.n), { ...out.get(bare(x.n)), license: x.s });
  for (const x of requests) {
    if (!x.n || !x.s) continue;
    const had = newest.get(bare(x.n));
    if (!had || String(x.d ?? '') > String(had.d ?? '') || (x.d === had.d && Number(x.i) > Number(had.i))) newest.set(bare(x.n), x);
  }
  for (const [n, x] of newest) out.set(n, { ...out.get(n), closure: x.s, reason: x.r, flowId: x.i });
  return out;
}
async function compareAll(j: Job) {
  const lists: Record<string, Listed[]> = {}, notes: string[] = [];
  for (const [key, label] of SECTIONS) {
    j.step = `أقرأ قسم «${label}» من المركز`;
    const r = await ask('feature11-list', { section: key }, undefined, 15 * 60 * 1000);
    if (!r?.ok) throw fail(`تعذرت قراءة قسم «${label}»: ${String(r?.error || 'سبب غير معروف').slice(0, 200)}`, 409);
    // A missing page could hide a newer request, so an incomplete list is never compared.
    if (!r.complete) throw fail(`قسم «${label}» وصل ناقصًا (${r.rows?.length ?? 0} من ${r.total ?? 'عدد غير معروف'})، فلم أغيّر شيئًا. حاول بعد قليل.`, 409);
    lists[key] = r.rows; notes.push(`• ${label}: ${r.rows.length}`);
  }
  j.step = 'أقارن مع راصد';
  const center = merge(lists.licenses!, lists.managementRequests!), saved = await savedState([...center.keys()]);
  for (const [n, c] of center) { const s = saved.get(n), change = s && changeFor(s, c); if (change) j.changes.push(change); }
  const by = (how: Change['how']) => j.changes.filter(c => c.how === how), commits = by('commit'), refer = by('refer');
  const lines = ['قرأت من المركز (ميزة 11):', ...notes, '', `موجودة في راصد: ${saved.size}`, `غير محفوظة في راصد (لا أضيفها): ${center.size - saved.size}`, '', `ستتغير حالتها في راصد: ${by('decision').length + commits.length}`];
  if (by('decision').length) lines.push(`• صدر قرار إغلاقها: ${by('decision').length}`);
  if (commits.some(c => c.closure)) lines.push(`• تغيّرت مرحلة طلب الإغلاق: ${commits.filter(c => c.closure).length}`);
  if (commits.some(c => c.license)) lines.push(`• تغيّرت حالة الرخصة: ${commits.filter(c => c.license).length}`);
  if (refer.length) lines.push(`• صارت بانتظارنا ولم تُحل (لا أحفظها هنا): ${refer.length}`);
  const samples = j.changes.filter(c => c.how !== 'refer').slice(0, 5).map(c => `${c.saved.number}: ${c.closure ? `${c.saved.closure || 'بلا طلب'} ← ${c.closure}` : `${c.saved.license_status || 'بلا حالة'} ← ${c.license}`}`);
  if (samples.length) lines.push('', 'أمثلة (المحفوظ ← المركز):', ...samples);
  if (j.changes.length === refer.length) { j.state = 'done'; j.prompt = [...lines, '', 'لا يوجد ما يُحفظ.', ...tail({ failed: [], sheet: true }, refer)].join('\n'); return; }
  j.state = 'ready'; j.prompt = [...lines, '', 'أحفظ التحديث في راصد؟ (نعم / لا)'].join('\n');
}

export function shagmoomUpdateRoutes(app: FastifyInstance, requireCenter: () => Promise<void>) {
  app.post('/update/:kind/start', async request => {
    const { kind } = parse(z.object({ kind: z.enum(['closure', 'all']) }), request.params);
    await requireCenter(); await audit(`update.${kind}.start`);
    const j = begin(kind); run(j, () => kind === 'closure' ? refreshClosure(j) : compareAll(j));
    return { ...show(j), prompt: kind === 'closure' ? 'بدأت أفحص رخص صفحة الإغلاق في المركز.' : 'بدأت التحديث الشامل: أقرأ أقسام ميزة 11 من المركز ثم أقارنها مع راصد. لا أحفظ شيئًا قبل موافقتك.' };
  });
  app.get('/update', async () => job ? show(job) : { ok: true, state: 'none', prompt: 'ما فيه تحديث يعمل الآن. ' + serviceState() });
  app.get('/update/report.pdf', async (_request, reply) => {
    if (job?.state !== 'done' || !job.lines.length) throw fail('ما فيه تقرير تحديث جاهز. أرسل «حدث رخص الإغلاق».', 404);
    await audit('update.report');
    return reply.type('application/pdf').send(await pdf(reportHtml(job.kind === 'closure' ? 'نتيجة تحديث رخص الإغلاق' : 'نتيجة التحديث الشامل', job.lines)));
  });
  app.post('/update/apply', async request => {
    const { id } = parse(z.object({ id: z.string().uuid() }).strict(), request.body), j = job;
    if (!j || j.id !== id) throw fail('انتهى هذا التحديث. ابدأه من جديد.', 404);
    if (j.state !== 'ready') return show(j); // a repeated yes reports, never writes twice
    if (Date.now() - j.at > READY_MS) { job = null; throw fail('مرّ وقت طويل على المقارنة. ابدأ التحديث من جديد.', 409); }
    await audit('update.all.apply', String(j.changes.length));
    run(j, async () => {
      const refer = j.changes.filter(c => c.how === 'refer'), w = await write(j.changes, t => { j.step = t; });
      j.lines = j.changes.map(lineOf); settle(j, w, refer);
      j.state = 'done'; j.prompt = [`اكتمل التحديث الشامل. حفظت (${w.written}) تغييرًا في راصد.`, '', 'التوزيع على الإدارات:', ...distribution(j.lines), ...tail(w, refer)].join('\n');
    });
    return { ...show(j), prompt: 'بدأت الحفظ في راصد. أبلغك إذا انتهيت.' };
  });
  app.post('/update/cancel', async () => { if (job?.state === 'ready') job = null; return { ok: true, prompt: 'تمام، ما حفظت شيئًا.' }; });
}
