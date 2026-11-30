import type { FastifyInstance } from 'fastify';

/* TEMPORARY diagnostic: can this server reach the Center at all? Fixed URLs, GET only, no parameters, no credentials. To be removed after one run. */
export async function diagCenterReachRoutes(app: FastifyInstance) {
  app.get('/center-reach', async () => {
    const targets = ['https://es.ripc.gov.sa/ripc-main/', 'https://es.ripc.gov.sa/gateway/idm-main-be/'];
    const out: unknown[] = [];
    for (const url of targets) {
      const started = Date.now();
      try {
        const r = await fetch(url, { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(12000) });
        const text = (await r.text()).slice(0, 120).replace(/\s+/g, ' ');
        out.push({ url, status: r.status, ms: Date.now() - started, contentType: r.headers.get('content-type'), server: r.headers.get('server'), bodyStart: text });
      } catch (e) {
        const err = e as Error & { cause?: { code?: string } };
        out.push({ url, error: String(err.message), code: err.cause?.code ?? null, ms: Date.now() - started });
      }
    }
    return { ok: true, results: out };
  });
}
