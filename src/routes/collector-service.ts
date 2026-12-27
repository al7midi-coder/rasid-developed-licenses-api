import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { claim, disconnect, keepsOwnership, poll, send } from '../collector/bridge.js';
import { signIn, verifyToken } from '../collector/session.js';

async function authorize(request: FastifyRequest, active = true) {
  const email = verifyToken(request.headers.authorization);
  if (!await claim(email, active)) throw Object.assign(new Error('المتصفح الداخلي مستخدم الآن من حساب آخر. حاول لاحقًا أو استخدم الجامع.'), { statusCode: 409 });
}

export async function collectorServiceRoutes(app: FastifyInstance) {
  app.post('/session', async request => {
    const b = z.object({ loginId: z.string().trim().min(1).max(320), password: z.string().min(1).max(200) }).parse(request.body);
    return signIn(b.loginId, b.password, request.ip);
  });
  app.post('/bridge/send', async request => {
    const { message } = z.object({ message: z.record(z.string(), z.unknown()) }).parse(request.body);
    const passive = message.type === 'ping' || (message.type === 'center-login' && message.action === 'status');
    await authorize(request, !passive || keepsOwnership());
    await send(message);
    return { ok: true };
  });
  app.get('/bridge/events', async (request, reply) => {
    await authorize(request, keepsOwnership());
    const q = z.object({ epoch: z.string().max(64).default(''), after: z.coerce.number().int().min(0).default(0) }).parse(request.query);
    reply.header('cache-control', 'no-store');
    return poll(q.epoch, q.after, 20000);
  });
  app.post('/bridge/disconnect', async request => { await authorize(request); await disconnect(); return { ok: true }; });
}
