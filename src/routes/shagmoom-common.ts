import { z } from 'zod';
import { config } from '../config.js';
import { pool } from '../db/pool.js';

// 4xx only: DigitalOcean replaces the body of 5xx replies, which would hide the reason.
export const fail = (message: string, statusCode: number) => Object.assign(new Error(message), { statusCode });
export const parse = <T extends z.ZodTypeAny>(schema: T, data: unknown): z.infer<T> => {
  const r = schema.safeParse(data);
  if (!r.success) throw fail('طلب غير صالح: ' + r.error.issues.map(i => i.path.join('.') || i.code).join('، '), 400);
  return r.data;
};
export const digits = (v: string) => v.replace(/[٠-٩]/g, c => String('٠١٢٣٤٥٦٧٨٩'.indexOf(c))).replace(/[۰-۹]/g, c => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(c))).replace(/\s/g, '');

// Shagmoom's own tables live in their own schema: this component's database is not Rasid's.
/** Runs setup SQL once per process; a failure is retried on the next call. */
export function once(sql: string) {
  let ready: Promise<unknown> | null = null;
  return () => (ready ??= pool.query(sql).catch(e => { ready = null; throw e; }));
}
const auditTable = once(`CREATE SCHEMA IF NOT EXISTS shagmoom; CREATE TABLE IF NOT EXISTS shagmoom.agent_audit (id bigserial PRIMARY KEY, actor text NOT NULL, operation text NOT NULL, target text NOT NULL DEFAULT '', created_at timestamptz NOT NULL DEFAULT now())`);
/**
 * Written before the operation runs. The server log always gets the line; the table too when this
 * component's database account may create it. Decisions are also in Rasid's own closure history.
 */
export async function audit(operation: string, target = '') {
  console.log(JSON.stringify({ audit: 'shagmoom', operation, target, at: new Date().toISOString() }));
  try {
    await auditTable();
    await pool.query('INSERT INTO shagmoom.agent_audit(actor,operation,target) VALUES($1,$2,$3)', ['shagmoom', operation, target]);
  } catch { /* already in the log */ }
}

/** Calls Rasid's main API. Returns the status with the parsed body; never throws on an HTTP error. */
export async function rasid(path: string, body?: unknown): Promise<{ status: number; data: any }> {
  try {
    const r = await fetch(config.RASID_API_URL + path, {
      method: body === undefined ? 'GET' : 'POST', redirect: 'error', signal: AbortSignal.timeout(30000),
      headers: { authorization: `Bearer ${config.API_ADMIN_TOKEN ?? ''}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    return { status: r.status, data: await r.json().catch(() => null) };
  } catch { return { status: 0, data: null }; }
}
const read = async (path: string) => {
  const r = await rasid(path);
  if (r.status !== 200 || !r.data) throw fail('تعذرت قراءة بيانات راصد الآن. حاول بعد قليل.', 409);
  return r.data;
};
export const rasidRead = read;

let mayWrite = false;
/** Whether the main API accepts this component's token, asked on a path that does not exist so nothing is written. */
export async function canSaveToRasid() {
  if (!mayWrite) mayWrite = (await rasid('/shagmoom-write-check', {})).status === 404;
  return mayWrite;
}

const bare = (v: unknown) => digits(String(v ?? '')).replace(/^0+/, '');
/** Rasid's saved copy of a dependent licence, or null. */
export async function savedLicense(licenseNumber: string) {
  const { rows } = await read(`/developed-licenses/licenses?pageSize=50&search=${encodeURIComponent(licenseNumber.replace(/^0+/, ''))}`);
  return (rows as any[]).find(r => bare(r.license_number) === bare(licenseNumber)) ?? null;
}
const when = new Intl.DateTimeFormat('ar-SA-u-ca-gregory-nu-latn', { timeZone: 'Asia/Riyadh', day: 'numeric', month: 'long', year: 'numeric', hour: 'numeric', minute: '2-digit' });
export function describeSaved(row: any) {
  const lines = [['حالة طلب الإغلاق', row.closure_request_status], ['حالة الرخصة', row.internal_status], ['المقاول', row.contractor], ['الإدارة', row.department], ['مرات الإعادة', row.return_count]];
  const date = new Date(row.updated_at);
  return `آخر تحديث في راصد${Number.isNaN(date.getTime()) ? '' : ` (${when.format(date)})`}:\n` + lines.filter(([, v]) => v !== null && v !== undefined && v !== '').map(([k, v]) => `• ${k}: ${v}`).join('\n');
}

/** Logs, once at start, what the gateway can actually reach. Booleans and counts only. */
export async function selfCheck() {
  const [read, write, tables] = await Promise.all([rasid('/developed-licenses/summary'), rasid('/shagmoom-write-check', {}), auditTable().then(() => true, () => false)]);
  // write 404 = token accepted (the path does not exist); 401 = this component's API_ADMIN_TOKEN differs from the main one's.
  console.log(JSON.stringify({ selfCheck: 'shagmoom', rasidRead: read.status, rasidWrite: write.status, ownTables: tables, key: Boolean(config.SHAGMOOM_API_KEY), owner: Boolean(config.SHAGMOOM_OWNER_EMAIL), pin: Boolean(config.SHAGMOOM_DECISION_PIN), proxy: Boolean(config.CENTER_PROXY_SERVER) }));
}
