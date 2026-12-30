import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { getRelay, keepCenter, resetBrowser, trimCenterTabs } from './browser.js';

const CHANNEL = 'rasid-center-license-lookup-current';
const MAX_EVENTS = 1000, MAX_BYTES = 60 * 1024 * 1024;
const TAKEOVER_IDLE_MS = 30 * 60 * 1000;

type Entry = { seq: number; message: unknown; size: number };
let epoch = randomUUID(), seq = 0, bytes = 0;
let events: Entry[] = [];
const wake = new EventEmitter(); wake.setMaxListeners(0);

// One Chromium holds one Center session, so it belongs to one Rasid account at a time.
let owner = '', ownerSeen = 0, centerConnected = false;

function push(message: any) {
  const size = JSON.stringify(message)?.length ?? 0;
  events.push({ seq: ++seq, message, size }); bytes += size;
  while (events.length > MAX_EVENTS || (bytes > MAX_BYTES && events.length > 1)) bytes -= events.shift()!.size;
  wake.emit('event');
  if (message?.type !== 'center-login-response') return;
  if (message.response?.step === 'connected') { centerConnected = true; signedInAt = Date.now(); ended = null; retries = 0; setTimeout(() => void trimCenterTabs(), 15000); }
  else if (typeof message.response?.connected === 'boolean') {
    centerConnected = message.response.connected;
    if (!centerConnected && signedInAt) void keepAlive();
  }
}
function newEpoch() { epoch = randomUUID(); seq = 0; bytes = 0; events = []; centerConnected = false; wake.emit('event'); }

// ---- The session stays usable for 8 hours after the owner signs in; then it is left to end by itself.
const SESSION_MS = 8 * 60 * 60 * 1000, CHECK_MS = 5 * 60 * 1000, startedAt = Date.now();
let signedInAt = 0, ended: { at: number; why: 'center' | 'limit' | 'unreachable' } | null = null, retries = 0, crashes = 0, working: Promise<boolean> | null = null;
const log = (event: string) => console.log(JSON.stringify({ centerSession: event, minutesSinceLogin: signedInAt ? Math.round((Date.now() - signedInAt) / 60000) : null, serviceMinutes: Math.round((Date.now() - startedAt) / 60000), rssMb: Math.round(process.memoryUsage().rss / 1048576) }));
function end(why: 'center' | 'limit' | 'unreachable') { log(`ended: ${why}`); ended = { at: Date.now(), why }; signedInAt = 0; centerConnected = false; retries = 0; }
/** The browser went away by itself (usually memory). Its profile still holds the session, so open it again. */
function onLost() { crashes++; log('browser lost'); newEpoch(); if (signedInAt) setTimeout(() => void keepAlive(), 1500).unref(); }
function onTabCrash() { crashes++; centerConnected = false; log('page crashed'); if (signedInAt) setTimeout(() => void keepAlive(), 500).unref(); }
/** True when the Center session is usable now. Does nothing before the owner has signed in. */
export function keepAlive(): Promise<boolean> {
  return working ??= (async () => {
    const login = signedInAt;
    if (!login) return false;
    if (Date.now() - login > SESSION_MS) { end('limit'); return false; }
    const r = await keepCenter(push, onLost, onTabCrash).catch(() => 'retry' as const);
    if (signedInAt !== login) return centerConnected; // signed in again or out meanwhile
    if (r === 'alive') { if (retries || !centerConnected) { log('restored'); restoredAt = Date.now(); } retries = 0; return centerConnected = true; }
    if (r === 'ended' || r === 'none') { end('center'); return false; }
    // The Center may be slow for a while: four checks in a row, then stop.
    if (++retries >= 4) end('unreachable'); else log('check failed');
    return false;
  })().finally(() => { working = null; });
}
setInterval(() => { if (signedInAt) void keepAlive(); }, CHECK_MS).unref();
/** Why the owner has to sign in again, or '' when there is nothing to explain. */
export function whyOffline(now = Date.now()) {
  const ago = (t: number) => { const m = Math.max(1, Math.round((now - t) / 60000)); return m < 120 ? `${m} دقيقة` : `${Math.floor(m / 60)} ساعة`; };
  if (ended && now - ended.at < 24 * 60 * 60 * 1000) return { center: `السبب: المركز أنهى الجلسة ورفض تجديدها قبل ${ago(ended.at)}.`, limit: 'السبب: مضت 8 ساعات على دخولك.', unreachable: `السبب: المركز ما رد على تجديد الجلسة قبل ${ago(ended.at)}.` }[ended.why];
  if (!ended && !signedInAt && now - startedAt < 12 * 60 * 60 * 1000) return `السبب: خدمة الجامع أُعيد تشغيلها قبل ${ago(startedAt)}، والجلسة ما تبقى بعد إعادة التشغيل.`;
  return '';
}
export const crashCount = () => crashes;
let restoredAt = 0;
/** A Center page opened a moment ago still shows its login screen for a few seconds. */
export const lastRestored = () => restoredAt;

export async function claim(email: string, active = true, now = Date.now()): Promise<boolean> {
  if (owner && owner !== email) {
    // Merely having Rasid open must not lock others out; an in-progress login gets 3 minutes.
    if (now - ownerSeen < (centerConnected ? TAKEOVER_IDLE_MS : 3 * 60 * 1000)) return false;
    owner = email; ownerSeen = now; // take it before awaiting, so two callers cannot both win
    signedInAt = 0; ended = null;
    await resetBrowser(); newEpoch();
  }
  owner = email;
  if (active || !ownerSeen) ownerSeen = now;
  return true;
}

/** Polling proves the page is open; only a connected session or a sent message keeps ownership. */
export const keepsOwnership = () => centerConnected;

export async function send(message: Record<string, unknown>): Promise<void> {
  const type = String(message.type || '');
  if (!type) throw Object.assign(new Error('رسالة غير صالحة.'), { statusCode: 400 });
  if (type === 'center-login' && ['password-start', 'nafath-start'].includes(String(message.action))) await trimCenterTabs();
  const { page } = await getRelay(push, onLost, onTabCrash);
  await page.evaluate((m: unknown) => window.postMessage(m, '*'), { ...message, __rasidPlatformLookup: true, channel: CHANNEL });
}

export const centerIsConnected = () => centerConnected;

/** Sends one Collector message and resolves with its own reply, for server-side callers. */
export async function ask(type: string, extra: Record<string, unknown> = {}, replyType: string | ((message: any) => unknown) = `${type}-response`, timeoutMs = 60000, idPrefix = 'srv-'): Promise<any> {
  // A function picks the answer out of a stream of messages: it returns undefined until the final one.
  const read = typeof replyType === 'function' ? replyType : (m: any) => m.type === replyType ? m.response ?? null : undefined;
  await getRelay(push, onLost, onTabCrash); // launching starts a new cursor, so do it before remembering ours
  const requestId = `${idPrefix}${randomUUID()}`, startEpoch = epoch, from = seq, until = Date.now() + timeoutMs;
  await send({ ...extra, type, requestId });
  for (;;) {
    if (epoch !== startEpoch) throw Object.assign(new Error('تعطل المتصفح الداخلي وأعيد تشغيله الآن. أعد الطلب بعد دقيقة.'), { statusCode: 409 });
    for (const e of events) {
      if (e.seq <= from || (e.message as any)?.requestId !== requestId) continue;
      const answer = read(e.message);
      if (answer !== undefined) return answer;
    }
    const left = until - Date.now();
    if (left <= 0) throw Object.assign(new Error('لم يرد الجامع خلال المهلة.'), { statusCode: 409 });
    await new Promise<void>(resolve => {
      const done = () => { clearTimeout(t); wake.off('event', done); resolve(); };
      const t = setTimeout(done, left); wake.on('event', done);
    });
  }
}

export async function poll(clientEpoch: string, after: number, waitMs: number) {
  const pending = () => clientEpoch !== epoch || events.some(e => e.seq > after);
  if (!pending()) await new Promise<void>(resolve => {
    const done = () => { clearTimeout(t); wake.off('event', done); resolve(); };
    const t = setTimeout(done, waitMs); wake.on('event', done);
  });
  // A client from another epoch (first load, or after a restart) starts from now: replaying old replies would confuse it.
  if (clientEpoch !== epoch) return { ok: true, epoch, cursor: seq, reset: Boolean(clientEpoch), messages: [] };
  const fresh = events.filter(e => e.seq > after);
  return { ok: true, epoch, cursor: fresh.at(-1)?.seq ?? after, messages: fresh.map(e => e.message) };
}

export async function disconnect() { signedInAt = 0; ended = null; await resetBrowser(); newEpoch(); owner = ''; }
