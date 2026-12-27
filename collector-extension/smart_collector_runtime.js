(()=>{
'use strict';

if (globalThis.__RASID_SMART_COLLECTOR_RUNTIME__) return;
globalThis.__RASID_SMART_COLLECTOR_RUNTIME__ = true;

const STATE_KEY = 'rasidSmartStandaloneCollectorV268';
const RESET_KEY = 'rasidSmartStandaloneCollectorResetV268';
const SETTINGS_KEY = 'rasidCollectorSpatialSettingsV1';
const SETTINGS_DB = 'RasidCollectorSettingsDB';
const TELEMETRY_DB = 'RasidSmartCollectorTelemetryV268';
const AFFILIATED_SHEET = 'التراخيص التابعة';
const CHANNEL = 'RASID_SMART_COLLECTOR_V268';

const ports = new Set();
const queues = new Map();
let stateMutex = Promise.resolve();
let routeDepartmentCache = null;

const FULL_SOURCES = [
  {
    key: 'owner', workerId: 'A', sourceId: 'v2-permits-owner',
    label: 'المطورة - جهة مالكة',
    url: 'https://es.ripc.gov.sa/ripc-main/#/permits-v2/main/permits-list',
    concurrency: 44, active: true
  },
  {
    key: 'coordinator', workerId: 'B', sourceId: 'v2-permits-coordinator',
    label: 'المطورة - جهة منسقة',
    url: 'https://es.ripc.gov.sa/ripc-main/#/permits-v2/main/permits-list',
    concurrency: 52, active: false
  },
  {
    key: 'legacy', workerId: 'C', sourceId: 'v1-permits',
    label: 'التراخيص القديمة',
    url: 'https://es.ripc.gov.sa/ripc-main/#/permits/main/permits-list',
    concurrency: 32, active: false
  }
];

const PROCESSING_LABELS = {
  A: 'المطورة - تحت معالجة الجهة المالكة',
  B: 'المطورة - تحت معالجة الجهة المشرفة',
  C: 'القديمة - تحت معالجة الجهة المشرفة'
};

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const now = () => Date.now();
const n = value => Number(value || 0);
const clean = value => String(value ?? '').trim();
const norm = value => clean(value)
  .replace(/[\u064B-\u065F\u0670]/g, '')
  .replace(/ـ/g, '')
  .replace(/[أإآ]/g, 'ا')
  .replace(/ة/g, 'ه')
  .replace(/ى/g, 'ي')
  .replace(/\s+/g, ' ');

function emptyGroup(label) {
  return {
    label,
    target: 0,
    completed: 0,
    dependent: 0,
    newCount: 0,
    status: 'جاهز',
    startedAt: 0,
    updatedAt: 0,
    error: ''
  };
}

function freshState() {
  return {
    schemaVersion: 1,
    version: '0.26.9',
    cleanSession: true,
    localCount: 0,
    updatedAt: now(),
    modes: {
      full: {
        status: 'جاهز',
        runId: '',
        groups: {
          owner: emptyGroup(FULL_SOURCES[0].label),
          coordinator: emptyGroup(FULL_SOURCES[1].label),
          legacy: emptyGroup(FULL_SOURCES[2].label)
        }
      },
      processing: {
        status: 'جاهز',
        runId: '',
        groups: {
          A: emptyGroup(PROCESSING_LABELS.A),
          B: emptyGroup(PROCESSING_LABELS.B),
          C: emptyGroup(PROCESSING_LABELS.C)
        }
      },
      emergency: {
        status: 'جاهز',
        runId: '',
        groups: {
          emergency: emptyGroup('الرخص الطارئة')
        }
      }
    }
  };
}

async function readState() {
  const saved = (await chrome.storage.local.get(STATE_KEY))[STATE_KEY];
  return saved?.schemaVersion === 1 ? saved : freshState();
}

function broadcast(state) {
  for (const port of [...ports]) {
    try {
      port.postMessage({ type: 'STATE', state });
    } catch {
      ports.delete(port);
    }
  }
}

async function mutateState(mutator) {
  const work = stateMutex.then(async () => {
    const current = await readState();
    const next = await mutator(structuredClone(current)) || current;
    next.updatedAt = now();
    try {
      next.localCount = typeof count === 'function' ? await count() : n(next.localCount);
    } catch {}
    await chrome.storage.local.set({ [STATE_KEY]: next });
    broadcast(next);
    return next;
  });
  stateMutex = work.catch(() => {});
  return work;
}

function modeStatus(groups) {
  const list = Object.values(groups || {});
  if (!list.length) return 'جاهز';
  if (list.every(x => x.status === 'مكتمل')) return 'مكتمل';
  if (list.every(x => ['مكتمل', 'مكتمل جزئياً', 'متعثر'].includes(x.status))) return 'مكتمل جزئياً';
  if (list.some(x => /جاري|تحديد/.test(String(x.status || '')))) return 'جاري الجلب';
  return 'جاري التجهيز';
}

async function patchGroup(mode, key, patch) {
  return mutateState(state => {
    const group = state.modes?.[mode]?.groups?.[key];
    if (!group) return state;
    Object.assign(group, patch, { updatedAt: now() });
    state.modes[mode].status = modeStatus(state.modes[mode].groups);
    return state;
  });
}

async function beginMode(mode, labels) {
  const runId = `${mode.toUpperCase()}-${now()}-${Math.random().toString(36).slice(2, 7)}`;
  await mutateState(state => {
    state.modes[mode] = {
      status: 'جاري التجهيز',
      runId,
      startedAt: now(),
      groups: Object.fromEntries(
        Object.entries(labels).map(([key, label]) => [
          key,
          { ...emptyGroup(label), status: 'جاري تحديد العدد', startedAt: now() }
        ])
      )
    };
    return state;
  });
  return runId;
}

function openTelemetryDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(TELEMETRY_DB, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains('seen')) {
        request.result.createObjectStore('seen', { keyPath: 'key' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function markUnique(runId, groupKey, type, licenseIds) {
  const ids = [...new Set((licenseIds || []).map(clean).filter(Boolean))];
  if (!ids.length) return 0;
  const db = await openTelemetryDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('seen', 'readwrite');
    const store = tx.objectStore('seen');
    let added = 0;
    for (const licenseId of ids) {
      const key = `${runId}:${groupKey}:${type}:${licenseId}`;
      const get = store.get(key);
      get.onsuccess = () => {
        if (!get.result) {
          store.put({ key, at: now() });
          added++;
        }
      };
    }
    tx.oncomplete = () => resolve(added);
    tx.onerror = () => reject(tx.error);
  });
}

async function clearTelemetry() {
  return new Promise(resolve => {
    const request = indexedDB.deleteDatabase(TELEMETRY_DB);
    request.onsuccess = request.onerror = request.onblocked = () => resolve();
  });
}

function openSettingsDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(SETTINGS_DB, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains('layers')) {
        request.result.createObjectStore('layers', { keyPath: 'id' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function getRoutesLayer() {
  const db = await openSettingsDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('layers', 'readonly');
    const request = tx.objectStore('layers').get('routes');
    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => reject(request.error);
  });
}

function departmentFromText(text) {
  const value = norm(text);
  if (/نقل عام/.test(value)) return 'محاور النقل العام';
  if (/جسور|انفاق/.test(value)) return 'الجسور والأنفاق';
  if (/محاور رئيس|طرق العقد|سنترلاين|طريق رئيس/.test(value)) return 'المحاور الرئيسية';
  return '';
}

async function routeDepartmentMap() {
  if (routeDepartmentCache) return routeDepartmentCache;
  const routes = await getRoutesLayer().catch(() => null);
  const map = new Map();
  for (const feature of routes?.geojson?.features || []) {
    const props = feature?.properties || {};
    const routeName = clean(
      props['اسم الطريق'] || props.roadName || props.routeName || props.name || props.Name || ''
    );
    const sourceFile = clean(props._rasidSourceFile || '');
    const explicit = clean(
      props['الادارة'] || props['الإدارة'] || props.department || props.Department || ''
    );
    const department = explicit || departmentFromText(`${sourceFile} ${routeName}`);
    if (routeName && department) map.set(norm(routeName), department);
  }
  routeDepartmentCache = map;
  return map;
}

async function departmentForRoute(routeName) {
  const direct = departmentFromText(routeName);
  if (direct) return direct;
  const map = await routeDepartmentMap();
  const wanted = norm(routeName);
  if (map.has(wanted)) return map.get(wanted);
  for (const [name, department] of map) {
    if (name && wanted && (name.includes(wanted) || wanted.includes(name))) return department;
  }
  return '';
}

function coordinateOf(fields) {
  if (typeof parseLicenseCoordinate_ === 'function') {
    try {
      const parsed = parseLicenseCoordinate_(fields?.['إحداثيات الموقع']);
      if (parsed) return parsed;
    } catch {}
  }
  const nums = (clean(fields?.['إحداثيات الموقع']).match(/[-+]?\d+(?:\.\d+)?/g) || [])
    .map(Number)
    .filter(Number.isFinite);
  if (nums.length < 2) return null;
  let lat = nums[0], lon = nums[1];
  if (Math.abs(lat) > 90 && Math.abs(lon) <= 90) [lat, lon] = [lon, lat];
  return Number.isFinite(lat) && Number.isFinite(lon) ? { lat, lon } : null;
}

async function classifyAffiliation(fields) {
  const coordinate = coordinateOf(fields);
  if (!coordinate) return { dependent: false, reason: 'لا توجد إحداثيات صالحة' };
  const nearest = await nearestScopeDistance_(coordinate);
  const actualDistance = Number(nearest?.actualDistanceM);
  const threshold = Number(nearest?.configuredThresholdM || 50);
  if (nearest?.outsideAdminScope) {
    return { dependent: false, reason: 'خارج نطاق الإدارة' };
  }
  if (!Number.isFinite(actualDistance) || actualDistance > threshold) {
    return { dependent: false, reason: 'أبعد من مسافة المطابقة', actualDistance, threshold };
  }
  const department = await departmentForRoute(nearest?.roadName || '');
  return {
    dependent: true,
    department,
    routeName: clean(nearest?.roadName),
    actualDistance,
    threshold,
    reason: `مطابقة مكانية تلقائية ضمن ${actualDistance.toFixed(1)}م`
  };
}

function locationFor(session, event) {
  if (session?.smartMode && session?.smartGroup) {
    return { mode: session.smartMode, key: session.smartGroup };
  }
  if (session?.emergencyCollection) return { mode: 'emergency', key: 'emergency' };
  if (session?.parentProcessingJobId) return { mode: 'processing', key: String(session.workerId || '') };
  if (session?.parentFullJobId) return { mode: 'full', key: String(session.fullGroupKey || '') };
  if (clean(event?.source?.id || event?.sourceId) === 'emergency-unblocking') {
    return { mode: 'emergency', key: 'emergency' };
  }
  return null;
}

function terminalStatus(event) {
  if (event?.type === 'worker-source-done') return event.partial ? 'مكتمل جزئياً' : 'مكتمل';
  if (event?.type === 'done') return 'مكتمل';
  if (event?.type === 'partial-complete') return 'مكتمل جزئياً';
  if (event?.type === 'error') return 'متعثر';
  return '';
}

function queueKey(runId, mode, key) {
  return `${runId}:${mode}:${key}`;
}

function enqueueAffiliation(runId, mode, key, items) {
  const id = queueKey(runId, mode, key);
  const previous = queues.get(id) || Promise.resolve();
  const next = previous
    .then(() => processDetails(runId, mode, key, items))
    .catch(async error => {
      await patchGroup(mode, key, { error: String(error?.message || error) });
    });
  queues.set(id, next);
  return next;
}

async function processDetails(runId, mode, key, items) {
  const processedIds = [];
  const dependentIds = [];
  const records = [];

  for (const item of items || []) {
    const licenseNumber = clean(item?.licenseNumber || item?.details?.['رقم الرخصة']);
    if (!licenseNumber) continue;
    processedIds.push(licenseNumber);
    const fields = { ...(item?.details || {}), 'رقم الرخصة': licenseNumber };
    const result = await classifyAffiliation(fields);
    if (!result.dependent) continue;

    fields['التبعية'] = 'تابع';
    if (result.department) fields['الادارة'] = result.department;
    fields['الحالة'] = clean(fields['الحالة'] || 'تحت الإجراء');
    fields['السبب'] = result.reason;
    fields['المسار المطابق'] = result.routeName || '';
    fields['المسافة عن المسار - متر'] = Number(result.actualDistance.toFixed(2));

    records.push({
      licenseNumber,
      fields,
      meta: {
        section: `smart-${mode}-${key}`,
        lastSeenAt: new Date().toISOString()
      }
    });
    dependentIds.push(licenseNumber);
  }

  const addedProcessed = await markUnique(runId, key, 'processed', processedIds);
  if (addedProcessed) {
    await mutateState(state => {
      const group = state.modes?.[mode]?.groups?.[key];
      if (group) {
        group.completed += addedProcessed;
        group.status = 'جاري الجلب';
      }
      return state;
    });
  }

  if (!records.length) return;

  let lastError = '';
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      for (let offset = 0; offset < records.length; offset += 25) {
        const response = await googleSheetPost({
          action: 'upsertAffiliatedFast',
          sheetName: AFFILIATED_SHEET,
          records: records.slice(offset, offset + 25)
        }, { timeoutMs: 90000 });
        if (!response?.ok) throw new Error(response?.error || 'تعذر تحديث شيت التراخيص التابعة');
      }
      lastError = '';
      break;
    } catch (error) {
      lastError = String(error?.message || error);
      if (attempt < 3) await sleep(800 * attempt);
    }
  }
  if (lastError) throw new Error(lastError);

  const addedDependent = await markUnique(runId, key, 'dependent', dependentIds);
  if (addedDependent) {
    await mutateState(state => {
      const group = state.modes?.[mode]?.groups?.[key];
      if (group) group.dependent += addedDependent;
      return state;
    });
  }
}

async function updateTelemetry(session, event) {
  const location = locationFor(session, event);
  if (!location) return;
  const current = await readState();
  const modeState = current.modes?.[location.mode];
  const groupState = modeState?.groups?.[location.key];
  if (!modeState?.runId || !groupState) return;

  const target = Math.max(n(groupState.target), n(event?.targetCount ?? event?.total));
  const patch = {};
  if (target) {
    patch.target = target;
    if (groupState.status === 'جاري تحديد العدد') patch.status = 'جاري الجلب';
  }
  if (event?.newCount !== undefined) {
    patch.newCount = Math.max(n(groupState.newCount), n(event.newCount));
  }
  await patchGroup(location.mode, location.key, patch);

  // Feature 5 owns a read-only streaming preview and Feature 6 remains strictly
  // fetch-then-classify.  Neither path may use the legacy smart writer while
  // its source pages are still being fetched.
  const feature56Fetch=Boolean(session?.parentFullJobId||session?.emergencyCollection);
  if (!feature56Fetch && event?.type === 'details' && Array.isArray(event.items) && event.items.length) {
    enqueueAffiliation(modeState.runId, location.mode, location.key, event.items);
  }

  const terminal = terminalStatus(event);
  if (terminal) {
    const pending = queues.get(queueKey(modeState.runId, location.mode, location.key));
    if (pending) await pending;
    const finalState = await readState();
    const finalGroup = finalState.modes?.[location.mode]?.groups?.[location.key];
    await patchGroup(location.mode, location.key, {
      status: terminal,
      completed: Math.max(n(finalGroup?.completed), n(event?.processedCount ?? event?.completed))
    });
  }
}

async function startFull() {
  const runId = await beginMode('full', Object.fromEntries(FULL_SOURCES.map(x => [x.key, x.label])));
  await patchPlatformJob_(runId, {
    platformTabId: null,
    centerTabId: null,
    createdAt: now(),
    status: 'discovering',
    fullCollection: true,
    feature5: true,
    smartStandalone: true,
    fullGroups: Object.fromEntries(FULL_SOURCES.map(x => [x.key, {
      label: x.label, total: 0, completed: 0, dependent: 0, newCount: 0, status: 'discovering'
    }])),
    _stageCache: { 1: new Map(), 2: new Map() }
  });

  const results = await Promise.all(FULL_SOURCES.map(async cfg => {
    const childJobId = `${runId}:${cfg.key}`;
    try {
      const center = await createDedicatedCenterTab_(`smart-full:${childJobId}`, { active: cfg.active });
      await patchPlatformJob_(childJobId, {
        platformTabId: null,
        centerTabId: center.id,
        parentFullJobId: runId,
        fullGroupKey: cfg.key,
        workerId: cfg.workerId,
        sourceId: cfg.sourceId,
        smartMode: 'full',
        smartGroup: cfg.key,
        smartStandalone: true,
        createdAt: now(),
        status: 'discovering',
        _stageCache: { 1: new Map(), 2: new Map() }
      });

      const prime = await globalThis.RasidFeature5FullCollectorPatch.navigateWorkerTab(center, cfg);
      const target = n(prime?.apiContext?.totalCount || prime?.totalCount);
      if (target) await patchGroup('full', cfg.key, { target, status: 'جاري الجلب' });

      const launched = await smartLaunchDirect_({
        platformCollectorJobId: childJobId,
        stagedPlatformMode: true,
        initialConcurrency: cfg.concurrency,
        detailConcurrency: 12,
        centerTabId: center.id,
        multiJob: true,
        onlySourceIds: [cfg.sourceId],
        localLicenseIds: [],
        localDetailReadyIds: [],
        workerId: cfg.workerId,
        requestId: childJobId,
        sourceId: cfg.sourceId
      });
      if (!launched?.ok) throw new Error(launched?.error || 'تعذر بدء الجلب');
      await patchPlatformJob_(childJobId, { status: 'running' });
      return { ok: true, key: cfg.key };
    } catch (error) {
      await patchGroup('full', cfg.key, { status: 'متعثر', error: String(error?.message || error) });
      return { ok: false, key: cfg.key, error: String(error?.message || error) };
    }
  }));

  return { ok: results.some(x => x.ok), runId, results };
}

async function startProcessing() {
  const labels = Object.fromEntries(
    processingWorkerConfig.map(cfg => [cfg.workerId, PROCESSING_LABELS[cfg.workerId] || cfg.workerType])
  );
  const runId = await beginMode('processing', labels);
  const core = globalThis.RasidWorkerSupervisorCore;
  const parent = {
    jobId: runId,
    platformTabId: null,
    status: 'starting',
    startedAt: now(),
    updatedAt: now(),
    smartStandalone: true,
    workers: {}
  };
  processingSupervisors.set(runId, parent);

  for (const cfg of processingWorkerConfig) {
    const childJobId = `${runId}:${cfg.workerId}`;
    parent.workers[cfg.workerId] = core.createWorker({
      jobId: runId,
      workerId: cfg.workerId,
      workerType: cfg.workerType,
      source: { id: cfg.sourceId },
      section: cfg.section,
      filter: { status: cfg.filter, statusFieldPath: cfg.statusFieldPath },
      concurrency: 10,
      status: 'discovering',
      sessionState: 'opening',
      requestId: childJobId,
      maxRecoveryTabs: 1,
      recoveryCooldown: 15000
    });
  }

  const results = await Promise.all(processingWorkerConfig.map(async cfg => {
    const childJobId = `${runId}:${cfg.workerId}`;
    const worker = parent.workers[cfg.workerId];
    try {
      const center = await createDedicatedCenterTab_(`smart-processing:${childJobId}`, { active: false });
      platformCollectorSessions.set(childJobId, {
        platformTabId: null,
        centerTabId: center.id,
        parentProcessingJobId: runId,
        workerId: cfg.workerId,
        requestId: childJobId,
        smartMode: 'processing',
        smartGroup: cfg.workerId,
        smartStandalone: true,
        createdAt: now(),
        status: 'running',
        _stageCache: { 1: new Map(), 2: new Map() }
      });

      const primed = await primeProcessingCenterTab_(center.id, cfg);
      if (!primed?.ok) throw new Error('تعذر تجهيز مسار التراخيص تحت الإجراء');
      parent.workers[cfg.workerId] = core.patchWorker(worker, { status: 'running', sessionState: 'connected' });

      const launched = await smartLaunchDirect_({
        platformCollectorJobId: childJobId,
        stagedPlatformMode: true,
        initialConcurrency: 10,
        detailConcurrency: 12,
        centerTabId: center.id,
        multiJob: true,
        onlySourceIds: [cfg.sourceId],
        processingFilter: cfg.filter,
        localLicenseIds: [],
        localDetailReadyIds: [],
        workerId: cfg.workerId,
        requestId: childJobId,
        sourceId: cfg.sourceId
      });
      if (!launched?.ok) throw new Error(launched?.error || 'تعذر بدء العامل');
      return { ok: true, key: cfg.workerId };
    } catch (error) {
      parent.workers[cfg.workerId] = core.patchWorker(worker, {
        status: 'failed', sessionState: 'failed', lastError: String(error?.message || error)
      });
      await patchGroup('processing', cfg.workerId, {
        status: 'متعثر', error: String(error?.message || error)
      });
      return { ok: false, key: cfg.workerId, error: String(error?.message || error) };
    }
  }));

  parent.status = results.every(x => !x.ok) ? 'failed' : 'running';
  await persistPlatformJobs_();
  await persistProcessingSupervisors_();
  return { ok: results.some(x => x.ok), runId, results };
}

async function startEmergency() {
  const runId = await beginMode('emergency', { emergency: 'الرخص الطارئة' });
  try {
    const api = globalThis.RasidFeature6ApiFirstPatch;
    if (!api?.prepareEmergencyTab) throw new Error('محرك الطوارئ غير جاهز');

    const tab = await chrome.tabs.create({ url: api.EMERGENCY_URL, active: false });
    if (!await api.waitEmergencyDocumentReady(tab.id, 30000)) {
      throw new Error('تأخر تحميل صفحة التراخيص الطارئة');
    }

    await patchPlatformJob_(runId, {
      platformTabId: null,
      centerTabId: tab.id,
      createdAt: now(),
      status: 'discovering',
      emergencyCollection: true,
      smartMode: 'emergency',
      smartGroup: 'emergency',
      smartStandalone: true,
      source: 'emergency-unblocking',
      filter: 'ترخيص طارئ',
      filterMode: 'api-permitType-1',
      _stageCache: { 1: new Map(), 2: new Map() }
    });

    const prepared = await api.prepareEmergencyTab(tab.id);
    const context = prepared?.apiContext;
    const prime = prepared?.prime;
    if (!context?.ready || !context?.filterVerified) {
      throw new Error(prime?.error || 'تعذر التقاط API التراخيص الطارئة permitType=1');
    }

    const target = n(context.totalCount || prime?.totalCount);
    await patchGroup('emergency', 'emergency', { target, status: 'جاري الجلب' });
    globalThis.RasidFeature5FullCollectorPatch?.registerLearnedBaseline?.(runId, []);

    const launched = await smartLaunchDirect_({
      platformCollectorJobId: runId,
      stagedPlatformMode: true,
      initialConcurrency: 40,
      detailConcurrency: 12,
      centerTabId: tab.id,
      multiJob: true,
      onlySourceIds: ['emergency-unblocking'],
      localLicenseIds: [],
      localDetailReadyIds: [],
      verifiedEmergencyPrime: true,
      emergencyFilterMode: 'api-permitType-1',
      sourceId: 'emergency-unblocking'
    });
    if (!launched?.ok) throw new Error(launched?.error || 'تعذر بدء جلب الطوارئ');

    await patchPlatformJob_(runId, {
      status: 'running',
      apiContext: context,
      primeResult: prime,
      emergency: {
        total: target,
        completed: 0,
        dependent: 0,
        newCount: 0,
        status: 'running',
        startedAt: now()
      }
    });
    return { ok: true, runId, total: target };
  } catch (error) {
    await patchGroup('emergency', 'emergency', {
      status: 'متعثر', error: String(error?.message || error)
    });
    return { ok: false, runId, error: String(error?.message || error) };
  }
}

async function startAll() {
  const results = await Promise.allSettled([
    startFull(),
    startProcessing(),
    startEmergency()
  ]);
  return {
    ok: results.some(x => x.status === 'fulfilled' && x.value?.ok),
    results: results.map(x => x.status === 'fulfilled' ? x.value : {
      ok: false,
      error: String(x.reason || '')
    })
  };
}

function anyModeRunning(state) {
  return Object.values(state?.modes || {}).some(mode => /جاري/.test(String(mode?.status || '')));
}

async function clearCollectorLicenseCache_() {
  if (typeof dbOpen !== 'function') return false;
  const db = await dbOpen();
  const stores = ['licenses', 'details', 'progress'].filter(name => db.objectStoreNames.contains(name));
  if (!stores.length) return true;
  return await new Promise((resolve, reject) => {
    const tx = db.transaction(stores, 'readwrite');
    for (const name of stores) tx.objectStore(name).clear();
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error || new Error('COLLECTOR_CACHE_CLEAR_FAILED'));
    tx.onabort = () => reject(tx.error || new Error('COLLECTOR_CACHE_CLEAR_ABORTED'));
  });
}

async function resetLocalHistory() {
  const current = await readState();
  if (anyModeRunning(current)) {
    return { ok: false, error: 'لا يمكن تنظيف القاعدة المحلية أثناء وجود جلب يعمل. انتظر اكتمال المهام أولاً.' };
  }
  await clearCollectorLicenseCache_();
  await clearTelemetry();
  routeDepartmentCache = null;
  const next = freshState();
  await chrome.storage.local.set({
    [STATE_KEY]: next,
    [RESET_KEY]: { done: true, version: '0.26.9', at: now() }
  });
  broadcast(next);
  return { ok: true };
}

async function resetOldHistoryOnce() {
  const reset = (await chrome.storage.local.get(RESET_KEY))[RESET_KEY];
  if (reset?.done && reset.version === '0.26.9') return;
  await clearCollectorLicenseCache_();
  await clearTelemetry();
  routeDepartmentCache = null;
  const next = freshState();
  await chrome.storage.local.set({
    [STATE_KEY]: next,
    [RESET_KEY]: { done: true, version: '0.26.9', at: now() }
  });
  broadcast(next);
}

function installPlatformTap() {
  if (typeof platformCollectorSend !== 'function') return false;
  if (platformCollectorSend.__smartStandaloneV268) return true;
  const original = platformCollectorSend;
  const wrapped = async function(jobId, event) {
    const session = platformCollectorSessions.get(String(jobId || ''));
    const result = await original(jobId, event);
    if (event?.type === 'source-checkpoint' || event?.type === 'source-request-heartbeat') return result;
    try {
      await updateTelemetry(session, event || {});
    } catch (error) {
      console.warn('smart collector telemetry', error);
    }
    return result;
  };
  wrapped.__smartStandaloneV268 = true;
  platformCollectorSend = wrapped;
  return true;
}

async function handleCommand(message) {
  switch (String(message?.cmd || '')) {
    case 'STATE': return readState();
    case 'START_FULL': return startFull();
    case 'START_PROCESSING': return startProcessing();
    case 'START_EMERGENCY': return startEmergency();
    case 'START_ALL': return startAll();
    case 'RESET_LOCAL_HISTORY': return resetLocalHistory();
    default: return { ok: false, error: 'أمر غير معروف' };
  }
}

chrome.runtime.onConnect.addListener(port => {
  if (port.name !== CHANNEL) return;
  ports.add(port);
  port.onDisconnect.addListener(() => ports.delete(port));
  readState().then(state => port.postMessage({ type: 'STATE', state })).catch(() => {});
  port.onMessage.addListener(message => {
    handleCommand(message)
      .then(result => port.postMessage({ type: 'RESULT', requestId: message?.requestId, result }))
      .catch(error => port.postMessage({
        type: 'RESULT',
        requestId: message?.requestId,
        result: { ok: false, error: String(error?.message || error) }
      }));
  });
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes[SETTINGS_KEY]) routeDepartmentCache = null;
});

const boot = async () => {
  if (!installPlatformTap()) {
    setTimeout(boot, 50);
    return;
  }
  try {
    await resetOldHistoryOnce();
  } catch (error) {
    console.warn('smart collector one-time reset', error);
  }
  try {
    broadcast(await readState());
  } catch {}
};
setTimeout(boot, 0);

})();
