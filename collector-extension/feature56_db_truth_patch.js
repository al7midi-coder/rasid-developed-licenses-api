(function(root){
'use strict';
if(root.__RASID_FEATURE56_DB_TRUTH_V2632__)return;
root.__RASID_FEATURE56_DB_TRUTH_V2632__=true;

const F5_SOURCES=new Set(['v2-permits-owner','v2-permits-coordinator','v1-permits']);
const SPECIAL_BLOCKING_OWNERS=['محمد صالح القرعاوي','مشعل محمد العبدالعزيز','سطام سلمان المطيري'];
const clean=v=>String(v??'').replace(/~.*$/,'').replace(/\.0$/,'').trim(); // 0.26.77: strip emergency per-row progress suffix (licence~rowId)
const norm=v=>String(v??'').replace(/[\u064B-\u065F\u0670]/g,'').replace(/ـ/g,'').replace(/[أإآ]/g,'ا').replace(/ة/g,'ه').replace(/ى/g,'ي').replace(/\s+/g,' ').trim();
const depValue=v=>{const n=norm(v);if(n==='تابع'||/^(related|dependent)$/i.test(n))return 'تابع';if(n==='غير تابع'||n==='غيرتابع'||/^(independent|not related)$/i.test(n))return 'غير تابع';return '';};
const numberOf=x=>clean(x?.licenseNumber??x?.details?.['رقم الرخصة']??x?.['رقم الرخصة']);
const sourceOf=(session,event)=>String(event?.source?.id||session?.sourceId||session?.source||'');
const f5Key=s=>s.includes('coordinator')?'coordinator':s.includes('owner')?'owner':s.includes('v1-permits')?'legacy':'';
const masterBaselines=new Map(),emergencyBaselines=new Map(),truths=new Map();
// The immutable per-page ledger is the durable checkpoint.  Persisting the
// complete compact job snapshot once for every rows/details relay (hundreds
// per second under a fast source) overwhelms chrome.storage and starves the
// service worker.  Coalesce only the display snapshot; never coalesce the
// page ledger acknowledgement.
const feature5SnapshotTimers=new Map();
function queueFeature5SnapshotPersist(parentId,immediate=false){
  const id=String(parentId||'');
  if(!id)return Promise.resolve();
  const existing=feature5SnapshotTimers.get(id);
  if(immediate){
    if(existing){clearTimeout(existing);feature5SnapshotTimers.delete(id);}
    return persistPlatformJobs_().catch(()=>{});
  }
  if(existing)return Promise.resolve();
  const timer=setTimeout(()=>{
    feature5SnapshotTimers.delete(id);
    persistPlatformJobs_().catch(()=>{});
  },400);
  feature5SnapshotTimers.set(id,timer);
  return Promise.resolve();
}
const CLASSIFICATION_CONCURRENCY=8;
let classificationActive=0;
const classificationWaiters=[];
async function withClassificationSlot(fn){
  if(classificationActive>=CLASSIFICATION_CONCURRENCY)await new Promise(resolve=>classificationWaiters.push(resolve));
  classificationActive++;
  try{return await fn();}
  finally{classificationActive--;classificationWaiters.shift()?.();}
}
function sourceProgress(authoritativeTarget,processedCount){
  const target=Math.max(0,Number(authoritativeTarget||0));
  const processedRecords=Math.min(target||Math.max(0,Number(processedCount||0)),Math.max(0,Number(processedCount||0)));
  const remaining=Math.max(0,target-processedRecords);
  return {authoritativeTarget:target,processedRecords,remaining,completed:target>0&&remaining===0};
}

function setOf(ids){return new Set((ids||[]).map(clean).filter(Boolean));}
function truthFor(jobId,baseline){
  const id=String(jobId||'');let t=truths.get(id);
  if(!t){t={seen:new Set(),existing:new Set(),newIds:new Set(),fetched:new Set(),saved:new Set(),dependent:new Set(),preview:new Map(),baseline:baseline||new Set(),target:0,listComplete:false};truths.set(id,t);}
  if(baseline&&baseline.size&&!t.baseline.size)t.baseline=baseline;
  return t;
}
// `truths` is intentionally in-memory because it contains only streaming
// bookkeeping, whereas the checkpoint ledger is durable.  After an MV3
// service-worker restart, seed that transient view from the durable child
// session before accepting the next checkpoint.  Without this hydration a
// resumed worker could publish an empty Set and regress 2,662/2,662 to 0/2,662.
function hydrateTruthFromSession(t,session){
  if(!t||!session)return t;
  const ids=[...(session.processedUniqueIds||[]),...(session._checkpointProcessedIds instanceof Set?[...session._checkpointProcessedIds]:[])];
  for(const raw of ids){const id=clean(raw);if(!id)continue;t.seen.add(id);if(baselineHas(t.baseline,id))t.existing.add(id);else t.newIds.add(id);}
  const target=Math.max(0,Number(session.authoritativeTarget||0));
  if(target)t.target=Math.max(t.target,target);
  return t;
}
const baselineHas=(set,id)=>set?.has?.(clean(id));
const isFeature5Job=jobId=>/^FULL-/i.test(String(jobId||''));
const isFeature6Job=jobId=>/^EMERGENCY-/i.test(String(jobId||''));

function acceptedStatus(v){const n=norm(v).replace(/[.،,:؛-]+$/g,'');return n==='مقبول'||n==='مقبول تلقائيا'||n==='تم القبول تلقائيا';}
function closedInitialStatus(v){return /مغلق\s*اولي/u.test(norm(v));}
function traceInitialClosure(d){
  for(const x of [d?.['تاريخ الإغلاق الأولي'],d?.initialClosureDate,d?.permitInitialClosureDate,d?.firstClosureDate,d?.closureDate])if(clean(x))return clean(x);
  try{const trace=JSON.parse(String(d?.['RAW API Trace JSON']||'[]'));if(Array.isArray(trace)){const hit=trace.find(x=>/(initial|first).*(clos)|تاريخ.*اغلاق.*اولي/i.test(String(x?.path||x?.field||''))&&clean(x?.value));if(hit)return clean(hit.value);}}catch{}
  return '';
}
function normalizeClosure(details,sourceId){
  if(!details||typeof details!=='object'||!F5_SOURCES.has(String(sourceId||'')))return details;
  const req=clean(details['حالة طلب الإغلاق']||details['حالة طلب الاغلاق']||details.closureRequestStatus||details.requestStatus);
  const license=clean(details['حالة الرخصة']||details['حالة الترخيص']||details.permitStatus);
  if(acceptedStatus(req))details['حالة الرخصة']='مغلقة أولياً';
  if(acceptedStatus(req)||closedInitialStatus(license)){
    const date=traceInitialClosure(details);if(date)details['تاريخ الإغلاق الأولي']=date;
  }
  return details;
}

async function classify(details){
  if(!details||typeof details!=='object')return '';
  const current=depValue(details['التبعية']||details.dependency||details.isRelated);if(current)return current;
  const blocking=norm([details['اسم صاحب الحظر'],details['الجهات الحاضرة'],details.blockingOwner,details.ownerPartner].filter(Boolean).join('، '));
  if(SPECIAL_BLOCKING_OWNERS.some(name=>blocking.includes(norm(name)))){
    details['التبعية']='تابع';details['سبب التصنيف']=details['سبب التصنيف']||'تطابق اسم صاحب الحظر المعتمد';return 'تابع';
  }
  try{
    const coord=coordinateOf(details);
    if(coord&&typeof nearestScopeDistance_==='function'){
      const near=await nearestScopeDistance_(coord),distance=Number(near?.distanceM??near?.actualDistanceM);
      if(Number.isFinite(distance)){
        const dep=distance<=50?'تابع':'غير تابع';details['التبعية']=dep;
        details['سبب التصنيف']=details['سبب التصنيف']||`${dep==='تابع'?'داخل':'خارج'} نطاق الإدارة — ${Math.round(distance*10)/10}م`;return dep;
      }
    }
  }catch{}
  return '';
}

function coordinateOf(details){
  if(!details||typeof details!=='object')return null;
  try{const parsed=typeof parseLicenseCoordinate_==='function'?parseLicenseCoordinate_(details['إحداثيات الموقع']):null;if(parsed)return parsed;}catch{}
  // Streaming permit details commonly carry the pair only in the canonical
  // Arabic field. Do not make preview classification depend on another module's
  // optional parser being present in the service-worker scope.
  const coordinateText=clean(details['إحداثيات الموقع']??details.coordinates??details.coordinate);
  if(coordinateText){
    const values=(coordinateText.match(/-?\d+(?:\.\d+)?/g)||[]).map(Number).filter(Number.isFinite);
    if(values.length>=2){let [lat,lon]=values;if(lat>=40&&lat<=55&&lon>=20&&lon<=30)[lat,lon]=[lon,lat];if(lat>=20&&lat<=30&&lon>=40&&lon<=55)return {lat,lon};}
  }
  const number=(...keys)=>{for(const key of keys){const n=Number(details[key]);if(Number.isFinite(n))return n;}return NaN;};
  let lat=number('latitude','lat','yCoordinate','y_coordinate','y'),lon=number('longitude','lon','lng','xCoordinate','x_coordinate','x');
  if(Number.isFinite(lat)&&Number.isFinite(lon)){
    if(lat>=40&&lat<=55&&lon>=20&&lon<=30)[lat,lon]=[lon,lat];
    if(lat>=20&&lat<=30&&lon>=40&&lon<=55)return {lat,lon};
  }
  return null;
}

async function classifySpatial(details){
  const coord=coordinateOf(details);
  if(!coord)return {coordinateValid:false,analyzed:false,dependency:'',error:''};
  try{
    if(typeof nearestScopeDistance_!=='function')throw new Error('SPATIAL_ANALYZER_UNAVAILABLE');
    const near=await nearestScopeDistance_(coord),actual=Number(near?.actualDistanceM??near?.distanceM),threshold=Number(near?.configuredThresholdM||50);
    const dependent=!near?.outsideAdminScope&&Number.isFinite(actual)&&actual<=threshold;
    return {coordinateValid:true,analyzed:true,dependency:dependent?'تابع':'غير تابع',distanceMeters:actual,sensitivityMeters:threshold,nearestPath:String(near?.roadName||''),error:''};
  }catch(error){return {coordinateValid:true,analyzed:false,dependency:'',error:String(error?.message||error)};}
}

async function classifyStreamingItems(t,items){
  const list=Array.isArray(items)?items:[];let cursor=0;
  const worker=async()=>{while(cursor<list.length){const item=list[cursor++],n=numberOf(item);if(!n)continue;
    const details=item?.details&&typeof item.details==='object'?item.details:item;
    const result=await withClassificationSlot(()=>classifySpatial(details));
    if(result.analyzed){
      details['التبعية']=result.dependency;
      details['سبب التصنيف']=`${result.dependency==='تابع'?'داخل':'خارج'} نطاق الإدارة${result.nearestPath?` — ${result.nearestPath}`:''} — ${Math.round(result.distanceMeters*10)/10}م (حساسية ${result.sensitivityMeters}م)`;
      details['المسافة عن المسار - متر']=Math.round(result.distanceMeters*100)/100;
      t.preview.set(n,result);
    }else if(!t.preview.has(n)){
      const known=depValue(details?.['التبعية']||details?.dependency||details?.isRelated);
      t.preview.set(n,known?{...result,dependency:known}:result);
    }
  }};
  await Promise.all(Array.from({length:Math.min(CLASSIFICATION_CONCURRENCY,list.length)},worker));
  t.dependent.clear();for(const [n,result] of t.preview)if(result?.dependency==='تابع')t.dependent.add(n);
  return [...t.preview.values()];
}
async function updateFeature5Preview(parentId,session,t){
  const key=String(session?.fullGroupKey||session?.fullWorkerKey||f5Key(session?.sourceId||''));if(!key)return;
  const parent=platformCollectorSessions.get(String(parentId||''));if(!parent)return;
  const values=[...t.preview.values()],old=parent.fullGroups?.[key]||{};
  parent.fullGroups=parent.fullGroups||{};
  const errors=values.filter(x=>x.error),recordsWithCoordinates=values.filter(x=>x.coordinateValid).length,recordsAnalyzed=values.filter(x=>x.analyzed).length;
  parent.fullGroups[key]={...old,recordsWithCoordinates,recordsAnalyzed,coordinatesMissing:Math.max(0,values.length-recordsWithCoordinates),dependent:values.filter(x=>x.dependency==='تابع').length,nonDependent:values.filter(x=>x.dependency==='غير تابع').length,classificationErrors:errors.length,classificationErrorSamples:[...new Set(errors.map(x=>String(x.error||'')).filter(Boolean))].slice(0,10),classificationAnalyzerAvailable:typeof nearestScopeDistance_==='function',classificationFinal:false,classificationPhase:'streaming-classification',updatedAt:Date.now()};
  await queueFeature5SnapshotPersist(parentId,false);
}

const mergeSnapshotRow=(base,row)=>typeof mergeCollectorRecord_==='function'?mergeCollectorRecord_(base,row):{...(base||{}),...(row||{}),detailsSummary:{...(base?.detailsSummary||{}),...(row?.detailsSummary||{})}};
async function snapshotForChild(childId,session,allByNumber){
  const rows=new Map();
  for(const stage of [1,2]){const cache=session?._stageCache?.[stage];if(cache instanceof Map)for(const [n,row] of cache){const id=clean(n);if(id)rows.set(id,mergeSnapshotRow(rows.get(id),row));}}
  const ids=new Set([...(session?.processedUniqueIds||[])].map(clean).filter(Boolean));
  for(const id of ids){const row=allByNumber.get(id);if(row)rows.set(id,mergeSnapshotRow(rows.get(id),row));}
  // Fallback for uninterrupted runs that have not emitted the durable ID union yet.
  for(const [id,row] of allByNumber)if(String(row?._collectorJobId||'')===String(childId))rows.set(id,mergeSnapshotRow(rows.get(id),row));
  return rows;
}
async function metricsForSnapshot(rows){
  const values=[];
  for(const [licenseNumber,row] of rows){const details={...(row||{}),...(row?.detailsSummary||{}),'رقم الرخصة':licenseNumber};values.push(await classifySpatial(details));}
  const errors=values.filter(x=>x.error),recordsWithCoordinates=values.filter(x=>x.coordinateValid).length;
  return {snapshotRecords:rows.size,recordsWithCoordinates,coordinatesMissing:Math.max(0,rows.size-recordsWithCoordinates),recordsAnalyzed:values.filter(x=>x.analyzed).length,dependent:values.filter(x=>x.dependency==='تابع').length,nonDependent:values.filter(x=>x.dependency==='غير تابع').length,classificationErrors:errors.length,classificationErrorSamples:[...new Set(errors.map(x=>String(x.error||'')).filter(Boolean))].slice(0,10),classificationAnalyzerAvailable:typeof nearestScopeDistance_==='function',classificationFinal:true,classificationPhase:'final-exact-snapshot'};
}
async function analyzeCompletedJob(tag){
  const raw=String(tag||''),emergency=raw.startsWith('emergency:'),jobId=emergency?raw.slice('emergency:'.length):raw;
  const session=platformCollectorSessions.get(jobId);if(!session)return {ok:false,error:'CLASSIFICATION_JOB_NOT_FOUND'};
  const licenses=await allLicenses(),allByNumber=new Map(licenses.map(row=>[clean(row?.licenseNumber),row]).filter(([n])=>n));
  if(emergency){
    const e=session.emergency||{};if(!(Number(e.total||0)>0&&Number(e.completed||0)===Number(e.total||0)&&Number(e.remaining||0)===0&&String(e.status||'')==='completed'))return {ok:false,error:'FETCH_NOT_COMPLETE'};
    const metrics=await metricsForSnapshot(await snapshotForChild(jobId,session,allByNumber));session.emergency={...e,...metrics};session.phase='classification-completed';session.classificationCompletedAt=Date.now();await persistPlatformJobs_();return {ok:true,jobId,emergency:true,metrics};
  }
  const keys=['owner','coordinator','legacy'],groups=session.fullGroups||{};
  if(!keys.every(key=>{const g=groups[key]||{};return Number(g.total||0)>0&&Number(g.completed||0)===Number(g.total||0)&&Number(g.remaining||0)===0&&String(g.status||'')==='completed';}))return {ok:false,error:'FETCH_NOT_COMPLETE'};
  const result={};
  for(const key of keys){const childId=`${jobId}:${key}`,child=platformCollectorSessions.get(childId)||{},metrics=await metricsForSnapshot(await snapshotForChild(childId,child,allByNumber));session.fullGroups[key]={...(session.fullGroups[key]||{}),...metrics};result[key]=metrics;}
  session.status='completed';session.phase='classification-completed';session.classificationCompletedAt=Date.now();await persistPlatformJobs_();return {ok:true,jobId,groups:result};
}

// Routing is changed only for rows produced by Feature 5/6 jobs.
if(typeof targetSheetsForLicense==='function'&&!root.__RASID_F56_TARGET_ROUTING_WRAPPED__){
  root.__RASID_F56_TARGET_ROUTING_WRAPPED__=true;
  const originalTargetSheets=targetSheetsForLicense;
  targetSheetsForLicense=function(license){
    const jobId=String(license?._collectorJobId||'');
    if(!isFeature5Job(jobId)&&!isFeature6Job(jobId))return originalTargetSheets(license);
    const dep=depValue(license?.detailsSummary?.['التبعية']||license?.dependency||license?.isRelated);
    const targets=isFeature6Job(jobId)?[GOOGLE_SHEET_EMERGENCY]:[GOOGLE_SHEET_MASTER];
    if(dep==='تابع')targets.push(GOOGLE_SHEET_AFFILIATED);
    return [...new Set(targets)];
  };
}

async function pushCorrectedFull(parentId,session,t){
  const parent=platformCollectorSessions.get(String(parentId||''));if(!parent)return;
  const sourceId=String(session?.sourceId||''),key=String(session?.fullGroupKey||session?.fullWorkerKey||f5Key(sourceId));if(!key)return;
  const old=parent.fullGroups?.[key]||{},durableProcessed=Math.max(0,Number(session?.processedRecords||0),session?._checkpointProcessedIds instanceof Set?session._checkpointProcessedIds.size:0),target=Math.max(Number(old.total||0),Number(t.target||0),Number(session?.authoritativeTarget||0),t.seen.size),existing=t.existing.size;
  // While the source list is still being enumerated, do not invent "new" from
  // target minus a partial existing count. Once listing is complete it is exact.
  const initialNew=t.listComplete&&target?Math.max(0,target-existing):t.newIds.size;
  // `rows` can be delta-filtered against the Google baseline, but processing
  // semantics are source-wide: Existing + New both count once.  The durable
  // checkpoint ledger is the only authoritative source for that union.
  const progress=sourceProgress(target,Math.max(durableProcessed,t.seen.size)),processedRecords=progress.processedRecords,remaining=progress.remaining;
  parent.fullGroups=parent.fullGroups||{};
  // Streaming classification is real work performed on rows already fetched.
  // Do not hide that count until the list closes: classificationFinal tells the
  // UI whether it is still preliminary, while dependent remains evidence-based.
  parent.fullGroups[key]={...old,total:target,completed:processedRecords,processedRecords,found:t.seen.size,newCount:initialNew,remaining,dependent:t.dependent.size,status:t.listComplete&&remaining===0?'completed':(remaining>0?'running':String(old.status||'running')),updatedAt:Date.now(),counterSource:'source-unique-processed'};
  const groups=['owner','coordinator','legacy'].map(k=>parent.fullGroups?.[k]||{});
  const allComplete=groups.every(g=>Number(g.total||0)>0&&Number(g.completed||0)===Number(g.total||0)&&Number(g.remaining||0)===0&&String(g.status||'')==='completed');
  await queueFeature5SnapshotPersist(parentId,allComplete);
  if(allComplete){
    parent.status='affiliating';parent.phase='classification';parent.fetchCompletedAt=parent.fetchCompletedAt||Date.now();
    await persistPlatformJobs_().catch(()=>{});
    setTimeout(()=>root.RasidFeature5FullCollectorPatch?.runAutomaticAffiliation?.(String(parentId)),100);
  }
  if(Number.isInteger(Number(parent.platformTabId))){
    try{await chrome.tabs.sendMessage(Number(parent.platformTabId),{type:'PLATFORM_BULK_COLLECTOR_EVENT',jobId:String(parentId),event:{type:'full-group-progress',phase:'fetch-truth',source:{id:sourceId},fullGroupKey:key,targetCount:target,total:target,completed:processedRecords,processedCount:processedRecords,processedRecords,foundCount:t.seen.size,newCount:initialNew,remainingCount:remaining,dependentCount:t.dependent.size,counterSource:'source-unique-processed'}});}catch{}
  }
}

async function pushCorrectedEmergency(jobId,t){
  const session=platformCollectorSessions.get(String(jobId||''));if(!session)return;
  const old=session.emergency||{};
  // 0.26.78: emergency list rows are unblocking REQUESTS (several per licence). The durable
  // checkpoint ledger counts source rows (licence~rowId); t.seen counts unique licences.
  // Progress/terminal state must follow the ledger, otherwise unique(15,896) < rows(18,520) never completes.
  const durableRows=Math.max(0,Number(session.processedRecords||0),session._checkpointProcessedIds instanceof Set?session._checkpointProcessedIds.size:0);
  const target=Math.max(Number(old.total||0),Number(t.target||0),Number(session.authoritativeTarget||0),t.seen.size);
  const progress=sourceProgress(target,Math.max(t.seen.size,durableRows)),processedRecords=progress.processedRecords,remaining=progress.remaining;
  session.uniqueLicences=t.seen.size;
  const baselineCount=Math.min(target||Infinity,t.baseline.size),initialNew=Math.max(0,target-baselineCount);
  session.emergency={...old,total:target,completed:processedRecords,processedRecords,newCount:initialNew,remaining,dependent:t.dependent.size,status:t.listComplete&&remaining===0?'completed':(remaining>0?'running':String(old.status||'running')),updatedAt:Date.now(),counterSource:'source-unique-processed'};
  await persistPlatformJobs_().catch(()=>{});
  if(session.emergency.status==='completed')setTimeout(()=>root.RasidFeature5FullCollectorPatch?.runAutomaticAffiliation?.(`emergency:${jobId}`),100);
}

// Outer wrapper sees the complete source rows before Feature 5 filters Google-existing IDs.
if(typeof platformCollectorSend==='function'&&!root.__RASID_F56_PLATFORM_SEND_WRAPPED__){
  root.__RASID_F56_PLATFORM_SEND_WRAPPED__=true;
  const previousSend=platformCollectorSend;
  platformCollectorSend=async function(jobId,event){
    const id=String(jobId||''),session=platformCollectorSessions.get(id),ev=event||{},src=sourceOf(session,ev);
    const isF5=Boolean(session?.parentFullJobId&&F5_SOURCES.has(src));
    const isF6=Boolean(session?.emergencyCollection||src==='emergency-unblocking')&&isFeature6Job(id);
    let t=null,parentId='';
    if(isF5){parentId=String(session.parentFullJobId||'');t=hydrateTruthFromSession(truthFor(id,masterBaselines.get(parentId)||setOf(root.__RASID_FEATURE5_BASELINE_LAST__?.ids||[])),session);}
    else if(isF6)t=truthFor(id,emergencyBaselines.get(id)||setOf(root.__RASID_FEATURE6_BASELINE_LAST__?.ids||[]));

    if(t&&ev.type==='rows'&&Array.isArray(ev.rows))for(const row of ev.rows){const n=numberOf(row);if(!n)continue;t.seen.add(n);if(baselineHas(t.baseline,n))t.existing.add(n);else t.newIds.add(n);}
    if(t&&ev.type==='source-checkpoint'&&Array.isArray(ev.processedUniqueIds))for(const raw of ev.processedUniqueIds){const n=clean(raw);if(!n)continue;t.seen.add(n);if(baselineHas(t.baseline,n))t.existing.add(n);else t.newIds.add(n);}
    if(t&&ev.type==='details'&&Array.isArray(ev.items)){
      for(const item of ev.items){const n=numberOf(item);if(!n)continue;item.details=normalizeClosure(item.details||{},src);if(!baselineHas(t.baseline,n))t.fetched.add(n);}
    }
    const eventTarget=Number(ev.targetCount??ev.total??0);if(t&&Number.isFinite(eventTarget)&&eventTarget>0)t.target=Math.max(t.target,eventTarget);
    // 0.26.78b: F6 rows are unblocking requests (several per licence) -> list completeness follows the durable row ledger, not unique licences.
    const rowsDone=isF6?Math.max(0,Number(session?.processedRecords||0),session?._checkpointProcessedIds instanceof Set?session._checkpointProcessedIds.size:0):0;
    const seenForComplete=t?Math.max(t.seen.size,rowsDone):0;
    if(t&&String(ev.phase||'')==='source-list-complete')t.listComplete=t.target>0&&seenForComplete>=t.target;
    if(t&&['worker-source-done','done'].includes(String(ev.type||'')))t.listComplete=t.target>0&&seenForComplete>=t.target;

    const previewItems=(isF5||isF6)?(ev.type==='details'&&Array.isArray(ev.items)?ev.items:(ev.type==='rows'&&Array.isArray(ev.rows)?ev.rows:[])):[];
    if(t&&previewItems.length)await classifyStreamingItems(t,previewItems);
    const result=await previousSend(id,ev);
    // A durable checkpoint is the authoritative moment at which a page becomes
    // processed.  Returning here used to leave the parent card with the older
    // optimistic counter emitted before the checkpoint (for example 1,998
    // displayed while 2,098 unique IDs had actually been persisted).
    // Reconcile the parent immediately after each checkpoint.  A heartbeat has
    // no new IDs, so it intentionally does not rewrite counters.
    if(isF5&&t&&ev.type==='source-checkpoint')await pushCorrectedFull(parentId,session,t);
    if(isF6&&t&&ev.type==='source-checkpoint')await pushCorrectedEmergency(id,t);
    if(ev.type==='source-checkpoint'||ev.type==='source-request-heartbeat')return result;
    if(isF5&&t)await pushCorrectedFull(parentId,session,t);
    // Surface the same classifications that were attached before persistence.
    if(isF5&&t&&previewItems.length)await updateFeature5Preview(parentId,session,t);
    if(isF6&&t)await pushCorrectedEmergency(id,t);
    return result;
  };
}

// Feature 5 uses the Google master baseline already read by its start routine.
if(typeof startFullLicenseCollector_==='function'&&!root.__RASID_F56_FULL_START_WRAPPED__){
  root.__RASID_F56_FULL_START_WRAPPED__=true;
  const originalStartFull=startFullLicenseCollector_;
  startFullLicenseCollector_=async function(sender,msg={}){
    // The coordinator worker must open its own coordinator route, not the owner route.
    try{const w=root.RasidFeature5FullCollectorPatch?.WORKERS?.find(x=>x.key==='coordinator');if(w)w.url='https://es.ripc.gov.sa/ripc-main/#/permits-v2/main/permits-requests';}catch{}
    const result=await originalStartFull(sender,msg);
    if(result?.jobId){const baseline=setOf(root.__RASID_FEATURE5_BASELINE_LAST__?.ids||[]);masterBaselines.set(String(result.jobId),baseline);for(const key of ['owner','coordinator','legacy'])truthFor(`${result.jobId}:${key}`,baseline);}
    return result;
  };
}

// Feature 6: target from permitType=1 API, completed from "التراخيص الطارئة",
// and the direct collector receives those IDs so it fetches details for new IDs only.
if(typeof startEmergencyCollector_==='function'&&!root.__RASID_F56_EMERGENCY_START_REPLACED__){
  root.__RASID_F56_EMERGENCY_START_REPLACED__=true;
  startEmergencyCollector_=async function(){
    const jobId=`EMERGENCY-${Date.now()}`;let baseline;
    try{baseline=await readGoogleEmergencyLicenseBaseline_();}catch(e){return {ok:false,error:`تعذر قراءة شيت التراخيص الطارئة قبل بدء ميزة 6: ${String(e?.message||e)}`};}
    if(!baseline?.ok)return {ok:false,error:`تعذر قراءة شيت التراخيص الطارئة قبل بدء ميزة 6: ${baseline?.error||'خطأ غير محدد'}`};
    const ids=setOf(baseline.ids);emergencyBaselines.set(jobId,ids);truthFor(jobId,ids);
    const api=root.RasidFeature6ApiFirstPatch,url=api?.EMERGENCY_URL||'https://es.ripc.gov.sa/ripc-main/#/restrictions-v2/main/unblocking-permit-requests/unblocking-permit-requests-list';let tab;
    try{tab=await chrome.tabs.create({url,active:true});if(api?.waitEmergencyDocumentReady&&!await api.waitEmergencyDocumentReady(tab.id,30000))throw new Error('لم يكتمل تحميل مسار استثناء الحظر.');}
    catch(e){return {ok:false,error:'تعذر فتح صفحة طلبات استثناء الحظر: '+String(e?.message||e)};}
    await patchPlatformJob_(jobId,{platformTabId:null,centerTabId:tab.id,createdAt:Date.now(),status:'discovering',phase:'priming-emergency-api',concurrency:200,maxRequestsPerSecond:200,initialRequestsPerSecond:40,emergencyCollection:true,source:'emergency-unblocking',filter:'ترخيص طارئ',filterMode:'api-permitType-1',route:api?.EMERGENCY_ROUTE||'',comparisonSource:baseline.source,comparisonCount:ids.size,_stageCache:{1:new Map(),2:new Map()}});
    let prepared={prime:null,apiContext:null};try{prepared=api?.prepareEmergencyTab?await api.prepareEmergencyTab(tab.id):prepared;}catch(e){prepared={prime:{ok:false,error:String(e?.message||e)},apiContext:null};}
    const prime=prepared?.prime,ctx=prepared?.apiContext;
    if(!ctx?.ready||!ctx?.filterVerified){const error=`تعذر التحقق من API التراخيص الطارئة المفلتر permitType=1: ${prime?.error||'لم يُلتقط طلب API المفلتر'}`;await patchPlatformJob_(jobId,{status:'failed',phase:'emergency-api-not-detected',lastError:error,apiContextReady:false,primeResult:prime});return {ok:false,jobId,centerTabId:tab.id,error};}
    const total=Number(ctx?.totalCount||prime?.totalCount||0),completed=0,newCount=Math.max(0,total-Math.min(total,ids.size)),t=truthFor(jobId,ids);t.target=total;
    root.RasidFeature5FullCollectorPatch?.registerLearnedBaseline?.(jobId,[...ids]);
    await patchPlatformJob_(jobId,{status:'discovering',phase:'counting-emergency',apiContextReady:true,apiContext:ctx,primeResult:prime,filterVerified:true,comparisonSource:baseline.source,comparisonCount:ids.size,emergency:{total,completed,newCount,remaining:total,dependent:0,status:'تم تحديد العدد من API',startedAt:Date.now(),counterSource:'source-unique-processed'}});
    const launched=await smartLaunchDirect_({platformCollectorJobId:jobId,stagedPlatformMode:true,initialConcurrency:200,maxRequestsPerSecond:200,initialRequestsPerSecond:40,detailConcurrency:12,centerTabId:tab.id,multiJob:true,onlySourceIds:['emergency-unblocking'],localLicenseIds:[...ids],verifiedEmergencyPrime:true,emergencyFilterMode:'api-permitType-1',sourceId:'emergency-unblocking'});
    if(!launched?.ok){const error=String(launched?.error||'تعذر بدء جلب الرخص الطارئة');await patchPlatformJob_(jobId,{status:'failed',phase:'launch-failed',lastError:error});return {...launched,jobId,centerTabId:tab.id,error};}
    await patchPlatformJob_(jobId,{status:'running',phase:'collecting-emergency',emergency:{total,completed,newCount,remaining:total,dependent:0,status:'جاري جلب Snapshot الكامل',startedAt:Date.now(),counterSource:'source-unique-processed'}});
    return {ok:true,jobId,centerTabId:tab.id,workers:40,totalCount:total,databaseCount:ids.size,newCount,apiPrimed:true,filterVerified:true,filterMode:'api-permitType-1'};
  };
}

// DIRECT_API_EVENT calls this only after putRows/saveDetails. For Feature 5/6 we
// write a fully fetched new license immediately instead of waiting for the 4s batch.
if(typeof queueDirectAutoSync==='function'&&!root.__RASID_F56_SYNC_QUEUE_WRAPPED__){
  root.__RASID_F56_SYNC_QUEUE_WRAPPED__=true;
  const originalQueue=queueDirectAutoSync;
  queueDirectAutoSync=function(numbers){
    for(const n of [...new Set((numbers||[]).map(clean).filter(Boolean))]){
      Promise.resolve().then(async()=>{
        const rec=await getLicenseRecordForSync(n),jobId=String(rec?.license?._collectorJobId||'');
        if(!isFeature5Job(jobId)&&!isFeature6Job(jobId)){originalQueue([n]);return;}
        const t=truths.get(jobId);
        // Rows arrive before details; do not write/mark a new license complete until
        // its details event has been fetched and classified.
        if(!t?.fetched?.has(n))return;
        const sync=await syncLicenseRouted(n);if(!sync?.ok)return;
        t.saved.add(n);if(depValue(rec?.license?.detailsSummary?.['التبعية'])==='تابع')t.dependent.add(n);
        if(isFeature6Job(jobId))await pushCorrectedEmergency(jobId,t);
        else{const session=platformCollectorSessions.get(jobId),parentId=String(session?.parentFullJobId||jobId.split(':').slice(0,-1).join(':'));if(session&&parentId)await pushCorrectedFull(parentId,session,t);}
      }).catch(()=>{});
    }
  };
}

root.RasidFeature56DbTruth={truths,masterBaselines,emergencyBaselines,classify,classifySpatial,classifyStreamingItems,coordinateOf,normalizeClosure,pushCorrectedFull,pushCorrectedEmergency,sourceProgress,analyzeCompletedJob};
})(typeof globalThis!=='undefined'?globalThis:this);
