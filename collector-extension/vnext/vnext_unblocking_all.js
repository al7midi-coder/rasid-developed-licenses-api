/* ---- «جميع طلبات رفع الحظر» (v0.27.52): a durable copy of EVERY unblocking request of the Center (all statuses, all types) inside the Collector's own
   IndexedDB 'RasidUnblockingAll'. Pure factory (no chrome.* / indexedDB): every dependency is injected, so it can be unit-tested with a mocked transport.
   Phase 1 «list»   : reads the Center list page by page (newest id first, resumable); a quick refresh only re-reads the newest pages + the open statuses.
   Phase 2 «blockers»: the blocking supervisor (اسم مشرف الحظر) exists only in the request detail, once per blocking (blockingId): resolved in the background, newest first,
                      and written to every row of that blocking. Never blocks the list. ---- */
(function (root) {
  'use strict';
  function create(d) {
    const PAGE = 100, CONC = Math.max(1, d.concurrency || 4), DCONC = Math.max(1, d.detailConcurrency || 4);
    const now = d.now || (() => Date.now()), sleep = d.sleep || (ms => new Promise(r => setTimeout(r, ms)));
    const store = d.store, SORT = ['permitUnblockingStatusId,ASC'], OPEN = new Set([1, 2]);
    let running = null, ctl = { stop: false }, cur = null, mem = null, memIdx = null;
    const AR = '٠١٢٣٤٥٦٧٨٩';
    const enDigits = v => String(v == null ? '' : v).replace(/[٠-٩]/g, c => String(AR.indexOf(c)));
    const numOf = v => { if (v == null || v === '') return null; const n = Number(enDigits(v).replace(/[^\d.\-]/g, '')); return Number.isFinite(n) ? n : null; };
    const text = v => { if (v == null) return ''; if (Array.isArray(v)) return [...new Set(v.map(text).filter(Boolean))].join('، '); if (typeof v === 'object') { for (const k of ['descAr', 'nameAr', 'name_ar', 'name']) { const z = text(v[k]); if (z) return z; } return ''; } return String(v).trim(); };
    const isFatal = e => !!e && (e.fatal || e.code === 'CENTER_LOGIN_REQUIRED' || e.code === 'AUTH_TOKEN_MISSING' || e.code === 'AUTH_RENEW_TIMEOUT' || e.code === 'AUTH_RENEW_NOT_EFFECTIVE' || e.code === 'STOPPED' || e.code === 'NETWORK');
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
    let ptVariant = 0, lastBad = '';
    async function listPage(page, statusId, sort) {
      const mk = v => { const b = { page, pageSize: PAGE, sort: sort || SORT, unBlockingId: null, projectName: null, ownerPartner: null, contractorProfileId: null, intersectionType: null, permitId: null, streetName: null, submissionStartDate: null, submissionEndDate: null, governorate: null, neighborhood: null, permitUnblockingStatusId: statusId == null ? null : statusId }; if (v === 0) b.permitType = null; return b; };
      const order = ptVariant === 0 ? [0, 1] : [1, 0];
      let res = null;
      for (const v of order) {
        const r = await call({ method: 'POST', url: '/gateway/prmt-be/V2/api/unblocking/permit/list', body: mk(v) }, 2);
        const j = r && r.json, rows = Array.isArray(j && j.data) ? j.data : (Array.isArray(j && j.data && j.data.data) ? j.data.data : null);
        if (r && r.status === 200 && rows) { ptVariant = v; const total = Number((j.data && j.data.totalCount) ?? j.totalCount ?? 0) || null; return { ok: true, rows, total, pages: total ? Math.ceil(total / PAGE) : null }; }
        lastBad = 'HTTP ' + (r && r.status) + ' ' + JSON.stringify(j || '').slice(0, 160); res = { ok: false, status: r && r.status, rows: [], total: null };
      }
      return res;
    }
    const detailOf = id => call({ method: 'GET', url: '/gateway/prmt-be/V2/api/unblocking/permit/' + encodeURIComponent(id) });

    function statusOf(x) { const sj = (x && (x.permitunBlockingStatusJson || x.statusJson)) || {}; const idv = x && x.permitUnblockingStatusId != null ? x.permitUnblockingStatusId : sj.id; const code = sj.code != null ? numOf(sj.code) : (idv != null ? numOf(idv) : null); return { code, text: text(sj.descAr) }; }
    function rowOf(x, prev) {
      const st = statusOf(x), c = x.contractor || {}, sup = x.supervisor || {}, pr = x.projectRequest || {}, po = pr.projectOwner || {}, ty = x.permitType;
      const r = {
        id: String(x.id), blockingId: x.blockingId != null ? x.blockingId : null, permitId: x.permitId != null ? x.permitId : null,
        licenseNumber: String(x.permitRequestId || '').trim(), statusCode: st.code, status: st.text, typeCode: ty && typeof ty === 'object' ? numOf(ty.code) : numOf(ty), typeText: text(ty),
        submittedAt: String(x.unBlockingDate || ''), contractor: text(c.consumer_company_name || c.consumer_name).slice(0, 200),
        owner: text(po.partner_organization_name || sup.partner_organization_name).slice(0, 200), supervisor: text(sup.partner_name).slice(0, 160), supervisorOrg: text(sup.partner_organization_name).slice(0, 200),
        project: text(pr.project_name).slice(0, 300), rejectionReason: text(x.rejectionReason || x.ripcRejectionReason).slice(0, 300), updatedAt: now()
      };
      r.blockerName = ''; r.blockerOrg = ''; r.blockerDone = false;
      if (prev && prev.blockerDone && String(prev.blockingId) === String(r.blockingId)) { r.blockerName = prev.blockerName || ''; r.blockerOrg = prev.blockerOrg || ''; r.blockerDone = true; }
      if (prev && prev.info) r.info = prev.info;
      return r;
    }
    function blockerFrom(dd) {
      const bs = ((dd && dd.blockingRequestDetailModel) || {}).supervisor || {};
      let name = text(bs.partner_name || bs.name || bs.supervisorName), org = text(bs.partner_organization_name);
      if (!name) { const f = dd && dd.fields; if (f && f['الجهات الحاضرة'] && f['الجهات الحاضرة'] !== 'لايوجد') name = text(f['الجهات الحاضرة']); }
      return { name, org };
    }


    /* ---- full request information (one request detail = permit + excavation + route + supervisors) ---- */
    const jparse = v => { if (typeof v !== 'string') return v; try { return JSON.parse(v); } catch (e) { return null; } };
    const uniq = a => [...new Set(a.map(x => String(x == null ? '' : x).trim()).filter(Boolean))];
    function infoFrom(dd, row) {
      const pm = (dd && dd.permitDetailModel) || {}, ex = pm.excavationDetails || {}, wp = pm.workPath || {}, rs = Array.isArray(pm.tblPermitRoutesDtos) ? pm.tblPermitRoutesDtos : [];
      let m = {}; try { m = (d.mapFields && d.mapFields(dd)) || {}; } catch (e) { m = {}; }
      const sts = []; for (const r of rs) { const si = jparse(r.streetInfo || r.streetInfos); (Array.isArray(si) ? si : (si && typeof si === 'object' ? [si] : [])).forEach(y => sts.push(y || {})); }
      const c0 = rs.length && Array.isArray(rs[0].coordinates) ? rs[0].coordinates[0] : null;
      let lat = c0 ? Number(c0.y) : null, lng = c0 ? Number(c0.x) : null;
      if (!(Number.isFinite(lat) && lat) || !(Number.isFinite(lng) && lng)) { const q = rs[0] && (rs[0].yCoordinate != null ? rs[0] : null); lat = q ? Number(q.yCoordinate) : null; lng = q ? Number(q.xCoordinate) : null; }
      const sup = (dd && dd.supervisor && typeof dd.supervisor === 'object') ? dd.supervisor : {}, bl = (dd && dd.blockingRequestDetailModel) || {}, bsp = bl.supervisor || {};
      const o = {
        project: text(m['اسم المشروع'] || (pm.project && (pm.project.name || pm.project.project_name))), work: text(m['وصف العمل'] || ex.description), consultant: text(m['اسم الاستشاري']),
        district: text(m['الحي'] || wp.district), street: text(m['اسم الشارع']), governorate: uniq(rs.map(r => text(r.governorate))).join('، '),
        lat: Number.isFinite(lat) && lat ? lat : null, lng: Number.isFinite(lng) && lng ? lng : null,
        pathLength: m['طول الرخصة'] != null ? m['طول الرخصة'] : null, pathWidth: m['عرض المسار'] != null ? m['عرض المسار'] : null, streetWidth: uniq(sts.map(y => y.streetWidth)).join('، '),
        licenseClass: text(pm.permitClassification), permitRequestDate: text(pm.permitRequestDate), digStart: text(ex.excavationStartDate), digMethod: text(ex.excavationMethods || m['وصف طريقة الحفر']), digEnd: text(ex.excavationEndDate),
        pathType: text(ex.excavationPathTypeDto), digType: text(m['نوع الحفر'] || ex.excavationTypes), subService: text(m['نوع الخدمة الفرعية'] || ex.subserviceTypes),
        supervisorMobile: text(sup.mobile_number || sup.mobile || sup.partner_mobile), supervisorId: text(sup.partner_profile_id || sup.partner_id),
        blockerMobile: text(bsp.mobile_number || bsp.mobile || bl.supervisorMobile), blockerId: text(bsp.partner_profile_id || bl.supervisorUserId), permitStatus: text(pm.permitStatus)
      };
      if (row && !o.supervisorMobile) { /* list row supervisor has the name only */ }
      return o;
    }
    async function fillRow(rep, dd, withBlocker) {
      const info = infoFrom(dd, rep); rep.info = info;
      if (withBlocker && !rep.blockerDone) { const b = blockerFrom(dd); const ids = memIdx.get(String(rep.blockingId)) || [rep.id]; const out = []; for (const id of ids) { const r = mem.get(id); if (!r) continue; r.blockerName = b.name; r.blockerOrg = b.org; r.blockerDone = true; out.push(r); } return out; }
      return [rep];
    }

    async function load() {
      if (mem) return mem;
      const all = await store.allRows(); mem = new Map(); memIdx = new Map();
      for (const r of all) { mem.set(String(r.id), r); const k = String(r.blockingId); if (r.blockingId != null) { let a = memIdx.get(k); if (!a) memIdx.set(k, a = []); a.push(String(r.id)); } }
      return mem;
    }
    async function upsert(rows) {
      await load(); const out = [];
      for (const x of rows) {
        const prev = mem.get(String(x.id)), r = rowOf(x, prev);
        if (prev && prev.statusCode === r.statusCode && prev.status === r.status && prev.blockerDone === r.blockerDone && prev.contractor === r.contractor && prev.owner === r.owner) { continue; }
        mem.set(r.id, r); out.push(r);
        if (r.blockingId != null) { const k = String(r.blockingId); let a = memIdx.get(k); if (!a) memIdx.set(k, a = []); if (a.indexOf(r.id) < 0) a.push(r.id); }
      }
      if (out.length) await store.putRows(out);
      return out.length;
    }
    const getMeta = async () => (await store.getKv('meta')) || {};
    const patchMeta = async p => { const m = { ...(await getMeta()), ...p }; await store.setKv('meta', m); return m; };

    function view() {
      if (!cur) return null;
      const lp = cur.pagesTotal ? Math.min(1, cur.pagesDone / cur.pagesTotal) : 0, bp = cur.blkTotal ? Math.min(1, cur.blkDone / cur.blkTotal) : (cur.phase === 'blockers' ? 0 : 0);
      const ip = cur.infoTotal ? Math.min(1, cur.infoDone / cur.infoTotal) : 0;
      const percent = cur.state === 'done' ? 100 : cur.phase === 'info' ? Math.round(90 + 10 * ip) : cur.phase === 'blockers' || cur.phase === 'done' ? Math.round(60 + 30 * bp) : Math.round(60 * lp);
      return { state: cur.state, phase: cur.phase, mode: cur.mode, message: cur.message, percent, total: cur.total, listed: cur.listed, pagesDone: cur.pagesDone, pagesTotal: cur.pagesTotal, blockersDone: cur.blkDone, blockersTotal: cur.blkTotal, infoDone: cur.infoDone || 0, infoTotal: cur.infoTotal || 0, errors: cur.errors, startedAt: cur.startedAt, finishedAt: cur.finishedAt || null, reason: cur.reason || '' };
    }
    async function pool(items, n, fn) {
      let i = 0; const errs = [];
      async function w() { while (i < items.length) { if (ctl.stop) return; const my = i++; try { await fn(items[my], my); } catch (e) { if (isFatal(e)) throw e; errs.push(e); } } }
      await Promise.all(Array.from({ length: Math.min(n, items.length) }, w));
      return errs;
    }

    async function phaseList(mode, meta) {
      cur.phase = 'list'; cur.message = 'قراءة قائمة الطلبات من المركز…';
      const first = await listPage(1, null);
      if (!first.ok) throw Object.assign(new Error('LIST_FAILED ' + lastBad), { code: first.status === 401 || first.status === 403 ? 'CENTER_LOGIN_REQUIRED' : 'NETWORK' });
      cur.total = first.total || first.rows.length; await upsert(first.rows);
      const pages = first.pages || 1;
      const full = mode === 'full';
      const doneSet = new Set(full && meta.listRunId && meta.pagesDone && !meta.fresh ? meta.pagesDone : []); doneSet.add(1);
      const want = [];
      if (full) { for (let p = 2; p <= pages; p++) if (!doneSet.has(p)) want.push(p); cur.pagesTotal = pages; cur.pagesDone = doneSet.size; }
      else { for (let p = 2; p <= Math.min(pages, 6); p++) want.push(p); cur.pagesTotal = Math.min(pages, 6); cur.pagesDone = 1; }
      cur.listed = (await load()).size;
      let sinceSave = 0;
      const errs = await pool(want, CONC, async p => {
        const r = await listPage(p, null); if (!r.ok) throw Object.assign(new Error('PAGE_' + p), { code: 'PAGE' });
        await upsert(r.rows); doneSet.add(p); cur.pagesDone = full ? doneSet.size : cur.pagesDone + 1; cur.listed = mem.size;
        cur.message = 'قراءة قائمة الطلبات: صفحة ' + cur.pagesDone + ' من ' + cur.pagesTotal;
        if (full && ++sinceSave >= 8) { sinceSave = 0; await patchMeta({ pagesDone: [...doneSet] }); }
      });
      cur.errors += errs.length;
      if (full) { if (errs.length || ctl.stop) { await patchMeta({ pagesDone: [...doneSet], listRunId: meta.listRunId || String(now()) }); if (ctl.stop) throw stopErr(); } else { await patchMeta({ pagesDone: [], listRunId: '', fullDoneAt: now(), total: cur.total }); } }
      if (!full) {
        /* quick: re-read the open statuses completely (new / under Center processing), then check the stored open rows that left those lists */
        const seen = new Set();
        for (const sid of OPEN) {
          const f = await listPage(1, sid); if (!f.ok) continue; f.rows.forEach(x => seen.add(String(x.id))); await upsert(f.rows);
          const np = f.pages || 1, ps = []; for (let p = 2; p <= np; p++) ps.push(p);
          cur.message = 'تحديث الطلبات المفتوحة…';
          await pool(ps, CONC, async p => { const r = await listPage(p, sid); if (r.ok) { r.rows.forEach(x => seen.add(String(x.id))); await upsert(r.rows); } });
        }
        await load();
        const gone = [...mem.values()].filter(r => OPEN.has(r.statusCode) && !seen.has(r.id)).slice(0, 600);
        let n = 0; cur.message = 'مراجعة الطلبات التي تغيّرت حالتها…';
        await pool(gone, DCONC, async r => { const x = await detailOf(r.id); const dd = x && x.json && x.json.data; if (dd && dd.id != null) { await upsert([dd]); n++; } });
        await patchMeta({ quickDoneAt: now(), total: cur.total });
      }
      cur.listed = (await load()).size;
    }

    async function phaseBlockers() {
      cur.phase = 'blockers'; await load();
      const need = new Map(); // blockingId -> newest request id (open statuses first)
      const prio = r => (OPEN.has(r.statusCode) ? 1e12 : 0) + (numOf(r.id) || 0);
      for (const r of mem.values()) { if (r.blockingId == null || r.blockerDone) continue; const k = String(r.blockingId), o = need.get(k); if (!o || prio(r) > prio(o)) need.set(k, r); }
      const all = new Set(); for (const r of mem.values()) if (r.blockingId != null) all.add(String(r.blockingId));
      const todo = [...need.values()].sort((a, b) => prio(b) - prio(a));
      cur.blkTotal = all.size; cur.blkDone = all.size - todo.length; let sinceFlush = 0, pend = [];
      const flush = async () => { if (pend.length) { const p = pend; pend = []; await store.putRows(p); } };
      cur.message = todo.length ? 'استخراج مشرف الحظر من تفاصيل الطلبات…' : 'مشرفو الحظر مستخرجون لكل الطلبات.';
      let fails = 0;
      const errs = await pool(todo, DCONC, async rep => {
        const x = await detailOf(rep.id); const dd = x && x.json && x.json.data;
        if (!dd) { if (++fails > 30 && fails > cur.blkDone * 0.05 + 30) throw Object.assign(new Error('DETAIL_FAILS'), { code: 'NETWORK' }); throw Object.assign(new Error('NO_DETAIL'), { code: 'DETAIL' }); }
        const b = blockerFrom(dd); try { rep.info = infoFrom(dd, rep); } catch (e) { /* keep going */ }
        for (const id of memIdx.get(String(rep.blockingId)) || [rep.id]) { const r = mem.get(id); if (!r) continue; r.blockerName = b.name; r.blockerOrg = b.org; r.blockerDone = true; pend.push(r); }
        cur.blkDone++; cur.message = 'استخراج مشرف الحظر: ' + cur.blkDone + ' من ' + cur.blkTotal;
        if (++sinceFlush >= 40) { sinceFlush = 0; await flush(); }
      });
      await flush(); cur.errors += errs.length;
      if (ctl.stop) throw stopErr();
      await patchMeta({ blockersAt: now() });
    }


    async function phaseInfo() {
      cur.phase = 'info'; await load();
      const prio = r => (OPEN.has(r.statusCode) ? 1e12 : 0) + (numOf(r.id) || 0);
      const todo = [...mem.values()].filter(r => !r.info).sort((a, b) => prio(b) - prio(a));
      cur.infoTotal = mem.size; cur.infoDone = mem.size - todo.length; let since = 0, pend = [];
      const flush = async () => { if (pend.length) { const p = pend; pend = []; await store.putRows(p); } };
      cur.message = todo.length ? 'جلب بيانات الطلبات الكاملة…' : 'بيانات الطلبات مكتملة.';
      let fails = 0;
      const errs = await pool(todo, DCONC, async rep => {
        const x = await detailOf(rep.id); const dd = x && x.json && x.json.data;
        if (!dd) { if (++fails > 40 && fails > cur.infoDone * 0.05 + 40) throw Object.assign(new Error('DETAIL_FAILS'), { code: 'NETWORK' }); throw Object.assign(new Error('NO_DETAIL'), { code: 'DETAIL' }); }
        (await fillRow(rep, dd, true)).forEach(r => pend.push(r));
        cur.infoDone++; cur.message = 'جلب بيانات الطلبات الكاملة: ' + cur.infoDone + ' من ' + cur.infoTotal;
        if (++since >= 40) { since = 0; await flush(); }
      });
      await flush(); cur.errors += errs.length;
      if (ctl.stop) throw stopErr();
      await patchMeta({ infoAt: now() });
    }
    /* on-demand: make sure these request ids have their full information (used by the Excel export), return it */
    async function enrich(o) {
      o = o || {}; await load();
      const ids = (Array.isArray(o.ids) ? o.ids : []).map(String).slice(0, 400), need = ids.map(i => mem.get(i)).filter(r => r && !r.info);
      let pend = [], bad = 0;
      await pool(need, 6, async rep => {
        try { const x = await detailOf(rep.id); const dd = x && x.json && x.json.data; if (!dd) { bad++; return; } (await fillRow(rep, dd, true)).forEach(r => pend.push(r)); } catch (e) { if (isFatal(e) && e.code !== 'NETWORK') throw e; bad++; }
      });
      if (pend.length) await store.putRows(pend);
      const out = {}; for (const i of ids) { const r = mem.get(i); if (r && r.info) out[i] = { ...r.info, blockerMobile: r.info.blockerMobile }; }
      return { ok: true, info: out, missing: ids.length - Object.keys(out).length, failed: bad };
    }

    async function run(mode, o) {
      ctl = { stop: false }; mem = null; memIdx = null;
      const meta = await getMeta(); const auto = mode === 'auto' || !mode;
      const hasData = !!meta.fullDoneAt; const m = o && o.fresh ? 'full' : auto ? (hasData ? 'quick' : 'full') : (mode === 'full' ? 'full' : 'quick');
      if (o && o.fresh) { await store.clearAll(); await store.setKv('meta', {}); meta.pagesDone = []; meta.fresh = true; }
      cur = { state: 'running', phase: 'list', mode: m, message: 'بدء الجلب…', total: 0, listed: 0, pagesDone: 0, pagesTotal: 0, blkDone: 0, blkTotal: 0, errors: 0, startedAt: now() };
      await patchMeta({ running: true, mode: m, startedAt: cur.startedAt });
      try {
        await phaseList(m, meta); await phaseBlockers(); await phaseInfo();
        cur.state = 'done'; cur.phase = 'done'; cur.message = 'اكتمل جلب كل الطلبات.'; cur.finishedAt = now();
        await patchMeta({ running: false, doneAt: now(), lastError: '' });
      } catch (e) {
        const code = e && e.code || '';
        cur.finishedAt = now();
        if (code === 'STOPPED') { cur.state = 'stopped'; cur.message = 'تم الإيقاف — يستأنف من حيث توقف.'; await patchMeta({ running: false }); }
        else { cur.state = 'stalled'; cur.reason = code === 'CENTER_LOGIN_REQUIRED' || code === 'AUTH_TOKEN_MISSING' || code === 'AUTH_RENEW_TIMEOUT' || code === 'AUTH_RENEW_NOT_EFFECTIVE' ? 'LOGIN' : (code || 'ERROR'); cur.message = cur.reason === 'LOGIN' ? 'سجّل الدخول إلى المركز لاستكمال الجلب.' : 'تعثّر الجلب (' + (e && e.message || code) + ') — سيستأنف تلقائيًا.'; await patchMeta({ running: false, lastError: String(e && e.message || code) }); }
      } finally { running = null; }
      return view();
    }
    async function start(o) {
      o = o || {};
      if (running) return { ok: true, already: true, job: view() };
      running = run(o.mode, o); running.catch(() => { });
      await sleep(30);
      return { ok: true, job: view() };
    }
    async function stop() { ctl.stop = true; if (running) { try { await running; } catch (e) { /* ignore */ } } return { ok: true, job: view() }; }
    async function status() {
      const meta = await getMeta(); if (!mem) { try { await load(); } catch (e) { /* ignore */ } }
      let rows = 0, blk = 0, open = 0; if (mem) { rows = mem.size; for (const r of mem.values()) { if (r.blockerDone) blk++; if (OPEN.has(r.statusCode)) open++; } }
      return { ok: true, job: view(), meta: { total: meta.total || 0, fullDoneAt: meta.fullDoneAt || null, quickDoneAt: meta.quickDoneAt || null, doneAt: meta.doneAt || null, running: !!meta.running, lastError: meta.lastError || '' }, stored: mem ? { rows, blockers: blk, open } : null };
    }
    async function read(o) {
      o = o || {}; await load();
      const all = [...mem.values()].sort((a, b) => (numOf(b.id) || 0) - (numOf(a.id) || 0));
      const size = Math.max(1, Math.min(8000, Number(o.pageSize) || 4000)), page = Math.max(1, Number(o.page) || 1);
      const meta = await getMeta();
      return { ok: true, total: all.length, page, pageSize: size, pages: Math.ceil(all.length / size) || 1, rows: all.slice((page - 1) * size, page * size).map(r => { const { info, ...rest } = r; rest.hasInfo = !!info; return rest; }), meta: { total: meta.total || 0, fullDoneAt: meta.fullDoneAt || null, doneAt: meta.doneAt || null, running: !!meta.running }, job: view() };
    }
    async function clear() { await stop(); mem = null; memIdx = null; cur = null; await store.clearAll(); return { ok: true }; }
    async function autoResume(canResume) {
      if (running) return; const meta = await getMeta();
      if (!meta.running) return;
      try { if (canResume && !(await canResume())) return; } catch (e) { /* ignore */ }
      return start({ mode: meta.mode || 'auto' });
    }
    return { start, stop, status, read, enrich, clear, autoResume, _t: { rowOf, blockerFrom, statusOf, load, idle: () => running || Promise.resolve() } };
  }
  function createMemoryStore() {
    const kv = new Map(), rows = new Map(); const cl = v => v === undefined ? v : JSON.parse(JSON.stringify(v));
    return { getKv: async k => cl(kv.get(k)), setKv: async (k, v) => { kv.set(k, cl(v)); }, putRows: async a => { for (const r of a) rows.set(String(r.id), cl(r)); }, allRows: async () => [...rows.values()].map(cl), clearAll: async () => { kv.clear(); rows.clear(); }, _rows: rows, _kv: kv };
  }
  function createIdbStore(idb) {
    let dbp = null; const open = () => dbp || (dbp = new Promise((res, rej) => { const r = idb.open('RasidUnblockingAll', 1); r.onupgradeneeded = () => { const db = r.result; if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv'); if (!db.objectStoreNames.contains('rows')) db.createObjectStore('rows', { keyPath: 'id' }); }; r.onsuccess = () => res(r.result); r.onerror = () => { dbp = null; rej(r.error); }; }));
    const tx = async (names, mode, fn) => { const db = await open(); return new Promise((res, rej) => { const t = db.transaction(names, mode); let out; try { out = fn(t); } catch (e) { rej(e); return; } t.oncomplete = () => res(out && typeof out === 'object' && 'result' in out ? out.result : undefined); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error); }); };
    return { getKv: k => tx('kv', 'readonly', t => t.objectStore('kv').get(k)), setKv: (k, v) => tx('kv', 'readwrite', t => t.objectStore('kv').put(v, k)), putRows: a => tx('rows', 'readwrite', t => { const s = t.objectStore('rows'); for (const r of a) s.put(r); }), allRows: () => tx('rows', 'readonly', t => t.objectStore('rows').getAll()), clearAll: () => tx(['kv', 'rows'], 'readwrite', t => { t.objectStore('kv').clear(); t.objectStore('rows').clear(); }) };
  }
  root.RasidUnblockingAll = { create, createMemoryStore, createIdbStore };
})(typeof self !== 'undefined' ? self : globalThis);
