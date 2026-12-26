import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EventEmitter } from 'node:events';
import { getCenterPage } from './browser.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCRIPTS_DIR = path.join(__dirname, '..', 'collector-scripts');

// Same three files the Collector extension injects into its hidden Center tab (MAIN
// world), vendored as-is into this repo — see src/collector-scripts/README (none of them
// use any chrome.* extension API, confirmed before vendoring, so they run unmodified here).
// KEEP IN SYNC MANUALLY: whenever al7midi-coder/Rasid's collector files change, re-copy
// these three here and redeploy, or they'll drift from the extension's own behavior.
const SCRIPT_FILES = ['passive_inject.js', 'center_api_registry.js', 'feature11_comprehensive_update_patch.js'];

let injectedForPage: any = null;

async function ensureScriptsInjected(page: any) {
  if (injectedForPage === page) {
    const already = await page.evaluate(() => Boolean((window as any).__RASID_FEATURE11_RUN__)).catch(() => false);
    if (already) return;
  }
  for (const file of SCRIPT_FILES) {
    const content = readFileSync(path.join(SCRIPTS_DIR, file), 'utf8');
    await page.addScriptTag({ content });
  }
  injectedForPage = page;
}

// Fan-out hub: the website's SSE subscribers (see routes/collector.ts) attach to this one
// emitter. Feature 11's onProgress events (type:'page'|'source-done', same shape the
// extension already emits to the website) are relayed through it unchanged.
export const feature11Progress = new EventEmitter();
feature11Progress.setMaxListeners(50);

let feature11Running = false;
let feature11LastResult: any = null;
let feature11LastError: string | null = null;
let progressExposed = false;

export function feature11Status() {
  return { running: feature11Running, lastResult: feature11LastResult, lastError: feature11LastError };
}

export async function startFeature11(sourceKeys?: string[]) {
  if (feature11Running) return { ok: false, error: 'عملية جلب ميزة 11 شغّالة أصلاً.' };
  const page = await getCenterPage();
  await ensureScriptsInjected(page);
  if (!progressExposed) {
    await page.exposeFunction('__rasidReportProgress__', (ev: any) => { feature11Progress.emit('event', ev); });
    progressExposed = true;
  }
  feature11Running = true; feature11LastError = null;
  feature11Progress.emit('event', { type: 'run-start', sourceKeys: sourceKeys || null });
  // Run detached (don't block the HTTP response on a multi-minute fetch) — the caller
  // polls feature11Status()/subscribes to the SSE stream for progress instead.
  (async () => {
    try {
      const result = await page.evaluate(
        async (keys: string[] | undefined) => (window as any).__RASID_FEATURE11_RUN__((window as any).__rasidReportProgress__, keys),
        sourceKeys
      );
      feature11LastResult = result;
      feature11Progress.emit('event', { type: 'run-complete', result });
    } catch (e: any) {
      feature11LastError = String(e?.message || e);
      feature11Progress.emit('event', { type: 'run-error', error: feature11LastError });
    } finally {
      feature11Running = false;
    }
  })();
  return { ok: true, started: true };
}
