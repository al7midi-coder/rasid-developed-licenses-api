import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('../src/config.js', () => ({ config: {} }));
vi.mock('../src/collector/bridge.js', () => ({ ask: vi.fn(), crashCount: () => 0 }));
const S = 'تحت معالجة الجهة المشرفة';
const db = new Map<string, any>(); let down = 0, silent = 0; const calls: string[] = [];
vi.mock('../src/routes/shagmoom-common.js', async original => {
  const real: any = await original();
  return { ...real, audit: vi.fn(async () => {}),
    store: vi.fn(async (_op: string, q: any) => ({ rows: q.licenseNumbers.map((n: string) => db.get(real.bare(n))).filter(Boolean) })),
    rasid: vi.fn(async (path: string, body: any) => {
      calls.push(path); if (down > 0) { down--; return { status: 503, data: null }; }
      if (path.includes('closure-decision-synced')) { const x = [...db.values()].find(v => path.endsWith('/' + v.id)); x.closure = x.status = body.decision; }
      else for (const r of body.rows) db.get(real.bare(r.licenseNumber)).closure = r.closureRequestStatus;
      if (silent > 0) { silent--; return { status: 504, data: null }; }
      return { status: 200, data: { sheetSynced: true } };
    }) };
});
const { observe, saveDecision, syncState } = await import('../src/routes/shagmoom-sync.js');
const put = (n: string, closure: string, o = {}) => db.set(n, { number: n, id: 'id' + n, dependency: 'تابع', department: 'المحاور الرئيسية', status: 'تحت الإجراء', closure, license_status: '', ...o });
beforeEach(() => { vi.useFakeTimers(); db.clear(); calls.length = 0; down = silent = 0; });

describe('Rasid follows every reading', () => {
  it('23 licences found decided are saved without being asked', async () => {
    for (let i = 0; i < 23; i++) put(String(2000001 + i), S);
    expect(await observe([...db.keys()].map((number, i) => ({ number, closure: i ? 'مقبول تلقائيا' : 'مقبول' })))).toBe(23);
    await vi.advanceTimersByTimeAsync(5000);
    expect([...db.values()].every(x => x.closure === 'مقبول')).toBe(true); expect(calls).toHaveLength(23);
    expect(await observe([...db.keys()].map(number => ({ number, closure: 'مقبول تلقائيا' })))).toBe(0);
  });
  it('keeps trying after a refusal, and an answer that was cut off after saving is not a failure', async () => {
    put('2246171', 'تحت معالجة الجهة المالكة'); down = 2;
    await observe([{ number: '2246171', closure: 'تحت معالجة المركز' }]);
    await vi.advanceTimersByTimeAsync(1000); expect(db.get('2246171').closure).toContain('المالكة'); expect(syncState()).toContain('باقي 1');
    await vi.advanceTimersByTimeAsync(200_000); expect(db.get('2246171').closure).toBe('تحت معالجة المركز');
    silent = 1; await observe([{ number: '2246171', closure: S }]); calls.length = 0;
    await vi.advanceTimersByTimeAsync(3_000_000); expect(calls).toHaveLength(1);
  });
  it('an older reading never lands on top of a decision, and a licence never referred is left alone', async () => {
    put('2003331', 'تحت معالجة الاستشاري');
    await observe([{ number: '2003331', closure: S }]);
    await saveDecision('2003331', async () => { db.get('2003331').closure = 'مقبول'; });
    await vi.advanceTimersByTimeAsync(60_000); expect(db.get('2003331').closure).toBe('مقبول');
    put('2003332', 'تحت معالجة الاستشاري', { status: 'غير محال' });
    expect(await observe([{ number: '2003332', closure: S }, { number: '9999999', closure: S }, { number: '2003331', closure: '' }])).toBe(0);
  });
});
