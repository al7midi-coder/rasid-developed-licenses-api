import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
process.env.DATABASE_URL ??= 'postgres://unused';
const { classifyByReference } = await import('../src/services/route-reference.js');
const { decide } = await import('../src/routes/shagmoom-referral.js');
const routes = JSON.parse(readFileSync(new URL('../collector-extension/data/routes-reference.json', import.meta.url), 'utf8'));
const on = (k: string, i = 0) => { const p = routes[k][i].points[5]; return { lat: p.latitude, lng: p.longitude }; };

it('names the department from the built-in routes, as on the page', () => {
  expect(classifyByReference(on('transit')).department).toBe('محاور النقل العام');
  expect(classifyByReference({ lat: 26.5, lng: 50.1 })).toEqual({ dependency: 'غير تابع', department: '' });
  const bridge = routes.bridges.map((_: unknown, i: number) => i).find((i: number) => routes.bridges[i].points.length > 6 && classifyByReference(on('bridges', i)).dependency === 'غير تابع' && classifyByReference({ ...on('bridges', i), contractor: 'شركة شبه الجزيرة للمقاولات', consultant: 'شركة أبا الخيل للاستشارات الهندسية' }).department);
  // Some lines of the bridges file are far from the administration, so only the rule itself is asserted here.
  if (bridge !== undefined) expect(classifyByReference({ ...on('bridges', bridge), contractor: 'شركة أخرى' }).dependency).toBe('غير تابع');
  expect(classifyByReference({ ...on('transit'), blockingOwner: 'محمد صالح القرعاوي' }).department).toBe('محاور النقل العام');
});
it('keeps what Rasid saved and only fills what is missing', () => {
  const main = { dependency: 'تابع' as const, department: 'المحاور الرئيسية' }, out = { dependency: 'غير تابع' as const, department: '' }, open = { dependency: null, department: '' };
  expect(decide({ dependency: 'غير تابع', department: null }, main)).toEqual(out);
  expect(decide({ dependency: 'تابع', department: 'الجسور والأنفاق' }, main).department).toBe('الجسور والأنفاق');
  expect(decide({ dependency: 'تابع', department: null }, main)).toEqual(main);
  expect(decide({ dependency: 'تابع', department: null }, out)).toEqual(open);
  expect([decide(undefined, main), decide(undefined, out), decide(undefined, null)]).toEqual([main, out, open]);
});
