/* Rasid vNext — Job Manager. Official states, parallel sources, phases (list -> details -> validate -> classify),
   heartbeat, no-progress watchdog, pause/resume/stop, unified status response (same shape for every feature). */
(function(root){'use strict';
const R=()=>root.RasidVNext||{};
const STATES=['idle','preparing','fetching','fetching-details','validating','ready-for-classification','classifying','completed','partial','recovering','stale','failed','stopped'];
const nullStream=()=>({push(){},async idle(){},async reclassify(){return 0;},stats:()=>({total:0,classified:0,analyzed:0,dependent:0,nonDependent:0,unclassified:0,unclassifiable_missing_coordinates:0,errors:0,pending:0,queued:0,byDepartment:{},byReason:{},byLayer:{}}),settingsVersion:'none',settingsSnapshot:{},resultsList:()=>[],recordCount:()=>0,snapshot:()=>({results:[],stats:{}}),async freshSettings(){return {settingsVersion:'none'};}});
function createJobManager({engine,detailEngine,classification,metricsFactory,store,journal,canResume,getKnown,autoResume:autoCfg,autoSleep=ms=>new Promise(r=>setTimeout(r,ms)),now=()=>Date.now(),noProgressMs=120000,maxKicks=3,tickMs=5000,newId=()=>'vn-'+Math.random().toString(36).slice(2,10),setIntervalFn=setInterval,clearIntervalFn=clearInterval}){
  /* optional per-source scope (F3: only licences currently under processing get details/classification); sources without scope keep every row */
  const SCOPE_DIAG=new Map();
  const inScope=(src,ref)=>{if(typeof src?.scope!=='function')return true;const ok=src.scope(ref)!==false;
    /* v0.27.52 diagnostics: count out-of-scope rows and keep a few distinct statuses so a scope/status mismatch is visible */
    const dg=SCOPE_DIAG.get(src.id)||SCOPE_DIAG.set(src.id,{in:0,out:0,sample:[]}).get(src.id);if(ok)dg.in++;else{dg.out++;const t=String(ref?.status||'');if(dg.sample.length<5&&!dg.sample.includes(t))dg.sample.push(t);}return ok;};
  const jobs=new Map();
  const AR={enabled:false,intervalMs:10000,maxWaitMs:6*3600*1000,maxNonAuthAttempts:3,...(autoCfg||{})};
  const RK=r=>r.rowId?`${r.licenseNumber}~${r.rowId}`:r.licenseNumber;
  const NO_CLS=new Set([7,8,15]); // status-sync / encroachment reports: no dependency classification
  async function start({feature,sourceKeys,sourceDefs,limits,known}){
    const reg=R().registry;const keys=sourceDefs?sourceDefs.map(d=>d.key):(sourceKeys||reg.features[feature]);if(!keys)throw new Error('UNKNOWN_FEATURE');
    const jobId=newId();
    for(const [id,j] of [...jobs]){if(j.feature===Number(feature)&&!['completed','failed','stopped','partial'].includes(j.status)){try{control.stop(id);}catch{}try{journal?.discard?.(id);}catch{}}} // a new start supersedes the running job of the same feature
    const cls=(classification&&!NO_CLS.has(Number(feature)))?await classification.createStream({feature}):nullStream(); // settings snapshot frozen at job start
    const job={jobId,feature,status:'preparing',phase:'prepare',startedAt:now(),updatedAt:now(),heartbeat:now(),runs:[],srcs:[],details:{},detailStats:{},kicks:0,events:[],stalled:null,metrics:metricsFactory(),cls,known};
    jobs.set(jobId,job);job.sourceKeys=keys;job.limits=limits;
    if(journal)job.jr={refs:keys.map(()=>[]),det:keys.map(()=>[]),flushing:false};
    for(const k of keys){const src=sourceDefs?sourceDefs.find(d=>d.key===k):{key:k,...reg.sources[k]};const idx=job.runs.length;const run=engine.createSourceRun({jobId,src,limits,onRef:ref=>{if(job.streams[idx]&&inScope(src,ref))job.streams[idx].push(ref);job.jr&&job.jr.refs[idx].push([RK(ref),ref]);}});job.srcs.push(src);job.runs.push(run);}
    makeStreams(job,{});
    job.timer=setIntervalFn(()=>tick(job),tickMs);
    job.done=execute(job).catch(e=>{job.status='failed';job.error=e.code||e.message;}).finally(async()=>{clearIntervalFn(job.timer);await flushJournal(job);});
    supervise(job);
    return {jobId,job};
  }
  /** One streaming detail pipeline per source: details are fetched in parallel with the list and classified immediately. */
  function makeStreams(job,{retry=false}){
    job.streams=job.runs.map((run,i)=>{const src=job.srcs[i];
      const st=detailEngine.stream(run,src,{known:job.known,forgiven:(job.forgiven||(job.forgiven=new Map())),existing:retry?job.details[src.id]:undefined,
        onProgress:s=>{job.detailStats[src.id]=s;job.heartbeat=now();},
        onResult:(refs,entry)=>{if(!entry.ok)return;if(job.jr)for(const ref of refs)job.jr.det[i].push([RK(ref),{ok:true,coords:entry.coords||null,fields:entry.fields,cached:entry.cached,legacyOnly:entry.legacyOnly||undefined}]);for(const ref of refs)job.cls.push({key:RK(ref),licenseNumber:ref.licenseNumber,lat:entry.coords?.lat,lng:entry.coords?.lng,source:src.id});}});
      job.detailStats[src.id]=st.stats;return st;});
    if(retry)job.runs.forEach((run,i)=>{for(const ref of run.state.refs.values())if(inScope(job.srcs[i],ref))job.streams[i].push(ref);});
  }
  /** Retry failed/missing pages and details only; reuses everything already fetched. */
  function retryFailed(jobId,{fromSupervisor=false}={}){
    const job=jobs.get(jobId);if(!job||!['partial','stale','stopped','failed'].includes(job.status))return {ok:false,error:'NOT_RETRYABLE',status:job?.status};
    clearIntervalFn(job.timer);job.stopped=false;job.kicks=0;job.stalled=null;job.error=null;job.validation=null;job.classificationComplete=false;
    makeStreams(job,{retry:true});
    job.timer=setIntervalFn(()=>tick(job),tickMs);
    job.done=execute(job,{retry:true}).catch(e=>{job.status='failed';job.error=e.code||e.message;}).finally(async()=>{clearIntervalFn(job.timer);await flushJournal(job);});
    supervise(job);
    return status(jobId);
  }
  const ev=(job,type,extra={})=>{job.events.push({t:now(),type,...extra});job.updatedAt=now();};
  async function execute(job,{retry=false}={}){
    job.status='fetching';job.phase='list';ev(job,'fetch-start');
    let listsDone=0;job.detailsStartedAt=now();
    const results=await Promise.all(job.runs.map(async(r,i)=>{
      const out=await(retry?r.retry():r.run());const src=job.srcs[i];
      // list finished for this source: no more refs will arrive; sources whose list already carries coordinates are classified immediately
      if(!src.detail?.required&&!out.error)for(const [k,ref] of r.state.refs)if(inScope(src,ref))job.cls.push({key:k,licenseNumber:ref.licenseNumber,lat:Number(ref.lat),lng:Number(ref.lng),source:src.id});
      job.streams[i].finish();
      if(++listsDone===job.runs.length&&!['stale','stopped','failed'].includes(job.status)&&!job.stopped){job.status='fetching-details';job.phase='details';ev(job,'lists-complete');}
      const d=await job.streams[i].done;job.details[src.id]=d.byLicence;job.detailStats[src.id]=d.stats;
      /* legacy (v1) has no detail endpoint: its list row already carries the data + coordinates, so report them like the other sources (list-derived, never fails validation) */
      if(!src.detail?.required&&src.f3?.version==='legacy'&&!out.error){let t=0,w=0,m=0;for(const [k,ref] of r.state.refs){if(!inScope(src,ref))continue;t++;const la=Number(ref.lat),ln=Number(ref.lng);(Number.isFinite(la)&&Number.isFinite(ln)&&la&&ln)?w++:m++;}job.detailStats[src.id]={...d.stats,required:true,listDerived:true,target:t,processed:t,failed:0,withCoordinates:w,unclassifiable_missing_coordinates:m};}
      return out;}));
    if(job.status==='stale')return;
    if(job.stopped){job.status='stopped';return;}
    if(results.some(r=>r.status==='failed')){job.status='failed';job.error=results.find(r=>r.status==='failed').sourceId+':'+job.runs.find(r=>r.state.status==='failed').state.error;return;}
    job.status='validating';job.phase='validate';
    const v=validate(job);job.validation=v;ev(job,'validated',v);
    // classification already ran as a parallel stream; wait for its queue to drain, then finish
    job.status='classifying';job.phase='classify';await job.cls.idle();
    if(job.status==='stale'||job.stopped)return;
    const cs=job.cls.stats();job.classificationComplete=cs.pending===0&&cs.errors===0;
    const v2=validate(job);job.validation=v2;ev(job,'validated-final',v2); /* final gate AFTER classification drained: never 'completed' short of the target */
    job.status=v2.ok?'completed':'partial';job.phase=v2.ok?'done':'partial';if(v2.ok)job.completedAt=now();
  }
  function validate(job){
    const problems=[];
    job.runs.forEach((run,i)=>{const s=run.snapshot(),src=job.srcs[i];
      if(s.processed!==s.target||s.remaining!==0)problems.push({source:s.sourceId,code:'LIST_INCOMPLETE',processed:s.processed,target:s.target});
      const d=job.detailStats[src.id];
      if(d?.required&&!d.listDerived){if(d.failed>0||d.processed<d.target)problems.push({source:s.sourceId,code:'DETAILS_INCOMPLETE',processed:d.processed,target:d.target,failed:d.failed});
        if(d.target>0&&d.withCoordinates===0)problems.push({source:s.sourceId,code:'NO_COORDINATES',note:'unclassifiable_missing_coordinates'});}
    });
    /* completion is only possible AT the target: every source read in full, every required detail fetched, classification drained without errors */
    job.runs.forEach(run=>{const s=run.snapshot();if(!(Number(s.target)>0))problems.push({source:s.sourceId,code:'TARGET_NOT_ESTABLISHED',target:s.target,unique:s.uniqueLicences,processed:s.processed});});
    try{const cs=job.cls.stats();if(cs.pending>0||cs.errors>0||(cs.classified+cs.unclassified)!==cs.total)problems.push({code:'CLASSIFICATION_INCOMPLETE',pending:cs.pending,errors:cs.errors,classified:cs.classified,unclassified:cs.unclassified,total:cs.total});}catch{}
    return {ok:problems.length===0,problems};
  }
  /** Records for classification: one per list row with coordinates from the detail phase. */
  function recordsFor(job){
    const out=[];job.runs.forEach((run,i)=>{const src=job.srcs[i];const det=job.details[src.id];
      for(const [k,ref] of run.state.refs){if(!inScope(src,ref))continue;const d=det?.get(k);out.push({key:k,licenseNumber:ref.licenseNumber,lat:d?.coords?.lat,lng:d?.coords?.lng,source:src.id});}});
    return out;
  }
  /** Plan B ("تحليل التبعية"): analyses only what is incomplete; full re-analysis when the settings changed or mode='all'. */
  async function classify(jobId,{mode='auto'}={}){
    const job=jobs.get(jobId);if(!job||!['ready-for-classification','completed','partial'].includes(job.status))
      throw Object.assign(new Error('NOT_READY_FOR_CLASSIFICATION'),{code:'NOT_READY_FOR_CLASSIFICATION',status:job?.status});
    const before=job.cls.stats();let m=mode,reason='explicit';
    if(mode==='auto'){const fresh=await job.cls.freshSettings();
      if(fresh.settingsVersion!==job.cls.settingsVersion){m='all';reason='settings_changed';}
      else if(before.errors>0||before.pending>0){m='missing';reason='incomplete';}
      else return {noop:true,reason:'classification_complete',stats:before};}
    const prev=job.status;job.status='classifying';job.phase='classify';
    const redone=await job.cls.reclassify({mode:m});
    job.status=prev==='partial'?'partial':'completed';job.phase=job.status==='partial'?'partial':'done';job.classificationComplete=job.cls.stats().pending===0&&job.cls.stats().errors===0;
    return {noop:false,mode:m,reason,redone,before,stats:job.cls.stats()};
  }
  /** Durable journal: append only the new refs/details since the last flush, plus a small meta record. */
  async function flushJournal(job){
    if(!journal||!job.jr||job.jr.flushing)return;job.jr.flushing=true;
    try{
      const refs=job.jr.refs.map(a=>a.splice(0)),det=job.jr.det.map(a=>a.splice(0));
      for(let i=0;i<job.runs.length;i++){const sid=job.srcs[i].id;if(refs[i].length)await journal.append(job.jobId,sid,'refs',refs[i]);if(det[i].length)await journal.append(job.jobId,sid,'det',det[i]);}
      await journal.saveMeta(job.jobId,{feature:job.feature,sourceKeys:job.sourceKeys,sourceIds:job.srcs.map(s=>s.id),status:job.status,phase:job.phase,startedAt:job.startedAt,limits:job.limits||null,runs:job.runs.map(r=>r.journalState())});
    }catch(e){job.jr.lastError=String(e?.message||e);}finally{job.jr.flushing=false;}
  }
  const AUTH_RE=/AUTH|LOGIN|401|NEGOTIATION|Failed to fetch|NETWORK|TIMEOUT|STALL|NO_PROGRESS|Cannot access/i;
  /** Auto-resume supervisor: a job that stopped because the Center/session/network dropped waits for the connection and resumes ITSELF
      (only missing pages/details). Never restarts completed work. User stop ends supervision. */
  /** v0.27.55: details that still fail after repeated resume rounds although the Center is reachable (canResume) are forgiven: kept as exceptions so the job can finish. */
  function forgiveFailedDetails(job){let n=0;const fg=job.forgiven||(job.forgiven=new Map());
    job.runs.forEach((run,i)=>{const src=job.srcs[i],cfg=src.detail||{};if(!cfg.required)return;const map=job.details[src.id];if(!map)return;
      for(const ref of run.state.refs.values()){if(!inScope(src,ref))continue;const e=map.get(RK(ref));if(e&&e.ok===false){const k=ref[cfg.key]||ref.rowId;if(k&&!fg.has(src.id+'|'+k)){fg.set(src.id+'|'+k,e.error||'FAILED');n++;}}}});return n;}
  const onlyDetailProblems=job=>{const p=job.validation&&job.validation.problems;return Array.isArray(p)&&p.length>0&&p.every(x=>x.code==='DETAILS_INCOMPLETE');};
  async function supervise(job){
    if(!AR.enabled||job.supervising)return;job.supervising=true;const t0=now();let nonAuth=0,noProg=0,lastProg=-1;job.autoResume={state:'watching',attempts:0};
    try{
      while(!job.stopped){
        try{await job.done;}catch{}
        await flushJournal(job);
        if(job.stopped||job.status==='stopped')break;
        if(job.status==='completed'){job.autoResume={...job.autoResume,state:'idle'};break;}
        if(!['failed','stale','partial'].includes(job.status))break;
        const reason=String(job.error||job.stalled?.reason||job.runs.map(r=>r.state.error||r.snapshot().lastError).filter(Boolean).join(' ')||'');
        const authLike=AUTH_RE.test(reason)||job.status==='stale';let backoff;
        /* never give up short of the target: keep resuming (only what is missing) with a growing back-off; user stop is the only exit */
        const prog=job.runs.reduce((a,r)=>a+(r.snapshot().processed||0),0)+Object.values(job.detailStats).reduce((a,d)=>a+(d.processed||0),0);
        if(prog===lastProg){noProg++;}else{noProg=0;lastProg=prog;}
        if(!authLike){nonAuth++;job.autoResume={...job.autoResume,note:noProg>=AR.maxNonAuthAttempts?'blocked-no-progress':'retrying',blockedReason:reason};}
        backoff=Math.min(60000,AR.intervalMs*(1+Math.min(noProg,5)));
        job.autoResume={...job.autoResume,state:'waiting-connection',reason,since:now(),nextCheckAt:now()+AR.intervalMs};
        let ok=false;
        while(!job.stopped&&now()-t0<AR.maxWaitMs){await autoSleep(typeof backoff==='number'?backoff:AR.intervalMs);if(job.stopped)break;try{ok=canResume?await canResume():true;}catch{ok=false;}if(ok)break;job.autoResume.nextCheckAt=now()+AR.intervalMs;}
        if(!ok||job.stopped){job.autoResume={...job.autoResume,state:job.stopped?'stopped':'gave-up'};break;}
        if(job.status==='partial'&&noProg>=2&&onlyDetailProblems(job)){const n=forgiveFailedDetails(job);if(n){ev(job,'details-forgiven',{n});job.autoResume={...job.autoResume,forgiven:(job.autoResume.forgiven||0)+n};}}
        job.autoResume={...job.autoResume,state:'resuming',attempts:(job.autoResume.attempts||0)+1,lastResumeAt:now()};
        const r=retryFailed(job.jobId,{fromSupervisor:true});if(!r.ok){await autoSleep(1000);}
      }
    }finally{job.supervising=false;}
  }
  /** Rebuild an unfinished job from the durable journal (after a service-worker restart / extension reload). Resumes automatically. */
  async function restore(jobId){
    if(!journal||jobs.has(jobId))return null;
    const rec=await journal.loadJob(jobId);if(!rec)return null;const {meta,sources}=rec;const reg=R().registry;
    /* v0.27.52: the Center changed its list APIs (unified lists, no totalCount). Unfinished jobs saved by an older collector hold stale targets/sources and would resume forever: discard them so the user starts a clean job. */
    if(!meta.startedAt||meta.startedAt<1793789000000||(meta.sourceKeys||[]).some(k=>!reg.sources[k])){try{await journal.discard(jobId);}catch{}return null;}
    const cls=(classification&&!NO_CLS.has(Number(meta.feature)))?await classification.createStream({feature:meta.feature}):nullStream();
    const known=getKnown?await getKnown(meta.feature).catch(()=>undefined):undefined;
    const job={jobId,feature:meta.feature,status:'stale',phase:meta.phase||'list',startedAt:meta.startedAt||now(),updatedAt:now(),heartbeat:now(),runs:[],srcs:[],details:{},detailStats:{},kicks:0,events:[],stalled:null,metrics:metricsFactory(),cls,known,sourceKeys:meta.sourceKeys,limits:meta.limits,restored:true,error:'RESTORED_FROM_JOURNAL'};
    jobs.set(jobId,job);if(journal)job.jr={refs:meta.sourceKeys.map(()=>[]),det:meta.sourceKeys.map(()=>[]),flushing:false};
    meta.sourceKeys.forEach((k,idx)=>{const src={key:k,...reg.sources[k]};const js=meta.runs[idx]||{};const sd=sources[src.id]||{refs:new Map(),det:new Map()};
      const run=engine.createSourceRun({jobId,src,limits:meta.limits||undefined,resume:{...js,refs:sd.refs},onRef:ref=>{if(job.streams[idx]&&inScope(src,ref))job.streams[idx].push(ref);job.jr&&job.jr.refs[idx].push([RK(ref),ref]);}});
      job.srcs.push(src);job.runs.push(run);job.details[src.id]=sd.det;});
    makeStreams(job,{retry:true});
    job.timer=setIntervalFn(()=>tick(job),tickMs);job.done=Promise.resolve();ev(job,'restored');
    supervise(job);return {jobId,job};
  }
  const restoreErrors=[];
  async function restoreAll(){if(!journal)return [];const out=[];let list=[];try{list=await journal.listUnfinished();{/* one live job per feature: keep the newest-started, discard older unfinished ones (they would re-appear as a stale, lower count) */const best=new Map();for(const m of list){const b=best.get(m.feature);if(!b||(m.startedAt||0)>(b.startedAt||0))best.set(m.feature,m);}const keep=[];for(const m of list){if(best.get(m.feature)===m)keep.push(m);else{try{await journal.discard(m.jobId);}catch{}}}list=keep;}}catch(e){restoreErrors.push({at:now(),stage:'list',error:String(e?.stack||e).slice(0,400)});return out;}try{const rec=(journal.listRecentCompleted?await journal.listRecentCompleted(48*3600*1000):[]);const seen=new Set(list.map(m=>m.feature));rec.sort((a,b)=>b.savedAt-a.savedAt);for(const m of rec){if(seen.has(m.feature)||[...jobs.values()].some(j=>j.feature===m.feature))continue;seen.add(m.feature);list.push({...m,_completed:true});}}catch(e){restoreErrors.push({at:now(),stage:'recent',error:String(e?.message||e).slice(0,200)});}
    for(const m of list){try{const r=await restore(m.jobId);if(r)out.push(m.jobId);}catch(e){restoreErrors.push({at:now(),jobId:m.jobId,error:String(e?.stack||e).slice(0,400)});if(restoreErrors.length>20)restoreErrors.shift();}}return out;}
  /** Watchdog: heartbeat alone is not progress. */
  function tick(job){
    job.heartbeat=now();flushJournal(job);
    if(!['fetching','fetching-details'].includes(job.status)&&job.status!=='recovering')return;
    const stalledRuns=job.runs.filter(r=>{const s=r.state;return s.status==='fetching'&&r.snapshot().remaining>0&&now()-s.lastProgressAt>noProgressMs;});
    if(job.status==='fetching-details'){const last=Math.max(...job.runs.map(r=>r.state.lastProgressAt));if(now()-last>noProgressMs)stalledRuns.push(...job.runs.slice(0,1));}
    if(!stalledRuns.length){if(job.status==='recovering'){job.status=job.phase==='details'?'fetching-details':'fetching';}job.stalled=null;return;}
    const s=stalledRuns[0].snapshot();
    job.stalled={reason:'NO_PROGRESS_TIMEOUT',source:s.sourceId,processed:s.processed,target:s.target,lastProgressAgoMs:now()-stalledRuns[0].state.lastProgressAt};
    if(job.kicks>=maxKicks){job.status='stale';ev(job,'stale',job.stalled);for(const r of job.runs)r.stop();return;}
    job.kicks++;job.status='recovering';ev(job,'recovering',{...job.stalled,attempt:job.kicks});
    let aborted=0;for(const r of stalledRuns){aborted+=r.kick();r.state.lastProgressAt=now();}
    job.lastKickAborted=aborted;
  }
  function detailsSummary(job){const v=Object.values(job.detailStats);if(!v.length)return null;return v.reduce((a,d)=>({required:a.required||d.required,target:a.target+(d.target||0),processed:a.processed+(d.processed||0),failed:a.failed+(d.failed||0),withCoordinates:a.withCoordinates+(d.withCoordinates||0),unclassifiable_missing_coordinates:a.unclassifiable_missing_coordinates+(d.unclassifiable_missing_coordinates||0)}),{required:false,target:0,processed:0,failed:0,withCoordinates:0,unclassifiable_missing_coordinates:0});}
  function eta(job,sources,target,processed){
    if(job.status==='fetching'){const rps=job.metrics.snapshot().recordsPerSec;return rps>0?Math.round((target-processed)/rps*1000):null;}
    if(job.status==='fetching-details'){const d=detailsSummary(job);if(!d||!d.processed||!job.detailsStartedAt)return null;const el=(now()-job.detailsStartedAt)/1000;const rate=d.processed/Math.max(1,el);return Math.round((d.target-d.processed)/rate*1000);}
    return ['completed','partial','failed','stopped','stale'].includes(job.status)?0:null;
  }
  function status(jobId){
    const job=jobs.get(jobId);if(!job)return {ok:false,error:'JOB_NOT_FOUND'};
    const sources=job.runs.map((r,i)=>({...r.snapshot(),details:job.detailStats[job.srcs[i].id]||null,scopeDiag:SCOPE_DIAG.get(job.srcs[i].id)||null}));
    const target=sources.reduce((a,s)=>a+s.target,0),processed=sources.reduce((a,s)=>a+s.processed,0);
    const lp=Math.max(...job.runs.map(r=>r.state.lastProgressAt));
    const tv=['completed'].includes(job.status)?validate(job):null;const shown=tv&&!tv.ok?'partial':job.status;
    return {ok:true,jobId,feature:job.feature,status:shown,targetReached:tv?tv.ok:undefined,phase:job.phase,target,processed,remaining:Math.max(0,target-processed),
      uniqueLicences:sources.reduce((a,s)=>a+s.uniqueLicences,0),failed:sources.reduce((a,s)=>a+s.failedPages,0),sources,
      startedAt:job.startedAt,updatedAt:job.updatedAt,heartbeat:job.heartbeat,lastProgressAt:lp,elapsedMs:now()-job.startedAt,
      recordsPerSec:job.metrics.snapshot().recordsPerSec,metrics:job.metrics.snapshot(),stalled:job.stalled,validation:job.validation||null,
      classification:job.cls.stats(),classificationComplete:Boolean(job.classificationComplete),settingsVersion:job.cls.settingsVersion,
      detailsSummary:detailsSummary(job),etaMs:eta(job,sources,target,processed),recovery:{state:job.status==='recovering'?'recovering':(job.stalled?'stalled':'ok'),kicks:job.kicks,stalled:job.stalled},
      autoResume:job.autoResume||null,apply:job.apply||null,restored:Boolean(job.restored),journalError:job.jr?.lastError||null,
      error:job.error||null};
  }
  /** Classification results: summary + deterministic samples per dependency class (for audit). */
  function persistInput(jobId){
    const job=jobs.get(jobId);if(!job?.cls||!job.cls.recordCount())throw Object.assign(new Error('NOT_CLASSIFIED'),{code:'NOT_CLASSIFIED'});
    const P=R().persistence;const cls=new Map(job.cls.snapshot().results.map(r=>[r.key,r]));
    const all=[];const totals={rows:0,duplicateRows:0,unique:0};
    job.runs.forEach((run,i)=>{const src=job.srcs[i];const b=P.buildRecords({feature:job.feature,jobId,source:src,refs:run.state.refs,details:job.details[src.id],classification:cls});{const rr=b.records;for(let i=0;i<rr.length;i++)all.push(rr[i]);};totals.rows+=b.rows;totals.duplicateRows+=b.duplicateRows;totals.unique+=b.unique;});
    return {records:all,totals};
  }
  async function persistPlan(jobId,io){const {records,totals}=persistInput(jobId);const existing=await io.existing(records.map(r=>r.licenseNumber));
    /* never blank what the Collector DB already has: cached/partial incoming values are merged over the existing details */
    for(const r of records){const e=existing.get(r.licenseNumber);if(!e)continue;const inc={};for(const [k,v] of Object.entries(r.detailsSummary||{})){if(v!==undefined&&v!==null&&String(v).trim()!=='')inc[k]=v;}r.detailsSummary={...(e.detailsSummary||{}),...inc};}const pl=R().persistence.plan(records,existing);const job=jobs.get(jobId);job.persist={records,plan:pl,totals,plannedAt:now()};const dep=records.filter(r=>r.detailsSummary?.['التبعية']==='تابع').length,non=records.filter(r=>r.detailsSummary?.['التبعية']==='غير تابع').length;const dsum=detailsSummary(job);return {ok:true,jobId,dryRun:true,totals,counts:pl.counts,dependent:dep,nonDependent:non,unclassified:records.length-dep-non,errors:(dsum?.failed||0)+job.cls.stats().errors,samples:{updated:pl.updated.slice(0,5),conflicts:pl.conflicts.slice(0,5),manualProtected:pl.manualProtected.slice(0,5)}};}
  async function persistApply(jobId,io){const job=jobs.get(jobId);if(!job?.persist)throw Object.assign(new Error('NO_DRY_RUN'),{code:'NO_DRY_RUN'});
    {const v=validate(job);if(!v.ok)throw Object.assign(new Error('TARGET_NOT_REACHED'),{code:'TARGET_NOT_REACHED',problems:v.problems});}
    job.apply={phase:'writing',written:0,total:0,startedAt:now()};let out;try{out=await R().persistence.apply({records:job.persist.records,planResult:job.persist.plan,io,jobId,onProgress:(w,t)=>{job.apply={...job.apply,written:w,total:t,updatedAt:now()};},session:{emergencyCollection:job.feature===6,createdAt:job.startedAt,status:'completed',vnext:true,authoritativeTarget:status(jobId).target,processedRecords:status(jobId).processed}});}catch(e){job.apply={...job.apply,phase:'failed',error:String(e?.message||e)};throw e;}job.apply={...job.apply,phase:'done',written:out.written,finishedAt:now()};job.persisted=out;return {ok:true,jobId,...out};}
  function results(jobId,{sample=5}={}){
    const job=jobs.get(jobId);if(!job?.cls||!job.cls.recordCount())return {ok:false,error:'NO_CLASSIFICATION'};
    const rs=job.cls.resultsList();const pick=f=>{const a=rs.filter(f);const step=Math.max(1,Math.floor(a.length/sample));return a.filter((_,i)=>i%step===0).slice(0,sample);};
    const unclassified=rs.filter(r=>r.reason==='unclassifiable_missing_coordinates').map(r=>{const e=job.details?.[r.source]?.get?.(r.key);return {key:r.key,licenseNumber:r.licenseNumber,source:r.source,dependency:'',reason:r.reason,detailError:e&&e.detailFailed?e.error:undefined};});
    const errored=rs.filter(r=>r.error).map(r=>({key:r.key,licenseNumber:r.licenseNumber,source:r.source,dependency:'',reason:r.reason}));
    return {ok:true,jobId,settingsVersion:job.cls.settingsVersion,settingsSnapshot:job.cls.settingsSnapshot,stats:job.cls.stats(),unclassified,errored,
      samples:{dependent:pick(r=>r.dependency==='تابع'),nonDependent:pick(r=>r.dependency==='غير تابع'),nearThreshold:rs.filter(r=>r.distance!=null&&r.sensitivity&&Math.abs(r.distance-r.sensitivity)<=Math.max(5,r.sensitivity*0.1)).slice(0,sample)}};
  }
  async function manual(jobId,items){
    const job=jobs.get(jobId);if(!job?.cls)return {ok:false,error:'NO_CLASSIFICATION'};
    let n=0;for(const it of (items||[])){if(it&&it.licenseNumber&&await job.cls.override(it.licenseNumber,{dependency:it.dependency||null,department:it.department||null}))n++;}
    job.persist=null; /* any earlier Dry Run is stale after a manual change */
    return {ok:true,applied:n,stats:job.cls.stats()};
  }
  function info(jobId,numbers,opts){
    const {records}=persistInput(jobId);const want=new Set((numbers||[]).map(String));const out={};
    for(const r of records){if(want.size&&!want.has(String(r.licenseNumber)))continue;const d=r.detailsSummary||{};out[r.licenseNumber]={'اسم المقاول':d['اسم المقاول']||'','اسم المشروع':d['اسم المشروع']||'','اسم الاستشاري':d['اسم الاستشاري']||'','اسم الجهة المشرفة':d['اسم الجهة المشرفة']||'','اسم الشارع':d['اسم الشارع']||'','البلدية':d['البلدية']||'','حالة طلب الإغلاق':d['حالة طلب الإغلاق']||''};
      /* v0.27.60: «full» returns the WHOLE details summary (deadline, closure order number, district, dates …) as _summary — before, only the 7 list fields reached Rasid (upload + sorting file), so every other column came out empty */
      if(opts&&opts.full){const sm={};for(const [k,v] of Object.entries(d)){if(v!==undefined&&v!==null&&typeof v!=='object')sm[k]=v;}out[r.licenseNumber]._summary=sm;if(r.source)out[r.licenseNumber]._source=r.source;}}
    return {ok:true,info:out};
  }
  const control={
    pause:id=>{const j=jobs.get(id);j?.runs.forEach(r=>r.pause());return status(id);},
    resume:id=>{const j=jobs.get(id);j?.runs.forEach(r=>r.resume());return status(id);},
    stop:id=>{const j=jobs.get(id);if(j){j.stopped=true;j.runs.forEach(r=>r.stop());j.status='stopped';}return status(id);}
  };
  function persistedRecords(jobId){return jobs.get(jobId)?.persist?.records||null;}
  function persistedPlan(jobId){return jobs.get(jobId)?.persist?.plan||null;}
  return {start,restore,restoreAll,restoreErrors,journalMetas:async()=>journal?(await journal.listMeta()).map(m=>({jobId:m.jobId,feature:m.feature,status:m.status,phase:m.phase,savedAt:m.savedAt,discarded:m.discarded})):[],retryFailed,status,classify,results,manual,info,persistPlan,persistApply,persistedRecords,persistedPlan,tick,control,jobs,STATES,validate};
}
root.RasidVNext=Object.assign(root.RasidVNext||{},{createJobManager,JOB_STATES:STATES});
if(typeof module!=='undefined'&&module.exports)module.exports={createJobManager,STATES};
})(typeof globalThis!=='undefined'?globalThis:this);
