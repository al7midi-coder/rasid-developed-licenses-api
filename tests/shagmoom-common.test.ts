import { afterEach, expect, it, vi } from 'vitest';
vi.mock('../src/config.js', () => ({ config: { RASID_API_URL: 'http://main/api/v1', API_ADMIN_TOKEN: 'secret-token-value' } }));
vi.mock('../src/collector/bridge.js', () => ({ ask: vi.fn(), crashCount: () => 0 }));
const { store } = await import('../src/routes/shagmoom-common.js');
const answers = (...list: (number | 'cut')[]) => { const f = vi.fn(async () => { const s = list.length > 1 ? list.shift()! : list[0]!; if (s === 'cut') throw Error('cut'); return new Response(JSON.stringify({ ok: s === 200 }), { status: s }); }); vi.stubGlobal('fetch', f); return f; };
afterEach(() => vi.unstubAllGlobals());
it('says why, without the token', async () => {
  for (const [status, words] of [[401, 'API_ADMIN_TOKEN'], [400, 'نسخة أقدم'], [404, 'نسخة أقدم']] as const) { const f = answers(status); await expect(store('closureQueue')).rejects.toThrow(words); expect(f).toHaveBeenCalledTimes(1); }
  answers(401); await expect(store('closureQueue')).rejects.not.toThrow('secret-token-value');
});
it('asks once more for a read that was cut off, never for a write', async () => {
  const f = answers('cut', 200); expect(await store('syncState')).toEqual({ ok: true }); expect(f).toHaveBeenCalledTimes(2);
  const w = answers('cut', 200); await expect(store('save')).rejects.toThrow('لم يرد'); expect(w).toHaveBeenCalledTimes(1);
}, 15000);
