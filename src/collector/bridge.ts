import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { getRelay, resetBrowser, trimCenterTabs } from './browser.js';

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
  if (message.response?.step === 'connected') { centerConnected = true; setTimeout(() => void trimCenterTabs(), 15000); }
  else if (typeof message.response?.connected === 'boolean') centerConnected = message.response.connected;
}
function newEpoch() { epoch = randomUUID(); seq = 0; bytes = 0; events = []; centerConnected = false; wake.emit('event'); }

export async function claim(email: string, active = true, now = Date.now()): Promise<boolean> {
  if (owner && owner !== email) {
    // Merely having Rasid open must not lock others out; an in-progress login gets 3 minutes.
    if (now - ownerSeen < (centerConnected ? TAKEOVER_IDLE_MS : 3 * 60 * 1000)) return false;
    owner = email; ownerSeen = now; // take it before awaiting, so two callers cannot both win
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
  const { page } = await getRelay(push, newEpoch);
  await page.evaluate((m: unknown) => window.postMessage(m, '*'), { ...message, __rasidPlatformLookup: true, channel: CHANNEL });
}

export const centerIsConnected = () => centerConnected;

/** Sends one Collector message and resolves with its own reply, for server-side callers. */
export async function ask(type: string, extra: Record<string, unknown> = {}, replyType: string | ((message: any) => unknown) = `${type}-response`, timeoutMs = 60000, idPrefix = 'srv-'): Promise<any> {
  // A function picks the answer out of a stream of messages: it returns undefined until the final one.
  const read = typeof replyType === 'function' ? replyType : (m: any) => m.type === replyType ? m.response ?? null : undefined;
  await getRelay(push, newEpoch); // launching starts a new cursor, so do it before remembering ours
  const requestId = `${idPrefix}${randomUUID()}`, startEpoch = epoch, from = seq, until = Date.now() + timeoutMs;
  await send({ ...extra, type, requestId });
  for (;;) {
    if (epoch !== startEpoch) throw Object.assign(new Error('أُعيد تشغيل المتصفح الداخلي. سجّل دخول المركز من جديد.'), { statusCode: 409 });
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

export async function disconnect() { await resetBrowser(); newEpoch(); owner = ''; }
