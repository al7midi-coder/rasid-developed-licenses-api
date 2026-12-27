(function(root){
'use strict';
/*
 * Job liveness / stale-job state machine (v0.26.76, no-progress watchdog v0.26.77).
 *
 * Problem: a Feature 5/6 job restored after a service-worker restart kept
 * status="running" forever (observed: updatedAt 3h19m old, platform tab gone,
 * centerTabId null, zero processed) because nothing ever compared the stored
 * status with the live world.
 *
 * States:  running -> recovering -> running | stale | failed | completed
 *          running -> stale        (heartbeat expired AND no live tab/worker)
 *          stale   -> recovering   (explicit resume)  | superseded (new run)
 * completed / failed / stale / stopped are terminal for liveness purposes.
 * A stale job is `recoverable` when it holds a checkpoint (completed pages or
 * processed ids) and must be resumed explicitly; it never silently stays
 * "running".
 */
const TERMINAL=new Set(['completed','done','failed','stopped','stale']);
const DEFAULTS={heartbeatTimeoutMs:120000,hardStaleMs:600000,recoveringGraceMs:180000,noProgressMs:1800000};

function stamp(job){
  const candidates=[job?.lastHeartbeatAt,job?.updatedAt,job?.lastEventAt,job?.startedAt,job?.createdAt];
  for(const c of candidates){
    if(c===undefined||c===null||c==='')continue;
    const n=typeof c==='number'?c:Date.parse(String(c));
    if(Number.isFinite(n)&&n>0)return n;
  }
  return 0;
}
function hasCheckpoint(job){
  if(Number(job?.processedRecords||0)>0||Number(job?.processedUniqueIds?.length||0)>0)return true;
  if(Array.isArray(job?.completedPages)&&job.completedPages.length)return true;
  return Object.values(job?.fullGroups||{}).some(g=>Number(g?.completed||g?.processedRecords||0)>0||(Array.isArray(g?.completedPages)&&g.completedPages.length>0));
}
function classify(job,context={}){
  const opts={...DEFAULTS,...(context.options||{})};
  const now=Number(context.now||Date.now());
  const status=String(job?.status||'').toLowerCase();
  const last=stamp(job);
  const ageMs=last?Math.max(0,now-last):Number.POSITIVE_INFINITY;
  const base={status,ageMs:Number.isFinite(ageMs)?ageMs:null,reasons:[],recoverable:false,changed:false};
  if(!job||!status)return {...base,status:'unknown'};
  if(TERMINAL.has(status))return {...base,recoverable:status==='stale'&&hasCheckpoint(job)};
  const reasons=[];
  const platformMissing=context.platformTabAlive===false;
  const centerMissing=context.centerTabAlive===false||(context.centerTabAlive===null&&!job.centerTabId&&Boolean(job.platformTabId));
  const workerMissing=context.workerAlive===false;
  const expired=ageMs>opts.heartbeatTimeoutMs;
  if(status==='recovering'||job.recoveryInProgress===true){
    if(ageMs<=opts.recoveringGraceMs)return {...base,status:'recovering'};
    reasons.push('RECOVERY_GRACE_EXCEEDED');
  }
  if(expired)reasons.push('HEARTBEAT_TIMEOUT');
  if(platformMissing)reasons.push('PLATFORM_TAB_MISSING');
  if(centerMissing)reasons.push('CENTER_TAB_MISSING');
  if(workerMissing)reasons.push('WORKER_MISSING');
  // 0.26.77: a job whose heartbeat is alive but whose page checkpoint has not
  // advanced for noProgressMs is not "running" (observed: F6 retried timed-out
  // pages for ~9h with processed=0). Applies only to jobs that stamp
  // lastProgressAt (checkpoint ledger) and still have work remaining.
  const progressAt=Number(job.lastProgressAt||0)||Number(job.startedAt||job.createdAt||0);
  const noProgress=Boolean(job.emergencyCollection)&&Number(job.remaining||0)>0&&progressAt>0&&(now-progressAt)>opts.noProgressMs;
  if(noProgress)reasons.push('NO_PROGRESS_TIMEOUT');
  const noLiveOwner=platformMissing||centerMissing||workerMissing;
  const stale=(expired&&noLiveOwner)||ageMs>opts.hardStaleMs||reasons.includes('RECOVERY_GRACE_EXCEEDED')||noProgress;
  if(stale){
    if(ageMs>opts.hardStaleMs&&!reasons.includes('HEARTBEAT_TIMEOUT'))reasons.push('HEARTBEAT_TIMEOUT');
    return {...base,status:'stale',reasons,recoverable:hasCheckpoint(job),changed:true,previousStatus:status};
  }
  return {...base,status:'running',reasons:expired?reasons:[]};
}
root.RasidJobLiveness={classify,TERMINAL,DEFAULTS,hasCheckpoint};
})(typeof globalThis!=='undefined'?globalThis:this);
