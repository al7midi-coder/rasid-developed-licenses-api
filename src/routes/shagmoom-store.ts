import { randomUUID, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from '../config.js';
import { pool } from '../db/pool.js';

// What Shagmoom remembers: the owner's decisions and notes, and its audit trail. Only the Shagmoom
// gateway calls this, with the admin token on every request: a site Origin is not enough here.
const T = 'developed_licenses.agent_lessons', A = 'developed_licenses.agent_audit', P = 'developed_licenses.agent_phrases';
let ready: Promise<unknown> | null = null;
const tables = () => (ready ??= pool.query(`
  CREATE TABLE IF NOT EXISTS ${T} (
    id uuid PRIMARY KEY, source text NOT NULL, license_number text NOT NULL, flow_id text NOT NULL DEFAULT '',
    decision text, reason text, note text, image_codes text[] NOT NULL DEFAULT '{}',
    agent_recommendation text, agent_finding text, agent_confidence real, created_at timestamptz NOT NULL DEFAULT now());
  CREATE UNIQUE INDEX IF NOT EXISTS agent_lessons_history_uq ON ${T}(flow_id) WHERE source='history';
  CREATE INDEX IF NOT EXISTS agent_lessons_recent ON ${T}(created_at DESC);
  CREATE TABLE IF NOT EXISTS ${A} (id bigserial PRIMARY KEY, actor text NOT NULL, operation text NOT NULL, target text NOT NULL DEFAULT '', created_at timestamptz NOT NULL DEFAULT now());
  CREATE TABLE IF NOT EXISTS ${P} (phrase text PRIMARY KEY, command text NOT NULL, uses int NOT NULL DEFAULT 0, created_at timestamptz NOT NULL DEFAULT now(), used_at timestamptz)`)
  .catch(e => { ready = null; throw e; }));

const decision = z.enum(['accept', 'return']);
const text = (max: number) => z.string().max(max).nullish().transform(v => v || null);
const request = z.discriminatedUnion('op', [
  z.object({ op: z.literal('check') }),
  z.object({ op: z.literal('audit'), operation: z.string().min(1).max(100), target: z.string().max(200).default('') }),
  z.object({ op: z.literal('save'), source: z.enum(['decision', 'note', 'history']), licenseNumber: z.string().min(1).max(120), flowId: z.string().max(40).default(''), decision: decision.nullish(), reason: text(500), note: text(1000), imageCodes: z.array(z.string().max(24)).max(20).default([]), recommendation: decision.nullish(), finding: text(1000), confidence: z.number().min(0).max(1).nullish() }),
  z.object({ op: z.literal('list'), decision: decision.nullish(), source: z.enum(['decision', 'note', 'history']).nullish(), search: text(100), limit: z.number().int().min(1).max(200).default(50), offset: z.number().int().min(0).default(0) }),
  z.object({ op: z.literal('get'), id: z.string().uuid() }),
  z.object({ op: z.literal('hasImage'), code: z.string().max(24) }),
  z.object({ op: z.literal('seen'), flowIds: z.array(z.string().max(40)).max(200) }),
  z.object({ op: z.literal('accuracy') }),
  z.object({ op: z.literal('closureQueue') }),
  z.object({ op: z.literal('closureStages') }),
  z.object({ op: z.literal('phraseFind'), phrase: z.string().min(2).max(200) }),
  z.object({ op: z.literal('phraseSave'), phrase: z.string().min(2).max(200), command: z.string().min(2).max(120) }),
  z.object({ op: z.literal('phraseForget'), phrase: z.string().min(2).max(200) }),
  z.object({ op: z.literal('learning') }),
  z.object({ op: z.literal('syncState'), licenseNumbers: z.array(z.string().max(120)).min(1).max(5000) }),
  z.object({ op: z.literal('saved'), licenseNumbers: z.array(z.string().max(120)).min(1).max(2000) })
]);

export async function shagmoomStoreRoutes(app: FastifyInstance) {
  app.addHook('onRequest', async req => {
    const want = Buffer.from(`Bearer ${config.API_ADMIN_TOKEN ?? ''}`), given = Buffer.from(String(req.headers.authorization ?? ''));
    if (!config.API_ADMIN_TOKEN || given.length !== want.length || !timingSafeEqual(given, want)) throw Object.assign(Error('غير مصرح'), { statusCode: 401 });
  });
  app.post('/', async req => {
    const parsed = request.safeParse(req.body);
    if (!parsed.success) throw Object.assign(Error('طلب غير صالح'), { statusCode: 400 });
    const q = parsed.data;
    await tables();
    switch (q.op) {
      case 'check': return { ok: true };
      case 'audit': await pool.query(`INSERT INTO ${A}(actor,operation,target) VALUES('shagmoom',$1,$2)`, [q.operation, q.target]); return { ok: true };
      case 'save': {
        const { rows } = await pool.query(`INSERT INTO ${T}(id,source,license_number,flow_id,decision,reason,note,image_codes,agent_recommendation,agent_finding,agent_confidence) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT DO NOTHING RETURNING id`,
          [randomUUID(), q.source, q.licenseNumber, q.flowId, q.decision ?? null, q.reason, q.note, q.imageCodes, q.recommendation ?? null, q.finding, q.confidence ?? null]);
        return { ok: true, id: rows[0]?.id ?? null };
      }
      case 'list': return { ok: true, lessons: (await pool.query(`SELECT * FROM ${T} WHERE ($1::text IS NULL OR decision=$1) AND ($2::text IS NULL OR source=$2) AND ($3::text IS NULL OR position($3 in concat_ws(' ',reason,note,agent_finding))>0) ORDER BY created_at DESC,id LIMIT $4 OFFSET $5`, [q.decision ?? null, q.source ?? null, q.search, q.limit, q.offset])).rows };
      case 'get': return { ok: true, lesson: (await pool.query(`SELECT * FROM ${T} WHERE id=$1`, [q.id])).rows[0] ?? null };
      case 'hasImage': return { ok: true, found: Boolean((await pool.query(`SELECT 1 FROM ${T} WHERE $1=ANY(image_codes) LIMIT 1`, [q.code])).rowCount) };
      case 'seen': return { ok: true, flowIds: (await pool.query(`SELECT DISTINCT flow_id FROM ${T} WHERE flow_id=ANY($1) AND source<>'note'`, [q.flowIds])).rows.map(r => r.flow_id) };
      // The licences of the page «إغلاق التراخيص | مطور»: saved ones whose closure request is with the owner or the supervising body.
      case 'closureQueue': return { ok: true, rows: (await pool.query(`
        SELECT * FROM (
          SELECT DISTINCT ON (s.license_number) s.license_number, COALESCE(l.closure_request_status, s.raw_payload->>'حالة طلب الإغلاق') AS closure_status,
            COALESCE(l.dependency, s.raw_payload->>'التبعية') AS dependency, COALESCE(l.department, s.raw_payload->>'الإدارة', s.raw_payload->>'الادارة') AS department,
            COALESCE(NULLIF(l.contractor,''), s.raw_payload->>'اسم المقاول') AS contractor, COALESCE(NULLIF(l.street_name,''), NULLIF(l.route_name,''), s.raw_payload->>'اسم الشارع') AS street,
            COALESCE(l.closure_order_number, s.raw_payload->>'رقم أمر الإغلاق') AS closure_number, COALESCE(l.processing_deadline::text, s.raw_payload->>'انتهاء فترة المعالجة') AS deadline, l.updated_at
          FROM developed_licenses.source_licenses s JOIN developed_licenses.licenses l ON l.license_number = s.license_number
          ORDER BY s.license_number, l.updated_at DESC) q
        WHERE closure_status LIKE '%تحت معالجة الجهة%'`)).rows };
      // Every closure stage still open, for dependent licences: with the consultant, the Center, the laboratory and so on.
      case 'closureStages': return { ok: true, rows: (await pool.query(`SELECT closure_request_status AS status, count(*)::int AS count FROM developed_licenses.licenses
        WHERE TRIM(COALESCE(dependency,''))='تابع' AND (closure_request_status LIKE '%تحت معالجة%' OR closure_request_status ~ 'معاد.*(المركز|الاستشاري)') GROUP BY 1 ORDER BY 2 DESC`)).rows };
      // The owner's own wording and the known command it stands for. Licence numbers never reach this table.
      case 'phraseFind': return { ok: true, command: (await pool.query(`UPDATE ${P} SET uses=uses+1,used_at=now() WHERE phrase=$1 RETURNING command`, [q.phrase])).rows[0]?.command ?? null };
      case 'phraseSave': await pool.query(`INSERT INTO ${P}(phrase,command) VALUES($1,$2) ON CONFLICT(phrase) DO UPDATE SET command=EXCLUDED.command`, [q.phrase, q.command]); return { ok: true };
      case 'phraseForget': return { ok: true, removed: Boolean((await pool.query(`DELETE FROM ${P} WHERE phrase=$1`, [q.phrase])).rowCount) };
      case 'learning': {
        const [sources, phrases, total] = await Promise.all([pool.query(`SELECT source,count(*)::int AS count,max(created_at) AS latest FROM ${T} GROUP BY 1`),
          pool.query(`SELECT phrase,command,uses FROM ${P} ORDER BY COALESCE(used_at,created_at) DESC LIMIT 15`), pool.query(`SELECT count(*)::int AS n FROM ${P}`)]);
        return { ok: true, sources: sources.rows, phrases: phrases.rows, phraseCount: total.rows[0].n };
      }
      // What Rasid holds now for these licences, to compare with the Center before anything is written.
      case 'syncState': return { ok: true, rows: (await pool.query(`
        SELECT s.license_number AS number, l.id, COALESCE(l.dependency, s.raw_payload->>'التبعية') AS dependency, l.department, l.status, COALESCE(NULLIF(l.closure_request_status,''), s.raw_payload->>'حالة طلب الإغلاق') AS closure, s.raw_payload->>'حالة الرخصة' AS license_status
        FROM developed_licenses.source_licenses s LEFT JOIN developed_licenses.licenses l ON l.license_number=s.license_number
        WHERE ltrim(s.license_number,'0')=ANY($1)`, [q.licenseNumbers.map(n => n.replace(/^0+/, ''))])).rows };
      // Rasid's saved classification of these licences; old numbers are stored with or without leading zeros.
      case 'saved': return { ok: true, rows: (await pool.query(`SELECT license_number,dependency,department,status FROM developed_licenses.licenses WHERE ltrim(license_number,'0')=ANY($1)`, [q.licenseNumbers.map(n => n.replace(/^0+/, ''))])).rows };
      case 'accuracy': {
        // How often the agent's recommendation matched the owner's decision: all time, and the latest 100.
        const judged = `SELECT decision,agent_recommendation AS rec FROM ${T} WHERE source='decision' AND agent_recommendation IS NOT NULL ORDER BY created_at DESC`;
        const score = `count(*)::int AS judged, count(*) FILTER (WHERE rec=decision)::int AS agreed, count(*) FILTER (WHERE rec='accept' AND decision='return')::int AS missed`;
        const [all, last, reasons] = await Promise.all([pool.query(`SELECT ${score} FROM (${judged}) t`), pool.query(`SELECT ${score} FROM (${judged} LIMIT 100) t`),
          pool.query(`SELECT source,reason,count(*)::int AS count FROM ${T} WHERE decision='return' AND reason IS NOT NULL GROUP BY 1,2 ORDER BY 3 DESC LIMIT 20`)]);
        const pct = (r: any) => ({ judged: r.judged, agreed: r.agreed, missedDefects: r.missed, percent: r.judged ? Math.round(100 * r.agreed / r.judged) : null });
        return { ok: true, allTime: pct(all.rows[0]), last100: pct(last.rows[0]), topReturnReasons: reasons.rows };
      }
    }
  });
}
