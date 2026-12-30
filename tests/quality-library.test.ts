import { beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';

const store = new Map<string, unknown>();
const query = vi.fn(async (sql: string, args: unknown[] = []) => {
  if (/^SELECT settings/.test(sql)) return { rows: store.has(String(args[0])) ? [{ settings: store.get(String(args[0])) }] : [] };
  if (/^SELECT code,settings/.test(sql)) return { rows: [...store].map(([code, settings]) => ({ code, settings })) };
  if (/^INSERT/.test(sql)) store.set(String(args[1]), JSON.parse(String(args[3])));
  return { rows: [] };
});
vi.mock('../src/db/pool.js', () => ({ pool: { query, connect: async () => ({ query, release: () => undefined }) } }));
const { qualityLibraryRoutes } = await import('../src/routes/quality-library.js');

const obs = (code: string, name = 'ملاحظة') => ({ id: code, code, name, category: 'المقاول', mainWorkType: 'الكل', subWorkType: 'الكل', visitStage: 'الكل', active: true, defaultSeverity: 'عالية', defaultType: 'SOR', defaultResponsible: 'المقاول', defaultAction: '', dueDays: 3, deduction: 5 });
const app = async () => { const a = Fastify(); await a.register(qualityLibraryRoutes); return a; };
const put = async (payload: object, kind = 'observations') => (await app()).inject({ method: 'PUT', url: `/quality-library/${kind}`, payload });

describe('quality library', () => {
  beforeEach(() => store.clear());
  it('starts empty so the site keeps its built-in lists', async () => {
    const r = (await (await app()).inject('/quality-library')).json();
    expect(r.observations).toMatchObject({ revision: 0, items: null }); expect(r.questions.items).toBeNull();
  });
  it('saves, rejects a stale edit, and undoes the last save', async () => {
    expect((await put({ revision: 0, items: [obs('A')] })).json().revision).toBe(1);
    expect((await put({ revision: 0, items: [obs('B')] })).statusCode).toBe(409);
    expect((await put({ revision: 1, items: [obs('B')] })).json().items[0].code).toBe('B');
    const undo = await (await app()).inject({ method: 'POST', url: '/quality-library/observations/undo', payload: { revision: 2 } });
    expect(undo.json()).toMatchObject({ revision: 3, items: [{ code: 'A' }] });
  });
  it('rejects duplicate codes, bad types and an empty list without saving', async () => {
    expect((await put({ revision: 0, items: [obs('A'), obs('a')] })).statusCode).toBe(400);
    expect((await put({ revision: 0, items: [{ ...obs('A'), defaultType: 'X' }] })).statusCode).toBe(400);
    expect((await put({ revision: 0, items: [] })).statusCode).toBe(400);
    expect(store.size).toBe(0);
  });
});
