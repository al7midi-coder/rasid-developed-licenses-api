import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { pool } from '../db/pool.js';

// The two quality lists the user edits in Rasid's settings: field observations and
// visit evaluation points. Each list is saved whole, with a revision number so that two
// people editing at once cannot silently overwrite each other, and the version before
// the last save is kept so that a wrong Excel upload can be undone.

const text = (max: number) => z.string().trim().max(max);
const scope = { category: text(200).min(1), mainWorkType: text(200).min(1), subWorkType: text(200).min(1), visitStage: text(200).min(1), active: z.boolean() };

export const observationSchema = z.object({
  id: text(80).min(1), code: text(80).min(1), name: text(1000).min(1), ...scope,
  defaultSeverity: text(80).min(1), defaultType: z.enum(['SOR', 'NCR']), defaultResponsible: text(200),
  defaultAction: text(2000), dueDays: z.number().int().min(0).max(365), deduction: z.number().min(0).max(100)
});
export const questionSchema = z.object({ id: text(80).min(1), sourceCode: text(80), question: text(1000).min(1), ...scope });

function unique(key: 'code' | 'id') {
  return (rows: Array<Record<string, unknown>>, ctx: z.RefinementCtx) => {
    const seen = new Set<string>();
    for (const row of rows) {
      const value = String(row[key]).toUpperCase();
      if (seen.has(value)) ctx.addIssue({ code: z.ZodIssueCode.custom, message: `الرمز مكرر: ${row[key]}` });
      seen.add(value);
    }
  };
}
const lists = {
  observations: z.array(observationSchema).min(1).max(5000).superRefine(unique('code')),
  questions: z.array(questionSchema).min(1).max(5000).superRefine(unique('id'))
};
type Kind = keyof typeof lists;
const kindSchema = z.enum(['observations', 'questions']);
const saveSchema = z.object({
  revision: z.number().int().min(0),
  items: z.array(z.unknown()),
  actor: z.object({ name: z.string().max(200).optional(), email: z.string().email().optional() }).optional()
});

interface Saved { revision: number; items: unknown[]; previous: unknown[] | null; updatedAt: string; actor?: { name?: string; email?: string } }
const codeOf = (kind: Kind) => `governance:quality:${kind}`;

function view(saved: Saved | null) {
  return { revision: saved?.revision ?? 0, items: saved?.items ?? null, hasPrevious: Boolean(saved?.previous?.length), updatedAt: saved?.updatedAt ?? null, updatedBy: saved?.actor?.name ?? null };
}

async function save(kind: Kind, revision: number, actor: Saved['actor'], next: (current: Saved | null) => unknown[]) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [codeOf(kind)]);
    const { rows } = await client.query<{ settings: Saved }>('SELECT settings FROM developed_licenses.sources WHERE code=$1', [codeOf(kind)]);
    const current = rows[0]?.settings ?? null;
    if ((current?.revision ?? 0) !== revision) {
      throw Object.assign(new Error('عدّل شخص آخر هذه القائمة قبلك. حدّث الصفحة ثم أعد التعديل.'), { statusCode: 409 });
    }
    const items = next(current);
    const saved: Saved = { revision: revision + 1, items, previous: current?.items ?? null, updatedAt: new Date().toISOString(), ...(actor ? { actor } : {}) };
    await client.query(
      `INSERT INTO developed_licenses.sources(id,code,name,source_type,settings,created_at,updated_at)
       VALUES($1,$2,$3,'governance',$4::jsonb,now(),now())
       ON CONFLICT(code) DO UPDATE SET settings=EXCLUDED.settings,updated_at=now()`,
      [randomUUID(), codeOf(kind), `Quality Library ${kind}`, JSON.stringify(saved)]
    );
    await client.query('COMMIT');
    return saved;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function qualityLibraryRoutes(app: FastifyInstance) {
  app.get('/quality-library', async () => {
    const { rows } = await pool.query<{ code: string; settings: Saved }>(
      'SELECT code,settings FROM developed_licenses.sources WHERE code = ANY($1::text[])', [[codeOf('observations'), codeOf('questions')]]
    );
    const find = (kind: Kind) => view(rows.find(row => row.code === codeOf(kind))?.settings ?? null);
    return { ok: true, observations: find('observations'), questions: find('questions') };
  });

  app.put('/quality-library/:kind', async request => {
    const kind = kindSchema.parse((request.params as { kind: string }).kind);
    const body = saveSchema.parse(request.body);
    const checked = lists[kind].safeParse(body.items);
    if (!checked.success) {
      const issue = checked.error.issues[0];
      const row = typeof issue?.path[0] === 'number' ? ` (البند رقم ${issue.path[0] + 1})` : '';
      throw Object.assign(new Error(`القائمة فيها بيانات غير صحيحة${row}: ${issue?.path[1] ?? ''} ${issue?.message ?? ''}`.trim()), { statusCode: 400 });
    }
    return { ok: true, ...view(await save(kind, body.revision, body.actor, () => checked.data)) };
  });

  app.post('/quality-library/:kind/undo', async request => {
    const kind = kindSchema.parse((request.params as { kind: string }).kind);
    const body = saveSchema.omit({ items: true }).parse(request.body);
    const saved = await save(kind, body.revision, body.actor, current => {
      if (!current?.previous?.length) throw Object.assign(new Error('لا توجد نسخة سابقة لاسترجاعها.'), { statusCode: 404 });
      return current.previous;
    });
    return { ok: true, ...view(saved) };
  });
}
