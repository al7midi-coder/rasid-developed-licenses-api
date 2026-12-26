import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { status_, passwordStart_, otpVerify_, nafathStart_, nafathCheck_, cancel_ } from '../collector/center-login.js';
import { startFeature11, feature11Status, feature11Progress } from '../collector/center-api.js';

// Server-side replacement for the Collector extension's hidden-tab login + fetch flow (see
// rasid-collector-service plan): a single persistent Chromium page, owned by this service,
// logged into the Center the same way the extension does (same endpoints, same login UI
// on the website — rasid-center-login.js — just pointed at these routes instead of the
// extension's postMessage bridge when "remote mode" is on).
export async function collectorServiceRoutes(app: FastifyInstance) {

  app.get('/center-login/status', async () => status_());

  app.post('/center-login/password-start', async request => {
    const b = z.object({ username: z.string().min(1), password: z.string().min(1) }).parse(request.body);
    return passwordStart_(b.username, b.password);
  });

  app.post('/center-login/otp-verify', async request => {
    const b = z.object({ otp: z.string().min(1) }).parse(request.body);
    return otpVerify_(b.otp);
  });

  app.post('/center-login/nafath-start', async request => {
    const b = z.object({ id: z.string().min(1) }).parse(request.body);
    return nafathStart_(b.id);
  });

  app.post('/center-login/nafath-check', async () => nafathCheck_());

  app.post('/center-login/cancel', async () => cancel_());

  app.post('/feature11/run', async request => {
    const b = z.object({ sourceKeys: z.array(z.string()).optional() }).parse(request.body ?? {});
    return startFeature11(b.sourceKeys);
  });

  app.get('/feature11/status', async () => feature11Status());

  // Live progress as Server-Sent Events — same event shape (type:'page'|'source-done'|...)
  // the extension already sends the website today, so developed-licenses-ui.js's existing
  // 'feature11-progress' handler needs only a new transport, not new parsing logic.
  app.get('/feature11/stream', async (request, reply) => {
    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive'
    });
    const send = (ev: unknown) => { reply.raw.write(`data: ${JSON.stringify(ev)}\n\n`); };
    send({ type: 'stream-connected' });
    const onEvent = (ev: unknown) => send(ev);
    feature11Progress.on('event', onEvent);
    request.raw.on('close', () => { feature11Progress.off('event', onEvent); });
  });
}
