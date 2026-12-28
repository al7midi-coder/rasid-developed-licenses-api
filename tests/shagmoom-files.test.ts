import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
process.env.DATABASE_URL ??= 'postgres://unused';
const { licenceNumber, numbersIn } = await import('../src/routes/shagmoom-files.js');
const { classify, point, riyadh } = await import('../src/routes/shagmoom-referral.js');
const { readXlsx } = await import('../src/services/xlsx-read.js');
const { buildXlsx } = await import('../src/services/simple-xlsx.js');
const file = (n: string) => readFileSync(new URL(`./fixtures/${n}`, import.meta.url));

it('reads the licence column of a real workbook', () => {
  expect(numbersIn(readXlsx(file('licences.xlsx')))).toEqual({ numbers: ['2003333', '2003334', '2003335', '0012345', '2003336'], column: 'رقم الرخصة', rejected: ['لا يوجد'] });
  expect(numbersIn(readXlsx(file('no-heading.xlsx'))).numbers).toEqual(['2003333', '2003334']);
  expect(numbersIn(readXlsx(buildXlsx('س', ['رقم الرخصة'], [['2004441']]))).numbers).toEqual(['2004441']);
  expect(['2003333.0', '2.003333E6', '2003333 ', '12', '2003333a', '-5'].map(licenceNumber)).toEqual(['2003333', '2003333', '2003333', '', '', '']);
  for (const bad of [Buffer.from('not a file'), Buffer.from('PK\u0003\u0004broken-zip-file-with-nothing'), Buffer.alloc(0)]) expect(() => readXlsx(bad)).toThrow();
});
it('classifies a point as the Collector does', () => {
  const line = (lat: number) => ({ name: 'x', points: [{ latitude: lat, longitude: 46.6 }, { latitude: lat, longitude: 46.8 }] }), sq = [[24, 46], [24, 47], [25, 47], [25, 46], [24, 46]].map(([latitude, longitude]) => ({ latitude, longitude }));
  const saved = { layers: { transit: [line(24.7)], main: [line(24.7005)], bridges: [line(24.9)], administration: [{ name: 'a', points: sq }] }, scopes: { transport: { enabled: true, thresholdM: 50 }, main: { enabled: true, thresholdM: 50 }, bridge: { enabled: false, thresholdM: 50 } } };
  const at = (lat: number, lng = 46.7) => classify(lat, lng, saved).department;
  expect([at(24.7001), at(24.7004), at(24.71), at(24.9), at(24.7, 48)]).toEqual(['محاور النقل العام', 'المحاور الرئيسية', '', '', '']);
  expect([point('24.7, 46.6'), point('46.6,24.7'), point('x')]).toEqual([{ lat: 24.7, lng: 46.6 }, { lat: 24.7, lng: 46.6 }, null]);
  expect(riyadh('2026-12-30 10:00').toISOString()).toBe('2026-12-30T07:00:00.000Z');
});
