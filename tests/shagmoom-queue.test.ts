import { expect, it } from 'vitest';
process.env.DATABASE_URL ??= 'postgres://unused';
const { left, statement } = await import('../src/routes/shagmoom-queue.js');
const now = Date.parse('2026-12-28T17:00:00Z'), H = 3_600_000;
const item = (number: string, stage: 'owner' | 'supervisor', department: string, hours: number | null) => ({ number, stage, department, contractor: '', street: '', closure: '', ends: hours === null ? null : now + hours * H });
const items = [item('1', 'supervisor', 'المحاور الرئيسية', -5), item('2', 'supervisor', 'محاور النقل العام', 10), item('3', 'supervisor', 'محاور النقل العام', 60), item('4', 'supervisor', 'غير تابعة', null), item('5', 'owner', 'محاور النقل العام', null)];
it('counts what the closure page shows', () => {
  const { list, prompt } = statement(items, { days: 3 }, now, now);
  expect(list).toHaveLength(5);
  for (const t of ['تحتاج إغلاق: 5', 'المحاور الرئيسية: 1', 'محاور النقل العام: 3', 'الجسور والأنفاق: 0', 'غير تابعة: 1', 'المشرفة: 4', 'المالكة: 1', 'متأخرة عن المهلة: 1', '24 ساعة: 1', '3 أيام: 2', 'بلا مهلة محفوظة: 1', 'الأقرب: 2 (باقي 10 ساعة']) expect(prompt).toContain(t);
});
it('filters by department, stage and deadline', () => {
  const n = (f: object) => statement(items, { days: 3, ...f }, 0, now).list.map(i => i.number).join();
  expect([n({ department: 'محاور النقل العام' }), n({ stage: 'owner' }), n({ due: 'late' }), n({ due: 'within', days: 1 }), n({ due: 'within' })]).toEqual(['2,3,5', '5', '1', '2', '2,3']);
  expect(left(now - 26 * H, now)).toBe('متأخرة 1 يوم و2 ساعة');
});
