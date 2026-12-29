(function(){
'use strict';
// Feature 11 — "التحديث الشامل للتراخيص": full comprehensive pull across the four
// developed-licence Center sources, using the operations already registered in
// center_api_registry.js and the generic executor passive_inject.js exposes
// (window.__RASID_CENTER_API_EXECUTE__). Runs inside the MAIN world of an
// already-primed Center tab, same as feature5/feature3/feature6.
if(window.__RASID_FEATURE11_INSTALLED__)return;
window.__RASID_FEATURE11_INSTALLED__='0.1.0';

const PAGE_SIZE=100;
// All four sources confirmed LIVE by intercepting each real Center tab's own
// fetch/XHR calls (not guessed). The three licence sections live as THREE TABS
// inside the DEVELOPED "إدارة التراخيص" page (#/permits-v2/main/permit-
// management/*) — a user-provided correction after an earlier attempt wrongly
// used the plain V1 legacy page instead. All three are bare V2 endpoints (no
// ?role= query at all — a different auth context than the V2 role=SUPERVISOR/
// COORDINATOR pair used before, which was yet another, unrelated page) and are
// all 0-indexed.
const SOURCES=[
  // feature11.unblocking.all.list has NO permitType filter (unlike feature6.emergency.list,
  // which is forced to permitType:1 for the separate, intentionally emergency-only Feature 6
  // collector) — "شامل" here must cover every permit type, not just the emergency subset.
  {key:'unblocking',label:'طلبات استثناء الحظر',pageStart:1,ops:['feature11.unblocking.all.list']},
  // "التراخيص" tab — 7,769 real records. isApproved:true is the real Center default
  // for this tab (present even on its own "الكل" sub-tab), not an added filter.
  {key:'licenses',label:'التراخيص',pageStart:0,ops:['feature11.licenses.v2.list']},
  // "طلبات التراخيص" tab — same bare endpoint, no filter fields at all.
  {key:'permitRequests',label:'طلبات التراخيص',pageStart:0,ops:['feature11.permit-requests.v2.list']},
  // "طلبات إدارة التراخيص" tab — bare V2 flow/list, 12,874 real records.
  {key:'managementRequests',label:'طلبات إدارة التراخيص',pageStart:0,ops:['feature11.management-requests.v2.list']}
];
const MAX_PAGES_GUARD=3000; // hard stop so a server quirk can never spin the tab forever

const sleep=ms=>new Promise(r=>setTimeout(r,ms));

// Root cause of the "stuck at page 18 forever, no error, nothing" freeze seen on
// استثناء الحظر (58,996 records, the slowest of the four sources): this patch runs
// inside a dedicated Center tab that background.js opens and leaves in the
// background while the user keeps using their own browser. Chrome "freezes" a
// hidden/background tab's entire JS execution (every pending Promise, every
// fetch, every timer) after it's been backgrounded for a few minutes with nothing
// Chrome recognizes as "important work" in flight — which matches exactly what was
// observed: fast progress for the first few minutes, then a dead stop with zero
// errors, because the tab's whole execution context was paused, not because any
// request actually failed (a request repeated manually in a fresh, focused tab
// succeeded fine, just slowly — this endpoint alone takes ~15s/page under load).
// Fix: hold a Web Locks API lock for the run's whole duration. Chrome's own tab
// freezer explicitly treats a held Web Lock as a sign of in-progress background
// work and defers freezing the page while one is held.
async function withKeepAliveLock(fn){
  if(typeof navigator?.locks?.request!=='function')return fn();
  let out,err;
  await navigator.locks.request('rasid-feature11-keepalive',{mode:'exclusive'},async()=>{
    try{out=await fn();}catch(e){err=e;}
  });
  if(err)throw err;
  return out;
}

async function execOperation(operation,body){
  if(typeof window.__RASID_CENTER_API_EXECUTE__!=='function'){
    throw new Error('منفّذ عمليات المركز (__RASID_CENTER_API_EXECUTE__) غير جاهز في هذا التبويب بعد.');
  }
  return window.__RASID_CENTER_API_EXECUTE__(operation,body);
}

// Pulls every page of one operation. The bare V2 endpoints (permit/list, flow/list)
// return totalCount:null on their own, and DO sometimes carry totalPages/hasNext/
// hasPrevious instead — but not reliably on every single page's response, so the
// upfront total and the stop condition both have to tolerate either field showing up
// on any page, not just the first. See fetchAllPages below for how that's handled.
//
// Concurrency history: serial fetching (one page, 120ms delay, next page) took ~3
// minutes per section on datasets running into the thousands of pages. Fetching pages
// concurrently once the total was known cut that down — but running all (up to 3)
// licence sources concurrently too, each at 16-way page concurrency, meant up to ~48
// simultaneous requests hitting the Center at once, which got HTTP 503s back and even
// broke the auth-priming capture itself. PAGE_CONCURRENCY is now a more conservative 6,
// which keeps the worst case (3 sources running concurrently, see runFeature11 below)
// at ~18 simultaneous requests.
const PAGE_CONCURRENCY=6;

async function fetchOnePageRaw(operation,page,attempt=1){
  const res=await execOperation(operation,{page,pageSize:PAGE_SIZE}).catch(e=>({ok:false,error:String(e?.message||e)}));
  if(res&&res.ok!==false)return res;
  // Back off more on a 503 (server overloaded) than on an ordinary transient failure —
  // retry up to 3 times total with growing delays instead of a single fixed 700ms retry.
  if(attempt>=3)return res;
  const backoffMs=res?.httpStatus===503?1200*attempt:700;
  await sleep(backoffMs);
  return fetchOnePageRaw(operation,page,attempt+1);
}

// `keep` (0.27.109) shortens each record as it arrives and collects the pages that could not be read.
async function fetchAllPages(operation,pageStart,onPage,keep){
  const rows=[];let total=null;let lastDebug=null;let fetchedCount=0;
  let totalPagesKnown=null; // caps how far workers will go, once any page reveals it
  let stopAtPage=null; // set the moment any worker sees hasNext:false or an empty page
  let cursor=pageStart;
  let anyError=null,anyErrorClass=null;

  function maybeSetTotal(body){
    if(total==null&&Number.isFinite(Number(body?.totalCount))&&Number(body.totalCount)>0)total=Number(body.totalCount);
    if(total==null&&Number.isFinite(Number(body?.totalPages))&&Number(body.totalPages)>0)total=Number(body.totalPages)*PAGE_SIZE;
    if(totalPagesKnown==null&&Number.isFinite(Number(body?.totalPages))&&Number(body.totalPages)>0)totalPagesKnown=Number(body.totalPages);
  }

  // totalPages/totalCount were confirmed present on SOME responses but not reliably on
  // every one (a run showed totalPages="—" partway through, after it had worked fine on
  // an earlier run) — so don't gate concurrency on learning it from page one alone.
  // Instead: launch the worker pool from pageStart immediately, let EVERY worker update
  // the shared total/totalPagesKnown the moment its own response reveals them, and stop
  // the whole pool the moment any worker reaches the real end (hasNext:false or an
  // empty page) — whichever source or page notices it first.
  async function worker(){
    while(true){
      if(stopAtPage!=null&&cursor>stopAtPage)return;
      if(cursor-pageStart>=MAX_PAGES_GUARD)return; // hard stop so a server quirk (hasNext stuck true) can never spin the tab forever
      const page=cursor++;
      if(totalPagesKnown!=null&&page>pageStart+totalPagesKnown-1)return;
      if(stopAtPage!=null&&page>stopAtPage)return;
      const res=await fetchOnePageRaw(operation,page);
      if(!res||res.ok===false){
        if(page===pageStart){
          // the very first page failing after retries is a real error (likely auth) —
          // surface it the same way a total failure always has.
          anyError=res?.error||'فشل الطلب بعد إعادة المحاولة.';
          anyErrorClass=res?.errorClass||(res?.httpStatus===401?'auth':null);
          stopAtPage=page;
          return;
        }
        // a later page failing after retries shouldn't lose everything the other
        // workers already fetched — note it and move on.
        keep?.failed.push(page);
        lastDebug={lastPage:page,stoppedReason:'page-failed',pageError:res?.error||'فشل الصفحة بعد إعادة المحاولة.'};
        continue;
      }
      // THE actual bug: window.__RASID_CENTER_API_EXECUTE__ (passive_inject.js) returns
      // the server's JSON under res.payload — never res.data or res.body. Reading
      // res.data||res.body||res always fell through to `res` itself (the wrapper,
      // whose own keys are ok/operation/httpStatus/.../payload/error/code — confirmed
      // live via the 0.27.90 diagnostic dump), so body?.data was always undefined and
      // items was always []. Every call "succeeded" and silently returned 0 rows.
      const body=res.payload||res.data||res.body||res;
      const items=Array.isArray(body?.data)?body.data:[];
      if(keep)rows.push(...items.map(keep.map).filter(Boolean));else rows.push(...items);
      fetchedCount+=items.length;
      maybeSetTotal(body);
      const hasNext=typeof body?.hasNext==='boolean'?body.hasNext:null;
      // Temporary diagnostic breadcrumb (not an error — the request genuinely
      // succeeded): lets a 0-row *successful* response be told apart from one where
      // the server actually reports a nonzero total but an empty data[] versus a
      // server that genuinely has nothing for this account/role right now.
      lastDebug={httpStatus:res.httpStatus,statusCode:body?.statusCode??null,totalCount:body?.totalCount??null,totalPages:body?.totalPages??null,hasNext:body?.hasNext??null,keys:body&&typeof body==='object'?Object.keys(body).slice(0,12):[],lastPageCount:items.length,lastPage:page};
      onPage?.({page,fetchedSoFar:fetchedCount,total,pageDebug:lastDebug});
      if(hasNext===false||!items.length){
        if(stopAtPage==null||page<stopAtPage)stopAtPage=page;
        lastDebug.stoppedReason=hasNext===false?'has-next-false':'empty-page';
        return;
      }
    }
  }

  // Stagger the workers' starts slightly instead of firing all of them in the exact
  // same tick — spreads the initial burst out over ~1 second rather than hitting the
  // Center with PAGE_CONCURRENCY simultaneous requests all at once.
  const workers=[];
  for(let i=0;i<PAGE_CONCURRENCY;i++){
    workers.push((async()=>{await sleep(i*150);return worker();})());
  }
  await Promise.all(workers);

  if(anyError&&!rows.length){
    return {rows,total,error:anyError,errorClass:anyErrorClass,stoppedAtPage:pageStart};
  }
  return {rows,total,debug:lastDebug};
}

// Best-effort attachment discovery: scans a record for any field that already looks
// like an attachment (a direct file URL, or an array of {url|fileUrl|path, name}) and
// returns a flat list to download. This deliberately does NOT guess a specific
// "download attachment" endpoint — none is registered/confirmed yet for these four
// sources — it only follows whatever attachment-shaped URLs the Center's own list/detail
// payload actually contains once this runs live. If a dedicated endpoint turns out to be
// needed, add it to center_api_registry.js and call it from here instead.
function discoverAttachmentRefs(record,path=''){
  const out=[];
  const looksLikeUrl=v=>typeof v==='string'&&/^https?:\/\//i.test(v)&&/\.(pdf|jpe?g|png|webp|docx?|xlsx?|kmz?|zip)(\?|$)/i.test(v);
  const walk=(value,p)=>{
    if(value==null)return;
    if(Array.isArray(value)){value.forEach((v,i)=>walk(v,`${p}[${i}]`));return;}
    if(typeof value==='object'){
      if(looksLikeUrl(value.url)||looksLikeUrl(value.fileUrl)||looksLikeUrl(value.path)){
        out.push({url:value.url||value.fileUrl||value.path,name:value.name||value.fileName||p});
        return;
      }
      Object.entries(value).forEach(([k,v])=>walk(v,p?`${p}.${k}`:k));
      return;
    }
    if(looksLikeUrl(value))out.push({url:value,name:p});
  };
  walk(record,path);
  return out;
}

async function urlToDataUrl(url){
  const response=await fetch(url,{credentials:'include'});
  if(!response.ok)throw new Error(`تعذر تنزيل المرفق (${response.status}).`);
  const blob=await response.blob();
  return await new Promise((resolve,reject)=>{
    const reader=new FileReader();
    reader.onload=()=>resolve(String(reader.result||''));
    reader.onerror=()=>reject(reader.error||new Error('فشل قراءة المرفق.'));
    reader.readAsDataURL(blob);
  });
}

// Fetches and returns data-URL attachments for one record's discovered refs. Caller is
// expected to compress (window.DriveAttachments.compressImageDataUrl, loaded on the
// Fairbase app side, not in this Center-tab context) and upload after relaying these back.
async function collectRecordAttachments(record){
  const refs=discoverAttachmentRefs(record);
  const out=[];
  for(const ref of refs){
    try{out.push({...ref,data:await urlToDataUrl(ref.url)});}
    catch(e){out.push({...ref,error:String(e?.message||e)});}
  }
  return out;
}

// sourceKeys lets the caller run a subset (and control order). background.js uses this
// to fetch the three fast sources (licenses/permit-requests/management-requests, whose
// auth token was captured once at page load) FIRST and immediately — before that token
// can go stale — then separately primes and fetches 'unblocking' (tens of thousands of
// records, can take minutes) last, right after a fresh token capture. Doing it in the
// original order (unblocking first) let the other three contexts' tokens expire (live
// symptom: HTTP 401 on all three) while unblocking's own lengthy pull was still running.
// window.postMessage is the ONLY way out of this tab's MAIN-world sandbox — a tiny
// ISOLATED-world listener background.js injects into this same tab picks these up and
// relays them to the Rasid website tab, so the card can show live counts/totals as they
// arrive instead of a static "جاري الجلب" until the whole run finishes.
function postLive(event){try{window.postMessage({__rasidFeature11Live:true,event},'*');}catch{}}

async function runOneSource(source,onProgress){
  let merged=[];
  let lastError=null,lastErrorOp=null,lastErrorClass=null,lastStoppedAtPage=null,lastDebug=null;
  for(const op of source.ops){
    const {rows,total,error,errorClass,stoppedAtPage,debug}=await fetchAllPages(op,source.pageStart,p=>{
      const ev={type:'page',source:source.key,label:source.label,op,...p};
      onProgress?.(ev);postLive(ev);
    });
    if(error){
      const ev={type:'source-error',source:source.key,label:source.label,op,error,stoppedAtPage};
      lastError=error;lastErrorOp=op;lastErrorClass=errorClass||null;lastStoppedAtPage=stoppedAtPage;
      onProgress?.(ev);postLive(ev);
    }
    if(debug)lastDebug={...debug,op};
    merged=merged.concat(rows);
  }
  // Surface the last failure in the result itself (not just via onProgress, which the
  // caller may not wire up) so a silent 0-records outcome can always be told apart from
  // a genuine "no records exist" result.
  // Keep the stop-reason/totalCount debug breadcrumb on BOTH outcomes now — a count
  // that stopped at an exact page-size multiple (e.g. 200 with pageSize 100) because
  // the server's own totalCount said so is very different from one that stopped
  // because a page came back empty while the server never reported a totalCount at
  // all, and that distinction matters just as much when records WERE found as when
  // none were.
  const resultEntry=merged.length?{label:source.label,count:merged.length,rows:merged,debug:lastDebug}
    :{label:source.label,count:0,rows:merged,error:lastError||null,errorOp:lastErrorOp||null,errorClass:lastErrorClass,stoppedAtPage:lastStoppedAtPage??null,debug:lastDebug};
  // Carry the last page's debug breadcrumb on source-done too — a source that
  // finishes in well under a second (an instant "complete" at a round number) can
  // otherwise never be caught live by a screenshot taken mid-run; this guarantees
  // the diagnostic is visible on the final status line regardless of timing.
  {const ev={type:'source-done',source:source.key,label:source.label,count:merged.length,debug:lastDebug};onProgress?.(ev);postLive(ev);}
  return resultEntry;
}

async function runFeature11(onProgress,sourceKeys){
  const result={};
  const wanted=Array.isArray(sourceKeys)&&sourceKeys.length?sourceKeys:SOURCES.map(s=>s.key);
  const toRun=SOURCES.filter(s=>wanted.includes(s.key));
  // Previously ran all requested sources concurrently on top of each source's own
  // 16-way PAGE_CONCURRENCY pool — up to ~3×16=48 pages at once overloaded the Center
  // (HTTP 503s, even broke the auth-priming capture itself). PAGE_CONCURRENCY is now
  // only 6, so running the (up to 3) licence sources concurrently again caps out at
  // ~18 simultaneous requests — well under what broke things before — while still
  // avoiding "wait for this whole section before the next one even starts".
  const entries=await Promise.all(toRun.map(async source=>[source.key,await runOneSource(source,onProgress)]));
  for(const [key,entry] of entries)result[key]=entry;
  return result;
}

// Maps each F11 section to the existing detail operation (already registered in
// center_api_registry.js, reused from features 5/6/3) and the param name it expects.
const DETAIL_OPS={
  unblocking:{op:'feature6.emergency.detail',param:'unblockingId'},
  licenses:{op:'feature5.permit.v2.detail',param:'permitId'},
  permitRequests:{op:'feature5.permit.v2.detail',param:'permitId'},
  managementRequests:{op:'feature3.management.v2.detail',param:'flowId'}
};

// Fetches detail + discovers/downloads attachments for a small batch of {source,id}
// refs. Kept deliberately small/serial (not 40+ concurrent like feature5) since this
// runs on demand, batch by batch, driven by the UI uploading each batch to Drive
// before asking for the next — see developed-licenses-ui.js's feature11 attachment loop.
async function fetchBatchAttachments(items){
  const out=[];
  for(const ref of (items||[])){
    const cfg=DETAIL_OPS[ref?.source];
    if(!cfg){out.push({...ref,ok:false,error:'قسم غير معروف.'});continue;}
    try{
      const detail=await execOperation(cfg.op,{[cfg.param]:ref.id});
      // Same res.payload fix as fetchAllPages above — detail.data never existed.
      const body=detail?.payload||detail?.data||detail?.body||detail||{};
      const attachments=await collectRecordAttachments(body);
      out.push({...ref,ok:true,attachments});
    }catch(e){out.push({...ref,ok:false,error:String(e?.message||e)});}
  }
  return out;
}

// One section as a short list of numbers and statuses, for callers that only compare statuses. It says plainly whether
// the list is complete, so nobody treats a missing page as a missing licence.
const words=x=>typeof x==='string'?x.trim():String(x?.descAr||x?.nameAr||'').trim();
const SHORT={
  licenses:x=>{const p=x?.permitDetailModel||x?.permit||x||{};const n=words(String(p.requestId||p.permitRequestNumber||''));return n?{n,s:words(p.permitStatus)||words(p.permitRequesStatus),i:String(p.id||x?.id||'')}:null;},
  managementRequests:x=>{const n=String(x?.permitDetailModel?.requestId||'').trim(),s=words(x?.closureRequestStatusJson);return n&&s?{n,s,i:String(x.id||''),d:String(x.addedDate||''),r:words(x.returnReason).slice(0,300)}:null;}
};
async function listSection(key){
  const source=SOURCES.find(s=>s.key===key),map=SHORT[key];
  if(!source||!map)return {ok:false,error:'قسم غير معروف.'};
  const failed=[];let read=0,total=null;
  const keep={map,failed};
  const {rows,error,errorClass}=await fetchAllPages(source.ops[0],source.pageStart,p=>{read=p.fetchedSoFar;const t=Number(p.pageDebug?.totalCount);if(t>0)total=t;},keep);
  if(error)return {ok:false,error,errorClass};
  // Pages that failed under load usually pass once the others are done.
  for(const page of failed.splice(0)){
    const res=await fetchOnePageRaw(source.ops[0],page),body=res?.payload,items=Array.isArray(body?.data)?body.data:null;
    if(!res||res.ok===false||!items){failed.push(page);continue;}
    rows.push(...items.map(map).filter(Boolean));read+=items.length;
  }
  return {ok:true,rows,read,total,failedPages:failed.length,complete:!failed.length&&read>0&&(total==null||read>=total)};
}
window.__RASID_FEATURE11_LIST__=key=>withKeepAliveLock(()=>listSection(key));
window.__RASID_FEATURE11_RUN__=(onProgress,sourceKeys)=>withKeepAliveLock(()=>runFeature11(onProgress,sourceKeys));
window.__RASID_FEATURE11_COLLECT_ATTACHMENTS__=collectRecordAttachments;
window.__RASID_FEATURE11_FETCH_BATCH__=(items)=>withKeepAliveLock(()=>fetchBatchAttachments(items));
})();
