import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audit, fail, parse, store } from './shagmoom-common.js';

// The owner's own wording. A phrase only points to a command Shagmoom already knows; it can never add a new power,
// and every decision still asks for its own confirmation. Licence numbers are replaced before a phrase is sent here.
const phrase = z.string().trim().min(2).max(200).refine(p => !/\d{4}/.test(p), 'الرقم لا يُحفظ');
const LABELS: Record<string, string> = { decision: 'قرارات القبول والإعادة', note: 'ملاحظات علمتني إياها', history: 'إعادات سابقة قرأتها من المركز' };

export function shagmoomLearningRoutes(app: FastifyInstance) {
  app.post('/phrases/find', async request => store('phraseFind', parse(z.object({ phrase }).strict(), request.body)));
  app.post('/phrases', async request => {
    const b = parse(z.object({ phrase, command: phrase.refine(c => c.length <= 120) }).strict(), request.body);
    await audit('phrase.save'); await store('phraseSave', b);
    return { ok: true };
  });
  app.post('/phrases/forget', async request => {
    await audit('phrase.forget');
    return store('phraseForget', parse(z.object({ phrase }).strict(), request.body));
  });
  app.get('/learning', async () => {
    await audit('learning');
    const [l, a] = await Promise.all([store('learning'), store('accuracy')]).catch(() => { throw fail('سجل التعلم غير متاح: خدمة الجامع لا تصل إلى قاعدة راصد. تأكد أن API_ADMIN_TOKEN نفسه في الخدمتين.', 409); });
    const total = (l.sources as any[]).reduce((n, s) => n + s.count, 0), last = a.last100;
    const lines = ['سجل التعلم يعمل.', `• دروس الإغلاق: ${total}`, ...Object.entries(LABELS).map(([k, label]) => `   - ${label}: ${(l.sources as any[]).find(s => s.source === k)?.count ?? 0}`),
      last.judged ? `• موافقة رأيي لقرارك في آخر ${last.judged}: ${last.percent}%` : '• ما عندي قرارات كافية لقياس دقتي بعد', `• عبارات تعلمتها منك: ${l.phraseCount}`, ...(l.phrases as any[]).map(p => `   - «${p.phrase}» = «${p.command}»`)];
    return { ok: true, total, phrases: l.phraseCount, prompt: lines.join('\n') };
  });
}
