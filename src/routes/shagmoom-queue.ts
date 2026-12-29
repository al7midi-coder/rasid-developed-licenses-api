import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audit, parse, store } from './shagmoom-common.js';
import { DEPARTMENTS, esc, licenceLink, norm, pdf, today } from './shagmoom-referral.js';

// The statement of the page «إغلاق التراخيص | مطور»: the same licences and the same rules as its table
// (rasid v35.70), read from Rasid's database. It needs no Center session.
type Item = { number: string; stage: 'owner' | 'supervisor'; department: string; contractor: string; street: string; closure: string; ends: number | null };
const OWNER = norm('تحت معالجة الجهة المالكة'), SUPERVISOR = ['تحت معالجة الجهة المشرفة', 'تحت معالجة الجهة الإشرافية'].map(norm);
const HOUR = 3_600_000, DAY = 24 * HOUR;
export const OTHER = 'بلا إدارة فرعية', OUTSIDE = 'غير تابعة';
export const departmentOf = (dependency: unknown, department: unknown): string => norm(dependency) === norm('غير تابع') ? OUTSIDE : DEPARTMENTS.find(d => norm(d) === norm(department)) ?? OTHER;

const filters = z.object({ department: z.enum(DEPARTMENTS).optional(), stage: z.enum(['owner', 'supervisor']).optional(), due: z.enum(['late', 'within']).optional(), days: z.coerce.number().int().min(1).max(60).default(3) }).strict();
type Filters = z.infer<typeof filters>;

export function left(ends: number | null, now: number) {
  if (ends === null) return 'بلا مهلة محفوظة';
  const s = Math.abs(ends - now), d = Math.floor(s / DAY), h = Math.floor((s % DAY) / HOUR), m = Math.floor((s % HOUR) / 60_000);
  return (ends < now ? 'متأخرة ' : 'باقي ') + (d ? `${d} يوم و${h} ساعة` : h ? `${h} ساعة و${m} دقيقة` : `${m} دقيقة`);
}

async function load() {
  const rows = (await store('closureQueue')).rows as Record<string, any>[], items: Item[] = [];
  let updated = 0;
  for (const r of rows) {
    const status = norm(r.closure_status), stage = status === OWNER ? 'owner' : SUPERVISOR.includes(status) ? 'supervisor' : null;
    if (!stage) continue;
    const ends = new Date(r.deadline ?? '').getTime();
    items.push({ number: String(r.license_number), stage, department: departmentOf(r.dependency, r.department), contractor: String(r.contractor ?? '').trim(), street: String(r.street ?? '').trim(), closure: String(r.closure_number ?? '').trim(),
      // As on the page: only the supervising body has a processing deadline.
      ends: stage === 'supervisor' && Number.isFinite(ends) ? ends : null });
    updated = Math.max(updated, new Date(r.updated_at ?? 0).getTime() || 0);
  }
  items.sort((a, b) => (a.ends ?? Infinity) - (b.ends ?? Infinity) || a.number.localeCompare(b.number));
  return { items, updated };
}
const match = (f: Filters, now: number) => (i: Item) => (!f.department || i.department === f.department) && (!f.stage || i.stage === f.stage)
  && (!f.due || (i.ends !== null && (f.due === 'late' ? i.ends < now : i.ends >= now && i.ends < now + f.days * DAY)));
const title = (f: Filters) => ['الرخص التي تحتاج إغلاق', f.department, f.stage && (f.stage === 'owner' ? 'لدى الجهة المالكة' : 'لدى الجهة المشرفة'), f.due && (f.due === 'late' ? 'المتأخرة' : `تنتهي خلال ${f.days} يوم`)].filter(Boolean).join(' - ');

export function statement(items: Item[], f: Filters, updated: number, now: number) {
  const list = items.filter(match(f, now)), count = (test: (i: Item) => boolean) => list.filter(test).length, lines = [`${title(f)}: ${list.length}`];
  if (list.length) {
    if (!f.department) for (const d of [...DEPARTMENTS, OTHER, OUTSIDE]) { const n = count(i => i.department === d); if (n || (DEPARTMENTS as readonly string[]).includes(d)) lines.push(`• ${d}: ${n}`); }
    if (!f.stage) lines.push('', `لدى الجهة المشرفة: ${count(i => i.stage === 'supervisor')}`, `لدى الجهة المالكة: ${count(i => i.stage === 'owner')}`);
    if (!f.due && f.stage !== 'owner') {
      const none = count(i => i.stage === 'supervisor' && i.ends === null);
      lines.push('', `متأخرة عن المهلة: ${count(i => i.ends !== null && i.ends < now)}`, `تنتهي خلال 24 ساعة: ${count(i => i.ends !== null && i.ends >= now && i.ends < now + DAY)}`, `تنتهي خلال 3 أيام: ${count(i => i.ends !== null && i.ends >= now && i.ends < now + 3 * DAY)}`);
      if (none) lines.push(`بلا مهلة محفوظة: ${none}`);
    }
    const next = list.find(i => i.ends !== null && i.ends >= now);
    if (next) lines.push('', `الأقرب: ${next.number} (${left(next.ends, now)})`);
  }
  if (updated) lines.push('', 'من قاعدة راصد. أحدث سجل بينها: ' + new Intl.DateTimeFormat('ar-SA-u-ca-gregory-nu-latn', { timeZone: 'Asia/Riyadh', dateStyle: 'medium', timeStyle: 'short' }).format(updated));
  return { list, prompt: lines.join('\n') };
}

export function shagmoomQueueRoutes(app: FastifyInstance) {
  app.get('/closure-queue', async request => {
    const f = parse(filters, request.query), now = Date.now();
    await audit('closure.queue');
    const { items, updated } = await load(), { list, prompt } = statement(items, f, updated, now);
    return { ok: true, total: list.length, prompt, rows: list.slice(0, 40).map(i => ({ licenseNumber: i.number, department: i.department, contractor: i.contractor, street: i.street, left: i.stage === 'owner' ? 'لدى الجهة المالكة' : left(i.ends, now) })) };
  });
  // «تحت إجراءات الإغلاق» is wider than the page: it also covers requests with the consultant, the Center or the laboratory.
  app.get('/closure-stages', async () => {
    await audit('closure.stages');
    const rows = (await store('closureStages')).rows as { status: string; count: number }[], groups = new Map<string, { label: string; count: number }>();
    for (const r of rows) { const k = norm(r.status), g = groups.get(k) ?? { label: String(r.status).trim(), count: 0 }; g.count += r.count; groups.set(k, g); }
    const list = [...groups.values()].sort((a, b) => b.count - a.count), total = list.reduce((n, g) => n + g.count, 0);
    return { ok: true, total, prompt: [`الرخص التابعة تحت إجراءات الإغلاق في راصد: ${total}`, ...list.map(g => `• ${g.label}: ${g.count}`)].join('\n') };
  });
  app.get('/closure-queue.pdf', async (request, reply) => {
    const f = parse(filters, request.query), now = Date.now(), list = (await load()).items.filter(match(f, now));
    const cells = (i: Item, n: number) => [n + 1, i.number, i.closure, i.contractor, i.street, i.department, i.stage === 'owner' ? 'الجهة المالكة' : 'الجهة المشرفة', i.stage === 'owner' ? '—' : left(i.ends, now)].map((v, c) => `<td>${c === 1 ? licenceLink(i.number) : esc(String(v)) || '—'}</td>`).join('');
    const head = ['#', 'رقم الرخصة', 'رقم طلب الإغلاق', 'اسم المقاول', 'الشارع', 'الإدارة', 'المرحلة', 'المهلة'].map(h => `<th>${h}</th>`).join(''), widths = [4, 9, 10, 26, 18, 12, 9, 12].map(w => `<col style="width:${w}%">`).join('');
    return reply.type('application/pdf').send(await pdf(`<section><h1>${esc(title(f))}</h1><p>العدد: ${list.length} — ${today()}</p><table><colgroup>${widths}</colgroup><thead><tr>${head}</tr></thead><tbody>${list.map((i, n) => `<tr>${cells(i, n)}</tr>`).join('')}</tbody></table></section>`));
  });
}
