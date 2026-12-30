/* ---- التعديات (Feature 8) والحوادث (Feature 9) مباشرة عبر API المركز (v0.27.54).
   قبل هذا كان «تحديث من المركز» يفتح تبويب صفحة المركز ويشغّل الجلب داخلها فيظهر «unauthorized». الآن يعمل من خلفية الجامع
   بنفس نقل الطلبات (transport) ورمز الدخول (auth) المستخدمين في بقية الميزات، وبنفس شكل الردود التي تتوقعها راصد
   (start / status / read / media / finish) فلا تتغير واجهة المنصة. Pure factory: كل الاعتماديات تُحقن. ---- */
(function (root) {
  'use strict';
  const ENC = '/gateway/encroachments-be/api', ACC = '/gateway/traffic-accidents-be/api';
  function create(d) {
    const now = d.now || (() => Date.now()), sleep = d.sleep || (ms => new Promise(r => setTimeout(r, ms)));
    const jobs = new Map(); let seq = 0, softRenewAt = 0;
    const clean = v => String(v == null ? '' : v).trim();
    const isFatal = e => !!e && (e.fatal || e.code === 'CENTER_LOGIN_REQUIRED' || e.code === 'AUTH_TOKEN_MISSING' || e.code === 'AUTH_RENEW_TIMEOUT' || e.code === 'AUTH_RENEW_NOT_EFFECTIVE');

    async function call(url, tries) {
      tries = tries || 3; let last = null, lastStatus = 0;
      for (let a = 0; a < tries; a++) {
        try {
          const token = await d.token();
          const r = await d.request({ method: 'GET', url, token });
          const st = Number(r && r.status) || 0; lastStatus = st;
          if (st === 401 || st === 403) {
            // v0.27.110: the Center marks an expired session with statusCode 402 in the body. Any other 401/403 is about this one item
            // (a report that left the account's view, or a section it may not open), so it must never end the whole fetch.
            const expired = Number(r && r.json && r.json.statusCode) === 402;
            // One renewal a minute is enough to rule the session out; after that a refusal is taken as it is.
            if (!expired && (a > 0 || now() - softRenewAt < 60000)) return { ok: false, denied: true, status: st, error: 'HTTP_' + st, json: r && r.json };
            if (!expired) softRenewAt = now();
            try { await d.onUnauthorized?.(token); }
            catch (e) { if (e && (e.fatal || e.code === 'CENTER_LOGIN_REQUIRED')) throw e; if (expired && isFatal(e)) throw e; if (!expired) return { ok: false, denied: true, status: st, error: 'HTTP_' + st, json: r && r.json }; }
            last = Object.assign(new Error('AUTH_' + st), { expired }); await sleep(300 * (a + 1)); continue;
          }
          if (st === 0 || st === 429 || st >= 500) { last = new Error('HTTP_' + st); await sleep(Math.min(6000, 500 * Math.pow(2, a))); continue; }
          if (st !== 200) return { ok: false, status: st, error: 'HTTP_' + st, json: r && r.json };
          return { ok: true, status: st, json: r.json };
        } catch (e) { if (isFatal(e)) throw e; last = e; await sleep(Math.min(6000, 500 * Math.pow(2, a))); }
      }
      return { ok: false, status: lastStatus, expired: Boolean(last && last.expired), error: String(last && last.message || 'API error') };
    }
    async function pool(items, n, fn) { let i = 0; async function w() { while (i < items.length) { const my = i++; await fn(items[my], my); } } await Promise.all(Array.from({ length: Math.min(n, items.length) }, w)); }
    const q = o => new URLSearchParams(o).toString();
    const listData = r => Array.isArray(r && r.json && r.json.data && r.json.data.data) ? r.json.data.data : [];
    const totalCount = r => Number(r && r.json && r.json.data && r.json.data.totalCount || 0), totalPages = r => Number(r && r.json && r.json.data && r.json.data.totalPages || 0);
    const permitNumber = info => { if (info == null) return ''; if (typeof info === 'string' || typeof info === 'number') return String(info); for (const k of ['requestId', 'permitNumber', 'permitRequestNumber', 'licenseNumber', 'id']) { const v = info[k]; if (v != null && String(v).trim()) return String(v).trim(); } return ''; };
    const atts = a => Array.isArray(a) ? a.map(x => ({ name: String(x && x.name || ''), metaNumber: String(x && x.metaNumber || ''), type: String(x && x.mediaType && x.mediaType.nameAr || '') })) : [];

    /* ---------- Feature 8: التعديات ---------- */
    const F8 = {
      key: 'f8', label: 'Feature 8', statusUrl: ENC + '/lookup/STATUS', mediaUrl: m => ENC + '/report/media/' + encodeURIComponent(m), detailUrl: n => ENC + '/report/details/' + encodeURIComponent(n),
      sources: [
        { key: 'my', size: 100, url: (p, s) => ENC + '/report/browse/MY_REPORTS?' + q({ size: s, page: p, sort: '', partnerProfileId: '', encroachmentPartnerProfileId: '', governorateId: '', neighborhoodId: '', streetId: '', statusId: '' }) },
        { key: 'partner', size: 100, url: (p, s) => ENC + '/report/browse/PARTNER_REPORTS?' + q({ size: s, page: p, sort: '', partnerProfileId: '', encroachmentPartnerProfileId: '', governorateId: '', neighborhoodId: '', streetId: '', statusId: '' }) }
      ],
      listPhase: 'جلب قوائم بلاغاتي وبلاغات الجهات', detailPhase: 'جلب تفاصيل التعديات',
      record(entry, data) {
        const ri = data.reportInfo || {}, ci = data.complainantInfo || {}, ei = data.encroachmentInfo || {}, li = data.locationInfo || {};
        const primary = entry.listRows.my || entry.listRows.partner || {}, status = ri.status || primary.status || {};
        return {
          reportNumber: String(entry.reportNumber), source: entry.sources.includes('my') && entry.sources.includes('partner') ? 'بلاغاتي + بلاغات الجهات' : entry.sources.includes('my') ? 'بلاغاتي' : 'بلاغات الجهات', sourceKeys: [...entry.sources],
          createdAt: ri.createdAt || primary.createdAt || '', statusId: Number(status && status.id || 0) || null, statusName: String(status && status.nameAr || ''), statusNameEn: String(status && status.nameEn || ''),
          complainantName: String(ci.userName || ''), complainantPhone: String(ci.phoneNumber || ''), description: String(ei.description || ''), impact: String(ei.impact || ''),
          encroachmentDatetime: String(ei.encroachmentDatetime || primary.encroachmentDate || ''), ownerPartnerProfileId: primary.partnerProfileId != null ? primary.partnerProfileId : null, ownerPartnerName: String(primary.partnerName || ''),
          encroachmentPartnerProfileId: ei.encroachmentPartnerProfileId != null ? ei.encroachmentPartnerProfileId : (primary.encroachmentPartnerProfileId != null ? primary.encroachmentPartnerProfileId : null),
          encroachmentPartnerName: String(ei.encroachmentPartnerName || primary.encroachmentPartnerName || ''), permitNumber: permitNumber(ei.permitInfo), permitInfo: ei.permitInfo != null ? ei.permitInfo : null,
          attachments: Array.isArray(ei.attachments) ? ei.attachments.map(x => ({ name: String(x && x.name || ''), metaNumber: String(x && x.metaNumber || '') })) : [],
          governorate: String(li.governorateName || primary.governorate || ''), neighborhood: String(li.neighborhoodName || primary.neighborhood || ''), street: String(li.streetName || primary.street || ''),
          streetType: String(li.streetType || ''), streetTypeCode: String(li.streetTypeCode || ''), locationMapId: String(li.locationMapId || ''), longitude: Number(li.coordinateX), latitude: Number(li.coordinateY),
          slaDueDate: data.slaDueDate != null ? data.slaDueDate : null, reportLog: Array.isArray(data.reportLog) ? data.reportLog : [], actions: data.actions || {}, lastUpdatedAt: new Date().toISOString()
        };
      },
      fallback(entry, err) {
        const primary = entry.listRows.my || entry.listRows.partner || {};
        return { reportNumber: String(entry.reportNumber), source: entry.sources.includes('my') ? 'بلاغاتي' : 'بلاغات الجهات', sourceKeys: [...entry.sources], createdAt: primary.createdAt || '', statusId: Number(primary.status && primary.status.id || 0) || null, statusName: String(primary.status && primary.status.nameAr || ''), ownerPartnerName: String(primary.partnerName || ''), encroachmentPartnerName: String(primary.encroachmentPartnerName || ''), governorate: String(primary.governorate || ''), neighborhood: String(primary.neighborhood || ''), street: String(primary.street || ''), detailError: String(err), attachments: [], lastUpdatedAt: new Date().toISOString() };
      }
    };
    /* ---------- Feature 9: الحوادث ---------- */
    const F9 = {
      key: 'f9', label: 'Feature 9', statusUrl: ACC + '/lookup/STATUS', mediaUrl: m => ACC + '/report/media/' + encodeURIComponent(m), detailUrl: n => ACC + '/report/details/' + encodeURIComponent(n),
      sources: [{ key: 'accidents', size: 50, url: (p, s) => ACC + '/report/browse?' + q({ size: s, page: p, sort: '', trafficDivisionId: '', governorateId: '', neighborhoodId: '', streetId: '', statusId: '' }) }],
      listPhase: 'جلب قائمة الحوادث المرورية', detailPhase: 'جلب تفاصيل الحوادث',
      record(entry, data) {
        const row = entry.listRows.accidents || {}, ri = data.reportInfo || {}, ci = data.complainantInfo || {}, ta = data.trafficAccidentInfo || {}, rs = data.trafficAccidentResponsibleInfo || {}, li = data.locationInfo || {}, status = ri.status || row.status || {};
        return {
          reportNumber: String(entry.reportNumber), createdAt: ri.createdAt || row.createdAt || '', statusId: Number(status && status.id || 0) || null, statusName: String(status && status.nameAr || ''), statusNameEn: String(status && status.nameEn || ''),
          partnerName: String(ci.partnerName || ''), affectedName: String(ta.affectedName || row.affectedName || ''), affectedMobile: String(ta.affectedMobileNumber || ''), affectedEmail: String(ta.affectedEmail || ''), accidentDate: String(ta.accidentDate || row.accidentDate || ''),
          trafficDivision: String(ta.trafficDivision && ta.trafficDivision.nameAr || row.trafficDivision || ''), objectCausing: String(ta.objectCausing && ta.objectCausing.nameAr || ta.objectCausingName || ''), description: String(ta.description || ''),
          responsibleName: String(rs.contractorName || row.responsibleName || ''), responsibleCompanyId: String(rs.companyId || ''), responsibleCR: String(rs.commercialRegistrationNumber || ''), representativeName: String(rs.representativeName || ''), representativeMobile: String(rs.representativeNumber || ''), representativeEmail: String(rs.representativeEmail || ''),
          governorate: String(li.governorateName || row.governorate || ''), neighborhood: String(li.neighborhoodName || row.neighborhood || ''), street: String(li.streetName || row.street || ''), streetType: String(li.streetType || ''), locationMapId: String(li.locationMapId || ''),
          longitude: Number(li.coordinateX), latitude: Number(li.coordinateY), attachments: atts(ta.attachments), responsibleAttachments: atts(rs.attachments),
          reportLog: Array.isArray(data.reportLog) ? data.reportLog.map(x => ({ id: x && x.id, event: String(x && x.event || ''), createdAt: String(x && x.createdAt || ''), createdBy: String(x && x.createdBy || ''), description: String(x && x.description || ''), statusName: String(x && x.status && x.status.nameAr || ''), transferredToProfileName: String(x && x.transferredToProfileName || ''), attachments: atts(x && x.attachments) })) : [],
          returnInfo: data.returnInfo != null ? data.returnInfo : null, actions: data.actions || {}, lastUpdatedAt: new Date().toISOString()
        };
      },
      fallback(entry, err) {
        const row = entry.listRows.accidents || {};
        return { reportNumber: String(entry.reportNumber), createdAt: row.createdAt || '', statusId: Number(row.status && row.status.id || 0) || null, statusName: String(row.status && row.status.nameAr || ''), affectedName: String(row.affectedName || ''), accidentDate: String(row.accidentDate || ''), trafficDivision: String(row.trafficDivision || ''), responsibleName: String(row.responsibleName || ''), governorate: String(row.governorate || ''), neighborhood: String(row.neighborhood || ''), street: String(row.street || ''), detailError: String(err), attachments: [], reportLog: [], lastUpdatedAt: new Date().toISOString() };
      }
    };

    const LOGIN = 'انتهت جلسة المركز. سجّل الدخول إلى المركز ثم أعد التحديث، ويكمل من حيث توقف.';
    const NAMES = { f8: 'التعديات', f9: 'الحوادث المرورية' };
    /** Why a fetch stopped, in words for the user instead of a code. */
    function reason(F, e) {
      const m = String(e && e.message || e || ''), c = String(e && e.code || '');
      if (/CENTER_LOGIN|AUTH_TOKEN_MISSING|AUTH_RENEW/.test(c + ' ' + m)) return LOGIN;
      if (c === 'DENIED') return 'المركز لم يسمح لحسابك بفتح قسم ' + NAMES[F.key] + '. تأكد من صلاحية الحساب المتصل.';
      if (/HTTP_(0|429|5\d\d)|network|fetch|timeout/i.test(m)) return 'المركز لا يستجيب الآن في قسم ' + NAMES[F.key] + '. أعد المحاولة بعد قليل، ويكمل من حيث توقف.';
      return 'توقف جلب ' + NAMES[F.key] + ' (' + m.slice(0, 80) + '). أعد المحاولة.';
    }
    // Details read before a fetch stopped, kept half an hour so the next one does not read them again.
    const KEEP_MS = 30 * 60 * 1000, kept = new Map();
    async function run(F, st) {
      const prev = kept.get(F.key), ready = prev && now() - prev.at < KEEP_MS ? prev.records : new Map(), good = new Map(); kept.delete(F.key); let refusedInARow = 0;
      try {
        const sl = await call(F.statusUrl, 4);
        // Only the list of status names: every report carries its own, so the fetch goes on without it.
        if (!sl.ok) { if (sl.expired) throw Object.assign(new Error(sl.error), { code: 'CENTER_LOGIN_REQUIRED' }); st.errors.push({ phase: 'statuses', error: sl.error }); }
        st.statuses = Array.isArray(sl.json && sl.json.data) ? sl.json.data : []; st.phase = F.listPhase; st.updatedAt = now();
        const map = new Map();
        for (const src of F.sources) st.list[src.key] = { total: 0, pages: 0, completedPages: 0, failedPages: 0, pageSize: src.size, uniqueReports: 0, detailsCompleted: 0 };
        await Promise.all(F.sources.map(async src => {
          let size = src.size, first = await call(src.url(1, size), 3);
          if (!first.ok && size > 8) { size = 8; first = await call(src.url(1, size), 3); }
          if (!first.ok) throw Object.assign(new Error(first.error || ('تعذر جلب ' + src.key)), { code: first.denied ? 'DENIED' : first.expired ? 'CENTER_LOGIN_REQUIRED' : 'API' });
          const total = totalCount(first), pages = Math.max(1, totalPages(first) || Math.ceil(total / size) || 1), seen = new Set();
          st.list[src.key] = { total, pages, completedPages: 1, failedPages: 0, pageSize: size, uniqueReports: 0, detailsCompleted: 0 };
          const add = rows => { for (const row of rows) { const n = clean(row && row.reportNumber); if (!n) continue; seen.add(n); const old = map.get(n) || { reportNumber: n, sources: [], listRows: {} }; if (!old.sources.includes(src.key)) old.sources.push(src.key); old.listRows[src.key] = row; map.set(n, old); } st.list[src.key].uniqueReports = Math.min(total || seen.size, seen.size); };
          add(listData(first));
          const rest = []; for (let p = 2; p <= pages; p++) rest.push(p);
          await pool(rest, 4, async p => { const r = await call(src.url(p, size), 3); if (r.ok) add(listData(r)); else { st.list[src.key].failedPages++; st.errors.push({ phase: 'list', source: src.key, page: p, error: r.error || 'API error' }); } st.list[src.key].completedPages++; st.updatedAt = now(); });
        }));
        const entries = [...map.values()]; st.uniqueReports = entries.length; st.detailTotal = entries.length; st.phase = F.detailPhase; st.updatedAt = now();
        const records = new Array(entries.length); st.records = records;
        await pool(entries, 6, async (entry, idx) => {
          try {
            const old = ready.get(String(entry.reportNumber));
            if (old) { records[idx] = old; good.set(String(entry.reportNumber), old); return; }
            const r = await call(F.detailUrl(entry.reportNumber), 3);
            if (r.denied) st.detailDenied++; refusedInARow = r.denied ? refusedInARow + 1 : 0;
            // Ten refusals with nothing between them are not ten hidden reports: the session itself is gone.
            if (refusedInARow >= 10) throw Object.assign(new Error(r.error), { code: 'CENTER_LOGIN_REQUIRED' });
            if (!r.ok) throw Object.assign(new Error(r.error || 'تعذر جلب التفاصيل'), { code: r.expired ? 'CENTER_LOGIN_REQUIRED' : 'API' });
            records[idx] = F.record(entry, (r.json && r.json.data) || {}); good.set(String(entry.reportNumber), records[idx]);
          } catch (e) {
            if (isFatal(e)) throw e;
            st.detailFailed++; records[idx] = F.fallback(entry, e && e.message || e); st.errors.push({ phase: 'detail', reportNumber: entry.reportNumber, error: String(e && e.message || e) });
          } finally { st.detailCompleted++; for (const k of entry.sources || []) if (st.list[k]) st.list[k].detailsCompleted = Math.min(Number(st.list[k].total || Infinity), Number(st.list[k].detailsCompleted || 0) + 1); st.updatedAt = now(); }
        });
        const listFailed = Object.values(st.list).reduce((a, x) => a + Number(x.failedPages || 0), 0), remaining = Math.max(Number(st.detailTotal || 0) - Number(st.detailCompleted || 0), 0);
        st.records = records.filter(Boolean); st.phase = 'اكتمل الجلب'; st.status = (listFailed || st.detailFailed > st.detailDenied || remaining) ? 'partial' : 'completed'; st.updatedAt = now(); st.finishedAt = now();
      } catch (e) {
        for (const [k, v] of ready) if (!good.has(k)) good.set(k, v);
        if (good.size) kept.set(F.key, { at: now(), records: good });
        st.reason = reason(F, e); st.status = 'failed'; st.phase = st.reason;
        st.errors.push({ phase: 'fatal', error: String(e && e.message || e) }); st.updatedAt = now(); st.finishedAt = now();
      }
    }
    function view(st, withRows, offset, limit) {
      const listFailedPages = Object.values(st.list).reduce((a, x) => a + Number(x.failedPages || 0), 0), detailRemaining = Math.max(Number(st.detailTotal || 0) - Number(st.detailCompleted || 0), 0), detailSuccess = Math.max(Number(st.detailCompleted || 0) - Number(st.detailFailed || 0), 0);
      const base = { ok: true, jobId: st.jobId, status: st.status, phase: st.phase, startedAt: st.startedAt, finishedAt: st.finishedAt || 0, updatedAt: st.updatedAt, list: st.list, uniqueReports: st.uniqueReports, detailTotal: st.detailTotal, detailCompleted: st.detailCompleted, detailSuccess, detailFailed: st.detailFailed, detailDenied: st.detailDenied, detailRemaining, listFailedPages, remaining: detailRemaining, unexplained: listFailedPages + st.detailFailed - st.detailDenied + detailRemaining, errors: st.errors.slice(-20), statuses: st.statuses };
      // The page shows `error` when ok is false; before this it could only say that the fetch had failed.
      if (st.status === 'failed') { base.ok = false; base.error = st.reason; }
      if (!withRows) return base;
      const all = (st.records || []).filter(Boolean), off = Number(offset || 0), rows = all.slice(off, off + Math.max(1, Math.min(1000, Number(limit || 500))));
      return { ...base, rows, total: all.length, offset: off, nextOffset: off + rows.length, done: off + rows.length >= all.length };
    }
    function api(F) {
      const miss = { ok: false, error: 'مهمة ' + F.label + ' غير موجودة (أُعيد تشغيل الجامع). أعد التحديث من المركز.', errorCode: F.label.replace(' ', '').toUpperCase() + '_SESSION_NOT_FOUND' };
      return {
        async start() {
          for (const s of jobs.values()) if (s.F === F && s.status === 'running') return { ok: true, jobId: s.jobId, already: true };
          const jobId = (F.key === 'f8' ? 'ENC-' : 'ACC-') + now() + '-' + (++seq);
          const st = { F, jobId, status: 'running', phase: 'تهيئة API', startedAt: now(), updatedAt: now(), list: {}, uniqueReports: 0, detailTotal: 0, detailCompleted: 0, detailFailed: 0, detailDenied: 0, records: [], errors: [], statuses: [] };
          jobs.set(jobId, st); for (const [k, s] of jobs) if (s.F === F && k !== jobId && s.status !== 'running' && jobs.size > 3) jobs.delete(k);
          run(F, st).catch(() => { }); await sleep(20);
          return { ok: true, jobId };
        },
        async status(jobId) { const s = jobs.get(String(jobId)); return s ? view(s, false) : miss; },
        async read(jobId, offset, limit) { const s = jobs.get(String(jobId)); return s ? view(s, true, offset, limit) : miss; },
        async media(jobId, meta) {
          meta = String(meta || '').trim(); if (!meta) return { ok: false, error: 'رقم المرفق غير صالح.' };
          const r = await call(F.mediaUrl(meta), 3);
          const m = r.ok && r.json && r.json.data && r.json.data.media; return m ? { ok: true, media: String(m) } : { ok: false, error: r.error || 'تعذر جلب المرفق.' };
        },
        async finish(jobId) { jobs.delete(String(jobId)); return { ok: true }; }
      };
    }
    /* single record (View page / «تحديث من المركز» for one report): details + the requested attachments, through the same background transport/auth — no Center tab */
    async function detail(msg) {
      msg = msg || {}; const F = String(msg.feature || '9') === '8' ? F8 : F9, n = clean(msg.reportNumber);
      if (!n) return { ok: false, error: 'رقم البلاغ غير صالح.' };
      const metas = (Array.isArray(msg.metas) ? msg.metas : []).map(clean).filter(Boolean).slice(0, 30);
      let r; try { r = await call(F.detailUrl(n), 3); } catch (e) { return { ok: false, error: String(e && e.message || e), errorCode: e && e.code || undefined }; }
      if (!r.ok) return { ok: false, error: r.expired ? 'سجّل الدخول إلى المركز ثم أعد المحاولة.' : r.denied ? 'المركز لا يعرض هذا البلاغ لحسابك (' + r.error + ').' : (r.error || 'تعذر جلب التفاصيل من المركز.'), status: r.status };
      const media = {};
      await pool(metas, 4, async m => { try { const o = await call(F.mediaUrl(m), 3); const v = o.ok && o.json && o.json.data && o.json.data.media; if (v) media[m] = String(v); } catch (e) { if (isFatal(e)) throw e; } });
      return { ok: true, data: (r.json && r.json.data) || {}, media };
    }
    return { f8: api(F8), f9: api(F9), detail, _t: { jobs } };
  }
  root.RasidEncDirect = { create };
})(typeof self !== 'undefined' ? self : globalThis);
