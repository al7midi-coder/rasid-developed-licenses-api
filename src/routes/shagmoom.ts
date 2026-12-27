import { timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { ask, centerIsConnected, claim } from '../collector/bridge.js';
import { config } from '../config.js';
import { pool } from '../db/pool.js';

// Gateway for Shagmoom, the MADAR agent. A fixed list of named operations: it cannot forward an
// arbitrary message to the Collector, and there is deliberately no closure/accept/reject route.
// Nor a save route: the Collector's own save only fills its local store. Classifying by department and
// writing to Rasid's database happen on the Rasid page, which picks up the finished job.
const ACTOR = 'shagmoom';
// 4xx only: DigitalOcean replaces the body of 5xx replies, which would hide the reason.
const fail = (message: string, statusCode: number) => Object.assign(new Error(message), { statusCode });

type Job = { label: string; start: [string, Record<string, unknown>, string?]; status: [string, Record<string, unknown>]; stop?: [string, Record<string, unknown>] };
const licenceJob = (label: string, feature: number): Job => ({
  label, start: ['collector.job.start', { feature }], status: ['collector.job.status', { feature }], stop: ['collector.job.stop', {}]
});
const JOBS = {
  licenses: licenceJob('جلب كامل الرخص (ميزة 5)', 5),
  emergency: licenceJob('الرخص الطارئة (ميزة 6)', 6),
  sync: licenceJob('المزامنة الشاملة (ميزة 7)', 7),
  unblocking: { label: 'طلبات رفع الحظر', start: ['collector.job.unblockingAllStart', { mode: 'auto' }], status: ['collector.job.unblockingAllStatus', {}], stop: ['collector.job.unblockingAllStop', {}] },
  restrictions: { label: 'القيود', start: ['collector.job.restrictionsStart', {}], status: ['collector.job.restrictionsStatus', {}], stop: ['collector.job.restrictionsStop', {}] },
  encroachments: { label: 'التعديات', start: ['feature8-start', {}, 'feature8-ack'], status: ['feature8-status', {}] },
  accidents: { label: 'الحوادث', start: ['feature9-start', {}, 'feature9-ack'], status: ['feature9-status', {}] }
} satisfies Record<string, Job>;
type Feature = keyof typeof JOBS;
const parse = <T extends z.ZodTypeAny>(schema: T, data: unknown): z.infer<T> => {
  const r = schema.safeParse(data);
  if (!r.success) throw fail('طلب غير صالح: ' + r.error.issues.map(i => i.path.join('.') || i.code).join('، '), 400);
  return r.data;
};
const featureParam = z.object({ feature: z.enum(Object.keys(JOBS) as [Feature, ...Feature[]]) });

const jobIds = new Map<Feature, string>();

let hits: number[] = [];
function authenticate(request: FastifyRequest) {
  if (!config.SHAGMOOM_API_KEY) throw fail('بوابة شغموم غير مفعّلة.', 403);
  const given = Buffer.from(String(request.headers.authorization || '')), want = Buffer.from(`Bearer ${config.SHAGMOOM_API_KEY}`);
  if (given.length !== want.length || !timingSafeEqual(given, want)) throw fail('غير مصرح', 401);
  const now = Date.now(); hits = hits.filter(t => now - t < 60000);
  if (hits.length >= 60) throw fail('طلبات كثيرة. انتظر دقيقة.', 429);
  hits.push(now);
}

let auditReady: Promise<unknown> | null = null;
/** Written before the operation runs: what cannot be recorded is not done. */
async function audit(operation: string, target = '') {
  auditReady ??= pool.query(`CREATE TABLE IF NOT EXISTS developed_licenses.agent_audit (id bigserial PRIMARY KEY, actor text NOT NULL, operation text NOT NULL, target text NOT NULL DEFAULT '', created_at timestamptz NOT NULL DEFAULT now())`)
    .catch(e => { auditReady = null; throw e; });
  await auditReady;
  await pool.query('INSERT INTO developed_licenses.agent_audit(actor,operation,target) VALUES($1,$2,$3)', [ACTOR, operation, target]);
}

async function useCenter() {
  if (!config.SHAGMOOM_OWNER_EMAIL) throw fail('لم يُحدد حساب المالك SHAGMOOM_OWNER_EMAIL.', 409);
  if (!await claim(config.SHAGMOOM_OWNER_EMAIL, centerIsConnected())) throw fail('المتصفح الداخلي مستخدم الآن من حساب آخر.', 409);
}
async function centerStatus() {
  await useCenter();
  const r = await ask('center-login', { action: 'status' }, 'center-login-response', 40000);
  return { connected: Boolean(r?.connected), expiresAt: r?.connected ? Number(r.expiresAt) || null : null };
}
async function requireCenter() {
  if (!(await centerStatus()).connected) throw fail('المركز غير متصل. يلزم أن يسجّل المالك دخول المركز من راصد (المتصفح الداخلي) أولًا.', 409);
}

/** Only counters and state leave the server; never the fetched rows. */
function brief(r: any) {
  const j = r?.job && typeof r.job === 'object' ? { ...r, ...r.job } : r ?? {};
  const out: Record<string, unknown> = {};
  for (const k of ['status', 'phase', 'target', 'processed', 'remaining', 'uniqueLicences', 'failed', 'uniqueReports', 'detailTotal', 'detailCompleted', 'detailFailed', 'stored', 'startedAt', 'finishedAt'])
    if (['string', 'number', 'boolean'].includes(typeof j[k])) out[k] = j[k];
  if (!out.status && j.state) out.status = j.state;
  for (const k of ['percent', 'total', 'listed', 'errors']) if (typeof j[k] === 'number') out[k] = j[k];
  const c = j.classification;
  if (c) out.classification = { dependent: c.dependent ?? null, nonDependent: c.nonDependent ?? null, unclassified: c.unclassified ?? null };
  const error = r?.error || j.error || j.reason || j.lastError;
  if (error) out.error = String(error).slice(0, 300);
  return out;
}
async function jobStatus(feature: Feature) {
  const [type, extra] = JOBS[feature].status;
  const r = await ask(type, { ...extra, jobId: jobIds.get(feature) ?? '' }, undefined, 40000);
  if (r?.jobId) jobIds.set(feature, String(r.jobId));
  return r;
}

export async function shagmoomRoutes(app: FastifyInstance) {
  app.addHook('onRequest', async (request, reply) => { authenticate(request); reply.header('cache-control', 'no-store'); });

  app.get('/status', async () => {
    const center = await centerStatus().catch(e => ({ connected: false, error: String(e.message || e) }));
    return { ok: true, actor: ACTOR, center, features: Object.entries(JOBS).map(([id, j]) => ({ id, label: j.label })), saving: 'from_rasid_page', closure: 'disabled' };
  });

  app.get('/summary', async () => {
    await audit('summary');
    const { rows } = await pool.query(`SELECT count(*)::int total, count(*) FILTER (WHERE status='تحت الإجراء')::int under_procedure, count(*) FILTER (WHERE closure_request_status='مغلق أوليًا')::int initially_closed, count(*) FILTER (WHERE closure_request_status='مغلق')::int closed FROM developed_licenses.licenses WHERE dependency='تابع'`);
    return { ok: true, dependentLicenses: rows[0] };
  });

  app.post('/licenses/lookup', async request => {
    const { licenseNumber } = parse(z.object({ licenseNumber: z.string().trim().min(3).max(120) }).strict(), request.body);
    await audit('license.lookup', licenseNumber);
    const { rows } = await pool.query(`SELECT license_number,dependency,department,status AS internal_status,closure_request_status,contractor,processing_deadline,updated_at FROM developed_licenses.licenses WHERE license_number=$1 LIMIT 1`, [licenseNumber]);
    return { ok: true, license: rows[0] ?? null };
  });

  app.post('/reports/lookup', async request => {
    const { reportNumber } = parse(z.object({ reportNumber: z.string().trim().min(1).max(60) }).strict(), request.body);
    await audit('report.lookup', reportNumber);
    // Names and phone numbers of complainants stay out of the reply.
    const { rows } = await pool.query(`SELECT kind,report_number,data->>'statusName' AS status,data->>'street' AS street,coalesce(data->'manual'->>'dependency',data->>'dependency') AS dependency,coalesce(data->'manual'->>'department',data->>'department') AS department,data->>'createdAt' AS created_at,updated_at FROM developed_licenses.encroachment_records WHERE report_number=$1`, [reportNumber]);
    return { ok: true, reports: rows };
  });

  app.post('/fetch/:feature/start', async request => {
    const { feature } = parse(featureParam, request.params);
    await requireCenter();
    await audit('fetch.start', feature);
    const [type, extra, reply]: Job['start'] = JOBS[feature].start;
    const r = await ask(type, extra, reply, 80000);
    if (!r?.ok) throw fail(String(r?.error || 'تعذر بدء الجلب.'), 409);
    if (r.jobId) jobIds.set(feature, String(r.jobId)); else jobIds.delete(feature);
    return { ok: true, feature, label: JOBS[feature].label, started: true, ...brief(r) };
  });

  app.get('/fetch/:feature', async request => {
    const { feature } = parse(featureParam, request.params);
    await useCenter();
    return { ok: true, feature, label: JOBS[feature].label, ...brief(await jobStatus(feature)) };
  });

  app.post('/fetch/:feature/stop', async request => {
    const { feature } = parse(featureParam, request.params);
    const stop = (JOBS[feature] as Job).stop;
    if (!stop) throw fail('هذا الجلب لا يدعم الإيقاف.', 400);
    await useCenter(); await audit('fetch.stop', feature);
    const r = await ask(stop[0], { ...stop[1], jobId: jobIds.get(feature) ?? '' });
    return { ok: r?.ok !== false, feature, ...brief(r) };
  });
}
