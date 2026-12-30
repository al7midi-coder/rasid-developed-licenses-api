import { z } from 'zod';
import { readFileSync } from 'node:fs';
import { ask, crashCount } from '../collector/bridge.js';
import { config } from '../config.js';

// 4xx only: DigitalOcean replaces the body of 5xx replies, which would hide the reason.
export const fail = (message: string, statusCode: number) => Object.assign(new Error(message), { statusCode });
export const parse = <T extends z.ZodTypeAny>(schema: T, data: unknown): z.infer<T> => {
  const r = schema.safeParse(data);
  if (!r.success) throw fail('طلب غير صالح: ' + r.error.issues.map(i => i.path.join('.') || i.code).join('، '), 400);
  return r.data;
};
export const digits = (v: string) => v.replace(/[٠-٩]/g, c => String('٠١٢٣٤٥٦٧٨٩'.indexOf(c))).replace(/[۰-۹]/g, c => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(c))).replace(/\s/g, '');

/** Why the main API did not answer Shagmoom's memory, in words the owner can act on. */
export const storeTrouble = (status: number) => status === 401 ? 'رمز API_ADMIN_TOKEN في خدمة الجامع يختلف عن رمز الخادم الرئيسي. اجعلهما متطابقين في DigitalOcean.'
  : status === 400 || status === 404 ? 'الخادم الرئيسي يعمل بنسخة أقدم من خدمة الجامع. راجع آخر نشر له في DigitalOcean.'
  : status === 0 ? 'الخادم الرئيسي لم يرد خلال المهلة. حاول بعد قليل.' : `الخادم الرئيسي رد بخطأ (${status}). حاول بعد قليل.`;
const READS = ['closureQueue', 'closureStages', 'syncState', 'saved', 'list', 'get', 'learning', 'accuracy', 'hasImage', 'seen'];
/** One operation on Shagmoom's memory, kept by the main API (routes/shagmoom-store.ts there). A read that was cut off is asked for once more. */
export async function store(op: string, args: Record<string, unknown> = {}): Promise<any> {
  const timeoutMs = READS.includes(op) ? 60000 : 30000;
  let r = await rasid('/shagmoom-store', { op, ...args }, { timeoutMs });
  if ((r.status === 0 || r.status >= 500) && READS.includes(op)) { await new Promise(ok => setTimeout(ok, 2000)); r = await rasid('/shagmoom-store', { op, ...args }, { timeoutMs }); }
  if (r.status === 200 && r.data?.ok) return r.data;
  console.log(JSON.stringify({ store: 'failed', op, status: r.status }));
  throw fail(`تعذر الوصول إلى بيانات شغموم في راصد. ${storeTrouble(r.status)}`, 409);
}

/** The server log always gets the line before the operation runs; the shared audit table gets it when reachable. */
export async function audit(operation: string, target = '') {
  console.log(JSON.stringify({ audit: 'shagmoom', operation, target, at: new Date().toISOString() }));
  void store('audit', { operation, target }).catch(() => {}); // already in the log; a slow store must not delay the owner
}

/** Calls Rasid's main API. Returns the status with the parsed body; never throws on an HTTP error. */
export async function rasid(path: string, body?: unknown, { method = body === undefined ? 'GET' : 'POST', timeoutMs = 30000 } = {}): Promise<{ status: number; data: any }> {
  try {
    const r = await fetch(config.RASID_API_URL + path, {
      method, redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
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

/** Reads licences from the Center now. `fast` is feature 1 (closure requests only); otherwise feature 4, which also searches the permits list. */
export async function lookup(licenseNumbers: string[], fast = true, timeoutMs = 90000): Promise<any[]> {
  const failed = () => fail('تعذر البحث عن الرخصة في المركز. حاول بعد قليل.', 409);
  return ask('start', { licenseNumbers }, m => {
    if (m.type === 'ack' && m.response && !m.response.ok) throw failed();
    if (m.event?.type === 'target-lookup-error') throw failed();
    if (m.event?.type === 'target-lookup-done') return m.event.rows || [];
  }, timeoutMs, fast ? 'F1CHK-' : 'F4-');
}

let mayWrite = false;
/** Whether the main API accepts this component's token, asked on a path that does not exist so nothing is written. */
export async function canSaveToRasid() {
  if (!mayWrite) mayWrite = (await rasid('/shagmoom-write-check', {})).status === 404;
  return mayWrite;
}

export const bare = (v: unknown) => digits(String(v ?? '')).replace(/^0+/, '');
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

/** Logs, once at start, what the gateway can actually reach. Status codes and booleans only. */
export async function selfCheck() {
  const [read, memory] = await Promise.all([rasid('/developed-licenses/summary'), rasid('/shagmoom-store', { op: 'check' })]);
  // memory 200 = token accepted and tables ready; 401 = this component's API_ADMIN_TOKEN differs; 404 = main API not updated yet.
  console.log(JSON.stringify({ selfCheck: 'shagmoom', rasidRead: read.status, memory: memory.status, key: Boolean(config.SHAGMOOM_API_KEY), owner: Boolean(config.SHAGMOOM_OWNER_EMAIL), pin: Boolean(config.SHAGMOOM_DECISION_PIN), proxy: Boolean(config.CENTER_PROXY_SERVER) }));
}

/** Megabytes used by the whole container, browser included, and its limit. null where the system does not tell. */
export function memory() {
  const mb = (...files: string[]) => { for (const f of files) try { const n = Number(readFileSync('/sys/fs/cgroup/' + f, 'utf8')); if (Number.isFinite(n) && n < 1e13) return Math.round(n / 1048576); } catch { /* the other version */ } return null; };
  return { usedMb: mb('memory.current', 'memory/memory.usage_in_bytes'), limitMb: mb('memory.max', 'memory/memory.limit_in_bytes') };
}
const started = Date.now();
/** For the owner: a service that restarted a few minutes ago has lost the Center session, and near its limit it will do so again. */
export function serviceState() {
  const { usedMb, limitMb } = memory(), min = Math.round((Date.now() - started) / 60000);
  return `خدمة الجامع تعمل منذ ${min < 120 ? `${min} دقيقة` : `${Math.floor(min / 60)} ساعة`}${usedMb ? `، والذاكرة ${usedMb}${limitMb ? ` من ${limitMb}` : ''} ميجابايت` : ''}${crashCount() ? `، وتعطل متصفحها ${crashCount()} مرة` : ''}.`;
}
export const norm = (v: unknown) => String(v ?? '').replace(/[ً-ْـ]/g, '').replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').replace(/\s+/g, ' ').trim();
