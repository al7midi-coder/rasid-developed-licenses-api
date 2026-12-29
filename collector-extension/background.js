try{importScripts('worker_supervisor.js');}catch(e){console.error('worker supervisor unavailable',e);}
const DB_NAME='RasidLicenseCollectorDB';
const DB_VER=3;
function dbOpen(){return new Promise((resolve,reject)=>{
  const r=indexedDB.open(DB_NAME,DB_VER);
  r.onupgradeneeded=()=>{
    const db=r.result;
    if(!db.objectStoreNames.contains('licenses')){
      const s=db.createObjectStore('licenses',{keyPath:'licenseNumber'});
      s.createIndex('section','section',{unique:false});
    }
    if(!db.objectStoreNames.contains('details'))db.createObjectStore('details',{keyPath:'id'});
    if(!db.objectStoreNames.contains('progress'))db.createObjectStore('progress',{keyPath:'id'});
  };
  r.onsuccess=()=>resolve(r.result);
  r.onerror=()=>reject(r.error);
});}
async function putRows(rows,section){const db=await dbOpen();return new Promise((res,rej)=>{const tx=db.transaction('licenses','readwrite');const s=tx.objectStore('licenses');const now=new Date().toISOString();for(const row of rows){if(!row.licenseNumber)continue;const rq=s.get(String(row.licenseNumber));rq.onsuccess=()=>{const old=rq.result||{};const entries=[...(old.sources||[]),...(row.sources||[]),...(row.source?[row.source]:[])];const sourceMap=new Map();for(const x of entries){if(!x)continue;const v=typeof x==='string'?{id:x}:x;sourceMap.set(String(v.id||v.sourceId||JSON.stringify(v)),v);}const incomingJob=String(row._collectorJobId||'');const oldJob=String(old._collectorJobId||'');const incomingStage=Number(row._collectorStage||0);const oldStage=Number(old._collectorStage||0);let finalStage=incomingStage||oldStage;if(incomingJob&&oldJob===incomingJob&&oldStage===1&&incomingStage===2)finalStage=1;s.put({...old,...row,_collectorJobId:incomingJob||oldJob,_collectorStage:finalStage||undefined,sources:[...sourceMap.values()],licenseNumber:String(row.licenseNumber),section:section||old.section||'غير محدد',firstCollectedAt:old.firstCollectedAt||now,lastSeenAt:now});};}tx.oncomplete=()=>res(true);tx.onerror=()=>rej(tx.error);});}
async function allLicenses(){const db=await dbOpen();return new Promise((res,rej)=>{const tx=db.transaction('licenses','readonly');const r=tx.objectStore('licenses').getAll();r.onsuccess=()=>res(r.result||[]);r.onerror=()=>rej(r.error);});}
async function count(){const db=await dbOpen();return new Promise((res,rej)=>{const tx=db.transaction('licenses','readonly');const r=tx.objectStore('licenses').count();r.onsuccess=()=>res(r.result||0);r.onerror=()=>rej(r.error);});}
function validCoordText(v){
  return /^(?:2\d\.\d{3,},\s*4\d\.\d{3,}|4\d\.\d{3,},\s*2\d\.\d{3,})$/u.test(String(v||'').trim());
}
function validStreetText(v){
  const t=String(v||'').trim();
  return !!t && !/^(عرض|اسم الشارع|عرض الشارع)$/u.test(t);
}
function sourceRank(d){
  const s=String(d?._source||d?._sourceMeta?.id||'');
  if(/management/.test(s))return 4;
  if(/permits/.test(s))return 3;
  if(/direct-api/.test(s))return 2;
  return 1;
}

function legacyFieldRank(details,field){
  const src=String(details?._source||details?._sourceMeta?.id||'');
  const isPermits=src==='v1-permits'||/v1-permits|legacy.*permits|permit/i.test(src);
  const isManagement=src==='v1-management'||/v1-management|legacy.*management|flow/i.test(src);

  if(isPermits){
    if([
      'اسم المقاول','مدة الرخصة','تاريخ إصدار الرخصة','تاريخ نهاية الرخصة','حالة الرخصة',
      'اسم الجهة المشرفة','اسم الاستشاري','طول الرخصة','عرض المسار','عمق المسار',
      'حجم الحفرية','نوع الحفر','المختبر','اسم الشارع','الحي','البلدية',
      'إحداثيات الموقع','نوع الخدمة الفرعية','نوع الخدمة','وصف طريقة الحفر',
      'اسم القطاع','اسم المشروع'
    ].includes(field))return 100;

    if(field==='الجهات الحاضرة')return 90;
    return 65;
  }

  if(isManagement){
    if([
      'رقم أمر الإغلاق','تاريخ طلب الإغلاق','حالة طلب الإغلاق','تاريخ الإغلاق الأولي','انتهاء فترة المعالجة',
      'متاح للإغلاق خلال - تاريخ ووقت','تاريخ بداية فترة الضمان','تاريخ نهاية فترة الضمان','المتبقي على فترة الضمان'
    ].includes(field))return 100;

    if(field==='الجهات الحاضرة')return 100;
    return 75;
  }

  return sourceRank(details)*10;
}

function mergeSourceIds(old,incoming,merged){
  const ids=new Set();
  const add=x=>{if(x)ids.add(String(x));};

  const collect=d=>{
    add(d?._source);
    add(d?._sourceMeta?.id);
    for(const x of (Array.isArray(d?._sourceIds)?d._sourceIds:[]))add(x);
  };
  collect(old);collect(incoming);

  merged._sourceIds=[...ids];
  merged._legacyMergedFromBoth=
    ids.has('v1-management')&&ids.has('v1-permits');
}

function mergeDetailFields(oldD,newD){
  const old=oldD&&typeof oldD==='object'?oldD:{};
  const incoming=newD&&typeof newD==='object'?newD:{};
  const merged={...old};

  const alwaysUpdate=new Set([
    'حالة الرخصة','حالة طلب الإغلاق','تاريخ طلب الإغلاق','تاريخ الإغلاق الأولي','انتهاء فترة المعالجة',
    'متاح للإغلاق خلال - تاريخ ووقت','تاريخ بداية فترة الضمان','تاريخ نهاية فترة الضمان','المتبقي على فترة الضمان'
  ]);

  const isEmpty=v=>v===undefined||v===null||String(v).trim()==='';
  const isNoBan=v=>String(v||'').trim()==='لايوجد';

  for(const [k,v] of Object.entries(incoming)){
    if(k.startsWith('_'))continue;
    if(isEmpty(v))continue;

    const ov=merged[k];

    // A missing field is always completed from the other source.
    if(isEmpty(ov)){
      merged[k]=v;
      continue;
    }

    // Status/timer/warranty fields are refreshed from their strongest current source.
    if(alwaysUpdate.has(k)){
      if(legacyFieldRank(incoming,k)>=legacyFieldRank(old,k))merged[k]=v;
      continue;
    }

    // Coordinates: only valid coordinates may replace a value.
    if(k==='إحداثيات الموقع'){
      if(validCoordText(v) && (!validCoordText(ov) || legacyFieldRank(incoming,k)>legacyFieldRank(old,k))){
        merged[k]=v;
      }
      continue;
    }

    // Street: do not replace a valid street with a weak/generic value.
    if(k==='اسم الشارع'){
      if(validStreetText(v) && (!validStreetText(ov) || legacyFieldRank(incoming,k)>legacyFieldRank(old,k))){
        merged[k]=v;
      }
      continue;
    }

    // Ban supervisor: an actual name is stronger than "لايوجد".
    if(k==='الجهات الحاضرة'){
      if(isNoBan(ov) && !isNoBan(v)){
        merged[k]=v;
      }else if(!isNoBan(ov) && isNoBan(v)){
        // preserve actual supervisor name
      }else if(legacyFieldRank(incoming,k)>legacyFieldRank(old,k)){
        merged[k]=v;
      }
      continue;
    }

    // For conflicts, use the source that is authoritative for this field.
    const inRank=legacyFieldRank(incoming,k);
    const oldRank=legacyFieldRank(old,k);
    if(inRank>oldRank)merged[k]=v;
  }

  mergeSourceIds(old,incoming,merged);

  // Keep the latest concrete source as metadata, while _sourceIds preserves both.
  if(incoming?._source)merged._source=incoming._source;
  if(incoming?._sourceMeta)merged._sourceMeta=incoming._sourceMeta;

  const required=EXPORT_DETAIL_FIELDS;
  merged._coverage={
    found:required.filter(k=>merged[k]!==''&&merged[k]!=null).length,
    required:required.length
  };
  return merged;
}

function mergeCollectorRecord_(oldRow,newRow){
  const old=oldRow&&typeof oldRow==='object'?oldRow:{};
  const incoming=newRow&&typeof newRow==='object'?newRow:{};
  const merged={...old};
  const empty=v=>v===undefined||v===null||(typeof v==='string'&&!v.trim())||(Array.isArray(v)&&!v.length)||(typeof v==='object'&&!Array.isArray(v)&&!Object.keys(v).length);
  for(const [key,value] of Object.entries(incoming)){
    if(empty(value))continue;
    if(key==='detailsSummary'&&value&&typeof value==='object')merged[key]=mergeDetailFields(old.detailsSummary||{},value);
    else if(empty(merged[key]))merged[key]=value;
    else if(['requestStatus','lastSeenAt','_collectorJobId','_collectorStage'].includes(key))merged[key]=value;
  }
  return merged;
}

async function saveDetails(details,page,licenseNumberHint){
  const inferred=licenseNumberHint||details['رقم الرخصة']||details['رقم الرخصه']||details.licenseNumber||details.requestNumber||('detail-'+Date.now());
  const licenseNumber=String(inferred);
  const db=await dbOpen();
  return new Promise((res,rej)=>{
    const tx=db.transaction(['details','licenses'],'readwrite');
    const dstore=tx.objectStore('details');
    const lstore=tx.objectStore('licenses');
    const dr=dstore.get(licenseNumber);

    dr.onsuccess=()=>{
      const oldRec=dr.result||{};
      const merged=mergeDetailFields(oldRec.details||{},details||{});
      const cov=merged._coverage||{};
      const found=Number(cov.found||0), required=Number(cov.required||26), complete=found>=required;

      dstore.put({
        ...oldRec,
        id:licenseNumber,
        licenseNumber,
        details:merged,
        page:page||oldRec.page,
        coverage:{found,required},
        detailComplete:complete,
        updatedAt:new Date().toISOString()
      });

      if(/^\d+$/.test(licenseNumber)){
        const lr=lstore.get(licenseNumber);
        lr.onsuccess=()=>{
          const oldL=lr.result||{};
          lstore.put({
            ...oldL,
            licenseNumber,
            detailCollected:complete,
            detailCoverage:{found,required},
            lastDetailAt:new Date().toISOString(),
            detailsSummary:merged
          });
        };
      }
      tx._result={complete,found,required,details:merged};
    };

    tx.oncomplete=()=>res(tx._result||{complete:false,found:0,required:26});
    tx.onerror=()=>rej(tx.error);
  });
}

const CORE_EXPORT_FIELDS=[
  'رقم الرخصة','اسم المقاول','رقم أمر الإغلاق','مدة الرخصة','تاريخ إصدار الرخصة',
  'تاريخ نهاية الرخصة','حالة الرخصة','اسم الجهة المشرفة','اسم الاستشاري','اسم المشروع',
  'طول الرخصة','عرض المسار','عمق المسار','حجم الحفرية','نوع الحفر','المختبر',
  'اسم الشارع','الحي','البلدية','إحداثيات الموقع','الجهات الحاضرة',
  'نوع الخدمة الفرعية','نوع الخدمة','تاريخ طلب الإغلاق','حالة طلب الإغلاق',
  'انتهاء فترة المعالجة','تاريخ بداية فترة الضمان','تاريخ نهاية فترة الضمان','المتبقي على فترة الضمان',
  'وصف طريقة الحفر','اسم القطاع','النسخة','التبعية','الادارة','الحالة','السبب'
];
// v0.24.30: الأعمدة الـ37 الأساسية لا يتغير ترتيبها. أي معلومة إضافية تضاف بعدها فقط.
const EXTRA_EXPORT_FIELDS=[
  'تاريخ الإغلاق الأولي','متاح للإغلاق خلال - تاريخ ووقت','اسم المعالج','وصف العمل',
  'مصدر الرخصة','مصدر اسم الاستشاري','مرشحات اسم الاستشاري',
  'مصدر اسم المشروع','مرشحات اسم المشروع / وصف العمل',
  'مصدر انتهاء فترة المعالجة','مرشحات انتهاء فترة المعالجة',
  'حالة اكتمال البيانات','الحقول الناقصة','آخر تحديث من المركز',
  'RAW English Fields','RAW English Field Count','RAW English Sources',
  'RAW API Trace JSON'
];
const EXPORT_DETAIL_FIELDS=[...CORE_EXPORT_FIELDS,...EXTRA_EXPORT_FIELDS];

// v0.24.31 Diagnostic Raw Trace: retain scalar API values whose JSON path contains
// English/Latin field names. These diagnostics are appended only after the fixed 37 columns.
// No auth headers, cookies, tokens or request metadata are included.
function collectRawEnglishFields_(root, sourceLabel='API', maxItems=220){
  const out=[];
  const seen=new WeakSet();
  const isScalar=v=>v===null || ['string','number','boolean'].includes(typeof v);
  const safeVal=v=>String(v??'').replace(/\s+/g,' ').trim().slice(0,500);
  const walk=(node,path,depth)=>{
    if(out.length>=maxItems || depth>8 || node==null)return;
    if(isScalar(node)){
      if(path && /[A-Za-z]/.test(path)){
        const val=safeVal(node);
        if(val && !/(authorization|token|cookie|secret|password|bearer)/i.test(path)) out.push(`${sourceLabel}.${path}=${val}`);
      }
      return;
    }
    if(typeof node!=='object')return;
    if(seen.has(node))return; seen.add(node);
    if(Array.isArray(node)){
      for(let i=0;i<Math.min(node.length,25)&&out.length<maxItems;i++) walk(node[i],`${path}[${i}]`,depth+1);
      return;
    }
    for(const [k,v] of Object.entries(node)){
      if(out.length>=maxItems)break;
      if(/^(?:authorization|token|accessToken|refreshToken|cookie|password|secret)$/i.test(k))continue;
      const np=path?`${path}.${k}`:k;
      walk(v,np,depth+1);
    }
  };
  walk(root,'',0);
  return [...new Set(out)];
}

// v0.24.32 Temporary API trace: capture every scalar value visible in the API trees
// (Arabic or English field names) together with its exact JSON path. Diagnostic only.
// Authentication/session material is explicitly excluded.
function collectRawApiTrace_(root, sourceLabel='API', maxItems=1500){
  const out=[];
  const seen=new WeakSet();
  const blocked=/(authorization|token|access[_-]?token|refresh[_-]?token|cookie|set-cookie|password|secret|bearer|session|csrf|xsrf)/i;
  const scalar=v=>v===null || ['string','number','boolean'].includes(typeof v);
  const clean=v=>String(v??'').replace(/\s+/g,' ').trim().slice(0,1200);
  const fieldName=path=>{
    const p=String(path||'').replace(/\[\d+\]/g,'');
    const parts=p.split('.').filter(Boolean);
    return parts.length?parts[parts.length-1]:'';
  };
  const walk=(node,path,depth)=>{
    if(out.length>=maxItems || depth>12 || node==null)return;
    if(scalar(node)){
      const val=clean(node);
      if(path && val && !blocked.test(path))out.push({source:sourceLabel,path,field:fieldName(path),value:val,type:node===null?'null':typeof node});
      return;
    }
    if(typeof node!=='object')return;
    if(seen.has(node))return;
    seen.add(node);
    if(Array.isArray(node)){
      for(let i=0;i<node.length && out.length<maxItems;i++)walk(node[i],`${path}[${i}]`,depth+1);
      return;
    }
    for(const [k,v] of Object.entries(node)){
      if(out.length>=maxItems)break;
      if(blocked.test(k))continue;
      walk(v,path?`${path}.${k}`:k,depth+1);
    }
  };
  walk(root,'',0);
  return out;
}


function normalizeHealText(v){return String(v??'').replace(/\s+/g,' ').trim();}
function isMissingHealValue(v){
  const s=normalizeHealText(v);
  return !s || /^(?:-|—|غير متوفر|غير معروف|undefined|null)$/i.test(s);
}
function isSupervisoryProcessingStatus(v){return /تحت\s*معالجة\s*الجهة\s*المشرفة/u.test(normalizeHealText(v));}
function isClosedForWarranty(v){return /مغلق(?:\s*أولي(?:ا|اً)?)?/u.test(normalizeHealText(v));}
function requiresInitialClosureDate(v){return /(?:مغلق(?:\s*أولي(?:ا|اً)?)?|مقبول(?:ة)?)/u.test(normalizeHealText(v));}
function chooseHealSourceIds(license,needsPermit,needsManagement){
  const ids=sourceIdsOfLicense(license), old=isOldVersionLicense(license), out=[];
  if(needsPermit){
    const p=ids.filter(x=>/permits/.test(x));
    if(p.length)out.push(...p); else out.push(old?'v1-permits':'v2-permits-owner');
  }
  if(needsManagement){
    const m=ids.filter(x=>/management/.test(x));
    if(m.length)out.push(...m); else out.push(old?'v1-management':'v2-management-supervisory');
  }
  return [...new Set(out)];
}
async function buildAutoHealPlan(){
  const licenses=await allLicenses(), bySource={}, reasons={}, candidates=new Set();
  const bump=k=>reasons[k]=(reasons[k]||0)+1;
  const add=(s,n)=>{if(!bySource[s])bySource[s]=[];bySource[s].push(n);};

  for(const l of licenses){
    const n=String(l?.licenseNumber||'').trim(); if(!n)continue;
    const d=l?.detailsSummary||{};
    let needsPermit=false,needsManagement=false;

    if(!validStreetText(d['اسم الشارع'])){needsPermit=true;bump('اسم الشارع');}
    if(!validCoordText(d['إحداثيات الموقع'])){needsPermit=true;bump('إحداثيات الموقع');}
    for(const k of ['اسم المشروع','اسم المقاول','اسم الاستشاري']){
      if(isMissingHealValue(d[k])){needsPermit=true;bump(k);}
    }
    if(!normalizeHealText(d['الجهات الحاضرة'])){needsManagement=true;bump('مشرف الحظر');}

    const req=normalizeHealText(l?.requestStatus||d['حالة طلب الإغلاق']);
    const combinedStatus=`${normalizeHealText(d['حالة الرخصة'])} ${req}`;

    if(requiresInitialClosureDate(combinedStatus) && isMissingHealValue(d['تاريخ الإغلاق الأولي'])){
      needsManagement=true;bump('تاريخ الإغلاق الأولي');
    }

    if(isSupervisoryProcessingStatus(req)){
      if(isMissingHealValue(d['انتهاء فترة المعالجة'])){needsManagement=true;bump('انتهاء فترة المعالجة');}
      if(isMissingHealValue(d['متاح للإغلاق خلال - تاريخ ووقت'])){needsManagement=true;bump('متاح للإغلاق خلال - تاريخ ووقت');}
    }

    if(isClosedForWarranty(d['حالة الرخصة'])){
      for(const k of ['تاريخ بداية فترة الضمان','تاريخ نهاية فترة الضمان','المتبقي على فترة الضمان']){
        if(isMissingHealValue(d[k])){needsManagement=true;bump(k);}
      }
    }
    if(!needsPermit&&!needsManagement)continue;
    candidates.add(n);
    chooseHealSourceIds(l,needsPermit,needsManagement).forEach(s=>add(s,n));
  }

  Object.keys(bySource).forEach(k=>bySource[k]=[...new Set(bySource[k])]);
  const plan={
    planVersion:'0.24.7',
    createdAt:Date.now(), totalDatabase:licenses.length, candidateCount:candidates.size,
    reasons, bySource,
    sourceCounts:Object.fromEntries(Object.entries(bySource).map(([k,v])=>[k,v.length])),
    status:candidates.size?'ready':'complete'
  };
  await chrome.storage.local.set({[AUTO_HEAL_PLAN_KEY]:plan});
  return plan;
}

function compactLicenseForExport(x){
  return {
    requestNumber:x?.requestNumber??'',
    licenseNumber:String(x?.licenseNumber??''),
    requestType:x?.requestType??'',
    licenseType:x?.licenseType??'',
    requestDate:x?.requestDate??'',
    requestStatus:x?.requestStatus??'',
    section:x?.section??'',
    firstCollectedAt:x?.firstCollectedAt??'',
    lastSeenAt:x?.lastSeenAt??''
  };
}

function compactDetailForExport(x){
  const src=x?.details||{};
  const details={};
  for(const k of EXPORT_DETAIL_FIELDS){
    details[k]=src?.[k]??(k==='رقم الرخصة'?(x?.licenseNumber??''):'');
  }
  return {
    licenseNumber:String(x?.licenseNumber??details['رقم الرخصة']??''),
    details
  };
}

async function compactExportData(){
  const db=await dbOpen();
  return new Promise((resolve,reject)=>{
    const tx=db.transaction(['licenses','details'],'readonly');
    const lreq=tx.objectStore('licenses').getAll();
    const dreq=tx.objectStore('details').getAll();
    let licenses=null,details=null,done=0;
    const finish=()=>{
      done++;
      if(done<2)return;
      resolve({
        licenses:(licenses||[]).map(compactLicenseForExport),
        details:(details||[]).map(compactDetailForExport)
      });
    };
    lreq.onsuccess=()=>{licenses=lreq.result||[];finish();};
    lreq.onerror=()=>reject(lreq.error);
    dreq.onsuccess=()=>{details=dreq.result||[];finish();};
    dreq.onerror=()=>reject(dreq.error);
  });
}

async function allDetails(){const db=await dbOpen();return new Promise((res,rej)=>{const tx=db.transaction('details','readonly');const r=tx.objectStore('details').getAll();r.onsuccess=()=>res(r.result||[]);r.onerror=()=>rej(r.error);});}
async function clearDB(){const db=await dbOpen();return new Promise((res,rej)=>{const tx=db.transaction(['licenses','details'],'readwrite');tx.objectStore('licenses').clear();tx.objectStore('details').clear();tx.oncomplete=()=>res(true);tx.onerror=()=>rej(tx.error);});}


const GOOGLE_SHEET_MASTER='التراخيص';
const GOOGLE_SHEET_DEVELOPED='التراخيص النسخة المطورة';
const GOOGLE_SHEET_OLD='التراخيص - النسخة القديمة';
const GOOGLE_SHEET_OWNER='التراخيص-جهة مالكة';
const GOOGLE_SHEET_SUPERVISORY='التراخيص - جهة اشرافيه';
const GOOGLE_SHEET_AFFILIATED='التراخيص التابعة';
const GOOGLE_SHEET_EMERGENCY='التراخيص الطارئة';
const GOOGLE_SYNC_STATE_KEY='rasidGoogleSyncState';
const GOOGLE_REPAIR_STATE_KEY='rasidGoogleRepairState';
const AUTO_HEAL_PLAN_KEY='rasidAutoHealPlan';
const GOOGLE_SHEET_TARGET=GOOGLE_SHEET_MASTER;
const GOOGLE_SHEET_API_URL='https://script.google.com/macros/s/AKfycbwrCeFugL6G88ZaqGzno5glW2zU2nMpHlHOplxKcq5w8-moVkkfyDLre2V6vXSyBTdC/exec';

async function getGoogleSheetApiUrl(){
  return GOOGLE_SHEET_API_URL;
}

async function googleSheetPost(payload,{timeoutMs=20000}={}){
  const url=await getGoogleSheetApiUrl();
  if(!url)return {ok:false,skipped:true,error:'لم يتم ضبط رابط Google Sheet API.'};

  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),Math.max(1000,Number(timeoutMs)||20000));
  let r;
  try{
    r=await fetch(url,{
      method:'POST',
      headers:{'Content-Type':'text/plain;charset=utf-8'},
      body:JSON.stringify(payload),
      redirect:'follow',
      cache:'no-store',
      signal:controller.signal
    });
  }catch(e){
    if(e?.name==='AbortError'){
      throw new Error(`انتهت مهلة اتصال Google Sheets بعد ${Math.round((Number(timeoutMs)||20000)/1000)} ثانية`);
    }
    throw e;
  }finally{
    clearTimeout(timer);
  }

  const text=await r.text();
  let data=null;
  try{data=JSON.parse(text);}catch{}
  if(!r.ok)throw new Error(`Google Sheet API HTTP ${r.status}`);
  if(!data?.ok)throw new Error(data?.error||text||'فشل Google Sheet API');
  return data;
}

async function getLicenseRecordForSync(licenseNumber){
  const key=String(licenseNumber||'').trim();
  if(!key)return null;
  const db=await dbOpen();
  return new Promise((resolve,reject)=>{
    const tx=db.transaction(['licenses','details'],'readonly');
    const lr=tx.objectStore('licenses').get(key);
    const dr=tx.objectStore('details').get(key);
    let license=null,detail=null,done=0;
    const finish=()=>{if(++done===2)resolve({license,detail});};
    lr.onsuccess=()=>{license=lr.result||null;finish();};
    dr.onsuccess=()=>{detail=dr.result||null;finish();};
    lr.onerror=()=>reject(lr.error);
    dr.onerror=()=>reject(dr.error);
  });
}


function sourceIdsOfLicense(l){
  const ids=[];
  const add=x=>{if(x)ids.push(String(x));};

  for(const x of (l?.sources||[])){
    add(typeof x==='string'?x:x?.id);
  }
  if(l?.source)add(typeof l.source==='string'?l.source:l.source?.id);

  const d=l?.detailsSummary||{};
  add(d?._source);
  add(d?._sourceMeta?.id);
  for(const x of (Array.isArray(d?._sourceIds)?d._sourceIds:[]))add(x);

  return [...new Set(ids)];
}

function versionLabelForLicense(l){
  const ids=sourceIdsOfLicense(l);
  const hasV2=ids.some(x=>x.startsWith('v2-'));
  const hasV1=ids.some(x=>x.startsWith('v1-'));
  if(hasV2 && hasV1)return 'النسخة المطورة / النسخة القديمة';
  if(hasV2)return 'النسخة المطورة';
  if(hasV1)return 'النسخة القديمة';
  return '';
}

function isOldVersionLicense(l){
  const ids=sourceIdsOfLicense(l);
  if(ids.some(id=>id==='v1-management'||id==='v1-permits'||id.startsWith('v1-')))return true;

  // Backward compatibility for records collected before source routing was expanded.
  const d=l?.detailsSummary||{};
  const versionText=String(d['النسخة']||l?.version||l?.sourceVersion||'');
  const sourceText=String(d?._source||d?._sourceMeta?.id||'');
  const sectionText=String(l?.section||'');

  if(/النسخة القديمة|قديمة|legacy/i.test(versionText))return true;
  if(/(^|[-_:])v1($|[-_:])|legacy/i.test(sourceText))return true;
  if(/^legacy(?::|$)/i.test(sectionText))return true;
  return false;
}

function targetSheetsForLicense(l){
  const ids=sourceIdsOfLicense(l);
  const targets=[GOOGLE_SHEET_MASTER];

  if(ids.includes('emergency-unblocking'))targets.push(GOOGLE_SHEET_DEVELOPED,GOOGLE_SHEET_EMERGENCY);

  if(isOldVersionLicense(l)){
    targets.push(GOOGLE_SHEET_OLD);
  }

  if(ids.includes('v2-management-owner')){
    targets.push(GOOGLE_SHEET_DEVELOPED,GOOGLE_SHEET_OWNER);
  }
  if(ids.includes('v2-management-supervisory')){
    targets.push(GOOGLE_SHEET_DEVELOPED,GOOGLE_SHEET_SUPERVISORY);
  }
  // "التراخيص التابعة" intentionally remains reserved for later route analysis.
  return [...new Set(targets)];
}

function googleSyncPayload(rec,sheetName){
  if(!rec?.license)return null;
  const l=rec.license||{};
  const d=rec.detail?.details||l.detailsSummary||{};
  const fields={
    ...d,
    'رقم الرخصة':String(l.licenseNumber||d['رقم الرخصة']||''),
    'النسخة':versionLabelForLicense(l),
    'حالة طلب الإغلاق':String(
      l.requestStatus ||
      d['حالة طلب الإغلاق'] ||
      d['حالة طلب الاغلاق'] ||
      ''
    )
  };

  return {
    action:'upsert',
    sheetName:String(sheetName||GOOGLE_SHEET_TARGET),
    licenseNumber:String(l.licenseNumber||''),
    fields,
    meta:{
      requestNumber:l.requestNumber||'',
      requestType:l.requestType||'',
      licenseType:l.licenseType||'',
      requestDate:l.requestDate||'',
      section:l.section||'',
      detailCollected:!!l.detailCollected,
      firstCollectedAt:l.firstCollectedAt||'',
      lastSeenAt:l.lastSeenAt||'',
      lastDetailAt:l.lastDetailAt||'',
      statusOnlyUpdatedAt:l.statusOnlyUpdatedAt||''
    }
  };
}

async function syncLicenseToGoogle(licenseNumber,sheetName){
  const url=await getGoogleSheetApiUrl();
  if(!url)return {ok:false,skipped:true};
  const rec=await getLicenseRecordForSync(licenseNumber);
  const payload=googleSyncPayload(rec,sheetName);
  if(!payload)return {ok:false,skipped:true};
  return await googleSheetPost(payload);
}

async function syncLicensesToGoogle(licenseNumbers,sheetName){
  const unique=[...new Set((licenseNumbers||[]).map(x=>String(x||'').trim()).filter(Boolean))];
  const results=[];
  for(const n of unique){
    try{results.push({licenseNumber:n,...await syncLicenseToGoogle(n,sheetName)});}
    catch(e){results.push({licenseNumber:n,ok:false,error:String(e?.message||e)});}
  }
  return results;
}


async function syncOnePageToSheet(licenseNumbers,sheetName){
  const unique=[...new Set((licenseNumbers||[]).map(x=>String(x||'').trim()).filter(Boolean))];
  if(!unique.length)return {ok:true,total:0,success:0,failed:0,results:[],sheetName};

  try{
    const records=[];
    for(const n of unique){
      const rec=await getLicenseRecordForSync(n);
      const payload=googleSyncPayload(rec,sheetName);
      if(payload)records.push(payload);
    }
    const r=await googleSheetPost({
      action:'upsertBatch',
      sheetName,
      records
    });
    if(r?.ok){
      return {
        ok:true,
        total:records.length,
        success:Number(r.success??records.length),
        failed:Number(r.failed??0),
        results:r.results||[],
        sheetName,
        method:'batch'
      };
    }
  }catch(e){}

  const results=await syncLicensesToGoogle(unique,sheetName);
  const failed=results.filter(x=>!x.ok&&!x.skipped);
  return {
    ok:failed.length===0,
    total:results.length,
    success:results.filter(x=>x.ok).length,
    failed:failed.length,
    skipped:results.filter(x=>x.skipped).length,
    results,
    sheetName,
    method:'individual-fallback'
  };
}

async function syncPageToGoogle(licenseNumbers,sectionType){
  const type=String(sectionType||'owner');
  const sectionSheet=type==='supervisory' ? GOOGLE_SHEET_SUPERVISORY : GOOGLE_SHEET_OWNER;

  const specific=await syncOnePageToSheet(licenseNumbers,sectionSheet);
  if(!specific?.ok){
    return {
      ok:false,
      stage:'section-sheet',
      sectionType:type,
      sectionSheet,
      combinedSheet:GOOGLE_SHEET_COMBINED,
      specific
    };
  }

  const combined=await syncOnePageToSheet(licenseNumbers,GOOGLE_SHEET_COMBINED);
  return {
    ok:!!combined?.ok,
    stage:combined?.ok?'done':'combined-sheet',
    sectionType:type,
    sectionSheet,
    combinedSheet:GOOGLE_SHEET_COMBINED,
    total:Number(specific?.total||0),
    success:Math.min(Number(specific?.success||0),Number(combined?.success||0)),
    failed:Number(specific?.failed||0)+Number(combined?.failed||0),
    specific,
    combined
  };
}

async function databaseSummary(){
  const all=await allLicenses();
  const complete=[];
  const incomplete=[];
  for(const l of all){
    const cov=l?.detailCoverage||{};
    const found=Number(cov.found||0);
    const required=Number(cov.required||26);
    if(l?.detailCollected===true && found>=required){
      complete.push({licenseNumber:String(l.licenseNumber||''),found,required});
    }else{
      incomplete.push({
        licenseNumber:String(l.licenseNumber||''),
        found,
        required,
        requestStatus:String(l.requestStatus||''),
        reason:found?`استخراج غير مكتمل ${found}/${required}`:'لم تكتمل التفاصيل'
      });
    }
  }
  return {
    total:all.length,
    completeCount:complete.length,
    incompleteCount:incomplete.length,
    complete,
    incomplete
  };
}


async function inferSectionTypeForLicense(licenseNumber){
  const rec=await getLicenseRecordForSync(licenseNumber);
  const sec=String(rec?.license?.section||'');
  return /اشراف|إشراف/.test(sec)?'supervisory':'owner';
}

async function syncLicenseRouted(licenseNumber){
  const rec=await getLicenseRecordForSync(licenseNumber);
  if(!rec?.license)return {ok:false,skipped:true,licenseNumber};
  const targets=targetSheetsForLicense(rec.license);
  const results=[];
  for(const sheetName of targets){
    try{
      const payload=googleSyncPayload(rec,sheetName);
      results.push({sheetName,...await googleSheetPost(payload)});
    }catch(e){
      results.push({sheetName,ok:false,error:String(e?.message||e)});
    }
  }
  return {
    ok:results.every(x=>x.ok),
    licenseNumber:String(licenseNumber),
    targets,
    results
  };
}


async function stopAllAnalysis(){
  const keys=['rasidThreePageTestJob','rasidPageBatchJob','rasidAutoJob'];
  const data=await chrome.storage.local.get(keys);
  const now=new Date().toISOString();
  const patch={
    rasidStopRequestedAt:now,
    rasidForceStop:true
  };

  for(const k of keys){
    const job=data?.[k];
    if(job){
      const stoppedJob={
        ...job,
        status:'stopped',
        previousStatus:job.status||'',
        previousPhase:job.phase||'',
        phase:'stopped-by-user',
        error:'تم إيقاف كافة العمليات قسرياً بواسطة المستخدم.',
        stoppedAt:now
      };
      patch[k]=stoppedJob;

      if(k==='rasidThreePageTestJob'){
        try{await saveProgressRecord(stoppedJob);}catch{}
      }
    }
  }

  await chrome.storage.local.set(patch);
  return {
    ok:true,
    stoppedAt:now,
    saved:true,
    lastCompletedPage:Number(data?.rasidThreePageTestJob?.lastCompletedPage||0),
    currentPage:Number(data?.rasidThreePageTestJob?.currentPage||0),
    currentLicense:String(data?.rasidPageBatchJob?.currentLicense||data?.rasidThreePageTestJob?.currentLicense||'')
  };
}

async function resumeAllAnalysisState(){
  const keys=['rasidThreePageTestJob','rasidPageBatchJob','rasidAutoJob'];
  const data=await chrome.storage.local.get(keys);
  const now=new Date().toISOString();
  const patch={
    rasidForceStop:false,
    rasidStopRequestedAt:null,
    rasidResumedAt:now
  };

  let resumed=false;

  const main=data?.rasidThreePageTestJob;
  if(main && main.status==='stopped'){
    patch.rasidThreePageTestJob={
      ...main,
      status:'running',
      phase:'resume-from-checkpoint',
      error:'',
      resumedAt:now,
      resumeCount:Number(main.resumeCount||0)+1
    };
    resumed=true;
  }

  const batch=data?.rasidPageBatchJob;
  if(batch && batch.status==='stopped' && Number(batch.index||0)<Number(batch.total||0)){
    patch.rasidPageBatchJob={
      ...batch,
      status:'running',
      phase:batch.previousPhase && batch.previousPhase!=='stopped-by-user' ? batch.previousPhase : 'list',
      error:'',
      resumedAt:now,
      resumeCount:Number(batch.resumeCount||0)+1
    };
    resumed=true;
  }

  const auto=data?.rasidAutoJob;
  if(auto && auto.status==='stopped'){
    patch.rasidAutoJob={
      ...auto,
      status:'cancelled',
      phase:'cancelled-on-resume'
    };
  }

  await chrome.storage.local.set(patch);

  const finalMain=patch.rasidThreePageTestJob||main||null;
  return {
    ok:resumed,
    resumed,
    message:resumed?'تمت استعادة آخر نقطة محفوظة.':'لا توجد مهمة متوقفة قابلة للاستئناف.',
    lastCompletedPage:Number(finalMain?.lastCompletedPage||0),
    currentPage:Number(finalMain?.currentPage||0),
    sectionName:String(finalMain?.sectionName||''),
    sectionPhase:String(finalMain?.sectionPhase||'')
  };
}

async function saveProgressRecord(job){
  if(!job)return false;
  const db=await dbOpen();
  return new Promise((resolve,reject)=>{
    const tx=db.transaction('progress','readwrite');
    tx.objectStore('progress').put({id:'fullAnalysis',job,savedAt:new Date().toISOString()});
    tx.oncomplete=()=>resolve(true);
    tx.onerror=()=>reject(tx.error);
  });
}

async function getProgressRecord(){
  const db=await dbOpen();
  return new Promise((resolve,reject)=>{
    const tx=db.transaction('progress','readonly');
    const r=tx.objectStore('progress').get('fullAnalysis');
    r.onsuccess=()=>resolve(r.result||null);
    r.onerror=()=>reject(r.error);
  });
}

async function saveCurrentProgressNow(){
  const data=await chrome.storage.local.get('rasidThreePageTestJob');
  const job=data?.rasidThreePageTestJob||null;
  if(!job)return {ok:false,error:'لا توجد مهمة تحليل محفوظة حالياً.'};
  await saveProgressRecord(job);
  const all=await allLicenses();
  return {
    ok:true,
    savedAt:new Date().toISOString(),
    licenses:all.length,
    lastCompletedPage:Number(job.lastCompletedPage||0),
    currentPage:Number(job.currentPage||0)
  };
}

function normalizeRequestStatus(v){
  return String(v||'').replace(/\s+/g,' ').trim();
}

async function planPageRows(rows){
  const clean=(rows||[]).filter(r=>String(r?.licenseNumber||'').trim());
  const db=await dbOpen();

  return new Promise((resolve,reject)=>{
    const tx=db.transaction(['licenses','details'],'readwrite');
    const ls=tx.objectStore('licenses');
    const ds=tx.objectStore('details');
    const now=new Date().toISOString();

    const result={
      total:clean.length,
      fetchRows:[],
      unchanged:[],
      statusUpdated:[],
      incomplete:[],
      accounted:0
    };

    for(const row of clean){
      const licenseNumber=String(row.licenseNumber).trim();
      const rq=ls.get(licenseNumber);

      rq.onsuccess=()=>{
        const old=rq.result||null;

        if(!old || old.detailCollected!==true){
          result.fetchRows.push(row);
          if(old)result.incomplete.push(licenseNumber);
          result.accounted++;
          return;
        }

        const incomingStatus=normalizeRequestStatus(row.requestStatus);
        const oldStatus=normalizeRequestStatus(
          old.requestStatus ||
          old.detailsSummary?.['حالة طلب الإغلاق'] ||
          old.detailsSummary?.['حالة طلب الاغلاق']
        );

        if(incomingStatus && incomingStatus!==oldStatus){
          const updated={
            ...old,
            ...row,
            licenseNumber,
            requestStatus:incomingStatus,
            lastSeenAt:now,
            statusOnlyUpdatedAt:now
          };

          if(updated.detailsSummary){
            updated.detailsSummary={
              ...updated.detailsSummary,
              ['حالة طلب الإغلاق']:incomingStatus
            };
          }
          ls.put(updated);

          const dr=ds.get(licenseNumber);
          dr.onsuccess=()=>{
            const detailRow=dr.result;
            if(detailRow){
              ds.put({
                ...detailRow,
                details:{
                  ...(detailRow.details||{}),
                  ['حالة طلب الإغلاق']:incomingStatus
                },
                updatedAt:now,
                statusOnlyUpdatedAt:now
              });
            }
          };

          result.statusUpdated.push({licenseNumber,from:oldStatus,to:incomingStatus});
          result.accounted++;
          return;
        }

        ls.put({...old,...row,licenseNumber,lastSeenAt:now});
        result.unchanged.push(licenseNumber);
        result.accounted++;
      };

      rq.onerror=()=>reject(rq.error);
    }

    tx.oncomplete=()=>resolve({...result,complete:result.accounted===result.total});
    tx.onerror=()=>reject(tx.error);
    tx.onabort=()=>reject(tx.error||new Error('IndexedDB transaction aborted'));
  });
}


// ============================================================
// Rasid Fast Collector - API / Network Discovery
// ============================================================
const rasidNetworkSessions = new Map();

function networkSession(tabId){
  if(!rasidNetworkSessions.has(tabId)){
    rasidNetworkSessions.set(tabId,{
      tabId,
      active:false,
      startedAt:null,
      attachedByDiscovery:false,
      requests:new Map(),
      captures:[],
      errors:[]
    });
  }
  return rasidNetworkSessions.get(tabId);
}

function sanitizeHeaders(headers){
  const out={};
  const sensitive=/authorization|cookie|set-cookie|x-api-key|token|secret/i;
  for(const [k,v] of Object.entries(headers||{})){
    if(sensitive.test(k)){
      out[k]='[PRESENT_REDACTED]';
    }else{
      const text=String(v??'');
      out[k]=text.length>500?text.slice(0,500)+'…':text;
    }
  }
  return out;
}

function jsonShape(value,depth=0){
  if(depth>3)return typeof value;
  if(Array.isArray(value)){
    return {type:'array',length:value.length,sample:value.length?jsonShape(value[0],depth+1):null};
  }
  if(value && typeof value==='object'){
    const keys=Object.keys(value).slice(0,80);
    const shape={};
    for(const k of keys)shape[k]=jsonShape(value[k],depth+1);
    return {type:'object',keys,shape};
  }
  return {type:typeof value};
}

function countMatches(text,patterns){
  const n=String(text||'').toLowerCase();
  let score=0,hits=[];
  for(const p of patterns){
    if(n.includes(String(p).toLowerCase())){score++;hits.push(p);}
  }
  return {score,hits};
}

function classifyNetworkCapture(capture){
  const url=String(capture.url||'');
  const body=String(capture.bodyPreview||'');
  const post=String(capture.postData||'');
  const combined=url+'\n'+post+'\n'+body;

  const listKeys=[
    'رقم الرخصة','licenseNumber','licenseNo','license_number',
    'رقم الطلب','requestNumber','requestNo','حالة الطلب',
    'pageSize','pageNumber','totalElements','totalCount','items'
  ];
  const detailKeys=[
    'اسم المقاول','اسم الاستشاري','مدة الحفر','تاريخ بداية الحفر',
    'تاريخ انتهاء الحفر','طول المسار','عرض المسار','عمق المسار',
    'نوع الحفر','طريقة الحفر','إحداثيات الموقع','احداثيات الموقع',
    'licenseDetails','contractor','consultant'
  ];
  const streetKeys=['اسم الشارع','عرض الشارع','streetName','streetWidth','streets'];
  const banKeys=['بيانات رفع الحظر','مشرف الحظر','نوع الحظر','رفع الحظر','ban','restriction','supervisor'];

  const scores={
    list:countMatches(combined,listKeys),
    detail:countMatches(combined,detailKeys),
    streets:countMatches(combined,streetKeys),
    ban:countMatches(combined,banKeys)
  };

  let best='other',bestScore=0,bestHits=[];
  for(const [type,res] of Object.entries(scores)){
    if(res.score>bestScore){best=type;bestScore=res.score;bestHits=res.hits;}
  }

  // Heuristic: a JSON array / paged object with many numeric license-like ids is likely a list endpoint.
  const licenseLike=(combined.match(/\b\d{6,12}\b/g)||[]);
  if(licenseLike.length>=8 && scores.list.score>=1 && bestScore<4){
    best='list';bestScore=Math.max(bestScore,4);bestHits=[...new Set([...bestHits,'many-license-like-numbers'])];
  }

  return {candidateType:best,candidateScore:bestScore,candidateHits:bestHits,scores};
}

function normalizeEndpoint(url){
  try{
    const u=new URL(url);
    const path=u.pathname
      .replace(/[0-9a-f]{8}-[0-9a-f-]{27,}/ig,'{uuid}')
      .replace(/\/\d{5,}(?=\/|$)/g,'/{id}');
    const params=[...u.searchParams.keys()].sort();
    return `${u.origin}${path}${params.length?'?'+params.map(k=>k+'={value}').join('&'):''}`;
  }catch{
    return String(url||'').replace(/\d{6,}/g,'{id}');
  }
}

async function startNetworkDiscovery(tabId){
  if(!Number.isInteger(tabId))return {ok:false,error:'لا يوجد تبويب صالح لبدء اكتشاف API.'};
  const target={tabId};
  const session=networkSession(tabId);

  session.active=true;
  session.startedAt=new Date().toISOString();
  session.requests=new Map();
  session.captures=[];
  session.errors=[];

  let attachedByDiscovery=false;
  try{
    await chrome.debugger.attach(target,'1.3');
    attachedByDiscovery=true;
  }catch(e){
    const m=String(e?.message||e);
    if(!/already attached/i.test(m)){
      session.active=false;
      return {ok:false,error:'تعذر ربط Network Debugger: '+m};
    }
  }

  session.attachedByDiscovery=attachedByDiscovery;

  try{
    await chrome.debugger.sendCommand(target,'Network.enable',{
      maxTotalBufferSize:100000000,
      maxResourceBufferSize:10000000,
      maxPostDataSize:2000000
    });
    await chrome.debugger.sendCommand(target,'Network.setCacheDisabled',{cacheDisabled:true});
  }catch(e){
    session.errors.push('Network.enable: '+String(e?.message||e));
  }

  await chrome.storage.local.set({
    rasidNetworkDiscovery:{
      active:true,
      tabId,
      startedAt:session.startedAt,
      captures:0
    }
  });

  return {
    ok:true,
    active:true,
    tabId,
    startedAt:session.startedAt,
    message:'تم بدء مراقبة XHR/fetch على تبويب منصة التراخيص.'
  };
}

async function stopNetworkDiscovery(tabId){
  const session=networkSession(tabId);
  session.active=false;

  try{
    await chrome.debugger.sendCommand({tabId},'Network.disable');
  }catch{}

  if(session.attachedByDiscovery){
    try{await chrome.debugger.detach({tabId});}catch{}
  }
  session.attachedByDiscovery=false;

  const report=buildNetworkDiscoveryReport(tabId);
  await chrome.storage.local.set({
    rasidNetworkDiscovery:{
      active:false,
      tabId,
      startedAt:session.startedAt,
      stoppedAt:new Date().toISOString(),
      captures:report.totalCaptures,
      candidates:report.candidates
    },
    rasidNetworkDiscoveryLastReport:report
  });

  return {ok:true,active:false,report};
}

function buildNetworkDiscoveryReport(tabId){
  const session=networkSession(tabId);
  const captures=[...(session.captures||[])];

  const enriched=captures.map(c=>{
    const cls=classifyNetworkCapture(c);
    return {...c,...cls,endpointTemplate:normalizeEndpoint(c.url)};
  });

  const candidates={
    list:enriched.filter(x=>x.candidateType==='list').sort((a,b)=>b.candidateScore-a.candidateScore).slice(0,20),
    detail:enriched.filter(x=>x.candidateType==='detail').sort((a,b)=>b.candidateScore-a.candidateScore).slice(0,20),
    streets:enriched.filter(x=>x.candidateType==='streets').sort((a,b)=>b.candidateScore-a.candidateScore).slice(0,20),
    ban:enriched.filter(x=>x.candidateType==='ban').sort((a,b)=>b.candidateScore-a.candidateScore).slice(0,20)
  };

  const endpointMap=new Map();
  for(const c of enriched){
    const key=`${c.method||'GET'} ${c.endpointTemplate}`;
    const old=endpointMap.get(key)||{
      method:c.method||'GET',
      endpointTemplate:c.endpointTemplate,
      count:0,
      candidateTypes:{},
      sampleRequestId:c.requestId,
      sampleUrl:c.url
    };
    old.count++;
    old.candidateTypes[c.candidateType]=(old.candidateTypes[c.candidateType]||0)+1;
    endpointMap.set(key,old);
  }

  return {
    version:'0.15.0',
    tabId,
    startedAt:session.startedAt,
    generatedAt:new Date().toISOString(),
    active:!!session.active,
    totalCaptures:enriched.length,
    errors:[...(session.errors||[])],
    candidates,
    endpoints:[...endpointMap.values()].sort((a,b)=>b.count-a.count),
    captures:enriched
  };
}

async function getNetworkDiscoveryStatus(tabId){
  const session=networkSession(tabId);
  const report=buildNetworkDiscoveryReport(tabId);
  return {
    ok:true,
    active:!!session.active,
    startedAt:session.startedAt,
    totalCaptures:report.totalCaptures,
    listCandidates:report.candidates.list.length,
    detailCandidates:report.candidates.detail.length,
    streetCandidates:report.candidates.streets.length,
    banCandidates:report.candidates.ban.length,
    top:{
      list:report.candidates.list[0]||null,
      detail:report.candidates.detail[0]||null,
      streets:report.candidates.streets[0]||null,
      ban:report.candidates.ban[0]||null
    },
    errors:report.errors
  };
}

async function exportNetworkDiscoveryReport(tabId){
  const report=buildNetworkDiscoveryReport(tabId);
  const json=JSON.stringify(report,null,2);
  const url='data:application/json;charset=utf-8,'+encodeURIComponent(json);
  const filename=`rasid-api-discovery-${new Date().toISOString().replace(/[:.]/g,'-')}.json`;
  const id=await chrome.downloads.download({url,filename,saveAs:true});
  return {ok:true,downloadId:id,filename,totalCaptures:report.totalCaptures};
}

// Legacy discovery support is inert unless the optional debugger API exists.
// Production manifest deliberately does not request that permission.
chrome.debugger?.onEvent?.addListener(async(source,method,params)=>{
  const tabId=source?.tabId;
  if(!Number.isInteger(tabId))return;
  const session=rasidNetworkSessions.get(tabId);
  if(!session?.active)return;

  try{
    if(method==='Network.requestWillBeSent'){
      const req=params?.request||{};
      const type=String(params?.type||'');
      // احتفظ بكل XHR/fetch، بالإضافة إلى JSON-ish resources.
      if(type!=='XHR' && type!=='Fetch')return;
      session.requests.set(params.requestId,{
        requestId:params.requestId,
        method:req.method||'GET',
        url:req.url||'',
        resourceType:type,
        postData:req.postData||'',
        requestHeaders:sanitizeHeaders(req.headers||{}),
        wallTime:params.wallTime||null,
        timestamp:params.timestamp||null,
        initiatorType:params?.initiator?.type||''
      });
    }

    if(method==='Network.responseReceived'){
      const requestId=params?.requestId;
      const req=session.requests.get(requestId);
      if(!req)return;

      const resp=params?.response||{};
      const mime=String(resp.mimeType||'');
      req.status=resp.status;
      req.statusText=resp.statusText||'';
      req.mimeType=mime;
      req.responseHeaders=sanitizeHeaders(resp.headers||{});
      req.remoteIPAddress=resp.remoteIPAddress||'';
      req.fromDiskCache=!!resp.fromDiskCache;
      req.fromServiceWorker=!!resp.fromServiceWorker;
      req.responseReceivedAt=new Date().toISOString();
    }

    if(method==='Network.loadingFinished'){
      const requestId=params?.requestId;
      const req=session.requests.get(requestId);
      if(!req)return;

      let body='',base64Encoded=false;
      try{
        const r=await chrome.debugger.sendCommand({tabId},'Network.getResponseBody',{requestId});
        body=r?.body||'';
        base64Encoded=!!r?.base64Encoded;
      }catch(e){
        req.bodyError=String(e?.message||e);
      }

      // لا نخزن أجسام ثنائية. JSON/text فقط.
      const mime=String(req.mimeType||'').toLowerCase();
      const textLike=/json|text|javascript|xml|html/.test(mime) || /^[\[{]/.test(String(body||'').trim());
      if(!textLike){
        session.requests.delete(requestId);
        return;
      }

      let parsed=null,shape=null;
      if(!base64Encoded && body){
        try{parsed=JSON.parse(body);shape=jsonShape(parsed);}catch{}
      }

      const bodyPreview=base64Encoded
        ? '[BASE64_BODY_REDACTED]'
        : String(body||'').slice(0,250000);

      const capture={
        ...req,
        encodedDataLength:Number(params?.encodedDataLength||0),
        bodyPreview,
        bodyLength:String(body||'').length,
        base64Encoded,
        jsonShape:shape,
        capturedAt:new Date().toISOString()
      };

      const cls=classifyNetworkCapture(capture);
      session.captures.push({...capture,...cls,endpointTemplate:normalizeEndpoint(capture.url)});
      if(session.captures.length>5000)session.captures.splice(0,session.captures.length-5000);
      session.requests.delete(requestId);

      if(session.captures.length%5===0){
        chrome.storage.local.set({
          rasidNetworkDiscovery:{
            active:true,
            tabId,
            startedAt:session.startedAt,
            captures:session.captures.length
          }
        }).catch(()=>{});
      }
    }
  }catch(e){
    session.errors.push(`${method}: ${String(e?.message||e)}`);
    if(session.errors.length>100)session.errors.shift();
  }
});

chrome.debugger?.onDetach?.addListener((source,reason)=>{
  const tabId=source?.tabId;
  if(!Number.isInteger(tabId))return;
  const session=rasidNetworkSessions.get(tabId);
  if(session?.active){
    session.active=false;
    session.errors.push('Debugger detached: '+String(reason||'unknown'));
  }
});


const rasidPassiveSessions=new Map();

function passiveSession(tabId){
  if(!rasidPassiveSessions.has(tabId)){
    rasidPassiveSessions.set(tabId,{tabId,active:false,startedAt:null,captures:[],errors:[]});
  }
  return rasidPassiveSessions.get(tabId);
}

async function startPassiveDiscovery(tabId){
  if(!Number.isInteger(tabId))return {ok:false,error:'لا يوجد تبويب صالح.'};
  const ses=passiveSession(tabId);
  ses.active=true;
  ses.startedAt=new Date().toISOString();
  ses.captures=[];
  ses.errors=[];

  await chrome.storage.local.set({
    rasidPassiveDiscovery:{active:true,tabId,startedAt:ses.startedAt},
    rasidPassiveDiscoveryLive:{tabId,startedAt:ses.startedAt,captures:[]}
  });

  try{
    await chrome.scripting.executeScript({
      target:{tabId,allFrames:false},
      world:'MAIN',
      files:['passive_inject.js']
    });
  }catch(e){
    ses.active=false;
    await chrome.storage.local.set({rasidPassiveDiscovery:{active:false,tabId,error:String(e?.message||e)}});
    return {ok:false,error:'تعذر تثبيت مراقب الصفحة: '+String(e?.message||e)};
  }

  return {ok:true,active:true,tabId,startedAt:ses.startedAt,mode:'passive-main-world'};
}

function passiveReport(tabId){
  const ses=passiveSession(tabId);
  const caps=[...(ses.captures||[])];
  const candidates={};
  for(const t of ['list','detail','streets','ban']){
    candidates[t]=caps.filter(x=>x.candidateType===t).sort((a,b)=>(b.candidateScore||0)-(a.candidateScore||0)).slice(0,25);
  }
  const sourceMap=new Map();
  for(const capture of caps.filter(x=>x.candidateType==='list')){
    let pathname='';
    try{pathname=new URL(capture.url, 'https://es.ripc.gov.sa').pathname+new URL(capture.url, 'https://es.ripc.gov.sa').search;}catch{pathname=String(capture.url||'');}
    const route=String(capture.pageContext?.route||'');
    const role=(String(capture.url||'').match(/[?&]role=([^&]+)/i)||[])[1]||'';
    const key=[route,pathname,String(capture.method||'GET').toUpperCase(),role].join('|');
    if(!sourceMap.has(key))sourceMap.set(key,{
      key,route,endpoint:pathname,method:String(capture.method||'GET').toUpperCase(),role,
      headings:capture.pageContext?.visibleHeadings||[],samplePostData:String(capture.postData||'').slice(0,4000),
      sampleStatus:capture.status,capturedAt:capture.capturedAt
    });
  }
  const sources=[...sourceMap.values()];
  return {
    version:'0.21.0',
    mode:'passive-main-world',
    tabId,
    active:!!ses.active,
    startedAt:ses.startedAt,
    generatedAt:new Date().toISOString(),
    totalCaptures:caps.length,
    candidates,
    sources,
    captures:caps,
    errors:[...(ses.errors||[])]
  };
}

async function stopPassiveDiscovery(tabId){
  const ses=passiveSession(tabId);
  const live=(await chrome.storage.local.get('rasidPassiveDiscoveryLive'))?.rasidPassiveDiscoveryLive;
  if(Number(live?.tabId)===tabId && Array.isArray(live?.captures) && live.captures.length>ses.captures.length){
    ses.captures=live.captures.slice(-5000);
    ses.startedAt=ses.startedAt||live.startedAt||null;
  }
  ses.active=false;
  await chrome.storage.local.set({rasidPassiveDiscovery:{active:false,tabId,stoppedAt:new Date().toISOString()}});
  const report=passiveReport(tabId);
  await chrome.storage.local.set({rasidPassiveDiscoveryLastReport:report});
  return {ok:true,active:false,report};
}

async function exportPassiveReport(tabId){
  const report=passiveReport(tabId);
  const json=JSON.stringify(report,null,2);
  const url='data:application/json;charset=utf-8,'+encodeURIComponent(json);
  const filename=`rasid-passive-api-discovery-${new Date().toISOString().replace(/[:.]/g,'-')}.json`;
  const id=await chrome.downloads.download({url,filename,saveAs:true});
  return {ok:true,downloadId:id,filename,totalCaptures:report.totalCaptures};
}


// ============================================================
// v0.16.0 - Bounded Fast API Test
// No debugger, no network hooks, no token scraping.
// Uses the current site's own origin/session cookies only.
// ============================================================

async function runFastApiTest(tabId){
  if(!Number.isInteger(tabId)) return {ok:false,error:'لا يوجد تبويب صالح للاختبار.'};

  const injectionPromise = chrome.scripting.executeScript({
    target:{tabId,allFrames:false},
    world:'MAIN',
    func: async () => {
      if(typeof window.__RASID_FAST_API_PROBE__==='function'){
        return await window.__RASID_FAST_API_PROBE__();
      }
      // Keep this aligned with the role used by the live permit-management page.
      // The former role value produces HTTP 400 on V2.
      const endpoint = '/gateway/prmt-be/V2/api/flow/list?role=SUPERVISOR';
      const sizes = [8,64,100,250,500];
      const results = [];

      async function testSize(pageSize){
        const controller = new AbortController();
        const timeout = setTimeout(()=>controller.abort(), 15000);
        const started = performance.now();

        try{
          const response = await fetch(endpoint,{
            method:'POST',
            credentials:'include',
            cache:'no-store',
            headers:{
              'Accept':'application/json, text/plain, */*',
              'Content-Type':'application/json'
            },
            body:JSON.stringify({
              page:0,
              pageSize,
              sort:['addedDate,DESC']
            }),
            signal:controller.signal
          });

          const durationMs = Math.round(performance.now()-started);
          let payload = null;
          let text = '';
          try{
            text = await response.text();
            payload = text ? JSON.parse(text) : null;
          }catch{}

          const data = Array.isArray(payload?.data) ? payload.data : [];
          const first = data[0] || null;
          const firstLicense =
            first?.permitDetailModel?.requestId ??
            first?.permitRequestNumber ??
            first?.requestNumber ??
            null;
          const firstFlowId = first?.id ?? null;

          return {
            pageSize,
            ok:response.ok,
            httpStatus:response.status,
            statusText:response.statusText,
            durationMs,
            returned:data.length,
            totalCount:Number(payload?.totalCount ?? payload?.data?.totalCount ?? 0) || 0,
            firstLicense:firstLicense ? String(firstLicense) : '',
            firstFlowId:firstFlowId ?? '',
            apiStatusCode:payload?.statusCode ?? '',
            apiMessage:payload?.statusMsgAr ?? payload?.statusMsgEn ?? '',
            bodyPreview: response.ok ? '' : String(text||'').slice(0,500)
          };
        }catch(e){
          return {
            pageSize,
            ok:false,
            httpStatus:0,
            durationMs:Math.round(performance.now()-started),
            error:e?.name==='AbortError' ? 'انتهت مهلة الطلب بعد 15 ثانية.' : String(e?.message||e)
          };
        }finally{
          clearTimeout(timeout);
        }
      }

      // Conservative sequential test.
      // Stop immediately on auth/security/rate-limit response.
      for(const size of sizes){
        const r = await testSize(size);
        results.push(r);

        if([401,403,429].includes(Number(r.httpStatus))) break;
        if(!r.ok) break;

        // tiny pacing gap so this remains a diagnostic, not a bulk collector
        await new Promise(resolve=>setTimeout(resolve,300));
      }

      const successes = results.filter(r=>r.ok);
      const best = successes.length ? successes[successes.length-1] : null;
      const authRequired = results.some(r=>[401,403].includes(Number(r.httpStatus)));
      const rateLimited = results.some(r=>Number(r.httpStatus)===429);

      return {
        ok:successes.length>0,
        endpoint,
        results,
        bestPageSize:best?.pageSize||0,
        bestReturned:best?.returned||0,
        totalCount:best?.totalCount||0,
        firstLicense:best?.firstLicense||'',
        firstFlowId:best?.firstFlowId||'',
        authRequired,
        rateLimited,
        note:authRequired
          ? 'الـAPI يتطلب ترويسة صلاحية إضافية غير الكوكيز. لم تتم محاولة استخراج أو نسخ رمز الدخول.'
          : (rateLimited ? 'ظهر Rate Limit؛ توقف الاختبار فوراً.' : '')
      };
    }
  });

  // Never leave the popup waiting forever if Chrome loses the execution
  // context while the SPA navigates or a page hook swallows a request.
  const injected = await Promise.race([
    injectionPromise,
    new Promise((_,reject)=>setTimeout(
      ()=>reject(new Error('انتهت مهلة اختبار API بعد 20 ثانية. حدّث صفحة المنصة ثم أعد المحاولة.')),
      20000
    ))
  ]);

  const result = injected?.[0]?.result || {ok:false,error:'لم يرجع الاختبار نتيجة من الصفحة.'};
  await chrome.storage.local.set({
    rasidFastApiTestLastResult:{
      ...result,
      testedAt:new Date().toISOString(),
      tabId
    }
  });
  return result;
}

async function getFastApiTestLastResult(){
  const d = await chrome.storage.local.get('rasidFastApiTestLastResult');
  return {ok:true,result:d?.rasidFastApiTestLastResult||null};
}


async function snapshotDownloads(){
  const items=await chrome.downloads.search({limit:50,orderBy:['-startTime']});
  return items.map(x=>({
    id:x.id,
    filename:x.filename||'',
    url:x.url||'',
    mime:x.mime||'',
    startTime:x.startTime||'',
    state:x.state||'',
    fileSize:x.fileSize||0,
    totalBytes:x.totalBytes||0
  }));
}

async function waitForNewDownload(beforeIds,waitMs=20000){
  const before=new Set((beforeIds||[]).map(Number));
  const started=Date.now();

  while(Date.now()-started<waitMs){
    const items=await chrome.downloads.search({limit:50,orderBy:['-startTime']});
    const fresh=items.find(x=>!before.has(Number(x.id)));
    if(fresh){
      return {
        ok:true,
        found:true,
        download:{
          id:fresh.id,
          filename:fresh.filename||'',
          url:fresh.url||'',
          mime:fresh.mime||'',
          startTime:fresh.startTime||'',
          state:fresh.state||'',
          fileSize:fresh.fileSize||0,
          totalBytes:fresh.totalBytes||0
        }
      };
    }
    await new Promise(r=>setTimeout(r,500));
  }

  return {ok:true,found:false};
}


// ============================================================
// v0.17.0 - Page State Collector
// Bounded, read-only inspection of already-loaded application state.
// No debugger, no fetch/XHR interception, no token/cookie/localStorage reads.
// ============================================================
async function runPageStateCollector(tabId){
  if(!Number.isInteger(tabId)) return {ok:false,error:'لا يوجد تبويب صالح للفحص.'};

  const injected = await chrome.scripting.executeScript({
    target:{tabId, allFrames:false},
    world:'MAIN',
    func: () => {
      const MAX_OBJECTS = 12000;
      const MAX_ARRAY = 5000;
      const MAX_DEPTH = 8;
      const MAX_RECORDS = 1000;

      const forbiddenKey = /token|authorization|cookie|password|secret|jwt|bearer|session|localstorage|sessionstorage/i;
      const sensitiveField = /mobile|phone|commercialRegistration|national_unified|attachment|fileId|invoice|qr|userId|profileId/i;

      const norm = (v) => String(v ?? '').replace(/\s+/g,' ').trim();

      const fields = [
        'اسم المقاول','رقم الرخصة','رقم أمر الإغلاق','مدة الرخصة','تاريخ إصدار الرخصة','تاريخ نهاية الرخصة',
        'حالة الرخصة','اسم الجهة المشرفة','اسم الاستشاري','طول الرخصة','عرض المسار','عمق المسار',
        'حجم الحفرية','نوع الحفر','المختبر','اسم الشارع','الحي','البلدية','إحداثيات الموقع',
        'الجهات الحاضرة','نوع الخدمة الفرعية','نوع الخدمة','تاريخ طلب الإغلاق','حالة طلب الإغلاق',
        'وصف طريقة الحفر','اسم القطاع'
      ];

      function num(v){
        if(v===null || v===undefined || v==='') return null;
        const n = Number(String(v).replace(/[^\d.-]/g,''));
        return Number.isFinite(n) ? n : null;
      }

      function first(...vals){
        for(const v of vals){
          if(v!==null && v!==undefined && String(v).trim()!=='') return v;
        }
        return '';
      }

      function arDesc(v){
        if(!v) return '';
        if(typeof v === 'string') return v;
        return first(v.descAr, v.nameAr, v.name, v.descriptionAr, v.description, '');
      }

      function streetNames(detail){
        const out = [];
        const routeDtos = detail?.tblPermitRoutesDtos;
        if(Array.isArray(routeDtos)){
          for(const r of routeDtos){
            const si = r?.streetInfo || r?.streetInfos || r?.streets || r?.streetInfoDtos;
            if(Array.isArray(si)){
              for(const s of si){
                const name = first(s?.streetName, s?.nameAr, s?.name, s?.descAr);
                if(name) out.push(String(name).trim());
              }
            } else if(si && typeof si === 'object'){
              const name = first(si?.streetName, si?.nameAr, si?.name, si?.descAr);
              if(name) out.push(String(name).trim());
            }
            const direct = first(r?.streetName, r?.nameAr);
            if(direct) out.push(String(direct).trim());
          }
        }
        const unique = [...new Set(out.filter(Boolean))];
        return unique.join('، ');
      }

      function coords(detail){
        const c = detail?.coordinatePermitRequestModel;
        if(Array.isArray(c) && c.length){
          const p = c[0] || {};
          const lon = first(p.longitude,p.lon,p.lng,p.xCoordinate,p.x);
          const lat = first(p.latitude,p.lat,p.yCoordinate,p.y);
          if(lon!=='' && lat!=='') return `${lat}, ${lon}`;
        }
        return '';
      }

      function banSupervisor(detail){
        const u=detail?.unBlockingRequests;
        if(Array.isArray(u)){
          if(!u.length) return 'لايوجد';
          const names=[];
          for(const x of u){
            const n=first(
              x?.blockingRequestDetailModel?.supervisor?.partner_name,
              x?.blockingRequestDetailModel?.supervisor?.partnerName,
              x?.banSupervisor,
              x?.unBlockingSupervisor,
              x?.supervisorName,
              x?.banSupervisorName,
              x?.requestSupervisorName
            );
            if(n&&!names.includes(String(n).trim()))names.push(String(n).trim());
          }
          return names.length?names.join('، '):'';
        }
        if(u===null) return 'لايوجد';
        return '';
      }

      function scalarText(v){
        if(v===undefined||v===null)return '';
        if(typeof v==='string'||typeof v==='number'||typeof v==='boolean')return String(v).trim();
        if(typeof v==='object')return first(v?.nameAr,v?.name_ar,v?.name,v?.descAr,v?.descriptionAr,v?.description,v?.value);
        return '';
      }
      function deepCandidates(root,keyRe,valueRe=null,max=30){
        const out=[],seen=new WeakSet(),q=[{v:root,p:'$'}];
        while(q.length&&out.length<max){
          const {v,p}=q.shift();
          if(!v||typeof v!=='object'||seen.has(v))continue; seen.add(v);
          for(const [k,val] of Object.entries(v)){
            const path=p+'.'+k;
            if(keyRe.test(k)){
              const s=scalarText(val);
              if(s && (!valueRe||valueRe.test(s))) out.push({path,value:s});
            }
            if(val&&typeof val==='object')q.push({v:val,p:path});
          }
        }
        return out;
      }
      function firstNamedCandidate(cands){
        for(const c of cands||[]){
          const s=String(c?.value||'').trim();
          if(s && !/^\d+(?:\.\d+)?$/.test(s) && s.length>2)return c;
        }
        return null;
      }
      function firstDateCandidate(cands){
        for(const c of cands||[]){
          const s=String(c?.value||'').trim();
          if(/\d{4}[-\/]\d{1,2}[-\/]\d{1,2}|\d{1,2}[-\/]\d{1,2}[-\/]\d{4}/.test(s))return c;
        }
        return null;
      }
      function derivedInternalStatus(statusReq){
        const s=normalizeHealText(statusReq);
        if(/مقبول\s*تلقائ/u.test(s))return 'مقبول تلقائياً';
        if(/مقبول/u.test(s))return 'مقبول';
        if(/معاد/u.test(s))return 'مرفوض';
        return 'تحت الإجراء';
      }
      function actionProcessorName(flow,statusReq){
        const s=normalizeHealText(statusReq),isAuto=/مقبول\s*تلقائ/u.test(s),isAccepted=/مقبول/u.test(s),isReturned=/معاد/u.test(s);
        if(!isAuto&&!isAccepted&&!isReturned)return '';
        const log=Array.isArray(flow?.changeLog)?flow.changeLog:[];
        for(let i=log.length-1;i>=0;i--){const x=log[i]||{},n=first(x.requestReviewer,x.reviewerName,x.processorName,x.processedBy,x.actionBy,x.employeeName);if(n)return n}
        const direct=first(flow?.processor?.name,flow?.handler?.name,flow?.assignee?.name,flow?.processedBy?.name,flow?.actionBy?.name);
        if(direct)return direct;
        return isAuto?'قبول تلقائي':'';
      }
      function mapRecord(flow){
        const detail = flow?.permitDetailModel || flow?.permit || flow?.permitDetails || flow;
        const wp = detail?.workPath || {};
        const ex = detail?.excavationDetails || {};
        const project = detail?.project || {};
        const length = num(first(wp.pathLength, detail?.pathLength));
        const width  = num(first(wp.pathWidth, detail?.pathWidth));
        const depth  = num(first(wp.pathDepth, detail?.pathDepth));
        const volume = [length,width,depth].every(v=>v!==null) ? length*width*depth : '';

        const requestNo = first(
          flow?.id,
          flow?.requestId,
          flow?.permitRequestFlowId
        );

        const licenseNo = first(
          detail?.requestId,
          flow?.permitRequestNumber,
          flow?.requestNumber,
          detail?.permitRequestNumber
        );

        const owner = first(
          project?.projectSupervisorEntityAr,
          detail?.owner?.name,
          detail?.assetOwnerName,
          ''
        );

        const requestDate = first(
          flow?.addedDate,
          flow?.requestActionDate,
          detail?.requestActionDate,
          ''
        );

        const statusReq = arDesc(
          flow?.closureRequestStatusJson ||
          flow?.requestStatusJson ||
          flow?.requestStatus
        );

        const statusPermit = arDesc(
          detail?.permitStatus ||
          detail?.permitRequesStatus
        );

        const consultantCandidates=deepCandidates(detail,/(?:consultant|استشاري)/i);
        const consultantNameCandidate=firstNamedCandidate(consultantCandidates);
        const projectCandidates=deepCandidates(detail,/(?:projectName|project_name|projectTitle|workDescription|work_description|description|وصف.*عمل|اسم.*مشروع)/i);
        const projectNameCandidate=firstNamedCandidate(projectCandidates);
        const deadlineCandidates=deepCandidates(flow,/(?:deadline|processing.*(?:end|expiry|expire)|expiry|expiresAt|available.*close|processingPeriodEnd|انتهاء.*معالجة|متاح.*إغلاق)/i);
        const deadlineCandidate=firstDateCandidate(deadlineCandidates);
        const handlerCandidates=deepCandidates(flow,/(?:processor|handler|assignee|processedBy|actionBy|employeeName|requestReviewer|reviewerName|اسم.*معالج)/i);
        const handlerCandidate=firstNamedCandidate(handlerCandidates);
        const initialCloseCandidates=deepCandidates(flow,/(?:initial.*clos|first.*clos|closure.*date|closedAt|تاريخ.*إغلاق.*أولي)/i);
        const initialCloseCandidate=firstDateCandidate(initialCloseCandidates);
        const workDescCandidates=deepCandidates(detail,/(?:workDescription|work_description|workDesc|descriptionAr|وصف.*عمل)/i);
        const workDescCandidate=firstNamedCandidate(workDescCandidates);

        const rawEnglish=[
          ...collectRawEnglishFields_(flow,'flow'),
          ...collectRawEnglishFields_(detail,'detail'),
          ...collectRawEnglishFields_(project,'project')
        ];
        const rawEnglishUnique=[...new Set(rawEnglish)].slice(0,500);
        const rawApiTrace=[
          ...collectRawApiTrace_(flow,'flow'),
          ...collectRawApiTrace_(detail,'detail'),
          ...collectRawApiTrace_(project,'project')
        ];

        const row = {
          'اسم المقاول': first(detail?.contractor?.name, detail?.contractor?.company_name_ar),
          'رقم الرخصة': licenseNo,
          'رقم أمر الإغلاق': requestNo,
          'مدة الرخصة': first(wp?.duration, ex?.duration, detail?.lastPermitDuration),
          'تاريخ إصدار الرخصة': first(ex?.excavationStartDate, detail?.permitActivationDate, detail?.permitRequestDate),
          'تاريخ نهاية الرخصة': first(ex?.excavationEndDate, detail?.permitEndDate),
          'حالة الرخصة': statusPermit,
          'اسم الجهة المشرفة': owner,
          'اسم الاستشاري': first(detail?.consultant?.consultant_name_ar, detail?.consultant?.name, detail?.consultant?.company_name_ar, consultantNameCandidate?.value),
          'طول الرخصة': length ?? '',
          'عرض المسار': width ?? '',
          'عمق المسار': depth ?? '',
          'حجم الحفرية': volume,
          'نوع الحفر': first(wp?.excavationTypeDescription, arDesc(ex?.excavationTypes)),
          'المختبر': first(detail?.laboratory?.Laboratory_Name_Ar, detail?.laboratory?.name, detail?.laboratory?.company_name_ar),
          'اسم الشارع': streetNames(detail),
          'الحي': first(detail?.tblPermitRoutesDtos?.[0]?.neighborhood, wp?.district?.descAr, detail?.district?.descAr),
          'البلدية': owner,
          'إحداثيات الموقع': coords(detail),
          'الجهات الحاضرة': banSupervisor(detail),
          'نوع الخدمة الفرعية': arDesc(ex?.subserviceTypes),
          'نوع الخدمة': arDesc(ex?.excavationTypes),
          'تاريخ طلب الإغلاق': requestDate,
          'حالة طلب الإغلاق': statusReq,
          'الحالة': derivedInternalStatus(statusReq),
          'وصف طريقة الحفر': arDesc(ex?.excavationMethods),
          'اسم القطاع': owner,
          'اسم المشروع': first(project?.name, project?.projectName, project?.nameAr, detail?.projectName, projectNameCandidate?.value, detail?.excavationDetails?.description, workDescCandidate?.value),
          'تاريخ الإغلاق الأولي': first(initialCloseCandidate?.value, flow?.initialClosureDate, flow?.closureDate),
          'انتهاء فترة المعالجة': first(flow?.processingPeriodEnd, flow?.processingDeadline, flow?.deadline, deadlineCandidate?.value),
          'متاح للإغلاق خلال - تاريخ ووقت': first(flow?.processingPeriodEnd, flow?.processingDeadline, flow?.deadline, deadlineCandidate?.value),
          'اسم المعالج': actionProcessorName(flow,statusReq),
          'وصف العمل': first(detail?.excavationDetails?.description, detail?.workDescription, project?.workDescription, workDescCandidate?.value),
          'مصدر الرخصة': source?.id || '',
          'مصدر اسم الاستشاري': first(detail?.consultant?.name, detail?.consultant?.company_name_ar) ? 'API: consultant' : (consultantNameCandidate?.path||''),
          'مرشحات اسم الاستشاري': consultantCandidates.slice(0,8).map(x=>`${x.path}=${x.value}`).join(' | '),
          'مصدر اسم المشروع': first(project?.name, project?.projectName, project?.nameAr, detail?.projectName) ? 'API: project' : (projectNameCandidate?.path||workDescCandidate?.path||''),
          'مرشحات اسم المشروع / وصف العمل': [...projectCandidates.slice(0,6),...workDescCandidates.slice(0,4)].map(x=>`${x.path}=${x.value}`).join(' | '),
          'مصدر انتهاء فترة المعالجة': first(flow?.processingPeriodEnd, flow?.processingDeadline, flow?.deadline) ? 'API: flow' : (deadlineCandidate?.path||''),
          'مرشحات انتهاء فترة المعالجة': deadlineCandidates.slice(0,10).map(x=>`${x.path}=${x.value}`).join(' | '),
          'آخر تحديث من المركز': new Date().toISOString(),
          'RAW English Fields': rawEnglishUnique.join(' | '),
          'RAW English Field Count': rawEnglishUnique.length,
          'RAW English Sources': ['flow','detail','project'].filter(x=>rawEnglishUnique.some(v=>v.startsWith(x+'.'))).join(' | '),
          'RAW API Trace JSON': JSON.stringify(rawApiTrace)
        };
        const critical=['اسم الاستشاري','اسم المشروع','إحداثيات الموقع'];
        if(isSupervisoryProcessingStatus(row['حالة طلب الإغلاق']))critical.push('انتهاء فترة المعالجة');
        const missingCritical=critical.filter(k=>isMissingHealValue(row[k]));
        row['حالة اكتمال البيانات']=missingCritical.length?'ناقص - يحتاج استكمال':'مكتمل للحقول الحرجة';
        row['الحقول الناقصة']=missingCritical.join('، ');

        const foundFields = fields.filter(f => row[f] !== '' && row[f] !== null && row[f] !== undefined);
        return {
          licenseNumber:String(licenseNo || ''),
          flowId:String(flow?.id ?? ''),
          coverage:{found:foundFields.length, required:fields.length, missing:fields.filter(f=>!foundFields.includes(f))},
          row
        };
      }

      function looksLikeFlow(o){
        if(!o || typeof o!=='object') return false;
        if(o.permitDetailModel && typeof o.permitDetailModel==='object') return true;
        if((o.closureRequestStatusJson || o.requestTypeJson) && (o.id || o.permitId)) return true;
        if(o.requestId && (o.contractor || o.excavationDetails || o.workPath)) return true;
        return false;
      }

      const records = [];
      const recordKeys = new Set();
      const queue = [];
      const seen = new WeakSet();
      let inspectedObjects = 0;
      let angularContexts = 0;
      let candidateArrays = 0;

      function addObject(obj, path, depth){
        if(!obj || typeof obj!=='object') return;
        if(depth > MAX_DEPTH) return;
        if(seen.has(obj)) return;
        seen.add(obj);
        queue.push({obj,path,depth});
      }

      // Seed only from visible application DOM + framework contexts.
      const tableLike = Array.from(document.querySelectorAll(
        'table,tbody,tr,[role="table"],[role="row"],app-root,[class*="table"],[class*="grid"],[class*="request"],[class*="permit"]'
      )).slice(0,2500);

      for(const el of tableLike){
        try{
          if(el.__ngContext__){
            angularContexts++;
            addObject(el.__ngContext__, 'DOM.__ngContext__', 0);
          }
        }catch{}
      }

      // Angular debug API, when the application exposes it itself.
      try{
        if(window.ng && typeof window.ng.getComponent==='function'){
          const candidates = Array.from(document.querySelectorAll('app-root,router-outlet,table,[role="table"]')).slice(0,50);
          for(const el of candidates){
            try{
              const comp = window.ng.getComponent(el);
              if(comp) addObject(comp,'window.ng.getComponent(...)',0);
            }catch{}
          }
        }
      }catch{}

      while(queue.length && inspectedObjects < MAX_OBJECTS && records.length < MAX_RECORDS){
        const {obj,path,depth} = queue.shift();
        inspectedObjects++;

        if(looksLikeFlow(obj)){
          const mapped = mapRecord(obj);
          const key = mapped.licenseNumber || mapped.flowId || `${records.length}`;
          if(!recordKeys.has(key)){
            recordKeys.add(key);
            records.push({...mapped, sourcePath:path});
          }
        }

        if(Array.isArray(obj)){
          if(obj.length >= 2) candidateArrays++;
          const len = Math.min(obj.length, MAX_ARRAY);
          for(let i=0;i<len;i++){
            const v = obj[i];
            if(v && typeof v==='object') addObject(v, `${path}[${i}]`, depth+1);
          }
          continue;
        }

        let keys=[];
        try{ keys = Object.keys(obj).slice(0,400); }catch{}
        for(const k of keys){
          if(forbiddenKey.test(k)) continue;
          if(sensitiveField.test(k)) continue;
          let v;
          try{ v=obj[k]; }catch{ continue; }
          if(v && typeof v==='object'){
            addObject(v, `${path}.${k}`, depth+1);
          }
        }
      }

      // DOM-visible fallback: license/status only, not counted as full records.
      const visibleText = Array.from(document.querySelectorAll('tbody tr,[role="row"]'))
        .filter(el=>{
          const r=el.getBoundingClientRect();
          return r.width>0 && r.height>0;
        })
        .slice(0,500)
        .map(el=>norm(el.innerText||el.textContent||''))
        .filter(Boolean);

      const coverageDist = {};
      for(const r of records){
        const k = `${r.coverage.found}/${r.coverage.required}`;
        coverageDist[k]=(coverageDist[k]||0)+1;
      }

      const best = [...records].sort((a,b)=>b.coverage.found-a.coverage.found).slice(0,20);

      return {
        ok:true,
        url:location.href,
        title:document.title,
        stats:{
          inspectedObjects,
          angularContexts,
          candidateArrays,
          recordsFound:records.length,
          visibleRows:visibleText.length
        },
        coverageDistribution:coverageDist,
        bestRecords:best,
        sampleVisibleRows:visibleText.slice(0,12),
        note: records.length
          ? 'تم العثور على بيانات رخص محملة مسبقاً داخل حالة الصفحة.'
          : 'لم أجد نماذج رخص قابلة للاستخراج داخل حالة الصفحة الحالية.'
      };
    }
  });

  const result = injected?.[0]?.result || {ok:false,error:'لم يرجع فحص حالة الصفحة نتيجة.'};
  await chrome.storage.local.set({
    rasidPageStateLastResult:{
      ...result,
      testedAt:new Date().toISOString(),
      tabId
    }
  });
  return result;
}


// ============================================================
// v0.18.0 - 100 logical workers orchestrator
// Worker i owns pages: i, i+100, i+200, ...
// Physical tabs are pooled to avoid opening 100 Chrome tabs at once.
// Default physical concurrency = 25, adaptive jobs may scale higher when the center remains stable.
// ============================================================

const RASID_WORKER_TOTAL = 100;
const RASID_WORKER_DEFAULT_CONCURRENCY = 25;
const RASID_WORKER_MAX_CONCURRENCY = 100;
const RASID_ORCH_KEY = 'rasid100WorkerOrchestrator';

async function orchGet(){
  const d=await chrome.storage.local.get(RASID_ORCH_KEY);
  return d?.[RASID_ORCH_KEY]||null;
}
async function orchSet(v){
  await chrome.storage.local.set({[RASID_ORCH_KEY]:v});
  return v;
}
async function orchPatch(patch){
  const cur=await orchGet()||{};
  return orchSet({...cur,...patch,updatedAt:new Date().toISOString()});
}

function buildLogicalWorkers(totalPages,totalWorkers=RASID_WORKER_TOTAL){
  totalPages=Math.max(0,Number(totalPages||0));
  totalWorkers=Math.min(RASID_WORKER_TOTAL,Math.max(1,Number(totalWorkers||RASID_WORKER_TOTAL)));
  const workers=[];
  for(let i=1;i<=totalWorkers;i++){
    if(i>totalPages)break;
    const pages=[];
    for(let p=i;p<=totalPages;p+=totalWorkers)pages.push(p);
    workers.push({
      id:i,
      startPage:i,
      pages,
      index:0,
      currentPage:null,
      completedPages:[],
      failedPages:[],
      status:'queued',
      processedLicenses:0,
      lastError:''
    });
  }
  return workers;
}

async function getActiveLicensingTab(){
  const tabs=await chrome.tabs.query({});
  return tabs.find(t=>/^https:\/\/es\.ripc\.gov\.sa\//i.test(t.url||''))||null;
}

async function createWorkerTab(sourceTab,workerId){
  const tab=await chrome.tabs.create({
    url:sourceTab.url,
    active:false,
    pinned:false
  });
  return {
    workerId,
    tabId:tab.id,
    createdAt:new Date().toISOString()
  };
}

async function waitTabComplete(tabId,timeoutMs=45000){
  const start=Date.now();
  while(Date.now()-start<timeoutMs){
    try{
      const t=await chrome.tabs.get(tabId);
      if(t.status==='complete')return true;
    }catch{return false;}
    await new Promise(r=>setTimeout(r,500));
  }
  return false;
}

async function sendToWorkerTab(tabId,msg){
  await waitTabComplete(tabId,45000);
  // give the extension content script a moment to initialize
  await new Promise(r=>setTimeout(r,900));
  return chrome.tabs.sendMessage(tabId,msg);
}

async function updateWorkerState(workerId,fn){
  const orch=await orchGet();
  if(!orch)return null;
  const workers=[...(orch.workers||[])];
  const idx=workers.findIndex(w=>Number(w.id)===Number(workerId));
  if(idx<0)return orch;
  workers[idx]=fn({...workers[idx]})||workers[idx];
  return orchSet({...orch,workers,updatedAt:new Date().toISOString()});
}

async function runOneLogicalWorker(workerId,tabId){
  while(true){
    let orch=await orchGet();
    if(!orch || orch.stopRequested)return;
    const w=(orch.workers||[]).find(x=>Number(x.id)===Number(workerId));
    if(!w || w.index>=w.pages.length){
      await updateWorkerState(workerId,x=>({...x,status:'done',currentPage:null}));
      return;
    }

    const page=Number(w.pages[w.index]);
    await updateWorkerState(workerId,x=>({...x,status:'running',currentPage:page,lastError:''}));

    let result;
    try{
      result=await sendToWorkerTab(tabId,{
        type:'RUN_LOGICAL_WORKER_PAGE',
        page,
        workerId,
        totalWorkers:orch.totalWorkers||RASID_WORKER_TOTAL
      });
    }catch(e){
      result={ok:false,error:String(e?.message||e)};
    }

    if(result?.ok){
      await updateWorkerState(workerId,x=>({
        ...x,
        status:'queued',
        currentPage:null,
        index:x.index+1,
        completedPages:[...(x.completedPages||[]),page],
        processedLicenses:Number(x.processedLicenses||0)+Number(result.visibleRows||0),
        lastError:''
      }));
    }else{
      await updateWorkerState(workerId,x=>({
        ...x,
        status:'error',
        currentPage:page,
        failedPages:[...(x.failedPages||[]),page],
        lastError:result?.error||'فشل غير محدد'
      }));
      return;
    }
  }
}

async function orchPump(){
  let orch=await orchGet();
  if(!orch || orch.status!=='running' || orch.stopRequested)return;

  const runningIds=new Set((orch.activeRuns||[]).map(x=>Number(x.workerId)));
  const candidates=(orch.workers||[]).filter(w=>
    w.status==='queued' &&
    w.index<w.pages.length &&
    !runningIds.has(Number(w.id))
  );

  const slots=Math.max(0,Number(orch.concurrency||RASID_WORKER_DEFAULT_CONCURRENCY)-runningIds.size);
  if(slots<=0)return;

  for(const w of candidates.slice(0,slots)){
    orch=await orchGet();
    if(!orch || orch.stopRequested)return;

    const source=await getActiveLicensingTab();
    if(!source){
      await orchPatch({status:'error',error:'لم أجد تبويب منصة التراخيص.'});
      return;
    }

    let wt;
    try{
      wt=await createWorkerTab(source,w.id);
    }catch(e){
      await updateWorkerState(w.id,x=>({...x,status:'error',lastError:'تعذر إنشاء تبويب العامل: '+String(e?.message||e)}));
      continue;
    }

    const cur=await orchGet();
    await orchSet({
      ...cur,
      activeRuns:[...(cur.activeRuns||[]),wt],
      updatedAt:new Date().toISOString()
    });

    (async()=>{
      try{
        await runOneLogicalWorker(w.id,wt.tabId);
      }finally{
        try{await chrome.tabs.remove(wt.tabId);}catch{}
        const latest=await orchGet();
        if(latest){
          const active=(latest.activeRuns||[]).filter(x=>Number(x.workerId)!==Number(w.id));
          const workers=latest.workers||[];
          const finished=workers.every(x=>x.status==='done' || x.status==='error');
          await orchSet({
            ...latest,
            activeRuns:active,
            status:finished ? 'done' : latest.status,
            finishedAt:finished ? new Date().toISOString() : latest.finishedAt,
            updatedAt:new Date().toISOString()
          });
          if(!finished && latest.status==='running' && !latest.stopRequested){
            setTimeout(orchPump,500);
          }
        }
      }
    })();
  }
}

async function start100WorkerOrchestrator({totalPages,concurrency}={}){
  totalPages=Math.max(1,Number(totalPages||0));
  concurrency=Math.min(
    RASID_WORKER_MAX_CONCURRENCY,
    Math.max(1,Number(concurrency||RASID_WORKER_DEFAULT_CONCURRENCY))
  );

  const workers=buildLogicalWorkers(totalPages,RASID_WORKER_TOTAL);
  const orch={
    version:'0.18.0',
    status:'running',
    stopRequested:false,
    totalPages,
    totalWorkers:RASID_WORKER_TOTAL,
    logicalWorkers:workers.length,
    concurrency,
    workers,
    activeRuns:[],
    startedAt:new Date().toISOString(),
    updatedAt:new Date().toISOString(),
    error:''
  };
  await orchSet(orch);
  setTimeout(orchPump,200);
  return {ok:true,...orch};
}

async function stop100WorkerOrchestrator(){
  const orch=await orchGet();
  if(!orch)return {ok:true,exists:false};
  const active=[...(orch.activeRuns||[])];
  await orchSet({...orch,status:'stopped',stopRequested:true,updatedAt:new Date().toISOString()});
  for(const a of active){
    try{await chrome.tabs.remove(a.tabId);}catch{}
  }
  const final=await orchGet();
  return {ok:true,exists:true,state:final};
}

async function workerOrchestratorStatus(){
  const orch=await orchGet();
  if(!orch)return {ok:true,exists:false};

  const workers=orch.workers||[];
  const completedPages=workers.reduce((n,w)=>n+(w.completedPages||[]).length,0);
  const failedPages=workers.reduce((n,w)=>n+(w.failedPages||[]).length,0);
  const processedLicenses=workers.reduce((n,w)=>n+Number(w.processedLicenses||0),0);
  const doneWorkers=workers.filter(w=>w.status==='done').length;
  const errorWorkers=workers.filter(w=>w.status==='error').length;
  const queuedWorkers=workers.filter(w=>w.status==='queued').length;
  const runningWorkers=workers.filter(w=>w.status==='running').length;

  return {
    ok:true,
    exists:true,
    state:{
      ...orch,
      summary:{
        completedPages,
        failedPages,
        processedLicenses,
        doneWorkers,
        errorWorkers,
        queuedWorkers,
        runningWorkers,
        activePhysicalTabs:(orch.activeRuns||[]).length
      }
    }
  };
}




async function getCurrentLicensingTabContext(){
  const activeTabs=await chrome.tabs.query({active:true,currentWindow:true});
  let tab=activeTabs.find(t=>/^https:\/\/es\.ripc\.gov\.sa\//i.test(t.url||''))||null;

  if(!tab){
    const allTabs=await chrome.tabs.query({});
    tab=allTabs.find(t=>/^https:\/\/es\.ripc\.gov\.sa\//i.test(t.url||''))||null;
  }

  if(!tab || !Number.isInteger(tab.id)){
    return {ok:false,error:'لم أجد تبويب منصة التراخيص. افتح منصة التراخيص ثم أعد المحاولة.'};
  }

  return {
    ok:true,
    tabId:tab.id,
    url:tab.url||'',
    active:!!tab.active,
    title:tab.title||''
  };
}

// ============================================================
// v0.18.1 - Auto Sharded Workers
// 64 rows/page, 25 licenses/task, maximum 100 physical workers.
// Central claims guarantee a license is processed by only one worker.
// ============================================================

const AUTO_ORCH_KEY='rasidAutoShardOrchestrator';
const AUTO_CLAIMS_KEY='rasidAutoShardClaims';
const AUTO_MAX_WORKERS=100;
const AUTO_PAGE_SIZE=64;
const AUTO_SHARD_SIZE=25;
let autoClaimMutex=Promise.resolve();
let autoTaskMutex=Promise.resolve();

function withAutoLock(kind,fn){
  const key=kind==='task'?'task':'claim';
  const prev=key==='task'?autoTaskMutex:autoClaimMutex;
  const next=prev.then(fn,fn);
  if(key==='task')autoTaskMutex=next.catch(()=>{});
  else autoClaimMutex=next.catch(()=>{});
  return next;
}

async function autoGetState(){
  return (await chrome.storage.local.get(AUTO_ORCH_KEY))[AUTO_ORCH_KEY]||null;
}
async function autoSetState(v){
  await chrome.storage.local.set({[AUTO_ORCH_KEY]:v});
  return v;
}
async function autoGetClaims(){
  return (await chrome.storage.local.get(AUTO_CLAIMS_KEY))[AUTO_CLAIMS_KEY]||{};
}
async function autoSetClaims(v){
  await chrome.storage.local.set({[AUTO_CLAIMS_KEY]:v});
  return v;
}

function buildAutoTasks(totalItems){
  totalItems=Math.max(0,Number(totalItems||0));
  const pages=Math.ceil(totalItems/AUTO_PAGE_SIZE);
  const tasks=[];
  let seq=1;
  for(let p=1;p<=pages;p++){
    const remaining=totalItems-(p-1)*AUTO_PAGE_SIZE;
    const rowsOnPage=Math.min(AUTO_PAGE_SIZE,Math.max(0,remaining));
    for(let from=0;from<rowsOnPage;from+=AUTO_SHARD_SIZE){
      const to=Math.min(rowsOnPage,from+AUTO_SHARD_SIZE);
      tasks.push({
        id:`P${p}-${from+1}-${to}`,
        seq:seq++,
        page:p,
        from,
        to,
        size:to-from,
        status:'queued',
        workerId:null,
        attempts:0,
        completed:0,
        failed:0,
        skipped:0,
        claimed:0,
        lastError:''
      });
    }
  }
  return tasks;
}

async function cleanupExpiredClaims(){
  const claims=await autoGetClaims();
  const now=Date.now();
  let changed=false;
  for(const [license,c] of Object.entries(claims)){
    if(c?.status==='processing' && Number(c.expiresAt||0)<now){
      delete claims[license];
      changed=true;
    }
  }
  if(changed)await autoSetClaims(claims);
  return claims;
}

async function planAndClaimWorkerRows(msg,sender){
  return withAutoLock('claim',async()=>{
    const rows=(msg.rows||[]).filter(r=>String(r?.licenseNumber||'').trim());
    const taskId=String(msg.taskId||'');
    const workerId=Number(msg.workerId||0);
    const tabId=Number(sender?.tab?.id||0);
    if(!taskId || !workerId || !tabId)return {ok:false,error:'بيانات Claim غير مكتملة.'};

    // Reuse smart DB plan without Google per-license sync.
    const plan=await planPageRows(rows);

    // Persist list-row metadata locally only.
    await putRows(rows,msg.section);

    const claims=await cleanupExpiredClaims();
    const now=Date.now();
    const leaseMs=45*60*1000;
    const claimedRows=[];
    const skippedClaimed=[];
    const fetchRows=Array.isArray(plan.fetchRows)?plan.fetchRows:[];

    for(const row of fetchRows){
      const n=String(row.licenseNumber||'').trim();
      if(!n)continue;
      const existing=claims[n];
      if(existing && ['processing','complete'].includes(existing.status)){
        skippedClaimed.push(n);
        continue;
      }
      claims[n]={
        licenseNumber:n,
        taskId,
        workerId,
        tabId,
        status:'processing',
        claimedAt:now,
        expiresAt:now+leaseMs
      };
      claimedRows.push(row);
    }
    await autoSetClaims(claims);

    return {
      ok:true,
      total:rows.length,
      claimedRows,
      skippedComplete:(plan.unchanged||[]).length,
      skippedClaimed:skippedClaimed.length,
      skippedClaimedLicenses:skippedClaimed,
      incomplete:plan.incomplete||[],
      statusUpdated:plan.statusUpdated||[]
    };
  });
}

async function saveWorkerDetailsLocal(msg){
  const hint=String(msg.licenseNumberHint||msg.details?.['رقم الرخصة']||'').trim();
  const saved=await saveDetails(msg.details||{},msg.page||{},hint);
  return {ok:true,...saved};
}

async function finishWorkerTask(msg){
  return withAutoLock('claim',async()=>{
    const taskId=String(msg.taskId||'');
    const workerId=Number(msg.workerId||0);
    const completed=(msg.completed||[]).map(x=>String(x?.licenseNumber||x||'').trim()).filter(Boolean);
    const failed=(msg.failed||[]).map(x=>String(x?.licenseNumber||x||'').trim()).filter(Boolean);
    const changed=(msg.statusUpdated||[]).map(x=>String(x?.licenseNumber||x||'').trim()).filter(Boolean);

    const claims=await autoGetClaims();
    for(const n of completed){
      if(claims[n] && String(claims[n].taskId)===taskId){
        claims[n]={...claims[n],status:'complete',completedAt:Date.now(),expiresAt:0};
      }
    }
    for(const n of failed){
      if(claims[n] && String(claims[n].taskId)===taskId){
        delete claims[n]; // release for retry
      }
    }
    if(msg.releaseAll){
      for(const [n,c] of Object.entries(claims)){
        if(String(c?.taskId)===taskId && Number(c?.workerId)===workerId && c?.status==='processing'){
          delete claims[n];
        }
      }
    }
    await autoSetClaims(claims);

    // One Google batch per worker task, never per license.
    const syncIds=[...new Set([...completed,...changed])];
    let sync={ok:true,total:0,skipped:true};
    if(syncIds.length){
      try{
        sync=await syncPageToGoogle(syncIds,msg.sectionType||'owner');
      }catch(e){
        sync={ok:false,error:String(e?.message||e),total:syncIds.length};
      }
    }
    return {ok:true,completed:completed.length,failed:failed.length,statusUpdated:changed.length,sync};
  });
}

async function claimNextAutoTask(workerId){
  return withAutoLock('task',async()=>{
    const st=await autoGetState();
    if(!st || st.status!=='running' || st.stopRequested)return null;

    const tasks=[...(st.tasks||[])];
    const idx=tasks.findIndex(t=>t.status==='queued');
    if(idx<0)return null;

    tasks[idx]={
      ...tasks[idx],
      status:'running',
      workerId:Number(workerId),
      attempts:Number(tasks[idx].attempts||0)+1,
      startedAt:new Date().toISOString()
    };
    await autoSetState({...st,tasks,updatedAt:new Date().toISOString()});
    return tasks[idx];
  });
}

async function finishAutoTask(taskId,result){
  return withAutoLock('task',async()=>{
    const st=await autoGetState();
    if(!st)return null;
    const tasks=[...(st.tasks||[])];
    const idx=tasks.findIndex(t=>String(t.id)===String(taskId));
    if(idx<0)return st;

    const t=tasks[idx];
    const failed=Number(result?.failed||0);
    const hardFailure=!result?.ok;
    const retry=(hardFailure || failed>0) && Number(t.attempts||0)<3 && !st.stopRequested;

    tasks[idx]={
      ...t,
      status:retry?'queued':(hardFailure?'error':'done'),
      workerId:retry?null:t.workerId,
      completed:Number(result?.completed||0),
      failed,
      skipped:Number(result?.skipped||0),
      claimed:Number(result?.claimed||0),
      lastStage:String(result?.stage||''),
      lastError:String(result?.error||''),
      lastVisibleRows:Number(result?.visibleRows||0),
      finishedAt:retry?'':new Date().toISOString()
    };

    const done=tasks.filter(x=>x.status==='done').length;
    const errors=tasks.filter(x=>x.status==='error').length;
    const queued=tasks.filter(x=>x.status==='queued').length;
    const running=tasks.filter(x=>x.status==='running').length;
    const allTerminal=(done+errors)===tasks.length;

    await autoSetState({
      ...st,
      tasks,
      status:allTerminal?'done':st.status,
      finishedAt:allTerminal?new Date().toISOString():st.finishedAt,
      updatedAt:new Date().toISOString()
    });
    return tasks[idx];
  });
}

async function waitWorkerTabReady(tabId,timeoutMs=60000){
  const start=Date.now();
  while(Date.now()-start<timeoutMs){
    try{
      const t=await chrome.tabs.get(tabId);
      if(t.status==='complete'){
        await new Promise(r=>setTimeout(r,1100));
        return true;
      }
    }catch{return false;}
    await new Promise(r=>setTimeout(r,450));
  }
  return false;
}


let autoRegistryMutex=Promise.resolve();

function withAutoRegistryLock(fn){
  const next=autoRegistryMutex.then(fn,fn);
  autoRegistryMutex=next.catch(()=>{});
  return next;
}

async function registerAutoWorkerTab(workerId,tabId){
  return withAutoRegistryLock(async()=>{
    const st=await autoGetState();
    if(!st)return;
    const tabs=(st.workerTabs||[]).filter(x=>Number(x.tabId)!==Number(tabId));
    tabs.push({workerId:Number(workerId),tabId:Number(tabId)});
    await autoSetState({...st,workerTabs:tabs,updatedAt:new Date().toISOString()});
  });
}

async function unregisterAutoWorkerTab(tabId){
  return withAutoRegistryLock(async()=>{
    const st=await autoGetState();
    if(!st)return;
    await autoSetState({
      ...st,
      workerTabs:(st.workerTabs||[]).filter(x=>Number(x.tabId)!==Number(tabId)),
      updatedAt:new Date().toISOString()
    });
  });
}

async function durableWorkerProgress(msg,sender){
  const tabId=Number(sender?.tab?.id||msg.tabId||0);
  const workerId=Number(msg.workerId||0);
  const taskId=String(msg.taskId||'');
  if(!taskId || !workerId)return {ok:false,error:'تقرير Worker ناقص.'};

  if(msg.terminal===true){
    const result=msg.result||{ok:false,error:'انتهت المهمة بدون نتيجة.'};
    await finishAutoTask(taskId,result);

    // Mark this worker slot idle and immediately assign its next task.
    setTimeout(()=>autoWorkerLoop(workerId,tabId),120);
  }

  return {ok:true};
}

async function autoWorkerLoop(workerId,tabId){
  const st=await autoGetState();
  if(!st || st.status!=='running' || st.stopRequested)return;

  const task=await claimNextAutoTask(workerId);
  if(!task)return;

  let accepted=false;
  let err='';
  try{
    await waitWorkerTabReady(tabId);
    const ack=await chrome.tabs.sendMessage(tabId,{
      type:'START_DURABLE_AUTO_SHARD_TASK',
      task,
      workerId
    });
    accepted=!!ack?.ok;
    err=ack?.error||'';
  }catch(e){
    err=String(e?.message||e);
  }

  // Only START command failure is terminal here.
  // Navigation during the real task is handled by durable content state.
  if(!accepted){
    await finishAutoTask(task.id,{
      ok:false,
      stage:'worker-start',
      error:err||'تعذر تسليم المهمة للعامل.',
      failed:task.size||0
    });
    setTimeout(()=>autoWorkerLoop(workerId,tabId),250);
  }
}

async function startAutoShardOrchestrator(msg,sender){
  let sourceTabId=Number(msg.sourceTabId||sender?.tab?.id||0);
  let sourceUrl=String(msg.sourceUrl||'');
  const totalItems=Number(msg.totalItems||0);
  const sectionType=String(msg.sectionType||'owner');

  if(!sourceTabId || !sourceUrl){
    const ctx=await getCurrentLicensingTabContext();
    if(ctx?.ok){
      sourceTabId=ctx.tabId;
      sourceUrl=ctx.url;
    }
  }

  if(!sourceTabId || !totalItems || !sourceUrl){
    return {ok:false,error:'تعذر تحديد تبويب منصة التراخيص أو بيانات التوزيع.'};
  }

  // Stop/clear previous auto run first.
  const old=await autoGetState();
  if(old?.workerTabs?.length){
    for(const x of old.workerTabs){try{await chrome.tabs.remove(x.tabId);}catch{}}
  }

  await autoSetClaims({});
  const tasks=buildAutoTasks(totalItems);
  const workerCount=Math.min(AUTO_MAX_WORKERS,tasks.length);

  const state={
    version:'0.18.1',
    status:'running',
    stopRequested:false,
    totalItems,
    sourceTabId,
    sourceUrl,
    sectionType,
    currentPageSize:Number(msg.currentPageSize||0),
    currentPages:Number(msg.currentPages||0),
    targetPageSize:AUTO_PAGE_SIZE,
    targetPages:Math.ceil(totalItems/AUTO_PAGE_SIZE),
    shardSize:AUTO_SHARD_SIZE,
    taskCount:tasks.length,
    workerCount,
    tasks,
    workerTabs:[],
    launchErrors:[],
    startedAt:new Date().toISOString(),
    updatedAt:new Date().toISOString()
  };
  await autoSetState(state);

  const tabs=[];
  for(let workerId=1;workerId<=workerCount;workerId++){
    if((await autoGetState())?.stopRequested)break;
    try{
      const tab=await chrome.tabs.create({url:sourceUrl,active:false});
      tabs.push({workerId,tabId:tab.id});
      await registerAutoWorkerTab(workerId,tab.id);
      autoWorkerLoop(workerId,tab.id);
      // Small staggering reduces browser burst while still reaching full worker count quickly.
      await new Promise(r=>setTimeout(r,80));
    }catch(e){
      const cur=await autoGetState();
      if(cur){
        await autoSetState({
          ...cur,
          launchErrors:[
            ...(cur.launchErrors||[]),
            {workerId,error:String(e?.message||e),at:new Date().toISOString()}
          ],
          updatedAt:new Date().toISOString()
        });
      }
      // Continue trying later workers instead of aborting the whole launch loop.
      continue;
    }
  }

  return {
    ok:true,
    totalItems,
    targetPages:state.targetPages,
    taskCount:tasks.length,
    workerCount:tabs.length,
    shardSize:AUTO_SHARD_SIZE,
    targetPageSize:AUTO_PAGE_SIZE
  };
}

async function stopAutoShardOrchestrator(){
  const st=await autoGetState();
  if(!st)return {ok:true,exists:false};
  await autoSetState({...st,status:'stopped',stopRequested:true,updatedAt:new Date().toISOString()});
  for(const x of st.workerTabs||[]){try{await chrome.tabs.remove(x.tabId);}catch{}}
  const latest=await autoGetState();
  if(latest)await autoSetState({...latest,workerTabs:[],updatedAt:new Date().toISOString()});
  await autoSetClaims({});
  return {ok:true,exists:true};
}

async function autoShardStatus(){
  const st=await autoGetState();
  if(!st)return {ok:true,exists:false};

  const tasks=st.tasks||[];
  const claims=await autoGetClaims();
  const errorStages={};
  for(const t of tasks){
    if(t.status==='error'){
      const k=t.lastStage||'unknown';
      errorStages[k]=(errorStages[k]||0)+1;
    }
  }
  const recentErrors=tasks
    .filter(x=>x.status==='error')
    .slice(-10)
    .map(x=>({taskId:x.id,page:x.page,stage:x.lastStage||'unknown',error:x.lastError||''}));

  const summary={
    queued:tasks.filter(x=>x.status==='queued').length,
    running:tasks.filter(x=>x.status==='running').length,
    done:tasks.filter(x=>x.status==='done').length,
    error:tasks.filter(x=>x.status==='error').length,
    completedLicenses:tasks.reduce((n,x)=>n+Number(x.completed||0),0),
    failedLicenses:tasks.reduce((n,x)=>n+Number(x.failed||0),0),
    skippedLicenses:tasks.reduce((n,x)=>n+Number(x.skipped||0),0),
    claimedLicenses:Object.values(claims).filter(x=>x?.status==='processing').length,
    dedupeComplete:Object.values(claims).filter(x=>x?.status==='complete').length,
    activeTabs:(st.workerTabs||[]).length,
    launchErrors:(st.launchErrors||[]).length,
    errorStages,
    recentErrors
  };
  return {ok:true,exists:true,state:{...st,summary}};
}




async function saveGoogleSyncState(patch){
  const prev=(await chrome.storage.local.get(GOOGLE_SYNC_STATE_KEY))[GOOGLE_SYNC_STATE_KEY]||{};
  const next={...prev,...patch,updatedAt:Date.now()};
  await chrome.storage.local.set({[GOOGLE_SYNC_STATE_KEY]:next});
  return next;
}

function orderedSheetNamesForSync(buckets){
  // Priority: specific sheets first, master last.
  // This guarantees that a large master-sheet sync cannot prevent the old-version
  // sheet from being populated.
  const preferred=[
    GOOGLE_SHEET_EMERGENCY,
    GOOGLE_SHEET_OLD,
    GOOGLE_SHEET_DEVELOPED,
    GOOGLE_SHEET_OWNER,
    GOOGLE_SHEET_SUPERVISORY,
    GOOGLE_SHEET_MASTER
  ];
  return preferred.filter(name=>buckets.has(name));
}

async function buildRoutedBatchBuckets(licenseNumbers){
  const unique=[...new Set((licenseNumbers||[]).map(x=>String(x||'').trim()).filter(Boolean))];
  const buckets=new Map();
  for(const n of unique){
    const rec=await getLicenseRecordForSync(n);
    if(!rec?.license)continue;
    for(const sheetName of targetSheetsForLicense(rec.license)){
      if(!buckets.has(sheetName))buckets.set(sheetName,[]);
      const payload=googleSyncPayload(rec,sheetName);
      if(payload)buckets.get(sheetName).push(payload);
    }
  }
  return buckets;
}

async function postBatchChunks(sheetName,records,chunkSize=400){
  const result={sheetName,total:records.length,success:0,failed:0,chunks:0,errors:[]};
  const totalChunks=Math.ceil(records.length/chunkSize);

  await saveGoogleSyncState({
    status:'running',
    currentSheet:sheetName,
    currentSheetTotal:records.length,
    currentSheetSuccess:0,
    currentSheetFailed:0,
    currentChunk:0,
    totalChunks
  });

  for(let i=0;i<records.length;i+=chunkSize){
    const chunk=records.slice(i,i+chunkSize);
    result.chunks++;

    try{
      const r=await googleSheetPost({action:'upsertBatch',sheetName,records:chunk},{timeoutMs:30000});
      result.success+=Number(r?.success??chunk.length);
      result.failed+=Number(r?.failed??0);
      if(r?.error)result.errors.push(String(r.error));
    }catch(e){
      result.failed+=chunk.length;
      result.errors.push(String(e?.message||e));
    }

    await saveGoogleSyncState({
      status:'running',
      currentSheet:sheetName,
      currentSheetTotal:records.length,
      currentSheetSuccess:result.success,
      currentSheetFailed:result.failed,
      currentChunk:result.chunks,
      totalChunks
    });
  }

  return result;
}

async function syncRoutedNumbersToGoogle(licenseNumbers){
  const buckets=await buildRoutedBatchBuckets(licenseNumbers);
  const sheets=[];
  const ordered=orderedSheetNamesForSync(buckets);

  await saveGoogleSyncState({
    status:'running',
    startedAt:Date.now(),
    totalSheets:ordered.length,
    completedSheets:0,
    totalLicenses:[...new Set((licenseNumbers||[]).map(String))].length,
    sheets:[]
  });

  for(const sheetName of ordered){
    const records=buckets.get(sheetName)||[];
    const result=await postBatchChunks(sheetName,records);
    sheets.push(result);

    await saveGoogleSyncState({
      status:'running',
      completedSheets:sheets.length,
      totalSheets:ordered.length,
      sheets:[...sheets]
    });
  }

  try{await googleSheetPost({action:'ping',sheetName:GOOGLE_SHEET_AFFILIATED},{timeoutMs:15000});}catch{}

  const final={
    ok:sheets.every(x=>x.failed===0),
    sheets,
    totalWrites:sheets.reduce((n,x)=>n+x.total,0),
    success:sheets.reduce((n,x)=>n+x.success,0),
    failed:sheets.reduce((n,x)=>n+x.failed,0)
  };

  const oldResult=sheets.find(x=>x.sheetName===GOOGLE_SHEET_OLD)||null;
  await saveGoogleSyncState({
    status:final.ok?'done':'partial',
    finishedAt:Date.now(),
    completedSheets:sheets.length,
    totalSheets:ordered.length,
    sheets:[...sheets],
    oldSheetWritten:Number(oldResult?.success||0),
    totalWrites:final.totalWrites,
    success:final.success,
    failed:final.failed
  });

  return final;
}

async function syncAllRoutedToGoogle(){
  try{
    const af=await getAffiliatedFilterState_();
    if(af?.status==='running'){
      return {
        ok:false,
        blocked:true,
        error:'فلترة الرخص التابعة تعمل بالخلفية. انتظر اكتمالها قبل المزامنة الكاملة حتى لا تتنافس عمليات الكتابة على Google Sheets.',
        total:await count(),
        sheets:[]
      };
    }
  }catch{}
  // Create all configured sheets first, even if one category currently has zero rows.
  let ensureResult=null;
  try{ensureResult=await googleSheetPost({action:'ensureSheets'});}catch(e){
    return {ok:false,error:`تعذر إنشاء/التحقق من الشيتات: ${String(e?.message||e)}`,sheets:[]};
  }

  const all=await allLicenses();
  const nums=all.map(x=>x.licenseNumber).filter(Boolean);
  const oldVersionLocal=all.filter(isOldVersionLicense).length;
  const r=await syncRoutedNumbersToGoogle(nums);
  return {
    ok:r.ok,
    total:nums.length,
    oldVersionLocal,
    ensuredSheets:ensureResult?.sheets||[],
    ...r
  };
}

let directAutoSyncQueue=new Set();
let directAutoSyncTimer=null;
let directAutoSyncRunning=false;

function queueDirectAutoSync(numbers){
  for(const n of numbers||[]){
    const key=String(n||'').trim();
    if(key)directAutoSyncQueue.add(key);
  }
  if(!directAutoSyncTimer){
    directAutoSyncTimer=setTimeout(()=>flushDirectAutoSyncQueue().catch(()=>{}),4000);
  }
}

async function flushDirectAutoSyncQueue(){
  if(directAutoSyncRunning)return;
  if(directAutoSyncTimer){clearTimeout(directAutoSyncTimer);directAutoSyncTimer=null;}
  if(!directAutoSyncQueue.size)return;

  // Spatial filtering writes to Google Sheets in the background. Do not let the
  // collector's automatic 100-row sync compete for the same Apps Script lock.
  try{
    const af=await getAffiliatedFilterState_();
    if(af?.status==='running'){
      directAutoSyncTimer=setTimeout(()=>flushDirectAutoSyncQueue().catch(()=>{}),10000);
      return;
    }
  }catch{}

  directAutoSyncRunning=true;
  const nums=[...directAutoSyncQueue];
  directAutoSyncQueue.clear();
  try{
    await syncRoutedNumbersToGoogle(nums);
  }catch{
    for(const n of nums)directAutoSyncQueue.add(n);
  }finally{
    directAutoSyncRunning=false;
    if(directAutoSyncQueue.size && !directAutoSyncTimer){
      directAutoSyncTimer=setTimeout(()=>flushDirectAutoSyncQueue().catch(()=>{}),6000);
    }
  }
}

function normalizeDirectState(ev,previous){
  const now=Date.now();
  const sourceId=ev?.source?.id||'';
  const phase=ev?.phase||ev?.type||'';
  const terminal=['done','partial-complete','error','stopped'].includes(ev?.type);
  const previousTerminal=previous && ['done','partial-complete','error','stopped'].includes(previous.type);
  const sameRun=previous && !previousTerminal;
  const startedAt=sameRun?(previous.startedAt||now):now;
  const samePhase=previous && previous.phase===phase && (previous?.source?.id||'')===sourceId;

  const base={...(previous||{})};

  // Phase/source-specific values must not leak into the next phase.
  // This was the reason "Auth fallback: 2824" could appear while the UI
  // was actually in source-list.
  if(!samePhase){
    for(const k of [
      'authFallback','authorizationContext','observedRequestTemplate',
      'completedPages','pages','completedPageIndexes',
      'completed','failed','failedPage','httpStatus',
      'partialRows','message'
    ]) delete base[k];
  }

  return {
    ...base,
    ...ev,
    startedAt,
    phaseStartedAt:samePhase?(previous?.phaseStartedAt||now):now,
    lastHeartbeatAt:now,
    updatedAt:new Date(now).toISOString(),
    updatedAtMs:now,
    terminal
  };
}

// Chunked export: one Chrome message never carries the full 88k+ records.
function compactFullLicenseForExport(x){
  const d=x?.detailsSummary||{};
  const fields={};
  for(const k of EXPORT_DETAIL_FIELDS)fields[k]=d?.[k]??(k==='رقم الرخصة'?String(x?.licenseNumber||''):'');
  // v0.24.28: version is authoritative from the actual source route, not stale input text.
  fields['النسخة']=versionLabelForLicense(x) || fields['النسخة'] || '';
  // Keep current classification values if they already exist in the local merged record.
  fields['التبعية']=fields['التبعية']||'';
  fields['الادارة']=fields['الادارة']||fields['الإدارة']||'';
  fields['الحالة']=fields['الحالة']||'';
  fields['السبب']=fields['السبب']||fields['سبب التصنيف']||'';
  fields['مصدر الرخصة']=fields['مصدر الرخصة']||sourceIdsOfLicense(x).join(' | ');
  fields['آخر تحديث من المركز']=fields['آخر تحديث من المركز']||x?.lastSeenAt||'';
  const crit=['اسم الاستشاري','اسم المشروع','إحداثيات الموقع'];
  if(isSupervisoryProcessingStatus(fields['حالة طلب الإغلاق']))crit.push('انتهاء فترة المعالجة');
  const missing=crit.filter(k=>isMissingHealValue(fields[k]));
  fields['حالة اكتمال البيانات']=fields['حالة اكتمال البيانات']||(missing.length?'ناقص - يحتاج استكمال':'مكتمل للحقول الحرجة');
  fields['الحقول الناقصة']=fields['الحقول الناقصة']||missing.join('، ');
  return {
    licenseNumber:String(x?.licenseNumber||''),
    requestNumber:x?.requestNumber||'',
    requestType:x?.requestType||'',
    licenseType:x?.licenseType||'',
    requestDate:x?.requestDate||'',
    requestStatus:x?.requestStatus||'',
    section:x?.section||'',
    sources:sourceIdsOfLicense(x),
    firstCollectedAt:x?.firstCollectedAt||'',
    lastSeenAt:x?.lastSeenAt||'',
    fields
  };
}

async function exportLicenseChunk(offset=0,limit=2000){
  const db=await dbOpen();
  return new Promise((resolve,reject)=>{
    const tx=db.transaction('licenses','readonly');
    const store=tx.objectStore('licenses');
    const out=[];
    let skipped=0;
    const req=store.openCursor();
    req.onerror=()=>reject(req.error);
    req.onsuccess=()=>{
      const cur=req.result;
      if(!cur){
        resolve({rows:out,nextOffset:null});
        return;
      }
      if(skipped<offset){
        skipped++;
        cur.continue();
        return;
      }
      if(out.length>=limit){
        resolve({rows:out,nextOffset:offset+out.length});
        return;
      }
      out.push(compactFullLicenseForExport(cur.value));
      cur.continue();
    };
  });
}


// v0.22.7: automatic reset removed permanently.


const DIRECT_CHECKPOINT_KEY='rasidDirectDurableCheckpoint_v1';
function checkpointFromState(state,dbCount,extra={}){
  const s=state||{};
  return {
    version:1,
    type:s.type||extra.type||'checkpoint', phase:s.phase||extra.phase||'',
    source:s.source||extra.source||null,
    sourceIndex:Number(s.sourceIndex||extra.sourceIndex||0), sourceCount:Number(s.sourceCount||extra.sourceCount||6),
    completedPages:Number(s.completedPages||extra.completedPages||0), pages:Number(s.pages||extra.pages||0),
    completed:Number(s.completed||extra.completed||0), total:Number(s.total||extra.total||0), failed:Number(s.failed||extra.failed||0),
    grandRaw:Number(s.grandRaw||extra.grandRaw||0), grandUnique:Number(s.grandUnique||extra.grandUnique||0),
    grandCompleted:Number(s.grandCompleted||extra.grandCompleted||0), grandFailed:Number(s.grandFailed||extra.grandFailed||0),
    completedPageIndexes:Array.isArray(s.completedPageIndexes)?s.completedPageIndexes:(Array.isArray(extra.completedPageIndexes)?extra.completedPageIndexes:[]),
    failedPage:s.failedPage??extra.failedPage??null, httpStatus:s.httpStatus??extra.httpStatus??null,
    error:s.error||s.message||extra.error||'', databaseCount:Number(dbCount||0),
    startedAt:Number(s.startedAt||extra.startedAt||Date.now()), lastHeartbeatAt:Number(s.lastHeartbeatAt||s.updatedAtMs||Date.now()),
    updatedAt:new Date().toISOString(), updatedAtMs:Date.now()
  };
}
async function saveDirectCheckpoint(state,extra={}){
  const dbCount=await count();
  const cp=checkpointFromState(state,dbCount,extra);
  await chrome.storage.local.set({[DIRECT_CHECKPOINT_KEY]:cp});
  return cp;
}

async function saveGoogleRepairState(patch){
  const prev=(await chrome.storage.local.get(GOOGLE_REPAIR_STATE_KEY))[GOOGLE_REPAIR_STATE_KEY]||{};
  const next={...prev,...patch,updatedAt:Date.now()};
  await chrome.storage.local.set({[GOOGLE_REPAIR_STATE_KEY]:next});
  return next;
}

async function repairSchemaChunked(){
  const names=[
    GOOGLE_SHEET_OLD,
    GOOGLE_SHEET_DEVELOPED,
    GOOGLE_SHEET_OWNER,
    GOOGLE_SHEET_SUPERVISORY,
    GOOGLE_SHEET_MASTER,
    GOOGLE_SHEET_AFFILIATED
  ];

  const results=[];
  await saveGoogleRepairState({
    type:'schema',
    status:'running',
    totalSheets:names.length,
    completedSheets:0,
    currentSheet:'',
    currentStartRow:0,
    currentLastRow:0,
    scannedRows:0,
    fixedRows:0,
    results:[]
  });

  let totalScanned=0,totalFixed=0;

  for(let si=0;si<names.length;si++){
    const sheetName=names[si];
    let startRow=2;
    let sheetFixed=0,sheetScanned=0,lastRow=0;

    while(true){
      await saveGoogleRepairState({
        type:'schema',
        status:'running',
        currentSheet:sheetName,
        currentStartRow:startRow,
        currentLastRow:lastRow,
        completedSheets:si,
        totalSheets:names.length,
        scannedRows:totalScanned,
        fixedRows:totalFixed,
        results:[...results]
      });

      const r=await googleSheetPost({
        action:'repairKnownSchemaShiftChunk',
        sheetName,
        startRow,
        chunkSize:800
      },{timeoutMs:25000});

      if(!r?.ok)throw new Error(r?.error||`فشل إصلاح ${sheetName}`);

      sheetFixed+=Number(r.fixedRows||0);
      sheetScanned+=Number(r.scannedRows||0);
      totalFixed+=Number(r.fixedRows||0);
      totalScanned+=Number(r.scannedRows||0);
      lastRow=Number(r.lastRow||lastRow||0);

      await saveGoogleRepairState({
        type:'schema',
        status:'running',
        currentSheet:sheetName,
        currentStartRow:Number(r.nextStartRow||startRow),
        currentLastRow:lastRow,
        completedSheets:si,
        totalSheets:names.length,
        scannedRows:totalScanned,
        fixedRows:totalFixed,
        results:[...results]
      });

      if(r.done)break;
      startRow=Number(r.nextStartRow||startRow+800);
    }

    results.push({
      sheetName,
      scannedRows:sheetScanned,
      fixedRows:sheetFixed,
      lastRow
    });

    await saveGoogleRepairState({
      type:'schema',
      status:'running',
      completedSheets:si+1,
      totalSheets:names.length,
      scannedRows:totalScanned,
      fixedRows:totalFixed,
      results:[...results]
    });
  }

  const final={
    ok:true,
    status:'done',
    results,
    totalSheets:names.length,
    completedSheets:names.length,
    scannedRows:totalScanned,
    fixedRows:totalFixed
  };
  await saveGoogleRepairState(final);
  return final;
}



async function mergeSheetDetailsBatch_(records,sourceSheet){
  const clean=(records||[]).filter(x=>x&&x.licenseNumber);
  if(!clean.length)return {};

  const db=await dbOpen();
  return new Promise((resolve,reject)=>{
    const tx=db.transaction(['details','licenses'],'readwrite');
    const dstore=tx.objectStore('details');
    const lstore=tx.objectStore('licenses');
    const mergedByNumber={};
    const now=new Date().toISOString();

    for(const rec of clean){
      const licenseNumber=String(rec.licenseNumber||'').trim();
      if(!licenseNumber)continue;

      const dr=dstore.get(licenseNumber);
      dr.onsuccess=()=>{
        const oldRec=dr.result||{};
        const incoming={
          ...(rec.fields||{}),
          '_source':`sheet:${sourceSheet}`,
          '_sourceMeta':{id:`sheet:${sourceSheet}`,sheetName:sourceSheet}
        };
        const merged=mergeDetailFields(oldRec.details||{},incoming);
        const cov=merged._coverage||{};
        const found=Number(cov.found||0),required=Number(cov.required||26),complete=found>=required;

        dstore.put({
          ...oldRec,
          id:licenseNumber,
          licenseNumber,
          details:merged,
          coverage:{found,required},
          detailComplete:complete,
          updatedAt:now
        });
        mergedByNumber[licenseNumber]=merged;

        const lr=lstore.get(licenseNumber);
        lr.onsuccess=()=>{
          const oldL=lr.result||{};
          lstore.put({
            ...oldL,
            licenseNumber,
            detailCollected:complete,
            detailCoverage:{found,required},
            lastDetailAt:now,
            lastSeenAt:oldL.lastSeenAt||now,
            detailsSummary:merged
          });
        };
      };
    }

    tx.oncomplete=()=>resolve(mergedByNumber);
    tx.onerror=()=>reject(tx.error);
    tx.onabort=()=>reject(tx.error||new Error('تعذر دمج بيانات الشيتات محلياً'));
  });
}

const AFFILIATED_FILTER_STATE_KEY='rasidAffiliatedFilterState';
const AFFILIATED_FILTER_ALARM='rasid-affiliated-filter';
const AFFILIATED_FILTER_DISTANCE_M=50;
const AFFILIATED_FILTER_SOURCE_SHEETS=[
  GOOGLE_SHEET_MASTER,
  GOOGLE_SHEET_DEVELOPED,
  GOOGLE_SHEET_OLD,
  GOOGLE_SHEET_OWNER,
  GOOGLE_SHEET_SUPERVISORY,
  GOOGLE_SHEET_AFFILIATED
];

let rasidScopeIndexCache=null;

function parseLicenseCoordinate_(value){
  if(value===null||value===undefined)return null;

  if(Array.isArray(value) && value.length>=2){
    const a=Number(value[0]),b=Number(value[1]);
    if(Number.isFinite(a)&&Number.isFinite(b)){
      if(a>=20&&a<=30&&b>=40&&b<=55)return {lat:a,lon:b};
      if(b>=20&&b<=30&&a>=40&&a<=55)return {lat:b,lon:a};
    }
  }

  const s=String(value)
    .replace(/[؛;]/g,',')
    .replace(/[^\d.,+\-\s]/g,' ')
    .trim();

  const nums=(s.match(/[+-]?\d+(?:\.\d+)?/g)||[]).map(Number).filter(Number.isFinite);
  for(let i=0;i+1<nums.length;i++){
    const a=nums[i],b=nums[i+1];
    if(a>=20&&a<=30&&b>=40&&b<=55)return {lat:a,lon:b};
    if(b>=20&&b<=30&&a>=40&&a<=55)return {lat:b,lon:a};
  }
  return null;
}

function pointSegmentDistanceMeters_(lat,lon,aLon,aLat,bLon,bLat){
  const lat0=lat*Math.PI/180;
  const kx=111320*Math.cos(lat0), ky=110574;
  const ax=(aLon-lon)*kx, ay=(aLat-lat)*ky;
  const bx=(bLon-lon)*kx, by=(bLat-lat)*ky;
  const vx=bx-ax, vy=by-ay;
  const den=vx*vx+vy*vy;
  let t=den>0?-(ax*vx+ay*vy)/den:0;
  if(t<0)t=0; else if(t>1)t=1;
  const x=ax+t*vx, y=ay+t*vy;
  return Math.sqrt(x*x+y*y);
}

async function buildScopeSpatialIndex_(){
  if(rasidScopeIndexCache)return rasidScopeIndexCache;

  const url=chrome.runtime.getURL('data/admin_scope.geojson');
  const r=await fetch(url);
  if(!r.ok)throw new Error(`تعذر قراءة نطاق الإدارة: HTTP ${r.status}`);
  const geo=await r.json();

  const cell=0.002;
  const marginDeg=0.00065;
  const grid=new Map();
  let segmentCount=0,pointCount=0,featureCount=0;

  const addSegment=(a,b,roadName,roadId)=>{
    if(!Array.isArray(a)||!Array.isArray(b))return;
    const aLon=Number(a[0]),aLat=Number(a[1]),bLon=Number(b[0]),bLat=Number(b[1]);
    if(![aLon,aLat,bLon,bLat].every(Number.isFinite))return;
    const seg={aLon,aLat,bLon,bLat,roadName:roadName||'',roadId:roadId||''};
    segmentCount++;

    const minLon=Math.min(aLon,bLon)-marginDeg, maxLon=Math.max(aLon,bLon)+marginDeg;
    const minLat=Math.min(aLat,bLat)-marginDeg, maxLat=Math.max(aLat,bLat)+marginDeg;
    const x0=Math.floor(minLon/cell),x1=Math.floor(maxLon/cell);
    const y0=Math.floor(minLat/cell),y1=Math.floor(maxLat/cell);

    for(let x=x0;x<=x1;x++){
      for(let y=y0;y<=y1;y++){
        const key=`${x}:${y}`;
        let arr=grid.get(key);
        if(!arr){arr=[];grid.set(key,arr);}
        arr.push(seg);
      }
    }
  };

  for(const f of (geo?.features||[])){
    const g=f?.geometry||{};
    const props=f?.properties||{};
    const roadName=String(props['اسم الطريق']||props.name||'');
    const roadId=String(props.Road_ID||props.road_id||'');
    const lines=g.type==='LineString'?[g.coordinates]:
      g.type==='MultiLineString'?(g.coordinates||[]):[];

    if(!lines.length)continue;
    featureCount++;

    for(const line of lines){
      pointCount+=Array.isArray(line)?line.length:0;
      for(let i=1;i<(line?.length||0);i++)addSegment(line[i-1],line[i],roadName,roadId);
    }
  }

  rasidScopeIndexCache={grid,cell,featureCount,pointCount,segmentCount};
  return rasidScopeIndexCache;
}

async function nearestScopeDistance_(coord){
  const idx=await buildScopeSpatialIndex_();
  const x=Math.floor(coord.lon/idx.cell),y=Math.floor(coord.lat/idx.cell);
  let best=Infinity,bestRoad='',bestRoadId='';
  const seen=new Set();

  for(let dx=-1;dx<=1;dx++){
    for(let dy=-1;dy<=1;dy++){
      const arr=idx.grid.get(`${x+dx}:${y+dy}`)||[];
      for(const seg of arr){
        if(seen.has(seg))continue;
        seen.add(seg);
        const d=pointSegmentDistanceMeters_(coord.lat,coord.lon,seg.aLon,seg.aLat,seg.bLon,seg.bLat);
        if(d<best){best=d;bestRoad=seg.roadName;bestRoadId=seg.roadId;}
      }
    }
  }

  return {distanceM:best,roadName:bestRoad,roadId:bestRoadId};
}

async function getAffiliatedFilterState_(){
  const d=await chrome.storage.local.get(AFFILIATED_FILTER_STATE_KEY);
  return d[AFFILIATED_FILTER_STATE_KEY]||null;
}
async function saveAffiliatedFilterState_(patch){
  const prev=await getAffiliatedFilterState_()||{};
  const next={...prev,...patch,updatedAt:Date.now()};
  await chrome.storage.local.set({[AFFILIATED_FILTER_STATE_KEY]:next});
  return next;
}
async function scheduleAffiliatedFilter_(){
  await chrome.alarms.create(AFFILIATED_FILTER_ALARM,{when:Date.now()+750});
}

async function startAffiliatedFilter_(){
  const current=await getAffiliatedFilterState_();
  if(current?.status==='running')return {ok:true,alreadyRunning:true,state:current};

  const health=await googleSheetPost({action:'healthCheck'},{timeoutMs:15000});
  const caps=Array.isArray(health?.capabilities)?health.capabilities:[];
  if(!caps.includes('readSheetChunk') || !caps.includes('upsertAffiliatedFast')){
    return {
      ok:false,
      error:`Apps Script المنشور لا يدعم وظائف فلترة v0.24.6. الإصدار الحالي: ${health?.apiVersion||'غير معروف'}. انشر ملف v0.24.6 أولاً.`
    };
  }

  const idx=await buildScopeSpatialIndex_();
  const rowTotals={};
  for(const x of (health.results||[]))rowTotals[x.sheetName]=Number(x.rows||0);

  const state={
    status:'running',
    phase:'starting',
    filterVersion:'0.24.7',
    startedAt:Date.now(),
    sourceSheets:[...AFFILIATED_FILTER_SOURCE_SHEETS],
    sheetIndex:0,
    currentSheet:AFFILIATED_FILTER_SOURCE_SHEETS[0],
    nextStartRow:2,
    totalRows:AFFILIATED_FILTER_SOURCE_SHEETS.reduce((n,s)=>n+Number(rowTotals[s]||0),0),
    scannedRows:0,
    rowsWithCoordinates:0,
    rowsWithStreet:0,
    missingCoordinates:0,
    missingStreet:0,
    missingRequiredBoth:0,
    recoveredCoordinates:0,
    recoveredStreet:0,
    completeRequiredRows:0,
    closureDateRequired:0,
    closureDateFound:0,
    closureDateMissing:0,
    deadlineRequired:0,
    deadlineFound:0,
    deadlineMissing:0,
    matchedRows:0,
    newlyAdded:0,
    updatedExisting:0,
    failedWrites:0,
    transientRetries:0,
    currentRetry:0,
    lastTransientError:'',
    thresholdMeters:AFFILIATED_FILTER_DISTANCE_M,
    scopeFeatures:idx.featureCount,
    scopePoints:idx.pointCount,
    scopeSegments:idx.segmentCount,
    rowTotals,
    lastRoad:'',
    lastDistanceM:null,
    error:''
  };
  await chrome.storage.local.set({[AFFILIATED_FILTER_STATE_KEY]:state});
  await scheduleAffiliatedFilter_();
  return {ok:true,state};
}

async function processAffiliatedFilterSlice_(){
  let state=await getAffiliatedFilterState_();
  if(!state || state.status!=='running')return;
  const started=Date.now();
  let chunkSnapshot=null;

  try{
    await buildScopeSpatialIndex_();

    while(state.sheetIndex<AFFILIATED_FILTER_SOURCE_SHEETS.length && Date.now()-started<18000){
      const sheetName=AFFILIATED_FILTER_SOURCE_SHEETS[state.sheetIndex];
      state.currentSheet=sheetName;
      state.phase='reading';

      // If the same chunk must be retried after a transient Google write delay,
      // restore these counters so progress statistics are not double-counted.
      chunkSnapshot={
        scannedRows:state.scannedRows,
        rowsWithCoordinates:state.rowsWithCoordinates,
        rowsWithStreet:state.rowsWithStreet,
        missingCoordinates:state.missingCoordinates,
        missingStreet:state.missingStreet,
        missingRequiredBoth:state.missingRequiredBoth,
        recoveredCoordinates:state.recoveredCoordinates,
        recoveredStreet:state.recoveredStreet,
        completeRequiredRows:state.completeRequiredRows,
        closureDateRequired:state.closureDateRequired,
        closureDateFound:state.closureDateFound,
        closureDateMissing:state.closureDateMissing,
        deadlineRequired:state.deadlineRequired,
        deadlineFound:state.deadlineFound,
        deadlineMissing:state.deadlineMissing,
        matchedRows:state.matchedRows,
        newlyAdded:state.newlyAdded,
        updatedExisting:state.updatedExisting,
        failedWrites:state.failedWrites
      };

      const r=await googleSheetPost({
        action:'readSheetChunk',
        sheetName,
        startRow:Number(state.nextStartRow||2),
        chunkSize:300
      },{timeoutMs:25000});

      if(!r?.ok)throw new Error(`${sheetName}: ${r?.error||'تعذر قراءة الشيت'}`);

      const headers=Array.isArray(r.headers)?r.headers:[];
      const licenseIndex=headers.indexOf('رقم الرخصة');
      const rawRecords=[];

      for(const row of (r.rows||[])){
        const fields={};
        headers.forEach((h,i)=>{if(h)fields[h]=row[i];});
        const licenseNumber=String(licenseIndex>=0?row[licenseIndex]:(fields['رقم الرخصة']||'')).trim();
        if(!licenseNumber)continue;
        rawRecords.push({licenseNumber,fields});
      }

      // Search/complement the same license across all six sheets plus the local
      // collector database. This is what fills a street/coordinate found in a
      // different sheet before the spatial decision is made.
      const mergedByNumber=await mergeSheetDetailsBatch_(rawRecords,sheetName);
      const matches=[];

      for(const rec of rawRecords){
        state.scannedRows++;
        const original=rec.fields||{};
        const fields=mergedByNumber[rec.licenseNumber]||original;

        const originalCoord=parseLicenseCoordinate_(original['إحداثيات الموقع']);
        const originalStreet=validStreetText(original['اسم الشارع']);
        const coord=parseLicenseCoordinate_(fields['إحداثيات الموقع']);
        const streetOk=validStreetText(fields['اسم الشارع']);

        if(!originalCoord && coord)state.recoveredCoordinates++;
        if(!originalStreet && streetOk)state.recoveredStreet++;

        if(coord)state.rowsWithCoordinates++; else state.missingCoordinates++;
        if(streetOk)state.rowsWithStreet++; else state.missingStreet++;
        if(!coord&&!streetOk)state.missingRequiredBoth++;

        // A license is never accepted into "التراخيص التابعة" without BOTH
        // valid coordinates and a street name.
        if(!coord || !streetOk)continue;
        state.completeRequiredRows++;

        const licenseStatus=String(fields['حالة الرخصة']||'');
        const requestStatus=String(fields['حالة طلب الإغلاق']||'');
        const combinedStatus=`${licenseStatus} ${requestStatus}`;

        if(/(?:مغلق(?:\s*أولي(?:ا|اً)?)?|مقبول(?:ة)?)/u.test(combinedStatus)){
          state.closureDateRequired++;
          if(String(fields['تاريخ الإغلاق الأولي']||'').trim())state.closureDateFound++;
          else state.closureDateMissing++;
        }

        if(/تحت\s*معالجة\s*الجهة\s*المشرفة/u.test(requestStatus)){
          state.deadlineRequired++;
          const deadline=String(
            fields['متاح للإغلاق خلال - تاريخ ووقت']||
            fields['انتهاء فترة المعالجة']||
            ''
          ).trim();
          if(deadline){
            state.deadlineFound++;
            fields['انتهاء فترة المعالجة']=deadline;
            fields['متاح للإغلاق خلال - تاريخ ووقت']=deadline;
          }else state.deadlineMissing++;
        }

        const near=await nearestScopeDistance_(coord);
        if(Number.isFinite(near.distanceM) && near.distanceM<=AFFILIATED_FILTER_DISTANCE_M){
          state.matchedRows++;
          state.lastRoad=near.roadName||'';
          state.lastDistanceM=Math.round(near.distanceM*10)/10;

          // v0.24.28: a spatially accepted record is explicitly marked as affiliated.
          // Existing administration/classification values are preserved and updated only when a non-empty newer value exists.
          fields['التبعية']='تابع';
          matches.push({
            licenseNumber:rec.licenseNumber,
            fields,
            meta:{
              section:'spatial-affiliated-filter',
              lastSeenAt:new Date().toISOString()
            }
          });
        }
      }

      if(matches.length){
        state.phase='writing';
        for(let i=0;i<matches.length;i+=25){
          const batch=matches.slice(i,i+25);
          const wr=await googleSheetPost({
            action:'upsertAffiliatedFast',
            sheetName:GOOGLE_SHEET_AFFILIATED,
            records:batch
          },{timeoutMs:90000});

          if(!wr?.ok){
            const err=new Error(`تعذر الكتابة في ${GOOGLE_SHEET_AFFILIATED}: ${wr?.error||'خطأ غير محدد'}`);
            err.retryable=!!wr?.retryable || /BUSY|مشغول/i.test(String(wr?.error||''));
            throw err;
          }

          state.newlyAdded+=Number(wr.inserted||0);
          state.updatedExisting+=Number(wr.updated||0);
          state.failedWrites+=Number(wr.failed||0);
        }
      }

      // A successful chunk clears the transient retry counter.
      state.currentRetry=0;
      state.lastTransientError='';

      state.nextStartRow=Number(r.nextStartRow||state.nextStartRow||2);
      state.phase='running';

      if(r.done){
        state.sheetIndex++;
        state.nextStartRow=2;
        state.currentSheet=AFFILIATED_FILTER_SOURCE_SHEETS[state.sheetIndex]||'';
      }

      state=await saveAffiliatedFilterState_(state);
    }

    if(state.sheetIndex>=AFFILIATED_FILTER_SOURCE_SHEETS.length){
      let healPlan=null;
      try{healPlan=await buildAutoHealPlan();}catch{}
      await saveAffiliatedFilterState_({
        ...state,
        status:'done',
        phase:'completed',
        finishedAt:Date.now(),
        currentSheet:'',
        autoHealCandidateCount:Number(healPlan?.candidateCount||0),
        message:'اكتملت فلترة الرخص التابعة. تم اشتراط الإحداثيات + اسم الشارع قبل الاعتماد، وتم تجهيز النواقص المتبقية للمعالجة الذاتية.'
      });
      return;
    }

    await saveAffiliatedFilterState_(state);
    await scheduleAffiliatedFilter_();
  }catch(e){
    const message=String(e?.message||e);
    const transient=!!e?.retryable || /انتهت مهلة اتصال Google Sheets|BUSY|مشغول|Lock|timeout|timed out/i.test(message);

    if(transient && Number(state.currentRetry||0)<8){
      if(chunkSnapshot){
        Object.assign(state,chunkSnapshot);
      }

      state.status='running';
      state.phase='retrying-write';
      state.currentRetry=Number(state.currentRetry||0)+1;
      state.transientRetries=Number(state.transientRetries||0)+1;
      state.lastTransientError=message;
      state.error='';

      await saveAffiliatedFilterState_(state);

      // Do not advance nextStartRow. Re-read the same chunk. Upsert is
      // idempotent by license number, so a request that actually completed just
      // before the client timeout is safe to retry.
      await chrome.alarms.create(AFFILIATED_FILTER_ALARM,{when:Date.now()+3000});
      return;
    }

    await saveAffiliatedFilterState_({
      ...state,
      status:'error',
      phase:'error',
      error:message
    });
  }
}


const platformCollectorSessions=new Map();
const PROCESSING_SUPERVISOR_KEY='rasidProcessingSupervisorV250';
const COLLECTOR_RECOVERY_ALARM='rasid-collector-recovery-v250';
const processingSupervisors=new Map();
const processingWorkerConfig=[
  {workerId:'A',workerType:'developed-management-owner',sourceId:'v2-management-owner',section:'developed:management:owner',filter:'تحت معالجة الجهة المالكة',sheetName:GOOGLE_SHEET_OWNER,statusFieldPath:'closureRequestStatusJson|cancellationRequestStatusJson|extensionRequestStatusJson|suspensionRequestStatusJson'},
  {workerId:'B',workerType:'developed-management-supervisory',sourceId:'v2-management-supervisory',section:'developed:management:supervisory',filter:'تحت معالجة الجهة المشرفة',sheetName:GOOGLE_SHEET_SUPERVISORY,statusFieldPath:'closureRequestStatusJson|cancellationRequestStatusJson|extensionRequestStatusJson|suspensionRequestStatusJson'},
  {workerId:'C',workerType:'legacy-management-supervisory',sourceId:'v1-management',section:'legacy:management:supervisory',filter:'تحت معالجة الجهة المشرفة',sheetName:GOOGLE_SHEET_OLD,statusFieldPath:'closureRequestStatusJson|cancellationRequestStatusJson|extensionRequestStatusJson|suspensionRequestStatusJson'}
];
async function persistProcessingSupervisors_(){const out={};for(const [id,s] of processingSupervisors)out[id]={...s,workers:Object.fromEntries(Object.entries(s.workers||{}).map(([k,w])=>[k,w]))};await chrome.storage.local.set({[PROCESSING_SUPERVISOR_KEY]:out});}
async function restoreProcessingState_(){
  const stored=await chrome.storage.local.get([PROCESSING_SUPERVISOR_KEY,PLATFORM_JOBS_KEY]);
  for(const [id,parent] of Object.entries(stored[PROCESSING_SUPERVISOR_KEY]||{}))if(!processingSupervisors.has(id))processingSupervisors.set(id,{...parent,workers:{...(parent.workers||{})}});
  const restoredChildren=[];
  for(const [id,session] of Object.entries(stored[PLATFORM_JOBS_KEY]||{}))if(!platformCollectorSessions.has(id)){
    const restored={...session,_stageCache:{1:new Map(),2:new Map()}};
    platformCollectorSessions.set(id,restored);
    if(restored.parentFullJobId)restoredChildren.push([id,restored]);
  }
  // Child sessions are deliberately compact in PLATFORM_JOBS_KEY; their
  // cumulative IDs live in immutable per-page ledger records.  Hydrate before
  // any worker can emit a new page event, otherwise an MV3 restart turns a
  // persisted 6,166/6,166 into the current page's 100 IDs.
  for(const [id,child] of restoredChildren){
    await hydratePlatformCheckpointLedger_(id,child).catch(()=>child);
    const parent=platformCollectorSessions.get(String(child.parentFullJobId||''));
    // Older live Feature 5 children persisted `fullWorkerKey`; the rest of
    // the collector consistently reads `fullGroupKey`.  Accept both during
    // recovery so a service-worker restart cannot orphan an otherwise durable
    // checkpoint and reset its parent card to zero.
    const key=String(child.fullGroupKey||child.fullWorkerKey||'');
    if(!parent?.fullGroups?.[key])continue;
    const group=parent.fullGroups[key],total=Math.max(Number(group.total||0),Number(child.authoritativeTarget||0)),processed=Math.min(total||Number(child.processedRecords||0),Number(child.processedRecords||0));
    parent.fullGroups[key]={...group,total,completed:processed,processedRecords:processed,remaining:Math.max(0,total-processed),counterSource:'checkpoint-ledger-unique-ids',updatedAt:Date.now()};
  }
}
async function maintainCollectorJobs_(){
  await restoreProcessingState_();
  const now=Date.now();
  for(const [childJobId,child] of platformCollectorSessions){
    if(!child?.parentProcessingJobId||!['running','starting','recovering'].includes(String(child.status||'running')))continue;
    const parent=processingSupervisors.get(child.parentProcessingJobId),worker=parent?.workers?.[child.workerId];
    if(!worker||['completed','failed'].includes(String(worker.status||'')))continue;
    let tabAlive=false;
    if(Number.isInteger(Number(child.centerTabId))){try{await chrome.tabs.get(Number(child.centerTabId));tabAlive=true;}catch{}}
    const heartbeatAge=now-Number(worker.lastHeartbeat||parent?.updatedAt||0);
    if(!tabAlive||heartbeatAge>45000){
      parent.status='recovering';
      parent.updatedAt=now;
      child.status='recovering';
      await persistPlatformJobs_();
      await persistProcessingSupervisors_();
      await recoverProcessingWorker_(childJobId);
    }
  }
}
async function armCollectorRecovery_(){
  await chrome.alarms.create(COLLECTOR_RECOVERY_ALARM,{periodInMinutes:0.5});
  await restoreProcessingState_();
  await maintainCollectorJobs_();
}
function logProcessingWorkerSafe_(worker){
  if(!worker)return;
  console.info('[Rasid Processing Worker]',{
    workerId:String(worker.workerId||''),status:String(worker.status||''),sessionState:String(worker.sessionState||''),
    targetCount:Number(worker.targetCount||0),foundCount:Number(worker.foundCount||0),newCount:Number(worker.newCount||0),
    processedCount:Number(worker.processedCount||0),failedCount:Number(worker.failedCount||0),
    currentPage:Number(worker.currentPage||0),totalPages:Number(worker.totalPages||0),concurrency:Number(worker.concurrency||0),
    recoveryAttempts:Number(worker.recoveryAttempts||0),lastHeartbeat:Number(worker.lastHeartbeat||0)
  });
}
async function emitProcessingSupervisor_(parent,event){if(!parent?.platformTabId)return;try{await chrome.tabs.sendMessage(parent.platformTabId,{type:'PLATFORM_PROCESSING_SUPERVISOR_EVENT',jobId:parent.jobId,event});}catch{}}
async function updateProcessingWorker_(childJobId,event){await restoreProcessingState_();const child=platformCollectorSessions.get(String(childJobId||'')),parent=child?.parentProcessingJobId?processingSupervisors.get(child.parentProcessingJobId):null;if(!parent)return;const core=globalThis.RasidWorkerSupervisorCore,w=parent.workers[child.workerId];if(!w)return;let next=w;
  if(event.type==='worker-snapshot')next=core.patchWorker(w,{status:'running',sessionState:'connected',targetCount:event.targetCount,newCount:event.newCount,snapshotIds:event.snapshotIds,totalPages:event.totalPages,currentPage:event.completedPages,concurrency:event.concurrency,lastHeartbeat:Date.now()});
  else if(event.type==='worker-progress'){const target=Number(event.targetCount??w.targetCount??0),processed=Math.min(target||Infinity,Math.max(Number(w.processedCount||0),Number(event.processedCount??event.completedCount??0)));next=core.patchWorker(w,{status:'running',sessionState:'connected',targetCount:target||w.targetCount,processedCount:processed,newCount:event.newCount??w.newCount,failedCount:event.failedCount??w.failedCount,concurrency:event.concurrency??w.concurrency,lastHeartbeat:Date.now()});}
  else if(event.type==='worker-source-done'){const samples=Array.from({length:Math.max(1,Number(event.requests||1))},()=>({ok:!event.partial,status:event.httpStatus||200,latencyMs:Number(event.totalLatencyMs||0)/Math.max(1,Number(event.requests||1))}));next=core.recordMetrics(core.patchWorker(w,{targetCount:event.targetCount,foundCount:event.foundCount,newCount:event.newCount,dependentCount:event.dependentCount,processedCount:event.processedCount,failedCount:event.failedCount,snapshotIds:event.snapshotIds,currentPage:event.currentPage,totalPages:event.totalPages,completedPages:event.completedPageIndexes||[],concurrency:event.concurrency,lastHeartbeat:Date.now(),status:event.partial?'partial':'completed',lastError:event.partial?`HTTP ${event.httpStatus||''} page ${event.failedPage||''}`:''}),samples);if(next.status==='partial')next=core.reconcile(next,event.snapshotIds||[],event.actualFoundIds||[]);}
  else if(event.type==='error')next=core.patchWorker(w,{status:'failed',sessionState:'failed',lastError:String(event.error||'worker error'),lastHeartbeat:Date.now()});
  parent.workers[child.workerId]=next;logProcessingWorkerSafe_(next);parent.updatedAt=Date.now();parent.status=Object.values(parent.workers).every(x=>x.status==='completed')?'completed':Object.values(parent.workers).some(x=>x.status==='failed')?'partial':'running';await persistProcessingSupervisors_();await emitProcessingSupervisor_(parent,{type:'worker-update',worker:next,supervisorStatus:parent.status});
  if(parent.status==='completed'){await emitProcessingSupervisor_(parent,{type:'processing-complete',workers:parent.workers});startAffiliatedFilter_().catch(()=>{});}
}
async function startProcessingSupervisor_(msg,sender){
  const platformTabId=sender?.tab?.id;
  if(!Number.isInteger(platformTabId))return {ok:false,error:'تعذر تحديد تبويب راصد.'};
  const jobId=String(msg?.jobId||`PROC-${Date.now()}`),core=globalThis.RasidWorkerSupervisorCore;
  const localLicenses=await allLicenses();
  const localLicenseIds=localLicenses.map(x=>String(x.licenseNumber||'')).filter(Boolean);
  const localDetailReadyIds=localLicenses.filter(x=>{
    const d=x?.detailsSummary&&typeof x.detailsSummary==='object'?x.detailsSummary:{};
    const nonEmpty=Object.values(d).filter(v=>v!==null&&v!==undefined&&String(v).trim()!=='').length;
    const hasCore=Boolean(String(d['اسم المقاول']||x.contractor||'').trim()&&String(d['اسم الاستشاري']||x.consultant||'').trim());
    const hasLocation=Boolean(String(d['اسم الشارع']||x.streetName||'').trim()||String(d['إحداثيات الموقع']||x.coordinates||'').trim());
    return nonEmpty>=12&&hasCore&&hasLocation;
  }).map(x=>String(x.licenseNumber||'')).filter(Boolean);
  const parent={jobId,platformTabId,status:'starting',startedAt:Date.now(),updatedAt:Date.now(),workers:{}};
  processingSupervisors.set(jobId,parent);
  for(const cfg of processingWorkerConfig){
    const childJobId=`${jobId}:${cfg.workerId}`;
    parent.workers[cfg.workerId]=core.createWorker({jobId,workerId:cfg.workerId,workerType:cfg.workerType,source:{id:cfg.sourceId},section:cfg.section,filter:{status:cfg.filter,statusFieldPath:cfg.statusFieldPath},concurrency:20,status:'discovering',sessionState:'opening',requestId:childJobId,maxRecoveryTabs:1,recoveryCooldown:15000});
  }
  const launches=processingWorkerConfig.map(async cfg=>{
    const childJobId=`${jobId}:${cfg.workerId}`,requestId=childJobId,worker=parent.workers[cfg.workerId];
    try{
      const center=await createDedicatedCenterTab_(`processing:${childJobId}`,{active:cfg.workerId==='A'});
      platformCollectorSessions.set(childJobId,{platformTabId,centerTabId:center.id,parentProcessingJobId:jobId,workerId:cfg.workerId,requestId,createdAt:Date.now(),status:'running',_stageCache:{1:new Map(),2:new Map()}});
      const primed=await primeProcessingCenterTab_(center.id,cfg);
      if(!primed?.ok)throw new Error('تعذر فتح مسار النسخة المطورة للعامل');
      parent.workers[cfg.workerId]=core.patchWorker(worker,{status:'running',sessionState:'connected'});
      const launched=await smartLaunchDirect_({platformCollectorJobId:childJobId,stagedPlatformMode:true,initialConcurrency:20,centerTabId:center.id,multiJob:true,onlySourceIds:[cfg.sourceId],processingFilter:cfg.filter,localLicenseIds,localDetailReadyIds});
      if(!launched?.ok)throw new Error(launched?.error||'تعذر بدء العامل');
    }catch(e){parent.workers[cfg.workerId]=core.patchWorker(worker,{status:'failed',sessionState:'failed',lastError:String(e?.message||e)});}
  });
  await Promise.allSettled(launches);
  parent.status='running';
  await persistPlatformJobs_();await persistProcessingSupervisors_();
  await emitProcessingSupervisor_(parent,{type:'processing-started',workers:parent.workers});
  return {ok:true,jobId,workers:parent.workers};
}
async function processingSupervisorStatus_(jobId){await restoreProcessingState_();const parent=processingSupervisors.get(String(jobId||''));if(!parent)return {ok:false,error:'المهمة غير موجودة'};for(const [childJobId,child] of platformCollectorSessions){if(child?.parentProcessingJobId!==parent.jobId||!Number.isInteger(Number(child.centerTabId)))continue;try{const result=await chrome.scripting.executeScript({target:{tabId:Number(child.centerTabId),allFrames:false},world:'MAIN',func:()=>window.__RASID_PROCESSING_WORKER_RESULT__||null});const event=result?.[0]?.result;if(event&&Number(event._at||0)>Number(parent.workers?.[child.workerId]?.lastHeartbeat||0))await updateProcessingWorker_(childJobId,event);}catch{}}return {ok:true,...parent};}
async function recoverProcessingWorker_(childJobId){const child=platformCollectorSessions.get(childJobId),parent=child?.parentProcessingJobId?processingSupervisors.get(child.parentProcessingJobId):null;if(!child||!parent)return false;const core=globalThis.RasidWorkerSupervisorCore,current=parent.workers[child.workerId];if(!current||['completed','failed'].includes(current.status))return false;const gate=core.beginRecovery(current);if(!gate.allowed)return false;parent.workers[child.workerId]=gate.worker;await persistProcessingSupervisors_();await emitProcessingSupervisor_(parent,{type:'worker-update',worker:gate.worker,supervisorStatus:'recovering'});const cfg=processingWorkerConfig.find(x=>x.workerId===child.workerId);try{const center=await createDedicatedCenterTab_(`processing-recovery:${childJobId}`,{active:false});child.centerTabId=center.id;const local=(await allLicenses()).map(x=>String(x.licenseNumber||''));const launched=await smartLaunchDirect_({platformCollectorJobId:childJobId,stagedPlatformMode:true,initialConcurrency:gate.worker.concurrency,centerTabId:center.id,multiJob:true,onlySourceIds:[cfg.sourceId],processingFilter:cfg.filter,localLicenseIds:local,sourceId:cfg.sourceId,completedPages:[...(gate.worker.completedPages||[])]});if(!launched?.ok)throw new Error(launched?.error||'recovery launch failed');parent.workers[child.workerId]=core.finishRecovery(gate.worker,true);await persistProcessingSupervisors_();await emitProcessingSupervisor_(parent,{type:'worker-update',worker:parent.workers[child.workerId],supervisorStatus:'running'});return true;}catch(e){parent.workers[child.workerId]=core.finishRecovery(gate.worker,false,e?.message||e);await persistProcessingSupervisors_();await emitProcessingSupervisor_(parent,{type:'worker-update',worker:parent.workers[child.workerId],supervisorStatus:'partial'});return false;}}
const PLATFORM_JOBS_KEY='rasidPlatformCollectorJobsV2440';
async function persistPlatformJobs_(){
  const out={};for(const [id,v] of platformCollectorSessions.entries()){
    const {_stageCache,_checkpointCompletedPages,_checkpointProcessedIds,_maintenanceInFlight,_recoveryInFlight,...safe}=v||{};
    // Feature 5 page IDs live in immutable per-page ledger records. Repeating
    // the same cumulative arrays inside the session snapshot grows local
    // storage quadratically and eventually makes the very first checkpoint of
    // a new run fail with CHECKPOINT_PERSIST_FAILED. Keep the durable session
    // compact; hydratePlatformCheckpointLedger_ reconstructs these arrays on
    // recovery without losing the same-job checkpoint contract.
    if(safe.parentFullJobId){
      delete safe.processedUniqueIds;
      delete safe.completedPages;
      delete safe.pendingPages;
    }
    // List/detail payloads are already in IndexedDB and per-page checkpoint
    // records. Keeping the last 100 raw rows in the compact session writes a
    // large Chrome storage snapshot after every page, which starves the
    // running queue and is not required for restart or status recovery.
    if(safe.lastEvent&&typeof safe.lastEvent==='object'){
      const {rows,items,processedUniqueIds,completedPages,pendingPages,...eventMeta}=safe.lastEvent;
      safe.lastEvent=eventMeta;
    }
    out[id]={...safe,updatedAt:Date.now()};
  }
  await chrome.storage.local.set({[PLATFORM_JOBS_KEY]:out}).catch(()=>{});
}
async function prunePlatformCheckpointLedgers_(keepParentJobId=''){
  const prefix=String(globalThis.RasidCheckpointLedgerCore?.PREFIX||'rasidPlatformCheckpointPageV1:');
  const keep=String(keepParentJobId||'');
  const stored=await chrome.storage.local.get(null),remove=[];
  for(const [key,value] of Object.entries(stored||{})){
    if(!String(key).startsWith(prefix))continue;
    const jobId=String(value?.jobId||'');
    if(keep&&jobId.startsWith(`${keep}:`))continue;
    remove.push(key);
  }
  for(let i=0;i<remove.length;i+=250)await chrome.storage.local.remove(remove.slice(i,i+250));
  return {ok:true,removed:remove.length,keptParentJobId:keep};
}
async function patchPlatformJob_(jobId,patch={}){
  const id=String(jobId||''),cur=platformCollectorSessions.get(id)||{};
  const next={...cur,...patch,updatedAt:Date.now()};platformCollectorSessions.set(id,next);await persistPlatformJobs_();return next;
}
async function writePlatformCheckpointPage_(jobId,session,event){
  const core=globalThis.RasidCheckpointLedgerCore;if(!core)throw new Error('CHECKPOINT_LEDGER_UNAVAILABLE');
  const item=core.record(jobId,event),storageKey=core.key(jobId,item.page);
  // Refresh liveness before storage I/O. Durability still gates the ACK below.
  session.status='running';session.phase=String(event?.phase||'source-list');session.lastHeartbeat=Date.now();session.updatedAt=Date.now();
  // The acknowledgement waits only for this immutable page record. It never
  // rewrites PLATFORM_JOBS_KEY or the cumulative processed ID array.
  await chrome.storage.local.set({[storageKey]:item});
  core.apply(session,item);
  const parentId=String(session.parentFullJobId||''),parent=parentId?platformCollectorSessions.get(parentId):null,key=String(session.fullGroupKey||session.fullWorkerKey||'');
  if(parent?.fullGroups?.[key]){
    const g=parent.fullGroups[key],total=Math.max(Number(g.total||0),Number(session.authoritativeTarget||0)),completed=Math.min(total||session.processedRecords,Number(session.processedRecords||0));
    parent.fullGroups[key]={...g,total,completed,remaining:Math.max(0,total-completed),status:'running',lastUpdate:Date.now()};parent.updatedAt=Date.now();
  }
  return {ok:true,checkpoint:true,jobId:String(jobId),page:item.page,processedRecords:Number(session.processedRecords||0),remaining:Number(session.remaining||0)};
}
async function hydratePlatformCheckpointLedger_(jobId,session){
  const core=globalThis.RasidCheckpointLedgerCore;if(!core||!session)return session;
  const stored=await chrome.storage.local.get(null),records=[];
  for(const [key,value] of Object.entries(stored||{}))if(key.startsWith(core.PREFIX)&&String(value?.jobId||'')===String(jobId))records.push(value);
  return core.hydrate(session,records);
}
// The compact job snapshot deliberately omits cumulative page IDs.  A freshly
// restarted worker can therefore have target metadata but a zero counter until
// the first new page arrives.  Rebuild only that missing in-memory union before
// reporting Feature 5 status; this is a read-time repair, not a new fetch.
async function reconcileFeature5ParentFromCheckpoint_(parentId,parent){
  if(!parent?.fullCollection||!parent?.feature5)return parent;
  const groups=parent.fullGroups||{};
  for(const key of ['owner','coordinator','legacy']){
    const child=platformCollectorSessions.get(`${parentId}:${key}`);
    if(!child)continue;
    const target=Math.max(0,Number(child.authoritativeTarget||groups[key]?.total||0));
    const hasDurableSet=child._checkpointProcessedIds instanceof Set;
    if(target>0&&(!hasDurableSet||Number(child.processedRecords||0)===0))await hydratePlatformCheckpointLedger_(`${parentId}:${key}`,child);
    const processed=Math.min(target||Math.max(0,Number(child.processedRecords||0)),Math.max(0,Number(child.processedRecords||0),child._checkpointProcessedIds instanceof Set?child._checkpointProcessedIds.size:0));
    const remaining=Math.max(0,target-processed),old=groups[key]||{};
    const terminal=target>0&&remaining===0;
    groups[key]={...old,total:target,completed:processed,processedRecords:processed,uniqueRecords:Math.max(Number(old.uniqueRecords||0),processed),remaining,status:terminal?'completed':(String(child.status||'')==='partial'?'partial':'running'),counterSource:'checkpoint-ledger-unique-ids',updatedAt:Date.now()};
  }
  parent.fullGroups=groups;
  return parent;
}
async function platformCollectorSend(jobId,event){
  const id=String(jobId||''),session=platformCollectorSessions.get(id);
  if(!session)return;
  const ev=event||{};
  // Feature 5 has one parent job and three independent centre tabs.  Child
  // workers retain their own caches, while their live source events are also
  // forwarded through the parent job so Rasid can update the three cards.
  const parentId=String(session.parentFullJobId||'');
  const parent=parentId?platformCollectorSessions.get(parentId):null;
  if(parentId&&(String(session.phase||'')==='superseded-by-new-run'||String(parent?.phase||'')==='superseded-by-new-run'))return {ok:true,ignored:true,reason:'FEATURE5_JOB_SUPERSEDED'};
  if(ev.type==='source-request-heartbeat'){
    const now=Date.now();session.lastHeartbeat=now;session.updatedAt=now;session.activeRequestCount=Math.max(0,Number(ev.inFlight||0));session.activeQueue=ev.activeQueue!==false;
    if(parent){parent.updatedAt=now;const key=String(session.fullGroupKey||session.fullWorkerKey||'');if(parent.fullGroups?.[key])parent.fullGroups[key].lastUpdate=now;}
    return {ok:true,heartbeat:true};
  }
  if(ev.type==='source-checkpoint')return await writePlatformCheckpointPage_(id,session,ev);
  // v0.24.42: keep a volatile per-job batch cache so analysis can open instantly
  // instead of scanning the whole IndexedDB (tens of thousands of licenses).
  session._stageCache=session._stageCache||{1:new Map(),2:new Map()};
  if(ev.type==='rows'){
    for(const row of (ev.rows||[])){
      const stage=Number(row?._collectorStage||0),n=String(row?.licenseNumber||'');
      if(![1,2].includes(stage)||!n)continue;
      const cache=session._stageCache[stage]||(session._stageCache[stage]=new Map());
      cache.set(n,mergeCollectorRecord_(cache.get(n),row));
    }
  }else if(ev.type==='details'){
    for(const item of (ev.items||[])){
      const n=String(item?.licenseNumber||'');if(!n)continue;
      for(const stage of [1,2]){
        const cache=session._stageCache[stage];if(!cache?.has(n))continue;
        const current=cache.get(n)||{},details=item?.details||{};
        cache.set(n,mergeCollectorRecord_(current,{...details,detailsSummary:mergeDetailFields(current.detailsSummary||{},details)}));
      }
    }
  }
  const durableLastEvent=ev.type==='source-checkpoint'?{...ev,processedUniqueIds:undefined}:ev;
  const statusPatch={lastEvent:durableLastEvent,lastEventType:String(ev.type||''),phase:String(ev.phase||''),concurrency:Number(ev.concurrency||session.concurrency||25)};
  const fullSession=parent?.fullCollection?parent:(session.fullCollection?session:null);
  if(fullSession){const sid=String(ev.source?.id||''),key=sid.includes('coordinator')?'coordinator':sid.includes('owner')?'owner':sid.includes('v1-permits')?'legacy':'';fullSession.fullGroups=fullSession.fullGroups||{};if(key){const g=fullSession.fullGroups[key]||{},now=Date.now(),total=Math.max(Number(g.total||0),Number(ev.authoritativeTarget??ev.targetCount??ev.total??0)),rawCompleted=Math.max(Number(g.completed||0),Number(ev.listedCount??ev.processedRecords??ev.processedCount??ev.completed??(ev.phase==='source-list-complete'?ev.total:0)??0)),completed=total>0?Math.min(rawCompleted,total):rawCompleted,remaining=Math.max(0,total-completed),startedAt=Number(g.startedAt||fullSession.createdAt||now),elapsed=Math.max(1,(now-startedAt)/1000);fullSession.fullGroups[key]={...g,total,completed,remaining,newCount:Math.max(Number(g.newCount||0),Number(ev.newCount||0)),dependent:Math.max(Number(g.dependent||0),Number(ev.dependentCount||0)),status:ev.type==='worker-source-done'?(ev.partial||remaining>0?'partial':'completed'):'running',startedAt,lastUpdate:now,speed:completed/elapsed};if(fullSession===session)statusPatch.fullGroups=fullSession.fullGroups;else await patchPlatformJob_(parentId,{fullGroups:fullSession.fullGroups,status:'running',lastEvent:ev,lastEventType:String(ev.type||'')});}}
  if(session.emergencyCollection&&String(ev.source?.id||'')==='emergency-unblocking'){
    const now=Date.now(),current=session.emergency||{},completed=Math.max(Number(current.completed||0),Number(ev.listedCount??ev.processedRecords??ev.processedCount??ev.completed??0)),total=Math.max(Number(current.total||0),Number(ev.authoritativeTarget??ev.targetCount??ev.total??0)),elapsed=Math.max(1,(now-Number(current.startedAt||session.createdAt||now))/1000);
    session.emergency={...current,total,completed,dependent:Math.max(Number(current.dependent||0),Number(ev.dependentCount||0)),newCount:Math.max(Number(current.newCount||0),Number(ev.newCount||0)),status:ev.type==='worker-source-done'?(ev.partial?'partial':'completed'):'running',startedAt:Number(current.startedAt||session.createdAt||now),lastUpdate:now,speed:completed/elapsed};statusPatch.emergency=session.emergency;
  }
  if(ev.type==='collector-stage-ready'){
    const stage=Number(ev.stage||0);statusPatch[`stage${stage}Ready`]=true;statusPatch[`stage${stage}Count`]=Number(ev.count||0);statusPatch[`stage${stage}ReadyAt`]=Date.now();
  }
  if(['done','partial-complete','error','stopped'].includes(String(ev.type||'')))statusPatch.status=String(ev.type||'');
  else statusPatch.status='running';
  await patchPlatformJob_(id,statusPatch);
  const destination=parent||session;
  if(Number.isInteger(Number(destination.platformTabId)))try{await chrome.tabs.sendMessage(Number(destination.platformTabId),{type:'PLATFORM_BULK_COLLECTOR_EVENT',jobId:parentId||id,event:ev});}catch{}
}
async function readPlatformCollectorStage(jobId,stage,offset=0,limit=1000){
  const id=String(jobId||''),st=Number(stage||0),session=platformCollectorSessions.get(id)||null;
  const start=Math.max(0,Number(offset||0)),take=Math.min(5000,Math.max(1,Number(limit||1000)));
  const processing=processingSupervisors.get(id);
  if(processing){
    const merged=new Map();
    for(const child of platformCollectorSessions.values()){
      if(child.parentProcessingJobId!==id)continue;
      const cache=child?._stageCache?.[1];
      if(!(cache instanceof Map))continue;
      for(const [n,row] of cache)merged.set(n,mergeCollectorRecord_(merged.get(n),row));
    }
    // Existing licenses are intentionally not refetched as "new". Enrich their
    // current Feature 3 snapshot from the validated local detail record so the
    // analysis, dependency filter, Excel and DB never receive list-only rows.
    const localByNumber=new Map((await allLicenses()).map(x=>[String(x?.licenseNumber||''),x]));
    for(const [n,row] of merged){
      const local=localByNumber.get(String(n));
      if(!local)continue;
      const saved=local?.detailsSummary&&typeof local.detailsSummary==='object'?local.detailsSummary:{};
      merged.set(n,mergeCollectorRecord_({...local,...saved},row));
    }
    const arr=[...merged.values()],chunk=arr.slice(start,start+take).map(x=>({...x,'رقم الرخصة':String(x.licenseNumber||x['رقم الرخصة']||'')}));
    return {ok:true,rows:chunk,total:arr.length,offset:start,nextOffset:start+chunk.length,done:start+chunk.length>=arr.length,processingSupervisor:true};
  }
  const cache=session?._stageCache?.[st];
  if(cache instanceof Map){
    const arr=[...cache.values()];
    const chunk=arr.slice(start,start+take).map(x=>({...x,'رقم الرخصة':String(x.licenseNumber||x['رقم الرخصة']||''),'النسخة':x['النسخة']||x.detailsSummary?.['النسخة']||(x.source?.version==='developed'?'مطورة':x.source?.version==='legacy'?'قديمة':'')}));
    return {ok:true,rows:chunk,total:arr.length,offset:start,nextOffset:start+chunk.length,done:start+chunk.length>=arr.length,fastCache:true};
  }
  // Recovery fallback after service-worker restart.
  const rows=await allLicenses();
  const filtered=rows.filter(x=>String(x?._collectorJobId||'')===id&&Number(x?._collectorStage||0)===st);
  const chunk=filtered.slice(start,start+take).map(x=>({
    ...x,
    ...(x.detailsSummary&&typeof x.detailsSummary==='object'?x.detailsSummary:{}),
    'رقم الرخصة':String(x.licenseNumber||x['رقم الرخصة']||''),
    'النسخة':x['النسخة']||x.detailsSummary?.['النسخة']||(x.source?.version==='developed'?'مطورة':x.source?.version==='legacy'?'قديمة':'')
  }));
  return {ok:true,rows:chunk,total:filtered.length,offset:start,nextOffset:start+chunk.length,done:start+chunk.length>=filtered.length,fastCache:false};
}
async function startPlatformBulkCollector(msg,sender){
  const jobId=String(msg?.jobId||`COL-${Date.now()}`);
  const platformTabId=sender?.tab?.id;if(!Number.isInteger(platformTabId))return {ok:false,error:'تعذر تحديد تبويب راصد.'};
  let center;
  try{center=await createDedicatedCenterTab_(`collector:${jobId}`,{active:true});}
  catch(e){return {ok:false,error:'تعذر فتح تبويب مستقل للمركز: '+String(e?.message||e)};}
  await patchPlatformJob_(jobId,{platformTabId,centerTabId:center.id,createdAt:Date.now(),status:'starting',concurrency:25,stage1Ready:false,stage2Ready:false,_stageCache:{1:new Map(),2:new Map()}});
  const r=await smartLaunchDirect_({platformCollectorJobId:jobId,stagedPlatformMode:true,initialConcurrency:25,centerTabId:center.id,multiJob:true});
  if(!r?.ok)return r||{ok:false,error:'تعذر بدء جامع راصد.'};
  await patchPlatformJob_(jobId,{status:'running'});
  return {ok:true,jobId,centerTabId:center.id,multiJob:true,initialConcurrency:25};
}
async function startFullLicenseCollector_(sender){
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
      await patchPlatformJob_(childJobId,{platformTabId:null,centerTabId:center.id,parentFullJobId:jobId,fullGroupKey:w.key,fullWorkerKey:w.key,createdAt,status:'starting',concurrency:60,_stageCache:{1:new Map(),2:new Map()}});
      const result=await smartLaunchDirect_({platformCollectorJobId:childJobId,stagedPlatformMode:true,initialConcurrency:60,centerTabId:center.id,multiJob:true,onlySourceIds:[w.sourceId],localLicenseIds});
      if(!result?.ok)throw new Error(result?.error||`تعذر بدء ${w.label}`);
      return {ok:true,key:w.key,centerTabId:center.id,childJobId,prime};
    }catch(error){return {ok:false,key:w.key,error:String(error?.message||error)};}
  }));
  const failures=launched.filter(x=>!x.ok),centers=launched.filter(x=>x.ok).map(x=>x.centerTabId);
  const fullGroups={};for(const w of workers){const r=launched.find(x=>x.key===w.key);fullGroups[w.key]={status:r?.ok?'running':'failed',total:0,completed:0,newCount:0,startedAt:createdAt,error:r?.error||''};}
  await patchPlatformJob_(jobId,{status:failures.length===workers.length?'failed':'running',centerTabIds:centers,fullGroups,workers:launched,lastError:failures.map(x=>x.error).join(' | ')});
  return {ok:centers.length>0,partial:failures.length>0,jobId,centerTabIds:centers,groups:3,concurrency:60,databaseCount:(await allLicenses()).length,workers:launched,error:failures.length?failures.map(x=>x.error).join(' | '):''};
}
async function startEmergencyCollector_(){
  const jobId=`EMERGENCY-${Date.now()}`;
  const tab=await chrome.tabs.create({url:'https://es.ripc.gov.sa/ripc-main/#/restrictions-v2/main/unblocking-permit-requests/unblocking-permit-requests-list',active:true});
  await waitDedicatedCenterReady_(tab.id);
  await patchPlatformJob_(jobId,{platformTabId:null,centerTabId:tab.id,createdAt:Date.now(),status:'starting',concurrency:8,emergencyCollection:true,source:'emergency-unblocking',_stageCache:{1:new Map(),2:new Map()}});
  const localLicenseIds=(await allLicenses()).filter(x=>sourceIdsOfLicense(x).includes('emergency-unblocking')).map(x=>String(x.licenseNumber||'')).filter(Boolean);
  const r=await smartLaunchDirect_({platformCollectorJobId:jobId,stagedPlatformMode:true,initialConcurrency:8,centerTabId:tab.id,multiJob:true,onlySourceIds:['emergency-unblocking'],localLicenseIds});
  if(!r?.ok)return r;await patchPlatformJob_(jobId,{status:'running'});return {ok:true,jobId,centerTabId:tab.id,workers:8};
}
async function syncLatestCollectorJob_(kind){
  await restoreProcessingState_();
  const mode=String(kind||'');
  let jobIds=[];
  if(mode==='full'){
    const latest=[...platformCollectorSessions.entries()].filter(([,x])=>x?.fullCollection).sort((a,b)=>Number(b[1]?.createdAt||0)-Number(a[1]?.createdAt||0))[0];
    if(latest){
      jobIds=[latest[0],...platformCollectorSessions.entries().filter(([,x])=>String(x?.parentFullJobId||'')===String(latest[0])).map(([id])=>id)];
    }
  }else if(mode==='emergency'){
    const latest=[...platformCollectorSessions.entries()].filter(([,x])=>x?.emergencyCollection).sort((a,b)=>Number(b[1]?.createdAt||0)-Number(a[1]?.createdAt||0))[0];
    if(latest)jobIds=[latest[0]];
  }else if(mode==='processing'){
    const latest=[...processingSupervisors.values()].sort((a,b)=>Number(b.updatedAt||0)-Number(a.updatedAt||0))[0];
    if(latest)jobIds=[...platformCollectorSessions.entries()].filter(([,x])=>x?.parentProcessingJobId===latest.jobId).map(([id])=>id);
  }
  if(!jobIds.length)return {ok:false,error:'لا توجد نتائج جلب محفوظة لإضافتها.'};
  const wanted=new Set(jobIds),licenses=await allLicenses();
  const licenseNumbers=[...new Set(licenses.filter(x=>wanted.has(String(x?._collectorJobId||''))).map(x=>String(x?.licenseNumber||'').trim()).filter(Boolean))];
  if(!licenseNumbers.length)return {ok:false,error:'لم تكتمل أي نتائج صالحة للإضافة بعد.'};
  const result=await syncRoutedNumbersToGoogle(licenseNumbers);
  return {...result,jobKind:mode,uniqueLicenses:licenseNumbers.length};
}

const platformLookupSessions=new Map();
async function platformLookupSend(requestId,event){
  const session=platformLookupSessions.get(String(requestId||''));
  if(session?.parentRequestId){
    const parent=platformLookupSessions.get(session.parentRequestId);
    if(!parent?.platformTabId)return;
    if(event?.type==='target-lookup-done'){
      parent.childResults=parent.childResults||new Map();
      parent.childResults.set(String(session.route||''),Array.isArray(event.rows)?event.rows:[]);
      platformLookupSessions.delete(String(requestId||''));
      if(parent.childResults.size>=Number(parent.expectedChildren||1)){
        const rows=[...parent.childResults.values()].flat();
        const done={type:'target-lookup-done',rows,total:rows.length,found:rows.filter(x=>x?.found).length,missing:rows.filter(x=>x?.verifiedMissing).length,unverified:rows.filter(x=>x?.verificationIncomplete).length,completed:rows.length};
        try{await chrome.tabs.sendMessage(parent.platformTabId,{type:'PLATFORM_CENTER_LOOKUP_EVENT',requestId:session.parentRequestId,event:done});}catch{}
        platformLookupSessions.delete(session.parentRequestId);
      }
      return;
    }
    const routed={...event,route:session.route,message:`${session.route==='legacy'?'القديمة':'المطورة'} — ${event?.message||''}`};
    try{await chrome.tabs.sendMessage(parent.platformTabId,{type:'PLATFORM_CENTER_LOOKUP_EVENT',requestId:session.parentRequestId,event:routed});}catch{}
    return;
  }
  if(!session?.platformTabId)return;
  try{await chrome.tabs.sendMessage(session.platformTabId,{type:'PLATFORM_CENTER_LOOKUP_EVENT',requestId:String(requestId),event});}catch{}
  if(['target-lookup-done','target-lookup-error'].includes(String(event?.type||'')))platformLookupSessions.delete(String(requestId||''));
}
async function findCenterTab(){
  const tabs=await chrome.tabs.query({url:'https://es.ripc.gov.sa/*'});
  return tabs.find(t=>t.active)||tabs[0]||null;
}

async function waitDedicatedCenterReady_(tabId,timeoutMs=30000){
  const started=Date.now();
  while(Date.now()-started<timeoutMs){
    try{const t=await chrome.tabs.get(tabId);if(t?.status==='complete')break;}catch(e){throw e;}
    await new Promise(r=>setTimeout(r,250));
  }
  await new Promise(r=>setTimeout(r,350));
  // Manifest content scripts run at document_idle, which can be later than the
  // tab's "complete" status on the center SPA. Processing workers must not post
  // their prime command before the persistent page controller is installed.
  await chrome.scripting.executeScript({target:{tabId,allFrames:false},world:'ISOLATED',files:['content.js']}).catch(()=>{});
  await chrome.scripting.executeScript({target:{tabId,allFrames:false},world:'ISOLATED',files:['target_lookup_relay.js']}).catch(()=>{});
  await chrome.scripting.executeScript({target:{tabId,allFrames:false},world:'MAIN',files:['passive_inject.js']});
  return chrome.tabs.get(tabId);
}
// Feature 11 — comprehensive licence update. Deliberately kept separate from the
// platformCollectorSessions/smartLaunchDirect_ worker-supervisor machinery that
// features 3/5/6/7 share, to avoid any risk of regressing those live features.
// Opens its own dedicated tab, waits for feature11_comprehensive_update_patch.js
// (declared in manifest.json) to be ready, runs the full 4-source pull to
// completion in one executeScript call, and returns the merged result directly —
// no incremental progress relay yet (see rasid-business-rules.md for the plan to
// add one plus attachment upload + the journey-log merge).
let feature11Running=false;
let feature11TabId=0; // kept open (not auto-closed) so attachment batches can reuse the
                       // same authenticated tab/session after the list pull finishes.
let feature11PlatformTabId=0; // the Rasid website tab to relay live progress events to
async function startFeature11Update_(sender){
  if(feature11Running)return {ok:false,error:'التحديث الشامل قيد التشغيل بالفعل.'};
  feature11Running=true;
  if(Number.isInteger(sender?.tab?.id))feature11PlatformTabId=sender.tab.id; // where to relay live progress
  let tab=null;
  try{
    tab=await createDedicatedCenterTab_('feature11-comprehensive-update',{active:false});
    const ready=await waitFeature11Ready_(tab.id,15000);
    if(!ready)throw new Error('لم يجهز منفّذ عمليات المركز في التبويب (feature11_comprehensive_update_patch.js) خلال الوقت المتاح.');
    // Relay live progress out of this hidden MAIN-world tab: feature11_comprehensive_
    // update_patch.js posts a window message on every page/source event; this tiny
    // ISOLATED-world listener (same tab, different world — can see the same postMessage)
    // forwards it to the extension, which relays it on to the Rasid tab so the card can
    // show real-time counts instead of a static "جاري الجلب" until the whole run ends.
    await chrome.scripting.executeScript({target:{tabId:tab.id,allFrames:false},world:'ISOLATED',func:()=>{
      if(window.__RASID_FEATURE11_PROGRESS_RELAY__)return;
      window.__RASID_FEATURE11_PROGRESS_RELAY__=true;
      window.addEventListener('message',ev=>{
        if(ev.source!==window)return;
        const m=ev.data||{};
        if(!m.__rasidFeature11Live)return;
        try{chrome.runtime.sendMessage({type:'FEATURE11_LIVE_PROGRESS',event:m.event});}catch{}
      });
    }});
    // passive_inject.js only learns an operation's X-Authorization token by observing
    // the Center's OWN frontend make that exact call — it never mints one itself, and
    // tokens appear to be short-lived, so run the three fast sources right after priming
    // (while that token is freshest), THEN prime + fetch unblocking (whose own, separate
    // token is captured moments before it's used either way). A slow network or a very
    // short-lived token can still make even the fast sources expire mid-run, so on top of
    // that ordering, auto-detect an HTTP 401 specifically (passive_inject.js's own
    // errorClass:'auth') and recover: re-prime, then retry ONLY the sources that
    // actually failed that way — instead of just hoping the ordering is enough.
    // "التراخيص"/"طلبات التراخيص"/"طلبات إدارة التراخيص" all live as three tabs inside
    // the Center's DEVELOPED "إدارة التراخيص" page and all three were confirmed LIVE
    // to be bare V2 endpoints with NO ?role= query — a distinct "api:v2" auth context
    // the dedicated tab's default landing route (a different, V1-style page) never
    // captures on its own, so prime it once before the first attempt at any of them.
    await primeFeature11DevelopedLicensesContext_(tab.id);
    const fastResult0=await runFeature11Sources_(tab.id,['licenses','permitRequests','managementRequests']);
    const fastAuthFailed=Object.entries(fastResult0.data||{}).filter(([,s])=>s?.errorClass==='auth').map(([k])=>k);
    let fastOutcome=fastResult0;
    if(fastAuthFailed.length){
      await primeFeature11DevelopedLicensesContext_(tab.id);
      const retry=await runFeature11Sources_(tab.id,fastAuthFailed);
      fastOutcome={ok:fastResult0.ok||retry.ok,data:{...(fastResult0.data||{}),...(retry.data||{})},error:fastResult0.error};
    }
    const emergencyPrime=await primeFeature11EmergencyContext_(tab.id);
    const slowResult0=await runFeature11Sources_(tab.id,['unblocking']);
    let slowOutcome=slowResult0;
    if(slowResult0.data?.unblocking?.errorClass==='auth'){
      await primeFeature11EmergencyContext_(tab.id);
      const retry=await runFeature11Sources_(tab.id,['unblocking']);
      slowOutcome={ok:slowResult0.ok||retry.ok,data:{...(slowResult0.data||{}),...(retry.data||{})},error:slowResult0.error};
    }
    const outcome={ok:fastOutcome.ok||slowOutcome.ok,data:{...(fastOutcome.data||{}),...(slowOutcome.data||{})},error:[fastOutcome.error,slowOutcome.error].filter(Boolean).join(' | ')||undefined};
    if(outcome.ok){
      const summary={};
      for(const [key,section] of Object.entries(outcome.data||{}))summary[key]={label:section.label,count:section.count,error:section.error||null,errorClass:section.errorClass||null,debug:section.debug||null};
      // DOM-read ground truth (no API token needed) for the one section whose
      // passive-captured auth has been flaky — lets the UI show "المركز يقول 58570"
      // even on a run where the API path still fails outright.
      if(summary.unblocking&&Number.isFinite(emergencyPrime?.visibleTotal))summary.unblocking.visibleTotal=emergencyPrime.visibleTotal;
      outcome.summary=summary;
      feature11TabId=tab.id; // leave open for the attachment phase; UI closes it explicitly later
    }
    return outcome;
  }catch(e){
    return {ok:false,error:String(e?.message||e)};
  }finally{
    feature11Running=false;
    if(tab?.id&&feature11TabId!==tab.id)setTimeout(()=>chrome.tabs.remove(tab.id).catch(()=>{}),1500);
  }
}
// Fetches a small batch of attachments (detail lookup + file download, as base64 data
// URLs) using the already-open feature11 tab. items: [{source,id}]. The UI compresses
// and uploads these to Drive itself (window.DriveAttachments lives on the Fairbase
// origin, not on the Center tab, so this step only returns raw data — no upload here).
async function fetchFeature11AttachmentsBatch_(items){
  if(!feature11TabId)return {ok:false,error:'لا يوجد تبويب مفتوح للتحديث الشامل. ابدأ التحديث أولاً.'};
  try{
    const result=await chrome.scripting.executeScript({
      target:{tabId:feature11TabId,allFrames:false},world:'MAIN',args:[items||[]],
      func:async list=>{
        try{return {ok:true,items:await window.__RASID_FEATURE11_FETCH_BATCH__(list)};}
        catch(e){return {ok:false,error:String(e?.message||e)};}
      }
    });
    return result?.[0]?.result||{ok:false,error:'لا توجد نتيجة من التبويب.'};
  }catch(e){return {ok:false,error:String(e?.message||e)};}
}
async function closeFeature11Tab_(){
  const id=feature11TabId;feature11TabId=0;
  if(id)await chrome.tabs.remove(id).catch(()=>{});
  return {ok:true};
}
// One section of feature 11 as a short status list (Shagmoom's comprehensive update). One section per message keeps each
// run well under Chrome's five-minute limit for a single extension event.
async function listFeature11Section_(section){
  if(feature11Running)return {ok:false,error:'التحديث الشامل قيد التشغيل بالفعل.'};
  feature11Running=true;let tab=null;
  const read=async()=>{
    await primeFeature11DevelopedLicensesContext_(tab.id);
    const r=await chrome.scripting.executeScript({target:{tabId:tab.id,allFrames:false},world:'MAIN',args:[String(section||'')],
      func:async key=>{try{return await window.__RASID_FEATURE11_LIST__(key);}catch(e){return {ok:false,error:String(e?.message||e)};}}});
    return r?.[0]?.result||{ok:false,error:'لا توجد نتيجة من تبويب المركز.'};
  };
  try{
    tab=await createDedicatedCenterTab_('feature11-list',{active:false});
    if(!await waitFeature11Ready_(tab.id,15000))throw new Error('لم يجهز تبويب المركز خلال الوقت المتاح.');
    let r=await read();
    if(!r.ok&&r.errorClass==='auth')r=await read();
    return r;
  }catch(e){return {ok:false,error:String(e?.message||e)};}
  finally{feature11Running=false;if(tab?.id)chrome.tabs.remove(tab.id).catch(()=>{});}
}
async function waitFeature11Ready_(tabId,timeoutMs=15000){
  const started=Date.now();
  while(Date.now()-started<timeoutMs){
    try{
      const r=await chrome.scripting.executeScript({target:{tabId,allFrames:false},world:'MAIN',
        func:()=>Boolean(typeof window.__RASID_FEATURE11_RUN__==='function'&&typeof window.__RASID_CENTER_API_EXECUTE__==='function')});
      if(r?.[0]?.result)return true;
    }catch{}
    await new Promise(r=>setTimeout(r,300));
  }
  return false;
}
// Thin wrapper so startFeature11Update_ can call runFeature11 for a specific subset of
// sources and always get a plain {ok,data,error} shape back, whether or not the content
// script itself threw.
async function runFeature11Sources_(tabId,sourceKeys){
  const result=await chrome.scripting.executeScript({
    target:{tabId,allFrames:false},world:'MAIN',args:[sourceKeys],
    func:async keys=>{
      try{return {ok:true,data:await window.__RASID_FEATURE11_RUN__(undefined,keys)};}
      catch(e){return {ok:false,error:String(e?.message||e)};}
    }
  });
  return result?.[0]?.result||{ok:false,error:'لا توجد نتيجة من التبويب.'};
}
// Forces a fresh token capture for the licenses/permit-requests/management-requests
// contexts by re-visiting the base permits page (hash reset + re-set, same trick as the
// emergency primer below) — this is the SAME route whose initial load captured those
// tokens the first time, so simply revisiting it again re-triggers its own listing calls.
async function primeFeature11BasePage_(tabId){
  try{
    await chrome.scripting.executeScript({target:{tabId,allFrames:false},world:'MAIN',func:async()=>{
      const sleep=ms=>new Promise(r=>setTimeout(r,ms));
      const desired='/permits/main/Perimt-Requset-Managment';
      location.hash='/__rasid_feature11_prime__';
      await sleep(150);
      location.hash=desired;
      await sleep(2500);
    }});
  }catch{}
}
// Captures a fresh 'api:v2' (bare, no ?role=) token by visiting the DEVELOPED
// "إدارة التراخيص" page once — confirmed LIVE (intercepting its own fetch/XHR) that
// this is the real page/endpoint "التراخيص", "طلبات التراخيص" and "طلبات إدارة
// التراخيص" all use (a user-provided correction: an earlier attempt wrongly used
// the plain V1 legacy page instead). Visiting any one of its three tabs captures a
// token reusable by all three, since passive_inject.js keys tokens by URL pattern
// (bare V2, no role query) not by which tab's exact body sent it. Same hash-reset
// trick as the other primers so a SPA router that no-ops on an unchanged hash
// still re-mounts and re-fetches.
async function primeFeature11DevelopedLicensesContext_(tabId){
  try{
    await chrome.scripting.executeScript({target:{tabId,allFrames:false},world:'MAIN',func:async()=>{
      const sleep=ms=>new Promise(r=>setTimeout(r,ms));
      const desired='/permits-v2/main/permit-management/permits-list';
      location.hash='/__rasid_feature11_prime__';
      await sleep(150);
      location.hash=desired;
      await sleep(2500);
    }});
  }catch{}
}
// Visits the unblocking-requests list once, in the same tab/page (hash change only,
// never a reload), purely so the Center's own frontend fires its listing call and
// passive_inject.js can passively capture the auth token feature6.emergency.list needs.
// Best-effort: if the route/DOM don't settle in time we still proceed — the caller's
// existing CENTER_API_AUTH_UNAVAILABLE error path reports it clearly either way now.
async function primeFeature11EmergencyContext_(tabId){
  try{
    const result=await chrome.scripting.executeScript({target:{tabId,allFrames:false},world:'MAIN',func:async()=>{
      const sleep=ms=>new Promise(r=>setTimeout(r,ms));
      const desired='/restrictions-v2/main/unblocking-permit-requests/unblocking-permit-requests-list';
      // A single ~1.8s wait proved too short live (the section still failed auth on a
      // later run) — force a real hashchange even if we land on this hash immediately
      // (go via a neutral hash first so SPA routers that no-op on an unchanged hash
      // still re-mount/re-fetch), then give the page a generous few seconds to actually
      // route, render and fire its own listing call before we proceed regardless.
      location.hash='/__rasid_feature11_prime__';
      await sleep(150);
      location.hash=desired;
      for(let attempt=0;attempt<4;attempt++)await sleep(1200); // ~4.8s total settle time
      // The page itself shows the real total right next to its own title (e.g.
      // "58570 | قائمة طلبات استثناء الحظر") — same technique readProcessingPageCount_
      // already uses for feature 3. This doesn't need any API token at all, so it's a
      // reliable ground-truth even if the passive-capture auth path above is still flaky.
      const digits=v=>Number(String(v||'').replace(/[٠-٩]/g,d=>String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))).replace(/[۰-۹]/g,d=>String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d))).replace(/,/g,''));
      const text=String(document.body?.innerText||'').replace(/\s+/g,' ');
      const match=text.match(/قائمة\s+طلبات\s+استثناء\s+الحظر\s*(?:\||｜)?\s*([\d٠-٩۰-۹,]+)/u);
      const visibleTotal=match?digits(match[1]):null;
      return {hash:location.hash,visibleTotal:Number.isFinite(visibleTotal)?visibleTotal:null};
    }});
    return result?.[0]?.result||{visibleTotal:null};
  }catch{return {visibleTotal:null};}
}
async function createDedicatedCenterTab_(tag,{active=false}={}){
  const tab=await chrome.tabs.create({url:'https://es.ripc.gov.sa/ripc-main/#/permits/main/Perimt-Requset-Managment',active:!!active});
  await waitDedicatedCenterReady_(tab.id);
  return {...tab,rasidJobTag:String(tag||'')};
}
async function primeProcessingCenterTab_(tabId,cfg){
  const result=await chrome.scripting.executeScript({target:{tabId,allFrames:false},world:'MAIN',args:[cfg.workerType],func:async workerType=>{
    const sleep=ms=>new Promise(r=>setTimeout(r,ms));
    const norm=v=>String(v||'').replace(/[\u064B-\u065F\u0670]/g,'').replace(/ـ/g,'').replace(/أ|إ|آ/g,'ا').replace(/ة/g,'ه').replace(/ى/g,'ي').replace(/\s+/g,' ').trim();
    const legacy=String(workerType||'').includes('legacy');
    const wanted=legacy?'':(String(workerType||'').includes('supervisory')?'جهة إشرافية':'جهة مالكة');
    const desired=legacy?'/permits/main/Perimt-Requset-Managment':'/permits-v2/main/Perimt-Requset-Managment';
    for(let attempt=0;attempt<3&&!String(location.hash).includes(desired);attempt++){location.hash=desired;await sleep(1800);}
    for(const dialog of document.querySelectorAll('[role="dialog"],.modal,.MuiDialog-root')){
      const close=[...dialog.querySelectorAll('button')].find(el=>/^(?:إغلاق|الغاء|إلغاء|close icon)$/i.test(String(el.getAttribute('aria-label')||el.textContent||'').trim()));
      if(close)close.click();
    }
    await sleep(250);
    const candidates=legacy?[]:[...document.querySelectorAll('button,a,[role="tab"],[role="button"],div,span')].filter(el=>!el.closest('[role="dialog"],.modal,.MuiDialog-root')&&norm(el.textContent)===norm(wanted)&&el.getClientRects().length);
    const target=candidates.sort((a,b)=>{const ar=a.getBoundingClientRect(),br=b.getBoundingClientRect();return ar.width*ar.height-br.width*br.height;})[0];
    if(target){(target.closest('button,a,[role="tab"],[role="button"]')||target).click();await sleep(1400);}
    return {ok:String(location.hash).includes(legacy?'/permits/':'/permits-v2/'),hash:location.hash,wanted,clicked:!!target};
  }});
  return result?.[0]?.result||{ok:false};
}
async function readProcessingPageCount_(tabId,cfg){
  const result=await chrome.scripting.executeScript({target:{tabId,allFrames:false},world:'MAIN',args:[cfg.workerType,cfg.filter],func:(workerType,filter)=>{
    const digits=v=>Number(String(v||'').replace(/[٠-٩]/g,d=>String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))).replace(/[۰-۹]/g,d=>String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d))).replace(/,/g,''));
    const text=String(document.body?.innerText||'').replace(/\s+/g,' ');
    const match=text.match(/قائمة\s+طلبات\s+إدارة\s+التراخيص\s*(?:\||｜)?\s*([\d٠-٩۰-۹,]+)/u);
    const visibleTotal=match?digits(match[1]):NaN;
    const ownerSupervisor=String(workerType||'').includes('owner-supervisor');
    const targetSeen=text.includes(String(filter||''));
    const count=ownerSupervisor&&!targetSeen?0:visibleTotal;
    return {ok:Number.isFinite(count)&&count>=0,count,visibleTotal:Number.isFinite(visibleTotal)?visibleTotal:0,targetSeen,hash:location.hash};
  }});
  return result?.[0]?.result||{ok:false,count:0};
}
async function startPlatformCenterLookup(msg,sender){
  const requestId=String(msg?.requestId||'').trim();
  const licenseNumbers=[...new Set((Array.isArray(msg?.licenseNumbers)?msg.licenseNumbers:[]).map(x=>String(x||'').trim()).filter(Boolean))];
  if(!requestId||!licenseNumbers.length)return {ok:false,error:'لا توجد أرقام رخص صالحة.'};
  const platformTabId=sender?.tab?.id;
  if(!Number.isInteger(platformTabId))return {ok:false,error:'تعذر تحديد تبويب راصد.'};
  const digits=v=>String(v||'').replace(/\D/g,'');
  const legacyNumbers=licenseNumbers.filter(n=>{const d=digits(n);return !(d.length===7&&d.startsWith('2'));});
  const developedNumbers=licenseNumbers.filter(n=>{const d=digits(n);return d.length===7&&d.startsWith('2');});
  const groups=[
    {route:'legacy',numbers:legacyNumbers},
    {route:'developed',numbers:developedNumbers}
  ].filter(x=>x.numbers.length);
  let centers;
  try{centers=await Promise.all(groups.map((g,i)=>createDedicatedCenterTab_(`lookup:${requestId}:${g.route}`,{active:i===0})));}
  catch(e){return {ok:false,error:'تعذر فتح تبويب البحث المستقل بالمركز: '+String(e?.message||e)};}
  platformLookupSessions.set(requestId,{platformTabId,centerTabIds:centers.map(x=>x.id),licenseNumbers,createdAt:Date.now(),childResults:new Map(),expectedChildren:groups.length});
  try{
    const launchChild=async(route,center,numbers)=>{
      const childRequestId=`${requestId}:${route}`;
      platformLookupSessions.set(childRequestId,{platformTabId,centerTabId:center.id,licenseNumbers:numbers,createdAt:Date.now(),parentRequestId:requestId,route});
      await chrome.scripting.executeScript({target:{tabId:center.id,allFrames:false},world:'ISOLATED',files:['target_lookup_relay.js']});
      await chrome.scripting.executeScript({target:{tabId:center.id,allFrames:false},world:'MAIN',files:['passive_inject.js']});
      const result=await chrome.scripting.executeScript({target:{tabId:center.id,allFrames:false},world:'MAIN',func:(opts)=>{if(typeof window.__RASID_TARGET_LICENSE_LOOKUP__!=='function')throw new Error('محرك البحث الموجّه غير محمل.');window.__RASID_TARGET_LICENSE_LOOKUP__(opts);return true;},args:[{requestId:childRequestId,licenseNumbers:numbers}]});
      if(!result?.[0]?.result)throw new Error(`تعذر تشغيل Worker ${route}.`);
      return childRequestId;
    };
    const groupLabels=groups.map(g=>g.route==='legacy'?'القديمة':'المطورة').join(' و');
    await platformLookupSend(requestId,{type:'target-lookup-progress',phase:'center-ready',message:`تم فتح ${groups.length===1?'تبويب':'تبويبين'} مستقل للبحث في ${groupLabels}.`});
    await Promise.all(groups.map((g,i)=>launchChild(g.route,centers[i],g.numbers)));
    return {ok:true,started:true,centerTabIds:centers.map(x=>x.id),total:licenseNumbers.length,workers:groups.length};
    /* legacy single-tab path retained below for compatibility but is unreachable */
    const center=centers[0];
    // If an older page-world lookup engine survived an extension Reload, reload only
    // the already-open center tab once so v0.24.13 can install cleanly. The user does
    // not need to start discovery or navigate anywhere manually.
    try{
      const v=await chrome.scripting.executeScript({target:{tabId:center.id,allFrames:false},world:'MAIN',func:()=>String(window.__RASID_PASSIVE_DISCOVERY_VERSION__||'')});
      const existing=String(v?.[0]?.result||'');
      if(existing && existing!=='0.24.46'){
        await platformLookupSend(requestId,{type:'target-lookup-progress',phase:'refreshing-center',message:'جاري تحديث ربط الجامع مع صفحة المركز…'});
        await chrome.tabs.reload(center.id);
        await new Promise((resolve,reject)=>{
          const timer=setTimeout(()=>{chrome.tabs.onUpdated.removeListener(listener);reject(new Error('تأخر تحميل صفحة المركز بعد تحديث الربط.'));},20000);
          const listener=(tabId,info)=>{if(tabId===center.id&&info.status==='complete'){clearTimeout(timer);chrome.tabs.onUpdated.removeListener(listener);resolve();}};
          chrome.tabs.onUpdated.addListener(listener);
        });
        await new Promise(r=>setTimeout(r,700));
      }
    }catch{}

    // Ensure the dedicated isolated-world relay exists even when the extension was Reloaded
    // while the center tab was already open. Content scripts are not retroactively injected
    // into such tabs after an extension reload, which previously caused Rasid to receive only
    // the initial "started" message and then wait forever.
    await chrome.scripting.executeScript({target:{tabId:center.id,allFrames:false},world:'ISOLATED',files:['target_lookup_relay.js']});
    await chrome.scripting.executeScript({target:{tabId:center.id,allFrames:false},world:'MAIN',files:['passive_inject.js']});

    // v0.24.17: feature (4) primes each required center source immediately before
    // querying it. This keeps role-specific authorization fresh and can recover from
    // HTTP 401/403 without asking the user to open owner/supervisory/legacy routes.
    await platformLookupSend(requestId,{type:'target-lookup-progress',phase:'center-ready',message:'صفحة المركز جاهزة. سيجهز الجامع صلاحية كل مسار تلقائيًا أثناء البحث.'});

    const results=await chrome.scripting.executeScript({
      target:{tabId:center.id,allFrames:false},world:'MAIN',
      func:(opts)=>{
        if(typeof window.__RASID_TARGET_LICENSE_LOOKUP__!=='function')throw new Error('محرك البحث الموجّه غير محمل. أعد تحميل صفحة المركز.');
        window.__RASID_TARGET_LICENSE_LOOKUP__(opts);
        return true;
      },args:[{requestId,licenseNumbers}]
    });
    if(!results?.[0]?.result)throw new Error('تعذر تشغيل البحث داخل صفحة المركز.');
    await platformLookupSend(requestId,{type:'target-lookup-progress',phase:'dispatched',message:`بدأ البحث عن ${licenseNumbers.length} رخصة في المركز.`});
    return {ok:true,started:true,centerTabId:center.id,total:licenseNumbers.length};
  }catch(e){
    const error=String(e?.message||e);
    await platformLookupSend(requestId,{type:'target-lookup-error',error});
    return {ok:false,error};
  }
}


// v0.24.19 — Smart background orchestration linked to Rasid.
const SMART_PIPELINE_KEY='rasidSmartPipelineState';
const SMART_PIPELINE_ALARM='rasid-smart-pipeline';
const smartPhases=['repair','collect','heal','sync','affiliated'];
async function smartGet_(){const d=await chrome.storage.local.get(SMART_PIPELINE_KEY);return d[SMART_PIPELINE_KEY]||null;}
async function smartSave_(patch){const prev=await smartGet_()||{};const next={...prev,...patch,updatedAt:Date.now()};await chrome.storage.local.set({[SMART_PIPELINE_KEY]:next});return next;}
function smartOps_(s){return s?.operations||{repair:{label:'جاهز',percent:0},collect:{label:'جاهز',percent:0},heal:{label:'جاهز',percent:0},affiliated:{label:'جاهز',percent:0}};}
function smartEta_(started,pct){const p=Math.max(1,Math.min(99,Number(pct||0)));const elapsed=Math.max(1000,Date.now()-Number(started||Date.now()));return Math.round(elapsed*(100-p)/p);}
async function smartSchedule_(ms=800){await chrome.alarms.create(SMART_PIPELINE_ALARM,{when:Date.now()+ms});}
async function ensureCenterForSmart_(){
  let center=await findCenterTab();
  if(!center){center=await chrome.tabs.create({url:'https://es.ripc.gov.sa/ripc-main/#/permits/main/Perimt-Requset-Managment',active:true});return {ok:false,waitingLogin:true,center};}
  await chrome.scripting.executeScript({target:{tabId:center.id,allFrames:false},world:'ISOLATED',files:['target_lookup_relay.js']}).catch(()=>{});
  await chrome.scripting.executeScript({target:{tabId:center.id,allFrames:false},world:'MAIN',files:['passive_inject.js']});
  return {ok:true,center};
}
async function smartLaunchDirect_(opts={}){
  let ready;
  if(Number.isInteger(Number(opts?.centerTabId))){
    const center=await waitDedicatedCenterReady_(Number(opts.centerTabId));ready={ok:true,center};
  }else ready=await ensureCenterForSmart_();
  if(!ready.ok)return {ok:false,waitingLogin:true,error:'تم فتح صفحة المركز. سجّل الدخول فقط، وسيكمل الجامع تلقائيًا عند الاستئناف.'};
  const now=Date.now(),databaseCount=await count();
  if(!opts?.platformCollectorJobId)await chrome.storage.local.set({rasidDirectApiState:{type:'starting',phase:'starting',startedAt:now,phaseStartedAt:now,lastHeartbeatAt:now,updatedAt:new Date(now).toISOString(),updatedAtMs:now,databaseCount,terminal:false}});
  const r=await chrome.scripting.executeScript({target:{tabId:ready.center.id,allFrames:false},world:'MAIN',args:[opts],func:(o)=>{
    if(typeof window.__RASID_DIRECT_COLLECT__!=='function')return {ok:false,error:'محرك الجلب غير جاهز'};
    if(window.__RASID_DIRECT_RUNNING__)return {ok:true,alreadyRunning:true};
    setTimeout(()=>window.__RASID_DIRECT_COLLECT__(o||{}),0);return {ok:true};
  }});
  return r?.[0]?.result||{ok:false,error:'تعذر بدء الجلب'};
}
async function smartStopDirect_(){const c=await findCenterTab();if(!c)return false;try{const r=await chrome.scripting.executeScript({target:{tabId:c.id},world:'MAIN',func:()=>window.__RASID_DIRECT_STOP__?.()||false});return !!r?.[0]?.result;}catch{return false;}}
async function smartReloadCenter_(){const c=await findCenterTab();if(!c)return false;try{await chrome.tabs.reload(c.id);await new Promise((resolve,reject)=>{const timer=setTimeout(()=>{chrome.tabs.onUpdated.removeListener(listener);reject(new Error('center reload timeout'));},25000);const listener=(tabId,info)=>{if(tabId===c.id&&info.status==='complete'){clearTimeout(timer);chrome.tabs.onUpdated.removeListener(listener);resolve();}};chrome.tabs.onUpdated.addListener(listener);});await new Promise(r=>setTimeout(r,900));await chrome.scripting.executeScript({target:{tabId:c.id,allFrames:false},world:'ISOLATED',files:['target_lookup_relay.js']});await chrome.scripting.executeScript({target:{tabId:c.id,allFrames:false},world:'MAIN',files:['passive_inject.js']});return true;}catch{return false;}}
async function smartStart_(mode='all'){
  const ops=smartOps_();
  const phase=mode==='all'?'repair':mode;
  const next=await smartSave_({status:'running',label:'يعمل بالخلفية',mode,phase,phaseStartedAt:Date.now(),startedAt:Date.now(),percent:0,etaMs:0,error:'',operations:ops,collectRetryCount:0,healRetryCount:0,collectResumeOptions:null});
  await smartSchedule_(50);return {ok:true,state:next,message:'بدأت العملية الذكية بالخلفية. لا تحتاج بدء استكشاف أو فحص اتصال أو مزامنة يدوية.'};
}
async function smartRunPhase_(){
  let s=await smartGet_();if(!s||s.status!=='running')return;
  const ops=smartOps_(s),phase=s.phase||'repair';
  try{
    if(phase==='repair'){
      ops.repair={label:'يعمل',percent:15,etaMs:8*60*1000,text:'فحص وإصلاح محاذاة الأعمدة…'};await smartSave_({operations:ops,label:'إصلاح البيانات'});
      const r=await repairSchemaChunked();if(!r?.ok)throw new Error(r?.error||'تعذر إصلاح الأعمدة');
      ops.repair={label:'مكتمل',percent:100,text:`اكتمل إصلاح الأعمدة.`};
      if(s.mode==='repair'){await smartSave_({status:'done',label:'مكتمل',percent:100,operations:ops});return;}
      await smartSave_({phase:'collect',phaseStartedAt:Date.now(),percent:20,operations:ops});await smartSchedule_(100);return;
    }
    if(phase==='collect'){
      const d=(await chrome.storage.local.get('rasidDirectApiState')).rasidDirectApiState||null;
      if(!s.phaseLaunched){
        ops.collect={label:'يبدأ',percent:2,text:'تجهيز صفحة المركز والجلسات تلقائيًا…'};await smartSave_({operations:ops,label:'جلب الرخص',phaseLaunched:true});
        const r=await smartLaunchDirect_(s.collectResumeOptions||{});if(!r?.ok){if(r?.waitingLogin){await smartSave_({status:'paused',label:'بانتظار تسجيل الدخول للمركز',phaseLaunched:false,operations:ops});return;}throw new Error(r?.error||'تعذر بدء الجلب');}
        await smartSchedule_(1500);return;
      }
      const st=(await chrome.storage.local.get('rasidDirectApiState')).rasidDirectApiState||d||{};
      const total=Number(st.total||st.grandUnique||0),done=Number(st.completed||st.grandCompleted||0),failed=Number(st.failed||0);const pct=total?Math.min(99,Math.round((done+failed)/total*100)):10;
      ops.collect={label:st.type==='done'?'مكتمل':'يعمل',percent:st.type==='done'?100:pct,etaMs:st.type==='done'?0:smartEta_(s.phaseStartedAt,pct),text:total?`${done+failed} / ${total} رخصة`:'جاري جلب الرخص والتفاصيل…'};
      if(st.type==='error')throw new Error(st.error||'تعثر الجلب');
      if(st.type!=='done'&&st.type!=='partial-complete'){await smartSave_({operations:ops,percent:20+Math.round(pct*.35)});await smartSchedule_(1800);return;}
      if(st.type==='partial-complete'){
        const retryCount=Number(s.collectRetryCount||0);
        const unresolved=Array.isArray(st.unresolvedSources)?st.unresolvedSources:[];
        if(unresolved.length && retryCount<8){
          const first=unresolved[0]||{};
          const resume={sourceId:first?.source?.id||'',completedPages:first?.completedPageIndexes||[],grandRaw:Number(st.grandRaw||0),grandUnique:Number(st.grandUnique||0),grandCompleted:Number(st.grandCompleted||st.completed||0),grandFailed:Number(st.grandFailed||st.failed||0)};
          ops.collect={label:'إعادة تلقائية',percent:Math.max(10,pct),etaMs:smartEta_(s.phaseStartedAt,Math.max(1,pct)),text:`إعادة تجهيز ${unresolved.length} مسار متعثر تلقائيًا — المحاولة ${retryCount+1} من 8`};
          if((retryCount+1)%2===0){ops.collect.text+=' — تحديث جلسة المركز آليًا';await smartReloadCenter_();}
          await smartSave_({phaseLaunched:false,collectRetryCount:retryCount+1,collectResumeOptions:resume,operations:ops,label:'تجديد صلاحيات المركز تلقائيًا'});
          await smartSchedule_(1200);return;
        }
        if(unresolved.length){throw new Error(`تعذر إكمال ${unresolved.length} مسار بعد 8 محاولات تلقائية وتجديد جلسة المركز. تأكد فقط أن جلسة المركز ما زالت مسجلة الدخول.`);}
        ops.collect={label:'مكتمل',percent:100,text:'اكتمل جلب جميع المسارات.'};
      }
      if(s.mode==='collect'){await smartSave_({status:'done',label:'مكتمل',percent:100,operations:ops,phaseLaunched:false,collectResumeOptions:null});return;}
      await smartSave_({phase:'heal',phaseStartedAt:Date.now(),phaseLaunched:false,percent:58,operations:ops,collectResumeOptions:null});await smartSchedule_(100);return;
    }
    if(phase==='heal'){
      if(!s.phaseLaunched){
        const plan=await buildAutoHealPlan();const n=Number(plan?.candidateCount||0);
        if(!n){ops.heal={label:'مكتمل',percent:100,text:'لا توجد بيانات ناقصة حرجة.'};if(s.mode==='heal'){await smartSave_({status:'done',label:'مكتمل',percent:100,operations:ops});return;}await smartSave_({phase:'sync',phaseLaunched:false,percent:74,operations:ops});await smartSchedule_(50);return;}
        ops.heal={label:'يعمل',percent:5,text:`استكمال ${n} رخصة ناقصة مع إعادة تحقق.`};await smartSave_({operations:ops,phaseLaunched:true,label:'استكمال النواقص'});
        const r=await smartLaunchDirect_({autoHealBySource:plan.bySource||{},autoHeal:true});if(!r?.ok)throw new Error(r?.error||'تعذر بدء استكمال النواقص');await smartSchedule_(1500);return;
      }
      const st=(await chrome.storage.local.get('rasidDirectApiState')).rasidDirectApiState||{};const total=Number(st.total||st.grandUnique||0),done=Number(st.completed||st.grandCompleted||0),failed=Number(st.failed||0),pct=total?Math.min(99,Math.round((done+failed)/total*100)):15;
      ops.heal={label:st.type==='done'?'مكتمل':'يعمل',percent:st.type==='done'?100:pct,etaMs:st.type==='done'?0:smartEta_(s.phaseStartedAt,pct),text:total?`${done+failed} / ${total} رخصة ناقصة`:'يجري استكمال الحقول الناقصة…'};
      if(st.type==='error')throw new Error(st.error||'تعثر استكمال النواقص');
      if(st.type!=='done'&&st.type!=='partial-complete'){await smartSave_({operations:ops});await smartSchedule_(1800);return;}
      if(st.type==='partial-complete'){
        const retryCount=Number(s.healRetryCount||0);
        if(retryCount<3){ops.heal={label:'إعادة تحقق',percent:Math.max(15,pct),text:`إعادة فحص النواقص تلقائيًا — المحاولة ${retryCount+1} من 3`};await smartSave_({phaseLaunched:false,healRetryCount:retryCount+1,operations:ops});await smartSchedule_(1600);return;}
      }
      if(s.mode==='heal'){await smartSave_({status:'done',label:'مكتمل',percent:100,operations:ops,phaseLaunched:false});return;}
      await smartSave_({phase:'sync',phaseLaunched:false,percent:76,operations:ops});await smartSchedule_(50);return;
    }
    if(phase==='sync'){
      await smartSave_({label:'تحديث قاعدة راصد والشيتات',percent:80});const r=await syncAllRoutedToGoogle();if(!r?.ok&&r?.failed)throw new Error(r.error||'تعثر التحديث');
      await smartSave_({phase:'affiliated',phaseLaunched:false,percent:86});await smartSchedule_(50);return;
    }
    if(phase==='affiliated'){
      if(!s.phaseLaunched){ops.affiliated={label:'يعمل',percent:2,text:'بدء فحص التبعية بالخلفية…'};await smartSave_({operations:ops,label:'فحص التبعية',phaseLaunched:true});const r=await startAffiliatedFilter_();if(!r?.ok)throw new Error(r?.error||'تعذر بدء التبعية');await smartSchedule_(1500);return;}
      const af=await getAffiliatedFilterState_()||{};const total=Number(af.totalRows||0),done=Number(af.scannedRows||0),pct=total?Math.min(100,Math.round(done/total*100)):5;
      ops.affiliated={label:af.status==='done'?'مكتمل':af.status==='error'?'تعثر':'يعمل',percent:af.status==='done'?100:pct,etaMs:af.status==='done'?0:smartEta_(s.phaseStartedAt,pct),text:total?`${done} / ${total} صف`:'فحص التبعية…'};
      if(af.status==='error')throw new Error(af.error||'تعثر فحص التبعية');
      if(af.status!=='done'){await smartSave_({operations:ops,percent:86+Math.round(pct*.14)});await smartSchedule_(2200);return;}
      await smartSave_({status:'done',label:'اكتمل الجلب والتحديث',percent:100,etaMs:0,operations:ops,phaseLaunched:false});return;
    }
  }catch(e){await smartSave_({status:'error',label:'تعثر',error:String(e?.message||e),phaseLaunched:false});}
}
async function smartPause_(){let s=await smartGet_()||{};await smartStopDirect_();const af=await getAffiliatedFilterState_();if(af?.status==='running')await saveAffiliatedFilterState_({...af,status:'paused',phase:'paused'});s=await smartSave_({status:'paused',label:'متوقف مؤقتًا',phaseLaunched:false});return {ok:true,state:s,message:'تم الإيقاف. يمكن الاستئناف لاحقًا.'};}
async function smartResume_(){let s=await smartGet_();if(!s)return smartStart_('all');const af=await getAffiliatedFilterState_();if(s.phase==='affiliated'&&af?.status==='paused'){await saveAffiliatedFilterState_({...af,status:'running',phase:'running'});await scheduleAffiliatedFilter_();}s=await smartSave_({status:'running',label:'يستأنف بالخلفية',phaseLaunched:false});await smartSchedule_(50);return {ok:true,state:s,message:'تم الاستئناف من المرحلة الحالية.'};}
async function smartStatus_(){const s=await smartGet_()||{status:'idle',label:'جاهز',percent:0,operations:smartOps_()};const ops=smartOps_(s);const current=s.phase==='repair'?ops.repair:s.phase==='collect'?ops.collect:s.phase==='heal'?ops.heal:s.phase==='affiliated'?ops.affiliated:null;if(current?.etaMs&&!s.etaMs)s.etaMs=current.etaMs;return {ok:true,state:s};}



async function rehydratePlatformBridges_(){
  const patterns=['https://sustaqua.com/*','https://*.sustaqua.com/*','https://rasid-platform-2026.web.app/*','https://rasid-platform-2026.firebaseapp.com/*','http://127.0.0.1:8765/*','http://localhost:8765/*'];
  let tabs=[];try{tabs=await chrome.tabs.query({url:patterns});}catch{return;}
  for(const t of tabs){if(!Number.isInteger(t?.id))continue;try{await chrome.scripting.executeScript({target:{tabId:t.id,allFrames:false},files:['platform_bridge.js']});}catch{}}
}
try{chrome.runtime.onStartup.addListener(()=>rehydratePlatformBridges_().catch(()=>{}));}catch{}
try{chrome.runtime.onInstalled.addListener(()=>setTimeout(()=>rehydratePlatformBridges_().catch(()=>{}),300));}catch{}
setTimeout(()=>rehydratePlatformBridges_().catch(()=>{}),500);

// This service worker has several feature-specific listeners.  Only claim a
// message when this listener actually owns its protocol; returning true for an
// unrelated message leaves an unanswered channel open and Chrome surfaces the
// misleading "listener indicated an asynchronous response" error.
const BACKGROUND_MESSAGE_TYPES=new Set([
  'AFFILIATED_FILTER_START','AFFILIATED_FILTER_STATUS','AUTO_SAVE_DETAILS','CDP_CLICK','CDP_KEY','CDP_WHEEL',
  'COLLECTOR_JOB_SYNC_GOOGLE','DB_ANALYSIS_SUMMARY','DB_AUTO_HEAL_PLAN','DB_AUTO_HEAL_SCAN','DB_CLEAR','DB_COMPARE',
  'DB_COUNT','DB_EXPORT','DB_EXPORT_CHUNK','DB_EXPORT_META','DB_GET_PROGRESS','DB_PLAN_PAGE','DB_SAVE_CURRENT_PROGRESS',
  'DB_SAVE_DETAILS','DB_SAVE_PROGRESS','DB_SAVE_ROWS','DIRECT_API_EVENT','DIRECT_API_RESET_RUN','DIRECT_API_STATUS',
  'DOWNLOAD_SNAPSHOT','DURABLE_WORKER_PROGRESS','EMERGENCY_COLLECTOR_START','EMERGENCY_COLLECTOR_STATUS',
  'FAST_API_TEST_LAST','FAST_API_TEST_RUN','FEATURE11_START','FEATURE11_LIST','FEATURE11_FETCH_ATTACHMENTS','FEATURE11_CLOSE_TAB','FEATURE11_LIVE_PROGRESS',
  'FULL_LICENSE_COLLECTOR_START','FULL_LICENSE_COLLECTOR_STATUS',
  'GET_CONTEXT_TAB_ID','GS_API_COMPAT','GS_REPAIR_CHUNK','GS_REPAIR_DUPLICATES','GS_REPAIR_DUPLICATES_ONE',
  'GS_REPAIR_SAVE_STATE','GS_REPAIR_SCHEMA','GS_REPAIR_STATUS','GS_SYNC_ALL','GS_SYNC_PAGE','GS_SYNC_STATUS','GS_TEST',
  'NETWORK_DISCOVERY_EXPORT','NETWORK_DISCOVERY_START','NETWORK_DISCOVERY_STATUS','NETWORK_DISCOVERY_STOP',
  'PAGE_STATE_COLLECT','PASSIVE_DISCOVERY_CAPTURE','PASSIVE_DISCOVERY_EXPORT','PASSIVE_DISCOVERY_START',
  'PASSIVE_DISCOVERY_STATUS','PASSIVE_DISCOVERY_STOP','PLATFORM_BULK_COLLECTOR_READ_STAGE','PLATFORM_BULK_COLLECTOR_START',
  'PLATFORM_BULK_COLLECTOR_STATUS','PLATFORM_CENTER_LOOKUP_CANCEL','PLATFORM_CENTER_LOOKUP_START',
  'PLATFORM_PROCESSING_SUPERVISOR_START','PLATFORM_PROCESSING_SUPERVISOR_STATUS','RESUME_ALL_ANALYSIS_STATE',
  'SMART_AFFILIATED_START','SMART_COLLECT_START','SMART_HEAL_START','SMART_PIPELINE_PAUSE','SMART_PIPELINE_RESUME',
  'SMART_PIPELINE_START','SMART_PIPELINE_STATUS','SMART_REPAIR_START','START_100_WORKER_ORCH','START_AUTO_SHARD_ORCH',
  'STATUS_100_WORKER_ORCH','STATUS_AUTO_SHARD_ORCH','STOP_100_WORKER_ORCH','STOP_ALL_ANALYSIS','STOP_AUTO_SHARD_ORCH',
  'WAIT_NEW_DOWNLOAD','WORKER_FINISH_TASK','WORKER_PLAN_AND_CLAIM','WORKER_SAVE_DETAILS_LOCAL'
]);

// v0.26.76: a restored job whose heartbeat expired and whose tabs/workers are gone
// must not stay "running" forever. State machine lives in job_liveness.js.
async function applyJobLiveness_(state){
  try{
    const L=self.RasidJobLiveness;
    if(!L||!state)return state;
    const tabAlive=async id=>{const n=Number(id||0);if(!n)return null;try{await chrome.tabs.get(n);return true;}catch{return false;}};
    const verdict=L.classify(state,{now:Date.now(),platformTabAlive:await tabAlive(state.platformTabId),centerTabAlive:await tabAlive(state.centerTabId)});
    if(verdict.changed&&verdict.status==='stale'){
      state.livenessPreviousStatus=String(state.status||'');
      state.status='stale';
      state.staleAt=Date.now();
    }
    state.liveness={status:verdict.status,reasons:verdict.reasons,recoverable:verdict.recoverable,ageMs:verdict.ageMs};
  }catch{}
  return state;
}
function selectFeature5StatusJob_(sessions,requested=''){
  const terminal=new Set(['completed','done','failed','stopped','stale']);
  const entries=[...sessions.entries()].filter(([,x])=>x?.fullCollection&&x?.feature5);
  const progress=parentId=>{
    const childProgress=[...sessions.values()].filter(child=>String(child?.parentFullJobId||'')===String(parentId)).reduce((sum,child)=>sum+Math.max(Number(child?.processedRecords||0),Number(child?.processedUniqueIds?.length||0)),0);
    const parent=sessions.get(String(parentId)),groupProgress=Object.values(parent?.fullGroups||{}).reduce((sum,group)=>sum+Math.max(0,Number(group?.completed||group?.processedRecords||0)),0);
    return Math.max(childProgress,groupProgress);
  };
  const active=entries.filter(([,x])=>!terminal.has(String(x?.status||''))&&String(x?.phase||'')!=='superseded-by-new-run').sort((a,b)=>progress(b[0])-progress(a[0])||Number(b[1]?.createdAt||0)-Number(a[1]?.createdAt||0));
  // An old page may keep polling with its previous jobId. While a canonical
  // active Feature 5 run exists, never let that stale request pin the UI to an
  // older/superseded session.
  if(active.length)return active[0];
  const requestedState=requested?sessions.get(String(requested)):null;
  if(requestedState?.fullCollection&&requestedState?.feature5)return [String(requested),requestedState];
  return entries.sort((a,b)=>Number(b[1]?.createdAt||0)-Number(a[1]?.createdAt||0))[0];
}

chrome.runtime.onMessage.addListener((msg,sender,sendResponse)=>{
  if(!msg||!BACKGROUND_MESSAGE_TYPES.has(String(msg.type||'')))return false;
  (async()=>{try{
  if(msg.type==='SMART_PIPELINE_START'){sendResponse(await smartStart_('all'));}
  else if(msg.type==='FULL_LICENSE_COLLECTOR_START'){sendResponse(await startFullLicenseCollector_(sender,msg));}
  else if(msg.type==='FULL_LICENSE_COLLECTOR_STATUS'){const requested=String(msg.jobId||''),hasRequested=Boolean(requested&&platformCollectorSessions.has(requested)),hasFeature5=[...platformCollectorSessions.values()].some(x=>x?.fullCollection&&x?.feature5);if(!hasRequested&&!hasFeature5)await restoreProcessingState_();const selected=selectFeature5StatusJob_(platformCollectorSessions,requested),state=selected?.[1]||null;if(state)await applyJobLiveness_(state);if(state)await reconcileFeature5ParentFromCheckpoint_(String(selected?.[0]||requested||''),state);sendResponse({ok:true,jobId:String(selected?.[0]||requested||''),state});}
  else if(msg.type==='FEATURE11_START'){sendResponse(await startFeature11Update_(sender));}
  else if(msg.type==='FEATURE11_LIST'){sendResponse(await listFeature11Section_(msg.section));}
  else if(msg.type==='FEATURE11_FETCH_ATTACHMENTS'){sendResponse(await fetchFeature11AttachmentsBatch_(msg.items));}
  else if(msg.type==='FEATURE11_CLOSE_TAB'){sendResponse(await closeFeature11Tab_());}
  else if(msg.type==='FEATURE11_LIVE_PROGRESS'){
    if(Number.isInteger(feature11PlatformTabId))try{await chrome.tabs.sendMessage(feature11PlatformTabId,{type:'PLATFORM_FEATURE11_PROGRESS',event:msg.event});}catch{}
    sendResponse({ok:true});
  }
  else if(msg.type==='EMERGENCY_COLLECTOR_START'){sendResponse(await startEmergencyCollector_());}
  else if(msg.type==='EMERGENCY_COLLECTOR_STATUS'){const requested=String(msg.jobId||''),hasRequested=Boolean(requested&&platformCollectorSessions.has(requested)),hasEmergency=[...platformCollectorSessions.values()].some(x=>x?.emergencyCollection);if(!hasRequested&&!hasEmergency)await restoreProcessingState_();const jobs=[...platformCollectorSessions.values()].filter(x=>x.emergencyCollection).sort((a,b)=>Number(b.createdAt||0)-Number(a.createdAt||0)),state=(requested&&platformCollectorSessions.get(requested)?.emergencyCollection?platformCollectorSessions.get(requested):jobs[0])||null;sendResponse({ok:true,jobId:String(state?.jobId||state?.id||requested||''),state});}
  else if(msg.type==='COLLECTOR_JOB_SYNC_GOOGLE'){sendResponse(await syncLatestCollectorJob_(msg.kind));}
  else if(msg.type==='SMART_PIPELINE_PAUSE'){sendResponse(await smartPause_());}
  else if(msg.type==='SMART_PIPELINE_RESUME'){sendResponse(await smartResume_());}
  else if(msg.type==='SMART_PIPELINE_STATUS'){sendResponse(await smartStatus_());}
  else if(msg.type==='SMART_COLLECT_START'){sendResponse(await smartStart_('collect'));}
  else if(msg.type==='SMART_REPAIR_START'){sendResponse(await smartStart_('repair'));}
  else if(msg.type==='SMART_HEAL_START'){sendResponse(await smartStart_('heal'));}
  else if(msg.type==='SMART_AFFILIATED_START'){sendResponse(await smartStart_('affiliated'));}
  else if(msg.type==='PLATFORM_CENTER_LOOKUP_START'){
    sendResponse(await startPlatformCenterLookup(msg,sender));
  }
  else if(msg.type==='PLATFORM_CENTER_LOOKUP_CANCEL'){
    const requestId=String(msg.requestId||'');
    const session=platformLookupSessions.get(requestId);
    let stopped=false;
    const cancelTargets=session?.centerTabIds||[session?.centerTabId].filter(Number.isInteger);
    for(const tabId of cancelTargets){
      try{
        const r=await chrome.scripting.executeScript({
          target:{tabId,allFrames:false},world:'MAIN',
          func:(ids)=>{let any=false;for(const id of ids)if(typeof window.__RASID_CANCEL_TARGET_LICENSE_LOOKUP__==='function')any=window.__RASID_CANCEL_TARGET_LICENSE_LOOKUP__(id)||any;return any;},
          args:[[requestId,`${requestId}:legacy`,`${requestId}:developed`]]
        });
        stopped=!!r?.[0]?.result||stopped;
      }catch{}
    }
    // Cancellation is scoped to this Rasid requestId only. No global collector
    // state, background jobs, discovery, or other platform lookup is stopped.
    await platformLookupSend(requestId,{type:'target-lookup-progress',phase:'cancelled',cancelled:true,message:'تم إلغاء طلب البحث الحالي فقط.'});
    platformLookupSessions.delete(requestId);
    sendResponse({ok:true,stopped,requestId});
  }
  else 
  if(msg.type==='DURABLE_WORKER_PROGRESS'){
    sendResponse(await durableWorkerProgress(msg,sender));
  }
  else if(msg.type==='PLATFORM_BULK_COLLECTOR_START'){
    sendResponse(await startPlatformBulkCollector(msg,sender));
  }
  else if(msg.type==='PLATFORM_BULK_COLLECTOR_READ_STAGE'){
    sendResponse(await readPlatformCollectorStage(msg.jobId,msg.stage,msg.offset,msg.limit));
  }
  else if(msg.type==='PLATFORM_BULK_COLLECTOR_STATUS'){
    const id=String(msg.jobId||''),session=platformCollectorSessions.get(id)||null;
    sendResponse({ok:true,state:session,jobId:id,multiJob:true});
  }
  else if(msg.type==='PLATFORM_PROCESSING_SUPERVISOR_START'){
    sendResponse(await startProcessingSupervisor_(msg,sender));
  }
  else if(msg.type==='PLATFORM_PROCESSING_SUPERVISOR_STATUS'){
    sendResponse(await processingSupervisorStatus_(msg.jobId));
  }
  else if(msg.type==='DIRECT_API_EVENT'){
    const ev=msg.event||{};
    if(ev.targetLookupRequestId){
      await platformLookupSend(ev.targetLookupRequestId,ev);
      sendResponse({ok:true,targetLookup:true});
      return;
    }
    if(ev.platformCollectorJobId){
      const platformResult=await platformCollectorSend(ev.platformCollectorJobId,ev);
      if(ev.type==='source-request-heartbeat'){
        sendResponse({ok:true,heartbeat:true});
        return;
      }
      if(ev.type==='source-checkpoint'){
        sendResponse(platformResult?.ok===false?platformResult:{ok:true,checkpoint:true,page:Number(ev.lastSuccessfulPage??ev.completedPages?.[0]),processedRecords:Number(platformResult?.processedRecords||0),remaining:Number(platformResult?.remaining||0)});
        return;
      }
      if(['worker-snapshot','worker-progress','worker-source-done','error'].includes(String(ev.type||'')))await updateProcessingWorker_(ev.platformCollectorJobId,ev);
    }
    const nums=[];
    let state=(await chrome.storage.local.get('rasidDirectApiState')).rasidDirectApiState||null;
    if(ev.type==='rows'){
      await putRows(ev.rows||[],ev.section||'طلبات إدارة التراخيص');
      nums.push(...(ev.rows||[]).map(x=>x.licenseNumber).filter(Boolean));
      await saveDirectCheckpoint(state,{type:'rows'});
    } else if(ev.type==='details'){
      for(const x of (ev.items||[])){
        await saveDetails(x.details||{},{source:'direct-api'},x.licenseNumber||'');
        if(x.licenseNumber)nums.push(x.licenseNumber);
      }
      await saveDirectCheckpoint(state,{type:'details'});
    }
    if(nums.length)queueDirectAutoSync(nums);
    if(['progress','done','partial-complete','stopped','error'].includes(ev.type)){
      state=normalizeDirectState(ev,state);
      const checkpoint=await saveDirectCheckpoint(state,ev);
      state={...state,databaseCount:checkpoint.databaseCount};
      const patch={rasidDirectApiState:state};
      const isIssue=ev.type==='error'||ev.type==='partial-complete'||ev.phase==='source-auth-required'||ev.phase==='source-auth-partial';
      if(isIssue){
        patch.rasidLastAnalysisIssue={type:ev.type||'progress',phase:ev.phase||'error',source:ev.source||null,error:ev.error||ev.message||'تعثر أثناء التحليل',httpStatus:ev.httpStatus||null,failedPage:ev.failedPage??null,authorizationContext:ev.authorizationContext||'',databaseCount:checkpoint.databaseCount,checkpoint,at:new Date().toISOString(),atMs:Date.now()};
      }else if(ev.type==='done') patch.rasidLastAnalysisIssue=null;
      if(!ev.platformCollectorJobId)await chrome.storage.local.set(patch);
      if(['done','stopped'].includes(ev.type))setTimeout(()=>flushDirectAutoSyncQueue().catch(()=>{}),50);
      if(ev.platformCollectorJobId && ['done','partial-complete','error','stopped'].includes(ev.type)){
        const sess=platformCollectorSessions.get(String(ev.platformCollectorJobId||''));
        if(sess)sess.status=ev.type;
        if(sess?.centerTabId&&!sess?.parentProcessingJobId) setTimeout(()=>chrome.tabs.remove(sess.centerTabId).catch(()=>{}),1500);
      }
    }
    sendResponse({ok:true,count:await count()});
  }
  else if(msg.type==='DIRECT_API_STATUS'){
    const d=await chrome.storage.local.get(['rasidDirectApiState','rasidLastAnalysisIssue',DIRECT_CHECKPOINT_KEY]);
    const databaseCount=await count();
    sendResponse({ok:true,state:d.rasidDirectApiState||null,lastIssue:d.rasidLastAnalysisIssue||null,checkpoint:d[DIRECT_CHECKPOINT_KEY]||null,databaseCount});
  }
  else if(msg.type==='GET_CONTEXT_TAB_ID'){
    sendResponse(await getCurrentLicensingTabContext());
  }
  else if(msg.type==='WORKER_PLAN_AND_CLAIM'){
    sendResponse(await planAndClaimWorkerRows(msg,sender));
  }
  else if(msg.type==='WORKER_SAVE_DETAILS_LOCAL'){
    sendResponse(await saveWorkerDetailsLocal(msg));
  }
  else if(msg.type==='WORKER_FINISH_TASK'){
    sendResponse(await finishWorkerTask(msg));
  }
  else if(msg.type==='START_AUTO_SHARD_ORCH'){
    sendResponse(await startAutoShardOrchestrator(msg,sender));
  }
  else if(msg.type==='STOP_AUTO_SHARD_ORCH'){
    sendResponse(await stopAutoShardOrchestrator());
  }
  else if(msg.type==='STATUS_AUTO_SHARD_ORCH'){
    sendResponse(await autoShardStatus());
  }
  else 
  if(msg.type==='START_100_WORKER_ORCH'){
    sendResponse(await start100WorkerOrchestrator({
      totalPages:msg.totalPages,
      concurrency:msg.concurrency
    }));
  }
  else if(msg.type==='STOP_100_WORKER_ORCH'){
    sendResponse(await stop100WorkerOrchestrator());
  }
  else if(msg.type==='STATUS_100_WORKER_ORCH'){
    sendResponse(await workerOrchestratorStatus());
  }
  else 
  if(msg.type==='PAGE_STATE_COLLECT'){
    sendResponse(await runPageStateCollector(Number(msg.tabId||sender?.tab?.id)));
  }
  else 
  if(msg.type==='DOWNLOAD_SNAPSHOT'){
    const items=await snapshotDownloads();
    sendResponse({ok:true,items});
  }
  else if(msg.type==='WAIT_NEW_DOWNLOAD'){
    sendResponse(await waitForNewDownload(msg.beforeIds||[],Number(msg.waitMs||20000)));
  }
  else 
  if(msg.type==='FAST_API_TEST_RUN'){
    sendResponse(await runFastApiTest(Number(msg.tabId||sender?.tab?.id)));
  }
  else if(msg.type==='FAST_API_TEST_LAST'){
    sendResponse(await getFastApiTestLastResult());
  }
  else 
  if(msg.type==='PASSIVE_DISCOVERY_START'){
    sendResponse(await startPassiveDiscovery(Number(msg.tabId||sender?.tab?.id)));
  }
  else if(msg.type==='PASSIVE_DISCOVERY_STOP'){
    sendResponse(await stopPassiveDiscovery(Number(msg.tabId||sender?.tab?.id)));
  }
  else if(msg.type==='PASSIVE_DISCOVERY_STATUS'){
    const tabId=Number(msg.tabId||sender?.tab?.id);
    const saved=await chrome.storage.local.get(['rasidPassiveDiscovery','rasidPassiveDiscoveryLive']);
    const restored=passiveSession(tabId);
    if(saved?.rasidPassiveDiscovery?.active && Number(saved.rasidPassiveDiscovery.tabId)===tabId){
      restored.active=true;
    }
    const live=saved?.rasidPassiveDiscoveryLive;
    if(Number(live?.tabId)===tabId && Array.isArray(live?.captures) && live.captures.length>restored.captures.length){
      restored.captures=live.captures.slice(-5000);
      restored.startedAt=restored.startedAt||live.startedAt||null;
    }
    const rep=passiveReport(tabId);
    sendResponse({
      ok:true,
      active:rep.active,
      startedAt:rep.startedAt,
      totalCaptures:rep.totalCaptures,
      listCandidates:rep.candidates.list.length,
      detailCandidates:rep.candidates.detail.length,
      streetCandidates:rep.candidates.streets.length,
      banCandidates:rep.candidates.ban.length,
      top:{
        list:rep.candidates.list[0]||null,
        detail:rep.candidates.detail[0]||null,
        streets:rep.candidates.streets[0]||null,
        ban:rep.candidates.ban[0]||null
      },
      sources:rep.sources||[],
      sourceCount:(rep.sources||[]).length,
      errors:rep.errors
    });
  }
  else if(msg.type==='PASSIVE_DISCOVERY_EXPORT'){
    sendResponse(await exportPassiveReport(Number(msg.tabId||sender?.tab?.id)));
  }
  else if(msg.type==='PASSIVE_DISCOVERY_CAPTURE'){
    const tabId=Number(sender?.tab?.id);
    const ses=passiveSession(tabId);
    // MV3 may suspend the worker between Start and the next page request.
    // Rehydrate the active flag from durable storage before accepting a capture.
    if(!ses.active){
      const saved=await chrome.storage.local.get('rasidPassiveDiscovery');
      const persisted=saved?.rasidPassiveDiscovery;
      if(persisted?.active && Number(persisted.tabId)===tabId){
        ses.active=true;
        ses.startedAt=persisted.startedAt||new Date().toISOString();
      }
    }
    if(ses.active && msg.capture){
      ses.captures.push(msg.capture);
      if(ses.captures.length>5000)ses.captures.splice(0,ses.captures.length-5000);
      await chrome.storage.local.set({
        rasidPassiveDiscoveryLive:{
          tabId,
          startedAt:ses.startedAt,
          captures:ses.captures.slice(-5000)
        }
      });
    }
    sendResponse({ok:true});
  }
  else 
  if(msg.type==='NETWORK_DISCOVERY_START'){
    const tabId=Number(msg.tabId||sender?.tab?.id);
    sendResponse(await startNetworkDiscovery(tabId));
  }
  else if(msg.type==='NETWORK_DISCOVERY_STOP'){
    const tabId=Number(msg.tabId||sender?.tab?.id);
    sendResponse(await stopNetworkDiscovery(tabId));
  }
  else if(msg.type==='NETWORK_DISCOVERY_STATUS'){
    const tabId=Number(msg.tabId||sender?.tab?.id);
    sendResponse(await getNetworkDiscoveryStatus(tabId));
  }
  else if(msg.type==='NETWORK_DISCOVERY_EXPORT'){
    const tabId=Number(msg.tabId||sender?.tab?.id);
    sendResponse(await exportNetworkDiscoveryReport(tabId));
  }
  else 
  if(msg.type==='DB_COUNT')sendResponse({ok:true,count:await count()});
  else if(msg.type==='DB_PLAN_PAGE'){
    const plan=await planPageRows(msg.rows||[]);
    const changed=(plan.statusUpdated||[]).map(x=>x.licenseNumber);
    if(changed.length){
      for(const n of changed){
        try{await syncLicenseRouted(n);}catch{}
      }
    }
    sendResponse({ok:true,...plan});
  }
  else if(msg.type==='DB_COMPARE'){const all=await allLicenses();const set=new Set(all.map(x=>String(x.licenseNumber)));const incoming=(msg.rows||[]).map(x=>String(x.licenseNumber)).filter(Boolean);sendResponse({ok:true,newCount:incoming.filter(x=>!set.has(x)).length,total:all.length});}
  else if(msg.type==='DB_SAVE_ROWS'){
    await putRows(msg.rows||[],msg.section);
    const nums=(msg.rows||[]).map(x=>x.licenseNumber).filter(Boolean);
    for(const n of nums){
      try{await syncLicenseRouted(n);}catch{}
    }
    sendResponse({ok:true,count:await count()});
  }
  else if(msg.type==='DB_SAVE_DETAILS'){
    const hint=String(msg.licenseNumberHint||msg.details?.['رقم الرخصة']||'').trim();
    await saveDetails(msg.details||{},msg.page||{},hint);
    if(hint){
      try{await syncLicenseRouted(hint);}catch{}
    }
    sendResponse({ok:true});
  }

  else if(msg.type==='GS_API_COMPAT'){
    try{
      const r=await googleSheetPost({action:'healthCheck'},{timeoutMs:15000});
      const caps=Array.isArray(r.capabilities)?r.capabilities:[];
      sendResponse({
        ok:true,
        apiVersion:r.apiVersion||'',
        capabilities:caps,
        repairChunk: caps.includes('repairKnownSchemaShiftChunk'),
        repairDuplicatesOne: caps.includes('repairSheetDuplicates')
      });
    }catch(e){
      sendResponse({ok:false,error:String(e?.message||e)});
    }
  }
  else if(msg.type==='GS_REPAIR_CHUNK'){
    try{
      const r=await googleSheetPost({
        action:'repairKnownSchemaShiftChunk',
        sheetName:String(msg.sheetName||''),
        startRow:Number(msg.startRow||2),
        chunkSize:Number(msg.chunkSize||250)
      },{timeoutMs:18000});
      sendResponse(r);
    }catch(e){sendResponse({ok:false,error:String(e?.message||e)});}
  }
  else if(msg.type==='GS_REPAIR_SAVE_STATE'){
    sendResponse({ok:true,state:await saveGoogleRepairState(msg.state||{})});
  }
  else if(msg.type==='GS_REPAIR_DUPLICATES_ONE'){
    try{
      const r=await googleSheetPost({
        action:'repairSheetDuplicates',
        sheetName:String(msg.sheetName||'')
      },{timeoutMs:180000});
      sendResponse(r);
    }catch(e){sendResponse({ok:false,error:String(e?.message||e)});}
  }
  else if(msg.type==='DB_AUTO_HEAL_SCAN'){
    try{sendResponse({ok:true,...await buildAutoHealPlan()});}
    catch(e){sendResponse({ok:false,error:String(e?.message||e)});}
  }
  else if(msg.type==='DB_AUTO_HEAL_PLAN'){
    const d=await chrome.storage.local.get(AUTO_HEAL_PLAN_KEY);
    sendResponse({ok:true,plan:d[AUTO_HEAL_PLAN_KEY]||null});
  }
  else if(msg.type==='GS_REPAIR_SCHEMA'){
    try{
      const r=await repairSchemaChunked();
      sendResponse(r);
    }catch(e){
      await saveGoogleRepairState({type:'schema',status:'error',error:String(e?.message||e)});
      sendResponse({ok:false,error:String(e?.message||e)});
    }
  }
  else if(msg.type==='GS_REPAIR_STATUS'){
    const d=await chrome.storage.local.get(GOOGLE_REPAIR_STATE_KEY);
    sendResponse({ok:true,state:d[GOOGLE_REPAIR_STATE_KEY]||null});
  }
  else if(msg.type==='GS_REPAIR_DUPLICATES'){
    try{
      const r=await googleSheetPost({action:'repairAllSheets'});
      sendResponse(r);
    }catch(e){
      sendResponse({ok:false,error:String(e?.message||e)});
    }
  }
  else if(msg.type==='GS_TEST'){
    try{
      // Read-only test: do NOT call ensureSheets/sheet_ because sheet_ may migrate
      // tens of thousands of rows when schema changed.
      const r=await googleSheetPost({action:'healthCheck'},{timeoutMs:15000});
      sendResponse({
        ok:!!r.ok,
        apiVersion:r.apiVersion||'',
        capabilities:Array.isArray(r.capabilities)?r.capabilities:[],
        results:r.results||[],
        spreadsheetTitle:r.spreadsheetTitle||'',
        elapsedMs:r.elapsedMs||0
      });
    }catch(e){
      sendResponse({ok:false,error:String(e?.message||e),results:[]});
    }
  }
  else if(msg.type==='GS_SYNC_STATUS'){
    const d=await chrome.storage.local.get(GOOGLE_SYNC_STATE_KEY);
    sendResponse({ok:true,state:d[GOOGLE_SYNC_STATE_KEY]||null});
  }
  else if(msg.type==='GS_SYNC_ALL'){
    sendResponse(await syncAllRoutedToGoogle());
  }
  else if(msg.type==='GS_SYNC_PAGE'){
    sendResponse(await syncPageToGoogle(msg.licenseNumbers||[],msg.sectionType||'owner'));
  }
  else if(msg.type==='DB_ANALYSIS_SUMMARY'){
    sendResponse({ok:true,...await databaseSummary(),sheetName:GOOGLE_SHEET_TARGET});
  }
  else if(msg.type==='DB_SAVE_PROGRESS'){
    await saveProgressRecord(msg.job||null);
    sendResponse({ok:true});
  }
  else if(msg.type==='DB_GET_PROGRESS'){
    sendResponse({ok:true,record:await getProgressRecord()});
  }
  else if(msg.type==='DB_SAVE_CURRENT_PROGRESS'){
    sendResponse(await saveCurrentProgressNow());
  }
  else if(msg.type==='STOP_ALL_ANALYSIS'){
    sendResponse(await stopAllAnalysis());
  }
  else if(msg.type==='RESUME_ALL_ANALYSIS_STATE'){
    sendResponse(await resumeAllAnalysisState());
  }
  else if(msg.type==='GET_CONTEXT_TAB_ID'){
    sendResponse({
      ok:true,
      tabId:sender?.tab?.id ?? null,
      url:sender?.tab?.url || ''
    });
  }

  else if(msg.type==='CDP_CLICK'){
    const tabId=sender?.tab?.id || msg.tabId;
    if(!tabId) throw new Error('لا يوجد tabId للنقرة الحقيقية');
    const target={tabId};
    let attached=false;
    try{
      await chrome.debugger.attach(target,'1.3');
      attached=true;
    }catch(e){
      // قد يكون debugger متصلاً من نداء سابق؛ نجرب الإرسال مباشرة.
      if(!String(e?.message||'').toLowerCase().includes('already attached')) throw e;
    }
    try{
      const x=Number(msg.x), y=Number(msg.y);
      await chrome.debugger.sendCommand(target,'Input.dispatchMouseEvent',{type:'mouseMoved',x,y,button:'none'});
      await chrome.debugger.sendCommand(target,'Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',clickCount:1});
      await chrome.debugger.sendCommand(target,'Input.dispatchMouseEvent',{type:'mouseReleased',x,y,button:'left',clickCount:1});
      sendResponse({ok:true,x,y});
    }finally{
      if(attached){
        try{await chrome.debugger.detach(target);}catch{}
      }
    }
  }
  else if(msg.type==='CDP_WHEEL'){
    const tabId=sender?.tab?.id || msg.tabId;
    if(!tabId) throw new Error('لا يوجد tabId');
    const target={tabId};
    let attached=false;
    try{
      await chrome.debugger.attach(target,'1.3');
      attached=true;
    }catch(e){
      if(!String(e?.message||'').toLowerCase().includes('already attached')) throw e;
    }
    try{
      const x=Number(msg.x||0), y=Number(msg.y||0);
      const deltaY=Number(msg.deltaY||120);
      const deltaX=Number(msg.deltaX||0);
      await chrome.debugger.sendCommand(target,'Input.dispatchMouseEvent',{
        type:'mouseWheel',x,y,deltaX,deltaY
      });
      sendResponse({ok:true,x,y,deltaX,deltaY});
    }finally{
      if(attached){
        try{await chrome.debugger.detach(target);}catch{}
      }
    }
  }
  else if(msg.type==='CDP_KEY'){
    const tabId=sender?.tab?.id || msg.tabId;
    if(!tabId) throw new Error('لا يوجد tabId');
    const target={tabId};
    let attached=false;
    try{
      await chrome.debugger.attach(target,'1.3');
      attached=true;
    }catch(e){
      if(!String(e?.message||'').toLowerCase().includes('already attached')) throw e;
    }
    try{
      const key=msg.key||'Escape';
      const code=msg.code||'Escape';
      const vk=Number(msg.windowsVirtualKeyCode||27);
      await chrome.debugger.sendCommand(target,'Input.dispatchKeyEvent',{
        type:'keyDown',key,code,windowsVirtualKeyCode:vk,nativeVirtualKeyCode:vk
      });
      await chrome.debugger.sendCommand(target,'Input.dispatchKeyEvent',{
        type:'keyUp',key,code,windowsVirtualKeyCode:vk,nativeVirtualKeyCode:vk
      });
      sendResponse({ok:true});
    }finally{
      if(attached){
        try{await chrome.debugger.detach(target);}catch{}
      }
    }
  }

  else if(msg.type==='AUTO_SAVE_DETAILS'){
    const incoming=msg.details||{};
    const score=incoming?._coverage?.found||0;
    const old=(await chrome.storage.local.get(['rasidAutoResult'])).rasidAutoResult;
    const oldScore=old?.details?._coverage?.found||0;
    if(!old || score>=oldScore){
      await saveDetails(incoming,msg.page||{},msg.licenseNumberHint);
      const result={
        ok:true,
        licenseNumber:String(msg.licenseNumberHint||incoming['رقم الرخصة']||''),
        details:incoming,
        page:msg.page||{},
        score,
        savedAt:new Date().toISOString()
      };
      await chrome.storage.local.set({
        rasidAutoResult:result,
        rasidAutoJob:{...(await chrome.storage.local.get('rasidAutoJob')).rasidAutoJob,status:'done'}
      });
    }
    sendResponse({ok:true});
  }
    else if(msg.type==='DIRECT_API_RESET_RUN'){
      const now=Date.now();
      const old=(await chrome.storage.local.get('rasidDirectApiState')).rasidDirectApiState||null;
      if(old)await saveDirectCheckpoint(old,{type:'pre-new-run'});
      const databaseCount=await count();
      await chrome.storage.local.set({rasidDirectApiState:{type:'starting',phase:'starting',startedAt:now,phaseStartedAt:now,lastHeartbeatAt:now,updatedAt:new Date(now).toISOString(),updatedAtMs:now,databaseCount,terminal:false}});
      sendResponse({ok:true,databaseCount});
    }

    else if(msg.type==='AFFILIATED_FILTER_START'){
      sendResponse(await startAffiliatedFilter_());
    }
    else if(msg.type==='AFFILIATED_FILTER_STATUS'){
      sendResponse({ok:true,state:await getAffiliatedFilterState_()});
    }
    else if(msg.type==='DB_EXPORT_META'){
      sendResponse({ok:true,total:await count(),chunkSize:2000});
    }
    else if(msg.type==='DB_EXPORT_CHUNK'){
      const r=await exportLicenseChunk(Number(msg.offset||0),Number(msg.limit||2000));
      sendResponse({ok:true,...r});
    }
    else if(msg.type==='DB_EXPORT'){
      // Legacy compatibility. New UI uses DB_EXPORT_META + DB_EXPORT_CHUNK.
      sendResponse({ok:false,error:'استخدم التصدير المجزأ الجديد.'});
    }
  else if(msg.type==='DB_CLEAR'){await clearDB();sendResponse({ok:true});}
}catch(e){sendResponse({ok:false,error:String(e?.message||e)});}})();return true;});

// حافظ على استمرار تجربة الصفحات داخل تبويب منصة التراخيص الأصلي حتى لو انتقل المستخدم إلى تبويب آخر.
// الحدث يعمل عند تغيير التبويب النشط، لكنه يرسل الاستئناف إلى boundTabId وليس التبويب الجديد.
chrome.tabs.onRemoved.addListener(tabId=>{
  for(const [childJobId,session] of platformCollectorSessions){
    if(session?.centerTabId!==tabId||!session?.parentProcessingJobId)continue;
    if(['done','stopped','partial-complete'].includes(String(session.status||'')))continue;
    setTimeout(()=>{
      const latest=platformCollectorSessions.get(childJobId);
      if(!latest||['done','stopped','partial-complete'].includes(String(latest.status||'')))return;
      recoverProcessingWorker_(childJobId).catch(()=>{});
    },3000);
  }
});

chrome.tabs.onActivated.addListener(async()=>{
  try{
    const data=await chrome.storage.local.get('rasidThreePageTestJob');
    const job=data?.rasidThreePageTestJob;
    if(!job || !Number.isInteger(job.boundTabId))return;
    if(job.status!=='running' && !(job.status==='paused' && job.phase==='waiting-next-page'))return;

    try{
      await chrome.tabs.sendMessage(job.boundTabId,{type:'THREE_PAGE_BACKGROUND_RESUME'},{frameId:0});
    }catch{}
  }catch{}
});

// كذلك إذا حدث تحديث/إعادة بناء في تبويب المنصة نفسه، حاول استئناف المهمة على نفس التبويب.
chrome.tabs.onUpdated.addListener(async(tabId,changeInfo)=>{
  if(changeInfo.status!=='complete')return;
  try{
    const data=await chrome.storage.local.get('rasidThreePageTestJob');
    const job=data?.rasidThreePageTestJob;
    if(!job || job.boundTabId!==tabId)return;
    if(job.status!=='running' && !(job.status==='paused' && job.phase==='waiting-next-page'))return;

    setTimeout(()=>{
      chrome.tabs.sendMessage(tabId,{type:'THREE_PAGE_BACKGROUND_RESUME'},{frameId:0},()=>void chrome.runtime.lastError);
    },500);
  }catch{}
});

// نبضة استمرار: تبقى المهمة داخل تبويب منصة التراخيص الأصلي حتى لو أصبح التبويب بالخلفية.
// لا يتم إرسال أي أمر إلى التبويب النشط الآخر.
let rasidHeartbeatBusy=false;
setInterval(async()=>{
  if(rasidHeartbeatBusy)return;
  rasidHeartbeatBusy=true;
  try{
    const data=await chrome.storage.local.get(['rasidThreePageTestJob','rasidPageBatchJob']);
    const main=data?.rasidThreePageTestJob;
    const batch=data?.rasidPageBatchJob;

    let tabId=null;
    if(
      main &&
      Number.isInteger(main.boundTabId) &&
      (main.status==='running' || (main.status==='paused' && main.phase==='waiting-next-page'))
    ){
      tabId=main.boundTabId;
    }else if(
      batch &&
      Number.isInteger(batch.boundTabId) &&
      batch.status==='running'
    ){
      tabId=batch.boundTabId;
    }

    if(!Number.isInteger(tabId))return;

    try{
      await chrome.tabs.sendMessage(
        tabId,
        {type:'THREE_PAGE_BACKGROUND_RESUME'},
        {frameId:0}
      );
    }catch{}
  }finally{
    rasidHeartbeatBusy=false;
  }
},1800);



// نبضة مستمرة من Service Worker لاستئناف التحليل حتى لو كان تبويب المنصة بالخلفية.
// chrome.alarms يعيد إيقاظ Service Worker حتى بعد تعليقه.
try{
  chrome.runtime.onInstalled.addListener(()=>{
    chrome.alarms.create('rasid-analysis-heartbeat',{periodInMinutes:0.5});
  });
  chrome.runtime.onStartup.addListener(()=>{
    chrome.alarms.create('rasid-analysis-heartbeat',{periodInMinutes:0.5});
  });
  chrome.alarms.create('rasid-analysis-heartbeat',{periodInMinutes:0.5});
}catch{}

chrome.alarms.onAlarm.addListener(async alarm=>{
  if(alarm?.name!=='rasid-analysis-heartbeat')return;
  try{
    const data=await chrome.storage.local.get(['rasidThreePageTestJob','rasidPageBatchJob']);
    const main=data?.rasidThreePageTestJob;
    const batch=data?.rasidPageBatchJob;

    let tabId=null;
    if(
      main &&
      Number.isInteger(main.boundTabId) &&
      (
        main.status==='running' ||
        main.status==='paused' ||
        main.status==='error'
      ) &&
      main.status!=='stopped' &&
      main.status!=='done'
    ){
      tabId=main.boundTabId;
    }else if(batch && Number.isInteger(batch.boundTabId) && batch.status==='running'){
      tabId=batch.boundTabId;
    }

    if(!Number.isInteger(tabId))return;
    chrome.tabs.sendMessage(
      tabId,
      {type:'THREE_PAGE_BACKGROUND_RESUME'},
      {frameId:0},
      ()=>void chrome.runtime.lastError
    );
  }catch{}
});


chrome.alarms.onAlarm.addListener((alarm)=>{
  if(alarm?.name!==AFFILIATED_FILTER_ALARM)return;
  processAffiliatedFilterSlice_().catch(async e=>{
    try{
      const state=await getAffiliatedFilterState_()||{};
      await saveAffiliatedFilterState_({...state,status:'error',phase:'error',error:String(e?.message||e)});
    }catch{}
  });
});


// v0.24.14 — When an unpacked extension is Reloaded, Chrome invalidates the
// old content-script runtime but does not retroactively inject the new script
// into tabs that were already open. Reinject only our bridge/center scripts so
// Rasid can immediately reconnect without reloading the whole platform page.
async function reinjectOpenRasidTabsV2414(){
  try{
    const rasidTabs=await chrome.tabs.query({url:[
      'https://sustaqua.com/*','https://*.sustaqua.com/*',
      'https://rasid-platform-2026.web.app/*','https://*.web.app/*','https://rasid-platform-2026.firebaseapp.com/*','https://*.firebaseapp.com/*',
      'http://127.0.0.1:8765/*','http://localhost:8765/*'
    ]});
    for(const tab of rasidTabs){
      if(!Number.isInteger(tab.id))continue;
      try{await chrome.scripting.executeScript({target:{tabId:tab.id,allFrames:false},world:'ISOLATED',files:['platform_bridge.js']});}catch{}
    }
    const centerTabs=await chrome.tabs.query({url:'https://es.ripc.gov.sa/*'});
    for(const tab of centerTabs){
      if(!Number.isInteger(tab.id))continue;
      try{await chrome.scripting.executeScript({target:{tabId:tab.id,allFrames:false},world:'ISOLATED',files:['content.js']});}catch{}
      try{await chrome.scripting.executeScript({target:{tabId:tab.id,allFrames:false},world:'ISOLATED',files:['target_lookup_relay.js']});}catch{}
      try{await chrome.scripting.executeScript({target:{tabId:tab.id,allFrames:false},world:'MAIN',files:['passive_inject.js']});}catch{}
    }
  }catch{}
}
setTimeout(()=>{reinjectOpenRasidTabsV2414().catch(()=>{});},250);
try{chrome.runtime.onInstalled.addListener(()=>{reinjectOpenRasidTabsV2414().catch(()=>{});});}catch{}

chrome.alarms.onAlarm.addListener((alarm)=>{if(alarm?.name===SMART_PIPELINE_ALARM)smartRunPhase_().catch(async e=>{await smartSave_({status:'error',label:'تعثر',error:String(e?.message||e)});});});

chrome.alarms.onAlarm.addListener((alarm)=>{if(alarm?.name===COLLECTOR_RECOVERY_ALARM)maintainCollectorJobs_().catch(()=>{});});

chrome.runtime.onStartup.addListener(()=>{smartGet_().then(s=>{if(s?.status==='running')smartSchedule_(500).catch(()=>{});}).catch(()=>{});armCollectorRecovery_().catch(()=>{});});
chrome.runtime.onInstalled.addListener(()=>{armCollectorRecovery_().catch(()=>{});});
setTimeout(()=>armCollectorRecovery_().catch(()=>{}),400);
