/* Rasid vNext — Service-worker runtime. The scheduler/queue/retry/checkpoint live HERE (not in the Center page), so
   background-tab timer throttling cannot stall them. The Center tab is used only for the session token/login state. */
(function(root){'use strict';
if(typeof chrome==='undefined'||!root.RasidVNext||root.__RASID_VNEXT_RUNTIME__)return;
root.__RASID_VNEXT_RUNTIME__=true;
const V=root.RasidVNext;const ORIGIN='https://es.ripc.gov.sa';const TOKEN_KEY='logged-in-user-access-token';
const centerTabs=()=>chrome.tabs.query({url:'https://es.ripc.gov.sa/*'}).catch(()=>[]);
const REFRESH_KEY='logged-in-user-refresh-token';
const tabLS=async key=>{for(const tab of await centerTabs()){try{const r=await chrome.scripting.executeScript({target:{tabId:tab.id},func:k=>localStorage.getItem(k),args:[key]});const t=r?.[0]?.result;if(t)return t;}catch{}}return '';};
const jwtExp=t=>{try{const p=JSON.parse(atob(String(t).replace(/^Bearer /i,'').split('.')[1].replace(/-/g,'+').replace(/_/g,'/')));return Number(p.exp)*1000||0;}catch{return 0;}};
/* Session-scoped (memory-only, survives service-worker restarts, wiped when the browser closes): lets a running job keep renewing its session even if the Center tab is reloaded/closed or the worker was recycled. */
const SESS=(()=>{try{return chrome.storage.session||null;}catch{return null;}})();
const sessGet=async k=>{try{return SESS?((await SESS.get(k))[k]||''):'';}catch{return '';}};
const sessSet=async(k,v)=>{try{if(SESS)await SESS.set({[k]:v});}catch{}};
let swToken=''; // token obtained by the service worker itself through the Center's refresh endpoint (the SPA in a background tab does not refresh reliably)
/** The freshest valid token among: the one the SW refreshed itself, and the Center tab's. */
async function readToken(){const tab=await tabLS(TOKEN_KEY);if(!swToken)swToken=await sessGet('vnextSwToken');return [swToken,tab].filter(Boolean).sort((a,b)=>jwtExp(b)-jwtExp(a))[0]||'';}
async function isLoginPage(){const tabs=await centerTabs();if(!tabs.length)return false;return tabs.every(t=>String(t.url||'').includes('#/registration/login'));}
async function renew(){
  // 1) preferred, deterministic: the Center's own refresh endpoint with the stored refresh token (what the SPA does)
  let rt=await tabLS(REFRESH_KEY);if(rt)await sessSet('vnextRT',rt);else rt=await sessGet('vnextRT');
  if(rt){
    const res=await fetch(ORIGIN+'/gateway/idm-main-be/auth/refreshtoken',{credentials:'include',headers:{'X-Authorization':rt}});
    if(res.status===416||res.status===401)throw Object.assign(new Error('CENTER_LOGIN_REQUIRED'),{code:'CENTER_LOGIN_REQUIRED',fatal:true});
    if(res.ok){const j=await res.json().catch(()=>null);if(j?.token){swToken=String(j.token).replace(/^Bearer /i,'');await sessSet('vnextSwToken',swToken);return;}}
  }
  // 2) fallback: ask the SPA to refresh by changing its route
  const tabs=(await centerTabs()).filter(t=>!String(t.url||'').includes('#/registration/login'));if(!tabs.length)throw Object.assign(new Error('CENTER_LOGIN_REQUIRED'),{code:'CENTER_LOGIN_REQUIRED',fatal:true});
  await chrome.scripting.executeScript({target:{tabId:tabs[0].id},func:()=>{const h=location.hash;location.hash='#/home';setTimeout(()=>{location.hash=h;},800);},args:[]});
  await new Promise(r=>setTimeout(r,2500));
}
/* v0.27.48 speed: the Center speaks HTTP/1.1, so one network context gets at most 6 sockets (≈3 requests/s at the current ~2 s latency, p95 queue wait 24 s).
   Half of the requests now go through the Center tab's own network context (a second socket pool) -> ~2x throughput. Falls back to the service-worker fetch whenever the tab path fails. */
const swFetch=async({method,url,body,token})=>{
  const res=await fetch(ORIGIN+url,{method,credentials:'include',headers:{'Content-Type':'application/json','Accept':'application/json','X-Authorization':'Bearer '+token},body:body!==undefined&&method!=='GET'?JSON.stringify(body):undefined});
  let json=null;try{json=await res.json();}catch{}
  return {status:res.status,json};
};
let tabCache={at:0,id:null},tabFail=0,tabOffUntil=0,rr=0;
const pickTab=async()=>{if(Date.now()-tabCache.at<4000)return tabCache.id;const tabs=(await centerTabs()).filter(t=>!String(t.url||'').includes('#/registration/login')&&!t.discarded);tabCache={at:Date.now(),id:tabs.length?tabs[0].id:null};return tabCache.id;};
const tabFetch=async({method,url,body,token})=>{
  const id=await pickTab();if(id==null)throw new Error('NO_TAB');
  const r=await chrome.scripting.executeScript({target:{tabId:id},args:[ORIGIN+url,method,body!==undefined&&method!=='GET'?JSON.stringify(body):null,token],
    func:async(u,m,b,t)=>{try{const x=await fetch(u,{method:m,credentials:'include',headers:{'Content-Type':'application/json','Accept':'application/json','X-Authorization':'Bearer '+t},body:b===null?undefined:b});let j=null;try{j=await x.json();}catch{}return {status:x.status,json:j};}catch(e){return {netError:String(e&&e.message||e)};}}});
  const out=r&&r[0]&&r[0].result;if(!out||out.netError)throw new Error(out&&out.netError||'TAB_NO_RESULT');return out;
};
const transport={async request(req){
  if(Date.now()>=tabOffUntil&&((rr++)&1)){
    try{const out=await tabFetch(req);tabFail=0;return out;}
    catch(e){if(++tabFail>=3){tabOffUntil=Date.now()+60000;tabFail=0;tabCache={at:0,id:null};}}
  }
  return swFetch(req);
}};
const persist={save:async(k,v)=>chrome.storage.local.set({[k]:v}),load:async k=>(await chrome.storage.local.get(k))[k]||null};
const metrics=V.createMetrics();
const auth=V.createAuthManager({getToken:readToken,renew,isLoginPage,metrics,expiresAt:t=>jwtExp(t)});
const engine=V.createFetchEngine({transport,auth,metrics,checkpoints:V.createCheckpointStore(persist),scheduler:V.createScheduler(24),timeoutMs:30000});
const detailEngine=V.createDetailEngine({engine,metrics,concurrency:12});
const classifier=V.createSpatialClassifier({nearest:c=>root.nearestScopeDistance_(c),getMeta:async()=>{const S=root.RasidCollectorSpatialSettings;const i=await S?.buildConfiguredIndex?.().catch(()=>null);const m=(await S?.getMeta?.())||{};return {...m,adminName:i?.adminName||m.adminName,sourceMode:i?.sourceMode};}});
const loadSettings=async()=>{ // the same spatial settings the collector (and Rasid's synced settings) use; versioned by content hash
  try{const S=root.RasidCollectorSpatialSettings;const meta=(await S?.getMeta?.())||{};const i=await S?.buildConfiguredIndex?.().catch(()=>null);const snap={...meta,...(i?{adminName:i.adminName,sourceMode:i.sourceMode,featureCount:i.featureCount,segmentCount:i.segmentCount,adminPolygonCount:i.adminPolygonCount,routeNames:(i.routeNames||[]).length,deptSig:i.deptSig||''}:{})};const str=JSON.stringify(snap,Object.keys(snap).sort());let h=0;for(let i=0;i<str.length;i++)h=(h*31+str.charCodeAt(i))|0;
    return {...snap,version:'s'+(h>>>0).toString(36)+'-'+(meta.updatedAt||meta.distanceMeters||'')};}catch{return {};}
};
const classification=V.createClassificationEngine({classifier,loadSettings});
// durable journal (IndexedDB) -> a job survives a service-worker restart / extension reload and resumes only what is missing
const jdb=()=>new Promise((res,rej)=>{const r=indexedDB.open('RasidVNextJournal',1);r.onupgradeneeded=()=>r.result.createObjectStore('kv');r.onsuccess=()=>res(r.result);r.onerror=()=>rej(r.error);});
let _jdb=null;const jopen=()=>_jdb||(_jdb=jdb());
const jtx=async(mode,fn)=>{const db=await jopen();return new Promise((res,rej)=>{const tx=db.transaction('kv',mode);const st=tx.objectStore('kv');let out;try{out=fn(st);}catch(e){rej(e);return;}tx.oncomplete=()=>res(out&&out.result!==undefined?out.result:out);tx.onerror=()=>rej(tx.error);});};
const journalStore={put:(k,v)=>jtx('readwrite',st=>st.put(JSON.stringify(v),k)),get:async k=>{const v=await jtx('readonly',st=>st.get(k));return v?JSON.parse(v):null;},
  keys:async prefix=>{const db=await jopen();return new Promise((res,rej)=>{const out=[];const rq=db.transaction('kv','readonly').objectStore('kv').openKeyCursor(IDBKeyRange.bound(prefix,prefix+'\uffff'));rq.onsuccess=()=>{const c=rq.result;if(c){out.push(c.key);c.continue();}else res(out.sort());};rq.onerror=()=>rej(rq.error);});},
  del:k=>jtx('readwrite',st=>st.delete(k))};
const journal=V.createJournal(journalStore);
/** Can the job resume now? (logged in, a valid/renewable token) */
async function canResume(){try{if(await isLoginPage())return false;let t=await readToken();if(!t)return false;if(jwtExp(t)<=Date.now()+15000){await renew();t=await readToken();if(!t||jwtExp(t)<=Date.now())return false;}return true;}catch{return false;}}
const getKnownFor=async feature=>await io.known();
const jm=V.createJobManager({engine,detailEngine,classification,metricsFactory:()=>metrics,journal,canResume,getKnown:getKnownFor,autoResume:{enabled:true,intervalMs:10000}});
const isEmergency=l=>{try{return sourceIdsOfLicense(l).includes('emergency-unblocking');}catch{return false;}};
/* Known coordinates seeded from the Collector DB (Google Sheet "التراخيص"): one read, then reused so the Center is only asked for NEW permits */
let _seed=null;
async function loadSeed(){if(_seed)return _seed;const m=new Map();try{const o=await journalStore.get('seed:known');if(o&&typeof o.data==='string'){for(const ln of o.data.split(';')){const a=ln.split('|');if(a.length===3)m.set(a[0],{lat:+a[1],lng:+a[2]});}}}catch{}_seed=m;return m;}
let seedJob=null;let auditJob=null;let repairJob=null;let enrichJob=null;
async function seedFromSheet(sheetName='التراخيص'){
  const job=seedJob={status:'running',sheet:sheetName,rows:0,scanned:0,withCoordinates:0,startedAt:Date.now(),errors:[]};
  try{
    const first=await googleSheetPost({action:'readSheetChunk',sheetName,startRow:2,chunkSize:600},{timeoutMs:60000});
    if(!first?.ok)throw new Error(first?.error||'READ_FAILED');
    const headers=first.headers||[];const li=headers.indexOf('رقم الرخصة'),ci=headers.indexOf('إحداثيات الموقع');if(li<0||ci<0)throw new Error('HEADERS_NOT_FOUND');
    job.rows=Math.max(0,Number(first.lastRow||1)-1);const out=new Map();
    const eat=r=>{for(const row of (r.rows||[])){job.scanned++;const lic=String(row[li]??'').trim();if(!lic)continue;const c=parseLicenseCoordinate_(row[ci]);if(c&&Number.isFinite(c.lat)&&Number.isFinite(c.lon)){out.set(lic,[c.lat,c.lon]);}}job.withCoordinates=out.size;};
    eat(first);
    const starts=[];for(let st=2+600;st<=Number(first.lastRow||0);st+=600)starts.push(st);
    let idx=0;const worker=async()=>{while(idx<starts.length){const st=starts[idx++];let ok=false;for(let a=0;a<4&&!ok;a++){const r=await googleSheetPost({action:'readSheetChunk',sheetName,startRow:st,chunkSize:600},{timeoutMs:90000});if(r?.ok){eat(r);ok=true;}else await new Promise(x=>setTimeout(x,1500*(a+1)));}if(!ok){job.errors.push('chunk@'+st);}}};
    await Promise.all(Array.from({length:5},worker));
    if(job.errors.length)throw new Error('CHUNKS_FAILED:'+job.errors.slice(0,3).join(','));
    const data=[...out].map(([k,v])=>k+'|'+v[0]+'|'+v[1]).join(';');
    await journalStore.put('seed:known',{at:Date.now(),sheet:sheetName,count:out.size,data});_seed=null;
    Object.assign(job,{status:'done',stored:out.size,finishedAt:Date.now()});
  }catch(e){Object.assign(job,{status:'failed',error:String(e?.message||e),finishedAt:Date.now()});}
}
/* the add flow reads the whole Collector DB several times (existing, count before, count after): one short-lived snapshot instead of three full getAll() reads */
let _licCache=null,_licAt=0;const licSnap=async()=>{if(_licCache&&Date.now()-_licAt<45000)return _licCache;const a=await allLicenses();_licCache=a;_licAt=Date.now();return a;};
const io={
  async existing(nums){const want=new Set(nums);const m=new Map();for(const l of await licSnap()){if(want.has(String(l.licenseNumber)))m.set(String(l.licenseNumber),l);}return m;},
  async count(){return (await licSnap()).filter(isEmergency).length;},
  async known(){const m=new Map();for(const [k,v] of await loadSeed())m.set(k,v);for(const l of await allLicenses()){const c=String(l.detailsSummary?.['إحداثيات الموقع']||'');const mt=c.match(/(-?\d+(?:\.\d+)?)\s*[,،]\s*(-?\d+(?:\.\d+)?)/);if(!mt)continue;const a=+mt[1],b=+mt[2];
    if(a>15&&a<35&&b>30&&b<60)m.set(String(l.licenseNumber),{lat:a,lng:b});else if(b>15&&b<35&&a>30&&a<60)m.set(String(l.licenseNumber),{lat:b,lng:a});}return m;},
  async stats(){const all=await allLicenses();const o={total:all.length,withCoords:0,byDependency:{},emergency:0,bySection:{}};for(const l of all){const d=l.detailsSummary||{};if(/\d/.test(String(d['إحداثيات الموقع']||'')))o.withCoords++;const t=String(d['التبعية']||'(بدون)');o.byDependency[t]=(o.byDependency[t]||0)+1;if(isEmergency(l))o.emergency++;const sec=String(l.section||'');o.bySection[sec]=(o.bySection[sec]||0)+1;}return o;},
  async putRows(rows,section){_licCache=null;return putRows(rows,section);},
  async registerSession(jobId,session){platformCollectorSessions.set(jobId,{...(platformCollectorSessions.get(jobId)||{}),...session,jobId});if(typeof persistPlatformJobs_==='function')await persistPlatformJobs_();}
};
V.runtime={jm,engine,auth,metrics,transport,journal};
setTimeout(()=>{jm.restoreAll().catch(()=>{});},3000);
/* keep-alive + self-healing: a 30 s alarm wakes a recycled service worker and re-attaches any unfinished journaled job (resumes from its checkpoint, never from zero) */
try{chrome.alarms.create('rasid-vnext-keepalive',{periodInMinutes:0.5});chrome.alarms.onAlarm.addListener(al=>{if(al&&al.name==='rasid-vnext-keepalive')jm.restoreAll().catch(()=>{});});}catch{} // unfinished jobs from before a restart resume on their own
let sheetJob=null,depJob=null;
/* F7 (status sync) — Collector DB leg is native here; the Rasid DB leg is applied by the Rasid UI from the plan's `changed` list */
const probeShape=j=>{const coords=[],tree={};const seen=new Set();const walk=(o,path,dep)=>{if(!o||typeof o!=='object'||dep>7||seen.has(o))return;seen.add(o);
  if(Array.isArray(o)){if(o.length)walk(o[0],path+'[0]',dep+1);return;}
  for(const k of Object.keys(o)){const v=o[k],pp=path+'.'+k;if(dep<=2)tree[pp]=Array.isArray(v)?'array('+v.length+')':typeof v;
    if(/coord|^lat|^lng|^lon|latitude|longitude|^x$|^y$/i.test(k)&&coords.length<12)coords.push([pp,typeof v==='object'?JSON.stringify(v).slice(0,80):v]);
    if(v&&typeof v==='object')walk(v,pp,dep+1);}};walk(j,'$',0);return {tree,coords};};
const f7=V.f7&&V.createF7?V.createF7({jm,io:{collector:{allNumbers:async()=>(await allLicenses()).map(l=>String(l.licenseNumber)),existing:(n)=>io.existing(n),putRows:(rows,sec)=>io.putRows(rows,sec)},rasid:{statuses:async()=>new Map(),updateStatuses:async()=>({failedLicences:[]})}}}):null;
const jobFeature=id=>jm.jobs.get(String(id||''))?.feature;

  /* Fast sheet writer: the legacy upsertBatch reads EVERY column of the whole sheet per call (88k rows => >30s timeout even for 3 records).
     upsertAffiliatedFast reads only the licence column and accepts any sheetName, retries on BUSY. */
  /** Fast sheet writer: batches of `size` records, `conc` batches in flight, 5 attempts each; `prog` (optional) receives running counters so the status call can show real progress. */
  const canonKey=v=>{let s=String(v==null?'':v);const ar='٠١٢٣٤٥٦٧٨٩',fa='۰۱۲۳۴۵۶۷۸۹';s=s.replace(/[٠-٩]/g,c=>String(ar.indexOf(c))).replace(/[۰-۹]/g,c=>String(fa.indexOf(c))).replace(/[\u200B-\u200D\uFEFF]/g,'').replace(/\u00A0/g,' ').trim().replace(/^['’]+|['’]+$/g,'').trim();if(/^\d+\.0+$/.test(s))s=s.replace(/\.0+$/,'');if(/^[\d\s,،]+$/.test(s))s=s.replace(/[\s,،]/g,'');return s;}; // same normalisation as the Apps Script canonicalLicenseKey_
  async function sheetKeyRows(sheetName){ // key -> physical sheet row (first occurrence), same chunked reader
    const out=new Map();const first=await googleSheetPost({action:'readSheetChunk',sheetName,startRow:2,chunkSize:600},{timeoutMs:60000});
    if(!first?.ok)throw new Error(first?.error||'READ_FAILED');const li=(first.headers||[]).indexOf('رقم الرخصة');if(li<0)throw new Error('HEADERS_NOT_FOUND');
    const eat=(r,st)=>{(r.rows||[]).forEach((row,i)=>{const k=canonKey(row[li]);if(k&&!out.has(k))out.set(k,st+i);});};eat(first,2);
    const starts=[];for(let st=602;st<=Number(first.lastRow||0);st+=600)starts.push(st);let idx=0;
    const worker=async()=>{while(idx<starts.length){const st=starts[idx++];let ok=false;for(let a=0;a<6&&!ok;a++){let r;try{r=await googleSheetPost({action:'readSheetChunk',sheetName,startRow:st,chunkSize:600},{timeoutMs:90000});}catch(e){r=null;}if(r?.ok){eat(r,st);ok=true;}else await new Promise(x=>setTimeout(x,1500*(a+1)));}if(!ok)throw new Error('CHUNK_FAILED@'+st);}};
    await Promise.all(Array.from({length:5},worker));return out;}
  async function sheetKeySet(sheetName){ // reads column "رقم الرخصة" of a sheet through the existing readSheetChunk action (5 parallel chunks)
    const out=new Set();const first=await googleSheetPost({action:'readSheetChunk',sheetName,startRow:2,chunkSize:600},{timeoutMs:60000});
    if(!first?.ok)throw new Error(first?.error||'READ_FAILED');const li=(first.headers||[]).indexOf('رقم الرخصة');if(li<0)throw new Error('HEADERS_NOT_FOUND');
    const eat=r=>{for(const row of (r.rows||[])){const k=canonKey(row[li]);if(k)out.add(k);}};eat(first);
    const starts=[];for(let st=602;st<=Number(first.lastRow||0);st+=600)starts.push(st);let idx=0;
    const worker=async()=>{while(idx<starts.length){const st=starts[idx++];let ok=false;for(let a=0;a<6&&!ok;a++){let r;try{r=await googleSheetPost({action:'readSheetChunk',sheetName,startRow:st,chunkSize:600},{timeoutMs:90000});}catch(e){r=null;}if(r?.ok){eat(r);ok=true;}else await new Promise(x=>setTimeout(x,1500*(a+1)));}if(!ok)throw new Error('CHUNK_FAILED@'+st);}};
    await Promise.all(Array.from({length:5},worker));return out;}
  const isBadCell=v=>v==null||typeof v==='object'||String(v).includes('[object');
  /* the legacy details store wins in googleSyncPayload; vNext values (fresh from the Center) must win over it, and placeholder/object cells are never sent */
  function mergedSyncRecord(rec){const l=rec.license||{};const ds=l.detailsSummary||{};const od=rec.detail?.details||{};const out={};
    for(const [k,v] of Object.entries(od)){if(!isBadCell(v)&&String(v).trim()!=='')out[k]=v;}
    for(const [k,v] of Object.entries(ds)){if(k.startsWith('_'))continue;if(!isBadCell(v)&&String(v).trim()!=='')out[k]=v;}
    return {license:l,detail:{...(rec.detail||{}),details:out}};}
  async function fastBuckets(numbers,job){ // parallel version of buildRoutedBatchBuckets (sequential IDB reads took minutes for ~100k) with progress
    const unique=[...new Set((numbers||[]).map(x=>String(x||'').trim()).filter(Boolean))];const buckets=new Map();let i=0,done=0;
    if(job)job.building={done:0,total:unique.length};
    const worker=async()=>{while(i<unique.length){const n=unique[i++];try{let rec=await getLicenseRecordForSync(n);if(rec?.license){rec=mergedSyncRecord(rec);for(const sh of targetSheetsForLicense(rec.license)){const pl=googleSyncPayload(rec,sh);if(pl){if(!buckets.has(sh))buckets.set(sh,[]);buckets.get(sh).push(pl);}}}}catch(_){}
      done++;if(job&&(done%500===0))job.building={done,total:unique.length};}};
    await Promise.all(Array.from({length:40},worker));if(job)job.building={done:unique.length,total:unique.length};return buckets;}
  async function fastPostSheet(sheetName,records,size=150,conc=3,prog,cancelled,action='upsertAffiliatedFast',timeoutMs=90000){
    const res={sheetName,total:records.length,success:0,failed:0,inserted:0,updated:0,errors:[]};
    const starts=[];for(let i=0;i<records.length;i+=size)starts.push(i);let next=0;
    const worker=async()=>{while(next<starts.length&&!(cancelled&&cancelled())){const i=starts[next++];const batch=records.slice(i,i+size);let ok=false,last='';
      for(let a=0;a<10&&!ok;a++){let wr;try{wr=await googleSheetPost({action,sheetName,records:batch},{timeoutMs});}catch(e){wr={ok:false,error:String(e?.message||e)};} /* Apps Script lock BUSY / network blips are retried with growing back-off, never fail the whole sync */
        if(wr?.ok){ok=true;res.success+=Number(wr.success??batch.length);res.inserted+=Number(wr.inserted||0);res.updated+=Number(wr.updated||0);}
        else{last=String(wr?.error||'WRITE_FAILED').slice(0,200);await new Promise(r=>setTimeout(r,(/BUSY/i.test(last)?3000:1500)*(a+1)+Math.random()*1000));}}
      if(!ok){res.failed+=batch.length;if(res.errors.length<3)res.errors.push(last);}
      if(prog)prog({sheetName,done:res.success+res.failed,total:res.total,inserted:res.inserted,updated:res.updated,failed:res.failed});}};
    await Promise.all(Array.from({length:Math.min(conc,starts.length||1)},worker));
    return res;}
/* ===== v0.27.47: STANDALONE Feature-3 run (no Rasid page needed): fetch -> classify -> save to the Collector DB -> pending report for Rasid ===== */
const SA_KEY='rasidStandaloneRun',REPORT_KEY='rasidPendingReport',SA_END=['completed','partial','failed','stopped'];
let saLoop=null;
const saSleep=ms=>new Promise(r=>setTimeout(r,ms));
const saGet=async()=>(await chrome.storage.local.get(SA_KEY))[SA_KEY]||null;
const saSet=async patch=>{const cur=(await saGet())||{};const next={...cur,...patch,updatedAt:Date.now()};await chrome.storage.local.set({[SA_KEY]:next});return next;};
async function saNotifyRasid(report){
  try{chrome.action.setBadgeBackgroundColor({color:'#0b8062'});chrome.action.setBadgeText({text:'1'});}catch{}
  try{const tabs=await chrome.tabs.query({url:['http://127.0.0.1:8765/*','http://localhost:8765/*','https://rasid-platform-2026.web.app/*','https://rasid-platform-2026.firebaseapp.com/*']});
    for(const t of tabs){try{await chrome.scripting.executeScript({target:{tabId:t.id},world:'MAIN',func:r=>window.postMessage({__rasidCollectorLookup:true,channel:'rasid-center-license-lookup-current',type:'collector-pending-report',response:{ok:true,report:r}},'*'),args:[report]});}catch{}}}catch{}
}
async function saWatch(jobId,persist){
  for(;;){await saSleep(2000);const st=jm.status(jobId);
    if(!st||st.ok===false){await saSet({phase:'failed',error:'JOB_NOT_FOUND'});return;}
    await saSet({phase:SA_END.includes(st.status)?'fetched':(st.status==='paused'?'paused':'fetching'),jobStatus:st.status});
    if(SA_END.includes(st.status))break;}
  const st=jm.status(jobId);
  if(st.status!=='completed'){await saSet({phase:st.status==='partial'?'partial':st.status,error:String(st.error||'')});return;}
  let written=0,counts=null;
  await saSet({phase:'classifying'});
  try{await jm.classify(jobId,{mode:'auto'});}catch(e){await saSet({phase:'failed',error:'CLASSIFY_FAILED: '+String(e&&e.message||e)});return;}
  if((await saGet())?.persist===true){
    await saSet({phase:'saving'});
    const pl=await jm.persistPlan(jobId,io);counts=pl.counts||{};
    if((counts.inserted||0)||(counts.updated||0)){const ap=await jm.persistApply(jobId,io);written=Number(ap.written||0);}
  }
  const res=jm.results(jobId,{sample:1});const cs=(res&&res.stats)||{};
  const report={id:jobId,at:Date.now(),status:'completed',total:Number(st.uniqueLicences||st.target||0),target:Number(st.target||0),processed:Number(st.processed||0),
    dependent:Number(cs.dependent||0),nonDependent:Number(cs.nonDependent||0),unclassified:Number((res&&res.unclassified&&res.unclassified.length)||cs.unclassifiable_missing_coordinates||0),
    byDepartment:cs.byDepartment||{},written,counts,settingsVersion:res&&res.settingsVersion||''};
  await chrome.storage.local.set({[REPORT_KEY]:report});
  await saSet({phase:'done',report,written,error:''});
  await saNotifyRasid(report);
}
async function saStart({persist=false}={}){
  if(saLoop)return {ok:false,error:'ALREADY_RUNNING',run:await saGet()};
  let tok;try{tok=await auth.current();}catch(e){return {ok:false,error:String(e&&e.code||e&&e.message||e)};}
  if(!tok)return {ok:false,error:'AUTH_TOKEN_MISSING'};
  const r=await V.f3.startJob(jm,{request:({method,url,body})=>transport.request({method,url,body,token:tok})});
  await chrome.storage.local.remove(REPORT_KEY);
  await saSet({phase:'fetching',jobId:r.jobId,startedAt:Date.now(),persist,error:'',report:null,written:0,jobStatus:'fetching'});
  saLoop=saWatch(r.jobId,persist).catch(async e=>{await saSet({phase:'failed',error:String(e&&e.message||e)});}).finally(()=>{saLoop=null;});
  return {ok:true,jobId:r.jobId,...jm.status(r.jobId)};
}
/* standalone «إضافة لقاعدة الجامع»: its own step, run on the finished fetch */
async function saAdd(){
  const run=await saGet();if(!run||!run.jobId||!jm.jobs.get(run.jobId))return {ok:false,error:'NO_FINISHED_JOB'};
  const st=jm.status(run.jobId);if(st.status!=='completed')return {ok:false,error:'JOB_NOT_COMPLETED'};
  await saSet({phase:'saving'});
  try{const pl=await jm.persistPlan(run.jobId,io);const counts=pl.counts||{};let written=0;
    if((counts.inserted||0)||(counts.updated||0)){const ap=await jm.persistApply(run.jobId,io);written=Number(ap.written||0);}
    const report={...(run.report||{}),written,counts,addedAt:Date.now()};
    await chrome.storage.local.set({[REPORT_KEY]:report});await saSet({phase:'done',report,written,added:true,error:''});
    return {ok:true,written,counts};
  }catch(e){await saSet({phase:'done',error:'ADD_FAILED: '+String(e&&e.message||e)});return {ok:false,error:String(e&&e.message||e)};}
}
/* a recycled service worker re-attaches the watcher (the job itself resumes from its journal) */
async function saResume(){if(saLoop)return;const run=await saGet();if(!run||!run.jobId||!['fetching','paused','saving','fetched'].includes(run.phase))return;if(!jm.jobs.get(run.jobId))return;saLoop=saWatch(run.jobId,run.persist).catch(async e=>{await saSet({phase:'failed',error:String(e&&e.message||e)});}).finally(()=>{saLoop=null;});}
setTimeout(()=>{saResume().catch(()=>{});},6000);
try{chrome.alarms.onAlarm.addListener(al=>{if(al&&al.name==='rasid-vnext-keepalive')saResume().catch(()=>{});});}catch{}

/* ---- Licence view (Rasid "view/permitno" page): flow detail -> workflow + attachment catalogue, and authenticated file download ---- */
const FILE_CODE=/^[0-9A-Za-z]{5,24}$/;
function b64(u8){let s='';for(let i=0;i<u8.length;i+=0x8000)s+=String.fromCharCode.apply(null,u8.subarray(i,i+0x8000));return btoa(s);}
function sniffMime(u8,hdr){const h=String.fromCharCode(...u8.subarray(0,8));if(h.startsWith('%PDF'))return 'application/pdf';if(u8[0]===0x89&&h.slice(1,4)==='PNG')return 'image/png';if(u8[0]===0xFF&&u8[1]===0xD8)return 'image/jpeg';if(h.startsWith('GIF8'))return 'image/gif';if(h.startsWith('RIFF'))return 'image/webp';return String(hdr||'application/octet-stream').split(';')[0];}

/* Unblocking (emergency "فك الحظر") requests of a permit: log + the two attachments the Rasid page shows (work-path KMZ and the execution plan) */
const UB_WANTED=/kmz|kml|مسار|مخطط/i;
async function unblockingOf(list,token){
  const unblocking=[],files=[];
  for(const x of (list||[]).slice(0,8)){
    const who=o=>({name:(o&&(o.partner_name||o.partnerName))||'',org:(o&&o.partner_organization_name)||''});
    let det=null;
    try{const rr=await transport.request({method:'GET',url:`/gateway/prmt-be/V2/api/unblocking/permit/${encodeURIComponent(x.id)}`,token});det=rr&&rr.status===200&&rr.json&&(rr.json.data||rr.json);}catch(_){}
    const src=(det&&det.restrictionChangeLogs)||x.restrictionChangeLogs||[];
    const logs=(Array.isArray(src)?src:[]).map(c=>({date:c.reviewDate||'',reviewer:c.reviewerName||'',org:c.organizationName||'',action:(c.actionType&&c.actionType.descAr)||'',status:(c.requestStatusAfterActionJson&&c.requestStatusAfterActionJson.descAr)||''})).sort((a,b)=>String(a.date).localeCompare(String(b.date)));
    unblocking.push({id:x.id,blockingId:x.blockingId,submittedAt:x.unBlockingDate||(det&&det.unBlockingDate)||'',status:(x.permitunBlockingStatusJson&&x.permitunBlockingStatusJson.descAr)||(det&&det.permitunBlockingStatusJson&&det.permitunBlockingStatusJson.descAr)||'',reason:x.unblockingReason||(det&&det.unblockingReason)||'',contractor:(det&&det.contractor&&(det.contractor.name||det.contractor.applicantContractorName||det.contractor.company_name_ar||det.contractor.consumer_company_name))||'',owner:who((((det&&det.blockingRequestDetailModel)||x.blockingRequestDetailModel||{}).supervisor)||{}),present:{name:String((((det&&det.blockingRequestDetailModel)||x.blockingRequestDetailModel||{}).blockingEntityName)||'').trim(),org:''},logs});
    for(const a of ((det&&det.unBlockingContractorAttachmentDtos)||x.unBlockingContractorAttachmentDtos||[])){
      const raw=String(a&&a.unblockingAttachmentId||'');const i=raw.indexOf('=');const code=(i>0?raw.slice(0,i):raw).trim();const fname=i>0?raw.slice(i+1).trim():'';
      const nm=String(a&&a.attachmentName||'');
      if(!/^[0-9A-Za-z]{5,24}$/.test(code))continue;
      if(UB_WANTED.test(nm)||/\.(kmz|kml)$/i.test(fname))files.push({code,name:nm||fname,desc:fname,kind:'unblock'});
    }
  }
  return {unblocking,files};
}
async function licenseView(flowId){
  flowId=String(flowId||'').replace(/\D/g,'');if(!flowId)return {ok:false,error:'BAD_FLOW_ID'};
  const token=await auth.current();let r=null;
  for(const role of ['PERMIT_CLOSURE_SUPERVISOR','SUPERVISOR']){r=await transport.request({method:'GET',url:`/gateway/prmt-be/V2/api/flow/${flowId}?role=${role}`,token});if(r&&r.status===200&&r.json&&r.json.data)break;}
  const d=r&&r.json&&r.json.data;if(!d)return {ok:false,error:'FLOW_NOT_FOUND:'+(r&&r.status)};
  const pm=d.permitDetailModel||{};const seen=new Set();
  const codeOf=u=>{const m=String(u||'').match(/download\/([0-9A-Za-z]+)/);return m?m[1]:(FILE_CODE.test(String(u||'').trim())?String(u).trim():'');};
  const parse=(s,kind)=>{const out=[];const re=/([0-9A-Za-z]{5,24})=([^=,;|]*)(?:=([^,;|]*))?/g;let m;const str=String(s||'');while((m=re.exec(str))){out.push({code:m[1],name:(m[2]||'').trim(),desc:(m[3]||'').trim(),kind});}return out;};
  const uniq=a=>a.filter(x=>x.code&&!seen.has(kind(x))&&seen.add(kind(x)));const kind=x=>x.kind+':'+x.code;
  const lab=[];for(const x of (pm.laboratory&&pm.laboratory.tblPermitLabReportsDataDtos)||[])lab.push({code:x.labReportIdentifier,name:x.labReportName||'تقرير المختبر',date:x.labReportUploadDate||'',kind:'lab'});
  const before=(pm.imagesSrcUrls||[]).map((u,i)=>({code:codeOf(u),name:'صورة '+(i+1),kind:'before'}));
  const after=(d.postCompletionImagesUrls||[]).map((u,i)=>({code:codeOf(u),name:'صورة '+(i+1),kind:'after'}));
  const contractor=[...parse(d.attachmentFileIds,'contractor'),...((pm.permitRequestManagementModels||[]).flatMap(x=>parse(x&&x.attachmentFileIds,'contractor')))];
  const consultant=(d.consultantClosureApproveReasons||[]).flatMap(x=>parse(x&&x.attachmentFileIds,'consultant'));
  const reason=pm.excavationReasonFileId?[{code:String(pm.excavationReasonFileId),name:pm.excavationReasonFileName||'مرفق سبب الحفر',kind:'reason'}]:[];
  const mapped=(V.registry&&V.registry.mapPermitDetailFields)?V.registry.mapPermitDetailFields(pm):{};
  const changeLog=(d.changeLog||[]).map(c=>({id:c.id,date:c.actionDate||'',reviewer:c.requestReviewer||'',org:c.actionOrganization||'',action:(c.actionType&&c.actionType.descAr)||'',type:(c.changeLogType&&c.changeLogType.descAr)||'',status:(c.requestStatus&&c.requestStatus.descAr)||''})).sort((a,b)=>String(a.date).localeCompare(String(b.date)));
  const ubList=(Array.isArray(pm.unBlockingRequests)&&pm.unBlockingRequests.length?pm.unBlockingRequests:(Array.isArray(d.unBlockingRequests)?d.unBlockingRequests:[])).slice(0,8);
  const unb=await unblockingOf(ubList,token);const unblocking=unb.unblocking;
  return {ok:true,flowId,permitId:d.permitId,licenseNumber:pm.requestId||'',closureStatus:(d.closureRequestStatusJson&&d.closureRequestStatusJson.descAr)||'',requestActionDate:d.requestActionDate||'',addedDate:d.addedDate||'',rejectionReason:d.rejectionReason||'',returnReason:d.returnReason||'',
    changeLog,unblocking,fields:mapped,coordinates:(pm.tblPermitRoutesDtos||pm.permitRoutes||[]).slice(0,400).map(x=>({lat:x.yCoordinate,lng:x.xCoordinate})).filter(x=>x.lat&&x.lng),
    attachments:{lab:uniq(lab),before:uniq(before),after:uniq(after),contractor:uniq(contractor),consultant:uniq(consultant),reason:uniq(reason),unblock:uniq(unb.files)}};
}
/* Unblocking request detail (read-only): permit fields, supervisors, blocking supervisor and the full licence route as drawn in the Center */
async function unblockingDetail({id,permitId,light}={}){
  id=String(id||'').replace(/\D/g,'');permitId=String(permitId||'').replace(/[^0-9A-Za-z-]/g,'');
  if(!id&&!permitId)return {ok:false,error:'BAD_ID'};
  const token=await auth.current();
  const flat=o=>{const r={};if(o&&typeof o==='object'&&!Array.isArray(o))for(const k of Object.keys(o).slice(0,120)){let v=o[k];if(v&&typeof v==='object'&&!Array.isArray(v))v=v.descAr||v.nameAr||v.name||v.value||'';if(v==null||typeof v==='object')continue;r[k]=String(v).slice(0,200);}return r;};
  const get=async url=>{try{const rr=await transport.request({method:'GET',url,token});return rr&&rr.status===200&&rr.json?(rr.json.data||rr.json):null;}catch(_){return null;}};
  const det=id?await get(`/gateway/prmt-be/V2/api/unblocking/permit/${encodeURIComponent(id)}`):null;
  const pid=permitId||String((det&&(det.permitId||(det.permitDetailModel&&det.permitDetailModel.id)))||'');
  const pd=(pid&&!light)?await get(`/gateway/prmt-be/V2/api/permit/${encodeURIComponent(pid)}?isPermit=true`):null;
  const pm=(pd&&(pd.permitDetailModel||pd))||(det&&det.permitDetailModel)||{};
  const bl=(det&&det.blockingRequestDetailModel)||{};
  const rs=Array.isArray(pm.tblPermitRoutesDtos)?pm.tblPermitRoutesDtos:(Array.isArray(pd&&pd.tblPermitRoutesDtos)?pd.tblPermitRoutesDtos:(Array.isArray(pm.permitRoutes)?pm.permitRoutes:[]));
  const coordinates=[];for(const r of rs.slice(0,3000)){const x=Number(r&&(r.xCoordinate??r.xcoordinate??r.coordinateX??r.lng??r.longitude)),y=Number(r&&(r.yCoordinate??r.ycoordinate??r.coordinateY??r.lat??r.latitude));if(Number.isFinite(x)&&Number.isFinite(y)&&x&&y)coordinates.push([Math.round(y*1e6)/1e6,Math.round(x*1e6)/1e6]);}
  const mapped=(V.registry&&V.registry.mapPermitDetailFields)?V.registry.mapPermitDetailFields(pd||{permitDetailModel:pm}):{};
  const others=[];const ul=(Array.isArray(pm.unBlockingRequests)&&pm.unBlockingRequests.length?pm.unBlockingRequests:(Array.isArray(pd&&pd.unBlockingRequests)?pd.unBlockingRequests:(Array.isArray(det&&det.unBlockingRequests)?det.unBlockingRequests:[])));
  for(const x of ul.slice(0,12)){if(!x||String(x.id)===id)continue;const att=[];for(const a of (x.unBlockingContractorAttachmentDtos||[])){const raw=String(a&&a.unblockingAttachmentId||'');const i=raw.indexOf('=');const code=(i>0?raw.slice(0,i):raw).trim();if(/^[0-9A-Za-z]{5,24}$/.test(code))att.push({name:String(a&&a.attachmentName||'').slice(0,160),code,file:(i>0?raw.slice(i+1).trim():'').slice(0,200)});}
    others.push({id:String(x.id||''),status:(x.permitunBlockingStatusJson&&x.permitunBlockingStatusJson.descAr)||'',date:x.unBlockingDate||'',reason:String(x.unblockingReason||'').slice(0,200),attachments:att});}
  return {ok:!!(det||pd),id,permitId:pid,others,fields:mapped,permit:flat(pm),exc:flat(pm.excavationDetails),work:flat(pm.workPath),
    permitSupervisor:flat((pd&&pd.supervisor)||pm.supervisor||{}),blockingSupervisor:flat(bl.supervisor||{}),blocking:flat(bl),
    unblocking:flat(det||{}),coordinates};
}
async function licenseFile(code){
  code=String(code||'').trim();if(!FILE_CODE.test(code))return {ok:false,error:'BAD_FILE_CODE'};
  const token=await auth.current();
  const res=await fetch(ORIGIN+'/gateway/prmt-be/V2/internal/images/download/'+code,{credentials:'include',headers:{'X-Authorization':'Bearer '+token}});
  if(!res.ok)return {ok:false,error:'DOWNLOAD_FAILED:'+res.status};
  const u8=new Uint8Array(await res.arrayBuffer());if(u8.length>14*1024*1024)return {ok:false,error:'FILE_TOO_LARGE'};
  return {ok:true,code,size:u8.length,mime:sniffMime(u8,res.headers.get('content-type')),base64:b64(u8)};
}
/* ---- Processing history (read-only): index of closure requests + compact workflow log per flow.
   Rasid keeps the summary in its own DB so the Center is not needed again for these licences. ---- */
const HIST_ROLES=['PERMIT_CLOSURE_SUPERVISOR','SUPERVISOR'];

async function unblockingIndex({page=1,pageSize=100,permitType=2,statusId=1}={}){
  page=Math.max(1,Number(page)||1);pageSize=Math.min(100,Math.max(10,Number(pageSize)||100));
  const token=await auth.current();
  const r=await transport.request({method:'POST',url:'/gateway/prmt-be/V2/api/unblocking/permit/list',body:{page,pageSize,sort:['permitUnblockingStatusId,ASC'],unBlockingId:null,projectName:null,ownerPartner:null,contractorProfileId:null,intersectionType:null,permitId:null,streetName:null,submissionStartDate:null,submissionEndDate:null,governorate:null,neighborhood:null,permitType:Number(permitType)||2,permitUnblockingStatusId:statusId==null?null:Number(statusId)},token});
  const j=r&&r.json;const rows=Array.isArray(j&&j.data&&j.data.data)?j.data.data:(Array.isArray(j&&j.data)?j.data:null);
  if(!r||r.status!==200||!rows)return {ok:false,error:'LIST_FAILED:'+(r&&r.status)};
  const att=a=>(Array.isArray(a)?a:[]).map(x=>{const raw=String(x&&x.unblockingAttachmentId||'');const i=raw.indexOf('=');return {name:String(x&&x.attachmentName||'').slice(0,160),code:(i>0?raw.slice(0,i):raw).trim(),file:(i>0?raw.slice(i+1).trim():'').slice(0,200)}});
  return {ok:true,page,pageSize,count:rows.length,total:Number((j&&j.data&&j.data.totalCount)??(j&&j.totalCount)??0)||null,rows:rows.map(x=>{const pr=x.projectRequest||{},c=x.contractor||{},pd=x.permitDetailModel||{};return {id:x.id,blockingId:x.blockingId,permitId:x.permitId,no:String(x.permitRequestId||pd.requestId||''),statusCode:(x.permitunBlockingStatusJson&&x.permitunBlockingStatusJson.code)||null,status:(x.permitunBlockingStatusJson&&x.permitunBlockingStatusJson.descAr)||'',submittedAt:x.unBlockingDate||'',permitType:x.permitType||null,contractor:String(c.consumer_company_name||c.consumer_name||'').slice(0,200),contractorRep:String(c.consumer_name||'').slice(0,160),contractorPhone:String(c.consumer_number||'').slice(0,40),contractorEmail:String(c.consumer_email||'').slice(0,160),project:String(pr.project_name||'').slice(0,300),projectCode:String(pr.project_code||'').slice(0,60),pathLength:pr.path_length==null?null:Number(pr.path_length),reason:String(x.unblockingReason||'').slice(0,300),attachments:att(x.unBlockingContractorAttachmentDtos)}})};
}
async function emergencyIndex({page=1,pageSize=100}={}){
  page=Math.max(1,Number(page)||1);pageSize=Math.min(100,Math.max(10,Number(pageSize)||100));
  const token=await auth.current();
  const r=await transport.request({method:'POST',url:'/gateway/prmt-be/V2/api/unblocking/permit/list',body:{page,pageSize,sort:['permitUnblockingStatusId,ASC'],unBlockingId:null,projectName:null,ownerPartner:null,contractorProfileId:null,intersectionType:null,permitId:null,streetName:null,submissionStartDate:null,submissionEndDate:null,governorate:null,neighborhood:null,permitType:1,permitUnblockingStatusId:null},token});
  const j=r&&r.json;const rows=Array.isArray(j&&j.data&&j.data.data)?j.data.data:(Array.isArray(j&&j.data)?j.data:null);
  if(!r||r.status!==200||!rows)return {ok:false,error:'LIST_FAILED:'+(r&&r.status)};
  return {ok:true,page,pageSize,count:rows.length,total:Number((j&&j.data&&j.data.totalCount)??(j&&j.totalCount)??0)||null,pages:Number((j&&j.data&&j.data.totalPages)??0)||null,rows:rows.map(x=>({id:x.id,no:String(x.permitRequestId||(x.permitDetailModel&&x.permitDetailModel.requestId)||''),pid:x.permitId,st:(x.permitunBlockingStatusJson&&x.permitunBlockingStatusJson.descAr)||'',d:x.unBlockingDate||''}))};
}
async function emergencyView({ids}={}){
  const list=(Array.isArray(ids)?ids:[]).map(i=>({id:String(i).replace(/\D/g,'')})).filter(x=>x.id).slice(0,8);
  if(!list.length)return {ok:false,error:'NO_IDS'};
  const token=await auth.current();const u=await unblockingOf(list,token);
  return {ok:true,unblocking:u.unblocking,attachments:{unblock:u.files}};
}
async function historyIndex({role,page=0,pageSize=200}={}){
  role=HIST_ROLES.includes(role)?role:HIST_ROLES[0];page=Math.max(0,Number(page)||0);pageSize=Math.min(200,Math.max(10,Number(pageSize)||200));
  const token=await auth.current();
  const r=await transport.request({method:'POST',url:`/gateway/prmt-be/V2/api/flow/list?role=${role}`,body:{page,pageSize,sort:['addedDate,DESC','id,DESC']},token});
  const j=r&&r.json;const rows=Array.isArray(j&&j.data)?j.data:(Array.isArray(j&&j.data&&j.data.data)?j.data.data:null);
  if(!r||r.status!==200||!rows)return {ok:false,error:'LIST_FAILED:'+(r&&r.status)};
  return {ok:true,role,page,pageSize,count:rows.length,total:Number((j&&j.totalCount)??(j&&j.data&&j.data.totalCount)??0)||null,
    rows:rows.map(x=>({id:x.id,no:String((x.permitDetailModel&&x.permitDetailModel.requestId)||''),st:x.closureRequestStatus,stText:(x.closureRequestStatusJson&&x.closureRequestStatusJson.descAr)||'',added:x.addedDate||'',init:x.initialClosureDate||'',fin:x.finalClosureDate||''}))};
}
async function historyDetail({flowIds,role}={}){
  const ids=(Array.isArray(flowIds)?flowIds:[]).map(x=>String(x||'').replace(/\D/g,'')).filter(Boolean).slice(0,12);
  const token=await auth.current();const roles=HIST_ROLES.includes(role)?[role,...HIST_ROLES.filter(x=>x!==role)]:HIST_ROLES;
  const approve=a=>(Array.isArray(a)?a:[]).map(z=>({s:(z&&((z.status&&z.status.descAr)||z.status||z.decision||z.action))||'',d:(z&&(z.addedDate||z.actionDate))||''}));
  const one=async id=>{
    let d=null,used='';for(const rl of roles){const r=await transport.request({method:'GET',url:`/gateway/prmt-be/V2/api/flow/${id}?role=${rl}`,token});if(r&&r.status===200&&r.json&&r.json.data){d=r.json.data;used=rl;break;}}
    if(!d)return {id,ok:false,error:'FLOW_NOT_FOUND'};
    const pm=d.permitDetailModel||{};
    const ev=(Array.isArray(d.changeLog)?d.changeLog:[]).filter(Boolean).map(c=>({d:c.actionDate||'',a:(c.actionType&&c.actionType.descAr)||'',s:(c.requestStatus&&c.requestStatus.descAr)||'',t:(c.changeLogType&&c.changeLogType.descAr)||'',r:c.requestReviewer||'',o:c.actionOrganization||''})).sort((a,b)=>String(a.d).localeCompare(String(b.d)));
    return {id,ok:true,role:used,no:String(pm.requestId||''),st:d.closureRequestStatus,stText:(d.closureRequestStatusJson&&d.closureRequestStatusJson.descAr)||'',added:d.addedDate||'',init:d.initialClosureDate||pm.initialClosureDate||'',fin:d.finalClosureDate||pm.finalClosureDate||'',returnReason:d.returnReason||'',rejectionReason:d.rejectionReason||'',
      consultant:approve(d.consultantClosureApproveReasons),owner:approve(d.ownerClosureApproveReasons),center:approve(d.ripcClosureApproveReasons),events:ev};
  };
  const out=new Array(ids.length);let i=0;
  await Promise.all(Array.from({length:Math.min(4,ids.length)},async()=>{while(i<ids.length){const k=i++;try{out[k]=await one(ids[k]);}catch(e){out[k]={id:ids[k],ok:false,error:String(e&&e.message||e)};}}}));
  return {ok:true,items:out};
}
/*UBSHEET:BEGIN*/
/* ---- Unblocking sheet («طلبات فك الحظر»): a durable sheet of the DEPENDENT ordinary «جديد» requests inside the Collector's own IndexedDB 'RasidUnblockingSheet'.
   Pure factory (no chrome.* / indexedDB access): every dependency is injected so it is unit-tested in Node with a mocked transport. Never downloads the whole «جديد» list:
   newest-first incremental discovery stops at the first page that has nothing unknown inside the window. ---- */
function createUnblockingSheet(d){
  const DAY=86400000, DETAIL_CONC=Math.max(1,d.detailConcurrency||6), PAGE=100;
  const now=d.now||(()=>Date.now()), sleep=d.sleep||(ms=>new Promise(r=>setTimeout(r,ms)));
  const DEFAULT_SORT=['permitUnblockingStatusId,ASC'], SORTS=[['unBlockingDate,DESC'],['id,DESC']];
  const store=d.store;
  let running=null, ctl={stop:false}, current=null, events=[], evSeq=0;
  const AR='٠١٢٣٤٥٦٧٨٩', FA='۰۱۲۳۴۵۶۷۸۹';
  const enDigits=v=>String(v==null?'':v).replace(/[٠-٩]/g,c=>String(AR.indexOf(c))).replace(/[۰-۹]/g,c=>String(FA.indexOf(c)));
  const numOf=v=>{if(v==null||v==='')return null;const n=Number(enDigits(v).replace(/[^\d.\-]/g,''));return Number.isFinite(n)?n:null;};
  const text=v=>{if(v==null)return '';if(Array.isArray(v))return [...new Set(v.map(text).filter(Boolean))].join('، ');if(typeof v==='object'){for(const k of ['descAr','nameAr','name_ar','name']){const z=text(v[k]);if(z)return z;}return '';}return String(v).trim();};
  const isFatal=e=>!!e&&(e.fatal||e.code==='CENTER_LOGIN_REQUIRED'||e.code==='AUTH_TOKEN_MISSING'||e.code==='AUTH_RENEW_TIMEOUT'||e.code==='AUTH_RENEW_NOT_EFFECTIVE'||e.code==='STOPPED'||e.code==='NETWORK');
  const stopErr=()=>Object.assign(new Error('STOPPED'),{code:'STOPPED'});

  /* ---------- status / type / attachments ---------- */
  function statusOf(x){
    const sj=(x&&(x.permitunBlockingStatusJson||x.statusJson))||null, idv=x&&x.permitUnblockingStatusId!=null?x.permitUnblockingStatusId:(sj&&sj.id!=null?sj.id:null);
    const desc=text(sj&&sj.descAr), code=sj&&sj.code!=null?sj.code:(idv!=null?idv:null);
    let isNew=null;
    if(/جديد/.test(desc))isNew=true;else if(idv!=null&&Number(idv)===1)isNew=true;else if(desc)isNew=false;else if(code!=null&&numOf(code)!=null)isNew=numOf(code)===1;
    return {code,text:desc,isNew};
  }
  const typeOf=x=>{const t=x&&x.permitType;if(t==null)return null;if(typeof t==='object')return numOf(t.id!=null?t.id:t.code);return numOf(t);};
  const isOrdinary=x=>{const t=typeOf(x);return t==null||t===2;};          // never the emergency requests (permitType 1)
  const isCandidate=x=>{if(!x||x.id==null)return false;const s=statusOf(x);return isOrdinary(x)&&s.isNew!==false;};
  const parseAtt=a=>(Array.isArray(a)?a:[]).map(x=>{const raw=String(x&&x.unblockingAttachmentId||'');const i=raw.indexOf('=');return {name:String(x&&x.attachmentName||'').slice(0,160),code:(i>0?raw.slice(0,i):raw).trim(),file:(i>0?raw.slice(i+1).trim():'').slice(0,200)};});
  const RX={WORKPATH_KMZ:/kmz|kml|مسار/i,EXEC_DRAWINGS:/مخطط|plan|drawing/i,SITE_PHOTO_REPORT:/صور|تقرير|photo|report/i};
  const DOC_KEYS=['EXEC_DRAWINGS','WORKPATH_KMZ','SITE_PHOTO_REPORT'];
  function attKind(a){const s=(a.name||'')+' '+(a.file||'');if(/\.(kmz|kml)$/i.test(a.file||'')||RX.WORKPATH_KMZ.test(s))return 'WORKPATH_KMZ';if(RX.EXEC_DRAWINGS.test(s))return 'EXEC_DRAWINGS';if(RX.SITE_PHOTO_REPORT.test(s))return 'SITE_PHOTO_REPORT';return 'OTHER';}
  function docsOf(atts){const all=atts.map(a=>(a.name||'')+' '+(a.file||'')).join(' | ');const missing=DOC_KEYS.filter(k=>!RX[k].test(all));return {docsComplete:missing.length===0,missingDocs:missing};}

  /* ---------- geometry: nearest distance to a department scope (same grid/cell as the settings index) ---------- */
  function segDist(lon,lat,a,b){const R=6371000,k=Math.PI/180,c=Math.cos(lat*k);const ax=(a[0]-lon)*k*c*R,ay=(a[1]-lat)*k*R,bx=(b[0]-lon)*k*c*R,by=(b[1]-lat)*k*R;const dx=bx-ax,dy=by-ay,L=dx*dx+dy*dy;let t=L?-(ax*dx+ay*dy)/L:0;t=Math.max(0,Math.min(1,t));return Math.hypot(ax+t*dx,ay+t*dy);}
  function nearestInGrid(sc,cell,lon,lat){
    const x=Math.floor(lon/cell),y=Math.floor(lat/cell),seen=new Set();let best=Infinity,road='';
    for(let r=0;r<=3;r++){
      for(let dx=-r;dx<=r;dx++)for(let dy=-r;dy<=r;dy++){if(r>0&&Math.abs(dx)!==r&&Math.abs(dy)!==r)continue;
        for(const seg of sc.grid.get(`${x+dx}:${y+dy}`)||[]){if(seen.has(seg))continue;seen.add(seg);const q=segDist(lon,lat,seg.a,seg.b);if(q<best){best=q;road=seg.roadName||'';}}}
      if(Number.isFinite(best)&&best<Math.max(100,sc.thresholdM*2))break;
    }
    return {best,road};
  }
  const SCOPE_PRIO={transport:1,main:2,bridge:3};
  /** Every department whose scope passes within its threshold of ANY point of the request's line (shared line / near two scopes => several departments).
      `base(point)` is the Collector's existing single-point classifier (admin scope check + threshold); `idx` is the configured settings index. */
  async function classifyMulti(points,idx,base){
    const by=new Map();let inside=false;
    for(const p of points){
      const b=await base({lat:p.lat,lng:p.lng});
      if(b&&b.reason==='outside_admin_scope')continue;
      inside=true;
      if(idx&&idx.deptScopes){
        for(const k of Object.keys(idx.deptScopes)){const sc=idx.deptScopes[k];if(!sc)continue;const n=nearestInGrid(sc,idx.cell,p.lng,p.lat);
          if(Number.isFinite(n.best)&&n.best<=sc.thresholdM){const cur=by.get(sc.label);if(!cur||n.best<cur.distance)by.set(sc.label,{department:sc.label,scope:k,distance:n.best,thr:sc.thresholdM,road:n.road});}}
      }else if(b&&b.dependency==='تابع'&&b.department){const cur=by.get(b.department);const dist=Number(b.distance);if(!cur||dist<cur.distance)by.set(b.department,{department:b.department,scope:b.scope||'admin',distance:dist,thr:Number(b.sensitivity)||50,road:b.matchedLayer||''});}
    }
    const list=[...by.values()].sort((a,b)=>(a.distance/a.thr)-(b.distance/b.thr)||(SCOPE_PRIO[a.scope]||9)-(SCOPE_PRIO[b.scope]||9));
    return {dependency:list.length?'تابع':'غير تابع',insideAdmin:inside,departments:list.map((h,i)=>({department:h.department,scope:h.scope,distance:Math.round(h.distance*10)/10,primary:i===0,source:'auto'}))};
  }

  /* ---------- transport with retry (the Center answers 5xx / drops now and then) ---------- */
  async function call(req,tries=4){
    let last=null;
    for(let a=0;a<tries;a++){
      if(ctl.stop)throw stopErr();
      try{
        const token=await d.token();
        const r=await d.request({...req,token});
        const st=Number(r&&r.status)||0;
        if(st===401||st===403){try{await d.onUnauthorized?.(token);}catch(e){if(isFatal(e))throw e;}last=Object.assign(new Error('AUTH_'+st),{code:'AUTH_FAILED',status:st});await sleep(300*(a+1));continue;}
        if(st===0||st===429||st>=500){last=Object.assign(new Error('HTTP_'+st),{code:'HTTP_'+st,status:st});await sleep(Math.min(8000,600*Math.pow(2,a)));continue;}
        return r;
      }catch(e){
        if(isFatal(e))throw e;
        last=e;await sleep(Math.min(8000,600*Math.pow(2,a)));
      }
    }
    throw Object.assign(new Error('NETWORK:'+(last&&last.message||'')),{code:'NETWORK',cause:last});
  }
  async function listPage(page,sort,tries){
    const r=await call({method:'POST',url:'/gateway/prmt-be/V2/api/unblocking/permit/list',body:{page,pageSize:PAGE,sort,unBlockingId:null,projectName:null,ownerPartner:null,contractorProfileId:null,intersectionType:null,permitId:null,streetName:null,submissionStartDate:null,submissionEndDate:null,governorate:null,neighborhood:null,permitType:2,permitUnblockingStatusId:1}},tries);
    const j=r&&r.json,rows=Array.isArray(j&&j.data&&j.data.data)?j.data.data:(Array.isArray(j&&j.data)?j.data:null);
    if(!r||r.status!==200||!rows)return {ok:false,status:r&&r.status,rows:[],total:null};
    const total=Number((j.data&&j.data.totalCount)??j.totalCount??0)||null;
    return {ok:true,rows,total,pages:total?Math.ceil(total/PAGE):null};
  }
  const detailOf=async id=>call({method:'GET',url:`/gateway/prmt-be/V2/api/unblocking/permit/${encodeURIComponent(id)}`});

  /* ---------- ordering ---------- */
  const tOf=x=>{const t=Date.parse(String(x&&(x.unBlockingDate||x.submittedAt)||'').replace(' ','T'));return Number.isFinite(t)?t:null;};
  const newer=(a,b)=>{const ta=tOf(a),tb=tOf(b);if(ta!=null&&tb!=null&&ta!==tb)return ta-tb;return (numOf(a.id)||0)-(numOf(b.id)||0);};   // >0 => a is newer than b
  function monotone(rows){let desc=0,asc=0;for(let i=1;i<rows.length;i++){const c=newer(rows[i-1],rows[i]);if(c>0)desc++;else if(c<0)asc++;}return desc>=asc*3&&desc>0?'desc':asc>=desc*3&&asc>0?'asc':desc===0&&asc===0?'flat':'mixed';}
  /** Auto-detect where the NEW requests sit: try the server-side newest-first sorts, verify by comparing the first and last page, else fall back to the default order and read which end is newest. */
  async function detectOrder(){
    const tried=[];
    // the Center's own default order is newest-first: confirm it with the first and last page before trying anything experimental
    try{
      const d1=await listPage(1,DEFAULT_SORT);
      if(d1.ok&&d1.rows.length){
        const dp=d1.pages||1;
        if(dp<=1){if(monotone(d1.rows)!=='asc')return {sort:DEFAULT_SORT,dir:'desc',pages:1,how:'default-single-page',at:now(),tried};}
        else{const dl=await listPage(dp,DEFAULT_SORT);if(dl.ok&&dl.rows.length&&newer(d1.rows[0],dl.rows[dl.rows.length-1])>0&&monotone(d1.rows)!=='asc')return {sort:DEFAULT_SORT,dir:'desc',pages:dp,how:'default-order',at:now(),tried};tried.push('default:not-newest-first');}
      }
    }catch(e){if(e&&(e.code==='STOPPED'||e.code==='CENTER_LOGIN_REQUIRED'||e.code==='AUTH_TOKEN_MISSING'))throw e;tried.push('default:error');}
    for(const sort of SORTS){
      let p1;try{p1=await listPage(1,sort,1);}catch(e){if(e&&(e.code==='STOPPED'||e.code==='CENTER_LOGIN_REQUIRED'||e.code==='AUTH_TOKEN_MISSING'))throw e;tried.push(sort[0]+':rejected');continue;}
      if(!p1.ok||!p1.rows.length){tried.push(sort[0]+':fail');continue;}
      const pages=p1.pages||1;
      if(pages<=1){if(monotone(p1.rows)!=='asc')return {sort,dir:'desc',pages:1,how:'single-page',at:now(),tried};tried.push(sort[0]+':asc');continue;}
      let pl;try{pl=await listPage(pages,sort,1);}catch(e){tried.push(sort[0]+':rejected');continue;}
      if(pl.ok&&pl.rows.length&&newer(p1.rows[0],pl.rows[pl.rows.length-1])>0&&monotone(p1.rows)!=='asc')return {sort,dir:'desc',pages,how:'sort',at:now(),tried};
      tried.push(sort[0]+':ignored');
    }
    const p1=await listPage(1,DEFAULT_SORT);
    if(!p1.ok||!p1.rows.length)return {sort:DEFAULT_SORT,dir:'desc',pages:1,how:'empty',at:now(),tried};
    const pages=p1.pages||1;let dir='desc',how='fallback-first-page';
    if(pages>1){const pl=await listPage(pages,DEFAULT_SORT);if(pl.ok&&pl.rows.length){const c=newer(p1.rows[0],pl.rows[pl.rows.length-1]);if(c<0){dir='asc';how='fallback-last-page';}else if(c===0)how='fallback-unsure';}}
    else if(monotone(p1.rows)==='asc'){dir='asc';how='fallback-page-order';}
    return {sort:DEFAULT_SORT,dir,pages,how,at:now(),tried};
  }

  /* ---------- row building ---------- */
  function routePoints(pm){
    const rs=Array.isArray(pm&&pm.tblPermitRoutesDtos)?pm.tblPermitRoutesDtos:(Array.isArray(pm&&pm.permitRoutes)?pm.permitRoutes:[]);
    const pts=[];for(const r of rs){const x=numOf(r&&(r.xCoordinate??r.xcoordinate??r.coordinateX??r.lng??r.longitude)),y=numOf(r&&(r.yCoordinate??r.ycoordinate??r.coordinateY??r.lat??r.latitude));if(x&&y&&y>15&&y<35&&x>30&&x<60)pts.push({lat:y,lng:x});}
    if(pts.length<=8)return pts;const out=[];for(let i=0;i<8;i++)out.push(pts[Math.round(i*(pts.length-1)/7)]);return out;
  }
  function pmOf(data,x){return (data&&data.permitDetailModel)||(x&&x.permitDetailModel)||{};}
  function buildRow(x,data,fields,points,cls,prev){
    data=data||{};fields=fields||{};x=x||{};
    const pm=pmOf(data,x),pr=x.projectRequest||data.projectRequest||{},c=x.contractor||data.contractor||{},st=statusOf(x.permitunBlockingStatusJson?x:data.permitunBlockingStatusJson?data:x);
    const atts=parseAtt(data.unBlockingContractorAttachmentDtos&&data.unBlockingContractorAttachmentDtos.length?data.unBlockingContractorAttachmentDtos:x.unBlockingContractorAttachmentDtos).map(a=>({...a,kind:attKind(a)}));
    const dc=docsOf(atts),t=now();
    const sup=(data.supervisor&&data.supervisor.partner_organization_name)||((data.blockingRequestDetailModel||{}).supervisor||{}).partner_organization_name||'';
    const route0=points[0]||{};
    const prevDeps=prev&&prev.departments||[];
    const row={
      id:String(x.id),blockingId:x.blockingId!=null?x.blockingId:(data.blockingId!=null?data.blockingId:null),permitId:x.permitId!=null?x.permitId:(data.permitId!=null?data.permitId:(pm.id!=null?pm.id:null)),
      licenseNumber:String(x.permitRequestId||pm.requestId||x.no||'').trim(),
      statusCode:st.code!=null?st.code:1,status:st.text||'جديد',statusText:st.text||'جديد',submittedAt:x.unBlockingDate||data.unBlockingDate||'',
      contractor:text(c.consumer_company_name||c.consumer_name||c.name||c.applicantContractorName||c.company_name_ar||fields['اسم المقاول']).slice(0,200),
      contractorRep:text(c.consumer_name).slice(0,160),contractorPhone:text(c.consumer_number).slice(0,40),contractorEmail:text(c.consumer_email).slice(0,160),
      project:text(pr.project_name||fields['اسم المشروع']).slice(0,300),projectCode:text(pr.project_code).slice(0,60),
      road:text(fields['اسم الشارع']),owner:text(fields['اسم الجهة المشرفة']||sup),digType:text(fields['نوع الحفر']||fields['وصف طريقة الحفر']),
      lengthM:numOf(fields['طول الرخصة'])||numOf(pr.path_length),durationDays:numOf(fields['مدة الرخصة']),
      latitude:route0.lat!=null?route0.lat:null,longitude:route0.lng!=null?route0.lng:null,routePoints:points.map(p=>[p.lat,p.lng]),
      departments:cls.departments,dependency:'تابع',attachments:atts,docsComplete:dc.docsComplete,missingDocs:dc.missingDocs,
      reason:text(x.unblockingReason||data.unblockingReason).slice(0,300),consultant:text(fields['اسم الاستشاري']),
      closedAtCenter:false,firstSeenAt:prev&&prev.firstSeenAt||t,updatedAt:t,centerCheckedAt:t,settingsVersion:cls.settingsVersion||''
    };
    if(prev&&prev.departmentsLocked){row.departments=prevDeps;row.departmentsLocked=true;}
    return row;
  }

  /* ---------- state ---------- */
  const Seen={set:null,async load(){if(this.set)return this.set;const o=await store.getKv('seen');this.set=new Set(o&&typeof o.ids==='string'&&o.ids?o.ids.split(','):[]);return this.set;},
    async save(){await store.setKv('seen',{v:1,ids:[...this.set].join(',')});}};
  async function getMeta(){return (await store.getKv('meta'))||{};}
  async function patchMeta(p){const m={...(await getMeta()),...p};await store.setKv('meta',m);return m;}
  const getPending=async()=>(await store.getKv('pending'))||{};
  const setPending=o=>store.setKv('pending',o);
  function event(job,message,extra){const e={seq:++evSeq,at:now(),message,...(extra||{})};events.push(e);if(events.length>40)events.shift();job.message=message;try{d.onEvent?.(e,job);}catch{}}
  const persistJob=async job=>{job.updatedAt=now();await store.setKv('job',job);};

  async function pool(items,n,fn){
    let i=0,halt=null;
    const w=async()=>{while(i<items.length&&!halt){if(ctl.stop){halt=stopErr();return;}const x=items[i++];try{await fn(x);}catch(e){if(isFatal(e)){halt=e;return;}if(d.onError)d.onError(e,x);}}};
    await Promise.all(Array.from({length:Math.min(n,items.length)},w));
    if(halt)throw halt;
  }

  /* classify one request given its list row: detail (+ licence detail / Collector DB when the request carries no route) */
  async function evaluate(x,prev){
    const want=!(prev&&prev.routePoints&&prev.routePoints.length);
    const id=String(x.id);
    const r=await detailOf(id);
    if(!r||r.status===404||r.status===410)return {gone:true};
    if(r.status!==200)return {retry:'HTTP_'+(r&&r.status)};
    const data=(r.json&&(r.json.data||r.json))||{};
    let pm=pmOf(data,x),points=routePoints(pm),fields=d.mapFields?d.mapFields(data.permitDetailModel?data:{permitDetailModel:pm}):{};
    if(want&&!points.length){const lic=String(x.permitRequestId||pm.requestId||'').trim();const kc=lic&&d.knownCoords?await d.knownCoords(lic):null;if(kc)points=[kc];}
    const permitId=x.permitId!=null?x.permitId:data.permitId;
    if(want&&!points.length&&permitId!=null){
      const lr=await call({method:'GET',url:`/gateway/prmt-be/V2/api/permit/${encodeURIComponent(permitId)}?isPermit=true`});
      if(lr&&lr.status===200){const ld=(lr.json&&(lr.json.data||lr.json))||{};const lpm=ld.permitDetailModel||ld;points=routePoints(lpm);if(d.mapFields){const lf=d.mapFields(ld);for(const k of Object.keys(lf))if(fields[k]===undefined||fields[k]==='')fields[k]=lf[k];}}
    }
    return {data,fields,points,status:statusOf(data.permitunBlockingStatusJson?data:x)};
  }
  async function classifyPoints(points){
    const idx=d.getIndex?await d.getIndex():null;
    if(d.getIndex&&!idx)throw Object.assign(new Error('SCOPES_UNAVAILABLE'),{code:'SCOPES_UNAVAILABLE',fatal:true});
    const cls=await classifyMulti(points,idx,d.baseClassify);
    cls.settingsVersion=d.settingsVersion?await d.settingsVersion():'';
    return cls;
  }

  /* ---------- discovery ---------- */
  async function discover(job,meta){
    const windowDays=Number(job.windowDays)>0?Number(job.windowDays):60,cutoff=now()-windowDays*DAY;
    const rowsNow=await store.allRows(),seen=await Seen.load(),pending=await getPending();
    const known=new Set([...rowsNow.map(r=>String(r.id)),...seen,...Object.keys(pending)]);
    if(job.firstRun==null)job.firstRun=!meta.lastDiscoveryAt;
    const guard=Number(job.maxPages)>0?Number(job.maxPages):(job.firstRun?15:40);
    const old=x=>{const t=tOf(x);return t!=null&&t<cutoff;};
    // probe page 1 with the remembered sort (also tells us the page count)
    let order=job.order||meta.order||null,probe=null;
    if(order&&now()-(order.at||0)<7*DAY){probe=await listPage(1,order.sort);if(!probe.ok||(order.dir==='desc'&&monotone(probe.rows)==='asc')){order=null;probe=null;}}
    else order=null;
    if(!order)order=await detectOrder();
    if(!probe)probe=await listPage(1,order.sort);
    if(!probe.ok)throw Object.assign(new Error('LIST_FAILED:'+probe.status),{code:'NETWORK'});
    job.order=order;await patchMeta({order});
    event(job,order.dir==='desc'?'ترتيب الطلبات: الأحدث أولًا ('+order.how+')':'ترتيب الطلبات: الأحدث في آخر الصفحات ('+order.how+')');
    const pages=probe.pages||order.pages||1;job.totalPages=pages;job.total=probe.total||null;
    if(!job.page)job.page=order.dir==='desc'?1:pages;
    if(job.pagesThisRun==null)job.pagesThisRun=0;
    let cached=job.page===1?probe:null;
    while(true){
      if(ctl.stop)throw stopErr();
      if(job.pagesThisRun>=guard){job.stopReason='guard';break;}
      const pg=job.page;if(pg<1||pg>pages){job.stopReason='end';break;}
      const res=cached||await listPage(pg,order.sort);cached=null;
      if(!res.ok){throw Object.assign(new Error('LIST_FAILED:'+res.status),{code:'NETWORK'});}
      let rows=res.rows.slice();if(order.dir==='asc')rows.reverse();
      job.pagesScanned=(job.pagesScanned||0)+1;job.pagesThisRun++;job.scanned=(job.scanned||0)+rows.length;
      let maxId=meta.maxIdSeen||0;for(const x of rows){const n=numOf(x.id);if(n!=null&&n>maxId)maxId=n;}
      const nothingNew=rows.every(x=>!isCandidate(x)||known.has(String(x.id))||old(x)); // judged BEFORE processing: a page that teaches us nothing ends the scan
      const todo=rows.filter(x=>isCandidate(x)&&!known.has(String(x.id))&&!old(x));
      job.skippedOld=(job.skippedOld||0)+rows.filter(x=>old(x)&&!known.has(String(x.id))).length;
      const newRows=[];let changedSeen=false,changedPending=false;
      await pool(todo,DETAIL_CONC,async x=>{
        const id=String(x.id),ev=await evaluate(x,null);
        if(ev.gone||ev.retry){pending[id]={a:((pending[id]&&pending[id].a)||0)+1,why:ev.gone?'GONE':ev.retry,at:now()};changedPending=true;known.add(id);return;}
        if(!ev.points.length){pending[id]={a:1,why:'NO_COORDINATES',at:now()};changedPending=true;known.add(id);job.unclassified=(job.unclassified||0)+1;return;}
        const cls=await classifyPoints(ev.points);known.add(id);
        if(cls.dependency==='تابع'){newRows.push(buildRow(x,ev.data,ev.fields,ev.points,cls,null));}
        else{seen.add(id);changedSeen=true;job.nonDependent=(job.nonDependent||0)+1;}
      });
      if(newRows.length){await store.putRows(newRows);job.added=(job.added||0)+newRows.length;}
      if(changedSeen)await Seen.save();
      if(changedPending)await setPending(pending);
      meta=await patchMeta({maxIdSeen:maxId,pagesScanned:(meta.pagesScanned||0)+1,lastDiscoveryAt:now()});
      job.page=order.dir==='desc'?pg+1:pg-1;
      job.percent=job.phases.length>1?Math.min(48,Math.round(job.pagesThisRun/guard*50)):Math.min(95,Math.round(job.pagesThisRun/guard*100));
      event(job,'صفحة '+pg+' من '+pages+' — طلبات جديدة تابعة: '+(job.added||0)+' — غير تابعة: '+(job.nonDependent||0));
      await persistJob(job);
      if(nothingNew){job.stopReason='known-or-old';break;}
    }
    job.discoverDone=true;
  }

  /* ---------- refresh ---------- */
  async function refresh(job){
    const rows=await store.allRows(),pending=await getPending(),seen=await Seen.load();
    if(!job.refresh||!job.refresh.queue){
      const q=rows.filter(r=>!r.closedAtCenter).map(r=>String(r.id));
      const pq=Object.keys(pending).filter(id=>(pending[id].a||0)<3);
      job.refresh={queue:[...q,...pq.filter(i=>!q.includes(i))],idx:0,checked:0,changed:0,closed:0,reclassified:0,removed:0};
    }
    const R=job.refresh,byId=new Map(rows.map(r=>[String(r.id),r]));
    const curVersion=d.settingsVersion?await d.settingsVersion():'';
    const BATCH=24;
    while(R.idx<R.queue.length){
      if(ctl.stop)throw stopErr();
      const slice=R.queue.slice(R.idx,R.idx+BATCH),out=[],drop=[];let pChanged=false,sChanged=false;
      await pool(slice,DETAIL_CONC,async id=>{
        const prev=byId.get(id)||null,stub={id,permitId:prev&&prev.permitId,permitRequestId:prev&&prev.licenseNumber};
        const ev=await evaluate(stub,prev);
        R.checked++;
        if(!prev){ // a pending (not yet classified) request
          if(ev.gone){delete pending[id];pChanged=true;return;}
          if(ev.retry||!ev.points.length){pending[id]={...pending[id],a:((pending[id]&&pending[id].a)||0)+1,at:now()};pChanged=true;if(pending[id].a>=3){seen.add(id);sChanged=true;}return;}
          const base={id,permitId:ev.data.permitId,permitRequestId:pmOf(ev.data,{}).requestId,unBlockingDate:ev.data.unBlockingDate,permitunBlockingStatusJson:ev.data.permitunBlockingStatusJson,contractor:ev.data.contractor,projectRequest:ev.data.projectRequest,blockingId:ev.data.blockingId};
          if(ev.status.isNew===false){delete pending[id];seen.add(id);pChanged=sChanged=true;return;}
          const cls=await classifyPoints(ev.points);delete pending[id];pChanged=true;
          if(cls.dependency==='تابع'){out.push(buildRow(base,ev.data,ev.fields,ev.points,cls,null));R.changed++;}else{seen.add(id);sChanged=true;}
          return;
        }
        if(ev.gone){out.push({...prev,statusText:'لم يعد الطلب ظاهرًا في المركز',status:'لم يعد الطلب ظاهرًا في المركز',closedAtCenter:true,statusChangedAt:now(),centerCheckedAt:now(),updatedAt:now()});R.closed++;R.changed++;return;}
        if(ev.retry)return;
        const next={...prev,centerCheckedAt:now()};
        if(ev.status.isNew===false){next.statusCode=ev.status.code;next.status=ev.status.text;next.statusText=ev.status.text;next.closedAtCenter=true;next.statusChangedAt=now();R.closed++;R.changed++;}
        else{
          const atts=parseAtt(ev.data.unBlockingContractorAttachmentDtos).map(a=>({...a,kind:attKind(a)}));
          if(atts.length){const dc=docsOf(atts);if(JSON.stringify(atts)!==JSON.stringify(prev.attachments)){next.attachments=atts;next.docsComplete=dc.docsComplete;next.missingDocs=dc.missingDocs;R.changed++;}}
          if(ev.points.length&&(!prev.routePoints||!prev.routePoints.length)){next.routePoints=ev.points.map(p=>[p.lat,p.lng]);next.latitude=ev.points[0].lat;next.longitude=ev.points[0].lng;}
          const pts=ev.points.length?ev.points:(prev.routePoints||[]).map(a=>({lat:a[0],lng:a[1]}));
          if(!prev.departmentsLocked&&pts.length&&curVersion&&prev.settingsVersion!==curVersion){ // scopes/thresholds changed in Settings: re-classify (manual edits stay locked)
            const cls=await classifyPoints(pts);
            if(cls.dependency!=='تابع'){drop.push(id);seen.add(id);sChanged=true;R.removed++;return;}
            next.departments=cls.departments;next.settingsVersion=cls.settingsVersion;R.reclassified++;
          }
          const f=ev.fields;if(f){if(f['اسم الشارع']&&!prev.road)next.road=text(f['اسم الشارع']);if(f['اسم الجهة المشرفة']&&!prev.owner)next.owner=text(f['اسم الجهة المشرفة']);if(f['نوع الحفر']&&!prev.digType)next.digType=text(f['نوع الحفر']);if(!prev.durationDays&&numOf(f['مدة الرخصة']))next.durationDays=numOf(f['مدة الرخصة']);if(!prev.lengthM&&numOf(f['طول الرخصة']))next.lengthM=numOf(f['طول الرخصة']);}
          next.updatedAt=now();
        }
        out.push(next);
      });
      if(out.length)await store.putRows(out);
      for(const id of drop)await store.delRow(id);
      if(pChanged)await setPending(pending);
      if(sChanged)await Seen.save();
      R.idx+=slice.length;
      job.percent=(job.phases.length>1?50:0)+Math.round(R.idx/Math.max(1,R.queue.length)*(job.phases.length>1?50:100));
      event(job,'تحديث حالة الطلبات من المركز — '+R.idx+' / '+R.queue.length+(R.closed?' — تغيّرت حالتها: '+R.closed:''));
      await persistJob(job);
    }
    await patchMeta({lastRefreshAt:now()});
  }

  /* ---------- job runner ---------- */
  function snapshot(job){
    if(!job)return null;
    const R=job.refresh||{};
    return {id:job.id,mode:job.mode,status:job.status,reason:job.reason||'',error:job.error||'',phase:job.phases&&job.phases[job.phaseIdx]||'',percent:job.percent||0,message:job.message||'',windowDays:job.windowDays,
      page:job.page||0,totalPages:job.totalPages||null,pagesScanned:job.pagesScanned||0,scanned:job.scanned||0,added:job.added||0,nonDependent:job.nonDependent||0,unclassified:job.unclassified||0,skippedOld:job.skippedOld||0,stopReason:job.stopReason||'',order:job.order?{sort:job.order.sort,dir:job.order.dir,how:job.order.how}:null,
      refresh:{total:(R.queue||[]).length,checked:R.checked||0,changed:R.changed||0,closed:R.closed||0,reclassified:R.reclassified||0,removed:R.removed||0},
      startedAt:job.startedAt,updatedAt:job.updatedAt,finishedAt:job.finishedAt||null,resumable:job.status==='stalled'||job.status==='stopped'||job.status==='running',resumed:!!job.resumed,events:events.slice(-20)};
  }
  async function run(job){
    try{
      job.status='running';job.reason='';job.error='';await persistJob(job);
      let meta=await getMeta();
      while(job.phaseIdx<job.phases.length){
        const ph=job.phases[job.phaseIdx];
        if(ph==='discover'&&!job.discoverDone)await discover(job,meta);
        else if(ph==='refresh')await refresh(job);
        job.phaseIdx++;if(job.phaseIdx<job.phases.length){job.page=0;await persistJob(job);}
        meta=await getMeta();
      }
      job.status='done';job.finishedAt=now();job.percent=100;
      await patchMeta({lastSyncAt:now(),windowDays:job.windowDays});
      event(job,'اكتملت المزامنة — طلبات تابعة جديدة: '+(job.added||0)+(job.refresh&&job.refresh.closed?' — تغيّرت حالتها في المركز: '+job.refresh.closed:''));
      await persistJob(job);
    }catch(e){
      if(e&&e.code==='STOPPED'){job.status='stopped';job.reason='STOPPED';event(job,'تم إيقاف المزامنة — يمكن استئنافها من حيث توقفت.');}
      else{job.status='stalled';job.reason=e&&e.code==='SCOPES_UNAVAILABLE'?'SCOPES':/LOGIN|AUTH_TOKEN|AUTH_RENEW/.test(String(e&&(e.code||e.message)))?'LOGIN':'NETWORK';job.error=String(e&&e.message||e).slice(0,200);event(job,job.reason==='SCOPES'?'نطاقات الإدارات غير متاحة في إعدادات الجامع — راجع إعدادات التحليل ثم أعد المحاولة.':job.reason==='LOGIN'?'سجّل الدخول إلى المركز لاستكمال المزامنة — سيتم الاستئناف تلقائيًا.':'تعذر الاتصال بالمركز مؤقتًا — ستستأنف المزامنة تلقائيًا من حيث توقفت.');}
      try{await persistJob(job);}catch{}
    }finally{running=null;}
  }
  /** mode: 'discover' | 'refresh' | 'both'.  Resumes an unfinished job of the same mode (never from scratch) unless fresh=true. */
  async function start({mode='both',windowDays,maxPages,fresh=false}={}){
    if(running)return {ok:true,already:true,job:snapshot(current)};
    mode=['discover','refresh','both'].includes(mode)?mode:'both';
    const meta=await getMeta(),saved=await store.getKv('job');
    const wd=Number(windowDays)>0?Math.min(3650,Number(windowDays)):(Number(meta.windowDays)>0?Number(meta.windowDays):60);
    let job;
    if(!fresh&&saved&&saved.status!=='done'&&saved.mode===mode&&now()-(saved.updatedAt||0)<12*3600*1000){job=saved;job.resumed=true;job.windowDays=Number(windowDays)>0?wd:job.windowDays;if(maxPages)job.maxPages=maxPages;job.pagesThisRun=0;}
    else job={id:'ubs-'+now().toString(36),mode,windowDays:wd,maxPages:Number(maxPages)||0,phases:mode==='both'?['discover','refresh']:[mode],phaseIdx:0,status:'running',startedAt:now(),updatedAt:now(),page:0,pagesScanned:0,pagesThisRun:0,added:0,nonDependent:0,scanned:0,skippedOld:0,percent:0};
    if(mode==='refresh'||job.phaseIdx>0)job.discoverDone=true;
    ctl={stop:false};current=job;events=[];
    event(job,job.resumed?'استئناف المزامنة من حيث توقفت…':'بدء المزامنة من المركز…');
    running=run(job);
    return {ok:true,started:true,resumed:!!job.resumed,job:snapshot(job)};
  }
  async function stop(){if(running){ctl.stop=true;try{await running;}catch{}}return {ok:true,job:snapshot(current)};}
  async function status(){const saved=current||await store.getKv('job');return {ok:true,running:!!running,job:snapshot(saved),meta:await summaryMeta()};}
  async function summaryMeta(){const m=await getMeta();return {lastSyncAt:m.lastSyncAt||null,lastDiscoveryAt:m.lastDiscoveryAt||null,lastRefreshAt:m.lastRefreshAt||null,maxIdSeen:m.maxIdSeen||0,pagesScanned:m.pagesScanned||0,windowDays:m.windowDays||60,order:m.order?{sort:m.order.sort,dir:m.order.dir,how:m.order.how}:null};}
  async function read(){
    const rows=await store.allRows(),m=await summaryMeta(),seen=await Seen.load(),pending=await getPending();
    const byDept={};let closed=0,locked=0,multi=0,missing=0;
    for(const r of rows){if(r.closedAtCenter)closed++;else if(!r.docsComplete)missing++;if(r.departmentsLocked)locked++;if((r.departments||[]).length>1)multi++;for(const x of r.departments||[])byDept[x.department]=(byDept[x.department]||0)+1;}
    rows.sort((a,b)=>String(b.submittedAt).localeCompare(String(a.submittedAt))||(numOf(b.id)||0)-(numOf(a.id)||0));
    const saved=current||await store.getKv('job');
    return {ok:true,rows,meta:{...m,counts:{rows:rows.length,open:rows.length-closed,closedAtCenter:closed,docsMissing:missing,locked,multiDepartment:multi,nonDependentSeen:seen.size,pending:Object.keys(pending).length,byDepartment:byDept}},job:snapshot(saved)};
  }
  async function setDepartments({id,departments,manual=true}={}){
    id=String(id==null?'':id);const row=await store.getRow(id);
    if(!row)return {ok:false,error:'ROW_NOT_FOUND'};
    const list=(Array.isArray(departments)?departments:[]).map(x=>typeof x==='string'?{department:x}:x).filter(x=>x&&String(x.department||'').trim());
    if(!list.length)return {ok:false,error:'NO_DEPARTMENT'};
    const seenN=new Set(),prev=new Map((row.departments||[]).map(x=>[x.department,x]));
    let out=list.filter(x=>{const n=String(x.department).trim();if(seenN.has(n))return false;seenN.add(n);return true;}).map(x=>{const n=String(x.department).trim(),p=prev.get(n)||{};return {department:n,scope:x.scope||p.scope||'',distance:x.distance!=null?x.distance:(p.distance!=null?p.distance:null),primary:!!x.primary,source:manual?(p.source==='auto'&&prev.has(n)?'auto':'manual'):(p.source||'auto')};});
    let pi=out.findIndex(x=>x.primary);if(pi<0)pi=0;out=out.map((x,i)=>({...x,primary:i===pi}));
    const next={...row,departments:out,departmentsLocked:manual!==false,updatedAt:now()};
    if(manual===false){next.settingsVersion='';delete next.departmentsLocked;}
    await store.putRows([next]);
    return {ok:true,row:next};
  }
  async function clear(){
    if(running){ctl.stop=true;try{await running;}catch{}}
    await store.clearAll();Seen.set=null;current=null;events=[];
    return {ok:true};
  }
  /** called by the keep-alive alarm: a job that was running when the worker was recycled (or stalled on a lost session) continues by itself */
  async function autoResume(canGo){
    if(running)return {ok:true,already:true};
    const saved=await store.getKv('job');
    if(!saved||!(saved.status==='running'||saved.status==='stalled'))return {ok:true,idle:true};
    if(now()-(saved.updatedAt||0)>12*3600*1000)return {ok:true,expired:true};
    if(canGo&&!(await canGo()))return {ok:true,waiting:true};
    return start({mode:saved.mode,windowDays:saved.windowDays});
  }
  return {start,stop,status,read,setDepartments,clear,autoResume,_t:{statusOf,isCandidate,attKind,docsOf,classifyMulti,nearestInGrid,detectOrder,monotone,newer,routePoints,buildRow,idle:()=>running||Promise.resolve()}};
}
/* in-memory store (tests) and the IndexedDB store 'RasidUnblockingSheet' (kv + rows keyed by request id) */
function createUbsMemoryStore(){const kv=new Map(),rows=new Map();const cl=v=>v===undefined?v:JSON.parse(JSON.stringify(v));return {getKv:async k=>cl(kv.get(k)),setKv:async(k,v)=>{kv.set(k,cl(v));},delKv:async k=>{kv.delete(k);},getRow:async id=>cl(rows.get(String(id))),putRows:async a=>{for(const r of a)rows.set(String(r.id),cl(r));},delRow:async id=>{rows.delete(String(id));},allRows:async()=>[...rows.values()].map(cl),clearAll:async()=>{kv.clear();rows.clear();},_rows:rows,_kv:kv};}
function createUbsIdbStore(idb){
  let dbp=null;const open=()=>dbp||(dbp=new Promise((res,rej)=>{const r=idb.open('RasidUnblockingSheet',1);r.onupgradeneeded=()=>{const db=r.result;if(!db.objectStoreNames.contains('kv'))db.createObjectStore('kv');if(!db.objectStoreNames.contains('rows'))db.createObjectStore('rows',{keyPath:'id'});};r.onsuccess=()=>res(r.result);r.onerror=()=>{dbp=null;rej(r.error);};}));
  const tx=async(names,mode,fn)=>{const db=await open();return new Promise((res,rej)=>{const t=db.transaction(names,mode);let out;try{out=fn(t);}catch(e){rej(e);return;}t.oncomplete=()=>res(out&&typeof out==='object'&&'result' in out?out.result:undefined);t.onerror=()=>rej(t.error);t.onabort=()=>rej(t.error);});};
  return {getKv:k=>tx('kv','readonly',t=>t.objectStore('kv').get(k)),setKv:(k,v)=>tx('kv','readwrite',t=>t.objectStore('kv').put(v,k)),delKv:k=>tx('kv','readwrite',t=>t.objectStore('kv').delete(k)),
    getRow:id=>tx('rows','readonly',t=>t.objectStore('rows').get(String(id))),putRows:a=>tx('rows','readwrite',t=>{const s=t.objectStore('rows');for(const r of a)s.put(r);}),delRow:id=>tx('rows','readwrite',t=>t.objectStore('rows').delete(String(id))),
    allRows:()=>tx('rows','readonly',t=>t.objectStore('rows').getAll()),clearAll:()=>tx(['kv','rows'],'readwrite',t=>{t.objectStore('kv').clear();t.objectStore('rows').clear();})};
}
/*UBSHEET:END*/

/* ---- glue: the real transport/auth/classifier behind the unblocking sheet ---- */
let _ubKc=null;
async function ubKnownCoords(no){try{if(!_ubKc||Date.now()-_ubKc.at>120000)_ubKc={at:Date.now(),m:await io.known()};const v=_ubKc.m.get(String(no));return v&&Number.isFinite(v.lat)&&Number.isFinite(v.lng)?{lat:v.lat,lng:v.lng}:null;}catch{return null;}}
const ubs=createUnblockingSheet({
  store:createUbsIdbStore(indexedDB),
  request:r=>transport.request(r),
  token:()=>auth.current(),
  onUnauthorized:t=>auth.handleUnauthorized(t),
  mapFields:data=>{try{return (V.registry&&V.registry.mapPermitDetailFields)?V.registry.mapPermitDetailFields(data):{};}catch{return {};}},
  baseClassify:c=>classifier(c),
  getIndex:async()=>{try{const S=root.RasidCollectorSpatialSettings;return S&&S.buildConfiguredIndex?await S.buildConfiguredIndex():null;}catch{return null;}},
  settingsVersion:async()=>{try{return String((await loadSettings()).version||'');}catch{return '';}},
  knownCoords:ubKnownCoords
});
setTimeout(()=>{ubs.autoResume(canResume).catch(()=>{});},6000);
/* «جميع طلبات رفع الحظر» (0.27.52): every unblocking request of the Center, all statuses (vnext_unblocking_all.js) */
const uba=root.RasidUnblockingAll?root.RasidUnblockingAll.create({store:root.RasidUnblockingAll.createIdbStore(indexedDB),request:r=>transport.request(r),token:()=>auth.current(),onUnauthorized:t=>auth.handleUnauthorized(t),mapFields:data=>{try{return (V.registry&&V.registry.mapPermitDetailFields)?V.registry.mapPermitDetailFields(data):{};}catch{return {};}}}):null;
setTimeout(()=>{uba&&uba.autoResume(canResume).catch(()=>{});},9000);
/* القيود — الميزة 10 (0.27.55): كل قيود المركز في IndexedDB خاص (vnext_restrictions.js) */
const preq=root.RasidPermitRequests?root.RasidPermitRequests.create({store:root.RasidPermitRequests.createIdbStore(indexedDB),jm}):null;
const rst=root.RasidRestrictions?root.RasidRestrictions.create({store:root.RasidRestrictions.createIdbStore(indexedDB),request:r=>transport.request(r),token:()=>auth.current(),onUnauthorized:t=>auth.handleUnauthorized(t),classify:c=>classifier(c)}):null;
setTimeout(()=>{rst&&rst.autoResume(canResume).catch(()=>{});},11000);
/* التعديات والحوادث مباشرة عبر API المركز (0.27.54): بدون فتح صفحة المركز */
root.RasidEncDirectInstance=root.RasidEncDirect?root.RasidEncDirect.create({request:r=>transport.request(r),token:()=>auth.current(),onUnauthorized:t=>auth.handleUnauthorized(t)}):null;

try{chrome.alarms.onAlarm.addListener(al=>{if(al&&al.name==='rasid-vnext-keepalive')ubs.autoResume(canResume).catch(()=>{});});}catch{}

chrome.runtime.onMessage.addListener((msg,_s,send)=>{
  if(!msg||typeof msg.type!=='string'||!msg.type.startsWith('VNEXT_'))return;
  (async()=>{
    try{
      switch(msg.type){
        case 'VNEXT_START':{const feature=Number(msg.feature);
          if(feature===3&&V.f3){const t=await auth.current();const r=await V.f3.startJob(jm,{request:({method,url,body})=>transport.request({method,url,body,token:t}),limits:msg.limits});return send({ok:true,...jm.status(r.jobId)});}
          if(feature===7&&f7){const jobId=await f7.start({limits:msg.limits,known:undefined});return send({ok:true,...f7.status(jobId)});}
          const known=msg.forceDetails?undefined:await io.known();const {jobId}=await jm.start({feature,limits:msg.limits,known});return send({ok:true,...jm.status(jobId)});}
        case 'VNEXT_JOURNAL':{const restored=msg.restore?await jm.restoreAll().catch(e=>['ERR:'+String(e?.message||e)]):undefined;return send({ok:true,inMemory:[...jm.jobs.entries()].map(([k,j])=>({jobId:k,feature:j.feature,status:j.status})),journal:await jm.journalMetas().catch(e=>'ERR:'+String(e?.message||e)),restoreErrors:jm.restoreErrors,restored});}
        case 'VNEXT_STATUS':{const ids=[...jm.jobs.entries()].filter(([,j])=>!msg.feature||j.feature===Number(msg.feature)).map(([k])=>k);const jid=String(msg.jobId||ids.pop()||'');return send(jobFeature(jid)===7&&f7?f7.status(jid):jm.status(jid));}
        case 'VNEXT_PAUSE':return send(jm.control.pause(msg.jobId));
        case 'VNEXT_RETRY':return send(jm.retryFailed(msg.jobId));
        case 'VNEXT_RESUME':return send(jm.control.resume(msg.jobId));
        case 'VNEXT_STOP':return send(jm.control.stop(msg.jobId));
        case 'VNEXT_LICENSE_VIEW':return send(await licenseView(msg.flowId));
        case 'VNEXT_UNBLOCKING_ALL_START':return send(uba?await uba.start({mode:msg.mode,fresh:msg.fresh===true}):{ok:false,error:'UNAVAILABLE'});
        case 'VNEXT_UNBLOCKING_ALL_STOP':return send(uba?await uba.stop():{ok:false,error:'UNAVAILABLE'});
        case 'VNEXT_UNBLOCKING_ALL_STATUS':return send(uba?await uba.status():{ok:false,error:'UNAVAILABLE'});
        case 'VNEXT_UNBLOCKING_ALL_ENRICH':return send(uba?await uba.enrich({ids:msg.ids}):{ok:false,error:'UNAVAILABLE'});
        case 'VNEXT_UNBLOCKING_ALL_READ':return send(uba?await uba.read({page:msg.page,pageSize:msg.pageSize}):{ok:false,error:'UNAVAILABLE'});
        case 'VNEXT_UNBLOCKING_ALL_CLEAR':return send(uba?await uba.clear():{ok:false,error:'UNAVAILABLE'});
        case 'VNEXT_RESTRICTIONS_START':return send(rst?await rst.start({fresh:msg.fresh===true}):{ok:false,error:'UNAVAILABLE'});
        case 'VNEXT_RESTRICTIONS_STOP':return send(rst?await rst.stop():{ok:false,error:'UNAVAILABLE'});
        case 'VNEXT_RESTRICTIONS_STATUS':return send(rst?await rst.status():{ok:false,error:'UNAVAILABLE'});
        case 'VNEXT_RESTRICTIONS_READ':return send(rst?await rst.read(msg.args||{}):{ok:false,error:'UNAVAILABLE'});
        case 'VNEXT_RESTRICTIONS_SCOPE':return send(rst?await rst.scope(msg.args||{}):{ok:false,error:'UNAVAILABLE'});
        case 'VNEXT_RESTRICTIONS_GEOMETRY':return send(rst?await rst.geometry(msg.args||{}):{ok:false,error:'UNAVAILABLE'});
        case 'VNEXT_RESTRICTIONS_CLEAR':return send(rst?await rst.clear():{ok:false,error:'UNAVAILABLE'});
        case 'VNEXT_UNBLOCKING_SHEET_READ':return send(await ubs.read());
        case 'VNEXT_UNBLOCKING_SHEET_SYNC':return send(msg.mode==='stop'?await ubs.stop():await ubs.start({mode:msg.mode,windowDays:msg.windowDays,maxPages:msg.maxPages,fresh:msg.fresh===true}));
        case 'VNEXT_UNBLOCKING_SHEET_STATUS':return send(await ubs.status());
        case 'VNEXT_UNBLOCKING_SHEET_SET_DEPARTMENTS':return send(await ubs.setDepartments({id:msg.id,departments:msg.departments,manual:msg.manual!==false}));
        case 'VNEXT_UNBLOCKING_SHEET_CLEAR':return send(await ubs.clear());
        case 'VNEXT_UNBLOCKING_INDEX':return send(await unblockingIndex({page:msg.page,pageSize:msg.pageSize,permitType:msg.permitType,statusId:msg.statusId}));
        case 'VNEXT_EMERGENCY_INDEX':return send(await emergencyIndex({page:msg.page,pageSize:msg.pageSize}));
        case 'VNEXT_EMERGENCY_VIEW':return send(await emergencyView({ids:msg.ids}));
        case 'VNEXT_HISTORY_INDEX':return send(await historyIndex({role:msg.role,page:msg.page,pageSize:msg.pageSize}));
        case 'VNEXT_HISTORY_DETAIL':return send(await historyDetail({flowIds:msg.flowIds,role:msg.role}));
        case 'VNEXT_UNBLOCKING_DETAIL':return send(await unblockingDetail({id:msg.id,permitId:msg.flowId,light:msg.mode==='light'}));
        case 'VNEXT_LICENSE_FILE':return send(await licenseFile(msg.code));
        case 'VNEXT_CLASSIFY':{const out=await jm.classify(msg.jobId,{mode:msg.mode||'auto'});return send({ok:true,planB:out,...jm.status(msg.jobId)});}
        case 'VNEXT_ADMIN_CONFIG_GET':{try{const S=root.RasidCollectorSpatialSettings;if(!S?.getAdminConfig)return send({ok:false,error:'SETTINGS_UNAVAILABLE'});return send({ok:true,config:await S.getAdminConfig()});}catch(e){return send({ok:false,error:String(e&&e.message||e)});}}
        case 'VNEXT_ADMIN_CONFIG_SAVE':{try{const S=root.RasidCollectorSpatialSettings;if(!S?.saveAdminConfig)return send({ok:false,error:'SETTINGS_UNAVAILABLE'});return send({ok:true,config:await S.saveAdminConfig(msg.config)});}catch(e){return send({ok:false,error:String(e&&e.message||e)});}}
        case 'VNEXT_LOCAL_DB_RESET':{try{
          const clearDb=name=>new Promise(res=>{const q=indexedDB.open(name);q.onerror=()=>res({name,ok:false,deleted:0});q.onsuccess=()=>{const db=q.result;const names=[...db.objectStoreNames];if(!names.length){db.close();return res({name,ok:true,deleted:0});}
            const tx=db.transaction(names,'readwrite');let deleted=0;const counts=[];for(const n of names){const st=tx.objectStore(n);const c=st.count();c.onsuccess=()=>{counts.push(c.result);};st.clear();}
            tx.oncomplete=()=>{deleted=counts.reduce((a,b)=>a+b,0);db.close();res({name,ok:true,deleted});};tx.onerror=()=>{try{db.close();}catch{}res({name,ok:false,deleted:0});};tx.onabort=tx.onerror;};});
          const main=await clearDb('RasidLicenseCollectorDB');const jr=await clearDb('RasidVNextJournal');
          try{const all=await chrome.storage.local.get(null);const rm=Object.keys(all).filter(k=>/^(rasidStandaloneRun|rasidPendingReport)$/.test(k));if(rm.length)await chrome.storage.local.remove(rm);}catch{}
          try{chrome.action?.setBadgeText?.({text:''});}catch{}
          return send({ok:main.ok,deleted:main.deleted,journal:jr.deleted});}catch(e){return send({ok:false,error:String(e&&e.message||e)});}}
        case 'VNEXT_SA_START':return send(await saStart({persist:msg.persist===true}));
        case 'VNEXT_SA_ADD':return send(await saAdd());
        case 'VNEXT_SA_STATUS':{const run=await saGet();const st=run&&run.jobId&&jm.jobs.get(run.jobId)?jm.status(run.jobId):null;return send({ok:true,run,job:st});}
        case 'VNEXT_PENDING_REPORT':{const report=(await chrome.storage.local.get(REPORT_KEY))[REPORT_KEY]||null;return send({ok:true,report,run:await saGet()});}
        case 'VNEXT_REPORT_SEEN':{await chrome.storage.local.remove(REPORT_KEY);try{chrome.action.setBadgeText({text:''});}catch{}return send({ok:true});}
        case 'VNEXT_SCOPES':{try{const S=root.RasidCollectorSpatialSettings;if(!S?.exportLayers)return send({ok:false,error:'SCOPES_UNAVAILABLE'});return send(await S.exportLayers(msg.since));}catch(e){return send({ok:false,error:String(e&&e.message||e)});}}
        case 'VNEXT_MANUAL':return send(await jm.manual(msg.jobId,msg.items));
        case 'VNEXT_INFO':try{return send(jm.info(msg.jobId,msg.numbers,{full:!!msg.full}));}catch(e){return send({ok:false,error:String(e?.message||e)});}
        case 'VNEXT_RESULTS':return send(jm.results(msg.jobId,{sample:Number(msg.sample||5)}));
        case 'VNEXT_PERSIST_PLAN':if(jobFeature(msg.jobId)===15&&preq){try{return send(await preq.plan(msg.jobId));}catch(e){return send({ok:false,error:String(e?.message||e)});}}return send(jobFeature(msg.jobId)===7&&f7?await f7.plan(msg.jobId):await jm.persistPlan(msg.jobId,io));
        case 'VNEXT_PERMITREQ_READ':return send(preq?await preq.read(msg.args||{}):{ok:false,error:'UNAVAILABLE'});
        case 'VNEXT_PERMITREQ_STATUS':return send(preq?await preq.status():{ok:false,error:'UNAVAILABLE'});
        case 'VNEXT_PERMITREQ_CLEAR':return send(preq?await preq.clear():{ok:false,error:'UNAVAILABLE'});
        case 'VNEXT_PERSIST_APPLY':if(jobFeature(msg.jobId)===15&&preq){try{return send(await preq.apply(msg.jobId));}catch(e){return send({ok:false,error:String(e?.message||e)});}}return send(jobFeature(msg.jobId)===7&&f7?await f7.apply(msg.jobId):await jm.persistApply(msg.jobId,io));
        case 'VNEXT_PROBE':{ // read-only diagnostic request through the same auth/transport (paths limited to the Center gateway)
          const url=String(msg.url||'');if(!/^\/gateway\/[\w-]+\//.test(url))return send({ok:false,error:'BAD_URL'});
          const t=await auth.current();const r=await transport.request({method:msg.method==='GET'?'GET':'POST',url,body:msg.body,token:t});
          const j=r.json;const rows=Array.isArray(j?.data)?j.data:Array.isArray(j?.data?.data)?j.data.data:null;
          return send({ok:true,status:r.status,total:j?.totalCount??j?.data?.totalCount??null,pages:j?.totalPages??j?.data?.totalPages??null,count:rows?rows.length:null,ids:rows?rows.map(x=>x.id):null,keys:rows&&rows[0]?Object.keys(rows[0]):null,sample:msg.sample&&rows?rows[0]:undefined,shape:msg.shape?probeShape(j):undefined,pick:msg.pick?(()=>{try{let o=j;for(const k of String(msg.pick).split('.'))o=o?.[k];return JSON.stringify(o).slice(0,2500);}catch(e){return String(e);}})():undefined,error:r.status>=400?JSON.stringify(j).slice(0,400):undefined});}
        case 'VNEXT_SEED_START':{if(seedJob&&seedJob.status==='running')return send({ok:true,job:seedJob});seedFromSheet(msg.sheet||'التراخيص');return send({ok:true,job:seedJob});}
        case 'VNEXT_SEED_STATUS':{const o=await journalStore.get('seed:known').catch(()=>null);return send({ok:true,job:seedJob,stored:o?{at:o.at,count:o.count,sheet:o.sheet}:null});}
        case 'VNEXT_AUTH_TEST':{ // live proof of single-flight: N concurrent 401s with the same stale token => exactly 1 renewal
          const before=metrics.snapshot().renewals;const used=await auth.current();const n=Number(msg.n||20);
          const rs=await Promise.allSettled(Array.from({length:n},()=>auth.handleUnauthorized(used)));
          const ok=rs.filter(r=>r.status==='fulfilled').length;const after=metrics.snapshot().renewals;const fresh=await auth.current();
          return send({ok:true,concurrent:n,fulfilled:ok,renewalsDelta:after-before,tokenChanged:fresh!==used,expiresInSec:Math.round((jwtExp(fresh)-Date.now())/1000)});}
        case 'VNEXT_GOOGLE_RESET':{ // Settings → «حذف بيانات قاعدة الجامع»: clears every data row of the 7 Collector sheets, keeps the header row (Apps Script resetAllSheets)
          const r=await googleSheetPost({action:'resetAllSheets'},{timeoutMs:130000});return send({ok:!!r?.ok,reset:!!r?.reset,results:r?.results||[],error:r?.ok?undefined:String(r?.error||'RESET_FAILED')});}
        case 'VNEXT_SHEET_COUNTS':{const r=await googleSheetPost({action:'healthCheck'},{timeoutMs:20000});return send({ok:!!r.ok,apiVersion:r.apiVersion||'',results:r.results||[],spreadsheetTitle:r.spreadsheetTitle||''});}
        case 'VNEXT_SHEET_REPAIR':{ // Apps Script repairSheetDuplicates (merge duplicate licence rows, keep non-empty values)
          if(repairJob&&repairJob.status==='running'&&msg.mode!=='status')return send({ok:true,job:repairJob});if(msg.mode==='status')return send({ok:true,job:repairJob});
          const sheetName=msg.sheet||'التراخيص';const job=repairJob={sheetName,status:'running',startedAt:Date.now()};
          googleSheetPost({action:'repairSheetDuplicates',sheetName},{timeoutMs:340000}).then(r=>Object.assign(job,{status:r?.ok?'done':'failed',finishedAt:Date.now(),result:r})).catch(e=>Object.assign(job,{status:'failed',error:String(e?.message||e),finishedAt:Date.now()}));
          return send({ok:true,job:repairJob});}
        case 'VNEXT_ENRICH':{ // re-read permit details from the Center for licences whose stored data is incomplete/placeholder, merge into the Collector DB
          if(msg.mode==='status'||(enrichJob&&enrichJob.status==='running'))return send({ok:true,job:enrichJob});
          const nums=[...new Set((msg.numbers||[]).map(x=>String(x||'').trim()).filter(Boolean))];
          const job=enrichJob={status:'running',startedAt:Date.now(),total:nums.length,done:0,updated:0,noPermitId:0,notFound:0,failed:0,errors:[]};
          (async()=>{let i=0;const mapF=V.registry.mapPermitDetailFields;
            const worker=async()=>{while(i<nums.length){if(job.cancelled)return;const n=nums[i++];
              try{const rec=await getLicenseRecordForSync(n);const l=rec?.license;if(!l){job.notFound++;continue;}
                const pid=String(l.permitId||l.detailsSummary?.['_permitId']||'').trim();if(!pid){job.noPermitId++;continue;}
                let ok=false;for(let a=0;a<4&&!ok;a++){const t=await auth.current();const r=await transport.request({method:'GET',url:`/gateway/prmt-be/V2/api/permit/${encodeURIComponent(pid)}?isPermit=true`,token:t});
                  if(r.status===401||r.status===402){try{await auth.handleUnauthorized(t);}catch{}continue;}
                  if(r.status>=400&&r.status<500){job.failed++;if(job.errors.length<3)job.errors.push('HTTP '+r.status+' '+n);ok=true;break;}
                  if(r.status>=500){await new Promise(x=>setTimeout(x,1500*(a+1)));continue;}
                  const f=mapF(r.json?.data??r.json);if(Object.keys(f).length){const ds={...(l.detailsSummary||{})};for(const k of Object.keys(ds)){if(isBadCell(ds[k]))delete ds[k];}
                    await putRows([{licenseNumber:String(l.licenseNumber),detailsSummary:{...ds,...f},sources:[],section:l.section||'developed:permits:default',_collectorJobId:l._collectorJobId||''}],l.section||'developed:permits:default');job.updated++;}ok=true;}
                if(!ok){job.failed++;if(job.errors.length<3)job.errors.push('RETRY_EXHAUSTED '+n);}
              }catch(e){job.failed++;if(job.errors.length<3)job.errors.push(String(e?.message||e).slice(0,120));}
              job.done++;}};
            await Promise.all(Array.from({length:12},worker));})().then(()=>Object.assign(job,{status:job.cancelled?'cancelled':'done',finishedAt:Date.now()})).catch(e=>Object.assign(job,{status:'failed',error:String(e?.message||e),finishedAt:Date.now()}));
          return send({ok:true,job:enrichJob});}
        case 'VNEXT_SHEET_AUDIT':{ // read-only completeness audit of a sheet: rows, unique keys, per-column fill, "[object Object]" cells
          if(msg.mode==='status'||(auditJob&&auditJob.status==='running'))return send({ok:true,job:auditJob});
          const sheetName=msg.sheet||'التراخيص';const job=auditJob={sheetName,status:'running',startedAt:Date.now(),rows:0,scanned:0};
          (async()=>{const first=await googleSheetPost({action:'readSheetChunk',sheetName,startRow:2,chunkSize:600},{timeoutMs:60000});if(!first?.ok)throw new Error(first?.error||'READ_FAILED');
            const headers=first.headers||[];const li=headers.indexOf('رقم الرخصة');const fill=new Array(headers.length).fill(0),bad=new Array(headers.length).fill(0);const keys=new Set();let dup=0,blankKey=0;const badKeys=new Set(),emptyKeys=new Set();const ci=headers.indexOf('اسم المقاول');job.rows=Math.max(0,Number(first.lastRow||1)-1);
            const eat=r=>{for(const row of (r.rows||[])){job.scanned++;const k=canonKey(row[li]);if(!k)blankKey++;else if(keys.has(k))dup++;else keys.add(k);if(k&&ci>=0&&!String(row[ci]??'').trim())emptyKeys.add(k);for(let i=0;i<headers.length;i++){const v=String(row[i]??'').trim();if(v){fill[i]++;if(v.includes('[object')){bad[i]++;if(k)badKeys.add(k);}}}}};
            eat(first);const starts=[];for(let st=602;st<=Number(first.lastRow||0);st+=600)starts.push(st);let idx=0;
            const worker=async()=>{while(idx<starts.length){const st=starts[idx++];let ok=false;for(let a=0;a<6&&!ok;a++){let r;try{r=await googleSheetPost({action:'readSheetChunk',sheetName,startRow:st,chunkSize:600},{timeoutMs:90000});}catch(e){r=null;}if(r?.ok){eat(r);ok=true;}else await new Promise(x=>setTimeout(x,1500*(a+1)));}if(!ok)throw new Error('CHUNK_FAILED@'+st);}};
            await Promise.all(Array.from({length:5},worker));
            Object.assign(job,{status:'done',finishedAt:Date.now(),unique:keys.size,duplicates:dup,blankKey,badKeys:[...badKeys],emptyKeys:[...emptyKeys],columns:headers.map((h,i)=>[h,fill[i],bad[i]])});})().catch(e=>Object.assign(job,{status:'failed',error:String(e?.message||e)}));
          return send({ok:true,job:auditJob});}
        case 'VNEXT_SHEET_SYNC':{ // Add to the Collector sheets (existing routed sync) for the records this job wrote; runs in the background, poll VNEXT_SHEET_STATUS
          if(sheetJob&&sheetJob.status==='running'){if(msg.force){sheetJob.cancelled=true;sheetJob.status='cancelled';}else return send({ok:false,error:'SHEET_SYNC_RUNNING',...sheetJob});}
          if(msg.cancel)return send({ok:true,cancelled:true});
          let src;if(Array.isArray(msg.numbers))src=msg.numbers;else if(msg.taggedJob){src=(await allLicenses()).filter(x=>String(x?._collectorJobId||'')===String(msg.taggedJob)).map(x=>x.licenseNumber);}else{const pr=jm.persistedRecords(msg.jobId),pp=jm.persistedPlan(msg.jobId);if(!pr||!pp)return send({ok:false,error:'NO_DRY_RUN'});src=msg.all?pr.map(x=>x.licenseNumber):[...pp.inserted,...pp.updated].map(x=>x.licenseNumber);}let nums=[...new Set(src.map(x=>String(x||'').trim()).filter(Boolean))];let missingInfo=null;
          if(msg.onlyMissing&&msg.jobId&&!Array.isArray(msg.numbers)&&!msg.taggedJob){ /* send only what the master sheet lacks (+ records the Dry Run marked inserted/updated): the Apps Script upsert costs per existing row, so re-sending 99k unchanged rows takes hours */
            const keep=new Set([...(jm.persistedPlan(msg.jobId)?.inserted||[]),...(jm.persistedPlan(msg.jobId)?.updated||[])].map(x=>String(x.licenseNumber)));
            const have=await sheetKeySet('التراخيص');const before=nums.length;nums=nums.filter(n=>!have.has(canonKey(n))||keep.has(n));missingInfo={scanned:have.size,licences:before,toSend:nums.length};}
          if(!nums.length)return send({ok:false,error:'NO_RECORDS_FOR_JOB'});
          sheetJob={jobId:msg.jobId,status:'running',licences:nums.length,startedAt:Date.now(),missing:missingInfo};const job=sheetJob;
          (async()=>{if(Array.isArray(msg.only)&&msg.only.length){const buckets=await fastBuckets(nums,job);const sheets=[];for(const name of msg.only){const recs=buckets.get(name)||[];sheets.push(await fastPostSheet(name,recs,150,2,p=>{job.progress={...(job.progress||{}),[p.sheetName]:p};},()=>job.cancelled));}return {ok:sheets.every(x=>x.failed===0),sheets,totalWrites:sheets.reduce((n,x)=>n+x.total,0),success:sheets.reduce((n,x)=>n+x.success,0),failed:sheets.reduce((n,x)=>n+x.failed,0)};}const buckets=await fastBuckets(nums,job);const sheets=[];job.plan=[...buckets].map(([n,r])=>[n,r.length]);let rowsFast=false;try{const h=await googleSheetPost({action:'healthCheck'},{timeoutMs:20000});rowsFast=(h?.capabilities||[]).includes('upsertRowsFast');}catch{}
          job.mode=rowsFast?'rows-fast':'legacy';
          for(const [name,recs0] of buckets){let recs=recs0;const bulk=!!missingInfo&&name==='التراخيص';
            if(rowsFast&&name==='التراخيص'&&!missingInfo){ /* full master refresh: send records in physical sheet order so the Apps Script merges contiguous blocks with one read+write each */
              job.phase='indexing-sheet';const rows=await sheetKeyRows(name);job.phase='writing';
              recs=[...recs0].sort((x,y)=>(rows.get(canonKey(x.licenseNumber))??1e9)-(rows.get(canonKey(y.licenseNumber))??1e9));
              sheets.push(await fastPostSheet(name,recs,800,1,p=>{job.progress={...(job.progress||{}),[p.sheetName]:p};},()=>job.cancelled,'upsertRowsFast',170000));continue;} /* master sheet, only-missing mode: upsertAffiliatedFast calls getLastRow() per new row (~0.3s each); upsertBatch appends in ONE write, so use big sequential chunks */ sheets.push(await fastPostSheet(name,recs,bulk?800:150,bulk?1:2,p=>{job.progress={...(job.progress||{}),[p.sheetName]:p};},()=>job.cancelled,bulk?'upsertBatch':'upsertAffiliatedFast',bulk?170000:90000));}return {ok:sheets.every(x=>x.failed===0),sheets,totalWrites:sheets.reduce((n,x)=>n+x.total,0),success:sheets.reduce((n,x)=>n+x.success,0),failed:sheets.reduce((n,x)=>n+x.failed,0)};})().then(r=>{Object.assign(job,{status:r.ok?'done':'partial',finishedAt:Date.now(),totalWrites:r.totalWrites,success:r.success,failed:r.failed,sheets:(r.sheets||[]).map(x=>({sheetName:x.sheetName,total:x.total,success:x.success,failed:x.failed,errors:(x.errors||[]).slice(0,3)}))});}).catch(e=>Object.assign(job,{status:'failed',error:String(e?.message||e),finishedAt:Date.now()}));
          return send({ok:true,...job});}
        case 'VNEXT_DEPENDENT_SYNC':{ // dependent sheet written FROM the vNext classification (single engine): dependent AND coordinates AND street name
          if(depJob&&depJob.status==='running')return send({ok:false,error:'DEPENDENT_SYNC_RUNNING',...depJob});
          const mine=jm.persistedRecords(msg.jobId);if(!mine)return send({ok:false,error:'NO_DRY_RUN'});
          const dep=mine.filter(x=>String((x.detailsSummary||{})['التبعية']||'')==='تابع');
          const elig=[],missingStreet=[],missingCoords=[];
          /* the dependent sheet must equal the classified dependent: a licence is eligible when it is dependent AND has coordinates. Street text: the Center's street name, else the matched route name; still written (flagged) when neither exists. */
          for(const x of dep){const d=x.detailsSummary||{};const c=parseLicenseCoordinate_(d['إحداثيات الموقع']);if(!c){missingCoords.push(x.licenseNumber);continue;}let st=validStreetText(d['اسم الشارع']);if(!st){const alt=validStreetText(String(d['المسار المطابق']||'').replace(/\.(kmz|kml|geojson|json)$/i,''));if(alt){x.detailsSummary={...d,'اسم الشارع':alt};st=alt;}}if(!st)missingStreet.push(x.licenseNumber);elig.push(x);}
          depJob={jobId:msg.jobId,status:'running',classifiedDependent:dep.length,eligible:elig.length,missingStreet:missingStreet.length,missingCoordinates:missingCoords.length,inserted:0,updated:0,failed:0,written:0,startedAt:Date.now(),dryRun:!!msg.dryRun};const job=depJob;
          if(msg.dryRun){job.status='dry-run';return send({ok:true,...job,sampleMissingStreet:missingStreet.slice(0,5)});}
          (async()=>{const h0=await googleSheetPost({action:'healthCheck'},{timeoutMs:20000});job.rowsBefore=(h0.results||[]).find(x=>x.sheetName===GOOGLE_SHEET_AFFILIATED)?.rows;
            for(let i=0;i<elig.length;i+=25){const batch=elig.slice(i,i+25).map(x=>({licenseNumber:x.licenseNumber,fields:{...(x.detailsSummary||{}),'رقم الرخصة':x.licenseNumber,'التبعية':'تابع'},meta:{section:'vnext-dependent',lastSeenAt:new Date().toISOString()}}));
              const wr=await googleSheetPost({action:'upsertAffiliatedFast',sheetName:GOOGLE_SHEET_AFFILIATED,records:batch},{timeoutMs:90000});
              if(!wr?.ok){job.failed+=batch.length;job.lastError=String(wr?.error||'WRITE_FAILED').slice(0,200);continue;}
              job.inserted+=Number(wr.inserted||0);job.updated+=Number(wr.updated||0);job.failed+=Number(wr.failed||0);job.written+=batch.length;}
            const h1=await googleSheetPost({action:'healthCheck'},{timeoutMs:20000});job.rowsAfter=(h1.results||[]).find(x=>x.sheetName===GOOGLE_SHEET_AFFILIATED)?.rows;
          })().then(()=>{job.status=job.failed?'partial':'done';job.finishedAt=Date.now();}).catch(e=>{job.status='failed';job.error=String(e?.message||e);job.finishedAt=Date.now();});
          return send({ok:true,...job});}
        case 'VNEXT_DEPENDENT_STATUS':return send({ok:true,job:depJob||null});
        case 'VNEXT_SHEET_STATUS':return send({ok:true,job:sheetJob||null});
        case 'VNEXT_DB_STATS':return send({ok:true,...(await io.stats())});
        case 'VNEXT_DB_COUNT':return send({ok:true,local:await io.count(),total:(await allLicenses()).length});
        default:return send({ok:false,error:'UNKNOWN_VNEXT_MESSAGE'});
      }
    }catch(e){send({ok:false,error:e.code||String(e.message||e)});}
  })();
  return true;
});
})(typeof globalThis!=='undefined'?globalThis:this);
