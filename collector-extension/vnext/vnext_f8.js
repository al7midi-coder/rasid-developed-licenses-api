/* Rasid vNext — Feature 8 (encroachment reports). Self-contained: no load-time dependency, so it can be loaded BEFORE the registry.
   Sources: MY_REPORTS + PARTNER_REPORTS lists (GET, nested {data:{data,totalCount,totalPages}}) and one report DETAIL per report.
   Same reportNumber in both lists -> ONE record (union), but each list keeps its own authoritative target / processed / remaining (no clamping).
   No dependency/classification (the legacy flow has none). Persistence = Dry Run -> Apply against an injected, DEDICATED reports store
   (never the licences store: report numbers are not licence numbers). */
(function(root){'use strict';
const t=v=>String(v??'').trim();
const stdNested=r=>({rows:Array.isArray(r?.data?.data)?r.data.data:[],totalCount:Number(r?.data?.totalCount||0),totalPages:Number(r?.data?.totalPages||0)});
const permitNumber=info=>{if(info==null)return '';if(typeof info!=='object')return t(info);for(const k of ['requestId','permitNumber','permitRequestNumber','licenseNumber','id']){const v=info[k];if(v!=null&&t(v))return t(v);}return '';};
const LABEL={my:'بلاغاتي',partner:'بلاغات الجهات',both:'بلاغاتي + بلاغات الجهات'};
const sourceLabel=keys=>keys.includes('my')&&keys.includes('partner')?LABEL.both:keys.includes('my')?LABEL.my:LABEL.partner;
const encCoords=d=>{const l=(d?.data??d)?.locationInfo;const x=Number(l?.coordinateX),y=Number(l?.coordinateY);return Number.isFinite(x)&&Number.isFinite(y)&&x&&y?{lng:x,lat:y}:null;};
/** Detail -> structured part of the report record (+ a few Arabic columns). Journal-safe (JSON only); reportLog capped. */
function mapDetail(d){
  const x=d?.data??d??{};const ri=x.reportInfo||{},ci=x.complainantInfo||{},ei=x.encroachmentInfo||{},li=x.locationInfo||{};const st=ri.status||{};
  return {
    'رقم البلاغ':t(ri.id),'حالة البلاغ':t(st.nameAr),'تاريخ البلاغ':t(ri.createdAt),'وصف التعدي':t(ei.description),'الأثر':t(ei.impact),'تاريخ التعدي':t(ei.encroachmentDatetime),
    'الجهة المتعدية':t(ei.encroachmentPartnerName),'رقم الرخصة المرتبطة':permitNumber(ei.permitInfo),'المحافظة':t(li.governorateName),'الحي':t(li.neighborhoodName),'اسم الشارع':t(li.streetName),
    _d:{createdAt:t(ri.createdAt),statusId:Number(st.id||0)||null,statusName:t(st.nameAr),statusNameEn:t(st.nameEn),complainantName:t(ci.userName),complainantPhone:t(ci.phoneNumber),
      description:t(ei.description),impact:t(ei.impact),encroachmentDatetime:t(ei.encroachmentDatetime),encroachmentPartnerProfileId:ei.encroachmentPartnerProfileId??null,encroachmentPartnerName:t(ei.encroachmentPartnerName),
      permitNumber:permitNumber(ei.permitInfo),permitInfo:ei.permitInfo??null,
      attachments:Array.isArray(ei.attachments)?ei.attachments.map(a=>({name:t(a?.name),metaNumber:t(a?.metaNumber)})):[],
      governorate:t(li.governorateName),neighborhood:t(li.neighborhoodName),street:t(li.streetName),streetType:t(li.streetType),streetTypeCode:t(li.streetTypeCode),locationMapId:t(li.locationMapId),
      slaDueDate:x.slaDueDate??null,reportLog:Array.isArray(x.reportLog)?x.reportLog.slice(-50):[],actions:x.actions||{}}};
}
const listFields=r=>({createdAt:t(r?.createdAt),statusId:Number(r?.status?.id||0)||null,statusName:t(r?.status?.nameAr),ownerPartnerProfileId:r?.partnerProfileId??null,ownerPartnerName:t(r?.partnerName),
  encroachmentPartnerProfileId:r?.encroachmentPartnerProfileId??null,encroachmentPartnerName:t(r?.encroachmentPartnerName),encroachmentDate:t(r?.encroachmentDate),governorate:t(r?.governorate),neighborhood:t(r?.neighborhood),street:t(r?.street)});
const makeSource=(key,id,label,listKind)=>Object.freeze({id,feature:8,label,kind:'encroachment',authContext:'encroachments',method:'GET',pageBase:1,pageSizes:[100,50,20,8],maxConcurrency:4,timeoutMs:60000,
  query:({page,pageSize})=>`size=${pageSize}&page=${page}&sort=&partnerProfileId=&encroachmentPartnerProfileId=&governorateId=&neighborhoodId=&streetId=&statusId=`,
  path:`/gateway/encroachments-be/api/report/browse/${listKind}`,parse:stdNested,
  row:r=>{const n=t(r?.reportNumber);return {licenseNumber:n,rowId:n,permitId:'',srcKey:key,list:listFields(r)};},
  detail:Object.freeze({required:true,method:'GET',key:'rowId',maxConcurrency:8,fields:mapDetail,coordinates:encCoords,path:({rowId})=>`/gateway/encroachments-be/api/report/details/${encodeURIComponent(rowId)}`})});
const sources=Object.freeze({encMy:makeSource('my','enc-my','My reports','MY_REPORTS'),encPartner:makeSource('partner','enc-partner','Partner reports','PARTNER_REPORTS')});
const sourceDefs=()=>Object.keys(sources).map(key=>({key,...sources[key]}));
const lookupStatusRequest=()=>({method:'GET',url:'/gateway/encroachments-be/api/lookup/STATUS'});
const mediaRequest=metaNumber=>({method:'GET',url:`/gateway/encroachments-be/api/report/media/${encodeURIComponent(t(metaNumber))}`});

/** Engine wrapper for the DETAIL engine only: a report present in both lists is fetched once (concurrent + later), failures are never cached. */
function withDetailMemo(engine,{max=50000}={}){
  const memo=new Map();let hits=0;
  const isDetail=u=>/\/report\/details\//.test(String(u||''));
  return {...engine,memo,reset:()=>{memo.clear();hits=0;},hits:()=>hits,
    async call(req,ctx){
      if(!isDetail(req?.url))return engine.call(req,ctx);
      for(let a=0;a<2;a++){
        let p=memo.get(req.url);
        if(p){hits++;}else{p=engine.call(req,ctx);if(memo.size<max)memo.set(req.url,p);p.catch(()=>{if(memo.get(req.url)===p)memo.delete(req.url);});}
        try{return await p;}catch(e){if(e?.code==='STOPPED'&&!ctx?.stopped?.()&&a===0)continue;throw e;}
      }
    }};
}

/** Union of both lists by reportNumber. parts: [{src, refs:Map, details:Map}] -> records in the legacy FEATURE8 record shape. */
function buildRecords({jobId,parts}){
  const by=new Map();let rows=0;
  for(const {src,refs,details} of parts){
    for(const [k,ref] of refs){rows++;const n=t(ref.licenseNumber);if(!n)continue;
      const d=details?.get(k)||{};let r=by.get(n);
      if(!r){r={reportNumber:n,sourceKeys:[],lists:{},detail:null,coords:null,detailError:''};by.set(n,r);}
      const sk=ref.srcKey||(src.id==='enc-my'?'my':'partner');if(!r.sourceKeys.includes(sk))r.sourceKeys.push(sk);r.lists[sk]=ref.list||{};
      if(d.ok&&!r.detail){r.detail=d.fields?._d||null;r.coords=d.coords||null;r.cols=d.fields;}
      else if(d.ok===false&&!r.detail)r.detailError=d.error||'DETAIL_FAILED';
      else if(!d.ok&&d.ok!==false&&!r.detail)r.detailError=r.detailError||'DETAIL_MISSING';}
  }
  const out=[];
  for(const r of by.values()){
    const L=r.lists.my||r.lists.partner||{},D=r.detail||{};const ok=Boolean(r.detail);
    const rec={reportNumber:r.reportNumber,source:sourceLabel(r.sourceKeys),sourceKeys:[...r.sourceKeys].sort(),createdAt:D.createdAt||L.createdAt||'',statusId:D.statusId??L.statusId??null,statusName:D.statusName||L.statusName||'',statusNameEn:D.statusNameEn||'',
      complainantName:D.complainantName||'',complainantPhone:D.complainantPhone||'',description:D.description||'',impact:D.impact||'',encroachmentDatetime:D.encroachmentDatetime||L.encroachmentDate||'',
      ownerPartnerProfileId:L.ownerPartnerProfileId??null,ownerPartnerName:L.ownerPartnerName||'',encroachmentPartnerProfileId:D.encroachmentPartnerProfileId??L.encroachmentPartnerProfileId??null,encroachmentPartnerName:D.encroachmentPartnerName||L.encroachmentPartnerName||'',
      permitNumber:D.permitNumber||'',permitInfo:D.permitInfo??null,attachments:D.attachments||[],governorate:D.governorate||L.governorate||'',neighborhood:D.neighborhood||L.neighborhood||'',street:D.street||L.street||'',
      streetType:D.streetType||'',streetTypeCode:D.streetTypeCode||'',locationMapId:D.locationMapId||'',longitude:r.coords?r.coords.lng:null,latitude:r.coords?r.coords.lat:null,
      slaDueDate:D.slaDueDate??null,reportLog:D.reportLog||[],actions:D.actions||{},detailCollected:ok,_collectorJobId:jobId};
    if(!ok)rec.detailError=r.detailError||'DETAIL_MISSING';
    out.push(rec);
  }
  return {records:out,rows,unique:out.length,overlap:rows-out.length};
}
const COMPARE=['statusId','statusName','description','impact','encroachmentDatetime','permitNumber','longitude','latitude','governorate','neighborhood','street','ownerPartnerName','encroachmentPartnerName','source'];
const attKey=r=>(r.attachments||[]).map(a=>a.metaNumber).join(',');
const blank=v=>v===undefined||v===null||t(v)===''||(typeof v==='number'&&Number.isNaN(v));
/** Never blank what the store already has (a failed/partial detail must not erase a good record). */
function mergeOver(existing,inc){const o={...existing};for(const [k,v] of Object.entries(inc)){if(Array.isArray(v)){if(v.length||!Array.isArray(o[k]))o[k]=v;}else if(!blank(v))o[k]=v;else if(!(k in o))o[k]=v;}
  if(inc.detailCollected||existing.detailCollected)o.detailCollected=true;if(o.detailCollected)delete o.detailError;return o;}
function plan(records,existing){
  const res={inserted:[],updated:[],unchanged:[],conflicts:[]};const merged=[];
  for(const r of records){const e=existing.get(r.reportNumber);
    if(!e){res.inserted.push({reportNumber:r.reportNumber});merged.push(r);continue;}
    const m=mergeOver(e,r);const diff=COMPARE.filter(k=>t(m[k])!==t(e[k]));if(attKey(m)!==attKey(e))diff.push('attachments');
    if((m.reportLog||[]).length!==(e.reportLog||[]).length)diff.push('reportLog');
    diff.length?res.updated.push({reportNumber:r.reportNumber,fields:diff}):res.unchanged.push({reportNumber:r.reportNumber});merged.push(m);}
  return {counts:{total:records.length,inserted:res.inserted.length,updated:res.updated.length,unchanged:res.unchanged.length,conflicts:0},...res,merged};
}
async function apply({planResult,io,jobId,batch=500,session}){
  const todo=new Set([...planResult.inserted,...planResult.updated].map(x=>x.reportNumber));const rows=planResult.merged.filter(r=>todo.has(r.reportNumber));
  const before=await io.countReports();let written=0;
  for(let i=0;i<rows.length;i+=batch){const part=rows.slice(i,i+batch);await io.putReports(part);written+=part.length;}
  if(session&&io.registerSession)await io.registerSession(jobId,session);
  const after=await io.countReports();return {written,before,after,delta:after-before,skippedUnchanged:planResult.unchanged.length};
}

const partsOf=job=>job.runs.map((run,i)=>({src:job.srcs[i],refs:run.state.refs,details:job.details[job.srcs[i].id]}));
/** Completion rule: per list processed == authoritative target, remaining 0 (never clamped); every unique report detail-collected. */
function completion(jm,jobId){
  const st=jm.status(jobId);if(!st.ok)return {ok:false,problems:[{code:'JOB_NOT_FOUND'}]};const job=jm.jobs.get(jobId);const problems=[];
  const lists=st.sources.map(s=>{
    if(s.processed!==s.target||s.remaining!==0)problems.push({source:s.sourceId,code:s.processed>s.target?'LIST_OVERSHOOT':'LIST_INCOMPLETE',processed:s.processed,target:s.target});
    if(s.failed>0||s.errors>0)problems.push({source:s.sourceId,code:'LIST_PAGES_FAILED',failed:s.errors});
    const d=s.details;if(!d||d.failed>0||d.processed!==d.target)problems.push({source:s.sourceId,code:'DETAILS_INCOMPLETE',processed:d?.processed,target:d?.target,failed:d?.failed});
    return {sourceId:s.sourceId,target:s.target,processed:s.processed,remaining:s.remaining,details:d?{target:d.target,processed:d.processed,failed:d.failed}:null};});
  const union=new Set();job.runs.forEach(r=>{for(const ref of r.state.refs.values())union.add(ref.licenseNumber);});
  const target=lists.reduce((a,l)=>a+l.target,0),processed=lists.reduce((a,l)=>a+l.processed,0);
  if(processed!==target)problems.push({code:'TARGET_MISMATCH',processed,target});
  if(st.status!=='completed')problems.push({code:'JOB_NOT_COMPLETED',status:st.status});
  return {ok:problems.length===0,problems,authoritativeTarget:target,processed,remaining:Math.max(0,target-processed),uniqueReports:union.size,overlap:processed-union.size,lists};
}
function persistInput(jm,jobId,{allowPartial=false}={}){
  const job=jm.jobs.get(jobId);if(!job)throw Object.assign(new Error('JOB_NOT_FOUND'),{code:'JOB_NOT_FOUND'});
  const c=completion(jm,jobId);if(!c.ok&&!allowPartial)throw Object.assign(new Error('F8_INCOMPLETE'),{code:'F8_INCOMPLETE',problems:c.problems});
  return {...buildRecords({jobId,parts:partsOf(job)}),completion:c};
}
async function persistPlan(jm,jobId,io,opts={}){
  const inp=persistInput(jm,jobId,opts);const existing=await io.existingReports(inp.records.map(r=>r.reportNumber));const pl=plan(inp.records,existing);
  const job=jm.jobs.get(jobId);job.f8persist={records:inp.records,plan:pl,completion:inp.completion};
  return {ok:true,jobId,dryRun:true,counts:pl.counts,rows:inp.rows,uniqueReports:inp.unique,overlap:inp.overlap,completion:inp.completion,sample:{inserted:pl.inserted.slice(0,5),updated:pl.updated.slice(0,5)}};
}
async function persistApply(jm,jobId,io){
  const job=jm.jobs.get(jobId);if(!job?.f8persist)throw Object.assign(new Error('NO_DRY_RUN'),{code:'NO_DRY_RUN'});
  const c=job.f8persist.completion;
  const out=await apply({planResult:job.f8persist.plan,io,jobId,session:{encroachmentCollection:true,createdAt:job.startedAt,status:c.ok?'completed':'partial',vnext:true,authoritativeTarget:c.authoritativeTarget,processedRecords:c.processed,uniqueReports:c.uniqueReports}});
  job.f8persisted=out;return {ok:true,jobId,...out};
}
/** Platform read (FEATURE8_READ contract): paged records of a finished plan/build. */
function readPage(jm,jobId,offset=0,limit=500){
  const job=jm.jobs.get(jobId);const recs=job?.f8persist?.records||(job?persistInput(jm,jobId,{allowPartial:true}).records:null);if(!recs)return {ok:false,error:'JOB_NOT_FOUND'};
  const o=Math.max(0,Number(offset)||0),l=Math.max(1,Math.min(1000,Number(limit)||500));const rows=recs.slice(o,o+l);
  return {ok:true,jobId,rows,total:recs.length,offset:o,nextOffset:o+rows.length,done:o+rows.length>=recs.length};
}
/** FEATURE8_STATUS-compatible view over the vNext status (so the existing platform UI keeps working). */
function legacyStatus(jm,jobId){
  const st=jm.status(jobId);if(!st.ok)return st;const c=completion(jm,jobId);const list={};
  st.sources.forEach(s=>{const k=s.sourceId==='enc-my'?'my':'partner';list[k]={total:s.target,pages:s.pages,completedPages:s.completedPages,failedPages:s.errors,pageSize:s.pageSize,uniqueReports:s.uniqueLicences,detailsCompleted:s.details?.processed||0};});
  const dT=st.sources.reduce((a,s)=>a+(s.details?.target||0),0),dP=st.sources.reduce((a,s)=>a+(s.details?.processed||0),0),dF=st.sources.reduce((a,s)=>a+(s.details?.failed||0),0);
  const fin=['completed','partial','failed','stopped','stale'].includes(st.status);
  return {ok:true,jobId,status:st.status==='completed'&&c.ok?'completed':fin?(st.status==='failed'?'failed':'partial'):'running',vnextStatus:st.status,phase:st.phase,list,uniqueReports:c.uniqueReports,overlap:c.overlap,
    authoritativeTarget:c.authoritativeTarget,processed:c.processed,remaining:c.remaining,detailTotal:dT,detailCompleted:dP,detailFailed:dF,detailRemaining:Math.max(0,dT-dP),
    listFailedPages:st.sources.reduce((a,s)=>a+s.errors,0),unexplained:c.problems.length,problems:c.problems,startedAt:st.startedAt,updatedAt:st.updatedAt};
}
const start=(jm,{limits,known}={})=>jm.start({feature:8,sourceDefs:sourceDefs(),limits,known});
const api={sources,sourceDefs,mapDetail,encCoords,permitNumber,stdNested,withDetailMemo,buildRecords,plan,apply,completion,persistInput,persistPlan,persistApply,readPage,legacyStatus,start,lookupStatusRequest,mediaRequest};
root.RasidVNext=Object.assign(root.RasidVNext||{},{f8:api});
if(typeof module!=='undefined'&&module.exports)module.exports=api;
})(typeof globalThis!=='undefined'?globalThis:this);
