/* ---- Feature 10 «القيود» (v0.27.55): a durable copy of EVERY restriction of the Center (all statuses) inside the Collector's own IndexedDB 'RasidRestrictions'.
   Pure factory (no chrome.* / indexedDB): every dependency is injected (unit-testable with a mocked transport).
   Source: POST /gateway/prmt-be/V2/api/restriction/list (page is 1-based). The list row already carries routes + lengths, supervisor, dates, status -> no per-row detail call.
   The Center sort (restrictionStatusJson) is not unique, so pages can overlap: rows are de-duplicated by id and extra passes (other sort/page size) run until unique == total.
   Dependency («تابع») is decided at READ time from the supervisor names configured in Rasid settings (supMap), never frozen into the store.
   Route geometry (map) is read on demand from the ArcGIS layer RIPCLayers/Restriction (RestrictionMapID = gisMapId). ---- */
(function (root) {
  'use strict';
  function create(d) {
    const CONC = Math.max(1, d.concurrency || 4);
    const now = d.now || (() => Date.now()), sleep = d.sleep || (ms => new Promise(r => setTimeout(r, ms)));
    const store = d.store, URL_LIST = '/gateway/prmt-be/V2/api/restriction/list';
    const PASSES = [{ size: 200, sort: 'restrictionStatusJson,DESC' }, { size: 100, sort: 'restrictionStatusJson,ASC' }, { size: 50, sort: 'restrictionStatusJson,DESC' }, { size: 25, sort: 'restrictionStatusJson,ASC' }];
    let running = null, ctl = { stop: false }, cur = null, mem = null;
    const text = v => { if (v == null) return ''; if (Array.isArray(v)) return [...new Set(v.map(text).filter(Boolean))].join('، '); if (typeof v === 'object') { for (const k of ['descAr', 'partner_name', 'nameAr', 'name_ar', 'ar', 'name']) { const z = text(v[k]); if (z) return z; } return ''; } return String(v).trim(); };
    const obj = v => { if (v && typeof v === 'object') return v; if (typeof v === 'string' && /^\s*[{\[]/.test(v)) { try { return JSON.parse(v); } catch (e) { /* ignore */ } } return null; };
    const num = v => { const n = Number(v); return Number.isFinite(n) ? n : null; };
    const isFatal = e => !!e && (e.fatal || ['CENTER_LOGIN_REQUIRED', 'AUTH_TOKEN_MISSING', 'AUTH_RENEW_TIMEOUT', 'AUTH_RENEW_NOT_EFFECTIVE', 'STOPPED', 'NETWORK'].includes(e.code));
    const stopErr = () => Object.assign(new Error('STOPPED'), { code: 'STOPPED' });

    async function call(req, tries) {
      tries = tries || 4; let last = null;
      for (let a = 0; a < tries; a++) {
        if (ctl.stop) throw stopErr();
        try {
          const token = await d.token();
          const r = await d.request({ ...req, token });
          const st = Number(r && r.status) || 0;
          if (st === 401 || st === 403) { try { await d.onUnauthorized?.(token); } catch (e) { if (isFatal(e)) throw e; } last = Object.assign(new Error('AUTH_' + st), { code: 'AUTH_FAILED', status: st }); await sleep(300 * (a + 1)); continue; }
          if (st === 0 || st === 429 || st >= 500) { last = Object.assign(new Error('HTTP_' + st), { code: 'HTTP_' + st, status: st }); await sleep(Math.min(8000, 600 * Math.pow(2, a))); continue; }
          return r;
        } catch (e) { if (isFatal(e)) throw e; last = e; await sleep(Math.min(8000, 600 * Math.pow(2, a))); }
      }
      throw Object.assign(new Error('NETWORK:' + (last && last.message || '')), { code: 'NETWORK', cause: last });
    }
    async function listPage(page, size, sort) {
      const body = { sort: [sort], restrictionId: null, restrictionEndDate: null, restrictionStartDate: null, requestTypeId: null, restrictionTypeId: null, restrictionRequestStatusId: null, supervisorProfileId: null, streetName: null, district: null, governorate: null, restrictionStatusIds: null, page, pageSize: size };
      const r = await call({ method: 'POST', url: URL_LIST, body }, 4);
      const j = r && r.json, rows = Array.isArray(j && j.data) ? j.data : (Array.isArray(j && j.data && j.data.data) ? j.data.data : null);
      if (!(r && r.status === 200 && rows)) throw Object.assign(new Error('LIST_FAILED:' + (r && r.status)), { code: 'LIST_FAILED', status: r && r.status });
      return { rows, total: Number((j.data && j.data.totalCount) ?? j.totalCount ?? 0) || null };
    }

    function rowOf(x) {
      const sup = obj(x.supervisor) || {}, par = obj(x.partner) || {}, add = obj(x.supervisorAdditional);
      const st = obj(x.restrictionStatusJson) || {}, rq = obj(x.restrictionRequestStatusJson) || {}, rt = obj(x.restrictionRequestTypeJson) || {}, ty = obj(x.restrictionTypeJson) || {};
      const routes = (Array.isArray(x.routeInformationDetailModel) ? x.routeInformationDetailModel : []).map(q => ({
        id: q.id, lineId: q.gisLineId || '', name: text(q.restrictionRouteName), length: num(q.restrictionRouteLength) || 0,
        streets: Array.isArray(q.restrictionStreetsNames) ? q.restrictionStreetsNames.map(text).filter(Boolean) : (q.restrictionStreetsNames ? [text(q.restrictionStreetsNames)] : []),
        district: text(q.district), governorate: text(q.governorate), region: text(obj(q.region) || q.region),
        conditions: (Array.isArray(q.restrictionConditionsTypeJson) ? q.restrictionConditionsTypeJson : []).map(c => text(c && c.descAr)).filter(Boolean)
      }));
      const totalLength = Math.round(routes.reduce((a, q) => a + (q.length || 0), 0) * 100) / 100;
      const uniq = f => [...new Set(routes.flatMap(f).filter(Boolean))];
      const streets = uniq(q => q.streets), districts = uniq(q => [q.district]), governorates = uniq(q => [q.governorate]);
      const sName = text(sup.partner_name), aName = add ? text(add.partner_name || add) : '';
      return {
        id: String(x.id), restrictionNumber: x.restrictionId != null ? String(x.restrictionId) : '', gisMapId: text(x.gisMapId), mapReferenceNumber: text(x.mapReferenceNumber),
        type: text(ty), typeCode: num(ty.code), status: text(st), statusCode: num(st.code), requestStatus: text(rq), requestStatusCode: num(rq.code), requestType: text(rt),
        startDate: text(x.restrictionStartDate), endDate: text(x.restrictionEndDate), period: num(x.restrictionPeriod), reason: text(x.restrictionReason),
        acceptRejectDate: text(x.acceptRejectDate), extendedDate: text(x.extendedDate), isArchived: x.isArchived === true,
        supervisorName: sName, supervisorEmail: text(sup.partner_email), supervisorMobile: text(x.supervisorMobile || sup.mobile_number), supervisorOrg: text(sup.partner_organization_name),
        supervisorAdditionalName: aName, supervisorAdditionalMobile: text(x.supervisorAdditionalMobile),
        partnerName: text(par.partner_name), partnerEmail: text(par.partner_email), partnerMobile: text(par.mobile_number), partnerOrg: text(par.partner_organization_name),
        region: text(obj(x.region) || x.region) || (routes[0] && routes[0].region) || '',
        routeCount: x.routeCount != null ? num(x.routeCount) : routes.length, routes, totalLength, streets, streetText: streets.join('، '), districts, governorates,
        syncedAt: now()
      };
    }

    /* Arabic-tolerant name matching: every token of the configured name must appear in the supervisor name (order/diacritics/ة-ه/أ-ا ignored) */
    const norm = s => String(s == null ? '' : s).replace(/[ً-ْـ]/g, '').replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').replace(/\s+/g, ' ').trim().toLowerCase();
    const tokens = s => norm(s).split(' ').filter(Boolean);
    function matchSupervisor(rowName, cfgName) { const rt = new Set(tokens(rowName)), ct = tokens(cfgName); return ct.length > 0 && rt.size > 0 && ct.every(t => rt.has(t)); }
    function departmentOf(r, supMap) {
      if (!Array.isArray(supMap)) return '';
      for (const m of supMap) { if (!m || !m.name) continue; if (matchSupervisor(r.supervisorName, m.name) || (r.supervisorAdditionalName && matchSupervisor(r.supervisorAdditionalName, m.name))) return String(m.department || '—'); }
      return '';
    }
    function isActive(r, t) {
      if (r.statusCode != null) { if (r.statusCode !== 1) return false; } else if (!/فعال|نشط/.test(r.status)) return false;
      const e = Date.parse(r.endDate); return !(Number.isFinite(e) && e < (t || now()));
    }

    async function load() { if (mem) return mem; const a = await store.allRows(); mem = new Map((a || []).map(r => [r.id, r])); return mem; }
    const view = () => cur ? { ...cur } : null;
    async function persist() { try { await store.setKv('job', cur); } catch (e) { /* ignore */ } }

    async function runJob() {
      const all = await load(); const seen = new Map(); const byStatus = {};
      let total = null, pass = 0;
      cur = { status: 'running', startedAt: now(), updatedAt: now(), total: null, fetched: 0, unique: 0, pass: 0, pages: 0, donePages: 0, error: null, byStatus: {}, incomplete: 0 };
      await persist();
      try {
        for (; pass < PASSES.length; pass++) {
          const P = PASSES[pass]; cur.pass = pass + 1;
          const first = await listPage(1, P.size, P.sort);
          if (first.total) total = first.total; cur.total = total;
          const pages = total ? Math.ceil(total / P.size) : 1; cur.pages = pages; cur.donePages = 0;
          const take = async rows => { const batch = []; for (const x of rows) { if (!x || x.id == null) continue; const r = rowOf(x); const pv = all.get(r.id); if (pv && pv.scopeState && pv.gisMapId === r.gisMapId) { r.scopeState = pv.scopeState; r.scopeDept = pv.scopeDept; r.scopeDist = pv.scopeDist; r.lat = pv.lat; r.lng = pv.lng; r.scopeAt = pv.scopeAt; } seen.set(r.id, r); batch.push(r); } if (batch.length) { await store.putRows(batch); for (const r of batch) all.set(r.id, r); } cur.fetched += rows.length; cur.unique = seen.size; cur.updatedAt = now(); };
          await take(first.rows); cur.donePages = 1;
          let next = 2;
          const worker = async () => { while (!ctl.stop) { const p = next++; if (p > pages) return; const r = await listPage(p, P.size, P.sort); await take(r.rows); cur.donePages++; if ((cur.donePages % 5) === 0) await persist(); } };
          await Promise.all(Array.from({ length: Math.min(CONC, Math.max(1, pages - 1)) }, worker));
          if (ctl.stop) throw stopErr();
          if (!total || seen.size >= total) break;
        }
        for (const r of seen.values()) byStatus[r.status || '—'] = (byStatus[r.status || '—'] || 0) + 1;
        cur.byStatus = byStatus; cur.incomplete = total ? Math.max(0, total - seen.size) : 0;
        cur.status = cur.incomplete ? 'partial' : 'completed'; cur.finishedAt = now(); cur.updatedAt = now(); await persist();
      } catch (e) {
        cur.status = e && e.code === 'STOPPED' ? 'stopped' : 'failed'; cur.error = String(e && e.message || e).slice(0, 200); cur.errorCode = e && e.code || ''; cur.updatedAt = now(); await persist();
      } finally { running = null; }
    }
    async function start(o) {
      if (running) return { ok: true, job: view(), already: true };
      if (o && o.fresh) { await store.clearAll(); mem = null; }
      ctl = { stop: false }; running = runJob(); await sleep(0); return { ok: true, job: view() };
    }
    async function stop() { ctl.stop = true; if (running) { try { await running; } catch (e) { /* ignore */ } } return { ok: true, job: view() }; }
    async function status() {
      const all = await load(); const j = cur || await store.getKv('job') || null;
      return { ok: true, job: j, stored: all.size };
    }
    async function clear() { await stop(); mem = null; cur = null; await store.clearAll(); return { ok: true }; }

    /** read({page,pageSize,supMap,dependentOnly,department,q,active,statusCode,typeCode,district,governorate,street,supervisor,dateFrom,dateTo,minLength,maxLength,ids,sortBy,order})
        -> {rows,total,scope,facets,stats}. scope = rows in scope (all, or dependent only) BEFORE the other filters; facets are computed on it. */
    async function read(o) {
      o = o || {}; const all = await load(); const t = now();
      const dep = o.dependentOnly !== false && Array.isArray(o.supMap) ? true : false;
      let scope = [];
      for (const r of all.values()) { const dp = departmentOf(r, o.supMap); if (dep && !dp) continue; scope.push({ ...r, department: dp, dependent: !!dp, active: isActive(r, t) }); }
      const facets = { statuses: {}, types: {}, districts: {}, governorates: {}, departments: {}, supervisors: {}, scopes: {} };
      const bump = (m, k) => { if (k) m[k] = (m[k] || 0) + 1; };
      for (const r of scope) { bump(facets.statuses, r.status); bump(facets.types, r.type); r.districts.forEach(x => bump(facets.districts, x)); r.governorates.forEach(x => bump(facets.governorates, x)); bump(facets.departments, r.department); bump(facets.supervisors, r.supervisorName); bump(facets.scopes, r.scopeState === 'in' ? r.scopeDept : (r.scopeState ? 'خارج النطاق' : '')); }
      const q = norm(o.q || ''), st = o.street ? norm(o.street) : '';
      const dfrom = o.dateFrom ? Date.parse(o.dateFrom) : NaN, dto = o.dateTo ? Date.parse(o.dateTo) + 86399000 : NaN, idset = Array.isArray(o.ids) && o.ids.length ? new Set(o.ids.map(String)) : null;
      let rows = scope.filter(r => {
        if (idset && !idset.has(r.id) && !idset.has(r.restrictionNumber)) return false;
        if (o.department && r.department !== o.department) return false;
        if (o.scopeDept) { const sd = r.scopeState === 'in' ? r.scopeDept : (r.scopeState ? 'خارج النطاق' : ''); if (sd !== o.scopeDept) return false; }
        if (o.active === true && !r.active) return false; if (o.active === false && r.active) return false;
        if (o.statusCode != null && o.statusCode !== '' && String(r.statusCode) !== String(o.statusCode)) return false;
        if (o.typeCode != null && o.typeCode !== '' && String(r.typeCode) !== String(o.typeCode)) return false;
        if (o.district && !r.districts.includes(o.district)) return false;
        if (o.governorate && !r.governorates.includes(o.governorate)) return false;
        if (o.supervisor && r.supervisorName !== o.supervisor) return false;
        if (st && !norm(r.streetText).includes(st)) return false;
        if (o.minLength != null && o.minLength !== '' && r.totalLength < Number(o.minLength)) return false;
        if (o.maxLength != null && o.maxLength !== '' && r.totalLength > Number(o.maxLength)) return false;
        const s = Date.parse(r.startDate); if (Number.isFinite(dfrom) && !(s >= dfrom)) return false; if (Number.isFinite(dto) && !(s <= dto)) return false;
        if (q && !norm([r.restrictionNumber, r.id, r.supervisorName, r.partnerName, r.partnerOrg, r.streetText, r.districts.join(' '), r.governorates.join(' '), r.reason, r.status, r.type].join(' ')).includes(q)) return false;
        return true;
      });
      const key = { start: r => Date.parse(r.startDate) || 0, end: r => Date.parse(r.endDate) || 0, length: r => r.totalLength, routes: r => r.routeCount || 0, number: r => Number(r.restrictionNumber) || 0 }[o.sortBy || 'start'] || (r => Date.parse(r.startDate) || 0);
      const dir = o.order === 'asc' ? 1 : -1; rows.sort((a, b) => (key(a) - key(b)) * dir || (Number(b.id) - Number(a.id)));
      const stats = { total: all.size, unscoped: scope.filter(r => !r.scopeState && r.gisMapId).length, scope: scope.length, filtered: rows.length, active: rows.filter(r => r.active).length, expired: rows.filter(r => !r.active).length, routes: rows.reduce((a, r) => a + (r.routeCount || 0), 0), length: Math.round(rows.reduce((a, r) => a + r.totalLength, 0) * 100) / 100 };
      const size = Math.max(1, Math.min(2000, Number(o.pageSize) || 50)), page = Math.max(1, Number(o.page) || 1);
      return { ok: true, total: rows.length, page, pageSize: size, rows: o.all ? rows : rows.slice((page - 1) * size, page * size), facets, stats, job: await status().then(s => s.job) };
    }

    async function fetchGeo(ids, out) {
      let failed = 0; const chunks = []; for (let i = 0; i < ids.length; i += 40) chunks.push(ids.slice(i, i + 40));
      let k = 0;
      const worker = async () => { while (true) { const c = chunks[k++]; if (!c) return;
        try {
          const where = 'RestrictionMapID in (' + c.map(x => "'" + x + "'").join(',') + ')';
          const r = await call({ method: 'GET', url: '/gateway/arcgis/rest/services/RIPCLayers/Restriction/FeatureServer/0/query?f=json&where=' + encodeURIComponent(where) + '&outFields=RestrictionMapID,RestrictionLineID,PathLength&returnGeometry=true&outSR=4326&resultRecordCount=2000' }, 3);
          const fs = (r && r.json && r.json.features) || [];
          for (const f of fs) { const a = f.attributes || {}, id = String(a.RestrictionMapID || ''); if (!id) continue; (out[id] = out[id] || []).push({ lineId: a.RestrictionLineID || '', length: num(a.PathLength), paths: (f.geometry && f.geometry.paths) || [] }); }
        } catch (e) { if (isFatal(e) && e.code !== 'NETWORK') throw e; failed += c.length; } } };
      await Promise.all(Array.from({ length: Math.min(3, chunks.length) }, worker));
      return failed;
    }
    function samplePoints(feats) {
      const pts = []; for (const f of feats || []) for (const p of (f.paths || [])) { if (!p || !p.length) continue; const n = p.length, take = Math.min(n, 4); for (let i = 0; i < take; i++) { const c = p[take === 1 ? 0 : Math.round(i * (n - 1) / (take - 1))]; if (c && Number.isFinite(c[0]) && Number.isFinite(c[1])) pts.push({ lat: c[1], lng: c[0] }); } }
      return pts.slice(0, 24);
    }
    /** scope({ids,force,limit}) -> classifies the restriction route (sample points of its ArcGIS line) with the Collector's spatial classifier:
        scopeState 'in' (scopeDept = the matched sub-department scope), 'outside' (no scope within its threshold) or 'nogeo' (no route geometry). Incremental + persisted. */
    async function scope(o) {
      o = o || {}; if (!d.classify) return { ok: false, error: 'NO_CLASSIFIER' };
      const all = await load(); ctl = ctl.stop ? { stop: false } : ctl;
      const idset = Array.isArray(o.ids) && o.ids.length ? new Set(o.ids.map(String)) : null;
      const target = [...all.values()].filter(r => (!idset || idset.has(r.id)) && r.gisMapId && (o.force || !r.scopeState));
      const part = target.slice(0, Math.max(1, Math.min(600, Number(o.limit) || 240))); const geo = {};
      if (part.length) await fetchGeo([...new Set(part.map(r => r.gisMapId))], geo);
      const out = [];
      for (const r of part) {
        const feats = geo[r.gisMapId], pts = samplePoints(feats);
        if (!pts.length) { if (feats === undefined) continue; r.scopeState = 'nogeo'; r.scopeDept = ''; r.scopeDist = null; r.scopeAt = now(); out.push(r); continue; }
        let best = null, near = null;
        for (const p of pts) { let c = null; try { c = await d.classify({ lat: p.lat, lng: p.lng }); } catch (e) { c = null; } if (!c) continue; const dist = Number.isFinite(Number(c.distance)) ? Number(c.distance) : null;
          if (c.dependency === 'تابع' && c.department) { if (!best || (dist != null && (best.dist == null || dist < best.dist))) best = { dept: String(c.department), dist }; } else if (dist != null && (near == null || dist < near)) near = dist; }
        r.lat = Math.round(pts.reduce((a, p) => a + p.lat, 0) / pts.length * 1e6) / 1e6; r.lng = Math.round(pts.reduce((a, p) => a + p.lng, 0) / pts.length * 1e6) / 1e6;
        if (best) { r.scopeState = 'in'; r.scopeDept = best.dept; r.scopeDist = best.dist; } else { r.scopeState = 'outside'; r.scopeDept = ''; r.scopeDist = near; }
        r.scopeAt = now(); out.push(r);
      }
      if (out.length) await store.putRows(out);
      const remaining = [...all.values()].filter(r => (!idset || idset.has(r.id)) && r.gisMapId && !r.scopeState).length;
      return { ok: true, done: out.length, remaining, total: target.length };
    }

    /** geometry({gisMapIds}) -> {geometry:{gisMapId:[{lineId,length,paths:[[ [lng,lat],... ]]}]}} read from the Center ArcGIS layer (same gateway/auth). */
    async function geometry(o) {
      const ids = [...new Set(((o && o.gisMapIds) || []).map(String).filter(x => /^[\w\-]+$/.test(x)))].slice(0, 1500); const out = {}; let failed = 0;
      const chunks = []; for (let i = 0; i < ids.length; i += 40) chunks.push(ids.slice(i, i + 40));
      let k = 0; ctl = ctl.stop ? { stop: false } : ctl;
      const worker = async () => { while (true) { const c = chunks[k++]; if (!c) return;
        try {
          const where = 'RestrictionMapID in (' + c.map(x => "'" + x + "'").join(',') + ')';
          const r = await call({ method: 'GET', url: '/gateway/arcgis/rest/services/RIPCLayers/Restriction/FeatureServer/0/query?f=json&where=' + encodeURIComponent(where) + '&outFields=RestrictionMapID,RestrictionLineID,PathLength&returnGeometry=true&outSR=4326&resultRecordCount=2000' }, 3);
          const fs = (r && r.json && r.json.features) || [];
          for (const f of fs) { const a = f.attributes || {}, id = String(a.RestrictionMapID || ''); if (!id) continue; (out[id] = out[id] || []).push({ lineId: a.RestrictionLineID || '', length: num(a.PathLength), paths: (f.geometry && f.geometry.paths) || [] }); }
        } catch (e) { if (isFatal(e) && e.code !== 'NETWORK') throw e; failed += c.length; } } };
      await Promise.all(Array.from({ length: Math.min(3, chunks.length) }, worker));
      return { ok: true, geometry: out, requested: ids.length, found: Object.keys(out).length, failed };
    }

    async function autoResume(canResume) {
      try { const j = await store.getKv('job'); if (!j || j.status !== 'running' || running) return; for (let i = 0; i < 30; i++) { let ok = false; try { ok = canResume ? await canResume() : true; } catch (e) { ok = false; } if (ok) break; await sleep(10000); } await start({}); } catch (e) { /* ignore */ }
    }
    return { start, stop, status, read, geometry, scope, clear, autoResume, _t: { rowOf, matchSupervisor, departmentOf, isActive, norm, load: () => load() } };
  }
  function createMemoryStore() {
    const kv = new Map(), rows = new Map();
    return { async getKv(k) { return kv.get(k); }, async setKv(k, v) { kv.set(k, v); }, async putRows(a) { for (const r of a) rows.set(r.id, r); }, async allRows() { return [...rows.values()]; }, async clearAll() { kv.clear(); rows.clear(); } };
  }
  function createIdbStore(idb) {
    let dbp = null; const open = () => dbp || (dbp = new Promise((res, rej) => { const r = idb.open('RasidRestrictions', 1); r.onupgradeneeded = () => { const db = r.result; if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv'); if (!db.objectStoreNames.contains('rows')) db.createObjectStore('rows', { keyPath: 'id' }); }; r.onsuccess = () => res(r.result); r.onerror = () => { dbp = null; rej(r.error); }; }));
    const tx = async (names, mode, fn) => { const db = await open(); return new Promise((res, rej) => { const t = db.transaction(names, mode); let out; try { out = fn(t); } catch (e) { rej(e); return; } t.oncomplete = () => res(out && typeof out === 'object' && 'result' in out ? out.result : undefined); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error); }); };
    return { getKv: k => tx('kv', 'readonly', t => t.objectStore('kv').get(k)), setKv: (k, v) => tx('kv', 'readwrite', t => t.objectStore('kv').put(v, k)), putRows: a => tx('rows', 'readwrite', t => { const s = t.objectStore('rows'); for (const r of a) s.put(r); }), allRows: () => tx('rows', 'readonly', t => t.objectStore('rows').getAll()), clearAll: () => tx(['kv', 'rows'], 'readwrite', t => { t.objectStore('kv').clear(); t.objectStore('rows').clear(); }) };
  }
  root.RasidRestrictions = { create, createMemoryStore, createIdbStore };
})(typeof self !== 'undefined' ? self : globalThis);
