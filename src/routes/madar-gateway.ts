import type { FastifyInstance } from 'fastify';
import { timingSafeEqual, createHash } from 'node:crypto';

export async function madarGateway(app: FastifyInstance) {
  const token = process.env.MADAR_STAGING_TOKEN || '';
  const enabled = process.env.MADAR_GATEWAY_MODE === 'synthetic' && /^[a-f0-9]{64}$/.test(token) && new Set(token).size > 1;
  const digest = (s: string) => createHash('sha256').update(s).digest();
  let windowStart = Date.now(), count = 0;
  app.addHook('onRequest', async (req, reply) => {
    reply.header('cache-control', 'no-store');
    if (!enabled) return reply.code(503).send({ok:false});
    const auth = req.headers.authorization || '';
    if (!timingSafeEqual(digest(auth), digest('Bearer '+token))) return reply.code(401).send({ok:false});
    if (Date.now()-windowStart >= 60000) { windowStart=Date.now(); count=0; }
    if (++count > 30) return reply.code(429).send({ok:false});
  });
  app.get('/health', async () => ({ok:true,mode:'synthetic',version:'2',productionData:false}));
  app.post('/v1/rasid/permit/lookup', {bodyLimit:512}, async (req, reply) => {
    const body = req.body as Record<string, unknown> | null;
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length !== 1 || typeof body.permit_number !== 'string' || !/^[0-9]{1,120}$/.test(body.permit_number)) return reply.code(400).send({status:'error',error_code:'invalid_request'});
    return {status:'ok',source:'RASID_STAGING_FIXTURE',schema:'developed_rows_v1',permit:body.permit_number === '1001' ? {id:'1001',department:'TEST',internal_status:'تحت الإجراء',closure_request_status:'مغلق أوليًا'} : null};
  });
  app.get('/licenses', async () => ({mode:'synthetic',rows:[
    {license_number:'TEST-001',department:'TEST',internal_status:'تحت الإجراء',closure_request_status:'تحت معالجة الجهة المشرفة'},
    {license_number:'TEST-002',department:'TEST',internal_status:'مقبول',closure_request_status:'مغلق'}
  ]}));
}
