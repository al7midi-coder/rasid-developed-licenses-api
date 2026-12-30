import { expect, it, vi } from 'vitest';
vi.mock('../src/config.js', () => ({ config: {} }));
vi.mock('../src/collector/browser.js', () => ({}));
const { place } = await import('../src/routes/collector-service.js');
const { poll } = await import('../src/collector/bridge.js');
it('a page that lost its place gets a new one, without being told the session is gone', async () => {
  for (const q of [{ epoch: 'undefined', after: 'undefined' }, { epoch: 'x', after: 'undefined' }, {}, { epoch: 'x', after: '-1' }]) {
    const p = place(q), r = await poll(p.epoch, p.after, 5);
    expect(r).toMatchObject({ ok: true, reset: false, messages: [] }); expect(r.epoch).toHaveLength(36); expect(r.cursor).toBe(0);
  }
  expect(place({ epoch: 'abc', after: '7' })).toEqual({ epoch: 'abc', after: 7 });
});
