import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { config } from '../config.js';

// The Center session held here can read licences and approve closures, so every route needs a
// signed token, issued only after the Rasid sign-in service accepts the user's own password.
const key = config.API_ADMIN_TOKEN
  ? createHmac('sha256', config.API_ADMIN_TOKEN).update('rasid-collector-session').digest()
  : randomBytes(32);
const TTL_MS = 12 * 60 * 60 * 1000;
const sign = (body: string) => createHmac('sha256', key).update(body).digest('base64url');
const fail = (message: string, statusCode: number) => Object.assign(new Error(message), { statusCode });

export function issueToken(email: string, now = Date.now()): { token: string; expiresAt: number } {
  const expiresAt = now + TTL_MS;
  const body = Buffer.from(JSON.stringify({ e: email, x: expiresAt })).toString('base64url');
  return { token: `${body}.${sign(body)}`, expiresAt };
}

export function verifyToken(header: string | undefined, now = Date.now()): string {
  const [body = '', mac = ''] = String(header || '').replace(/^Bearer\s+/i, '').split('.');
  const a = Buffer.from(mac), b = Buffer.from(sign(body));
  if (!body || a.length !== b.length || !timingSafeEqual(a, b)) throw fail('سجّل الدخول إلى راصد لاستخدام المتصفح الداخلي.', 401);
  const { e, x } = JSON.parse(Buffer.from(body, 'base64url').toString()) as { e: string; x: number };
  if (!e || !(x > now)) throw fail('انتهت جلسة المتصفح الداخلي. أدخل كلمة مرور راصد من جديد.', 401);
  return e;
}

const attempts = new Map<string, number[]>();
export async function signIn(loginId: string, password: string, ip: string) {
  const now = Date.now();
  const recent = (attempts.get(ip) ?? []).filter(t => now - t < 10 * 60 * 1000);
  if (recent.length >= 10) throw fail('محاولات كثيرة. انتظر 10 دقائق ثم أعد المحاولة.', 429);
  attempts.set(ip, [...recent, now]);
  if (attempts.size > 5000) attempts.clear();
  const r = await fetch(config.RASID_AUTH_URL, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ loginId, password }), signal: AbortSignal.timeout(20000)
  }).catch(() => { throw fail('تعذر الاتصال بخدمة دخول راصد. حاول مرة أخرى.', 502); });
  const j = await r.json().catch(() => null) as { ok?: boolean; user?: { email?: string } } | null;
  const email = String(j?.user?.email || '').trim().toLowerCase();
  if (!r.ok || !j?.ok || !email) throw fail(r.status >= 500 ? 'خدمة دخول راصد غير متاحة الآن.' : 'كلمة مرور راصد غير صحيحة.', r.status >= 500 ? 502 : 401);
  attempts.delete(ip);
  return { ok: true, email, ...issueToken(email) };
}
