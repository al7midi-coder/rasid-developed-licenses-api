import { randomUUID, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ask } from '../collector/bridge.js';
import { config } from '../config.js';
import { audit, canSaveToRasid, describeSaved, digits, fail, lookup, parse, rasid, savedLicense, store } from './shagmoom-common.js';
import { observe, saveDecision } from './shagmoom-sync.js';

// Review a closure request, decide on it (the owner's PIN opens decisions for 8 hours, then each one needs a yes), and keep every decision as a lesson.
// The Collector's own executor does the work in the Center: it re-reads the request before deciding,
// submits once, and re-reads after. Nothing here ever submits a second time on its own.
const ACTOR = 'شغموم (بأمر المالك)';
const SUPERVISOR = /تحت\s*معالج[ةه]\s*الجه[ةه]\s*(?:المشرف[ةه]|ال[إا]شراف[يی][ةه])/u;
const OWNER = /تحت\s*معالج[ةه]\s*الجه[ةه]\s*المالك[ةه]/u;
/** Who has to decide now. The owner's acceptance passes the request on to the Center; the supervising body's closes the licence. */
const stageOf = (status: string) => SUPERVISOR.test(status) ? 'supervisor' as const : OWNER.test(status) ? 'owner' as const : null;
const RATINGS = z.array(z.number().int().min(1).max(5)).length(3);
const KINDS = { after: 'بعد الإغلاق', before: 'قبل العمل', lab: 'تقرير المختبر', contractor: 'مرفق المقاول', consultant: 'مرفق الاستشاري', reason: 'سبب الحفر', unblock: 'رفع الحظر' } as const;
const FIELDS = ['اسم المقاول', 'اسم الاستشاري', 'اسم المشروع', 'اسم الجهة المشرفة', 'اسم الشارع', 'الحي', 'نوع الحفر', 'نوع الخدمة', 'طول الرخصة', 'عرض المسار', 'عمق المسار', 'تاريخ إصدار الرخصة', 'تاريخ نهاية الرخصة', 'المختبر'];
// Refusals the Collector gives before anything is sent. Every other error may have come after the submission.
const NOT_SENT = new Set(['UNSUPPORTED_DECISION', 'INVALID_LICENSE_NUMBER', 'REJECTION_REASON_REQUIRED', 'INVALID_ATTACHMENT', 'INVALID_CLOSURE_REQUEST_ID', 'CENTER_STATE_CHANGED', 'OWNER_REJECT_CONTRACT_MISSING', 'OWNER_ATTACHMENT_UNSUPPORTED', 'OWNER_RATINGS_REQUIRED', 'ATTACHMENT_UPLOAD_FAILED']);
const DECISIONS = { accept: 'مقبول', return: 'مرفوض' } as const;
const LATER = 'راصد ما رد الآن. أعيد حفظ الحالة فيه بالخلفية تلقائيًا، وما يحتاج منك شيء.';
/** The Center has it, Rasid did not take it yet: the background keeps trying. */
const later = (d: { licenseNumber: string; status: string; reason: string; flowId: string }) => { void observe([{ number: d.licenseNumber, closure: d.status, reason: d.reason, flowId: d.flowId }], 5000); return LATER; };
type Decision = keyof typeof DECISIONS;

const licenseNo = z.string().max(30).transform(digits).pipe(z.string().regex(/^\d{3,15}$/));
const codes = z.array(z.string().regex(/^[0-9A-Za-z]{5,24}$/)).max(20).default([]);
const sameNo = (a: unknown, b: string) => digits(String(a ?? '')).replace(/^0+/, '') === b.replace(/^0+/, '');

/** Live status and files, read from the Center now. Never from Rasid's saved copy. */
async function readLive(licenseNumber: string) {
  const row = (await lookup([licenseNumber])).find(x => sameNo(x?.licenseNumber, licenseNumber));
  if (!row?.found) throw fail(row?.verifiedMissing ? `لا يوجد طلب إغلاق للرخصة ${licenseNumber} في المركز.` : `لم أجد طلب إغلاق للرخصة ${licenseNumber} في المركز. تأكد من الرقم أو أعد المحاولة.`, 404);
  const flowId = String(row.closureOrderNumber || row.details?.['رقم أمر الإغلاق'] || '').replace(/\D/g, '');
  if (!flowId) throw fail(`الرخصة ${licenseNumber} ليس لها طلب إغلاق حاليًا.`, 404);
  const view = await readFlow(flowId);
  if (!sameNo(view.licenseNumber, licenseNumber)) throw fail('طلب الإغلاق الذي أعاده المركز لا يخص هذه الرخصة. لم يُنفذ شيء.', 409);
  void observe([{ number: licenseNumber, closure: view.status, reason: view.previousReturnReason, flowId }]);
  return view;
}
async function readFlow(flowId: string) {
  const v = await ask('collector.job.licenseView', { flowId }, undefined, 90000);
  if (!v?.ok) throw fail('تعذر قراءة طلب الإغلاق من المركز.', 409);
  const files = (Object.keys(KINDS) as (keyof typeof KINDS)[]).flatMap(kind => (v.attachments?.[kind] || []).map((f: any) => ({ code: String(f.code), kind, kindLabel: KINDS[kind], name: String(f.desc || f.name || '') })));
  for (const f of files) known.add(f.code);
  const details = Object.fromEntries(FIELDS.filter(k => v.fields?.[k]).map(k => [k, v.fields[k]]));
  return { licenseNumber: String(v.licenseNumber || ''), flowId, status: String(v.closureStatus || ''), previousReturnReason: String(v.returnReason || v.rejectionReason || ''), history: (v.changeLog || []).slice(-20).map((c: any) => ({ date: c.date, organization: c.org, action: c.action, status: c.status })), details, files };
}
// Only files seen in a review can be downloaded, so the route is not an open door to the Center's file store.
const known = new Set<string>();
type Live = Awaited<ReturnType<typeof readFlow>>;
type Opinion = { recommendation: Decision; finding: string; confidence?: number };
// The latest review of each licence, and what the agent told the owner about it before the owner decided.
const reviews = new Map<string, { at: number; view: Live; opinion?: Opinion; imageCodes: string[] }>();
const keyOf = (n: string) => n.replace(/^0+/, '');
/** The photos to send the owner, numbered as they appear in the request. Refuses a photo of another licence. */
function photos(view: Live, wanted: string[], finding = '') {
  return wanted.map(code => {
    const f = view.files.find(x => x.code === code);
    if (!f) throw fail('إحدى الصور لا تخص هذه الرخصة. راجعها من جديد.', 400);
    const label = `${f.kindLabel} - ${view.files.filter(x => x.kind === f.kind).indexOf(f) + 1}`;
    return { code, download: `GET /files/${code}`, caption: `الرخصة ${view.licenseNumber} (${label})${finding ? `: ${finding}` : ''}` };
  });
}

type Pending = { stage?: 'owner' | 'supervisor' | null; id: string; licenseNumber: string; flowId: string; decision: Decision; reason: string; note: string; imageCodes: string[]; opinion?: Opinion; images: ReturnType<typeof photos>; status: string; at: number; ratings?: number[]; state: 'awaiting_confirm' | 'executing' | 'done' | 'failed' | 'unknown' | 'cancelled'; prompt: string; warning?: string; batch?: string[] };
const decisions = new Map<string, Pending>();
// Kept in memory only, so a restart locks again. Fixed length: using it does not extend it.
let unlockedUntil = 0;
const UNLOCK_MS = 8 * 60 * 60 * 1000;
const unlocked = () => Date.now() < unlockedUntil;
export const decisionAccess = () => !config.SHAGMOOM_DECISION_PIN ? { decisions: 'disabled', unlockedUntil: null } : unlocked() ? { decisions: 'open', unlockedUntil } : { decisions: 'pin_required', unlockedUntil: null };
let busy = false, wrongPins: number[] = [];
const PENDING_MS = 10 * 60 * 1000, LOCK_MS = 60 * 60 * 1000;
const show = (d: Pending) => ({ ok: !['failed', 'unknown'].includes(d.state), decisionId: d.id, licenseNumber: d.licenseNumber, decision: d.decision, reason: d.reason || null, state: d.state, stage: d.stage ?? null, centerStatus: d.status, prompt: d.prompt, images: d.state === 'awaiting_confirm' ? d.images : [], warning: d.warning ?? null });

function checkPin(pin: string) {
  const now = Date.now(); wrongPins = wrongPins.filter(t => now - t < LOCK_MS);
  if (wrongPins.length >= 5) throw fail('أُقفل التأكيد ساعة بسبب تكرار رمز خاطئ.', 429);
  const given = Buffer.from(pin), want = Buffer.from(config.SHAGMOOM_DECISION_PIN!);
  if (given.length === want.length && timingSafeEqual(given, want)) { wrongPins = []; unlockedUntil = now + UNLOCK_MS; return; }
  wrongPins.push(now);
  throw fail(`الرمز السري غير صحيح. باقي ${5 - wrongPins.length} محاولات.`, 403);
}

async function saveLesson(l: { source: string; licenseNumber: string; flowId?: string; decision?: string | null; reason?: string; note?: string; imageCodes?: string[]; opinion?: Pending['opinion'] }) {
  const { opinion: o, ...rest } = l;
  return (await store('save', { ...rest, recommendation: o?.recommendation, finding: o?.finding, confidence: o?.confidence })).id as string | null;
}

export async function shagmoomClosureRoutes(app: FastifyInstance, requireCenter: () => Promise<void>) {
  /** Same endpoint the Rasid page uses after a decision: updates Rasid's database, its history and the Collector sheets. */
  async function saveToRasid(d: Pending, decision: string, centerStatus: string, centerReason: string) {
    const saved = await savedLicense(d.licenseNumber);
    if (!saved) return 'الرخصة غير محفوظة ضمن الرخص التابعة في راصد، فلم تُحدَّث حالتها هناك.';
    for (let i = 0; i < 3; i++) {
      const r = await rasid(`/developed-licenses/exports/closure-decision-synced/${saved.id}`, { decision, rejectionReason: decision === 'مرفوض' ? d.reason || centerReason || 'سبب الإعادة حسب المركز' : undefined, actor: ACTOR, centerApplied: true, centerStatus, centerReason, source: 'shagmoom' }, { timeoutMs: 95000 });
      if (r.status === 200) return r.data?.sheetSync?.ok === false ? 'تحدّثت قاعدة راصد، وتعذر تحديث شيت الجامع.' : undefined;
      if (i < 2) await new Promise(x => setTimeout(x, 2000 * (i + 1)));
    }
    return later(d);
  }

  /** The owner's acceptance is not a final decision, so it is saved the way the Rasid page saves it: status only, no closure event. */
  async function saveForwarded(d: Pending, supervisor: boolean) {
    const saved = await savedLicense(d.licenseNumber);
    if (!saved) return 'الرخصة غير محفوظة ضمن الرخص التابعة في راصد، فلم تُحدَّث حالتها هناك.';
    const internalStatus = supervisor ? 'تحت الإجراء' : 'تحت معالجة جهة أخرى', closureRequestStatus = supervisor ? d.status : 'تحت معالجة المركز', licenseNumber = String(saved.license_number);
    const rows = [{ licenseNumber, dependency: 'تابع', department: saved.department || undefined, internalStatus, closureRequestStatus, rawData: { 'رقم الرخصة': licenseNumber, 'حالة طلب الإغلاق': closureRequestStatus, 'الحالة': internalStatus } }];
    for (let i = 0; i < 3; i++) {
      const r = await rasid('/developed-licenses/google-sheet/commit', { rows }, { timeoutMs: 95000 });
      if (r.status !== 200) console.log(JSON.stringify({ sync: 'forward refused', status: r.status, message: String(r.data?.message ?? '').slice(0, 200) }));
      // Rasid stores before it waits for the sheet, so a cut-off answer may still have been saved.
      if (r.status !== 200 && (await savedLicense(licenseNumber).catch(() => null))?.closure_request_status !== closureRequestStatus) { await new Promise(x => setTimeout(x, 2000 * (i + 1))); continue; }
      return r.status !== 200 || r.data?.sheetSynced === false ? 'تحدّثت قاعدة راصد، وتعذر تحديث شيت الجامع.' : undefined;
    }
    return later(d);
  }

  async function execute(d: Pending) {
    try {
      const wanted = DECISIONS[d.decision];
      const r = await ask('closure-action-start', { licenseNumber: d.licenseNumber, permitClosureRequestId: d.flowId, decision: wanted, rejectionReason: d.decision === 'return' ? d.reason : '', attachments: [], ratings: (d.ratings ?? []).map((rate, i) => ({ permitRateId: i + 1, rate })) }, 'closure-action-ack', 180000);
      d.status = String(r?.centerStatus || r?.currentStatus || d.status);
      const actual = String(r?.centerDecision || '');
      if (r?.ok && r.intermediate) {
        // Already with the Center before we sent anything: report it, and never call a return done.
        if (r.alreadyApplied) { d.state = 'failed'; d.prompt = `الرخصة ${d.licenseNumber} حالتها الآن «${d.status}». لم أنفذ قرارًا جديدًا.`; return; }
        d.state = 'done'; d.prompt = `تم قبول طلب الرخصة ${d.licenseNumber} من الجهة المالكة وإحالته. حالته الآن «${d.status}»، ولم تُغلق الرخصة بعد.`;
        d.warning = await saveDecision(d.licenseNumber, () => saveForwarded(d, SUPERVISOR.test(d.status))).catch(() => later(d));
        return;
      }
      if (!r?.ok || !['مقبول', 'مرفوض'].includes(actual)) {
        // Sent but not proven is not a failure: saying "failed" would invite a second submission.
        const refused = NOT_SENT.has(String(r?.code)) || (Number(r?.httpStatus) >= 400 && Number(r?.httpStatus) < 500);
        d.state = refused ? 'failed' : 'unknown';
        if (!refused) d.status = (await readFlow(d.flowId).catch(() => null))?.status || d.status;
        d.prompt = d.state === 'unknown' ? `لم أتأكد من نتيجة القرار. الحالة الآن «${d.status}». راجع الرخصة ${d.licenseNumber} قبل أي محاولة ثانية.` : `لم يُنفذ القرار على الرخصة ${d.licenseNumber}: ${String(r?.error || 'سبب غير معروف').slice(0, 250)}`;
        return;
      }
      d.state = 'done';
      const changedByOthers = Boolean(r.reconciled);
      d.prompt = changedByOthers ? `الرخصة ${d.licenseNumber} كان عليها قرار في المركز من قبل: «${d.status}». لم أنفذ قرارًا جديدًا.`
        : d.decision === 'accept' ? `تم قبول طلب إغلاق الرخصة ${d.licenseNumber}.` : `تمت إعادة طلب إغلاق الرخصة ${d.licenseNumber}. السبب: ${d.reason}`;
      d.warning = await saveDecision(d.licenseNumber, () => saveToRasid(d, actual, d.status, String(r.centerReason || ''))).catch(() => later(d));
      if (!changedByOthers) await saveLesson({ source: 'decision', licenseNumber: d.licenseNumber, flowId: d.flowId, decision: d.decision, reason: d.reason, note: d.note, imageCodes: d.imageCodes, opinion: d.opinion }).catch(() => { d.warning = [d.warning, 'لم يُحفظ القرار في سجل التعلم.'].filter(Boolean).join(' '); });
    } catch {
      d.state = 'unknown'; d.prompt = `انقطع الاتصال أثناء التنفيذ ولم أتأكد من النتيجة. راجع الرخصة ${d.licenseNumber} قبل أي محاولة ثانية.`;
    } finally {
      if (d.state !== 'done') void observe([{ number: d.licenseNumber, closure: d.status, flowId: d.flowId }]);
      await audit(`closure.${d.state}`, `${d.licenseNumber}:${d.decision}`).catch(() => {});
    }
  }

  /** The same decision on several licences, one after another. Each one is read from the Center again first. */
  async function executeBatch(all: Pending) {
    const done: string[] = [], forwarded: string[] = [], other: string[] = [], warnings: string[] = [], numbers = all.batch!;
    let stopped = '';
    for (const [i, licenseNumber] of numbers.entries()) {
      all.prompt = `نفذت ${done.length + forwarded.length} من ${numbers.length}…`;
      try {
        await requireCenter();
        const v = await readLive(licenseNumber);
        const stage = stageOf(v.status);
        if (stage === 'owner' && all.decision === 'accept' && !all.ratings) { other.push(`${licenseNumber}: تحت معالجة الجهة المالكة، وقبولها يحتاج تقييم المقاول. أرسل «اقبل ${licenseNumber}»`); continue; }
        if (!stage) { other.push(`${licenseNumber}: حالتها «${v.status || 'غير محددة'}»، فلم أنفذ عليها شيئًا`); continue; }
        const told = reviews.get(keyOf(licenseNumber)), seen = told?.view.flowId === v.flowId ? told : undefined;
        const d: Pending = { ...all, id: randomUUID(), batch: undefined, stage, licenseNumber, flowId: v.flowId, status: v.status, imageCodes: seen?.imageCodes ?? [], opinion: seen?.opinion, state: 'executing' };
        await execute(d);
        if (d.state === 'done' && !/قرار في المركز من قبل/.test(d.prompt)) (stage === 'owner' && all.decision === 'accept' ? forwarded : done).push(licenseNumber); else other.push(d.prompt);
        if (d.warning) warnings.push(`${licenseNumber}: ${d.warning}`);
        // An unknown result means the connection cannot be trusted: going on could repeat it for the rest.
        if (d.state === 'unknown') { stopped = numbers.slice(i + 1).join('، '); break; }
      } catch (e: any) {
        if (e?.statusCode === 404) { other.push(`${licenseNumber}: ${e.message}`); continue; }
        other.push(`${licenseNumber}: لم أصل للمركز، فلم أنفذ عليها شيئًا`); stopped = numbers.slice(i + 1).join('، '); break;
      }
    }
    all.state = done.length + forwarded.length || !stopped ? 'done' : 'failed';
    all.prompt = [done.length || !forwarded.length ? `${all.decision === 'accept' ? 'تم قبول وإغلاق' : 'تمت إعادة'} (${done.length}) من (${numbers.length}) رخصة.` : '', done.join('، '), forwarded.length ? `تم قبول وإحالة (${forwarded.length}) من (${numbers.length}) رخصة إلى المركز، ولم تُغلق بعد.\n${forwarded.join('، ')}` : '', ...other.map(x => '• ' + x), stopped ? `توقفت احتياطًا، ولم أبدأ في: ${stopped}` : ''].filter(Boolean).join('\n');
    if (warnings.length) all.warning = warnings.slice(0, 10).join('\n');
    await audit('closure.batch', `${all.decision} ${done.length + forwarded.length}/${numbers.length}`);
  }

  app.post('/review', async request => {
    const { licenseNumber } = parse(z.object({ licenseNumber: licenseNo }).strict(), request.body);
    await requireCenter(); await audit('closure.review', licenseNumber);
    const v = await readLive(licenseNumber).catch(async e => {
      // Nothing usable from the Center: say so, then give Rasid's last saved copy with its date.
      const saved = await savedLicense(licenseNumber).catch(() => undefined);
      const extra = saved ? describeSaved(saved) : saved === null ? 'وليست محفوظة ضمن الرخص التابعة في راصد.' : 'وتعذرت قراءة بيانات راصد أيضًا.';
      throw fail(`${String(e.message || e).replace(saved ? ' تأكد من الرقم أو أعد المحاولة.' : /^$/, '')}\n\n${extra}`, 404);
    });
    for (const [k, x] of reviews) if (Date.now() - x.at > 24 * 60 * 60 * 1000) reviews.delete(k);
    reviews.set(keyOf(licenseNumber), { at: Date.now(), view: v, imageCodes: [] });
    return { ok: true, ...v, stage: stageOf(v.status), canDecide: Boolean(stageOf(v.status)), ...decisionAccess() };
  });

  // The agent's view goes to the owner here, before the decision, so accuracy is measured honestly.
  // A defect is never reported without the photo that shows it.
  app.post('/opinion', async request => {
    const b = parse(z.object({ licenseNumber: licenseNo, recommendation: z.enum(['accept', 'return']), finding: z.string().trim().max(500).default(''), confidence: z.number().min(0).max(1).optional(), imageCodes: codes }).strict(), request.body);
    const x = reviews.get(keyOf(b.licenseNumber));
    if (!x) throw fail('راجع الرخصة أولًا.', 409);
    if (b.recommendation === 'return' && (b.finding.length < 3 || !b.imageCodes.length)) throw fail('اذكر الملاحظة وأرفق الصورة التي تظهر فيها.', 400);
    const images = photos(x.view, b.imageCodes, b.finding);
    await audit('closure.opinion', `${b.licenseNumber}:${b.recommendation}`);
    x.opinion = { recommendation: b.recommendation, finding: b.finding, confidence: b.confidence }; x.imageCodes = b.imageCodes;
    const sure = b.confidence === undefined ? '' : ` (ثقتي ${Math.round(b.confidence * 100)}%)`;
    return { ok: true, images, prompt: b.recommendation === 'return' ? `لاحظت في الرخصة ${b.licenseNumber}: ${b.finding}${sure}.\nرأيي: إعادة الطلب. وش قرارك؟ قبول أو إعادة؟` : `راجعت صور الرخصة ${b.licenseNumber} ولم ألاحظ عيبًا${sure}.\nرأيي: القبول. وش قرارك؟ قبول أو إعادة؟` };
  });

  app.get('/files/:code', async (request, reply) => {
    const { code } = parse(z.object({ code: z.string().regex(/^[0-9A-Za-z]{5,24}$/) }), request.params);
    if (!known.has(code)) {
      if (!(await store('hasImage', { code })).found) throw fail('راجع الرخصة أولًا ثم اطلب مرفقاتها.', 404);
    }
    await requireCenter();
    const f = await ask('collector.job.licenseFile', { code }, undefined, 90000);
    if (!f?.ok) throw fail(f?.error === 'FILE_TOO_LARGE' ? 'المرفق أكبر من الحد المسموح.' : 'تعذر تنزيل المرفق من المركز.', 409);
    const mime = /^(image\/(jpeg|png|webp|gif)|application\/pdf)$/.test(String(f.mime)) ? String(f.mime) : 'application/octet-stream';
    return reply.header('x-content-type-options', 'nosniff').type(mime).send(Buffer.from(String(f.base64), 'base64'));
  });

  app.post('/unlock', async request => {
    const { pin } = parse(z.object({ pin: z.string().max(40).transform(digits) }).strict(), request.body);
    if (!config.SHAGMOOM_DECISION_PIN) throw fail('القبول والإعادة مقفلة. يلزم أن يضع المالك SHAGMOOM_DECISION_PIN في إعدادات الخادم.', 403);
    checkPin(pin); await audit('closure.unlock');
    return { ok: true, ...decisionAccess(), prompt: 'تم. القبول والإعادة مفتوحة 8 ساعات.' };
  });
  app.post('/lock', async () => { unlockedUntil = 0; await audit('closure.lock'); return { ok: true, ...decisionAccess(), prompt: 'أُقفل القبول والإعادة.' }; });

  app.post('/decision/prepare', async request => {
    const b = parse(z.object({
      licenseNumber: licenseNo, decision: z.enum(['accept', 'return']), reason: z.string().trim().max(500).default(''), note: z.string().trim().max(1000).default(''), imageCodes: codes, ratings: RATINGS.optional()
    }).strict(), request.body);
    if (!config.SHAGMOOM_DECISION_PIN) throw fail('القبول والإعادة مقفلة. يلزم أن يضع المالك SHAGMOOM_DECISION_PIN في إعدادات الخادم.', 403);
    if (b.decision === 'return' && b.reason.length < 3) return { ok: true, state: 'input_required', fields: ['reason'], prompt: 'وش سبب الإعادة؟ سيظهر للمقاول.' };
    await requireCenter();
    const v = await readLive(b.licenseNumber);
    const stage = stageOf(v.status), forward = stage === 'owner' && b.decision === 'accept', ratings = forward ? b.ratings : undefined;
    if (!stage) return { ok: false, state: 'not_allowed', centerStatus: v.status, prompt: `حالة الرخصة ${b.licenseNumber} «${v.status || 'غير محددة'}»، وليست تحت معالجة الجهة المالكة أو المشرفة. لم يُنفذ شيء.` };
    if (forward && !ratings) return { ok: true, state: 'input_required', fields: ['ratings'], prompt: `الرخصة ${b.licenseNumber} تحت معالجة الجهة المالكة، والمركز يطلب تقييم المقاول لقبولها.\nأرسل ثلاثة أرقام من 1 إلى 5 بترتيب معايير المركز، مثل: 5 4 5` };
    const seen = reviews.get(keyOf(b.licenseNumber)), told = seen?.view.flowId === v.flowId ? seen : undefined;
    const imageCodes = b.imageCodes.length ? b.imageCodes : told?.imageCodes ?? [];
    const images = photos(v, imageCodes, b.decision === 'return' ? b.reason : '');
    await audit('closure.prepare', `${b.licenseNumber}:${b.decision}`);
    for (const [id, d] of decisions) if (d.state === 'awaiting_confirm' ? d.licenseNumber === b.licenseNumber || Date.now() - d.at > PENDING_MS : Date.now() - d.at > 24 * LOCK_MS) decisions.delete(id);
    const place = [v.details['اسم المقاول'], v.details['اسم الشارع']].filter(Boolean).join('، ');
    const savable = await canSaveToRasid();
    const d: Pending = { id: randomUUID(), ...b, stage, ratings, imageCodes, images, opinion: told?.opinion, flowId: v.flowId, status: v.status, at: Date.now(), state: 'awaiting_confirm', prompt: `الرخصة ${b.licenseNumber}${place ? ` (${place})` : ''}\nالقرار: ${forward ? `قبول الجهة المالكة وإحالة الطلب إلى المركز (لا يغلق الرخصة)\nتقييم المقاول: ${ratings!.join('، ')}` : b.decision === 'accept' ? 'قبول وإغلاق' : 'إعادة للمقاول'}${b.reason && b.decision === 'return' ? `\nالسبب: ${b.reason}` : ''}\n${unlocked() ? 'أنفذ؟ (نعم / لا)' : 'للتنفيذ أرسل رمزك السري. يبقى مفتوحًا 8 ساعات.'} لا يمكن التراجع بعد التنفيذ.${savable ? '' : '\nتنبيه: القرار ينفذ في المركز فقط، وحالته في راصد لن تتحدث تلقائيًا.'}` };
    decisions.set(d.id, d);
    return { ...show(d), pinRequired: !unlocked(), expiresInMs: PENDING_MS };
  });

  app.post('/decision/prepare-batch', async request => {
    const b = parse(z.object({ licenseNumbers: z.array(licenseNo).min(1).max(100), decision: z.enum(['accept', 'return']), reason: z.string().trim().max(500).default(''), ratings: RATINGS.optional() }).strict(), request.body);
    if (!config.SHAGMOOM_DECISION_PIN) throw fail('القبول والإعادة مقفلة. يلزم أن يضع المالك SHAGMOOM_DECISION_PIN في إعدادات الخادم.', 403);
    if (b.decision === 'return' && b.reason.length < 3) return { ok: true, state: 'input_required', fields: ['reason'], prompt: 'وش سبب الإعادة؟ سيظهر للمقاول في كل هذه الرخص.' };
    await requireCenter(); const numbers = [...new Map(b.licenseNumbers.map(n => [keyOf(n), n])).values()], unseen = numbers.filter(n => !reviews.has(keyOf(n)));
    await audit('closure.prepare', `${numbers.length} licences:${b.decision}`);
    for (const [id, d] of decisions) if (d.state === 'awaiting_confirm') decisions.delete(id);
    const savable = await canSaveToRasid();
    const d: Pending = { id: randomUUID(), licenseNumber: '', batch: numbers, ratings: b.decision === 'accept' ? b.ratings : undefined, decision: b.decision, reason: b.reason, note: '', flowId: '', imageCodes: [], images: [], status: '', at: Date.now(), state: 'awaiting_confirm', prompt: [`${b.decision === 'accept' ? 'قبول وإغلاق' : 'إعادة للمقاول'}: (${numbers.length}) رخصة`, numbers.join('، '), b.decision === 'return' ? `السبب: ${b.reason}` : b.ratings ? `اللي تحت معالجة الجهة المالكة تُحال إلى المركز ولا تُغلق، بتقييم المقاول نفسه لكل منها: ${b.ratings.join('، ')}` : '',
      unseen.length && b.decision === 'accept' ? `تنبيه: لم نراجع صور (${unseen.length}) منها.` : '', savable ? '' : 'تنبيه: القرار ينفذ في المركز فقط، وحالته في راصد لن تتحدث تلقائيًا.', `${unlocked() ? 'أنفذ؟ (نعم / لا)' : 'للتنفيذ أرسل رمزك السري. يبقى مفتوحًا 8 ساعات.'} لا يمكن التراجع بعد التنفيذ.`].filter(Boolean).join('\n') };
    decisions.set(d.id, d);
    return { ...show(d), pinRequired: !unlocked(), expiresInMs: PENDING_MS };
  });

  app.post('/decision/confirm', async request => {
    const b = parse(z.object({ decisionId: z.string().uuid(), pin: z.string().max(40).transform(digits).optional() }).strict(), request.body);
    if (!config.SHAGMOOM_DECISION_PIN) throw fail('القبول والإعادة مقفلة.', 403);
    const d = decisions.get(b.decisionId);
    if (!d) throw fail('انتهى هذا الطلب. ابدأ من جديد.', 404);
    if (d.state !== 'awaiting_confirm') return show(d); // a repeated confirm reports, never re-executes
    if (Date.now() - d.at > PENDING_MS) { decisions.delete(d.id); throw fail('انتهت مهلة التأكيد. ابدأ من جديد.', 409); }
    if (b.pin !== undefined) checkPin(b.pin);
    else if (!unlocked()) return { ...show(d), ok: false, pinRequired: true, prompt: 'أرسل رمزك السري. يبقى مفتوحًا 8 ساعات.' };
    if (busy) throw fail('قرار سابق ما زال ينفذ. انتظر لحظات ثم أعد التأكيد.', 409);
    busy = true; d.state = 'executing'; d.prompt = d.batch ? `جارٍ التنفيذ على ${d.batch.length} رخصة، واحدة واحدة…` : `جارٍ التنفيذ على الرخصة ${d.licenseNumber}…`; // set before any await, so two confirms cannot both run
    try { await requireCenter(); await audit('closure.confirm', `${d.batch ? d.batch.length + ' licences' : d.licenseNumber}:${d.decision}`); }
    catch (e) { busy = false; d.state = 'awaiting_confirm'; throw e; }
    void (d.batch ? executeBatch(d) : execute(d)).catch(() => { if (d.state === 'executing') { d.state = 'unknown'; d.prompt = 'توقف التنفيذ قبل أن يكتمل. راجع الرخص في المركز قبل أي إعادة.'; } }).finally(() => { busy = false; });
    return show(d);
  });

  app.get('/decision/:id', async request => {
    const d = decisions.get(parse(z.object({ id: z.string().uuid() }), request.params).id);
    if (!d) throw fail('لا يوجد قرار بهذا الرقم.', 404);
    return show(d);
  });
  app.post('/decision/:id/cancel', async request => {
    const d = decisions.get(parse(z.object({ id: z.string().uuid() }), request.params).id);
    if (!d) throw fail('لا يوجد قرار بهذا الرقم.', 404);
    if (d.state === 'awaiting_confirm') { d.state = 'cancelled'; d.prompt = 'أُلغي القرار ولم يُنفذ شيء.'; }
    return show(d);
  });

  app.post('/lessons', async request => {
    const b = parse(z.object({ licenseNumber: licenseNo, note: z.string().trim().min(3).max(1000), decision: z.enum(['accept', 'return']).optional(), imageCodes: codes }).strict(), request.body);
    await audit('lesson.add', b.licenseNumber);
    return { ok: true, id: await saveLesson({ source: 'note', ...b }) };
  });

  app.get('/lessons', async request => {
    const q = parse(z.object({ decision: z.enum(['accept', 'return']).optional(), source: z.enum(['decision', 'note', 'history']).optional(), search: z.string().max(100).optional(), limit: z.coerce.number().int().min(1).max(200).default(50), offset: z.coerce.number().int().min(0).default(0) }), request.query);
    // No examples yet, or none reachable, must not stop a photo review.
    return store('list', q).catch(() => ({ ok: true, available: false, lessons: [] }));
  });

  app.get('/lessons/accuracy', async () => store('accuracy'));

  // Past returns by the supervising body, with their written reasons. Read-only in the Center, one page per call.
  // Accepted requests are skipped: the Center's list cannot tell a person's acceptance from an automatic one.
  app.post('/lessons/import', async request => {
    const { page } = parse(z.object({ page: z.number().int().min(0).max(5000).default(0) }).strict(), request.body ?? {});
    await requireCenter(); await audit('lesson.import', String(page));
    const pageSize = 48, list = await ask('collector.job.historyIndex', { page, pageSize }, undefined, 60000);
    if (!list?.ok) throw fail('تعذر قراءة سجل الطلبات من المركز.', 409);
    const returned = (list.rows || []).filter((r: any) => /معاد|مرفوض/.test(r.stText) && /مشرف|شراف/.test(r.stText));
    const seen = new Set<string>((await store('seen', { flowIds: returned.map((r: any) => String(r.id)) })).flowIds);
    const fresh = returned.filter((r: any) => !seen.has(String(r.id)));
    let added = 0, unread = 0;
    for (let i = 0; i < fresh.length; i += 12) {
      const detail = await ask('collector.job.historyDetail', { flowIds: fresh.slice(i, i + 12).map((r: any) => String(r.id)) }, undefined, 60000);
      for (const x of detail?.items || []) {
        const reason = String(x.returnReason || x.rejectionReason || '').trim();
        if (!x.ok || !reason) { unread++; continue; }
        if (await saveLesson({ source: 'history', licenseNumber: String(x.no), flowId: String(x.id), decision: 'return', reason })) added++;
      }
    }
    const total = Number(list.total) || null, done = !list.rows?.length || (total ? (page + 1) * pageSize >= total : list.rows.length < pageSize);
    return { ok: true, page, scanned: list.rows.length, returned: returned.length, added, withoutReason: unread, total, nextPage: done ? null : page + 1 };
  });

  app.get('/lessons/:id/files', async request => {
    const { id } = parse(z.object({ id: z.string().uuid() }), request.params);
    const { lesson } = await store('get', { id });
    if (!lesson?.flow_id) throw fail('هذه الملاحظة غير مرتبطة بطلب إغلاق.', 404);
    await requireCenter();
    const v = await readFlow(lesson.flow_id);
    return { ok: true, licenseNumber: v.licenseNumber, status: v.status, files: v.files };
  });
}
