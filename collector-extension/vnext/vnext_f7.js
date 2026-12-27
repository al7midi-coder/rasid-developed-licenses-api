/* Rasid vNext — Feature 7: comprehensive permit-status sync.
   Center permit LISTS (3 sources, no details) -> authoritative complete snapshot -> compare vs Collector DB + Rasid DB
   -> Dry Run (changed / unchanged / missing sets, no writes) -> Apply (status fields only, then read-back verification).
   Rules: complete only when processed === authoritative target AND remaining === 0 for every source (no clamping);
   an empty Center status never blanks a DB value; "missing" licences are reported, never inserted (F5/F6 own inserts);
   licences present only in a DB ("absentFromCenter") are reported, never touched. */
(function(root){'use strict';
const R=()=>root.RasidVNext||{};
const STATUS_FIELD='حالة الرخصة',PREV_FIELD='حالة الرخصة السابقة',SYNC_FIELD='آخر تحديث من المركز',SYNC_BY='مصدر مزامنة الحالة';
const SORT_V2=['permitStartDate,DESC','requestId,DESC'];
const SORT_LEGACY=['excavationStartDate,DESC']; // live-verified: the legacy list rejects a requestId tie-break (HTTP 400) and its pages do not overlap
const PRIORITY=['ownerV2','coordinatorV2','legacy'];
const norm=v=>String(v??'').trim();
/** Comparison key only (the written value is always the Center's raw text): strips diacritics/tatweel, unifies alef/yaa/spaces. */
const statusKey=v=>norm(v).normalize('NFKC').replace(/[ً-ٰٟـ]/g,'').replace(/[أإآٱ]/g,'ا').replace(/ى/g,'ي').replace(/\s+/g,' ').toLowerCase();

/** F7 sources = the registry's feature-7 permit sources, list only (status is on the list row: no detail requests), stable sort. */
function sourceDefs({legacySort=SORT_LEGACY}={}){
  const reg=R().registry;
  return reg.features[7].map(key=>{const s=reg.sources[key];const sort=key==='legacy'?legacySort:SORT_V2;
    return {key,...s,feature:7,detail:Object.freeze({required:false}),sort,body:({page,pageSize})=>({...s.body({page,pageSize}),sort})};});
}
/** Strict completion rule evaluated from the raw per-source counters (job.status() clamps remaining, so it is NOT used). */
function completion(job){
  const problems=[];let target=0,processed=0;
  job.runs.forEach((run,i)=>{const s=run.snapshot();const rawRemaining=s.target-s.processed;target+=s.target;processed+=s.processed;
    if(!(s.target>0))problems.push({source:s.sourceId,code:'EMPTY_TARGET'});
    if(s.processed!==s.target)problems.push({source:s.sourceId,code:'PROCESSED_NE_TARGET',processed:s.processed,target:s.target});
    if(rawRemaining!==0)problems.push({source:s.sourceId,code:'REMAINING_NOT_ZERO',remaining:rawRemaining});
    if(run.state.refs.size!==s.processed)problems.push({source:s.sourceId,code:'REFS_MISMATCH',refs:run.state.refs.size,processed:s.processed});
    if((run.state.failedPages?.size||0)>0)problems.push({source:s.sourceId,code:'FAILED_PAGES',n:run.state.failedPages.size});});
  if(job.status!=='completed')problems.push({code:'JOB_NOT_COMPLETED',status:job.status});
  return {complete:problems.length===0,target,processed,remaining:target-processed,problems};
}
/** One Center status per licence. Same source: newest request (highest numeric rowId) wins. Across sources: disagreement => conflict (never auto-written). */
function buildSnapshot(job){
  const by=new Map();let rows=0,noStatus=0;
  job.runs.forEach((run,i)=>{const key=job.sourceKeys[i];
    for(const ref of run.state.refs.values()){rows++;const lic=norm(ref.licenseNumber);if(!lic)continue;
      const st=norm(ref.fields?.[STATUS_FIELD]);
      let e=by.get(lic);if(!e){e={licenseNumber:lic,perSource:new Map()};by.set(lic,e);}
      const cur=e.perSource.get(key);if(!cur||Number(ref.rowId)>Number(cur.rowId)||(Number.isNaN(Number(ref.rowId))&&String(ref.rowId)>String(cur.rowId)))e.perSource.set(key,{rowId:norm(ref.rowId),status:st,permitId:norm(ref.permitId)});}});
  const out=new Map(),conflicts=[];
  for(const [lic,e] of by){
    const vals=[...e.perSource.entries()].sort((a,b)=>PRIORITY.indexOf(a[0])-PRIORITY.indexOf(b[0])).filter(([,v])=>v.status);
    if(!vals.length){noStatus++;continue;}
    const distinct=new Set(vals.map(([,v])=>statusKey(v.status)));
    if(distinct.size>1){conflicts.push({licenseNumber:lic,statuses:vals.map(([k,v])=>({source:k,status:v.status}))});continue;}
    out.set(lic,{licenseNumber:lic,status:vals[0][1].status,sources:vals.map(([k])=>k),permitId:vals[0][1].permitId});
  }
  return {byLicence:out,conflicts,rows,noStatus,unique:by.size,allCenter:new Set(by.keys())};
}
/** Comparison stage (pure). collector/rasid: Map licence -> status string (absent key = licence not in that DB). */
function compare(center,{collector,rasid},allCenter=center){
  const changed=[],unchanged=[],missing=[],partialMissing=[];
  for(const [lic,c] of center){
    const inC=collector.has(lic),inR=rasid.has(lic);
    if(!inC&&!inR){missing.push({licenseNumber:lic,status:c.status});continue;}
    const targets=[];const from={};
    if(inC){from.collector=collector.get(lic);if(statusKey(from.collector)!==statusKey(c.status))targets.push('collector');}
    if(inR){from.rasid=rasid.get(lic);if(statusKey(from.rasid)!==statusKey(c.status))targets.push('rasid');}
    if(targets.length)changed.push({licenseNumber:lic,from,to:c.status,targets});else unchanged.push({licenseNumber:lic,status:c.status});
    if(!inC||!inR)partialMissing.push({licenseNumber:lic,missingIn:inC?'rasid':'collector'});
  }
  const absentFromCenter=[...new Set([...collector.keys(),...rasid.keys()])].filter(l=>!allCenter.has(l));
  return {changed,unchanged,missing,partialMissing,absentFromCenter};
}

/** io: {collector:{allNumbers()?->[lic] (optional), existing(nums)->Map(lic->record), putRows(rows,section)}, rasid:{statuses()->Map(lic->status), updateStatuses(items)->{success,failed,errors?}}} */
function createF7({jm,io,now=()=>Date.now()}){
  const state=new Map(); // jobId -> {plan, applied:Set per target}
  async function start({limits,known,legacySort}={}){
    const {jobId}=await jm.start({feature:7,sourceDefs:sourceDefs({legacySort}),limits,known});return jobId;
  }
  function job(jobId){const j=jm.jobs.get(jobId);if(!j)throw Object.assign(new Error('JOB_NOT_FOUND'),{code:'JOB_NOT_FOUND'});if(j.feature!==7)throw Object.assign(new Error('NOT_F7_JOB'),{code:'NOT_F7_JOB'});return j;}
  function status(jobId){const j=job(jobId);const c=completion(j);const base=jm.status(jobId);const st=state.get(jobId);
    return {...base,target:c.target,processed:c.processed,remaining:c.remaining,complete:c.complete,completion:c,stage:st?.applyResult?'applied':st?.plan?'planned':'collecting',plan:st?.plan?.counts||null,applied:st?.applyResult?{...st.applyResult,errors:undefined}:null};}
  /** Dry Run: comparison only, nothing is written. Refuses until the Center snapshot is complete. */
  async function plan(jobId){
    const j=job(jobId);const c=completion(j);
    if(!c.complete)throw Object.assign(new Error('NOT_COMPLETE'),{code:'NOT_COMPLETE',completion:c});
    const snap=buildSnapshot(j);
    const centerNums=[...snap.byLicence.keys()];
    const existing=await io.collector.existing(centerNums);
    const collector=new Map([...existing].map(([l,r])=>[String(l),norm(r?.detailsSummary?.[STATUS_FIELD])]));
    const rasid=await io.rasid.statuses();
    const allC=io.collector.allNumbers?await io.collector.allNumbers():null; // optional full licence list => also reports Collector-only licences
    for(const n of allC||[])if(!collector.has(String(n))&&!snap.allCenter.has(String(n)))collector.set(String(n),'');
    const cmp=compare(snap.byLicence,{collector,rasid},snap.allCenter);
    const counts={centerRows:snap.rows,centerUnique:snap.unique,comparable:snap.byLicence.size,changed:cmp.changed.length,unchanged:cmp.unchanged.length,missing:cmp.missing.length,
      partialMissing:cmp.partialMissing.length,sourceConflicts:snap.conflicts.length,noCenterStatus:snap.noStatus,absentFromCenter:cmp.absentFromCenter.length,
      toWriteCollector:cmp.changed.filter(x=>x.targets.includes('collector')).length,toWriteRasid:cmp.changed.filter(x=>x.targets.includes('rasid')).length};
    // every Center licence lands in exactly one bucket
    counts.accounted=counts.changed+counts.unchanged+counts.missing+counts.sourceConflicts+counts.noCenterStatus===counts.centerUnique;
    const p={jobId,dryRun:true,plannedAt:now(),counts,changed:cmp.changed,unchanged:cmp.unchanged,missing:cmp.missing,conflicts:snap.conflicts,absentFromCenter:cmp.absentFromCenter,partialMissing:cmp.partialMissing,existing};
    state.set(jobId,{plan:p,done:{collector:new Set(),rasid:new Set()}});
    return {ok:true,jobId,dryRun:true,counts,samples:{changed:cmp.changed.slice(0,5),missing:cmp.missing.slice(0,5),conflicts:snap.conflicts.slice(0,5),absentFromCenter:cmp.absentFromCenter.slice(0,5)}};
  }
  /** Apply: only the stored plan's `changed` set, status fields only; then read back and verify. Safe to re-run (writes only what is not done yet). */
  async function apply(jobId){
    const j=job(jobId);const st=state.get(jobId);if(!st?.plan)throw Object.assign(new Error('NO_DRY_RUN'),{code:'NO_DRY_RUN'});
    const c=completion(j);if(!c.complete)throw Object.assign(new Error('NOT_COMPLETE'),{code:'NOT_COMPLETE',completion:c});
    const {plan:p,done}=st;const stamp=new Date(now()).toISOString();const res={collector:{written:0,failed:0},rasid:{written:0,failed:0},errors:[]};
    // Collector DB: merge status over the existing record (never rebuilt from the list row), previous value kept for audit
    const cRows=p.changed.filter(x=>x.targets.includes('collector')&&!done.collector.has(x.licenseNumber));
    const bySection=new Map();
    for(const x of cRows){const e=p.existing.get(x.licenseNumber);if(!e){res.collector.failed++;continue;}
      const row={...e,detailsSummary:{...(e.detailsSummary||{}),[STATUS_FIELD]:x.to,[PREV_FIELD]:norm(e.detailsSummary?.[STATUS_FIELD]),[SYNC_FIELD]:stamp,[SYNC_BY]:'vnext-f7:'+jobId}};
      const sec=e.section||'';(bySection.get(sec)||bySection.set(sec,[]).get(sec)).push(row);}
    for(const [sec,rows] of bySection){for(let i=0;i<rows.length;i+=500){const part=rows.slice(i,i+500);
      try{await io.collector.putRows(part,sec);for(const r of part){done.collector.add(r.licenseNumber);res.collector.written++;}}
      catch(e){res.collector.failed+=part.length;res.errors.push({target:'collector',error:String(e?.message||e)});}}}
    // Rasid DB: status (+ previous + sync stamp) only
    const rRows=p.changed.filter(x=>x.targets.includes('rasid')&&!done.rasid.has(x.licenseNumber));
    for(let i=0;i<rRows.length;i+=200){const part=rRows.slice(i,i+200);
      try{const r=await io.rasid.updateStatuses(part.map(x=>({licenseNumber:x.licenseNumber,status:x.to,previousStatus:x.from.rasid,syncedAt:stamp,jobId})));
        const bad=new Set((r?.failedLicences||[]).map(String));
        for(const x of part){if(bad.has(x.licenseNumber))res.rasid.failed++;else{done.rasid.add(x.licenseNumber);res.rasid.written++;}}
        if(r?.errors?.length)res.errors.push(...r.errors.slice(0,5).map(e=>({target:'rasid',error:String(e)})));}
      catch(e){res.rasid.failed+=part.length;res.errors.push({target:'rasid',error:String(e?.message||e)});}}
    // read-back verification of every changed licence
    const nums=p.changed.map(x=>x.licenseNumber);const wantC=p.changed.filter(x=>x.targets.includes('collector')),wantR=p.changed.filter(x=>x.targets.includes('rasid'));
    const nowC=await io.collector.existing(nums);const nowR=await io.rasid.statuses();
    const mismatch=[...wantC.filter(x=>statusKey(nowC.get(x.licenseNumber)?.detailsSummary?.[STATUS_FIELD])!==statusKey(x.to)).map(x=>({licenseNumber:x.licenseNumber,target:'collector'})),
      ...wantR.filter(x=>statusKey(nowR.get(x.licenseNumber))!==statusKey(x.to)).map(x=>({licenseNumber:x.licenseNumber,target:'rasid'}))];
    const out={ok:res.collector.failed===0&&res.rasid.failed===0&&mismatch.length===0,jobId,appliedAt:now(),collector:res.collector,rasid:res.rasid,
      skipped:{unchanged:p.counts.unchanged,missing:p.counts.missing,sourceConflicts:p.counts.sourceConflicts,noCenterStatus:p.counts.noCenterStatus,absentFromCenter:p.counts.absentFromCenter},
      verified:mismatch.length===0,mismatch:mismatch.slice(0,20),errors:res.errors.slice(0,20)};
    st.applyResult=out;return out;
  }
  return {start,status,plan,apply,completion:id=>completion(job(id)),jobs:jm.jobs};
}
const api={createF7,sourceDefs,completion,buildSnapshot,compare,statusKey,SORT_V2,SORT_LEGACY,FIELDS:{STATUS_FIELD,PREV_FIELD,SYNC_FIELD}};
root.RasidVNext=Object.assign(root.RasidVNext||{},{f7:api,createF7});
if(typeof module!=='undefined'&&module.exports)module.exports=api;
})(typeof globalThis!=='undefined'?globalThis:this);
