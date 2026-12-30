import { existsSync, readdirSync, rmSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from '../config.js';

// Runs the real Collector extension inside a server-side Chromium, instead of re-implementing
// each feature here. The website's messages are handed to the extension's own platform_bridge.js
// on a blank local page (the extension's manifest already matches http://127.0.0.1:8765/*), so
// every feature behaves exactly as it does in the user's Chrome.
const here = path.dirname(fileURLToPath(import.meta.url));
const EXTENSION_DIR = path.resolve(here, '../../collector-extension');
const PROFILE_DIR = path.join(os.tmpdir(), 'rasid-collector-profile');
const RELAY_PORT = 8765;
const CENTER = /^https:\/\/es\.ripc\.gov\.sa\//;

function findChromium(): string | undefined {
  const env = process.env.CHROMIUM_PATH || process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  if (env && existsSync(env)) return env;
  for (const p of ['/usr/bin/chromium', '/usr/bin/chromium-browser']) if (existsSync(p)) return p;
  for (const root of ['/opt/pw-browsers', path.join(os.homedir(), '.cache/ms-playwright')]) {
    try {
      for (const d of readdirSync(root).sort().reverse()) for (const sub of ['chrome-linux64/chrome', 'chrome-linux/chrome']) {
        const p = path.join(root, d, sub);
        if (d.startsWith('chromium') && existsSync(p)) return p;
      }
    } catch { /* not installed there */ }
  }
  return undefined;
}

// Local un-authenticated proxy in front of the Saudi one. Chromium's own proxy credentials do
// not reliably reach requests made by an extension's service worker, so the credentials are
// added here. Only Center hosts leave through Saudi Arabia; everything else goes out directly.
let localProxyUrl: Promise<string> | null = null;
export function startLocalProxy(upstreamUrl: string, username = '', password = ''): Promise<string> {
  const upstream = new URL(upstreamUrl);
  if (upstream.protocol !== 'http:') throw new Error('CENTER_PROXY_SERVER يجب أن يبدأ بـ http://');
  const auth = username ? `Proxy-Authorization: Basic ${Buffer.from(`${username}:${password}`).toString('base64')}\r\n` : '';
  const server = http.createServer((_req, res) => { res.writeHead(405); res.end(); });
  server.on('connect', (req, client, head) => {
    const target = String(req.url || '');
    const i = target.lastIndexOf(':');
    const host = target.slice(0, i), port = Number(target.slice(i + 1)) || 443;
    const viaSaudi = host === 'ripc.gov.sa' || host.endsWith('.ripc.gov.sa');
    const out = viaSaudi ? net.connect(Number(upstream.port) || 80, upstream.hostname) : net.connect(port, host);
    const kill = () => { client.destroy(); out.destroy(); };
    client.on('error', kill); out.on('error', kill); client.on('close', () => out.destroy()); out.on('close', () => client.destroy());
    out.on('connect', () => {
      if (viaSaudi) out.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n${auth}\r\n`);
      else client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) out.write(head);
      out.pipe(client); client.pipe(out);
    });
  });
  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as net.AddressInfo).port}`));
  });
}

let relayServer: Promise<void> | null = null;
function startRelayServer(): Promise<void> {
  return relayServer ??= new Promise((resolve, reject) => {
    const s = http.createServer((_req, res) => { res.setHeader('content-type', 'text/html; charset=utf-8'); res.end('<!doctype html><title>Rasid relay</title>'); });
    s.on('error', e => { relayServer = null; reject(e); });
    s.listen(RELAY_PORT, '127.0.0.1', () => resolve());
  });
}

type Handle = { context: any; page: any };
let current: Promise<Handle> | null = null;

async function launch(onMessage: (m: unknown) => void): Promise<Handle> {
  await startRelayServer();
  const pw: any = await import('playwright-core');
  const chromium = pw.chromium ?? pw.default?.chromium;
  const executablePath = findChromium();
  if (!executablePath) throw new Error('متصفح Chromium غير مثبّت في هذا السيرفر (تحقق من CHROMIUM_PATH).');
  if (config.CENTER_PROXY_SERVER) localProxyUrl ??= startLocalProxy(config.CENTER_PROXY_SERVER, config.CENTER_PROXY_USERNAME, config.CENTER_PROXY_PASSWORD);
  const proxy = localProxyUrl ? { server: await localProxyUrl, bypass: '127.0.0.1' } : undefined;
  const context = await chromium.launchPersistentContext(PROFILE_DIR, {
    executablePath, proxy, headless: false, viewport: { width: 1366, height: 768 }, locale: 'ar-SA', timezoneId: 'Asia/Riyadh',
    ignoreDefaultArgs: ['--disable-extensions'],
    args: ['--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
      `--disable-extensions-except=${EXTENSION_DIR}`, `--load-extension=${EXTENSION_DIR}`]
  });
  try {
    const page = await context.newPage();
    await page.exposeFunction('__rasidRelay', onMessage);
    await page.addInitScript(() => {
      window.addEventListener('message', e => { if (e.source === window && e.data?.__rasidCollectorLookup === true) (window as any).__rasidRelay(e.data); });
    });
    const ready = page.waitForEvent('console', { predicate: (m: any) => m.text() === 'rasid-bridge-ready', timeout: 20000 });
    await page.addInitScript(() => {
      window.addEventListener('message', e => { if (e.data?.type === 'bridge-ready') console.log('rasid-bridge-ready'); });
    });
    await Promise.all([ready, page.goto(`http://127.0.0.1:${RELAY_PORT}/`)]);
    for (const p of context.pages()) if (p !== page && p.url() === 'about:blank') await p.close().catch(() => {});
    return { context, page };
  } catch (e) { await context.close().catch(() => {}); throw e; }
}

export async function getRelay(onMessage: (m: unknown) => void, onLost: () => void, onTabCrash: () => void = () => {}): Promise<Handle> {
  if (!current) {
    const started = launch(onMessage);
    current = started;
    started.then(h => {
      const lost = () => { if (current === started) { current = null; h.context.close().catch(() => {}); onLost(); } };
      h.context.on('close', lost); h.page.on('close', lost); h.page.on('crash', lost);
      const watch = (p: any) => { if (p !== h.page) p.on('crash', () => { crashed.add(p); onTabCrash(); }); };
      h.context.pages().forEach(watch); h.context.on('page', watch);
    }, () => { if (current === started) current = null; });
  }
  return current;
}

const crashed = new WeakSet<object>();
const within = <T>(work: Promise<T>, ms: number): Promise<T | null> => Promise.race([work.catch(() => null), new Promise<null>(r => setTimeout(() => r(null), ms))]);

/** Runs in the Center page: renews a session about to run out through the Center's own refresh address, exactly as its pages do. */
async function renewInPage(earlyMs: number): Promise<'alive' | 'ended' | 'none' | 'retry'> {
  const A = 'logged-in-user-access-token', R = 'logged-in-user-refresh-token';
  const read = (t: string) => { const b = t.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/'); return JSON.parse(decodeURIComponent(escape(atob(b + '='.repeat((4 - b.length % 4) % 4))))); };
  const left = (t: string) => { try { return Number(read(t).exp) * 1000 - Date.now(); } catch { return 0; } };
  const access = localStorage.getItem(A) || '', refresh = localStorage.getItem(R) || '';
  if (!access && !refresh) return 'none';
  if (left(access) > earlyMs) return 'alive';
  if (!refresh) return left(access) > 0 ? 'alive' : 'ended';
  try {
    const r = await fetch('/gateway/idm-main-be/auth/refreshtoken', { credentials: 'include', headers: { 'X-Authorization': refresh } });
    if (r.status === 401 || r.status === 416) {
      if (left(access) > 0) return 'alive'; // still usable for its last minutes
      // The Collector takes a leftover renewal token for a live session, so a refused one must go.
      localStorage.removeItem(A); localStorage.removeItem(R); return 'ended';
    }
    const j: any = r.ok ? await r.json().catch(() => null) : null, token = String(j?.token || '').replace(/^Bearer /i, '');
    if (left(token) <= 0) return 'retry';
    localStorage.setItem(A, token); localStorage.setItem('logged-in-user-parsed-token', JSON.stringify(read(token)));
    if (j.refreshToken) localStorage.setItem(R, String(j.refreshToken));
    return 'alive';
  } catch { return 'retry'; }
}

/** Keeps a signed-in session usable: replaces a Center page that crashed or was lost, and renews the session before it runs out. Never signs in. */
export async function keepCenter(onMessage: (m: unknown) => void, onLost: () => void, onTabCrash: () => void, earlyMs = 10 * 60 * 1000): Promise<'alive' | 'ended' | 'none' | 'retry'> {
  const { context } = await getRelay(onMessage, onLost, onTabCrash);
  let state: 'alive' | 'ended' | 'none' | 'retry' | null = null;
  for (const p of context.pages().filter((x: any) => CENTER.test(x.url())).reverse()) {
    const r = crashed.has(p) ? null : await within<any>(p.evaluate(renewInPage, earlyMs), 25000);
    if (r === null) { await within(p.close(), 5000); continue; }
    if (r !== 'none') return r;
    state = r;
  }
  if (state) return state;
  // No page left, but the browser's own profile still holds the session.
  const page = await context.newPage();
  await page.goto('https://es.ripc.gov.sa/ripc-main/#/registration/main', { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
  const r = CENTER.test(page.url()) ? await within<any>(page.evaluate(renewInPage, earlyMs), 25000) : null;
  if (r === null) { await within(page.close(), 5000); return 'retry'; }
  return r;
}

/** The extension opens a fresh Center tab per login step; keep only the newest one afterwards. */
export async function trimCenterTabs(): Promise<void> {
  const h = await current?.catch(() => null);
  const tabs = (h?.context.pages() ?? []).filter((p: any) => CENTER.test(p.url()));
  for (const p of tabs.slice(0, -1)) await p.close().catch(() => {});
}

/** Ends the Center session completely, so the next account cannot inherit it. */
export async function resetBrowser(): Promise<void> {
  const old = current; current = null;
  const h = await old?.catch(() => null);
  await h?.context.close().catch(() => {});
  rmSync(PROFILE_DIR, { recursive: true, force: true });
}
