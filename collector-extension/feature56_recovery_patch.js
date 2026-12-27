(function(root){
'use strict';
if(root.__RASID_FEATURE56_RECOVERY_V0268__)return;
root.__RASID_FEATURE56_RECOVERY_V0268__=true;
const ALARM='rasid-feature56-recovery-v0268';
const ACTIVE=new Set(['starting','discovering','running','recovering','partial','partial-complete']);
const MAX_ATTEMPTS=5;
const STALE_MS=90000;
const sleep=ms=>new Promise(r=>setTimeout(r,ms));

function terminalTruth(event){
  const e=event||{},type=String(e.type||'');
  if(!['done','worker-source-done','partial-complete'].includes(type))return e;
  const total=Number(e.targetCount??e.total??0),done=Number(e.processedCount??e.completed??e.foundCount??0);
  if(total>0&&done<total){e.type='partial-complete';e.partial=true;e.status='partial';e.remainingCount=Math.max(0,total-done);}
  return e;
}

function installHeartbeat(){
  if(root.__RASID_FEATURE56_HEARTBEAT_WRAPPED__)return true;
  if(typeof platformCollectorSend!=='function')return false;
  root.__RASID_FEATURE56_HEARTBEAT_WRAPPED__=true;
  const original=platformCollectorSend;
  platformCollectorSend=async function(jobId,event){
    const id=String(jobId||''),session=platformCollectorSessions?.get?.(id),ev=terminalTruth(event||{});
    if(session&&(session.parentFullJobId||session.emergencyCollection)){
      session.lastHeartbeat=Date.now();session.updatedAt=Date.now();
      if(ev.type==='partial-complete')session.status='partial';
    }
    return original(id,ev);
  };
  return true;
}

async function tabAlive(tabId){if(!Number.isInteger(Number(tabId)))return false;try{await chrome.tabs.get(Number(tabId));return true}catch{return false}}
async function collectorStillRunning(tabId){
  if(!Number.isInteger(Number(tabId)))return false;
  try{
    const result=await chrome.scripting.executeScript({
      target:{tabId:Number(tabId),allFrames:false},
      world:'MAIN',
      func:()=>window.__RASID_DIRECT_RUNNING__===true
    });
    return result?.[0]?.result===true;
  }catch{return false;}
}
function feature5RuntimeOperation(session){
  const source=String(session?.sourceId||'');
  if(source==='v2-permits-owner')return 'feature5.permits.owner.list';
  if(source==='v2-permits-coordinator')return 'feature5.permits.coordinator.list';
  if(source==='v1-permits')return 'feature5.permits.legacy.list';
  return '';
}
async function feature5RuntimeReady(tabId,session){
  if(!feature5RuntimeOperation(session)||!Number.isInteger(Number(tabId)))return false;
  try{
    const operation=feature5RuntimeOperation(session);
    const result=await chrome.scripting.executeScript({
      target:{tabId:Number(tabId),allFrames:false},
      world:'MAIN',
      func:op=>Boolean(
        typeof window.__RASID_CENTER_API_EXECUTE__==='function'&&
        window.__RASID_CENTER_API_REGISTRY__?.[op]&&
        typeof window.__RASID_FEATURE5_PRIME_SOURCE__==='function'&&
        typeof window.__RASID_FEATURE5_API_CONTEXT__==='function'
      ),
      args:[operation]
    });
    return result?.[0]?.result===true;
  }catch{return false;}
}
async function stopStalledWorkerTab(session){
  if(!(session?.fullCollectionWorker||session?.emergencyCollection))return false;
  const tabId=Number(session.centerTabId);if(!Number.isInteger(tabId))return false;
  try{
    const tab=await chrome.tabs.get(tabId);
    if(!/^https:\/\/es\.ripc\.gov\.sa\//i.test(String(tab?.url||'')))return false;
  }catch{return false;}
  try{
    await chrome.scripting.executeScript({target:{tabId,allFrames:false},world:'MAIN',func:()=>{
      const stop=window.__RASID_DIRECT_STOP__;
      return typeof stop==='function'?Boolean(stop()):false;
    }});
  }catch{}
  // The stop signal aborts any registered API request synchronously and
  // prevents the old page-world queue from claiming another page.
  return true;
}
function feature5Config(session){const key=String(session?.fullGroupKey||session?.fullWorkerKey||'');return root.RasidFeature5FullCollectorPatch?.WORKERS?.find?.(x=>x.key===key)||null}

function feature5CounterStateValid(parentId,parent){
  const workers=root.RasidFeature5FullCollectorPatch?.WORKERS||[];
  if(!workers.length)return false;
  const validCounters=value=>{
    const row=value||{};
    const target=Math.max(0,Number(row.authoritativeTarget??row.total??0));
    const hasProcessed=Object.prototype.hasOwnProperty.call(row,'processedRecords');
    const hasCompleted=Object.prototype.hasOwnProperty.call(row,'completed');
    const processedRecords=Math.max(0,Number(row.processedRecords||0));
    const completed=Math.max(0,Number(row.completed||0));
    const processed=hasProcessed?processedRecords:completed;
    const unique=Math.max(0,Number(row.uniqueRecords??0));
    if(target>0&&processed>target)return false;
    if(target>0&&hasCompleted&&completed>target)return false;
    if(hasProcessed&&hasCompleted&&processedRecords!==completed)return false;
    if(unique>0&&processed===0)return false;
    if(Object.prototype.hasOwnProperty.call(row,'remaining')){
      const remaining=Math.max(0,Number(row.remaining||0));
      if(remaining!==Math.max(0,target-processed))return false;
    }
    if(String(row.status||'')==='completed'&&(target<=0||processed!==target))return false;
    return true;
  };
  for(const worker of workers){
    const child=platformCollectorSessions?.get?.(`${parentId}:${worker.key}`);
    const group=parent?.fullGroups?.[worker.key];
    if(!child||!group||!validCounters(child)||!validCounters(group))return false;
  }
  return true;
}

function canonicalFeature5ParentId(){
  const terminal=new Set(['completed','done','failed','stopped']);
  const parents=[...(platformCollectorSessions||new Map()).entries()].filter(([id,session])=>session?.fullCollection&&session?.feature5&&!terminal.has(String(session.status||''))&&feature5CounterStateValid(String(id),session));
  if(!parents.length)return '';
  const progress=parentId=>[...(platformCollectorSessions||new Map()).values()].filter(child=>String(child?.parentFullJobId||'')===String(parentId)).reduce((sum,child)=>sum+Math.max(Number(child?.processedRecords||0),Number(child?.processedUniqueIds?.length||0)),0);
  parents.sort((a,b)=>progress(b[0])-progress(a[0])||Number(b[1]?.createdAt||0)-Number(a[1]?.createdAt||0));
  return String(parents[0][0]);
}

function installStartResume(){
  if(root.__RASID_FEATURE56_START_RESUME__)return true;
  if(typeof startFullLicenseCollector_!=='function'||!root.RasidFeature5FullCollectorPatch?.WORKERS?.length)return false;
  root.__RASID_FEATURE56_START_RESUME__=true;
  const original=startFullLicenseCollector_;
  startFullLicenseCollector_=async function(sender,msg={}){
    if(typeof restoreProcessingState_==='function')await restoreProcessingState_().catch(()=>{});
    const jobId=canonicalFeature5ParentId();
    // A user-initiated start carries a newly generated job id from the Rasid
    // bridge.  It is an explicit request for a fresh snapshot, not an MV3
    // service-worker resume.  Ignoring that id previously revived an old,
    // internally inconsistent run and left Owner/Legacy at zero while the
    // Coordinator continued from a stale target.
    const requestedJobId=String(msg?.jobId||'');
    if(requestedJobId&&requestedJobId!==jobId)return original(sender,msg);
    if(jobId){
      const parent=platformCollectorSessions.get(jobId),workers=root.RasidFeature5FullCollectorPatch.WORKERS;
      const children=workers.map(w=>platformCollectorSessions.get(`${jobId}:${w.key}`));
      const complete=children.length===workers.length&&children.every(child=>{
        if(!child||String(child.status||'')!=='completed')return false;
        const target=Math.max(0,Number(child.authoritativeTarget||0));
        const processed=Math.max(0,Number(child.processedRecords||0));
        return target>0&&processed===target&&Math.max(0,Number(child.remaining??(target-processed)))===0;
      });
      if(!complete){
        await maintain();
        return {ok:true,accepted:true,pending:true,continuedExisting:true,jobId,state:parent||null};
      }
      return {ok:true,accepted:true,pending:false,continuedExisting:true,alreadyComplete:true,jobId,state:parent||null};
    }
    return original(sender,msg);
  };
  return true;
}

async function recoverFeature5(jobId,session){
  const cfg=feature5Config(session);if(!cfg)return {ok:false,error:'FEATURE5_RECOVERY_CONFIG_MISSING'};
  if(typeof hydratePlatformCheckpointLedger_==='function')await hydratePlatformCheckpointLedger_(jobId,session);
  // A service-worker reload can interrupt the final "done" relay after the
  // durable page ledger has already reached the authoritative target.  That
  // source is complete: reopening its center tab would only duplicate work
  // (and can make a finished Owner/Legacy look like it has restarted).
  const persistedTarget=Math.max(0,Number(session.authoritativeTarget||0));
  const persistedProcessed=Math.max(0,Number(session.processedRecords||0));
  if(persistedTarget>0&&persistedProcessed>=persistedTarget){
    session.processedRecords=persistedTarget;
    session.remaining=0;
    session.status='completed';
    session.phase='source-complete-checkpoint';
    session.updatedAt=Date.now();
    const completeParent=platformCollectorSessions.get(String(session.parentFullJobId||''));
    if(completeParent?.fullGroups?.[cfg.key]){
      completeParent.fullGroups[cfg.key]={...completeParent.fullGroups[cfg.key],total:Math.max(Number(completeParent.fullGroups[cfg.key].total||0),persistedTarget),completed:persistedTarget,processedRecords:persistedTarget,remaining:0,status:'completed',phase:'source-complete-checkpoint',counterSource:'checkpoint-ledger-unique-ids',updatedAt:Date.now()};
      completeParent.updatedAt=Date.now();
    }
    await persistPlatformJobs_().catch(()=>{});
    return {ok:true,completedFromCheckpoint:true,attempt:Number(session.recoveryAttempts||0)};
  }
  const attempt=Number(session.recoveryAttempts||0)+1;if(attempt>MAX_ATTEMPTS)return {ok:false,error:'FEATURE5_RECOVERY_EXHAUSTED'};
  session.status='recovering';session.recoveryAttempts=attempt;session.updatedAt=Date.now();
  const parent=platformCollectorSessions.get(String(session.parentFullJobId||''));
  if(parent?.fullGroups?.[cfg.key]){parent.fullGroups[cfg.key].status='recovering';parent.fullGroups[cfg.key].updatedAt=Date.now();}
  await persistPlatformJobs_().catch(()=>{});
  let center=null;
  try{
    await stopStalledWorkerTab(session);
    center=await createDedicatedCenterTab_(`feature5-recovery:${jobId}:${attempt}`,{active:cfg.active});
    const prime=await root.RasidFeature5FullCollectorPatch.navigateWorkerTab(center,cfg);
    session.centerTabId=center.id;session.lastHeartbeat=Date.now();session.updatedAt=Date.now();
    // Page checkpoints belong to one authoritative snapshot.  Reusing them
    // after the center target has drifted can silently skip or duplicate rows.
    // Fail closed and require a new explicit start instead of resetting this
    // job to page zero or rewriting its durable target.
    const liveTarget=Math.max(0,Number(prime?.apiContext?.totalCount??prime?.totalCount??0));
    if(persistedTarget>0&&liveTarget>0&&persistedTarget!==liveTarget){
      session.status='failed';session.phase='target-drift-restart-required';
      session.lastError=`FEATURE5_RECOVERY_TARGET_DRIFT persisted=${persistedTarget} live=${liveTarget}`;
      if(parent?.fullGroups?.[cfg.key]){
        parent.fullGroups[cfg.key]={...parent.fullGroups[cfg.key],status:'failed',phase:'target-drift-restart-required',lastError:session.lastError,updatedAt:Date.now()};
        parent.status='partial';parent.phase='target-drift-restart-required';parent.updatedAt=Date.now();
      }
      await persistPlatformJobs_().catch(()=>{});
      return {ok:false,error:session.lastError,attempt,prime,targetDrift:true};
    }
    // Rebuild the Google-master de-dup baseline after an MV3 worker restart,
    // but keep the durable job heartbeat current while its bounded 60s reads
    // are in flight. Without this, a restart can make recovery look stale and
    // repeat the whole baseline read before the source API resumes.
    const baseline=typeof readGoogleMasterLicenseBaseline_==='function'
      ?await readGoogleMasterLicenseBaseline_({onHeartbeat:async progress=>{
        const at=Date.now();
        session.lastHeartbeat=at;session.updatedAt=at;
        session.phase='reading-google-master-baseline';
        session.baselineProgress={...(session.baselineProgress||{}),...progress,updatedAt:at};
        if(parent){
          parent.updatedAt=at;
          parent.baselineProgress={...(parent.baselineProgress||{}),worker:cfg.key,...progress,updatedAt:at};
        }
        await persistPlatformJobs_().catch(()=>{});
      }}).catch(error=>({ok:false,done:false,ids:[],error:String(error?.message||error)}))
      :{ok:false,done:false,ids:[],error:'GOOGLE_BASELINE_READER_UNAVAILABLE'};
    if(baseline?.ok===false||baseline?.done===false)throw new Error(baseline?.error||'Google master baseline incomplete during recovery');
    const launched=await smartLaunchDirect_({platformCollectorJobId:String(jobId),stagedPlatformMode:true,initialConcurrency:cfg.concurrency,maxRequestsPerSecond:Number(session.maxRequestsPerSecond||cfg.maxRequestsPerSecond||200),initialRequestsPerSecond:Number(session.initialRequestsPerSecond||cfg.initialRequestsPerSecond||20),detailConcurrency:12,centerTabId:center.id,multiJob:true,onlySourceIds:[cfg.sourceId],localLicenseIds:[...(baseline?.ids||[])],workerId:cfg.workerId,requestId:String(jobId),feature5SkipGoogleExisting:true,sourceId:cfg.sourceId,recoveryResume:true,pageSize:Number(session.pageSize||8),authoritativeTarget:Number(session.authoritativeTarget||0),expectedPages:Number(session.expectedPages||0),nextPage:Number(session.nextPage),pendingPages:[...(session.pendingPages||[])],lastSuccessfulPage:Number(session.lastSuccessfulPage),completedPages:[...(session.completedPages||[])],processedUniqueIds:[...(session.processedUniqueIds||[])]});
    if(!launched?.ok)throw new Error(launched?.error||'FEATURE5_RECOVERY_LAUNCH_FAILED');
    session.status='running';session.phase='collecting';session.lastRecoveryAt=Date.now();session.lastHeartbeat=Date.now();
    if(parent?.fullGroups?.[cfg.key])parent.fullGroups[cfg.key].status='running';
    await persistPlatformJobs_().catch(()=>{});return {ok:true,centerTabId:center.id,prime,attempt};
  }catch(e){session.status=attempt>=MAX_ATTEMPTS?'failed':'recovering';session.lastError=String(e?.message||e);session.updatedAt=Date.now();await persistPlatformJobs_().catch(()=>{});return {ok:false,error:session.lastError,attempt}}
}

async function recoverEmergency(jobId,session){
  const attempt=Number(session.recoveryAttempts||0)+1;if(attempt>MAX_ATTEMPTS)return {ok:false,error:'EMERGENCY_RECOVERY_EXHAUSTED'};
  session.status='recovering';session.recoveryAttempts=attempt;session.updatedAt=Date.now();await persistPlatformJobs_().catch(()=>{});
  let tab=null;
  try{
    const url=root.RasidFeature6ApiFirstPatch?.EMERGENCY_URL||'https://es.ripc.gov.sa/ripc-main/#/restrictions-v2/main/unblocking-permit-requests/unblocking-permit-requests-list';
    await stopStalledWorkerTab(session);
    tab=await chrome.tabs.create({url,active:true});
    const prepared=await root.RasidFeature6ApiFirstPatch.prepareEmergencyTab(tab.id);
    if(!prepared?.apiContext?.ready||!prepared?.apiContext?.filterVerified)throw new Error('EMERGENCY_RECOVERY_API_NOT_READY');
    const localLicenseIds=(await allLicenses()).filter(x=>sourceIdsOfLicense(x).includes('emergency-unblocking')).map(x=>String(x.licenseNumber||'')).filter(Boolean);
    session.centerTabId=tab.id;session.lastHeartbeat=Date.now();session.updatedAt=Date.now();
    const launched=await smartLaunchDirect_({platformCollectorJobId:String(jobId),stagedPlatformMode:true,initialConcurrency:200,maxRequestsPerSecond:Math.min(200,Math.max(4,Number(session.maxRequestsPerSecond||200))),initialRequestsPerSecond:Number(session.initialRequestsPerSecond||40),registeredListExecution:true,detailConcurrency:12,centerTabId:tab.id,multiJob:true,onlySourceIds:['emergency-unblocking'],localLicenseIds,verifiedEmergencyPrime:true,emergencyFilterMode:'api-permitType-1',sourceId:'emergency-unblocking',recoveryResume:true,pageSize:Number(session.pageSize||8),authoritativeTarget:Number(session.authoritativeTarget||0),expectedPages:Number(session.expectedPages||0),nextPage:Number(session.nextPage),lastSuccessfulPage:Number(session.lastSuccessfulPage),completedPages:[...(session.completedPages||[])],processedUniqueIds:[...(session.processedUniqueIds||[])]});
    if(!launched?.ok)throw new Error(launched?.error||'EMERGENCY_RECOVERY_LAUNCH_FAILED');
    session.status='running';session.phase='collecting-emergency';session.lastRecoveryAt=Date.now();session.lastHeartbeat=Date.now();await persistPlatformJobs_().catch(()=>{});return {ok:true,centerTabId:tab.id,attempt};
  }catch(e){session.status=attempt>=MAX_ATTEMPTS?'failed':'recovering';session.lastError=String(e?.message||e);session.updatedAt=Date.now();await persistPlatformJobs_().catch(()=>{});return {ok:false,error:session.lastError,attempt}}
}

async function maintain(){
  installHeartbeat();
  installStartResume();
  if(typeof restoreProcessingState_==='function')await restoreProcessingState_().catch(()=>{});
  const now=Date.now();
  const canonicalParentId=canonicalFeature5ParentId();
  for(const [jobId,session] of platformCollectorSessions||[]){
    if(!session||(session.parentProcessingJobId)||!(session.parentFullJobId||session.emergencyCollection))continue;
    // Never resurrect workers that belong to an older Feature 5 parent.  Old
    // persisted sessions can otherwise open duplicate tabs and race the
    // canonical job after an MV3 service-worker restart.
    // A Feature 5 worker is recoverable only when its parent is the selected
    // canonical active run. If there is no active parent (missing, stopped or
    // terminal), the child is orphaned stale state and must never be revived.
    if(session.parentFullJobId&&(!canonicalParentId||String(session.parentFullJobId)!==canonicalParentId))continue;
    if(!ACTIVE.has(String(session.status||'running')))continue;
    if(session._recoveryInFlight||session._maintenanceInFlight)continue;
    // Claim this child before the first async tab probe. Two overlapping alarm
    // callbacks must not both conclude it is stale and create recovery tabs.
    session._maintenanceInFlight=true;
    try{
    // A Feature 5 child is persisted as queued before the Google baseline is
    // read. The parent heartbeat is refreshed after every Google chunk, so the
    // recovery alarm can distinguish an active long baseline from a stalled one.
    const queuedFeature5=Boolean(session.parentFullJobId)&&String(session.status||'')==='starting'&&String(session.phase||'')==='queued';
    const queuedParent=queuedFeature5?platformCollectorSessions.get(String(session.parentFullJobId||'')):null;
    const parentPreparingFeature5=queuedFeature5&&['reading-google-master-baseline','opening-exact-permit-pages'].includes(String(queuedParent?.phase||''));
    if(parentPreparingFeature5&&now-Number(queuedParent?.updatedAt||session.createdAt||now)<=STALE_MS)continue;
    const alive=await tabAlive(session.centerTabId),heartbeat=Number(session.lastHeartbeat||session.updatedAt||session.createdAt||now),stale=now-heartbeat>STALE_MS;
    // A source that emitted partial-complete has exhausted the current page
    // queue (normally after a 401). Its tab may still be alive and its
    // heartbeat recent, but there is no queue left to make progress. Resume
    // the same job immediately from the durable pending-page set.
    const partialCheckpoint=String(session.status||'')==='partial-complete'||String(session.lastEventType||'')==='partial-complete';
    // Extension reload does not inject document_start scripts into tabs that
    // were already open. A live tab and a recent UI heartbeat therefore do
    // not prove that the page-world API executor exists. Recover this same
    // Feature 5 child from its checkpoint when its runtime contract is absent.
    const runtimeReady=session.parentFullJobId&&alive?await feature5RuntimeReady(session.centerTabId,session):true;
    if(!partialCheckpoint&&alive&&!stale&&runtimeReady)continue;
    // A MAIN-world __RASID_DIRECT_RUNNING__ flag can outlive an extension
    // service-worker restart or a wedged page queue. It is not evidence of
    // progress. Registered API calls time out explicitly; once their durable
    // request/checkpoint heartbeat is stale, resume the same job from its
    // checkpoint even if that stale flag still reads true.
    session._recoveryInFlight=true;
    try{if(session.parentFullJobId)await recoverFeature5(jobId,session);else if(session.emergencyCollection)await recoverEmergency(jobId,session);}finally{session._recoveryInFlight=false;}
    await sleep(50);
    }finally{session._maintenanceInFlight=false;}
  }
}

function boot(){
  if(!installHeartbeat()){setTimeout(boot,50);return;}
  if(!installStartResume()){setTimeout(boot,50);return;}
  chrome.alarms.create(ALARM,{periodInMinutes:0.5}).catch?.(()=>{});
  maintain().catch(()=>{});
}
try{chrome.alarms.onAlarm.addListener(a=>{if(a?.name===ALARM)maintain().catch(()=>{})});}catch{}
setTimeout(boot,0);
root.RasidFeature56Recovery={maintain,recoverFeature5,recoverEmergency,collectorStillRunning,feature5RuntimeReady,feature5RuntimeOperation,terminalTruth,feature5CounterStateValid,canonicalFeature5ParentId,installStartResume,ALARM,STALE_MS,MAX_ATTEMPTS};
})(typeof globalThis!=='undefined'?globalThis:this);
