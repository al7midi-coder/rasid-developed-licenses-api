import { z } from 'zod';
import { pool } from '../db/pool.js';

// 4xx only: DigitalOcean replaces the body of 5xx replies, which would hide the reason.
export const fail = (message: string, statusCode: number) => Object.assign(new Error(message), { statusCode });
export const parse = <T extends z.ZodTypeAny>(schema: T, data: unknown): z.infer<T> => {
  const r = schema.safeParse(data);
  if (!r.success) throw fail('طلب غير صالح: ' + r.error.issues.map(i => i.path.join('.') || i.code).join('، '), 400);
  return r.data;
};
export const digits = (v: string) => v.replace(/[٠-٩]/g, c => String('٠١٢٣٤٥٦٧٨٩'.indexOf(c))).replace(/[۰-۹]/g, c => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(c))).replace(/\s/g, '');

/** Runs setup SQL once per process; a failure is retried on the next call. */
export function once(sql: string) {
  let ready: Promise<unknown> | null = null;
  return () => (ready ??= pool.query(sql).catch(e => { ready = null; throw e; }));
}
const auditTable = once(`CREATE TABLE IF NOT EXISTS developed_licenses.agent_audit (id bigserial PRIMARY KEY, actor text NOT NULL, operation text NOT NULL, target text NOT NULL DEFAULT '', created_at timestamptz NOT NULL DEFAULT now())`);
/** Written before the operation runs: what cannot be recorded is not done. */
export async function audit(operation: string, target = '') {
  await auditTable();
  await pool.query('INSERT INTO developed_licenses.agent_audit(actor,operation,target) VALUES($1,$2,$3)', ['shagmoom', operation, target]);
}
