import { timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { ask, centerIsConnected, claim, keepAlive, lastRestored, whyOffline } from '../collector/bridge.js';
import { config } from '../config.js';
import { decisionAccess, shagmoomClosureRoutes } from './shagmoom-closure.js';
import { shagmoomFileRoutes } from './shagmoom-files.js';
import { shagmoomQueueRoutes } from './shagmoom-queue.js';
import { shagmoomReferralRoutes } from './shagmoom-referral.js';
import { shagmoomLearningRoutes } from './shagmoom-learning.js';
import { shagmoomUpdateRoutes } from './shagmoom-update.js';
import { audit, describeSaved, digits, fail, parse, rasidRead, savedLicense, selfCheck } from './shagmoom-common.js';

// Gateway for Shagmoom, the MADAR agent. A fixed list of named operations: it cannot forward an
// arbitrary message to the Collector. Accept/return lives in shagmoom-closure.ts behind the owner's PIN.
// There is deliberately no save route for these fetches: the Collector's own save only fills its local store. Licences under
// processing are classified, saved and referred in shagmoom-referral.ts; the other fetches are saved from the Rasid page.
const ACTOR = 'shagmoom';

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


async function useCenter() {
  if (!config.SHAGMOOM_OWNER_EMAIL) throw fail('لم يُحدد حساب المالك SHAGMOOM_OWNER_EMAIL.', 409);
  if (!await claim(config.SHAGMOOM_OWNER_EMAIL, centerIsConnected())) throw fail('المتصفح الداخلي مستخدم الآن من حساب آخر.', 409);
}
async function centerStatus() {
  await useCenter();
  const read = () => ask('center-login', { action: 'status' }, 'center-login-response', 40000);
  let r = await read().catch(() => null);
  // A lost or crashed page is not a lost session: bring the page back before asking the owner to sign in again.
  if (!r?.connected && await keepAlive()) r = await read();
  if (!r) throw fail('المتصفح الداخلي ما رد الآن. حاول بعد دقيقة.', 409);
  return { connected: Boolean(r?.connected), expiresAt: r?.connected ? Number(r.expiresAt) || null : null };
}
async function requireCenter() {
  if (!(await centerStatus()).connected) throw fail(`المركز غير متصل. ${whyOffline() || 'ابدأ الدخول أولًا.'}`, 409);
  // The Center page still shows its login screen for a few seconds after a login, and fetches read that as "not signed in".
  const settle = Math.max(loggedInAt, lastRestored()) + 12000 - Date.now();
  if (settle > 0) await new Promise(r => setTimeout(r, settle));
}

// Login conversation. Every reply says what to do next (`step`, `next`) and carries a sentence to show the owner (`prompt`).
// Credentials are passed on to the Center once: never stored, audited, logged or echoed back.
let loggedInAt = 0, loginStarts: number[] = [];
const METHODS = [{ id: 'nafath', label: 'نفاذ', fields: ['nationalId'] }, { id: 'center', label: 'حساب المركز', fields: ['username', 'password'] }];
const ASK_METHOD = 'كيف تبي تدخل المركز؟ 1) نفاذ  2) اسم المستخدم وكلمة المرور';
const loginBody = z.object({
  method: z.enum(['nafath', 'center']).optional(), nationalId: z.string().max(30).optional(),
  username: z.string().max(30).optional(), password: z.string().max(200).optional(), restart: z.boolean().optional()
}).strict();
async function login(action: string, extra: Record<string, unknown> = {}) {
  if (!config.SHAGMOOM_OWNER_EMAIL) throw fail('لم يُحدد حساب المالك SHAGMOOM_OWNER_EMAIL.', 409);
  if (!await claim(config.SHAGMOOM_OWNER_EMAIL, true)) throw fail('المتصفح الداخلي مستخدم الآن من حساب آخر.', 409);
  const r = await ask('center-login', { action, ...extra }, 'center-login-response', 60000);
  if (r?.step === 'connected') loggedInAt = Date.now();
  return r;
}
const connected = (expiresAt: unknown, already = false) => ({ ok: true, step: 'connected', next: null, expiresAt: Number(expiresAt) || null, prompt: already ? 'المركز متصل من قبل.' : 'تم الدخول. المركز متصل الآن.' });
function loginFailed(r: any) {
  const raw = String(r?.error || ''), reason = !raw || /^HTTP|failed to fetch|cannot access/i.test(raw) ? 'تعذر الوصول إلى المركز. حاول بعد قليل.' : raw.slice(0, 200);
  const retryCode = r?.step === 'otp_error';
  return { ok: false, step: retryCode ? 'code_required' : r?.step === 'expired' ? 'expired' : 'failed', next: retryCode ? 'POST /login/code' : 'POST /login/start', prompt: retryCode ? `${reason.replace(/[.\s]+$/, "")}. أرسل الرمز مرة أخرى.` : reason };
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
  if (config.SHAGMOOM_API_KEY) app.addHook('onReady', async () => { void selfCheck(); });
  app.setErrorHandler((error: any, request, reply) => {
    const known = Number(error?.statusCode) >= 400 && Number(error?.statusCode) < 500;
    if (!known) request.log.error(error);
    const statusCode = known ? Number(error.statusCode) : 409;
    reply.code(statusCode).send({ statusCode, error: 'shagmoom', message: known ? error.message : 'عطل داخلي في بوابة راصد، وسُجل. حاول بعد قليل.' });
  });
  app.addHook('onRequest', async (request, reply) => { authenticate(request); reply.header('cache-control', 'no-store'); });

  app.get('/status', async () => {
    const center = await centerStatus().catch(e => ({ connected: false, error: String(e.message || e) }));
    return { ok: true, actor: ACTOR, center, features: Object.entries(JOBS).map(([id, j]) => ({ id, label: j.label })), saving: 'from_rasid_page', ...decisionAccess() };
  });

  await shagmoomClosureRoutes(app, requireCenter);
  shagmoomReferralRoutes(app, requireCenter, useCenter);
  shagmoomQueueRoutes(app);
  shagmoomFileRoutes(app);
  shagmoomUpdateRoutes(app, requireCenter);
  shagmoomLearningRoutes(app);

  app.get('/login', async () => {
    const now = await centerStatus();
    return now.connected ? connected(now.expiresAt, true) : { ok: true, step: 'choose_method', next: 'POST /login/start', methods: METHODS, prompt: [whyOffline(), ASK_METHOD].filter(Boolean).join('\n\n') };
  });

  app.post('/login/start', async request => {
    const body = parse(loginBody, request.body ?? {});
    if (!body.method) return { ok: true, step: 'choose_method', next: 'POST /login/start', methods: METHODS, prompt: ASK_METHOD };
    const id = digits((body.method === 'nafath' ? body.nationalId : body.username) ?? '');
    const need = (fields: string[], prompt: string) => ({ ok: true, step: 'input_required', next: 'POST /login/start', method: body.method, fields, prompt });
    if (body.method === 'nafath' && !/^\d{10}$/.test(id)) return need(['nationalId'], id ? 'رقم الهوية 10 أرقام. أرسله مرة أخرى.' : 'أرسل رقم الهوية.');
    if (body.method === 'center' && !/^\d{10}$/.test(id)) return need(['username', 'password'], id ? 'اسم المستخدم هو رقم الهوية (10 أرقام). أرسله مرة أخرى.' : 'أرسل اسم المستخدم (رقم الهوية) ثم كلمة المرور.');
    if (body.method === 'center' && !body.password) return need(['password'], 'أرسل كلمة المرور.');
    if (!body.restart) { const now = await centerStatus(); if (now.connected) return connected(now.expiresAt, true); }
    // Repeated wrong passwords can lock the owner's Center account.
    const at = Date.now(); loginStarts = loginStarts.filter(t => at - t < 10 * 60 * 1000);
    if (loginStarts.length >= 5) throw fail('محاولات دخول كثيرة. انتظر 10 دقائق.', 429);
    await audit('center.login.start', body.method); loginStarts.push(at);
    if (body.method === 'nafath') {
      const r = await login('nafath-start', { id });
      if (r?.step !== 'nafath_sent') return loginFailed(r);
      return { ok: true, step: 'approve_in_nafath', next: 'POST /login/nafath/check', number: String(r.random), expiresInMs: r.expiresInMs, pollEveryMs: 5000, prompt: `افتح تطبيق نفاذ واختر الرقم ${r.random}` };
    }
    const r = await login('password-start', { username: id, password: body.password });
    if (r?.step !== 'otp_sent') return loginFailed(r);
    return { ok: true, step: 'code_required', next: 'POST /login/code', expiresInMs: r.expiresInMs, prompt: 'وصلك رمز من المركز برسالة نصية. أرسل الأرقام الأربعة.' };
  });

  app.post('/login/code', async request => {
    const code = digits(parse(z.object({ code: z.string().max(20) }).strict(), request.body).code);
    if (!/^\d{4}$/.test(code)) return { ok: false, step: 'code_required', next: 'POST /login/code', prompt: 'الرمز 4 أرقام. أرسله مرة أخرى.' };
    await audit('center.login.code');
    const r = await login('otp-verify', { otp: code });
    return r?.step === 'connected' ? connected(r.expiresAt) : loginFailed(r);
  });

  app.post('/login/nafath/check', async () => {
    const r = await login('nafath-check');
    if (r?.step === 'connected') { await audit('center.login.nafath.connected'); return connected(r.expiresAt); }
    if (r?.step === 'pending') return { ok: true, step: 'approve_in_nafath', next: 'POST /login/nafath/check', remainingMs: r.remainingMs, pollEveryMs: 5000, prompt: null };
    return loginFailed(r);
  });

  app.post('/login/cancel', async () => { await audit('center.login.cancel'); await login('cancel'); return { ok: true, step: 'cancelled', next: null, prompt: 'أُلغي الدخول.' }; });

  app.get('/summary', async () => {
    await audit('summary');
    const r = await rasidRead('/developed-licenses/summary');
    return { ok: true, dependentLicenses: { total: r.total, under_procedure: r.pending, initially_closed: r.initially_closed, closed: r.closed } };
  });

  app.post('/licenses/lookup', async request => {
    const { licenseNumber } = parse(z.object({ licenseNumber: z.string().trim().min(3).max(120) }).strict(), request.body);
    await audit('license.lookup', licenseNumber);
    const row = await savedLicense(licenseNumber);
    return { ok: true, license: row, text: row ? describeSaved(row) : null };
  });

  app.post('/reports/lookup', async request => {
    const { reportNumber } = parse(z.object({ reportNumber: z.string().trim().min(1).max(60) }).strict(), request.body);
    await audit('report.lookup', reportNumber);
    // Names and phone numbers of complainants stay out of the reply.
    const reports: unknown[] = [];
    for (let offset = 0; ; offset += 5000) {
      const { records } = await rasidRead(`/encroachments?limit=5000&offset=${offset}`);
      for (const r of records) if (String(r.reportNumber ?? '') === reportNumber) reports.push({ kind: r.__kind, report_number: reportNumber, status: r.statusName ?? null, street: r.street ?? null, dependency: r.manual?.dependency ?? r.dependency ?? null, department: r.manual?.department ?? r.department ?? null, created_at: r.createdAt ?? null, updated_at: r.__updatedAt ?? null });
      if (records.length < 5000) return { ok: true, reports };
    }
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
