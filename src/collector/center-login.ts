import { getCenterPage } from './browser.js';

// Ported from Rasid collector/center_login_patch.js. The Collector extension's version
// wraps this in chrome.storage.session + chrome.tabs/chrome.scripting because it has to
// reach INTO a tab it doesn't fully own (the user's own Chrome). This service owns its one
// Chromium page outright, so the equivalent plumbing is just: page.evaluate() for the
// in-page fetch()/localStorage work, and a plain module-level variable for the short-lived
// "pending OTP/Nafath" state (replacing chrome.storage.session).
//
// The underlying request shapes (captured from the Center's own login page network
// traffic) are unchanged from the extension version — same endpoints, same headers, same
// body shapes — see center_login_patch.js's own header comment for the source trace.

type Pending =
  | { kind: 'otp'; username: string; tempPassword: string; expiresAt: number }
  | { kind: 'nafath'; username: string; transId: string; expiresAt: number };

let pending: Pending | null = null;

const clean = (v: unknown) => String(v ?? '').trim();

// ---- functions evaluated inside the Center page (same bodies as center_login_patch.js) ----

// page.evaluate() only forwards a single argument to the page function, so every call site
// below packs its inputs into one object instead of passing them positionally.
function pagePost_(args: { path: string; headers: Record<string, string>; body: unknown }) {
  const { path, headers, body } = args;
  // A hard timeout here matters more than it looks: every page.evaluate() call on this one
  // shared page runs strictly one-at-a-time (Playwright serializes them), so a single fetch()
  // that hangs against the Center blocks every other request behind it — even unrelated,
  // network-free ones like status(). Failing fast here unblocks the whole queue.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  return fetch('https://es.ripc.gov.sa/gateway/idm-main-be' + path, {
    method: 'POST', credentials: 'include', signal: controller.signal,
    headers: Object.assign({ 'Accept': 'application/json, text/plain, */*', 'Content-Type': 'application/json' }, headers || {}),
    body: JSON.stringify(body)
  }).then(async (r: Response) => { clearTimeout(timer); let j: any = null; try { j = await r.json(); } catch { /* ignore */ } return { status: r.status, json: j }; })
    .catch((e: any) => { clearTimeout(timer); return { status: 0, json: null, error: e?.name === 'AbortError' ? 'TIMEOUT: لم يرد المركز خلال 15 ثانية' : String(e?.message || e) }; });
}

function pageWriteSession_(args: { token: string; refresh: string }) {
  const { token, refresh } = args;
  try {
    const b64 = (s: string) => { s = s.replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; return decodeURIComponent(escape(atob(s))); };
    const payload = JSON.parse(b64(token.split('.')[1] || ''));
    localStorage.setItem('logged-in-user-access-token', token);
    localStorage.setItem('logged-in-user-refresh-token', refresh || '');
    localStorage.setItem('logged-in-user-parsed-token', JSON.stringify(payload));
    const a = payload['authorities'];
    localStorage.setItem('logged-in-user-authorities', JSON.stringify(Array.isArray(a) ? a : String(a || '').split(',').filter(Boolean)));
    return { ok: true, exp: Number(payload.exp || 0) * 1000, sub: String(payload.sub || '') };
  } catch (e: any) { return { ok: false, error: String(e?.message || e) }; }
}

function pageStatus_() {
  try {
    const t = localStorage.getItem('logged-in-user-access-token') || '';
    if (!t) return { connected: false };
    const s = (t.split('.')[1] || '').replace(/-/g, '+').replace(/_/g, '/');
    const p = JSON.parse(decodeURIComponent(escape(atob(s + '='.repeat((4 - s.length % 4) % 4)))));
    const exp = Number(p.exp || 0) * 1000;
    const refresh = localStorage.getItem('logged-in-user-refresh-token') || '';
    let refreshExp = 0;
    if (refresh.split('.').length === 3) {
      try {
        const rs = (refresh.split('.')[1] || '').replace(/-/g, '+').replace(/_/g, '/');
        const rp = JSON.parse(decodeURIComponent(escape(atob(rs + '='.repeat((4 - rs.length % 4) % 4)))));
        refreshExp = Number(rp.exp || 0) * 1000;
      } catch { /* ignore */ }
    }
    const connected = exp > Date.now() || !!refresh;
    const effectiveExp = Math.max(exp, refreshExp) || exp;
    return { connected, exp: effectiveExp, sub: String(p.sub || '') };
  } catch (e: any) { return { connected: false, error: String(e?.message || e) }; }
}

const msgOf = (r: any) => clean(r?.json?.msgArabic || r?.json?.msgEnglish || r?.error || ('HTTP ' + (r?.status || 0)));

// Node-side safety net on top of pagePost_'s own in-page 15s AbortController timeout: if the
// renderer itself is ever wedged badly enough that even the abort doesn't unblock
// page.evaluate(), this still resolves instead of hanging the HTTP response (and the shared
// page's evaluate queue) forever.
function withTimeout(p: Promise<any>, ms: number, onTimeout: () => any): Promise<any> {
  return Promise.race([p, new Promise(resolve => setTimeout(() => resolve(onTimeout()), ms))]);
}

async function finish_(page: any, res: any) {
  const token = clean(res?.json?.token), refresh = clean(res?.json?.refreshToken);
  if (!token) return { ok: false, step: 'error', error: 'لم يُرجع المركز جلسة صالحة.' };
  const w = await page.evaluate(pageWriteSession_, { token, refresh });
  if (!w?.ok) return { ok: false, step: 'error', error: 'تعذر حفظ جلسة المركز: ' + (w?.error || '?') };
  pending = null;
  return { ok: true, step: 'connected', expiresAt: w.exp };
}

export async function status_() {
  const page = await getCenterPage();
  // No network call in pageStatus_ itself, but it still queues behind whatever evaluate() is
  // currently running on this shared page, so give it a bound too rather than waiting forever.
  const s = await withTimeout(page.evaluate(pageStatus_).catch(() => null), 20000, () => null);
  if (s?.connected) return { ok: true, connected: true, expiresAt: s.exp, sub: s.sub || '' };
  return { ok: true, connected: false };
}

export async function passwordStart_(username: string, password: string) {
  username = clean(username); password = String(password || '');
  if (!/^\d{10}$/.test(username)) return { ok: false, step: 'error', error: 'رقم الهوية يجب أن يكون 10 أرقام.' };
  if (!password) return { ok: false, step: 'error', error: 'أدخل كلمة المرور.' };
  const page = await getCenterPage();
  const r = await withTimeout(page.evaluate(pagePost_, { path: '/otp/login', headers: {}, body: { username, password } }), 20000, () => ({ status: 0, json: null, error: 'TIMEOUT: انتهت مهلة الانتظار داخل الخادم' }));
  if (r?.status === 200 && r.json?.tempPassword) {
    pending = { kind: 'otp', username, tempPassword: r.json.tempPassword, expiresAt: Date.now() + Number(r.json.expireInMilliseconds || 180000) };
    return { ok: true, step: 'otp_sent', expiresInMs: Number(r.json.expireInMilliseconds || 180000) };
  }
  return { ok: false, step: 'error', error: msgOf(r) || 'تعذر بدء الدخول.' };
}

export async function otpVerify_(otp: string) {
  otp = clean(otp);
  if (!/^\d{4}$/.test(otp)) return { ok: false, step: 'error', error: 'رمز التحقق 4 أرقام.' };
  if (!pending || pending.kind !== 'otp') return { ok: false, step: 'error', error: 'ابدأ الدخول من جديد.' };
  if (Date.now() > pending.expiresAt + 5000) { pending = null; return { ok: false, step: 'expired', error: 'انتهت صلاحية الرمز. ابدأ من جديد.' }; }
  const page = await getCenterPage();
  const r = await withTimeout(page.evaluate(pagePost_, { path: '/auth/login', headers: { 'LOGIN_TYPE': 'OTP', 'X-OTPV': otp }, body: { username: pending.username, password: pending.tempPassword } }), 20000, () => ({ status: 0, json: null, error: 'TIMEOUT: انتهت مهلة الانتظار داخل الخادم' }));
  if (r?.status === 200 && r.json?.token) return finish_(page, r);
  return { ok: false, step: 'otp_error', error: msgOf(r) || 'رمز التحقق غير صحيح.' };
}

export async function nafathStart_(id: string) {
  id = clean(id);
  if (!/^\d{10}$/.test(id)) return { ok: false, step: 'error', error: 'رقم الهوية يجب أن يكون 10 أرقام.' };
  const page = await getCenterPage();
  const r = await withTimeout(page.evaluate(pagePost_, { path: '/nafath/send-auth-request', headers: {}, body: { id } }), 20000, () => ({ status: 0, json: null, error: 'TIMEOUT: انتهت مهلة الانتظار داخل الخادم' }));
  if (r?.status === 200 && r.json?.transId) {
    const ttl = Number(r.json.timeToExpireInSeconds || 120) * 1000;
    pending = { kind: 'nafath', username: id, transId: r.json.transId, expiresAt: Date.now() + ttl };
    return { ok: true, step: 'nafath_sent', random: clean(r.json.random), expiresInMs: ttl };
  }
  return { ok: false, step: 'error', error: msgOf(r) || 'تعذر إرسال طلب نفاذ.' };
}

export async function nafathCheck_() {
  if (!pending || pending.kind !== 'nafath') return { ok: false, step: 'error', error: 'ابدأ الدخول من جديد.' };
  if (Date.now() > pending.expiresAt + 5000) { pending = null; return { ok: false, step: 'expired', error: 'انتهت مهلة نفاذ. ابدأ من جديد.' }; }
  const page = await getCenterPage();
  const r = await withTimeout(page.evaluate(pagePost_, { path: '/auth/login', headers: { 'LOGIN_TYPE': 'NAFATH' }, body: { username: pending.username, password: pending.transId } }), 20000, () => ({ status: 0, json: null, error: 'TIMEOUT: انتهت مهلة الانتظار داخل الخادم' }));
  if (r?.status === 200 && r.json?.token) return finish_(page, r);
  const m = msgOf(r);
  if (r?.status === 400 && /in progress|قيد|جارى|جاري|انتظار/i.test(m)) return { ok: true, step: 'pending', remainingMs: Math.max(0, pending.expiresAt - Date.now()) };
  if (r?.status === 400 && !/reject|declin|expire|invalid|blocked|inactive|not match|رفض|منتهي|غير|محظور/i.test(m)) return { ok: true, step: 'pending', remainingMs: Math.max(0, pending.expiresAt - Date.now()), note: m };
  pending = null;
  return { ok: false, step: 'error', error: m || 'رُفض طلب نفاذ.' };
}

export async function cancel_() { pending = null; return { ok: true }; }
