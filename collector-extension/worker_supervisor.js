(function(root){
  'use strict';
  const STATUSES=new Set(['idle','discovering','running','recovering','paused','partial','failed','completed']);
  const required=['jobId','workerId','workerType','source','section','filter','targetCount','foundCount','newCount','dependentCount','processedCount','failedCount','remainingCount','currentPage','totalPages','concurrency','retryCount','sessionState','lastHeartbeat','startedAt','updatedAt','status','lastError'];
  const now=()=>Date.now(),num=v=>Math.max(0,Number(v)||0);
  function createWorker(input={}){const at=now(),target=num(input.targetCount),found=num(input.foundCount);return {jobId:String(input.jobId||''),workerId:String(input.workerId||''),workerType:String(input.workerType||''),source:input.source||{},section:String(input.section||''),filter:input.filter||{},targetCount:target,foundCount:found,newCount:num(input.newCount),dependentCount:num(input.dependentCount),processedCount:num(input.processedCount),failedCount:num(input.failedCount),remainingCount:Math.max(0,target-found),currentPage:num(input.currentPage),totalPages:num(input.totalPages),concurrency:Math.max(1,Number(input.concurrency)||20),retryCount:num(input.retryCount),sessionState:String(input.sessionState||'unknown'),lastHeartbeat:num(input.lastHeartbeat)||at,startedAt:num(input.startedAt)||at,updatedAt:at,status:STATUSES.has(input.status)?input.status:'idle',lastError:String(input.lastError||''),requestId:String(input.requestId||`${input.jobId||''}:${input.workerId||''}`),snapshotIds:[...new Set((input.snapshotIds||[]).map(String))],localIds:[...new Set((input.localIds||[]).map(String))],remainingIds:[...new Set((input.remainingIds||[]).map(String))],metrics:{samples:[],requests:0,success:0,errors:0,throttles:0,recoveryTabs:0,recoveryInProgress:false,lastRecoveryAt:0,maxRecoveryTabs:num(input.maxRecoveryTabs)||1,recoveryCooldown:num(input.recoveryCooldown)||15000}};}
  function patchWorker(worker,patch={}){const next={...worker,...patch,metrics:{...(worker.metrics||{}),...(patch.metrics||{})},updatedAt:now()};for(const k of ['targetCount','foundCount','newCount','dependentCount','processedCount','failedCount','currentPage','totalPages','retryCount'])next[k]=num(next[k]);if(next.targetCount>0){next.foundCount=Math.min(next.foundCount,next.targetCount);next.processedCount=Math.min(next.processedCount,next.targetCount);}next.remainingCount=Math.max(0,next.targetCount-next.foundCount);if(!STATUSES.has(next.status))throw new Error(`Invalid worker status: ${next.status}`);if(next.status==='completed'&&next.foundCount<next.targetCount)next.status='partial';return next;}
  function reconcile(worker,snapshotIds=[],foundIds=[]){const snapshot=[...new Set(snapshotIds.map(String))],found=new Set(foundIds.map(String)),remaining=snapshot.filter(x=>!found.has(x));return patchWorker(worker,{snapshotIds:snapshot,foundCount:snapshot.length-remaining.length,targetCount:snapshot.length,remainingIds:remaining,status:remaining.length?'partial':'completed'});}
  function delta(snapshotIds=[],localIds=[]){const local=new Set(localIds.map(String));return [...new Set(snapshotIds.map(String))].filter(x=>!local.has(x));}
  function recordMetrics(worker,samples=[]){const clean=samples.filter(x=>Number.isFinite(Number(x.latencyMs))).map(x=>({...x,latencyMs:num(x.latencyMs)})),m={...(worker.metrics||{})};m.samples=[...(m.samples||[]),...clean].slice(-500);m.requests=num(m.requests)+clean.length;m.success=num(m.success)+clean.filter(x=>x.ok).length;m.errors=num(m.errors)+clean.filter(x=>!x.ok).length;m.throttles=num(m.throttles)+clean.filter(x=>Number(x.status)===429).length;const ordered=m.samples.map(x=>x.latencyMs).sort((a,b)=>a-b),pct=p=>ordered.length?ordered[Math.min(ordered.length-1,Math.floor((ordered.length-1)*p))]:0,elapsed=Math.max(1,now()-worker.startedAt)/1000;m.p50=pct(.5);m.p95=pct(.95);m.requestsPerSecond=m.requests/elapsed;m.successRate=m.requests?m.success/m.requests:1;m.errorRate=m.requests?m.errors/m.requests:0;let concurrency=worker.concurrency;if(m.throttles||m.errorRate>.08||m.p95>8000)concurrency=Math.max(5,Math.floor(concurrency*.7));else if(m.samples.length>=10&&m.errorRate<.02&&m.p95<3000)concurrency=Math.min(60,concurrency+5);return patchWorker(worker,{metrics:m,concurrency});}
  function beginRecovery(worker,at=now()){const m=worker.metrics||{};if(m.recoveryInProgress)return {worker,allowed:false,reason:'locked'};if(at-num(m.lastRecoveryAt)<num(m.recoveryCooldown))return {worker,allowed:false,reason:'cooldown'};if(num(m.recoveryTabs)>=num(m.maxRecoveryTabs))return {worker,allowed:false,reason:'tab-limit'};return {allowed:true,worker:patchWorker(worker,{status:'recovering',sessionState:'recovering',metrics:{...m,recoveryInProgress:true,lastRecoveryAt:at,recoveryTabs:num(m.recoveryTabs)+1}})};}
  function finishRecovery(worker,ok,error=''){return patchWorker(worker,{status:ok?'running':'failed',sessionState:ok?'connected':'failed',retryCount:worker.retryCount+1,lastError:String(error||''),metrics:{...(worker.metrics||{}),recoveryInProgress:false}});}
  function validate(worker){return required.every(k=>Object.prototype.hasOwnProperty.call(worker,k));}
  root.RasidWorkerSupervisorCore={STATUSES:[...STATUSES],required,createWorker,patchWorker,reconcile,delta,recordMetrics,beginRecovery,finishRecovery,validate};
})(typeof globalThis!=='undefined'?globalThis:this);
/* Consolidated permanent runtime logic from feature3_supervisor_patch.js. */
(function(root){
'use strict';
const uniq=values=>[...new Set((values||[]).map(x=>String(x||'').trim()).filter(Boolean))];
function reconcileActual(snapshotIds,actualFoundIds){
  const snapshot=uniq(snapshotIds),allowed=new Set(snapshot),found=uniq(actualFoundIds).filter(x=>allowed.has(x)),foundSet=new Set(found);
  return {snapshotIds:snapshot,actualFoundIds:found,remainingIds:snapshot.filter(x=>!foundSet.has(x)),targetCount:snapshot.length,foundCount:found.length};
}
function deriveSupervisorStatus(workers){
  const list=Object.values(workers||{}).filter(Boolean),statuses=list.map(x=>String(x.status||''));
  if(!statuses.length)return 'starting';
  if(statuses.every(x=>x==='completed'))return 'completed';
  if(statuses.every(x=>x==='failed'))return 'failed';
  if(statuses.some(x=>x==='recovering'))return 'recovering';
  if(statuses.some(x=>['running','discovering','starting','idle'].includes(x)))return 'running';
  if(statuses.some(x=>x==='partial'||x==='failed')&&statuses.some(x=>x==='completed'||x==='partial'||x==='failed'))return 'partial';
  return 'running';
}
function recoveryOptions(worker,cfg,localLicenseIds=[]){
  const remainingIds=uniq(worker?.remainingIds);
  const completedPages=remainingIds.length?[]:[...new Set((worker?.completedPages||[]).map(Number).filter(Number.isFinite))];
  const opts={platformCollectorJobId:`${worker?.jobId||''}:${worker?.workerId||''}`,stagedPlatformMode:true,initialConcurrency:Number(worker?.concurrency||20),multiJob:true,onlySourceIds:[cfg.sourceId],processingFilter:cfg.filter,localLicenseIds:uniq(localLicenseIds),sourceId:cfg.sourceId,completedPages};
  if(remainingIds.length){opts.autoHealBySource={[cfg.sourceId]:remainingIds};opts.localDetailReadyIds=[];opts.recoveryTargetIds=remainingIds;}
  return opts;
}
function hydrateProcessingMaps(stored,supervisorMap,sessionMap,supervisorKey,jobsKey){
  for(const [id,parent] of Object.entries(stored?.[supervisorKey]||{}))if(!supervisorMap.has(id))supervisorMap.set(id,{...parent,workers:{...(parent.workers||{})}});
  for(const [id,session] of Object.entries(stored?.[jobsKey]||{}))if(!sessionMap.has(id))sessionMap.set(id,{...session,_stageCache:{1:new Map(),2:new Map()}});
  return {supervisors:supervisorMap.size,sessions:sessionMap.size};
}
root.RasidFeature3SupervisorPatch={uniq,reconcileActual,deriveSupervisorStatus,recoveryOptions,hydrateProcessingMaps};
function install(){
  if(root.__RASID_FEATURE3_SUPERVISOR_PATCH_INSTALLED__)return true;
  if(typeof restoreProcessingState_!=='function'||typeof updateProcessingWorker_!=='function'||typeof startProcessingSupervisor_!=='function'||typeof recoverProcessingWorker_!=='function'||typeof maintainCollectorJobs_!=='function')return false;
  root.__RASID_FEATURE3_SUPERVISOR_PATCH_INSTALLED__=true;
  restoreProcessingState_=async function(){const stored=await chrome.storage.local.get([PROCESSING_SUPERVISOR_KEY,PLATFORM_JOBS_KEY]);hydrateProcessingMaps(stored,processingSupervisors,platformCollectorSessions,PROCESSING_SUPERVISOR_KEY,PLATFORM_JOBS_KEY);};
  updateProcessingWorker_=async function(childJobId,event){
    await restoreProcessingState_();const child=platformCollectorSessions.get(String(childJobId||'')),parent=child?.parentProcessingJobId?processingSupervisors.get(child.parentProcessingJobId):null;if(!parent)return;const core=globalThis.RasidWorkerSupervisorCore,w=parent.workers?.[child.workerId];if(!w)return;let next=w;
    if(event.type==='worker-snapshot'){const snapshotIds=uniq([...(w.snapshotIds||[]),...(event.snapshotIds||[])]);next=core.patchWorker(w,{status:'running',sessionState:'connected',targetCount:snapshotIds.length,newCount:event.newCount,snapshotIds,totalPages:event.totalPages,currentPage:event.completedPages,concurrency:event.concurrency,lastHeartbeat:Date.now()});}
    else if(event.type==='worker-progress'){const target=Number(event.targetCount??w.targetCount??0),processed=Math.min(target||Infinity,Math.max(Number(w.processedCount||0),Number(event.processedCount??event.completedCount??0)));next=core.patchWorker(w,{status:'running',sessionState:'connected',targetCount:target||w.targetCount,processedCount:processed,newCount:event.newCount??w.newCount,failedCount:event.failedCount??w.failedCount,concurrency:event.concurrency??w.concurrency,lastHeartbeat:Date.now()});}
    else if(event.type==='worker-source-done'){const snapshotIds=uniq([...(w.snapshotIds||[]),...(event.snapshotIds||[])]),actualFoundIds=uniq([...(w.actualFoundIds||[]),...(event.actualFoundIds||[])]),rec=reconcileActual(snapshotIds,actualFoundIds),samples=Array.from({length:Math.max(1,Number(event.requests||1))},()=>({ok:!event.partial,status:event.httpStatus||200,latencyMs:Number(event.totalLatencyMs||0)/Math.max(1,Number(event.requests||1))}));next=core.recordMetrics(core.patchWorker(w,{targetCount:rec.targetCount,foundCount:rec.foundCount,newCount:event.newCount,dependentCount:event.dependentCount,processedCount:event.processedCount,failedCount:event.failedCount,snapshotIds:rec.snapshotIds,actualFoundIds:rec.actualFoundIds,remainingIds:rec.remainingIds,currentPage:event.currentPage,totalPages:event.totalPages,completedPages:event.completedPageIndexes||w.completedPages||[],concurrency:event.concurrency,lastHeartbeat:Date.now(),status:event.partial?'partial':(rec.remainingIds.length?'partial':'completed'),lastError:event.partial?`HTTP ${event.httpStatus||''} page ${event.failedPage||''}`:''}),samples);if(!event.partial)next=core.reconcile(next,rec.snapshotIds,rec.actualFoundIds);else next=core.patchWorker(next,{status:'partial',remainingIds:rec.remainingIds,actualFoundIds:rec.actualFoundIds});}
    else if(event.type==='error')next=core.patchWorker(w,{status:'failed',sessionState:'failed',lastError:String(event.error||'worker error'),lastHeartbeat:Date.now()});
    parent.workers[child.workerId]=next;if(typeof logProcessingWorkerSafe_==='function')logProcessingWorkerSafe_(next);parent.updatedAt=Date.now();parent.status=deriveSupervisorStatus(parent.workers);await persistProcessingSupervisors_();await emitProcessingSupervisor_(parent,{type:'worker-update',worker:next,supervisorStatus:parent.status});if(parent.status==='completed'){await emitProcessingSupervisor_(parent,{type:'processing-complete',workers:parent.workers});startAffiliatedFilter_().catch(()=>{});}
  };
  const originalStart=startProcessingSupervisor_;
  startProcessingSupervisor_=async function(msg,sender){const res=await originalStart(msg,sender),jobId=String(res?.jobId||msg?.jobId||''),parent=processingSupervisors.get(jobId);if(!parent)return res;for(const cfg of processingWorkerConfig){const childJobId=`${jobId}:${cfg.workerId}`;if(!platformCollectorSessions.has(childJobId))platformCollectorSessions.set(childJobId,{platformTabId:parent.platformTabId,centerTabId:null,parentProcessingJobId:jobId,workerId:cfg.workerId,requestId:childJobId,createdAt:Date.now(),status:parent.workers?.[cfg.workerId]?.status||'failed',_stageCache:{1:new Map(),2:new Map()}});}parent.status=deriveSupervisorStatus(parent.workers);parent.updatedAt=Date.now();await persistPlatformJobs_();await persistProcessingSupervisors_();await emitProcessingSupervisor_(parent,{type:'processing-started',workers:parent.workers,supervisorStatus:parent.status});return {...res,ok:parent.status!=='failed',status:parent.status,workers:parent.workers,error:parent.status==='failed'?'تعذر بدء جميع عمال جلب الرخص تحت الإجراء.':''};};
  recoverProcessingWorker_=async function(childJobId){
    await restoreProcessingState_();const child=platformCollectorSessions.get(String(childJobId||'')),parent=child?.parentProcessingJobId?processingSupervisors.get(child.parentProcessingJobId):null;if(!child||!parent)return false;const core=globalThis.RasidWorkerSupervisorCore,current=parent.workers?.[child.workerId];if(!current||current.status==='completed')return false;const gate=core.beginRecovery(current);if(!gate.allowed)return false;parent.workers[child.workerId]=gate.worker;parent.status=deriveSupervisorStatus(parent.workers);child.status='recovering';await persistPlatformJobs_();await persistProcessingSupervisors_();await emitProcessingSupervisor_(parent,{type:'worker-update',worker:gate.worker,supervisorStatus:parent.status});const cfg=processingWorkerConfig.find(x=>x.workerId===child.workerId);if(!cfg)return false;
    try{const center=await createDedicatedCenterTab_(`processing-recovery:${childJobId}`,{active:false});child.centerTabId=center.id;const local=(await allLicenses()).map(x=>String(x.licenseNumber||'')),opts=recoveryOptions(gate.worker,cfg,local);opts.platformCollectorJobId=String(childJobId);opts.centerTabId=center.id;const launched=await smartLaunchDirect_(opts);if(!launched?.ok)throw new Error(launched?.error||'recovery launch failed');parent.workers[child.workerId]=core.finishRecovery(gate.worker,true);child.status='running';parent.status=deriveSupervisorStatus(parent.workers);await persistPlatformJobs_();await persistProcessingSupervisors_();await emitProcessingSupervisor_(parent,{type:'worker-update',worker:parent.workers[child.workerId],supervisorStatus:parent.status,recoveryTargetIds:opts.recoveryTargetIds||[]});return true;}
    catch(e){parent.workers[child.workerId]=core.finishRecovery(gate.worker,false,e?.message||e);child.status='failed';parent.status=deriveSupervisorStatus(parent.workers);await persistPlatformJobs_();await persistProcessingSupervisors_();await emitProcessingSupervisor_(parent,{type:'worker-update',worker:parent.workers[child.workerId],supervisorStatus:parent.status});return false;}
  };
  maintainCollectorJobs_=async function(){await restoreProcessingState_();const now=Date.now();for(const [childJobId,child] of platformCollectorSessions){if(!child?.parentProcessingJobId)continue;const parent=processingSupervisors.get(child.parentProcessingJobId),worker=parent?.workers?.[child.workerId];if(!worker||worker.status==='completed')continue;let tabAlive=false;if(Number.isInteger(Number(child.centerTabId))){try{await chrome.tabs.get(Number(child.centerTabId));tabAlive=true;}catch{}}const heartbeatAge=now-Number(worker.lastHeartbeat||parent?.updatedAt||0);if(worker.status==='failed'||!tabAlive||heartbeatAge>45000){parent.status='recovering';parent.updatedAt=now;child.status='recovering';await persistPlatformJobs_();await persistProcessingSupervisors_();await recoverProcessingWorker_(childJobId);}}};
  return true;
}
if(typeof chrome!=='undefined'&&typeof setTimeout==='function'){const boot=()=>{if(!install())setTimeout(boot,0);};setTimeout(boot,0);}
})(typeof globalThis!=='undefined'?globalThis:this);


/* Consolidated permanent runtime logic from runtime_performance_patch.js. */
(function(root){
'use strict';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));

async function primeSourceOnTab(tabId,sourceId,timeoutMs=18000){
  try{
    const res=await chrome.scripting.executeScript({target:{tabId:Number(tabId),allFrames:false},world:'MAIN',args:[String(sourceId||''),Number(timeoutMs)||18000],func:async(sourceId,timeoutMs)=>{
      const id=`rasid-prime-${sourceId}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      return await new Promise(resolve=>{
        let done=false;
        const finish=v=>{if(done)return;done=true;clearTimeout(timer);window.removeEventListener('message',onMessage);resolve(v||{ok:false,sourceId});};
        const onMessage=ev=>{if(ev.source!==window)return;const d=ev.data;if(!d||d.__rasidTargetPrimeResult!==true||d.primeId!==id)return;finish(d.result||{ok:false,sourceId});};
        const timer=setTimeout(()=>finish({ok:false,sourceId,error:'انتهت مهلة تجهيز مسار المركز.'}),timeoutMs);
        window.addEventListener('message',onMessage);
        window.postMessage({__rasidTargetPrime:true,primeId:id,requestId:id,sourceId},'*');
      });
    }});
    return res?.[0]?.result||{ok:false,sourceId,error:'لم يرجع المركز نتيجة تجهيز المسار.'};
  }catch(e){return {ok:false,sourceId,error:String(e?.message||e)}}
}

async function primeEmergencySourceOnTab(tabId,timeoutMs=24000){
  const id=Number(tabId);
  try{
    // The old Feature 6 path returned "primed" after a DOM click even when no
    // emergency API request was emitted. Install a dedicated network observer and
    // isolated UI relay, then accept readiness only after a real filtered request.
    await chrome.scripting.executeScript({target:{tabId:id,allFrames:false},world:'ISOLATED',files:['content.js']}).catch(()=>{});
    await chrome.scripting.executeScript({target:{tabId:id,allFrames:false},world:'ISOLATED',files:['target_lookup_relay.js']}).catch(()=>{});
    await chrome.scripting.executeScript({target:{tabId:id,allFrames:false},world:'MAIN',files:['passive_inject.js']});
    await chrome.scripting.executeScript({target:{tabId:id,allFrames:false},world:'MAIN',files:['emergency_network_probe.js']});
    await chrome.scripting.executeScript({target:{tabId:id,allFrames:false},world:'ISOLATED',files:['emergency_prime_relay.js']});
    const res=await chrome.scripting.executeScript({target:{tabId:id,allFrames:false},world:'MAIN',args:[Number(timeoutMs)||24000],func:async(timeoutMs)=>{
      const primeId=`rasid-emergency-prime-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      return await new Promise(resolve=>{
        let done=false;
        const finish=v=>{if(done)return;done=true;clearTimeout(timer);window.removeEventListener('message',onMessage);resolve(v||{ok:false,sourceId:'emergency-unblocking'});};
        const onMessage=ev=>{if(ev.source!==window)return;const d=ev.data;if(!d||d.__rasidEmergencyPrimeResult!==true||d.primeId!==primeId)return;finish(d.result||{ok:false,sourceId:'emergency-unblocking'});};
        const timer=setTimeout(()=>finish({ok:false,sourceId:'emergency-unblocking',error:'انتهت مهلة التحقق من طلب API للرخص الطارئة.'}),timeoutMs);
        window.addEventListener('message',onMessage);
        window.postMessage({__rasidEmergencyPrimeV2:true,primeId,requestId:primeId},'*');
      });
    }});
    return res?.[0]?.result||{ok:false,sourceId:'emergency-unblocking',error:'لم يرجع المركز نتيجة تحقق الرخص الطارئة.'};
  }catch(e){return {ok:false,sourceId:'emergency-unblocking',error:String(e?.message||e)}}
}

function tuneConcurrency(opts={}){
  const next={...(opts||{})};
  const ids=new Set((next.onlySourceIds||[]).map(String));
  let target=Math.max(5,Number(next.initialConcurrency||20));
  if(next.processingFilter)target=Math.max(target,40);
  if(ids.has('v2-management-supervisory'))target=Math.max(target,48);
  if(ids.has('v2-management-owner'))target=Math.max(target,40);
  if(ids.has('v1-management'))target=Math.max(target,32);
  if(ids.has('v2-permits-coordinator'))target=Math.max(target,60);
  if(ids.has('v2-permits-owner'))target=Math.max(target,48);
  if(ids.has('v1-permits'))target=Math.max(target,36);
  if(ids.has('emergency-unblocking'))target=Math.max(target,24);
  next.initialConcurrency=target;
  next.performanceProfile=ids.has('emergency-unblocking')?'emergency-api':(next.processingFilter?'processing-fast':'full-fast');
  return next;
}

function install(){
  if(root.__RASID_RUNTIME_PERFORMANCE_PATCH_INSTALLED__)return true;
  if(typeof smartLaunchDirect_!=='function'||typeof startFullLicenseCollector_!=='function'||typeof startEmergencyCollector_!=='function')return false;
  root.__RASID_RUNTIME_PERFORMANCE_PATCH_INSTALLED__=true;

  const originalSmartLaunchDirect=smartLaunchDirect_;
  smartLaunchDirect_=async function(opts={}){return await originalSmartLaunchDirect(tuneConcurrency(opts));};

  startFullLicenseCollector_=async function(sender){
    const platformTabId=Number.isInteger(sender?.tab?.id)?sender.tab.id:null;
    const jobId=`FULL-${Date.now()}`,createdAt=Date.now();
    const workers=[
      {key:'owner',sourceId:'v2-permits-owner',label:'المطورة — جهة مالكة'},
      {key:'coordinator',sourceId:'v2-permits-coordinator',label:'المطورة — جهة منسقة'},
      {key:'legacy',sourceId:'v1-permits',label:'التراخيص القديمة'}
    ];
    await patchPlatformJob_(jobId,{platformTabId,createdAt,status:'starting',concurrency:60,fullCollection:true,fullGroups:Object.fromEntries(workers.map(w=>[w.key,{status:'starting',total:0,completed:0,newCount:0,startedAt:createdAt}]))});
    const localLicenseIds=(await allLicenses()).map(x=>String(x.licenseNumber||'')).filter(Boolean);
    const launched=await Promise.all(workers.map(async(w,index)=>{
      const childJobId=`${jobId}:${w.key}`;
      try{
        const center=await createDedicatedCenterTab_(`full:${childJobId}`,{active:index===0});
        const prime=await primeSourceOnTab(center.id,w.sourceId,22000);
        if(!prime?.ok)throw new Error(prime?.error||`تعذر تجهيز ${w.label}`);
        await patchPlatformJob_(childJobId,{platformTabId:null,centerTabId:center.id,parentFullJobId:jobId,fullWorkerKey:w.key,createdAt,status:'starting',concurrency:60,_stageCache:{1:new Map(),2:new Map()}});
        const result=await smartLaunchDirect_({platformCollectorJobId:childJobId,stagedPlatformMode:true,initialConcurrency:60,centerTabId:center.id,multiJob:true,onlySourceIds:[w.sourceId],localLicenseIds});
        if(!result?.ok)throw new Error(result?.error||`تعذر بدء ${w.label}`);
        return {ok:true,key:w.key,centerTabId:center.id,childJobId,prime};
      }catch(error){return {ok:false,key:w.key,error:String(error?.message||error)};}
    }));
    const failures=launched.filter(x=>!x.ok),centers=launched.filter(x=>x.ok).map(x=>x.centerTabId),fullGroups={};
    for(const w of workers){const r=launched.find(x=>x.key===w.key);fullGroups[w.key]={status:r?.ok?'running':'failed',total:0,completed:0,newCount:0,startedAt:createdAt,error:r?.error||''};}
    await patchPlatformJob_(jobId,{status:failures.length===workers.length?'failed':'running',centerTabIds:centers,fullGroups,workers:launched,lastError:failures.map(x=>x.error).join(' | ')});
    return {ok:centers.length>0,partial:failures.length>0,jobId,centerTabIds:centers,groups:3,concurrency:60,databaseCount:(await allLicenses()).length,workers:launched,error:failures.map(x=>x.error).join(' | ')};
  };

  startEmergencyCollector_=async function(){
    const jobId=`EMERGENCY-${Date.now()}`;
    const url='https://es.ripc.gov.sa/ripc-main/#/restrictions-v2/main/unblocking-permit-requests/unblocking-permit-requests-list';
    let tab;
    try{tab=await chrome.tabs.create({url,active:true});await waitDedicatedCenterReady_(tab.id);}
    catch(e){return {ok:false,error:'تعذر فتح صفحة طلبات الرخص - استثناء الحظر: '+String(e?.message||e)}}
    await patchPlatformJob_(jobId,{platformTabId:null,centerTabId:tab.id,createdAt:Date.now(),status:'discovering',concurrency:24,emergencyCollection:true,source:'emergency-unblocking',filter:'ترخيص طارئ',_stageCache:{1:new Map(),2:new Map()}});
    const primed=await primeEmergencySourceOnTab(tab.id,26000);
    if(!primed?.ok||!primed?.networkObserved){
      const error=String(primed?.error||'لم يصدر طلب API حي بعد تطبيق فلتر ترخيص طارئ.');
      await patchPlatformJob_(jobId,{status:'failed',lastError:error,primeResult:primed});
      return {ok:false,jobId,centerTabId:tab.id,error,primeResult:primed};
    }
    const localLicenseIds=(await allLicenses()).filter(x=>sourceIdsOfLicense(x).includes('emergency-unblocking')).map(x=>String(x.licenseNumber||'')).filter(Boolean);
    const r=await smartLaunchDirect_({platformCollectorJobId:jobId,stagedPlatformMode:true,initialConcurrency:24,centerTabId:tab.id,multiJob:true,onlySourceIds:['emergency-unblocking'],localLicenseIds,verifiedEmergencyPrime:true});
    if(!r?.ok){const error=String(r?.error||'تعذر بدء جلب الرخص الطارئة');await patchPlatformJob_(jobId,{status:'failed',lastError:error,primeResult:primed});return {...r,jobId,centerTabId:tab.id,error};}
    await patchPlatformJob_(jobId,{status:'running',concurrency:24,primeResult:primed,filter:'ترخيص طارئ'});
    return {ok:true,jobId,centerTabId:tab.id,workers:24,apiPrimed:true,filterVerified:true,primeResult:primed};
  };

  root.RasidRuntimePerformancePatch={tuneConcurrency,primeSourceOnTab,primeEmergencySourceOnTab};
  return true;
}
if(typeof chrome!=='undefined'&&typeof setTimeout==='function'){const boot=()=>{if(!install())setTimeout(boot,0)};setTimeout(boot,0);}
})(typeof globalThis!=='undefined'?globalThis:this);


/* Consolidated permanent runtime logic from feature3_connection_stability_patch.js. */
(function(root){
'use strict';
const now=()=>Date.now();

function install(){
  if(root.__RASID_FEATURE3_CONNECTION_STABILITY_PATCH__)return true;
  if(typeof platformCollectorSend!=='function'||typeof maintainCollectorJobs_!=='function'||typeof recoverProcessingWorker_!=='function')return false;
  root.__RASID_FEATURE3_CONNECTION_STABILITY_PATCH__=true;

  const originalSend=platformCollectorSend;
  platformCollectorSend=async function(jobId,event){
    const id=String(jobId||'');
    const child=platformCollectorSessions.get(id);
    if(child?.parentProcessingJobId){
      const parent=processingSupervisors.get(child.parentProcessingJobId);
      const worker=parent?.workers?.[child.workerId];
      if(worker&&event&&String(event.type||'')!=='error'){
        try{
          parent.workers[child.workerId]=globalThis.RasidWorkerSupervisorCore.patchWorker(worker,{lastHeartbeat:now(),sessionState:'connected',status:worker.status==='recovering'?'running':worker.status});
          parent.updatedAt=now();
          await persistProcessingSupervisors_();
        }catch{}
      }
    }
    return await originalSend(jobId,event);
  };

  async function probeTab(child){
    const tabId=Number(child?.centerTabId);
    if(!Number.isInteger(tabId))return {alive:false,running:false,recent:false};
    try{
      await chrome.tabs.get(tabId);
      const r=await chrome.scripting.executeScript({target:{tabId,allFrames:false},world:'MAIN',func:()=>({running:!!window.__RASID_DIRECT_RUNNING__,lastResultAt:Number(window.__RASID_PROCESSING_WORKER_RESULT__?._at||0),href:String(location.href||'')})});
      const v=r?.[0]?.result||{};
      return {alive:true,running:!!v.running,recent:now()-Number(v.lastResultAt||0)<90000,href:v.href||''};
    }catch{return {alive:false,running:false,recent:false};}
  }

  maintainCollectorJobs_=async function(){
    await restoreProcessingState_();
    const t=now();
    for(const [childJobId,child] of platformCollectorSessions){
      if(!child?.parentProcessingJobId)continue;
      const parent=processingSupervisors.get(child.parentProcessingJobId);
      const worker=parent?.workers?.[child.workerId];
      if(!worker||worker.status==='completed')continue;
      const heartbeatAge=t-Number(worker.lastHeartbeat||parent?.updatedAt||0);
      const probe=await probeTab(child);
      if(probe.alive&&(probe.running||probe.recent)){
        parent.workers[child.workerId]=globalThis.RasidWorkerSupervisorCore.patchWorker(worker,{lastHeartbeat:t,sessionState:'connected',status:worker.status==='recovering'?'running':worker.status});
        parent.updatedAt=t;
        await persistProcessingSupervisors_();
        continue;
      }
      const explicitFailure=worker.status==='failed';
      const tabMissing=!probe.alive;
      const genuinelyStalled=probe.alive&&!probe.running&&!probe.recent&&heartbeatAge>120000;
      if(!(explicitFailure||tabMissing||genuinelyStalled))continue;
      parent.status='recovering';parent.updatedAt=t;child.status='recovering';
      await persistPlatformJobs_();await persistProcessingSupervisors_();
      await recoverProcessingWorker_(childJobId);
    }
  };

  recoverProcessingWorker_=async function(childJobId){
    await restoreProcessingState_();
    const child=platformCollectorSessions.get(String(childJobId||''));
    const parent=child?.parentProcessingJobId?processingSupervisors.get(child.parentProcessingJobId):null;
    if(!child||!parent)return false;
    const core=globalThis.RasidWorkerSupervisorCore,current=parent.workers?.[child.workerId];
    if(!current||current.status==='completed')return false;
    const gate=core.beginRecovery(current);if(!gate.allowed)return false;
    parent.workers[child.workerId]=gate.worker;
    parent.status=typeof deriveSupervisorStatus==='function'?deriveSupervisorStatus(parent.workers):'recovering';
    child.status='recovering';
    await persistPlatformJobs_();await persistProcessingSupervisors_();
    await emitProcessingSupervisor_(parent,{type:'worker-update',worker:gate.worker,supervisorStatus:parent.status});
    const cfg=processingWorkerConfig.find(x=>x.workerId===child.workerId);if(!cfg)return false;
    try{
      let tabId=Number(child.centerTabId),alive=false;
      if(Number.isInteger(tabId)){try{await chrome.tabs.get(tabId);alive=true;}catch{}}
      if(!alive){const center=await createDedicatedCenterTab_(`processing-recovery:${childJobId}`,{active:false});tabId=center.id;child.centerTabId=tabId;}
      else{try{await primeProcessingCenterTab_(tabId,cfg);}catch{}}
      const local=(await allLicenses()).map(x=>String(x.licenseNumber||''));
      const opts=typeof recoveryOptions==='function'?recoveryOptions(gate.worker,cfg,local):{platformCollectorJobId:String(childJobId),stagedPlatformMode:true,initialConcurrency:gate.worker.concurrency,multiJob:true,onlySourceIds:[cfg.sourceId],processingFilter:cfg.filter,localLicenseIds:local};
      opts.platformCollectorJobId=String(childJobId);opts.centerTabId=tabId;
      const launched=await smartLaunchDirect_(opts);if(!launched?.ok)throw new Error(launched?.error||'recovery launch failed');
      parent.workers[child.workerId]=core.patchWorker(core.finishRecovery(gate.worker,true),{lastHeartbeat:now(),sessionState:'connected'});
      child.status='running';parent.status=typeof deriveSupervisorStatus==='function'?deriveSupervisorStatus(parent.workers):'running';
      await persistPlatformJobs_();await persistProcessingSupervisors_();
      await emitProcessingSupervisor_(parent,{type:'worker-update',worker:parent.workers[child.workerId],supervisorStatus:parent.status,recoveryTargetIds:opts.recoveryTargetIds||[]});
      return true;
    }catch(e){
      parent.workers[child.workerId]=core.finishRecovery(gate.worker,false,e?.message||e);child.status='failed';parent.status=typeof deriveSupervisorStatus==='function'?deriveSupervisorStatus(parent.workers):'partial';
      await persistPlatformJobs_();await persistProcessingSupervisors_();
      await emitProcessingSupervisor_(parent,{type:'worker-update',worker:parent.workers[child.workerId],supervisorStatus:parent.status});
      return false;
    }
  };

  root.RasidFeature3ConnectionStability={probeTab};
  return true;
}
if(typeof chrome!=='undefined'&&typeof setTimeout==='function'){const boot=()=>{if(!install())setTimeout(boot,0)};setTimeout(boot,0);}
})(typeof globalThis!=='undefined'?globalThis:this);
