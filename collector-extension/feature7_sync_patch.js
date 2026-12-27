(function(root){
'use strict';
if(root.__RASID_FEATURE7_SYNC_V02659__)return;
root.__RASID_FEATURE7_SYNC_V02659__=true;

const SHEET='التراخيص التابعة';
const WORKERS=[
  {key:'owner',sourceId:'v2-permits-owner',label:'النسخة المطورة - قسم الجهة المالكة',concurrency:200,maxRequestsPerSecond:200,initialRequestsPerSecond:25},
  {key:'coordinator',sourceId:'v2-permits-coordinator',label:'النسخة المطورة - قسم الجهة المشرفة',concurrency:200,maxRequestsPerSecond:200,initialRequestsPerSecond:55},
  {key:'legacy',sourceId:'v1-permits',label:'النسخة القديمة',concurrency:200,maxRequestsPerSecond:200,initialRequestsPerSecond:20}
];
const analyses=new Map();
const FEATURE7_RECOVERY_ALARM='rasid-feature7-recovery-v02675';
const FEATURE7_STALE_MS=90000;
const FEATURE7_MAX_RECOVERY_ATTEMPTS=5;
const clean=v=>String(v??'').replace(/\.0$/,'').trim();
const norm=v=>String(v??'').replace(/[\u064B-\u065F\u0670]/g,'').replace(/ـ/g,'').replace(/[أإآ]/g,'ا').replace(/ة/g,'ه').replace(/ى/g,'ي').replace(/\s+/g,' ').trim();
const numberOf=x=>clean(x?.licenseNumber??x?.['رقم الرخصة']??x?.detailsSummary?.['رقم الرخصة']);
const depOf=d=>{const n=norm(d?.['التبعية']??d?.dependency??d?.isRelated);return n==='تابع'?'تابع':(n==='غير تابع'||n==='غيرتابع'?'غير تابع':'');};
const closureOf=d=>clean(d?.['حالة طلب الإغلاق']??d?.['حالة طلب الاغلاق']??d?.closureRequestStatus??d?.requestStatus);
const licenseStatusOf=d=>clean(d?.['حالة الرخصة']??d?.['حالة الترخيص']??d?.permitStatus);
const departmentOf=d=>clean(d?.['الادارة']??d?.['الإدارة']??d?.department);
const isUnder=v=>/تحت\s*معالجة\s*الجهة\s*(?:المشرفة|المالكة)/u.test(norm(v));
const isFinal=v=>/(مقبول|مرفوض|معاد|مغلق)/u.test(norm(v));
const isFeature7Job=id=>/^F7-/i.test(String(id||''));

async function readSheetRows_(){
  let startRow=2,headers=[],done=false,guard=0;const rows=[];
  while(!done&&guard++<2500){
    const part=await googleSheetPost({action:'readSheetChunk',sheetName:SHEET,startRow,chunkSize:500},{timeoutMs:30000});
    if(Array.isArray(part?.headers)&&part.headers.length)headers=part.headers.map(String);
    for(const raw of (Array.isArray(part?.rows)?part.rows:[])){
      const obj={};headers.forEach((h,i)=>obj[h]=raw?.[i]??'');rows.push(obj);
    }
    done=Boolean(part?.done);
    const next=Number(part?.nextStartRow);
    startRow=Number.isFinite(next)&&next>startRow?next:startRow+500;
    if(!(part?.rows||[]).length&&!done)break;
  }
  return {headers,rows};
}

function mergeRowsInto_(merged,rows){
  for(const row of rows||[]){const n=numberOf(row);if(n)merged.set(n,mergeCollectorRecord_(merged.get(n),row));}
  return merged;
}

async function mergeJobRows_(jobId){
  const merged=new Map();
  const childIds=new Set();
  for(const child of platformCollectorSessions.values()){
    if(String(child?.parentFeature7JobId||'')!==String(jobId))continue;
    const childId=[...platformCollectorSessions.entries()].find(([,candidate])=>candidate===child)?.[0];
    if(childId)childIds.add(String(childId));
    for(const stage of [1,2]){
      const cache=child?._stageCache?.[stage];
      if(!(cache instanceof Map))continue;
      for(const [n,row] of cache)merged.set(String(n),mergeCollectorRecord_(merged.get(String(n)),row));
    }
  }
  // `_stageCache` is memory-only. After an MV3 service-worker restart rebuild
  // the exact Feature 7 snapshot from IndexedDB rows stamped with a child job.
  for(const w of WORKERS)childIds.add(`${jobId}:${w.key}`);
  const persisted=typeof allLicenses==='function'?await allLicenses():[];
  mergeRowsInto_(merged,(persisted||[]).filter(row=>childIds.has(String(row?._collectorJobId||''))));
  return merged;
}

function workerUniqueCount_(parentJobId,key){
  const ids=new Set();
  for(const child of platformCollectorSessions.values()){
    if(String(child?.parentFeature7JobId||'')!==String(parentJobId)||String(child?.feature7WorkerKey||'')!==String(key))continue;
    for(const n of (child?.processedUniqueIds||[])){const id=clean(n);if(id)ids.add(id)}
    for(const stage of [1,2]){
      const cache=child?._stageCache?.[stage];
      if(!(cache instanceof Map))continue;
      for(const n of cache.keys()){const id=clean(n);if(id)ids.add(id)}
    }
  }
  return ids.size;
}

function coordinatesOf_(details){
  const latitude=details?.latitude??details?.Latitude??details?.lat??details?.yCoordinate??details?.y;
  const longitude=details?.longitude??details?.Longitude??details?.lng??details?.lon??details?.xCoordinate??details?.x;
  const quality=root.RasidCoordinateQuality?.validatePair?.(latitude,longitude);
  if(quality)return quality.ok?{ok:true,latitude:quality.latitude.value,longitude:quality.longitude.value}:{ok:false,reason:quality.reason};
  const lat=Number(latitude),lng=Number(longitude),ok=Number.isFinite(lat)&&Number.isFinite(lng)&&lat!==0&&lng!==0&&Math.abs(lat)<=90&&Math.abs(lng)<=180;
  return ok?{ok:true,latitude:lat,longitude:lng}:{ok:false,reason:'missing-or-invalid-coordinate'};
}
function normalizeGroup_(parentJobId,key,input={}){
  const target=Math.max(0,Number(input.target??input.total??0)||0);
  const rawCompleted=Math.max(0,Number(input.completed??0)||0);
  const completed=target>0?Math.min(rawCompleted,target):rawCompleted;
  const unique=Math.max(Number(input.unique??0)||0,workerUniqueCount_(parentJobId,key));
  const remaining=target>0?Math.max(target-completed,0):0;
  const unexplained=remaining;
  const duplicates=Math.max(0,Number(input.found??0)-unique);
  let status=String(input.status||'running');
  if(status==='completed'&&remaining>0)status='partial';
  return {...input,total:target,target,completed,unique,remaining,unexplained,duplicates,status};
}

async function enrichRow_(row){
  const n=numberOf(row);if(!n)return null;
  const rec=await getLicenseRecordForSync(n);
  const details={
    ...(rec?.license||{}),
    ...(rec?.license?.detailsSummary||{}),
    ...(rec?.detail?.details||{}),
    ...(row?.detailsSummary||{}),
    ...row,
    'رقم الرخصة':n
  };
  const coordinate=coordinatesOf_(details);
  if(coordinate.ok){
    details.latitude=details.latitude??coordinate.latitude;
    details.longitude=details.longitude??coordinate.longitude;
    if(!clean(details['إحداثيات الموقع']))details['إحداثيات الموقع']=`${coordinate.latitude},${coordinate.longitude}`;
  }
  let dep=depOf(details);
  let analyzed=false,classificationError='';
  if(!dep&&root.RasidFeature56DbTruth?.classify){
    analyzed=true;
    try{dep=await root.RasidFeature56DbTruth.classify(details)||'';}catch(error){classificationError=String(error?.message||error||'CLASSIFICATION_FAILED');}
  }
  if(dep)details['التبعية']=dep;
  if(!details['النسخة'])details['النسخة']=String(details?._source||details?.source?.version||'').includes('v1')?'قديمة':'مطورة';
  return {licenseNumber:n,details,dependency:dep,coordinateValid:coordinate.ok,classificationAnalyzed:analyzed,classificationError,department:departmentOf(details),closureStatus:closureOf(details),licenseStatus:licenseStatusOf(details)};
}

async function startFeature7_(sender,request={}){
  const platformTabId=Number.isInteger(sender?.tab?.id)?sender.tab.id:null;
  if(!platformTabId)return {ok:false,error:'تعذر تحديد تبويب راصد.'};
  const jobId=`F7-${Date.now()}`,createdAt=Date.now();
  await patchPlatformJob_(jobId,{platformTabId,createdAt,status:'starting',feature7Collection:true,feature7Groups:Object.fromEntries(WORKERS.map(w=>[w.key,{status:'starting',total:0,target:0,completed:0,found:0,unique:0,remaining:0,unexplained:0,duplicates:0,startedAt:createdAt}]))});
  const launched=await Promise.all(WORKERS.map(async(w,index)=>{
    const childJobId=`${jobId}:${w.key}`;
    try{
      // Persist the child before any route/prime wait.  MV3 may suspend the
      // service worker while the center SPA is loading; recovery then still
      // knows the exact source and parent rather than losing this worker.
      await patchPlatformJob_(childJobId,{platformTabId:null,centerTabId:null,parentFeature7JobId:jobId,feature7WorkerKey:w.key,sourceId:w.sourceId,createdAt,status:'starting',phase:'queued',concurrency:w.concurrency,maxRequestsPerSecond:w.maxRequestsPerSecond,initialRequestsPerSecond:w.initialRequestsPerSecond,registeredListExecution:true,_stageCache:{1:new Map(),2:new Map()}});
      const center=await createDedicatedCenterTab_(`feature7:${childJobId}`,{active:index===0});
      await patchPlatformJob_(childJobId,{centerTabId:center.id,status:'discovering',phase:'priming',lastHeartbeat:Date.now()});
      const prime=await root.RasidRuntimePerformancePatch?.primeSourceOnTab?.(center.id,w.sourceId,22000);
      if(!root.RasidRuntimePerformancePatch?.primeSourceOnTab)throw new Error('FEATURE7_PRIME_SOURCE_UNAVAILABLE');
      if(!prime?.ok)throw new Error(prime?.error||`تعذر تجهيز ${w.label}`);
      const result=await smartLaunchDirect_({platformCollectorJobId:childJobId,stagedPlatformMode:true,initialConcurrency:w.concurrency,maxRequestsPerSecond:w.maxRequestsPerSecond,initialRequestsPerSecond:w.initialRequestsPerSecond,registeredListExecution:true,centerTabId:center.id,multiJob:true,onlySourceIds:[w.sourceId],localLicenseIds:[]});
      if(!result?.ok)throw new Error(result?.error||`تعذر بدء ${w.label}`);
      await patchPlatformJob_(childJobId,{status:'running',phase:'collecting',lastHeartbeat:Date.now(),primeResult:prime});
      return {ok:true,key:w.key,centerTabId:center.id,childJobId};
    }catch(error){await patchPlatformJob_(childJobId,{status:'failed',phase:'launch-failed',lastError:String(error?.message||error),updatedAt:Date.now()}).catch(()=>{});return {ok:false,key:w.key,error:String(error?.message||error)};}
  }));
  const failures=launched.filter(x=>!x.ok),groups={};
  for(const w of WORKERS){const r=launched.find(x=>x.key===w.key);groups[w.key]={status:r?.ok?'running':'failed',total:0,target:0,completed:0,found:0,unique:0,remaining:0,unexplained:0,duplicates:0,error:r?.error||'',startedAt:createdAt};}
  await patchPlatformJob_(jobId,{status:failures.length===WORKERS.length?'failed':'running',feature7Groups:groups,workers:launched,lastError:failures.map(x=>x.error).join(' | ')});
  return {ok:failures.length<WORKERS.length,partial:failures.length>0,jobId,requestId:String(request.requestId||''),groups,collectorVersion:'0.27.41',error:failures.map(x=>x.error).join(' | ')};
}

const feature7WorkerConfig_=session=>WORKERS.find(w=>w.key===String(session?.feature7WorkerKey||'')&&w.sourceId===String(session?.sourceId||''));
async function feature7TabAlive_(tabId){if(!Number.isInteger(Number(tabId)))return false;try{await chrome.tabs.get(Number(tabId));return true}catch{return false}}
async function feature7CollectorRunning_(tabId){
  if(!Number.isInteger(Number(tabId)))return false;
  try{const r=await chrome.scripting.executeScript({target:{tabId:Number(tabId),allFrames:false},world:'MAIN',func:()=>window.__RASID_DIRECT_RUNNING__===true});return r?.[0]?.result===true;}catch{return false;}
}
async function recoverFeature7Worker_(jobId,session){
  const w=feature7WorkerConfig_(session),parent=platformCollectorSessions.get(String(session?.parentFeature7JobId||''));
  if(!w||!parent?.feature7Collection)return {ok:false,error:'FEATURE7_RECOVERY_CONFIG_MISSING'};
  const attempt=Number(session.recoveryAttempts||0)+1;
  if(attempt>FEATURE7_MAX_RECOVERY_ATTEMPTS)return {ok:false,error:'FEATURE7_RECOVERY_EXHAUSTED'};
  session.status='recovering';session.phase='recovering';session.recoveryAttempts=attempt;session.updatedAt=Date.now();
  if(parent.feature7Groups?.[w.key])parent.feature7Groups[w.key]={...parent.feature7Groups[w.key],status:'recovering'};
  await persistPlatformJobs_().catch(()=>{});
  try{
    const center=await createDedicatedCenterTab_(`feature7-recovery:${jobId}:${attempt}`,{active:false});
    session.centerTabId=center.id;session.updatedAt=Date.now();await persistPlatformJobs_().catch(()=>{});
    const prime=await root.RasidRuntimePerformancePatch?.primeSourceOnTab?.(center.id,w.sourceId,22000);
    if(!root.RasidRuntimePerformancePatch?.primeSourceOnTab)throw new Error('FEATURE7_PRIME_SOURCE_UNAVAILABLE');
    if(!prime?.ok)throw new Error(prime?.error||'FEATURE7_RECOVERY_PRIME_FAILED');
    const pageSize=Number(session.pageSize||0),target=Number(session.authoritativeTarget||0),hasCheckpoint=pageSize>0&&target>0;
    const result=await smartLaunchDirect_({platformCollectorJobId:String(jobId),stagedPlatformMode:true,initialConcurrency:w.concurrency,maxRequestsPerSecond:w.maxRequestsPerSecond,initialRequestsPerSecond:Number(session.initialRequestsPerSecond||w.initialRequestsPerSecond),registeredListExecution:true,centerTabId:center.id,multiJob:true,onlySourceIds:[w.sourceId],localLicenseIds:[],sourceId:w.sourceId,...(hasCheckpoint?{recoveryResume:true,pageSize,authoritativeTarget:target,expectedPages:Number(session.expectedPages||0),nextPage:Number(session.nextPage),pendingPages:[...(session.pendingPages||[])],lastSuccessfulPage:Number(session.lastSuccessfulPage),completedPages:[...(session.completedPages||[])],processedUniqueIds:[...(session.processedUniqueIds||[])]}:{})});
    if(!result?.ok)throw new Error(result?.error||'FEATURE7_RECOVERY_LAUNCH_FAILED');
    session.status='running';session.phase='collecting';session.lastHeartbeat=Date.now();session.lastRecoveryAt=Date.now();
    if(parent.feature7Groups?.[w.key])parent.feature7Groups[w.key]={...parent.feature7Groups[w.key],status:'running'};
    await persistPlatformJobs_().catch(()=>{});
    return {ok:true,jobId:String(jobId),centerTabId:center.id,attempt,resumedCheckpoint:hasCheckpoint};
  }catch(error){session.status=attempt>=FEATURE7_MAX_RECOVERY_ATTEMPTS?'failed':'recovering';session.lastError=String(error?.message||error);session.updatedAt=Date.now();await persistPlatformJobs_().catch(()=>{});return {ok:false,error:session.lastError,attempt};}
}
async function maintainFeature7Recovery_(){
  if(typeof restoreProcessingState_==='function')await restoreProcessingState_().catch(()=>{});
  const now=Date.now(),active=new Set(['starting','discovering','running','recovering','partial']);
  for(const [jobId,session] of platformCollectorSessions||[]){
    if(!session?.parentFeature7JobId||!active.has(String(session.status||''))||session._feature7RecoveryInFlight)continue;
    const parent=platformCollectorSessions.get(String(session.parentFeature7JobId||''));
    if(!parent?.feature7Collection||['completed','failed','stopped'].includes(String(parent.status||'')))continue;
    const alive=await feature7TabAlive_(session.centerTabId),heartbeat=Number(session.lastHeartbeat||session.updatedAt||session.createdAt||now),stale=now-heartbeat>FEATURE7_STALE_MS;
    // A freshly persisted queued worker is still owned by startFeature7_. Give
    // its route/prime handshake the same stale window before recovery may claim
    // it, preventing a duplicate tab during normal startup.
    if(!alive&&String(session.phase||'')==='queued'&&!stale)continue;
    if(alive&&!stale)continue;
    if(alive&&stale&&await feature7CollectorRunning_(session.centerTabId)){session.lastHeartbeat=now;session.updatedAt=now;await persistPlatformJobs_().catch(()=>{});continue;}
    session._feature7RecoveryInFlight=true;
    try{await recoverFeature7Worker_(jobId,session);}finally{session._feature7RecoveryInFlight=false;}
  }
}

function feature7Status_(jobId){
  const parent=platformCollectorSessions.get(String(jobId||''));if(!parent?.feature7Collection)return {ok:false,error:'مهمة Feature 7 غير موجودة.'};
  const raw=parent.feature7Groups||{},groups={};
  for(const w of WORKERS)groups[w.key]=normalizeGroup_(jobId,w.key,raw[w.key]||{status:'starting'});
  const vals=WORKERS.map(w=>groups[w.key]);
  const terminal=vals.every(g=>/completed|partial|failed|done/i.test(String(g.status||'')));
  const failed=vals.filter(g=>/failed/i.test(String(g.status||''))).length;
  const incomplete=vals.filter(g=>Number(g.remaining||0)>0||Number(g.unexplained||0)>0||/partial/i.test(String(g.status||''))).length;
  const ready=terminal&&failed===0&&incomplete===0&&vals.every(g=>Number(g.target||0)>0&&Number(g.completed||0)===Number(g.target||0)&&Number(g.remaining||0)===0&&/completed|done/i.test(String(g.status||'')));
  const status=!terminal?String(parent.status||'running'):(ready?'completed':(failed===3?'failed':'partial'));
  const target=vals.reduce((s,g)=>s+Number(g.target||0),0);
  const completed=vals.reduce((s,g)=>s+Number(g.completed||0),0);
  const remaining=vals.reduce((s,g)=>s+Number(g.remaining||0),0);
  const unexplained=vals.reduce((s,g)=>s+Number(g.unexplained||0),0);
  return {ok:true,jobId:String(jobId),status,groups,ready,target,completed,remaining,unexplained};
}

async function analyzeFeature7_(jobId){
  const status=feature7Status_(jobId);if(!status.ok)return status;
  if(!status.ready)return {ok:false,error:`الجلب غير مكتمل: المتبقي ${Number(status.remaining||0)}، غير المفسر ${Number(status.unexplained||0)}. لن يبدأ التحليل قبل اكتمال المصادر الثلاثة 100%.`,status};
  const staged=await mergeJobRows_(jobId);if(!staged.size)return {ok:false,error:'لم يصل Snapshot صالح للتحليل.'};
  const sheet=await readSheetRows_(),existing=new Map();
  for(const row of sheet.rows){const n=clean(row['رقم الرخصة']??row['رقم الترخيص']);if(n)existing.set(n,row);}
  const rows=[];
  for(const row of staged.values()){
    const x=await enrichRow_(row);if(!x)continue;
    const old=existing.get(x.licenseNumber)||null;
    const oldClosure=closureOf(old||{}),oldLicense=licenseStatusOf(old||{});
    const changed=Boolean(old&&(norm(oldClosure)!==norm(x.closureStatus)||norm(oldLicense)!==norm(x.licenseStatus)));
    rows.push({...x,existing:!!old,isNew:!old,statusChanged:changed,underProcedure:isUnder(x.closureStatus),finalProcessed:isFinal(x.closureStatus)||isFinal(x.licenseStatus),oldClosureStatus:oldClosure,oldLicenseStatus:oldLicense});
  }
  const groupValues=Object.values(status.groups||{});
  const sourceUnique=groupValues.reduce((s,g)=>s+Number(g.unique||0),0);
  const summary={
    sourceTarget:Number(status.target||0),
    sourceCompleted:Number(status.completed||0),
    uniqueSnapshot:rows.length,
    total:rows.length,
    existing:rows.filter(x=>x.existing).length,
    newCount:rows.filter(x=>x.isNew).length,
    dependent:rows.filter(x=>x.dependency==='تابع').length,
    nonDependent:rows.filter(x=>x.dependency==='غير تابع').length,
    unclassified:rows.filter(x=>!x.dependency).length,
    recordsWithCoordinates:rows.filter(x=>x.coordinateValid).length,
    recordsAnalyzed:rows.filter(x=>x.classificationAnalyzed).length,
    classificationErrors:rows.filter(x=>x.classificationError).length,
    duplicateCollapsed:Math.max(sourceUnique-rows.length,0),
    statusChanged:rows.filter(x=>x.statusChanged).length,
    underProcedure:rows.filter(x=>x.underProcedure).length,
    finalProcessed:rows.filter(x=>x.finalProcessed).length,
    remaining:Number(status.remaining||0),
    unexplained:Number(status.unexplained||0)
  };
  analyses.set(String(jobId),{jobId:String(jobId),rows,summary,createdAt:Date.now(),sheetCount:existing.size});
  return {ok:true,jobId:String(jobId),summary,preview:rows.slice(0,100).map(x=>({licenseNumber:x.licenseNumber,dependency:x.dependency,department:x.department,closureStatus:x.closureStatus,licenseStatus:x.licenseStatus,existing:x.existing,statusChanged:x.statusChanged,underProcedure:x.underProcedure}))};
}

async function approveFeature7_(jobId){
  const current=feature7Status_(jobId);
  if(!current.ok||!current.ready||Number(current.target||0)<=0||Number(current.completed||0)!==Number(current.target||0)||Number(current.remaining||0)!==0)return {ok:false,error:'لا يمكن الاعتماد أو الكتابة إلى Google قبل اكتمال Snapshot النهائي للمصادر الثلاثة.',status:current};
  let a=analyses.get(String(jobId||''));if(!a){const rebuilt=await analyzeFeature7_(jobId);if(!rebuilt?.ok)return {ok:false,error:rebuilt?.error||'تعذر استعادة Snapshot التحليل بعد إعادة تشغيل عامل الخلفية.'};a=analyses.get(String(jobId||''));}if(!a)return {ok:false,error:'نفّذ التحليل قبل الاعتماد.'};
  if(Number(a.summary?.remaining||0)>0||Number(a.summary?.unexplained||0)>0)return {ok:false,error:'لا يمكن الاعتماد قبل وصول المتبقي وغير المفسر إلى صفر.',summary:a.summary};
  if(Number(a.summary?.unclassified||0)>0)return {ok:false,error:`لا يمكن الاعتماد: توجد ${Number(a.summary.unclassified)} رخصة بدون تبعية محسومة.`,summary:a.summary};
  // Preserve previously-affiliated rows even if a later classification is no longer
  // "تابع"; new rows enter the affiliated sheet only when the current analysis is تابع.
  const candidates=a.rows.filter(x=>x.existing||x.dependency==='تابع');
  let success=0,failed=0;const errors=[];
  for(let i=0;i<candidates.length;i+=150){
    const chunk=candidates.slice(i,i+150);
    const records=chunk.map(x=>({action:'upsert',sheetName:SHEET,licenseNumber:x.licenseNumber,fields:{...x.details,'رقم الرخصة':x.licenseNumber,'التبعية':x.dependency||x.details['التبعية']||'','الادارة':x.department||x.details['الادارة']||'','حالة طلب الإغلاق':x.closureStatus||'','حالة الرخصة':x.licenseStatus||'','آخر تحديث من المركز':new Date().toISOString()}}));
    try{
      const r=await googleSheetPost({action:'upsertBatch',sheetName:SHEET,records},{timeoutMs:45000});
      success+=Number(r?.success??records.length);failed+=Number(r?.failed??0);
      if(Array.isArray(r?.results))errors.push(...r.results.filter(x=>x&&!x.ok).slice(0,20));
    }catch(e){failed+=records.length;errors.push({error:String(e?.message||e),offset:i});}
  }
  const approved=failed===0;
  if(approved)a.approvedAt=Date.now();
  return {ok:approved,jobId:String(jobId),total:candidates.length,success,failed,errors:errors.slice(0,20),summary:a.summary};
}

function referralCandidates_(jobId){
  const a=analyses.get(String(jobId||''));if(!a)return {ok:false,error:'نفّذ التحليل أولاً.',licenseNumbers:[]};
  if(!a.approvedAt)return {ok:false,error:'اعتمد المزامنة أولاً قبل تجهيز الإحالات.',licenseNumbers:[]};
  const ids=a.rows.filter(x=>x.dependency==='تابع'&&x.underProcedure).map(x=>x.licenseNumber);
  return {ok:true,jobId:String(jobId),licenseNumbers:[...new Set(ids)],count:new Set(ids).size};
}

// Feature 7 must not auto-write to Google during collection. IndexedDB remains
// the local snapshot; Google is written only by FEATURE7_APPROVE.
if(typeof queueDirectAutoSync==='function'&&!root.__RASID_FEATURE7_AUTOSYNC_GUARD__){
  root.__RASID_FEATURE7_AUTOSYNC_GUARD__=true;
  const previousQueue=queueDirectAutoSync;
  queueDirectAutoSync=function(numbers){
    for(const n of [...new Set((numbers||[]).map(clean).filter(Boolean))]){
      Promise.resolve().then(async()=>{
        const rec=await getLicenseRecordForSync(n);
        if(isFeature7Job(rec?.license?._collectorJobId))return;
        previousQueue([n]);
      }).catch(()=>{});
    }
  };
}

if(typeof platformCollectorSend==='function'&&!root.__RASID_FEATURE7_SEND_WRAPPED__){
  root.__RASID_FEATURE7_SEND_WRAPPED__=true;
  const previousSend=platformCollectorSend;
  platformCollectorSend=async function(jobId,event){
    const id=String(jobId||''),session=platformCollectorSessions.get(id),parentId=String(session?.parentFeature7JobId||'');
    if(parentId&&session){session.lastHeartbeat=Date.now();session.updatedAt=Date.now();}
    const result=await previousSend(id,event);
    if(!parentId)return result;
    const parent=platformCollectorSessions.get(parentId);if(!parent)return result;
    const key=String(session?.feature7WorkerKey||''),g=parent.feature7Groups?.[key]||{},ev=event||{};
    const total=Math.max(Number(g.total||0),Number(ev.targetCount??ev.total??0));
    const completed=Math.max(Number(g.completed||0),Number(ev.processedRecords??ev.processedCount??ev.completed??ev.listedCount??0));
    const found=Math.max(Number(g.found||0),Number(ev.foundCount??ev.found??0));
    const terminal=['worker-source-done','done','partial-complete','error','stopped'].includes(String(ev.type||''));
    let status=terminal?(ev.type==='done'||(ev.type==='worker-source-done'&&!ev.partial)?'completed':(ev.type==='error'?'failed':'partial')):'running';
    const next=normalizeGroup_(parentId,key,{...g,total,target:total,completed,found,status,lastUpdate:Date.now(),error:ev.error||g.error||''});
    if(terminal&&next.remaining>0&&next.status==='completed')next.status='partial';
    parent.feature7Groups=parent.feature7Groups||{};parent.feature7Groups[key]=next;
    const values=WORKERS.map(w=>normalizeGroup_(parentId,w.key,parent.feature7Groups[w.key]||{}));
    if(values.every(x=>/completed|partial|failed/i.test(String(x.status||'')))){
      parent.status=values.every(x=>x.status==='completed'&&Number(x.remaining||0)===0&&Number(x.unexplained||0)===0)?'completed':'partial';
    }
    await patchPlatformJob_(parentId,{feature7Groups:parent.feature7Groups,status:parent.status});
    if(Number.isInteger(Number(parent.platformTabId)))try{await chrome.tabs.sendMessage(Number(parent.platformTabId),{type:'PLATFORM_FEATURE7_EVENT',jobId:parentId,event:{type:'feature7-progress',groups:parent.feature7Groups,status:parent.status}});}catch{}
    return result;
  };
}

try{chrome.runtime.onMessage.addListener((msg,sender,sendResponse)=>{
  if(!msg||!String(msg.type||'').startsWith('FEATURE7_'))return;
  (async()=>{
    try{
      if(msg.type==='FEATURE7_COLLECTOR_START')sendResponse(await startFeature7_(sender,msg));
      else if(msg.type==='FEATURE7_COLLECTOR_STATUS')sendResponse(feature7Status_(msg.jobId));
      else if(msg.type==='FEATURE7_ANALYZE')sendResponse(await analyzeFeature7_(msg.jobId));
      else if(msg.type==='FEATURE7_APPROVE')sendResponse(await approveFeature7_(msg.jobId));
      else if(msg.type==='FEATURE7_REFERRAL_CANDIDATES')sendResponse(referralCandidates_(msg.jobId));
      else sendResponse({ok:false,error:'أمر Feature 7 غير معروف.'});
    }catch(e){sendResponse({ok:false,error:String(e?.message||e)});}
  })();
  return true;
});}catch{}

try{
  chrome.alarms.create(FEATURE7_RECOVERY_ALARM,{periodInMinutes:0.5}).catch?.(()=>{});
  chrome.alarms.onAlarm.addListener(alarm=>{if(alarm?.name===FEATURE7_RECOVERY_ALARM)maintainFeature7Recovery_().catch(()=>{});});
  setTimeout(()=>maintainFeature7Recovery_().catch(()=>{}),0);
}catch{}

root.RasidFeature7Sync={startFeature7_,feature7Status_,analyzeFeature7_,approveFeature7_,referralCandidates_,mergeJobRows_,coordinatesOf_,recoverFeature7Worker_,maintainFeature7Recovery_,feature7CollectorRunning_,FEATURE7_RECOVERY_ALARM,FEATURE7_STALE_MS};
})(typeof globalThis!=='undefined'?globalThis:this);
