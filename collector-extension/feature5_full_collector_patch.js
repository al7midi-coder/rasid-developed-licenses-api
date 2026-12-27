(function(root){
'use strict';

const WORKERS=[
  {
    key:'owner',workerId:'A',sourceId:'v2-permits-owner',
    label:'التراخيص النسخة المطورة - التراخيص - قسم جهة مالكة',
    url:'https://es.ripc.gov.sa/ripc-main/#/permits-v2/main/permits-list',
    concurrency:200,maxRequestsPerSecond:200,initialRequestsPerSecond:25,active:true
  },
  {
    key:'coordinator',workerId:'B',sourceId:'v2-permits-coordinator',
    label:'التراخيص النسخة المطورة - التراخيص - قسم جهة منسقة',
    url:'https://es.ripc.gov.sa/ripc-main/#/permits-v2/main/permits-list',
    concurrency:200,maxRequestsPerSecond:200,initialRequestsPerSecond:55,active:false
  },
  {
    key:'legacy',workerId:'C',sourceId:'v1-permits',
    label:'التراخيص النسخة القديمة - التراخيص',
    url:'https://es.ripc.gov.sa/ripc-main/#/permits/main/permits-list',
    concurrency:200,maxRequestsPerSecond:200,initialRequestsPerSecond:20,active:false
  }
];
const TERMINAL=new Set(['done','completed','partial-complete','partial','error','failed','stopped']);
const baselines=new Map();
const postStarted=new Set();
const learnedDetailBaselines=new Map();
const sleep=ms=>new Promise(r=>setTimeout(r,ms));

async function readFeature5ApiContext(tabId,sourceId){
  try{const r=await chrome.scripting.executeScript({target:{tabId:Number(tabId),allFrames:false},world:'MAIN',args:[String(sourceId||'')],func:id=>typeof window.__RASID_FEATURE5_API_CONTEXT__==='function'?window.__RASID_FEATURE5_API_CONTEXT__(id):null});return r?.[0]?.result||null;}catch{return null;}
}
async function waitFeature5ApiContext(tabId,sourceId,timeoutMs=10000){
  const started=Date.now();while(Date.now()-started<timeoutMs){const c=await readFeature5ApiContext(tabId,sourceId);if(c?.ready)return c;await sleep(250);}return await readFeature5ApiContext(tabId,sourceId);
}
async function primeFeature5ApiContract(tabId,sourceId){
  try{
    const r=await chrome.scripting.executeScript({target:{tabId:Number(tabId),allFrames:false},world:'MAIN',args:[String(sourceId||'')],func:async id=>{
      if(typeof window.__RASID_FEATURE5_PRIME_SOURCE__!=='function')return {ok:false,sourceId:id,error:'FEATURE5_API_PRIME_UNAVAILABLE'};
      return await window.__RASID_FEATURE5_PRIME_SOURCE__(id);
    }});
    return r?.[0]?.result||{ok:false,sourceId,error:'FEATURE5_API_PRIME_EMPTY'};
  }catch(e){return {ok:false,sourceId,error:String(e?.message||e)}}
}
async function primeLearnedFeature5Source(tabId,cfg){
  const id=Number(tabId);
  await chrome.scripting.executeScript({target:{tabId:id,allFrames:false},world:'ISOLATED',files:['content.js']}).catch(()=>{});
  await chrome.scripting.executeScript({target:{tabId:id,allFrames:false},world:'ISOLATED',files:['target_lookup_relay.js']}).catch(()=>{});
  // Extension reloads do not retroactively run document_start scripts in
  // already-open center tabs. Rehydrate the complete MAIN-world API runtime
  // explicitly and in dependency order before trying the learned contract.
  // In particular, passive_inject.js needs center_api_registry.js to build the
  // authenticated request; without it the worker can sit at Target=0 forever.
  for(const file of ['coordinate_quality.js','center_api_registry.js','bounded_page_executor.js','passive_inject.js','feature5_network_probe.js']){
    await chrome.scripting.executeScript({target:{tabId:id,allFrames:false},world:'MAIN',files:[file]});
  }
  const runtimeReady=await chrome.scripting.executeScript({target:{tabId:id,allFrames:false},world:'MAIN',args:[cfg.sourceId],func:sourceId=>({
    apiExecutor:typeof window.__RASID_CENTER_API_EXECUTE__==='function',
    apiCatalog:Boolean(window.__RASID_CENTER_API_REGISTRY__?.['feature5.permits.owner.list']),
    feature5Prime:typeof window.__RASID_FEATURE5_PRIME_SOURCE__==='function',
    apiContext:typeof window.__RASID_FEATURE5_API_CONTEXT__==='function',
    sourceId:String(sourceId||'')
  })});
  const ready=runtimeReady?.[0]?.result;
  if(!ready?.apiExecutor||!ready?.apiCatalog||!ready?.feature5Prime||!ready?.apiContext){
    throw new Error(`FEATURE5_RUNTIME_INJECTION_INCOMPLETE:${JSON.stringify(ready||{})}`);
  }
  let prime=null,networkPrime=null,apiContext=null;
  for(let attempt=1;attempt<=3;attempt++){
    const apiFirstCoordinator=cfg.sourceId==='v2-permits-coordinator';
    if(apiFirstCoordinator){
      // A fresh exact-route reload lets the document-start observer capture the
      // center's authenticated default permit request. The same in-memory token
      // is then used by the registered COORDINATOR API contract; no token is
      // returned to the service worker, persisted, or logged, and no DOM click
      // is needed to discover the coordinator contract.
      if(attempt===2){
        await chrome.tabs.reload(id).catch(()=>{});
        await waitDedicatedCenterReady_(id).catch(()=>{});
        await sleep(1400);
      }
      prime={ok:true,sourceId:cfg.sourceId,apiFirst:true,attempt};
    }else{
      try{prime=await root.RasidRuntimePerformancePatch.primeSourceOnTab(id,cfg.sourceId,26000);}catch(e){prime={ok:false,error:String(e?.message||e)}}
    }
    // The UI prime selects the exact center persona. Then invoke the already
    // registered, read-only API contract explicitly and wait for its response.
    // This avoids racing the network observer by a few milliseconds on slow
    // center tabs while still deriving Target only from the live API response.
    networkPrime=await primeFeature5ApiContract(id,cfg.sourceId);
    apiContext=await waitFeature5ApiContext(id,cfg.sourceId,15000);
    if(apiContext?.ready)break;
    await sleep(350*attempt);
  }
  if(!apiContext?.ready)return {ok:false,sourceId:cfg.sourceId,prime,networkPrime,apiContext,error:`لم يلتقط الجامع طلب API المطابق فعليًا لـ ${cfg.label}.`};
  return {ok:true,sourceId:cfg.sourceId,prime,networkPrime,apiContext,totalCount:Number(apiContext.totalCount||0),contractVerified:true};
}

const aliases=value=>{
  try{if(typeof comparisonLicenseAliases_==='function')return comparisonLicenseAliases_(value);}catch{}
  const raw=String(value??'').replace(/\.0$/,'').trim(),digits=raw.replace(/\D/g,'');
  const out=new Set([raw,digits].filter(Boolean));
  if(digits&&digits.length<7)out.add(digits.padStart(7,'0'));
  return [...out];
};
const numberOfRow=row=>String(row?.licenseNumber??row?.['رقم الرخصة']??row?.license_number??'').replace(/\.0$/,'').trim();
const numberOfDetail=item=>String(item?.licenseNumber??item?.details?.['رقم الرخصة']??'').replace(/\.0$/,'').trim();
const inBaseline=(set,value)=>aliases(value).some(x=>set.has(x));

const nonEmpty=v=>v!==null&&v!==undefined&&String(v).trim()!=='';
const mergeDetailPatch=(base,patch)=>{const out={...(base||{})};for(const [k,v] of Object.entries(patch||{}))if(nonEmpty(v))out[k]=v;return out;};
function registerLearnedBaseline(jobId,ids=[]){learnedDetailBaselines.set(String(jobId||''),new Set((ids||[]).map(String).filter(Boolean)));}
async function fetchLearnedDetailPatches(session,items){
  const tabId=Number(session?.centerTabId);if(!Number.isInteger(tabId)||!items?.length)return {};
  const sourceId=session?.emergencyCollection?'emergency-unblocking':String(session?.sourceId||'');
  const ids=[...new Set(items.map(x=>String(x?.details?._permitId??x?.details?._unblockingId??'')).filter(Boolean))];
  if(!ids.length)return {};
  try{
    const r=await chrome.scripting.executeScript({target:{tabId,allFrames:false},world:'MAIN',args:[sourceId,ids],func:async(source,detailIds)=>{
      if(source==='emergency-unblocking')return typeof window.__RASID_EMERGENCY_FETCH_DETAILS__==='function'?await window.__RASID_EMERGENCY_FETCH_DETAILS__(detailIds):null;
      return typeof window.__RASID_FEATURE5_FETCH_DETAILS__==='function'?await window.__RASID_FEATURE5_FETCH_DETAILS__(source,detailIds):null;
    }});
    return r?.[0]?.result?.items||{};
  }catch{return {};}
}
async function enrichLearnedDetailEvent(session,event,jobId=""){
  if(String(event?.type||'')!=='details'||!Array.isArray(event?.items)||!event.items.length)return event;
  if(!session?.parentFullJobId&&!session?.emergencyCollection)return event;
  let items=event.items;
  if(session?.emergencyCollection){const baseline=learnedDetailBaselines.get(String(jobId||''))||learnedDetailBaselines.get(String(session?.requestId||''))||new Set();items=items.filter(x=>!inBaseline(baseline,x?.licenseNumber));}
  // V2 permit-list payloads already contain coordinates.  Re-fetching every
  // V2 detail here serialized the background event path behind unnecessary
  // requests, slowing page checkpoints and making the displayed count lag the
  // durable count.  Only legacy (whose list contract omits geometry) and
  // emergency rows that actually lack coordinates need a detail patch.
  const sourceId=session?.emergencyCollection?'emergency-unblocking':String(session?.sourceId||'');
  if(sourceId!=='v1-permits'&&!session?.emergencyCollection)return event;
  items=items.filter(item=>{
    const d=item?.details||{};
    const hasCoordinate=String(d['إحداثيات الموقع']??d.coordinates??d.coordinate??'').trim()!=='';
    const detailId=String(d._permitId??d._unblockingId??'').trim();
    return !hasCoordinate&&Boolean(detailId);
  });
  if(!items.length)return event;
  const patches=await fetchLearnedDetailPatches(session,items);
  if(!patches||!Object.keys(patches).length)return event;
  event.items=event.items.map(item=>{const detailId=String(item?.details?._permitId??item?.details?._unblockingId??'');const hit=patches[detailId];if(!hit?.ok||!hit?.patch)return item;return {...item,details:mergeDetailPatch(item.details,hit.patch)};});
  return event;
}

async function ensureEmergencyAffiliatedSource(){
  try{
    if(Array.isArray(AFFILIATED_FILTER_SOURCE_SHEETS)&&typeof GOOGLE_SHEET_EMERGENCY!=='undefined'&&!AFFILIATED_FILTER_SOURCE_SHEETS.includes(GOOGLE_SHEET_EMERGENCY))AFFILIATED_FILTER_SOURCE_SHEETS.push(GOOGLE_SHEET_EMERGENCY);
  }catch{}
}

async function waitGoogleCollectorWrites(timeoutMs=90000){
  const started=Date.now();
  while(Date.now()-started<timeoutMs){
    if(typeof flushDirectAutoSyncQueue==='function')await flushDirectAutoSyncQueue().catch(()=>{});
    let running=false,pending=0;
    try{running=typeof directAutoSyncRunning!=='undefined'&&!!directAutoSyncRunning;}catch{}
    try{pending=typeof directAutoSyncQueue!=='undefined'?Number(directAutoSyncQueue?.size||0):0;}catch{}
    if(!running&&!pending)return true;
    await sleep(400);
  }
  return false;
}

async function runAutomaticAffiliation(tag){
  if(postStarted.has(tag))return;
  postStarted.add(tag);
  try{
    const rawTag=String(tag||'');
    const feature5ParentId=rawTag.startsWith('feature5-manual:')?rawTag.slice('feature5-manual:'.length):rawTag;
    const parent=platformCollectorSessions.get(feature5ParentId);
    if(parent?.fullCollection){
      const groups=WORKERS.map(w=>parent.fullGroups?.[w.key]||{});
      const fetchComplete=groups.every(g=>Number(g.total||0)>0&&Number(g.completed||0)===Number(g.total||0)&&Number(g.remaining||0)===0&&String(g.status||'')==='completed');
      if(!fetchComplete){postStarted.delete(tag);return false;}
    }
    if(rawTag.startsWith('emergency:')){
      const id=rawTag.slice('emergency:'.length),session=platformCollectorSessions.get(id),e=session?.emergency||{};
      if(!(Number(e.total||0)>0&&Number(e.completed||0)===Number(e.total||0)&&Number(e.remaining||0)===0&&String(e.status||'')==='completed')){postStarted.delete(tag);return false;}
    }
    const exactAnalyzer=root.RasidFeature56DbTruth?.analyzeCompletedJob;
    if(typeof exactAnalyzer==='function'){
      const result=await exactAnalyzer(rawTag.startsWith('emergency:')?rawTag:feature5ParentId);
      if(!result?.ok){postStarted.delete(tag);return false;}
      return result;
    }
    await waitGoogleCollectorWrites();
    await ensureEmergencyAffiliatedSource();
    if(typeof startAffiliatedFilter_==='function')await startAffiliatedFilter_();
    return true;
  }catch(e){console.warn('Automatic collector affiliation failed',tag,e);}
}

function eventTerminal(event){
  const t=String(event?.type||'');
  if(t==='done')return 'completed';
  if(t==='partial-complete')return 'partial';
  if(t==='error')return 'failed';
  if(t==='stopped')return 'stopped';
  return '';
}

async function relayParentEvent(child,event){
  const parentId=String(child?.parentFullJobId||'');
  if(!parentId)return;
  const parent=platformCollectorSessions.get(parentId);
  const tabId=Number(parent?.platformTabId);
  if(!Number.isInteger(tabId))return;
  try{
    await chrome.tabs.sendMessage(tabId,{type:'PLATFORM_BULK_COLLECTOR_EVENT',jobId:parentId,event:{...(event||{}),parentFullJobId:parentId,fullGroupKey:String(child?.fullGroupKey||'')}});
  }catch{}
}

async function updateParent(child,event){
  const parentId=String(child?.parentFullJobId||'');
  if(!parentId)return;
  const parent=platformCollectorSessions.get(parentId);if(!parent)return;
  // A late in-flight event from a superseded worker must never resurrect its
  // parent or make it eligible for status/recovery selection again.
  if(String(parent.phase||'')==='superseded-by-new-run'||String(child?.phase||'')==='superseded-by-new-run')return;
  const key=String(child.fullGroupKey||'');
  parent.fullGroups=parent.fullGroups||{};
  const old=parent.fullGroups[key]||{};
  const target=Math.max(Number(old.total||0),Number(event?.authoritativeTarget??event?.targetCount??event?.total??0));
  const rawCompleted=Math.max(Number(old.completed||0),Number(event?.processedRecords??event?.processedCount??event?.completed??0));
  const completed=target>0?Math.min(rawCompleted,target):rawCompleted;
  const remaining=Math.max(0,target-completed);
  const found=Math.max(Number(old.found||0),Number(event?.foundCount??event?.found??0));
  const reportedTerminal=eventTerminal(event);
  const terminal=reportedTerminal==='completed'&&remaining>0?'partial':reportedTerminal;
  parent.fullGroups[key]={...old,total:target,completed,remaining,found,newCount:Math.max(Number(old.newCount||0),Number(event?.newCount||0)),dependent:Math.max(Number(old.dependent||0),Number(event?.dependentCount||0)),rawRecords:Math.max(Number(old.rawRecords||0),Number(event?.rawRowsCount??event?.rawTotal??0)),uniqueRecords:Math.max(Number(old.uniqueRecords||0),Number(event?.uniqueLicenseCount??event?.processedRecords??event?.processedCount??0)),blankLicenseRecords:Math.max(Number(old.blankLicenseRecords||0),Number(event?.blankLicenseRecords||0)),duplicateLicenseRecords:Math.max(Number(old.duplicateLicenseRecords||0),Number(event?.duplicateLicenseRecords||0)),duplicateIdSamples:Array.isArray(event?.duplicateIdSamples)?event.duplicateIdSamples.slice(0,50):(old.duplicateIdSamples||[]),pageAudits:Array.isArray(event?.pageAudits)?event.pageAudits:(old.pageAudits||[]),reconciliationTrace:Array.isArray(event?.reconciliationTrace)?event.reconciliationTrace:(old.reconciliationTrace||[]),status:terminal||String(event?.phase||event?.type||'جاري الجلب'),updatedAt:Date.now()};
  if(terminal)child.status=terminal;
  const children=WORKERS.map(w=>platformCollectorSessions.get(`${parentId}:${w.key}`)).filter(Boolean);
  if(children.length===WORKERS.length&&children.every(x=>TERMINAL.has(String(x.status||'')))){
    const groups=WORKERS.map(w=>parent.fullGroups?.[w.key]||{});
    const clean=groups.every(g=>Number(g.total||0)>0&&Number(g.completed||0)===Number(g.total||0)&&Number(g.remaining||0)===0&&String(g.status||'')==='completed');
    parent.status=clean?'affiliating':'partial';
    parent.phase=clean?'determining-affiliation':'partial';
    parent.finishedCollectionAt=Date.now();
    if(clean)setTimeout(()=>runAutomaticAffiliation(parentId),100);
  }else parent.status='running';
  parent.updatedAt=Date.now();
  await persistPlatformJobs_();
}

async function navigateWorkerTab(center,cfg){
  await chrome.tabs.update(center.id,{url:cfg.url,active:cfg.active});
  await waitDedicatedCenterReady_(center.id);
  // Feature 5 now validates the exact learned API contract before collection:
  // owner=SUPERVISOR, coordinator=COORDINATOR, legacy=V1 permit/list status=12.
  // This path is Feature-5-only and does not change Feature 3 priming or workers.
  const prime=await primeLearnedFeature5Source(center.id,cfg);
  if(!prime?.ok)throw new Error(prime?.error||`تعذر فتح ${cfg.label}`);
  try{
    await chrome.scripting.executeScript({target:{tabId:center.id,allFrames:false},world:'MAIN',args:[cfg.label],func:label=>{document.title=label;return {title:document.title,url:location.href};}});
  }catch{}
  return prime;
}

async function openWorker(parentJobId,cfg,platformTabId,baseline){
  const childJobId=`${parentJobId}:${cfg.key}`;
  let center=null;
  try{
    center=await createDedicatedCenterTab_(`feature5:${childJobId}`,{active:cfg.active});
    await patchPlatformJob_(childJobId,{platformTabId,centerTabId:center.id,parentFullJobId:parentJobId,fullCollectionWorker:true,fullGroupKey:cfg.key,sourceId:cfg.sourceId,workerId:cfg.workerId,route:cfg.url,label:cfg.label,createdAt:Date.now(),status:'discovering',phase:'counting',concurrency:cfg.concurrency,maxRequestsPerSecond:cfg.maxRequestsPerSecond,initialRequestsPerSecond:cfg.initialRequestsPerSecond,_stageCache:{1:new Map(),2:new Map()}});
    const parent=platformCollectorSessions.get(parentJobId);
    if(parent?.fullGroups?.[cfg.key]){parent.fullGroups[cfg.key].status='جاري تحديد عدد الرخص';parent.fullGroups[cfg.key].updatedAt=Date.now();await persistPlatformJobs_();}
    const prime=await navigateWorkerTab(center,cfg);
    const learnedTotal=Number(prime?.apiContext?.totalCount||prime?.totalCount||0);
    if(parent?.fullGroups?.[cfg.key]&&learnedTotal>0){parent.fullGroups[cfg.key].total=learnedTotal;parent.fullGroups[cfg.key].status=`تم تحديد ${learnedTotal.toLocaleString('en-US')} رخصة — جاري الجلب`;parent.fullGroups[cfg.key].updatedAt=Date.now();await persistPlatformJobs_();}
  const launched=await smartLaunchDirect_({platformCollectorJobId:childJobId,stagedPlatformMode:true,initialConcurrency:cfg.concurrency,maxRequestsPerSecond:cfg.maxRequestsPerSecond,initialRequestsPerSecond:cfg.initialRequestsPerSecond,detailConcurrency:12,centerTabId:center.id,multiJob:true,onlySourceIds:[cfg.sourceId],localLicenseIds:[...baseline],workerId:cfg.workerId,requestId:childJobId,feature5SkipGoogleExisting:true,sourceId:cfg.sourceId});
    if(!launched?.ok)throw new Error(launched?.error||`تعذر تشغيل ${cfg.label}`);
    await patchPlatformJob_(childJobId,{status:'running',phase:'collecting',primeResult:prime});
    if(parent?.fullGroups?.[cfg.key]){parent.fullGroups[cfg.key].status='جاري الجلب';parent.fullGroups[cfg.key].updatedAt=Date.now();await persistPlatformJobs_();}
    return {ok:true,childJobId,centerTabId:center.id,sourceId:cfg.sourceId,route:cfg.url,label:cfg.label,primeResult:prime};
  }catch(e){
    await patchPlatformJob_(childJobId,{platformTabId,centerTabId:center?.id||null,parentFullJobId:parentJobId,fullCollectionWorker:true,fullGroupKey:cfg.key,sourceId:cfg.sourceId,workerId:cfg.workerId,route:cfg.url,label:cfg.label,status:'failed',lastError:String(e?.message||e),createdAt:Date.now(),_stageCache:{1:new Map(),2:new Map()}}).catch(()=>{});
    return {ok:false,childJobId,centerTabId:center?.id||null,sourceId:cfg.sourceId,route:cfg.url,label:cfg.label,error:String(e?.message||e)};
  }
}

function install(){
  if(root.__RASID_FEATURE5_FULL_COLLECTOR_READY__)return true;
  if(typeof startFullLicenseCollector_!=='function'||typeof platformCollectorSend!=='function'||typeof readGoogleMasterLicenseBaseline_!=='function'||typeof smartLaunchDirect_!=='function'||typeof createDedicatedCenterTab_!=='function'||typeof waitDedicatedCenterReady_!=='function'||typeof patchPlatformJob_!=='function'||typeof persistPlatformJobs_!=='function'||!root.RasidRuntimePerformancePatch?.primeSourceOnTab)return false;
  root.__RASID_FEATURE5_FULL_COLLECTOR_READY__=true;

  ensureEmergencyAffiliatedSource();

  const CLOSURE_PATCH_KEYS=['رقم أمر الإغلاق','حالة طلب الإغلاق','تاريخ طلب الإغلاق','تاريخ الإغلاق الأولي','تاريخ الإغلاق النهائي','تاريخ بدء الإجراء الحالي','تاريخ بداية فترة الضمان','تاريخ نهاية فترة الضمان','المتبقي على فترة الضمان'];
  const affiliatedIdCache=new Map();
  async function writeClosurePatches(parentId,items){
    const master=[],aff=[];
    let ids=affiliatedIdCache.get(parentId);
    if(!ids){try{const b=await readGoogleSheetLicenseBaseline_('التراخيص التابعة');ids=new Set(b?.ids||[])}catch{ids=new Set()}affiliatedIdCache.set(parentId,ids)}
    for(const it of items){
      const n=numberOfDetail(it);if(!n)continue;
      const fields={'رقم الرخصة':n};let any=false;
      for(const k of CLOSURE_PATCH_KEYS){const v=it?.details?.[k];if(v!==''&&v!=null){fields[k]=v;any=true}}
      if(!any)continue;
      const rec={action:'upsert',licenseNumber:n,fields};
      master.push(rec);if(inBaseline(ids,n))aff.push(rec);
    }
    if(master.length)await googleSheetPost({action:'upsertBatch',sheetName:'التراخيص',records:master},{timeoutMs:40000});
    if(aff.length)await googleSheetPost({action:'upsertBatch',sheetName:'التراخيص التابعة',records:aff},{timeoutMs:40000});
  }
  const originalSend=platformCollectorSend;
  platformCollectorSend=async function(jobId,event){
    const id=String(jobId||''),session=platformCollectorSessions.get(id),ev=event||{};
    const parent=session?.parentFullJobId?platformCollectorSessions.get(String(session.parentFullJobId)):null;
    if(session?.parentFullJobId&&(String(session.phase||'')==='superseded-by-new-run'||String(parent?.phase||'')==='superseded-by-new-run'))return {ok:true,ignored:true,reason:'FEATURE5_JOB_SUPERSEDED'};
    if(session?.parentFullJobId){
      const baseline=baselines.get(String(session.parentFullJobId))||new Set();
      if(ev.type==='rows'&&Array.isArray(ev.rows))ev.rows=ev.rows.filter(row=>!inBaseline(baseline,numberOfRow(row)));
      if(ev.type==='details'&&Array.isArray(ev.items)){
        // v0.26.62: licences already in the Google master are not re-collected, but their closure data
        // (initial closure date, closure order number, warranty…) is patched in (fill-only, never appends).
        const existingItems=ev.items.filter(item=>inBaseline(baseline,numberOfDetail(item)));
        if(existingItems.length)await writeClosurePatches(String(session.parentFullJobId),existingItems).catch(()=>{});
        ev.items=ev.items.filter(item=>!inBaseline(baseline,numberOfDetail(item)));
      }
    }
    await enrichLearnedDetailEvent(session,ev,id);
    const result=await originalSend(id,ev);
    if(ev.type==='source-checkpoint'||ev.type==='source-request-heartbeat')return result;
    if(session?.parentFullJobId){await relayParentEvent(session,ev);await updateParent(session,ev);}
    if(session?.emergencyCollection&&['done','partial-complete'].includes(String(ev.type||'')))setTimeout(()=>runAutomaticAffiliation(`emergency:${id}`),100);
    return result;
  };

  const originalSyncLatest=typeof syncLatestCollectorJob_==='function'?syncLatestCollectorJob_:null;
  if(originalSyncLatest){
    syncLatestCollectorJob_=async function(kind){
      if(String(kind||'')!=='full')return originalSyncLatest(kind);
      await restoreProcessingState_();
      const latest=[...platformCollectorSessions.entries()].filter(([,x])=>x?.fullCollection&&x?.feature5).sort((a,b)=>Number(b[1]?.createdAt||0)-Number(a[1]?.createdAt||0))[0];
      if(!latest)return originalSyncLatest(kind);
      const parentId=latest[0],childIds=new Set(WORKERS.map(w=>`${parentId}:${w.key}`));
      const licenseNumbers=[...new Set((await allLicenses()).filter(x=>childIds.has(String(x?._collectorJobId||''))).map(x=>String(x?.licenseNumber||'').trim()).filter(Boolean))];
      if(!licenseNumbers.length)return {ok:false,error:'لم تكتمل أي رخص جديدة في ميزة 5 بعد.'};
      const result=await syncRoutedNumbersToGoogle(licenseNumbers);
      await runAutomaticAffiliation(`feature5-manual:${parentId}`);
      return {...result,jobKind:'full',uniqueLicenses:licenseNumbers.length};
    };
  }

  startFullLicenseCollector_=async function(sender,msg={}){
    const platformTabId=Number.isInteger(sender?.tab?.id)?sender.tab.id:null;
    const jobId=String(msg?.jobId||`FULL-${Date.now()}`);
    const terminalStates=new Set(['completed','done','failed','stopped']);
    const supersededTabs=[];
    for(const [oldId,old] of platformCollectorSessions){
      if(!old?.fullCollection||!old?.feature5||terminalStates.has(String(old.status||'')))continue;
      old.status='stopped';old.phase='superseded-by-new-run';old.updatedAt=Date.now();
      for(const [childId,child] of platformCollectorSessions){
        if(String(child?.parentFullJobId||'')!==String(oldId))continue;
        child.status='stopped';child.phase='superseded-by-new-run';child.updatedAt=Date.now();
        if(Number.isInteger(Number(child.centerTabId)))supersededTabs.push(Number(child.centerTabId));
      }
    }
    if(supersededTabs.length)await chrome.tabs.remove([...new Set(supersededTabs)]).catch(()=>{});
    // A fresh explicit run never reuses checkpoints from superseded Feature 5
    // jobs. Remove only those transient ledger pages before persisting the new
    // compact sessions, otherwise accumulated historical page keys can exhaust
    // chrome.storage.local and reject page 0 of every source.
    if(typeof prunePlatformCheckpointLedgers_==='function')await prunePlatformCheckpointLedgers_(jobId).catch(()=>{});
    await persistPlatformJobs_().catch(()=>{});
    const fullGroups={};for(const w of WORKERS)fullGroups[w.key]={label:w.label,route:w.url,total:0,completed:0,found:0,newCount:0,dependent:0,status:'جاري تحديد عدد الرخص'};
    await patchPlatformJob_(jobId,{platformTabId,centerTabId:null,createdAt:Date.now(),startedAt:Date.now(),status:'discovering',phase:'reading-google-master-baseline',fullCollection:true,feature5:true,comparisonSource:'pending',comparisonCount:0,workerMode:'three-independent-tabs',sourceIds:WORKERS.map(x=>x.sourceId),routes:WORKERS.map(x=>x.url),fullGroups,_stageCache:{1:new Map(),2:new Map()}});
    // Persist every child before acknowledging the request. If MV3 suspends the
    // worker while a slow center route is being primed, the recovery alarm has
    // enough durable state to resume that exact source without holding the
    // platform message channel open.
    for(const w of WORKERS)await patchPlatformJob_(`${jobId}:${w.key}`,{platformTabId,centerTabId:null,parentFullJobId:jobId,fullCollectionWorker:true,fullGroupKey:w.key,sourceId:w.sourceId,workerId:w.workerId,route:w.url,label:w.label,createdAt:Date.now(),status:'starting',phase:'queued',concurrency:w.concurrency,maxRequestsPerSecond:w.maxRequestsPerSecond,initialRequestsPerSecond:w.initialRequestsPerSecond,_stageCache:{1:new Map(),2:new Map()}});
    let baseline;
    try{baseline=await readGoogleMasterLicenseBaseline_({onProgress:async progress=>{const current=platformCollectorSessions.get(jobId);if(!current)return;current.baselineProgress={...progress,updatedAt:Date.now()};current.updatedAt=Date.now();await persistPlatformJobs_();}});}
    catch(error){baseline={ids:[],source:'google-master-unavailable',error:String(error?.message||error)};}
    if(!baseline?.ok||baseline?.done!==true){
      const current=platformCollectorSessions.get(jobId);
      if(current){
        current.status='failed';
        current.phase='baseline-failed';
        current.lastError=String(baseline?.error||'لم يؤكد Google baseline اكتمال جميع الصفوف.');
        current.baselineProgress={...(current.baselineProgress||{}),done:false,error:current.lastError,updatedAt:Date.now()};
        current.updatedAt=Date.now();
      }
      for(const w of WORKERS){
        const child=platformCollectorSessions.get(`${jobId}:${w.key}`);
        if(child){child.status='stopped';child.phase='baseline-failed';child.updatedAt=Date.now();}
      }
      await persistPlatformJobs_().catch(()=>{});
      return {ok:false,jobId,error:String(baseline?.error||'لم يؤكد Google baseline اكتمال جميع الصفوف.'),state:current||null};
    }
    const set=new Set(baseline?.ids||[]);baselines.set(jobId,set);
    const parent=platformCollectorSessions.get(jobId);
    if(parent){parent.comparisonSource=baseline?.source||'google-master';parent.comparisonCount=set.size;parent.phase='opening-exact-permit-pages';parent.updatedAt=Date.now();await persistPlatformJobs_();}
    const results=await Promise.all(WORKERS.map(w=>openWorker(jobId,w,platformTabId,set)));
    if(parent){
      parent.workerResults=results;parent.centerTabId=results.find(x=>x.ok)?.centerTabId||null;
      parent.status=results.every(x=>!x.ok)?'failed':(results.some(x=>!x.ok)?'partial':'running');
      parent.phase=parent.status==='failed'?'launch-failed':'counted-and-collecting-three-sections';parent.updatedAt=Date.now();
      await persistPlatformJobs_();
    }
    if(results.every(x=>!x.ok))return {ok:false,jobId,error:'تعذر تشغيل مسارات ميزة 5 الثلاثة.',workers:results,state:parent||null};
    return {ok:true,accepted:true,pending:false,jobId,groups:3,workerMode:'three-independent-tabs',comparisonSource:baseline?.source||'google-master',comparisonCount:set.size,databaseCount:set.size,workers:results,state:parent||null};
  };

  root.RasidFeature5FullCollectorPatch={WORKERS,runAutomaticAffiliation,ensureEmergencyAffiliatedSource,waitGoogleCollectorWrites,relayParentEvent,navigateWorkerTab,primeLearnedFeature5Source,primeFeature5ApiContract,waitFeature5ApiContext,registerLearnedBaseline,enrichLearnedDetailEvent};
  return true;
}

if(typeof chrome!=='undefined'&&typeof setTimeout==='function'){
  const boot=()=>{if(!install())setTimeout(boot,0);};
  // Install synchronously when background_bootstrap has already loaded the
  // dependencies.  Deferring the first attempt leaves a startup race where an
  // incoming FULL_LICENSE_COLLECTOR_START message can reach background.js's
  // legacy implementation before this override is active.
  if(!install())setTimeout(boot,0);
}
})(typeof globalThis!=='undefined'?globalThis:this);
