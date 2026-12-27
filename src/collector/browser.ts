import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';

// Same Chromium-discovery pattern already used by coordination-pdf.ts (playwright-core +
// the Alpine `chromium` apk package, or a Playwright-managed download as a fallback) — this
// repo's Docker image already knows how to run Chromium, so the collector service reuses
// the exact same container, no base-image change.
function findChromium(): string | undefined {
  const env = process.env.CHROMIUM_PATH || process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  if (env && existsSync(env)) return env;
  for (const p of ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable']) if (existsSync(p)) return p;
  const roots = [process.env.PLAYWRIGHT_BROWSERS_PATH, '/opt/pw-browsers', path.join(process.env.HOME || '/root', '.cache/ms-playwright')].filter(Boolean) as string[];
  for (const r of roots) {
    try {
      for (const d of readdirSync(r).sort().reverse()) {
        for (const sub of ['chrome-linux/chrome', 'chrome-linux/headless_shell']) {
          const p = path.join(r, d, sub);
          if (d.startsWith('chromium') && existsSync(p)) return p;
        }
      }
    } catch { /* ignore */ }
  }
  return undefined;
}

const CENTER_ORIGIN = 'https://es.ripc.gov.sa';
const CENTER_ANCHOR_URL = CENTER_ORIGIN + '/ripc-main/#/registration/login';

// Single persistent browser + single persistent page for the whole process. Unlike the
// Collector extension (which opened a fresh background Center tab per login step, to dodge
// Chrome's own background-tab discarding inside the user's real browser window), this
// service owns a dedicated Chromium process with exactly one page — there is no other
// "foreground" tab competing for it, so none of that tab-discarding/freezing class of bug
// applies here. One page is kept open and reused for the whole process lifetime: the
// Center's session lives in that page's own localStorage, and re-navigating away would
// lose it.
//
// IMPORTANT (operational caveat, not a code bug): this session lives only in this
// process's memory + the page's in-memory localStorage. A redeploy or container restart on
// DigitalOcean App Platform wipes it — the one-time Center login (username/password + OTP,
// or Nafath) will need to be repeated after any restart. There is no persistent volume
// wired up yet to survive that; see README notes for the storageState-persistence TODO.
let browserPromise: Promise<any> | null = null;
let pagePromise: Promise<any> | null = null;

async function launchBrowser(): Promise<any> {
  const pw: any = await import('playwright-core');
  const chromium = pw.chromium ?? pw.default?.chromium;
  const executablePath = findChromium();
  if (!chromium) throw new Error('حزمة playwright-core غير متاحة في هذا السيرفر.');
  if (!executablePath) throw new Error('متصفح Chromium غير مثبّت في هذا السيرفر (تحقق من CHROMIUM_PATH).');
  const proxy = config.CENTER_PROXY_SERVER
    ? { server: config.CENTER_PROXY_SERVER, username: config.CENTER_PROXY_USERNAME, password: config.CENTER_PROXY_PASSWORD }
    : undefined;
  return chromium.launch({ executablePath, headless: true, proxy, args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'] });
}

export async function getCenterPage(): Promise<any> {
  if (!browserPromise) browserPromise = launchBrowser();
  const browser = await browserPromise;
  if (!pagePromise) {
    pagePromise = (async () => {
      const page = await browser.newPage();
      await page.goto(CENTER_ANCHOR_URL, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
      return page;
    })();
  }
  const page = await pagePromise;
  if (page.isClosed()) { pagePromise = null; return getCenterPage(); }
  return page;
}

export async function shutdownBrowser(): Promise<void> {
  try { const page = pagePromise ? await pagePromise.catch(() => null) : null; await page?.close(); } catch { /* ignore */ }
  try { const browser = browserPromise ? await browserPromise.catch(() => null) : null; await browser?.close(); } catch { /* ignore */ }
  pagePromise = null; browserPromise = null;
}

export { CENTER_ORIGIN };
