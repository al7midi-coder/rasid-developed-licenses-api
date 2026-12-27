/* Rasid vNext — Persistence Engine. Separate stage after classification. Always plan (dry run) first; apply only a plan.
   Writes go through injected IO (IndexedDB putRows in the SW); sheet sync stays the existing "Add" action. */
(function(root){'use strict';
const norm=v=>String(v??'').trim();
const IDENTITY=['permitId'];                         // a different value for these on an existing licence = conflict, never silent overwrite
const COMPARE=['إحداثيات الموقع','التبعية','سبب التصنيف','المسافة (م)','حالة الرخصة','requestNumber'];
function buildRecords({feature,jobId,source,refs,details,classification}){
  // refs: Map rowKey->ref ; details: Map rowKey->{ok,coords,fields} ; classification: Map licence->result (one result per licence/row)
  const byLicence=new Map();let rows=0,duplicateRows=0;
  for(const [k,ref] of refs){rows++;
    const lic=norm(ref.licenseNumber);if(!lic)continue;
    const d=details?.get(k)||{};const cl=classification?.get(k)||{};
    let rec=byLicence.get(lic);
    if(!rec){rec={licenseNumber:lic,requestNumber:norm(ref.rowId),permitId:norm(ref.permitId),requestIds:[norm(ref.rowId)],coords:d.coords||null,fields:{...(ref.fields||{}),...(d.fields||{})},classification:cl,detailOk:d.ok!==false};byLicence.set(lic,rec);}
    else{duplicateRows++;rec.requestIds.push(norm(ref.rowId));if(Number(ref.rowId)>Number(rec.requestNumber)){rec.requestNumber=norm(ref.rowId);}
      if(!rec.coords&&d.coords){rec.coords=d.coords;rec.classification=cl;}}
  }
  const out=[];
  for(const rec of byLicence.values()){
    const s={...rec.fields};
    s['رقم الرخصة']=rec.licenseNumber;
    if(rec.coords)s['إحداثيات الموقع']=`${rec.coords.lat}, ${rec.coords.lng}`;
    if(rec.classification?.dependency){s['التبعية']=rec.classification.dependency;s['سبب التصنيف']=rec.classification.reason||'';if(rec.classification.distance!=null)s['المسافة (م)']=rec.classification.distance;if(rec.classification.manual){s._manualOverride=true;s['سبب التصنيف']='تصنيف يدوي';}if(rec.classification.department)s['اسم الإدارة']=rec.classification.department;if(rec.classification.matchedLayer)s['المسار المطابق']=rec.classification.matchedLayer;}
    s['مصدر الرخصة']=feature===6?'رخصة طارئة':(s['مصدر الرخصة']||'');
    out.push({licenseNumber:rec.licenseNumber,requestNumber:rec.requestNumber,permitId:rec.permitId,requestIds:rec.requestIds,
      licenseType:feature===6?'ترخيص طارئ':'',emergency:feature===6,detailCollected:rec.detailOk&&Boolean(rec.coords),
      sources:[{id:source.id,version:'developed',section:source.kind==='emergency'?'emergency':'permits',persona:'default'}],
      section:`developed:${source.kind==='emergency'?'emergency':'permits'}:default`,detailsSummary:s,_collectorJobId:jobId});
  }
  return {records:out,rows,duplicateRows,unique:out.length};
}
/** Dry run: decide insert/update/unchanged/conflict per licence against the existing store. No writes. */
function plan(records,existing,{isManual=e=>Boolean(e?._manualOverride||e?.detailsSummary?._manualOverride)}={}){
  const res={inserted:[],updated:[],unchanged:[],conflicts:[],manualProtected:[]};
  for(const r of records){
    const e=existing.get(r.licenseNumber);
    if(!e){res.inserted.push({licenseNumber:r.licenseNumber});continue;}
    const conflict=IDENTITY.filter(k=>norm(e[k])&&norm(r[k])&&norm(e[k])!==norm(r[k]));
    if(conflict.length){res.conflicts.push({licenseNumber:r.licenseNumber,fields:conflict,existing:conflict.map(k=>norm(e[k])),incoming:conflict.map(k=>norm(r[k]))});continue;}
    const diff=[];const ed=e.detailsSummary||{};
    for(const k of COMPARE){const inc=k==='requestNumber'?norm(r.requestNumber):norm(r.detailsSummary[k]);const old=k==='requestNumber'?norm(e.requestNumber):norm(ed[k]);if(inc&&inc!==old)diff.push(k);}
    if(isManual(e)&&diff.includes('التبعية')){res.manualProtected.push({licenseNumber:r.licenseNumber,existing:norm(ed['التبعية']),incoming:norm(r.detailsSummary['التبعية'])});diff.splice(diff.indexOf('التبعية'),1);}
    // enrichment: incoming non-empty values fill missing/placeholder cells of the stored record (never blank out stored values)
    const bad=v=>{const t=norm(v);return !t||t==='[object Object]';};let enriched=false;const merged={...ed};
    for(const [k,v] of Object.entries(r.detailsSummary||{})){if(k.startsWith('_')||bad(v))continue;if(bad(ed[k])){merged[k]=v;enriched=true;}else if(k==='نوع الحفر'&&norm(ed[k])==='[object Object]'){merged[k]=v;enriched=true;}}
    r.detailsSummary={...merged,...Object.fromEntries(Object.entries(r.detailsSummary||{}).filter(([k,v])=>COMPARE.includes(k)&&!bad(v)))};
    if(enriched&&!diff.includes('تفاصيل'))diff.push('تفاصيل');
    diff.length?res.updated.push({licenseNumber:r.licenseNumber,fields:diff}):res.unchanged.push({licenseNumber:r.licenseNumber});
  }
  return {counts:{total:records.length,inserted:res.inserted.length,updated:res.updated.length,unchanged:res.unchanged.length,conflicts:res.conflicts.length,manualProtected:res.manualProtected.length},...res};
}
/** Apply: only inserted + updated (never conflicts / unchanged). Returns before/after counts from injected counters. */
async function apply({records,planResult,io,jobId,batch=500,session,onProgress}){
  const todo=new Set([...planResult.inserted,...planResult.updated].map(x=>x.licenseNumber));
  const rows=records.filter(r=>todo.has(r.licenseNumber)).map(r=>{const p=planResult.manualProtected.find(m=>m.licenseNumber===r.licenseNumber);const row={...r};if(p){row.detailsSummary={...row.detailsSummary};delete row.detailsSummary['التبعية'];}return row;});
  const before=await io.count();try{onProgress&&onProgress(0,rows.length);}catch{}
  let written=0;for(let i=0;i<rows.length;i+=batch){const part=rows.slice(i,i+batch);await io.putRows(part,part[0].section);written+=part.length;try{onProgress&&onProgress(written,rows.length);}catch{}}
  if(session&&io.registerSession)await io.registerSession(jobId,session);
  const after=await io.count();
  return {written,before,after,delta:after-before,skippedConflicts:planResult.conflicts.length,skippedUnchanged:planResult.unchanged.length};
}
const api={buildRecords,plan,apply};
root.RasidVNext=Object.assign(root.RasidVNext||{},{persistence:api});
if(typeof module!=='undefined'&&module.exports)module.exports=api;
})(typeof globalThis!=='undefined'?globalThis:this);
