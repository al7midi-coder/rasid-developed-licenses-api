import { describe, expect, it, vi } from 'vitest';
vi.mock('../src/config.js', () => ({ config: {} }));
vi.mock('../src/collector/bridge.js', () => ({ ask: vi.fn() }));
const { changeFor, decisionOf, merge } = await import('../src/routes/shagmoom-update.js');
const S = 'تحت معالجة الجهة المشرفة', O = 'تحت معالجة الجهة المالكة';
const saved = (o = {}) => ({ number: '2003333', id: 'x', dependency: 'تابع', department: 'المحاور الرئيسية', status: 'تحت الإجراء', closure: S, license_status: '', ...o });

describe('update from the Center', () => {
  it('a decision on a waiting licence is recorded as a decision', () => {
    expect(changeFor(saved(), { closure: 'مقبول' })).toMatchObject({ how: 'decision', decision: 'مقبول' });
    expect(changeFor(saved({ closure: O }), { closure: 'معاد من الجهة المالكة', reason: 'هبوط' })).toMatchObject({ how: 'decision', decision: 'مرفوض', reason: 'هبوط' });
  });
  it('the same meaning in other words is not a change, and an empty Center status changes nothing', () => {
    expect(changeFor(saved({ closure: 'مرفوض' }), { closure: 'معاد من قبل الجهة المشرفة' })).toBeNull();
    expect(changeFor(saved(), { closure: 'تحت معالجه الجهه المشرفه' })).toBeNull();
    expect(changeFor(saved(), { closure: '', license: '' })).toBeNull();
  });
  it('a licence that was never referred is reported, not saved as referred', () => {
    expect(changeFor(saved({ status: 'غير محال', closure: 'تحت معالجة الاستشاري' }), { closure: S })?.how).toBe('refer');
    expect(changeFor(saved({ status: 'غير محال', closure: O }), { closure: S })?.how).toBe('refer');
    expect(changeFor(saved({ closure: 'مرفوض' }), { closure: S })).toMatchObject({ how: 'commit', closure: S });
  });
  it('an empty licence status stays empty while the request waits for us', () => {
    expect(changeFor(saved(), { closure: S, license: 'تحت إجراءات الإغلاق' })).toBeNull();
    expect(changeFor(saved({ closure: 'مقبول' }), { license: 'مغلق أولياً' })).toMatchObject({ how: 'commit', license: 'مغلق أولياً' });
    expect(changeFor(saved({ dependency: 'غير تابع', id: null, closure: S }), { closure: 'مقبول' })?.how).toBe('commit');
  });
  it('the newest closure request wins', () => {
    const m = merge([{ n: '02003333', s: 'مفعلة' }], [{ n: '2003333', s: 'مقبول', i: '9', d: '2026-12-02' }, { n: '2003333', s: S, i: '7', d: '2026-11-01' }]);
    expect(m.get('2003333')).toMatchObject({ license: 'مفعلة', closure: 'مقبول', flowId: '9' });
    expect(decisionOf('تحت معالجة المركز')).toBeNull();
  });
});
