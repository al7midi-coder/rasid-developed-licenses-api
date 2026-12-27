/* ---- Feature 15 «طلبات التراخيص» (v0.27.57): a durable copy of EVERY permit request of the Center (permit-requests page) inside the Collector's own IndexedDB 'RasidPermitRequests'.
   The fetch itself is a normal vNext job (feature 15 -> source 'v2-permit-requests': list rows only, no detail, no classification), so it has the same retry / stall-recovery / journal / completion rules.
   This module only owns the STORE: plan (dry run) -> apply (write the job's rows) -> read (platform table) -> clear. Pure factory (no chrome.* / indexedDB): every dependency is injected. ---- */
(function (root) {
  'use strict';
  function create(d) {
    const store = d.store, jm = d.jm, now = d.now || (() => Date.now());
    const norm = s => String(s == null ? '' : s).replace(/[ً-ْـ]/g, '').replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').replace(/\s+/g, ' ').trim().toLowerCase();
    const COMPARE = ['حالة الطلب', 'نوع الرخصة', 'تاريخ بدء الحفر', 'اسم المقاول', 'اسم المشروع', 'اسم الجهة المشرفة', 'مدة الرخصة'];
    let mem = null;
    async function load() { if (mem) return mem; const a = await store.allRows(); mem = new Map((a || []).map(r => [r.id, r])); return mem; }

    function rowsOfJob(jobId) {
      const job = jm.jobs.get(String(jobId || ''));
      if (!job || Number(job.feature) !== 15) throw Object.assign(new Error('JOB_NOT_FOUND'), { code: 'JOB_NOT_FOUND' });
      const out = new Map();
      job.runs.forEach(run => { for (const ref of run.state.refs.values()) { const id = String(ref.licenseNumber || ref.rowId || '').trim(); if (!id) continue; out.set(id, { id, requestNumber: id, rowId: String(ref.rowId || ''), fields: { ...(ref.fields || {}) } }); } });
      return { job, rows: [...out.values()] };
    }
    /** a job may be applied only when it is genuinely complete (list end confirmed, remaining 0): never a partial/truncated list */
    function gate(jobId) {
      const st = jm.status(jobId);
      if (st.status !== 'completed' || st.remaining !== 0 || !(st.target > 0)) return { ok: false, error: 'TARGET_NOT_REACHED', status: st.status, target: st.target, processed: st.processed };
      return { ok: true, st };
    }
    async function plan(jobId) {
      const { rows } = rowsOfJob(jobId); const all = await load(); const g = gate(jobId);
      const res = { inserted: 0, updated: 0, unchanged: 0 };
      for (const r of rows) { const e = all.get(r.id); if (!e) { res.inserted++; continue; } const diff = COMPARE.some(k => String(r.fields[k] || '') !== String((e.fields || {})[k] || '')); diff ? res.updated++ : res.unchanged++; }
      return { ok: true, gate: g, counts: { total: rows.length, ...res }, stored: all.size };
    }
    async function apply(jobId) {
      const g = gate(jobId); if (!g.ok) return g;
      const { rows } = rowsOfJob(jobId); const all = await load(); const before = all.size; const t = now();
      const todo = rows.map(r => ({ ...r, jobId: String(jobId), syncedAt: t, firstSeenAt: (all.get(r.id) || {}).firstSeenAt || t }));
      for (let i = 0; i < todo.length; i += 500) { const part = todo.slice(i, i + 500); await store.putRows(part); for (const r of part) all.set(r.id, r); }
      await store.setKv('lastApply', { at: t, jobId: String(jobId), written: todo.length, before, after: all.size });
      return { ok: true, written: todo.length, before, after: all.size, delta: all.size - before };
    }
    async function status() { const all = await load(); return { ok: true, stored: all.size, lastApply: (await store.getKv('lastApply')) || null }; }
    async function clear() { mem = null; await store.clearAll(); return { ok: true }; }
    /** read({page,pageSize,q,status,type,supervisor,sortBy,order,all}) -> {rows,total,stats,facets} (rows flattened: id + Arabic columns) */
    async function read(o) {
      o = o || {}; const all = await load(); const q = norm(o.q || '');
      const flat = r => ({ id: r.id, requestNumber: r.requestNumber, permitId: r.fields['_permitId'] || r.rowId, syncedAt: r.syncedAt, ...Object.fromEntries(Object.entries(r.fields).filter(([k]) => !k.startsWith('_'))) });
      const facets = { statuses: {}, types: {}, supervisors: {} }; const bump = (m, k) => { if (k) m[k] = (m[k] || 0) + 1; };
      let rows = [...all.values()].map(flat); for (const r of rows) { bump(facets.statuses, r['حالة الطلب']); bump(facets.types, r['نوع الرخصة']); bump(facets.supervisors, r['اسم الجهة المشرفة']); }
      rows = rows.filter(r => {
        if (o.status && r['حالة الطلب'] !== o.status) return false; if (o.type && r['نوع الرخصة'] !== o.type) return false; if (o.supervisor && r['اسم الجهة المشرفة'] !== o.supervisor) return false;
        if (q && !norm(Object.values(r).join(' ')).includes(q)) return false; return true; });
      const dkey = r => { const m = String(r['تاريخ الطلب'] || '').match(/^(\d{2})-(\d{2})-(\d{4})$/); return m ? Date.UTC(+m[3], +m[2] - 1, +m[1]) : 0; };
      const key = { number: r => Number(r.requestNumber) || 0, date: dkey }[o.sortBy || 'number'] || (r => Number(r.requestNumber) || 0), dir = o.order === 'asc' ? 1 : -1;
      rows.sort((a, b) => (key(a) - key(b)) * dir);
      const size = Math.max(1, Math.min(2000, Number(o.pageSize) || 50)), page = Math.max(1, Number(o.page) || 1);
      return { ok: true, total: rows.length, stored: all.size, page, pageSize: size, rows: o.all ? rows : rows.slice((page - 1) * size, page * size), facets, lastApply: (await store.getKv('lastApply')) || null };
    }
    return { plan, apply, status, clear, read, _t: { rowsOfJob, gate, load: () => load() } };
  }
  function createMemoryStore() {
    const kv = new Map(), rows = new Map();
    return { async getKv(k) { return kv.get(k); }, async setKv(k, v) { kv.set(k, v); }, async putRows(a) { for (const r of a) rows.set(r.id, r); }, async allRows() { return [...rows.values()]; }, async clearAll() { kv.clear(); rows.clear(); } };
  }
  function createIdbStore(idb) {
    let dbp = null; const open = () => dbp || (dbp = new Promise((res, rej) => { const r = idb.open('RasidPermitRequests', 1); r.onupgradeneeded = () => { const db = r.result; if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv'); if (!db.objectStoreNames.contains('rows')) db.createObjectStore('rows', { keyPath: 'id' }); }; r.onsuccess = () => res(r.result); r.onerror = () => { dbp = null; rej(r.error); }; }));
    const tx = async (names, mode, fn) => { const db = await open(); return new Promise((res, rej) => { const t = db.transaction(names, mode); let out; try { out = fn(t); } catch (e) { rej(e); return; } t.oncomplete = () => res(out && typeof out === 'object' && 'result' in out ? out.result : undefined); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error); }); };
    return { getKv: k => tx('kv', 'readonly', t => t.objectStore('kv').get(k)), setKv: (k, v) => tx('kv', 'readwrite', t => t.objectStore('kv').put(v, k)), putRows: a => tx('rows', 'readwrite', t => { const s = t.objectStore('rows'); for (const r of a) s.put(r); }), allRows: () => tx('rows', 'readonly', t => t.objectStore('rows').getAll()), clearAll: () => tx(['kv', 'rows'], 'readwrite', t => { t.objectStore('kv').clear(); t.objectStore('rows').clear(); }) };
  }
  root.RasidPermitRequests = { create, createMemoryStore, createIdbStore };
})(typeof self !== 'undefined' ? self : globalThis);
