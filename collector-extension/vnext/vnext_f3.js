/* Rasid vNext — Feature 3 (permit-closure management flows under processing).
   Sources: v2-management-owner (role=SUPERVISOR), v2-management-supervisory (role=PERMIT_CLOSURE_SUPERVISOR), v1-management (legacy).
   What F3 means (legacy parity): page the WHOLE flow list of each source, keep ONE row per licence (the newest flow), keep only the
   licences whose current closure status is "تحت معالجة الجهة المالكة" (owner) / "تحت معالجة الجهة المشرفة" (supervisory + legacy),
   fetch the flow detail (developed sources) for coordinates/fields, classify (تابع / غير تابع + department), then Dry Run -> Apply.
   Completion rule (fetch engine, unchanged): processed rows == authoritative totalCount, remaining 0, never clamped; the
   processing-scope numbers are DERIVED (summary()) and never replace the list target.
   Loading this file (after the registry and persistence engine) overrides the three mgmt* registry entries and makes
   persistence.buildRecords/plan/apply feature-3 aware; every other feature keeps its original behaviour. */
(function(root){'use strict';
const V=()=>root.RasidVNext||{};
const SHEETS=Object.freeze({master:'التراخيص',developed:'التراخيص النسخة المطورة',old:'التراخيص - النسخة القديمة',owner:'التراخيص-جهة مالكة',supervisory:'التراخيص - جهة اشرافيه',affiliated:'التراخيص التابعة'});
const FILTERS=Object.freeze({owner:'تحت معالجة الجهة المالكة',supervisory:'تحت معالجة الجهة المشرفة'});
const SORT_CANDIDATES=Object.freeze([Object.freeze(['addedDate,DESC','id,DESC']),Object.freeze(['addedDate,DESC'])]);
const DEADLINE_KEYS=['انتهاء فترة المعالجة','متاح للإغلاق خلال - تاريخ ووقت','مصدر انتهاء فترة المعالجة'];

/* ---------- text helpers ---------- */
const norm=v=>String(v??'').replace(/[​-‏‪-‮⁦-⁩﻿]/g,'').replace(/ /g,' ').replace(/\s+/g,' ').trim();
const ar=x=>typeof x==='string'?x:(x?.descAr||x?.descEn||'');
const ft=(...v)=>{for(const x of v){if(x===0)return '0';if(x!==null&&x!==undefined&&String(x).trim()!=='')return String(x).trim();}return '';};
const num=(...v)=>{for(const x of v){if(x===null||x===undefined||String(x).trim()==='')continue;const n=Number(String(x).replace(/,/g,'').trim());if(Number.isFinite(n))return n;}return null;};
const jparse=v=>{if(typeof v!=='string')return v;try{return JSON.parse(v);}catch{return v;}};
/** The CLOSURE request status shown in the grid (operation specific JSONs are fallbacks) — same order as legacy flowRequestStatus. */
const flowStatus=x=>norm(ar(x?.closureRequestStatusJson||x?.cancellationRequestStatusJson||x?.extensionRequestStatusJson||x?.suspensionRequestStatusJson||x?.status));/* v0.27.52: the Center's unified flow/list returns slim rows - the request status is now `status:{code,descAr}` */
const RX={owner:/^تحت معالجة الجهة المالكة$/u,supervisory:/^تحت معالجة الجهة (?:المشرفة|الاشرافية|الإشرافية)$/u};
const isProcessing=(kind,status)=>(RX[kind]||RX.supervisory).test(norm(status));
const derivedStatus=s=>{const t=norm(s);return /مقبول\s*تلقائ/u.test(t)?'مقبول تلقائياً':/مقبول/u.test(t)?'مقبول':/معاد/u.test(t)?'مرفوض':'تحت الإجراء';};
const ownerText=(p,f)=>ft(p?.owner?.nameAr,p?.owner?.name,p?.assetOwner?.nameAr,p?.assetOwner?.name,p?.assetOwnerName,p?.ownerEntityName,p?.supervisorEntityName,p?.project?.ownerEntityName,p?.project?.projectSupervisorEntityAr,f?.ownerName,f?.supervisorName);
const walk=(root0,cb,maxDepth=8,maxNodes=16000)=>{const seen=new Set(),q=[{v:root0,d:0}];let n=0;
  while(q.length&&n<maxNodes){const {v,d}=q.shift();n++;if(v===null||v===undefined)continue;if(typeof v!=='object'){cb(v,'',null);continue;}if(seen.has(v)||d>maxDepth)continue;seen.add(v);
    if(Array.isArray(v)){for(const x of v.slice(0,200))q.push({v:x,d:d+1});}else for(const [k,x] of Object.entries(v)){cb(x,k,v);if(x&&typeof x==='object')q.push({v:x,d:d+1});}}};
const toEn=s=>String(s||'').replace(/[٠-٩]/g,d=>String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))).replace(/[۰-۹]/g,d=>String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)));
const fmtLocal=d=>{const x=d instanceof Date?d:new Date(d);if(!Number.isFinite(x.getTime()))return '';
  try{const p=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Riyadh',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(x).filter(q=>q.type!=='literal').map(q=>[q.type,q.value]));return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;}
  catch{const z=n=>String(n).padStart(2,'0');return `${x.getFullYear()}-${z(x.getMonth()+1)}-${z(x.getDate())} ${z(x.getHours())}:${z(x.getMinutes())}`;}};
const parseCountdown=(text,now)=>{const raw=toEn(text).replace(/\s+/g,' ').trim();if(!raw)return '';
  const m=raw.match(/(?:متاح(?:ة|ه)?\s*(?:للإغلاق|للاغلاق)?|الإغلاق\s*متاح(?:ة|ه)?|قبول\s*الطلب\s*متاح(?:ة|ه)?)\s*خلال([^\n]{0,160})/iu);const t=m?m[1]:raw;
  const d=Number((t.match(/(\d+)\s*يوم/u)||[])[1]||0),h=Number((t.match(/(\d+)\s*ساعة/u)||[])[1]||0),mi=Number((t.match(/(\d+)\s*دقيق(?:ة|ه)/u)||[])[1]||0);
  return d||h||mi?fmtLocal(new Date(now+(((d*24+h)*60+mi)*60000))):'';};
/** Supervisor-processing deadline from API data only (absolute deadline key > literal "available within" text > structured countdown). Owner flows have none. */
function processingDeadline(flow,status,now=Date.now()){
  if(!/تحت\s*معالجة\s*الجهة\s*(?:المشرفة|الاشرافية|الإشرافية)/u.test(norm(status)))return '';
  let abs='';walk(flow,(v,k)=>{if(abs||v===null||v===undefined||typeof v==='object')return;
    if(/(?:closure|accept|supervisor|processing|action).*(?:deadline|availableAt|availableDate|dueAt|dueDate|expiry|expireAt)|(?:deadline|dueAt|dueDate).*(?:closure|accept|supervisor|processing)|^(?:processingPeriodEnd|processingDeadline|deadline)$/i.test(String(k||''))){const dt=new Date(v);if(Number.isFinite(dt.getTime()))abs=fmtLocal(dt);}});
  if(abs)return abs;
  let lit='';walk(flow,(v)=>{if(lit||typeof v!=='string')return;if(/متاح(?:ة|ه)?\s*(?:للإغلاق|للاغلاق)?\s*خلال|قبول\s*الطلب\s*متاح/iu.test(v)){const d=parseCountdown(v,now);if(d)lit=d;}});
  if(lit)return lit;
  let day=null,hour=null,min=null;walk(flow,(v,k)=>{const key=String(k||'');if(typeof v==='object'||!/(remaining|left|countdown|available|accept|closure|closing|supervisor|processing)/i.test(key))return;const n=Number(String(v??'').trim());if(!Number.isFinite(n))return;
    if(day===null&&/day/i.test(key))day=n;if(hour===null&&/hour/i.test(key))hour=n;if(min===null&&/minute|min/i.test(key))min=n;});
  return day!==null||hour!==null||min!==null?fmtLocal(new Date(now+((((day||0)*24+(hour||0))*60+(min||0))*60000))):'';
}
/** Verified 2026-10-23 against the Center UI (visible «قبول الطلب متاح خلال», 48 licences incl. 9 returned + 12 re-submitted): deadline = current action start (requestActionDate) + 28 days.
 *  Mon–Thu starts match to the minute (30/30). The Center's countdown is shorter than that for weekend-recorded starts: Sunday -2 days (17/17), Saturday -1 day (1/1) = the start is rolled back to the preceding Friday. Friday: no sample (treated as 0). Used only when the API exposes neither an absolute deadline nor the literal countdown text. */
const ACTION_SLA_DAYS=28;
function actionBasedDeadlineInfo(flow,status){
  if(!/تحت\s*معالجة\s*الجهة\s*(?:المشرفة|الاشرافية|الإشرافية)/u.test(norm(status)))return null;
  const raw=String(flow?.requestActionDate||'').trim();const m=raw.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/);if(!m)return null;
  const [y,mo,da,h,mi]=m.slice(1).map(Number);const dow=new Date(Date.UTC(y,mo-1,da)).getUTCDay(); // 0=Sun … 6=Sat, from the date text itself (no timezone shift)
  const back=dow===0?2:(dow===6?1:0);const d=new Date(y,mo-1,da+ACTION_SLA_DAYS-back,h,mi);if(!Number.isFinite(d.getTime()))return null;
  return {value:fmtLocal(d),source:back?`current_action_start_plus_28d (بداية الإجراء الحالي + 28 يومًا، معدّلة -${back} يوم لبداية نهاية الأسبوع — مطابقة لعدّاد المركز)`:'current_action_start_plus_28d (بداية الإجراء الحالي + 28 يومًا — مطابقة لعدّاد المركز)'};}
const actionBasedDeadline=(flow,status)=>{const i=actionBasedDeadlineInfo(flow,status);return i?i.value:'';};
function warranty(flow,status){
  if(!/مغلق/u.test(norm(status)))return {start:'',end:'',remaining:''};
  const byKey=rx=>{let f='';walk(flow,(v,k)=>{if(f||v===null||v===undefined||typeof v==='object')return;if(rx.test(String(k||''))){const t=String(v).trim();if(/\d{4}[-/]\d{1,2}[-/]\d{1,2}|^\d{1,2}[-/]\d{1,2}[-/]\d{4}/.test(t))f=t;}});return f;};
  const sd0=new Date(byKey(/warranty.*start|guarantee.*start|warrantyStartDate|guaranteeStartDate|processedAt|processingDate|requestActionDate|closure.*date|closedAt/i)||NaN);
  const ed0=new Date(byKey(/warranty.*end|warranty.*expir|guarantee.*end|guarantee.*expir|warrantyEndDate|warrantyExpiryDate|guaranteeEndDate/i)||NaN);
  const ok=d=>Number.isFinite(d.getTime());const f=d=>ok(d)?`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`:'';
  let end=ok(ed0)?ed0:null;if(ok(sd0)&&!end){end=new Date(sd0);end.setMonth(end.getMonth()+24);} // approved Rasid rule: 24 months from processing date
  let remaining='';if(end){const diff=end.getTime()-Date.now();if(diff<0)remaining='انتهت فترة الضمان';else{const days=Math.ceil(diff/86400000);remaining=`${Math.floor(days/365)} سنة و${Math.floor((days%365)/30)} شهر و${(days%365)%30} يوم`;}}
  return {start:f(sd0),end:end?f(end):'',remaining};
}
const routesOf=d=>{const p=d?.permitDetailModel||d?.permit||d||{};const r=p.tblPermitRoutesDtos||d?.tblPermitRoutesDtos;return Array.isArray(r)?r:[];};
/** Route coordinates of a flow (list row or detail): first route with usable X/Y (X = longitude, Y = latitude). */
function flowCoordinates(d){for(const r of routesOf(d?.data&&!d.permitDetailModel?d.data:d)){const x=Number(r?.xCoordinate),y=Number(r?.yCoordinate);if(Number.isFinite(x)&&Number.isFinite(y)&&x&&y)return {lng:x,lat:y};}return null;}
const streetsOf=(routes,wp)=>{const s=[...new Set(routes.flatMap(r=>{const si=jparse(r?.streetInfo);return Array.isArray(si)?si.map(y=>y?.streetName):[r?.streetName];}).map(norm).filter(Boolean))].join('، ');return s||norm(wp?.streetsInPath);};
const hoodsOf=(routes,wp)=>{const items=routes.flatMap(r=>{const n=jparse(r?.neighborhood);return Array.isArray(n)?n:[n];});if(!items.length)items.push(wp?.district);return [...new Set(items.map(x=>x&&typeof x==='object'?ft(x.nameAr,x.descAr,x.arabicName,x.name,x.value):norm(ar(x))).filter(Boolean))].join('، ');};
const banSupervisor=(p,f)=>{for(const o of [f,p]){const u=o?.unBlockingRequests;if(Array.isArray(u)){if(!u.length)return 'لايوجد';const names=[];for(const x of u){const n=ft(x?.blockingRequestDetailModel?.supervisor?.partner_name,x?.blockingRequestDetailModel?.supervisor?.partnerName,x?.banSupervisor,x?.unBlockingSupervisor,x?.supervisorName,x?.banSupervisorName,x?.requestSupervisorName);if(n&&!names.includes(n))names.push(n);}if(names.length)return names.join('، ');}else if(u===null&&o===f)return 'لايوجد';}return '';};
function history(flow){const logs=(Array.isArray(flow?.changeLog)?flow.changeLog:[]).filter(Boolean);const last=logs.slice().sort((a,b)=>new Date(b?.actionDate||0)-new Date(a?.actionDate||0))[0]||{};
  const txt=x=>`${ar(x?.status||x?.action||x?.result)} ${x?.action||''}`;const returns=logs.filter(x=>/معاد|اعاد|return|reject/i.test(txt(x))),subs=logs.filter(x=>/تقديم|اعادة تقديم|submit|resubmit/i.test(txt(x)));
  const ap=a=>{const z=Array.isArray(a)&&a.length?a[a.length-1]:null;return {ok:z?ar(z?.status||z?.decision||z?.action)||'مسجل':'',date:z?.addedDate||z?.actionDate||''};};
  const c=ap(flow?.consultantClosureApproveReasons),o=ap(flow?.ownerClosureApproveReasons),m=ap(flow?.ripcClosureApproveReasons);
  return {'اسم المعالج':ft(last.requestReviewer,last.reviewerName,last.processorName,last.processedBy,last.actionBy,last.employeeName),'تاريخ آخر إجراء':ft(last.actionDate),'قبول الاستشاري':c.ok,'تاريخ قبول الاستشاري':c.date,'قبول الجهة المالكة':o.ok,'تاريخ قبول الجهة المالكة':o.date,'قبول المركز':m.ok,'تاريخ قبول المركز':m.date,
    'عدد مرات الإعادة':returns.length,'عدد مرات تقديم الطلب':subs.length||((flow?.addedDate||flow?.requestActionDate)?1:0),'تاريخ آخر إعادة':returns.length?ft(returns[returns.length-1]?.actionDate):''};}
const initialClosure=(flow,status)=>{if(!/(?:مغلق|مقبول)/u.test(norm(status)))return '';let best=null;
  walk(flow,(v,k)=>{if(v===null||v===undefined||typeof v==='object')return;const key=String(k||'');const rank=/initial.*clos|prelim.*clos|first.*clos|primary.*clos|initialClosureDate/i.test(key)?1:/closure.*approv.*(?:date|at)|clos.*accept.*(?:date|at)|acceptedAt|acceptanceDate|approvalDate/i.test(key)?2:/closureDate|closingDate|closedAt|closedDate|processedAt|processingDate/i.test(key)?3:0;
    if(!rank||(best&&best.rank<=rank))return;const s=String(v).trim();if(/\d{4}-\d{1,2}-\d{1,2}|^\d{1,2}[/-]\d{1,2}[/-]\d{4}$/.test(s))best={rank,value:s};});return best?best.value:'';};

/* ---------- row (list) + detail mappers ---------- */
/** Compact Arabic-column fields available in a flow LIST row (kept small: refs live in memory + journal). */
function listFields(x,srcId){const p=x?.permitDetailModel||{};const st=flowStatus(x);
  return {'رقم الرخصة':ft(p.requestId,p.permitRequestNumber,x?.requestId,x?.permitRequestNumber),'رقم أمر الإغلاق':ft(x?.id),'تاريخ طلب الإغلاق':ft(x?.addedDate),'حالة طلب الإغلاق':st,'الحالة':derivedStatus(st),'نوع الطلب':norm(ar(x?.requestTypeJson)),
    'تاريخ بدء الإجراء الحالي':ft(x?.requestActionDate),'انتهاء فترة المعالجة':actionBasedDeadline(x,st),'مصدر انتهاء فترة المعالجة':(actionBasedDeadlineInfo(x,st)||{}).source||'','حالة الرخصة':norm(ar(p.permitStatus||p.permitRequesStatus)),'اسم المقاول':ft(p.contractor?.company_name_ar,p.contractor?.name,p.contractor?.nameAr),
    'اسم المشروع':ft(p.projectName,p.project?.projectName,p.project?.name,p.project?.nameAr,x?.projectName),'اسم الجهة المشرفة':ownerText(p,x),'مصدر الرخصة':srcId};}
const SLIM_KEYS=['رقم الرخصة','رقم أمر الإغلاق','تاريخ طلب الإغلاق','حالة طلب الإغلاق','الحالة','تاريخ بدء الإجراء الحالي'];
/** Full Arabic-column mapper for a flow DETAIL (port of legacy directDetails). Out-of-scope flows return a slim object (memory). */
function mapFlowFields(flow,kind='supervisory',now=Date.now()){
  const f=flow?.data&&!flow.permitDetailModel&&!flow.id?flow.data:flow;const p=f?.permitDetailModel||{},w=p.workPath||{},e=p.excavationDetails||{},routes=Array.isArray(p.tblPermitRoutesDtos)?p.tblPermitRoutesDtos:[],r0=routes[0]||{};
  const st=flowStatus(f),base=listFields(f,'');
  if(!isProcessing(kind,st)){const o={};for(const k of SLIM_KEYS)o[k]=base[k];return o;}
  const L=num(r0.pathLength,w.pathLength,p.pathLength,w.length,p.length),W=num(r0.pathWidth,w.pathWidth,p.pathWidth,w.width,p.width),D=num(r0.pathDepth,w.pathDepth,p.pathDepth,w.depth,p.depth);
  const own=ownerText(p,f),wd=ft(e.description,p.workDescription,p.project?.workDescription,f?.workDescription);
  const licSt=norm(ar(p.permitStatus||p.permitRequesStatus)),dl=processingDeadline(f,st,now)||actionBasedDeadline(f,st),wr=warranty(f,licSt);
  const d={...base,'رقم الرخصة':ft(p.requestId,base['رقم الرخصة']),'اسم المقاول':ft(p.contractor?.company_name_ar,p.contractor?.name,p.contractor?.nameAr,base['اسم المقاول']),'مدة الرخصة':ft(e.duration,w.duration),
    'تاريخ إصدار الرخصة':ft(p.permitActivationDate,p.permitRequestDate),'تاريخ نهاية الرخصة':ft(p.permitEndDate),'حالة الرخصة':licSt,'اسم الجهة المشرفة':own,
    'اسم الاستشاري':ft(p.consultant?.consultant_name_ar,p.consultant?.name,p.consultant?.company_name_ar,p.consultant?.nameAr,p.consultantName,f?.consultantName),
    'اسم المشروع':ft(p.projectName,p.project?.name,p.project?.projectName,p.project?.nameAr,f?.projectName,wd),'طول الرخصة':L??'','عرض المسار':W??'','عمق المسار':D??'','حجم الحفرية':[L,W,D].every(x=>x!==null)?Math.round(L*W*D*100)/100:'',
    'نوع الحفر':ft(ar(e.excavationTypes),w.excavationTypeDescription),'المختبر':ft(p.laboratory?.Laboratory_Name_Ar,p.laboratory?.name,p.laboratory?.company_name_ar),'اسم الشارع':streetsOf(routes,w),'الحي':hoodsOf(routes,w),
    'البلدية':ft(ar(p.municipality),p.municipality?.nameAr,p.municipalityName,ar(r0.municipality),r0.municipalityName,own),'الجهات الحاضرة':banSupervisor(p,f),'نوع الخدمة الفرعية':ft(ar(p.subAssetType),ar(e.subserviceTypes)),'نوع الخدمة':ft(ar(p.assetType),ar(e.excavationTypes)),
    'وصف طريقة الحفر':norm(ar(e.excavationMethods)),'اسم القطاع':own,'وصف العمل':wd,'انتهاء فترة المعالجة':dl,'متاح للإغلاق خلال - تاريخ ووقت':dl,'مصدر انتهاء فترة المعالجة':dl?(processingDeadline(f,st,now)?'explicit_api_deadline':(actionBasedDeadlineInfo(f,st)||{}).source||''):'',
    'تاريخ الإغلاق الأولي':ft(p.initialClosureDate,initialClosure(f,`${licSt} ${st}`)),'تاريخ الإغلاق النهائي':ft(p.finalClosureDate),'تاريخ بداية فترة الضمان':wr.start,'تاريخ نهاية فترة الضمان':wr.end,'المتبقي على فترة الضمان':wr.remaining,...history(f)};
  return d;
}

/* ---------- source descriptors ---------- */
const std=r=>({rows:Array.isArray(r?.data)?r.data:[],totalCount:Number(r?.totalCount??r?.totalElements??r?.total??0),totalPages:Number(r?.totalPages||0)});
const META=Object.freeze({
  mgmtOwner:{kind:'owner',version:'developed',section:'management',persona:'owner',role:'SUPERVISOR',sheet:SHEETS.owner,filter:FILTERS.owner,statusCode:13},
  mgmtCoordinator:{kind:'supervisory',version:'developed',section:'management',persona:'supervisory',role:'PERMIT_CLOSURE_SUPERVISOR',sheet:SHEETS.supervisory,filter:FILTERS.supervisory,statusCode:5},
  mgmtLegacy:{kind:'supervisory',version:'legacy',section:'management',persona:'default',role:null,sheet:SHEETS.old,filter:FILTERS.supervisory,statusCode:5}});
/** Legacy (v1) flows: the flow list has no coordinates, and v1 has no flow-detail endpoint. Like Feature 5/6, details come from the PERMIT detail (permitDetailModel.tblPermitRoutesDtos[].xCoordinate=lng / yCoordinate=lat, streetInfo JSON -> streetName), one request per unique permitId; the Collector DB coordinates are reused when known. A permit that exists only in the v1 store is explained (legacyOnly), never an error. */
function legacyPermitDetail(){return Object.freeze({required:true,cacheable:true,maxConcurrency:48,method:'GET',key:'permitId',requestKey:'permitId',
  path:({permitId})=>`/gateway/prmt-be/V2/api/permit/${encodeURIComponent(permitId)}?isPermit=true`,
  fallbackPath:({permitId})=>`/gateway/prmt-be/api/v1/permit/${encodeURIComponent(permitId)}`,
  coordinates:d=>flowCoordinates(d),
  fields:d=>{const raw=d?.data&&!d.permitDetailModel?d.data:d;const pm=raw?.permitDetailModel||raw?.permit||raw;if(!pm||typeof pm!=='object')return undefined;
    /* wrap the permit as a pseudo supervisory flow so the same Arabic-column mapper (contractor, project, consultant, supervising body, street, district, municipality...) is used */
    const o=mapFlowFields({permitDetailModel:pm,closureRequestStatus:{descAr:'تحت معالجة الجهة المشرفة'}},'supervisory');const r={};for(const [k,v] of Object.entries(o||{}))if(!/حالة طلب الإغلاق|انتهاء فترة المعالجة|متاح للإغلاق|مصدر انتهاء/.test(k))r[k]=v;
    try{const mp=(root.RasidVNext&&root.RasidVNext.registry||{}).mapPermitDetailFields;if(mp){const m=mp(pm);for(const [k,v] of Object.entries(m||{}))if(v!==''&&v!=null&&(r[k]===undefined||r[k]===''||r[k]==null)&&!/^(رقم الرخصة|البلدية|حالة طلب الإغلاق|انتهاء فترة المعالجة|متاح للإغلاق|مصدر انتهاء)/.test(k))r[k]=v;}}catch{}
    return r;}});}
function buildSources({sort=SORT_CANDIDATES[0],bodyExtra={},pageSizes=[100,50,20,8]}={}){
  const sortArr=[...sort];const mk=(key,id,label,authContext,path,pageBase,detail)=>{const m=META[key];
    const src={id,feature:3,label,kind:'flow',authContext,method:'POST',path,pageBase,pageSizes,maxConcurrency:24,timeoutMs:60000,
      /* the v1 (legacy) flow endpoint rejects the `id` sort tie-breaker (HTTP 400 "No enum constant ESortProperty.id"), so it always uses the single key only */
      body:({page,pageSize})=>({page,pageSize,sort:m.version==='legacy'?sortArr.slice(0,1):sortArr,...bodyExtra,...(m.statusCode!=null?{requestStatus:m.statusCode}:{})}), /* server-side status filter: only licences under owner/supervisory processing are listed (≈900 rows instead of ≈16.5k) */parse:std,
      row:(x)=>{const p=x?.permitDetailModel||{};const c=m.version==='legacy'?flowCoordinates(x):null;const fid=ft(x?.id);
        // rowId = flowId: one row per flow (a licence may have several flows); the licence-level dedupe happens at persistence (newest flow)
        return {licenseNumber:ft(p.requestId,p.permitRequestNumber,x?.requestId,x?.permitRequestNumber),rowId:fid,flowId:fid,permitId:ft(x?.permitId,p.id),
          status:flowStatus(x),addedDate:ft(x?.addedDate),fields:listFields(x,id),...(c?{lat:c.lat,lng:c.lng}:{})};},
      /* details/classification only for licences whose newest flow is currently under processing (Feature 3 snapshot); the list is still read fully to discover them */
      scope:(ref)=>isProcessing(m.kind,ref?.status),
      f3:Object.freeze({...m}),detail};
    return Object.freeze(src);};
  const dev=(m)=>Object.freeze({required:true,cacheable:false,maxConcurrency:48,method:'GET',key:'flowId',requestKey:'flowId',
    path:({flowId})=>`/gateway/prmt-be/V2/api/flow/${encodeURIComponent(flowId)}?role=${encodeURIComponent(m.role)}`,fields:d=>mapFlowFields(d,m.kind),coordinates:d=>flowCoordinates(d)});
  return Object.freeze({
    mgmtOwner:mk('mgmtOwner','v2-management-owner','Management Owner','role:SUPERVISOR:flow','/gateway/prmt-be/V2/api/flow/list?role=SUPERVISOR',0,dev(META.mgmtOwner)),
    mgmtCoordinator:mk('mgmtCoordinator','v2-management-supervisory','Management Supervisory','role:PERMIT_CLOSURE_SUPERVISOR:flow','/gateway/prmt-be/V2/api/flow/list?role=PERMIT_CLOSURE_SUPERVISOR',0,dev(META.mgmtCoordinator)),
    // legacy list rows carry permitDetailModel (+ routes) and there is no v1 flow-detail endpoint: coordinates come from the list row
    mgmtLegacy:mk('mgmtLegacy','v1-management','Management Legacy','api:v1:flow','/gateway/prmt-be/api/v1/flow/list',1,legacyPermitDetail())});
}
/** Pick the list sort: tie-breaker `id,DESC` if the Center accepts it (stable, non-overlapping pages), else the legacy single key. request({method,url,body})->{status,json}. */
async function chooseSort({request,candidates=SORT_CANDIDATES}){
  const tested=[];for(const sort of candidates){const s=buildSources({sort}).mgmtOwner;
    try{const r=await request({method:'POST',url:s.path,body:s.body({page:0,pageSize:8})});const ok=r.status===200&&Array.isArray(r.json?.data)&&r.json.data.length>0;tested.push({sort:[...sort],status:r.status,ok});if(ok)return {sort:[...sort],tested,tieBreaker:sort.length>1};}
    catch(e){tested.push({sort:[...sort],error:String(e?.message||e),ok:false});}}
  return {sort:[...candidates[candidates.length-1]],tested,tieBreaker:false,fallback:true};
}

/* ---------- persistence (records, plan, apply) ---------- */
const newerFlow=(a,b)=>{const ta=Date.parse(a.addedDate)||0,tb=Date.parse(b.addedDate)||0;if(ta!==tb)return ta>tb;return Number(a.flowId||a.rowId||0)>Number(b.flowId||b.rowId||0);};
const nonBlank=o=>{const r={};for(const [k,v] of Object.entries(o||{}))if(v!==undefined&&v!==null&&String(v).trim()!=='')r[k]=v;return r;};
const buildStats=new Map(); // `${jobId}|${sourceId}` -> scope numbers (read by summary)
function buildRecords({jobId,source,refs,details,classification}){
  const m=source.f3||META[source.key]||{kind:'supervisory',version:'developed',section:'management',persona:'default'};
  const byLic=new Map();let rows=0,blank=0;
  for(const [k,ref] of refs){rows++;const lic=norm(ref.licenseNumber);if(!lic){blank++;continue;}
    const g=byLic.get(lic);if(!g)byLic.set(lic,{lic,k,ref,ids:[norm(ref.rowId)]});else{g.ids.push(norm(ref.rowId));if(newerFlow(ref,g.ref)){g.k=k;g.ref=ref;}}}
  const out=[];let missingCoords=0;
  for(const g of byLic.values()){const ref=g.ref;const status=ref.status||ref.fields?.['حالة طلب الإغلاق']||'';
    if(!isProcessing(m.kind,status))continue; // newest flow decides the licence's current state (legacy parity)
    const d=details?.get(g.k)||{},cl=classification?.get(g.k)||{};
    const coords=d.coords||(Number.isFinite(ref.lat)&&Number.isFinite(ref.lng)?{lat:ref.lat,lng:ref.lng}:null);if(!coords)missingCoords++;
    const s={...nonBlank(ref.fields),...nonBlank(d.fields)};
    s['رقم الرخصة']=g.lic;s['حالة طلب الإغلاق']=norm(status);s['مصدر الرخصة']=source.id;s['النسخة']=m.version==='legacy'?'النسخة القديمة':'النسخة المطورة';
    if(coords)s['إحداثيات الموقع']=`${coords.lat}, ${coords.lng}`;
    if(!cl.dependency&&!coords)s['سبب التصنيف']=d.detailFailed?('تعذر جلب تفاصيل الرخصة من المركز ('+norm(d.error)+') — لا إحداثيات'):'لا توجد إحداثيات للرخصة في المركز — لا يمكن تحليل التبعية آلياً';
    if(cl.dependency){s['التبعية']=cl.dependency;s['سبب التصنيف']=cl.reason||'';if(cl.distance!=null)s['المسافة (م)']=cl.distance;if(cl.department)s['اسم الإدارة']=cl.department;if(cl.manual){s._manualOverride=true;s['سبب التصنيف']='تصنيف يدوي';}}
    const critical=['اسم الاستشاري','اسم المشروع','إحداثيات الموقع'];if(m.kind==='supervisory')critical.push('انتهاء فترة المعالجة');
    const miss=critical.filter(c=>!norm(s[c])||/^(?:-|—|غير متوفر|غير معروف|undefined|null)$/i.test(norm(s[c])));
    s['حالة اكتمال البيانات']=miss.length?'ناقص - يحتاج استكمال':'مكتمل للحقول الحرجة';s['الحقول الناقصة']=miss.join('، ');
    s._source=source.id;s._sourceMeta={id:source.id,version:m.version,section:m.section,persona:m.persona};s._collectorPriority=true;s._feature3RefreshedAt=new Date().toISOString();s._flowId=norm(ref.flowId||ref.rowId);s._permitId=norm(ref.permitId);
    const clear=[];if(m.kind==='owner'&&!norm(s['انتهاء فترة المعالجة']))clear.push(...DEADLINE_KEYS); // owner processing has no countdown: never keep a stale one
    out.push({licenseNumber:g.lic,requestNumber:norm(ref.rowId),permitId:norm(ref.permitId),requestIds:[...new Set(g.ids)],requestStatus:norm(status),requestType:s['نوع الطلب']||'',requestDate:norm(ref.addedDate),
      licenseType:'',emergency:false,detailCollected:(m.version==='legacy'||d.ok!==false)&&Boolean(coords),
      sources:[{id:source.id,version:m.version,section:m.section,persona:m.persona}],section:`${m.version}:${m.section}:${m.persona}`,detailsSummary:s,_collectorJobId:jobId,
      _f3:true,_clearKeys:clear,_addedAt:norm(ref.addedDate),_kind:m.kind});}
  const duplicateRows=rows-blank-byLic.size;
  buildStats.set(`${jobId}|${source.id}`,{rows,blankLicense:blank,uniqueLicences:byLic.size,duplicateRows,matched:out.length,outOfScope:byLic.size-out.length,missingCoordinates:missingCoords});
  return {records:out,rows,duplicateRows,unique:out.length,blankLicense:blank,uniqueLicences:byLic.size,outOfScope:byLic.size-out.length};
}
const COMPARE=['حالة طلب الإغلاق','رقم أمر الإغلاق','نوع الطلب','تاريخ بدء الإجراء الحالي','تاريخ طلب الإغلاق','حالة الرخصة','اسم الاستشاري','اسم المشروع','اسم المعالج','إحداثيات الموقع','التبعية','سبب التصنيف','المسافة (م)','اسم الإدارة','الحقول الناقصة'];
const asRiyadh=s=>{const m=String(s||'').match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/);return m?Date.parse(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:00+03:00`):NaN;};
/** Countdown deadlines are "now + remaining": only a real shift (>2h) or a blank old value is a change, otherwise every Dry Run would list them as updates. */
const deadlineChanged=(inc,old)=>{const a=asRiyadh(inc),b=asRiyadh(old);if(!norm(inc))return false;if(!norm(old))return true;if(Number.isNaN(a)||Number.isNaN(b))return norm(inc)!==norm(old);return Math.abs(a-b)>2*3600*1000;};
function mergeRecords(a,b){const [win,lose]=newerFlow({addedDate:a._addedAt,flowId:a.requestNumber},{addedDate:b._addedAt,flowId:b.requestNumber})?[a,b]:[b,a];
  const ids=new Map();for(const s of [...lose.sources,...win.sources])ids.set(s.id,s);return {...win,sources:[...ids.values()],requestIds:[...new Set([...win.requestIds,...lose.requestIds])]};}
/** Dry run: insert / update / unchanged / conflict. Mutates `records` in place ONLY to merge a licence found in several sources and to apply deadline clears. */
function plan(records,existing,{isManual=e=>Boolean(e?._manualOverride||e?.detailsSummary?._manualOverride)}={}){
  const by=new Map();for(const r of records){const c=by.get(r.licenseNumber);by.set(r.licenseNumber,c?mergeRecords(c,r):r);}
  if(by.size!==records.length)records.splice(0,records.length,...by.values());
  const res={inserted:[],updated:[],unchanged:[],conflicts:[],manualProtected:[]};
  for(const r of records){const e=existing.get(r.licenseNumber);
    if(e&&e.section&&!/management/.test(String(e.section)))r.section=e.section; // an F5 permit keeps its permits section; the management source id is added to sources[]
    if(!e){res.inserted.push({licenseNumber:r.licenseNumber});continue;}
    const conflict=['permitId'].filter(k=>norm(e[k])&&norm(r[k])&&norm(e[k])!==norm(r[k]));
    if(conflict.length){res.conflicts.push({licenseNumber:r.licenseNumber,fields:conflict,existing:conflict.map(k=>norm(e[k])),incoming:conflict.map(k=>norm(r[k]))});continue;}
    const ed=e.detailsSummary||{},rd=r.detailsSummary,diff=[];
    for(const k of COMPARE){const inc=norm(rd[k]),old=norm(ed[k]);if(inc&&inc!==old)diff.push(k);}
    // stale deadline handling (feature3_refresh_patch parity)
    let clear=[...(r._clearKeys||[])];const inDl=norm(rd['انتهاء فترة المعالجة']);
    if(r._kind==='supervisory'&&!inDl){const ns=norm(rd['تاريخ بدء الإجراء الحالي']),os=norm(ed['تاريخ بدء الإجراء الحالي']);if(ns&&os&&ns!==os)clear=DEADLINE_KEYS.slice();}
    for(const k of clear){if(norm(ed[k])){diff.push(k);}rd[k]='';}
    if(inDl&&deadlineChanged(inDl,ed['انتهاء فترة المعالجة']))diff.push('انتهاء فترة المعالجة');
    const have=new Set((e.sources||[]).map(x=>typeof x==='string'?x:x?.id));if(r.sources.some(s=>!have.has(s.id)))diff.push('sources');
    if(isManual(e)&&diff.includes('التبعية')){res.manualProtected.push({licenseNumber:r.licenseNumber,existing:norm(ed['التبعية']),incoming:norm(rd['التبعية'])});diff.splice(diff.indexOf('التبعية'),1);}
    diff.length?res.updated.push({licenseNumber:r.licenseNumber,fields:[...new Set(diff)]}):res.unchanged.push({licenseNumber:r.licenseNumber});}
  return {counts:{total:records.length,inserted:res.inserted.length,updated:res.updated.length,unchanged:res.unchanged.length,conflicts:res.conflicts.length,manualProtected:res.manualProtected.length},...res};
}
/** Apply a plan: only inserted+updated, one putRows call per section (putRows stamps the whole batch with one section). before/after use io.countManagement when provided. */
async function apply({records,planResult,io,jobId,batch=500,session}){
  const todo=new Set([...planResult.inserted,...planResult.updated].map(x=>x.licenseNumber));const prot=new Map(planResult.manualProtected.map(m=>[m.licenseNumber,m]));
  const count=io.countManagement||io.count;const before=await count();const groups=new Map();
  for(const r of records){if(!todo.has(r.licenseNumber))continue;const {_f3,_clearKeys,_addedAt,_kind,...row}=r;row.detailsSummary={...row.detailsSummary};if(prot.has(r.licenseNumber))delete row.detailsSummary['التبعية'];(groups.get(row.section)||groups.set(row.section,[]).get(row.section)).push(row);}
  let written=0;for(const [sec,rows] of groups)for(let i=0;i<rows.length;i+=batch){await io.putRows(rows.slice(i,i+batch),sec);written+=Math.min(batch,rows.length-i);}
  if(session&&io.registerSession)await io.registerSession(jobId,{...session,processingCollection:true,feature:3});
  const after=await count();
  return {written,before,after,delta:after-before,skippedConflicts:planResult.conflicts.length,skippedUnchanged:planResult.unchanged.length,sections:Object.fromEntries([...groups].map(([k,v])=>[k,v.length]))};
}
/** Google sheets a record feeds (mirrors background.js targetSheetsForLicense). The dependent sheet stays a separate explicit action. */
function targetSheets(rec){const ids=(rec.sources||[]).map(s=>typeof s==='string'?s:s?.id);const t=[SHEETS.master];
  if(ids.some(i=>String(i).startsWith('v1-')))t.push(SHEETS.old);
  if(ids.includes('v2-management-owner'))t.push(SHEETS.developed,SHEETS.owner);
  if(ids.includes('v2-management-supervisory'))t.push(SHEETS.developed,SHEETS.supervisory);return [...new Set(t)];}
const sheetCounts=records=>{const o={};for(const r of records)for(const s of targetSheets(r))o[s]=(o[s]||0)+1;return o;};

/** Licences stored as management/processing in the Collector DB that the current snapshot no longer contains (their stored status is stale). Read-only helper. */
function findStale(storedRecords,records){const live=new Set(records.map(r=>r.licenseNumber));const out=[];
  for(const l of storedRecords){const ids=(l.sources||[]).map(s=>typeof s==='string'?s:s?.id);if(!ids.some(i=>/management/.test(String(i))))continue;
    const st=l.detailsSummary?.['حالة طلب الإغلاق'];if(isProcessing('owner',st)||isProcessing('supervisory',st))if(!live.has(String(l.licenseNumber)))out.push({licenseNumber:String(l.licenseNumber),status:norm(st)});}return out;}

/* ---------- completion + summary (read-only views over a job) ---------- */
/** F3 completion rule on a jm.status(): list processed == authoritative target and remaining 0 (never clamped), details complete, classification settled. */
function completion(st){
  const problems=[],warnings=[];const per=(st.sources||[]).map(s=>{const over=Math.max(0,s.processed-s.target);const d=s.details||null;
    if(s.processed!==s.target||s.remaining!==0)problems.push({source:s.sourceId,code:'LIST_INCOMPLETE',processed:s.processed,target:s.target});
    if(s.flags?.includes('TARGET_DRIFT'))problems.push({source:s.sourceId,code:'TARGET_DRIFT'});
    /* v0.27.52: a licence whose detail failed / has no coordinates is reported (warning) but never blocks completion of the list target */
    if(d?.required&&(d.failed>0||d.processed<d.target))warnings.push({source:s.sourceId,code:'DETAILS_INCOMPLETE',processed:d.processed,target:d.target,failed:d.failed});
    return {sourceId:s.sourceId,target:s.target,processed:s.processed,remaining:s.remaining,overshoot:over,details:d?{target:d.target,processed:d.processed,failed:d.failed}:null};});
  const c=st.classification||{};if((c.pending||0)>0||(c.errors||0)>0)problems.push({code:'CLASSIFICATION_INCOMPLETE',pending:c.pending,errors:c.errors});
  return {complete:st.status==='completed'&&problems.length===0,target:st.target,processed:st.processed,remaining:st.remaining,sources:per,problems,warnings};
}
/** Scope-aware numbers for the dashboard: list target vs processing-matched licences, per source, plus dependency and sheet routing. */
function summary(jm,jobId){
  const job=jm.jobs.get(jobId);if(!job)return {ok:false,error:'JOB_NOT_FOUND'};
  const cls=new Map(job.cls.snapshot().results.map(r=>[r.key,r]));const all=[];const sources=job.runs.map((run,i)=>{const src=job.srcs[i];
    const b=buildRecords({jobId,source:src,refs:run.state.refs,details:job.details[src.id],classification:cls});{const rr=b.records;for(let k=0;k<rr.length;k++)all.push(rr[k]);}const snap=run.snapshot();
    const dep=b.records.filter(r=>r.detailsSummary['التبعية']==='تابع').length,non=b.records.filter(r=>r.detailsSummary['التبعية']==='غير تابع').length;
    return {id:src.id,filter:src.f3?.filter||'',target:snap.target,processed:snap.processed,remaining:snap.remaining,uniqueLicences:b.uniqueLicences,multiFlowDuplicates:b.duplicateRows,blankLicense:b.blankLicense,
      matched:b.records.length,outOfScope:b.outOfScope,dependent:dep,nonDependent:non,unclassified:b.records.length-dep-non,sheet:src.f3?.sheet||''};});
  const merged=new Map();for(const r of all)merged.set(r.licenseNumber,merged.has(r.licenseNumber)?mergeRecords(merged.get(r.licenseNumber),r):r);
  return {ok:true,jobId,sources,matchedLicences:merged.size,sheets:sheetCounts([...merged.values()])};
}
/** Prepare + start a Feature 3 job: picks the sort (tie-breaker if accepted), re-installs the descriptors, starts the job (no `known` cache: F3 is always live state). */
async function startJob(jm,{request,limits,sort,bodyExtra}={}){
  const pick=sort?{sort}:await chooseSort({request});install({sort:pick.sort,bodyExtra});
  const defs=Object.entries(V().registry.sources).filter(([,s])=>s.feature===3).map(([key,s])=>({key,...s}));
  const {jobId}=await jm.start({feature:3,sourceDefs:defs,limits,known:undefined});return {jobId,sort:pick.sort,tieBreaker:pick.sort.length>1};
}

/* ---------- installation into the (unmodified) registry + persistence ---------- */
function install(opts={}){
  const v=V();const defs=buildSources(opts);
  if(v.registry){const reg=v.registry;reg.sources=Object.freeze({...reg.sources,...defs});reg.sourcesForFeature=f=>(reg.features[f]||[]).map(key=>({key,...reg.sources[key]}));}
  const P=v.persistence;
  if(P&&!P.__f3){const ob=P.buildRecords,op=P.plan,oa=P.apply;
    P.buildRecords=a=>(a&&(a.feature===3||a.source?.kind==='flow'))?buildRecords(a):ob(a);
    P.plan=(recs,ex,o)=>recs&&recs.length&&recs.every(r=>r._f3)?plan(recs,ex,o):op(recs,ex,o);
    P.apply=a=>a&&a.records&&a.records.some(r=>r._f3)?apply(a):oa(a);P.__f3=true;}
  return defs;
}
const api={SHEETS,FILTERS,SORT_CANDIDATES,flowStatus,isProcessing,flowCoordinates,mapFlowFields,listFields,processingDeadline,buildSources,chooseSort,buildRecords,plan,apply,targetSheets,sheetCounts,findStale,completion,summary,startJob,install};
root.RasidVNext=Object.assign(root.RasidVNext||{},{f3:api});
if(root.RasidVNext.registry||root.RasidVNext.persistence)install();
if(typeof module!=='undefined'&&module.exports)module.exports=api;
})(typeof globalThis!=='undefined'?globalThis:this);
