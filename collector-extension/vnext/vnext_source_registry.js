/* Rasid vNext — Source Registry. Single place that defines every Center source (no fetch logic here). */
(function(root){'use strict';
const merge=(base,p={})=>({...base,...Object.fromEntries(Object.entries(p||{}).filter(([k])=>!['id','permitId','flowId','unblockingId','role'].includes(k)))});
const dateAr=v=>String(v??'').trim();
/** Compact Arabic-column fields taken straight from a permit LIST row (no detail request needed for them). */
/** Any value -> plain display text. Never returns "[object Object]": objects use their Arabic name, arrays are joined. */
const cellText=(y)=>{if(y==null)return '';if(Array.isArray(y))return [...new Set(y.map(cellText).filter(Boolean))].join('، ');
  if(typeof y==='object'){for(const k of ['descAr','nameAr','name_ar','arabicName','descriptionAr','name','description','nameEn','descEn']){const z=cellText(y[k]);if(z)return z;}return '';}
  return String(y).trim();};
const mapPermitListFields=(r)=>{const x=r||{};const t=(...v)=>{for(const y of v){const z=cellText(y);if(z)return z;}return '';};
  return {'رقم الرخصة':t(x.requestId),'اسم المقاول':t(x.contractorName),'اسم الجهة المشرفة':t(x.supervisorEntityName,x.assetOwnerName),'اسم المشروع':t(x.projectName),'مدة الرخصة':t(x.duration),
    'تاريخ إصدار الرخصة':dateAr(x.excavationStartDate),'حالة الرخصة':t(x.permitStatus,x.status),'البلدية':t(x.governorate),'نوع الحفر':t(x.excavationType),'_permitId':t(x.id)};};
const permitRow=(r)=>{const p=r?.permitDetailModel||r?.permit||r||{};return {licenseNumber:String(p.requestId||p.permitRequestNumber||r?.licenseNumber||r?.requestId||'').trim(),rowId:String(r?.id||p.id||''),permitId:String(r?.permitId||p.id||''),fields:mapPermitListFields(r)};};
const coordPair=r=>{const x=Number(r?.xCoordinate??r?.xcoordinate??r?.coordinateX??r?.lng??r?.lon??r?.longitude),y=Number(r?.yCoordinate??r?.ycoordinate??r?.coordinateY??r?.lat??r?.latitude);return Number.isFinite(x)&&Number.isFinite(y)&&x&&y?{lng:x,lat:y}:null;};
/** V2 detail keeps routes at data.tblPermitRoutesDtos; the legacy v1 detail nests them differently (permitDetailModel / permit / workPath): look in the known places first, then a bounded deep search. */
const routeCoords=d=>{const roots=[d?.data??d,d,d?.data?.permitDetailModel,d?.permitDetailModel,d?.data?.permit,d?.permit];
  for(const o of roots){const arr=o?.tblPermitRoutesDtos||o?.permitRoutes||o?.routes;if(Array.isArray(arr))for(const r of arr){const c=coordPair(r);if(c)return c;}}
  const seen=new Set();const walk=(o,dep)=>{if(!o||typeof o!=='object'||dep>6||seen.has(o))return null;seen.add(o);const c=!Array.isArray(o)&&(('xCoordinate' in o)||('coordinateX' in o)||('xcoordinate' in o))?coordPair(o):null;if(c)return c;
    for(const k of Object.keys(o)){const v=o[k];if(v&&typeof v==='object'){const r=walk(v,dep+1);if(r)return r;}}return null;};
  return walk(d,0);};
/** Full sheet columns from a PERMIT detail (V2 or v1). Empty values are omitted so they never overwrite list-row values. */
const mapPermitDetailFields=(data)=>{try{
  const d=data?.permitDetailModel||data?.permit||data?.permitDetails||data||{};const wp=d.workPath||{},ex=d.excavationDetails||{},pr=d.project||{};const rs=Array.isArray(d.tblPermitRoutesDtos)?d.tblPermitRoutesDtos:[];const r0=rs[0]||{};
  const ft2=(...v)=>{for(const y of v){const z=cellText(y);if(z)return z;}return '';};const nm=v=>{if(v==null||v==='')return null;const n=Number(String(v).replace(/[^\d.-]/g,''));return Number.isFinite(n)?n:null;};
  const L=nm(ft2(wp.pathLength,d.pathLength))??(rs.reduce((a,x)=>a+(Number(x.pathLength)||0),0)||null),W=nm(ft2(wp.pathWidth,d.pathWidth,r0.pathWidth)),D=nm(ft2(wp.pathDepth,d.pathDepth,r0.pathDepth));
  const streets=[...new Set(rs.flatMap(x=>{const si=jparse(x.streetInfo||x.streetInfos||x.streets||x.streetInfoDtos);const a=Array.isArray(si)?si:(si&&typeof si==='object'?[si]:[]);return [...a.map(y=>ft2(y?.streetName,y?.nameAr,y?.name,y?.descAr)),ft2(x.streetName)];}).filter(Boolean))].join('، ');
  const hoods=[...new Set(rs.flatMap(x=>{const n=jparse(x.neighborhood);return (Array.isArray(n)?n:[n]).map(cellText);}).filter(Boolean))].join('، ')||ft2(wp.district,d.district);
  const un=Array.isArray(d.unBlockingRequests)?d.unBlockingRequests:null;
  const o={'رقم الرخصة':ft2(d.requestId),'اسم المقاول':ft2(d.contractor?.name,d.contractor?.company_name_ar,d.contractor?.applicantContractorName),
    'اسم الاستشاري':ft2(d.consultant?.consultant_name_ar,d.consultant?.name,d.consultant?.company_name_ar),'اسم المشروع':ft2(pr.name,pr.projectName,pr.nameAr,d.projectName,ex.description),
    'اسم الجهة المشرفة':ft2(pr.projectSupervisorEntityAr,d.owner?.name,d.assetOwnerName,data?.supervisor?.partner_organization_name),
    'مدة الرخصة':ft2(wp.duration,ex.duration,d.lastPermitDuration),'تاريخ إصدار الرخصة':ft2(ex.excavationStartDate,d.permitActivationDate,d.permitRequestDate),'تاريخ نهاية الرخصة':ft2(ex.excavationEndDate,d.permitEndDate),
    'حالة الرخصة':ft2(d.permitStatus,d.permitRequesStatus),'طول الرخصة':L!=null?Math.round(L*100)/100:'','عرض المسار':W??'','عمق المسار':D??'','حجم الحفرية':(L!=null&&W!=null&&D!=null)?Math.round(L*W*D*100)/100:'',
    'نوع الحفر':ft2(wp.excavationTypeDescription,ex.excavationTypes),'نوع الخدمة':ft2(d.assetType,ex.excavationTypes),'نوع الخدمة الفرعية':ft2(d.subAssetType,ex.subserviceTypes),'وصف طريقة الحفر':ft2(ex.excavationMethods),
    'المختبر':ft2(d.laboratory?.Laboratory_Name_Ar,d.laboratory?.name,d.laboratory?.company_name_ar),'اسم الشارع':streets,'الحي':hoods,'البلدية':ft2(d.municipality,d.municipalityName,r0.municipality,r0.municipalityName,pr.projectSupervisorEntityAr,r0.governorate,d.owner?.name),
    'وصف العمل':ft2(ex.description,d.workDescription,pr.workDescription),'الجهات الحاضرة':un?(un.length?([...new Set(un.map(x=>ft2(x?.blockingRequestDetailModel?.supervisor?.partner_name,x?.blockingRequestDetailModel?.supervisor?.partnerName,x?.banSupervisor,x?.supervisorName)).filter(Boolean))].join('، ')||'لايوجد'):'لايوجد'):''};
  for(const k of Object.keys(o)){const v=o[k];if(v===''||v==null||v==='[object Object]')delete o[k];}return o;}catch{return {};}};
const permitDetailV2=(role)=>Object.freeze({required:true,cacheable:true,maxConcurrency:48,method:'GET',key:'permitId',path:({permitId})=>`/gateway/prmt-be/V2/api/permit/${encodeURIComponent(permitId)}?isPermit=true`,coordinates:routeCoords,fields:mapPermitDetailFields});
const flowRow=(r)=>{const p=r?.permitDetailModel||{};return {licenseNumber:String(p.requestId||p.permitRequestNumber||r?.requestId||'').trim(),rowId:String(r?.id||''),permitId:String(r?.permitId||p.id||''),flowId:String(r?.id||'')};};
const emergencyRow=(r)=>{const p=r?.permitDetailModel||{};return {licenseNumber:String(r?.permitRequestId||p.requestId||'').trim(),rowId:String(r?.id||''),permitId:String(r?.permitId||'')};};
const ft=(...v)=>{for(const x of v){const t=cellText(x);if(t)return t;}return '';};
const arName=o=>o&&typeof o==='object'?ft(o.nameAr,o.name_ar,o.arabicName,o.name,o.nameEn):ft(o);
/** Compact Arabic-column fields from an emergency detail (kept small: 16k records live in memory until persisted). */
const jparse=v=>{if(typeof v!=='string')return v;try{return JSON.parse(v);}catch{return v;}};
const mapEmergencyFields=(data)=>{const p=data?.permitDetailModel||{};const ex=p.excavationDetails||{};const wp=p.workPath||{};const r=p.tblPermitRoutesDtos||[];const r0=r[0]||{};
  const streets=[...new Set(r.flatMap(x=>{const si=jparse(x.streetInfo);return Array.isArray(si)?si.map(y=>y?.streetName):[];}).map(x=>String(x||'').trim()).filter(Boolean))].join('، ');
  const hoods=[...new Set(r.flatMap(x=>{const n=jparse(x.neighborhood);return Array.isArray(n)?n:[n];}).map(x=>String(x||'').trim()).filter(Boolean))].join('، ');
  const L=r.reduce((a,x)=>a+(Number(x.pathLength)||0),0);
  return {'رقم الرخصة':ft(p.requestId),'اسم المقاول':ft(p.contractor?.name,p.contractor?.applicantContractorName),
    'اسم الجهة المشرفة':ft(data?.supervisor?.partner_organization_name,data?.partner?.partner_organization_name),'اسم المشروع':ft(p.project?.projectName),
    'مدة الرخصة':ft(wp.duration,ex.duration),'تاريخ إصدار الرخصة':ft(ex.excavationStartDate),'تاريخ نهاية الرخصة':ft(ex.excavationEndDate,p.permitEndDate),
    'حالة الرخصة':ft(p.permitStatus?.descAr),'اسم الشارع':streets,'الحي':hoods,'البلدية':ft(r0.governorate),'طول الرخصة':L?Math.round(L*100)/100:ft(wp.pathLength),
    'عرض المسار':ft(r0.pathWidth,wp.pathWidth),'عمق المسار':ft(r0.pathDepth,wp.pathDepth),'نوع الحفر':ft(wp.excavationTypeDescription),'وصف طريقة الحفر':ft(ex.description),
    'سبب الطلب':ft(data?.unblockingReason),'_permitId':ft(data?.permitId,p.id),'_unblockingId':ft(data?.id)};};
const stdNested=(r)=>({rows:Array.isArray(r?.data?.data)?r.data.data:[],totalCount:Number(r?.data?.totalCount||0),totalPages:Number(r?.data?.totalPages||0)});
const encCoords=d=>{const l=(d?.data??d)?.locationInfo;const x=Number(l?.coordinateX),y=Number(l?.coordinateY);return Number.isFinite(x)&&Number.isFinite(y)&&x&&y?{lng:x,lat:y}:null;};
const mapEncFields=d=>{const x=d?.data??d;const ri=x?.reportInfo||{},ei=x?.encroachmentInfo||{},li=x?.locationInfo||{};const t=v=>String(v??'').trim();const pn=ei.permitInfo;const permit=pn==null?'':(typeof pn==='object'?t(pn.requestId||pn.permitNumber||pn.permitRequestNumber||pn.licenseNumber||pn.id):t(pn));
  return {'رقم البلاغ':t(ri.id),'حالة البلاغ':t(ri.status?.nameAr),'تاريخ البلاغ':t(ri.createdAt),'وصف التعدي':t(ei.description),'الأثر':t(ei.impact),'تاريخ التعدي':t(ei.encroachmentDatetime),'الجهة المتعدية':t(ei.encroachmentPartnerName),'رقم الرخصة المرتبطة':permit,'المحافظة':t(li.governorateName),'الحي':t(li.neighborhoodName),'اسم الشارع':t(li.streetName)};};
const std=(r)=>({rows:Array.isArray(r?.data)?r.data:[],totalCount:Number(r?.totalCount??r?.totalElements??r?.total??0),totalPages:Number(r?.totalPages||0)});
/* v0.27.53: V2 permit lists (requests + permits) return totalCount:null / totalPages:0 and page with hasNext. A body without data[] (gateway HTML/error JSON) is a FAILED page (retried), never an empty/last page. */
const stdPermit=(r)=>{if(!r||typeof r!=='object'||!Array.isArray(r.data))throw Object.assign(new Error('BAD_LIST_BODY'),{code:'BAD_LIST_BODY',retry:true});return {rows:r.data,totalCount:Number(r.totalCount||0)||0,totalPages:Number(r.totalPages||0),hasNext:typeof r.hasNext==='boolean'?r.hasNext:undefined};};
/** «طلبات التراخيص» list row (permit-requests page): every request of the Center (all request statuses), one row per request. */
const requestFields=(r)=>{const x=r||{};const t=(...v)=>{for(const y of v){const z=cellText(y);if(z)return z;}return '';};
  return {'رقم الطلب':t(x.requestId),'اسم المشروع':t(x.projectName),'اسم المقاول':t(x.contractorName),'اسم الجهة المشرفة':t(x.supervisorEntityName,x.assetOwnerName),'نوع الرخصة':t(x.permitType),'تصنيف الرخصة':t(x.permitClassification),'النوع الفرعي':t(x.subPermitType),
    'تاريخ الطلب':dateAr(x.permitRequestDate),'حالة الطلب':t(x.status),'تاريخ بدء الحفر':dateAr(x.excavationStartDate),'مدة الرخصة':t(x.duration),'البلدية':t(x.governorate),'نوع الحفر':t(x.excavationType),'_permitId':t(x.id),'_projectId':t(x.projectId),'_segmentId':t(x.segmentId),'_contractorProfileId':t(x.contractorProfileId),'_supervisorProfileId':t(x.supervisorProfileId)};};
const requestRow=(r)=>({licenseNumber:String(r?.requestId||'').trim(),rowId:String(r?.id||''),permitId:String(r?.id||''),fields:requestFields(r)});
const listPost=(path,pageBase,sort,extra,pageSizes=[200,100,50,20,8])=>({method:'POST',path,pageBase,pageSizes,maxConcurrency:24,timeoutMs:60000,body:({page,pageSize})=>({page,pageSize,sort,...extra}),parse:std});
const sources=Object.freeze({
  /* v0.27.52: the Center merged the owner/coordinator permit lists into ONE list (POST /V2/api/permit/list, no role, no totalCount, hasNext paging, max pageSize 100).
     The source id stays 'v2-permits-owner' so stored journals, sheets and the platform cards keep working; it now means "all V2 permits". */
  ownerV2:Object.freeze({id:'v2-permits-owner',feature:5,label:'التراخيص المطورة',kind:'permit',authContext:'role:SUPERVISOR:permit',...listPost('/gateway/prmt-be/V2/api/permit/list',0,['permitStartDate,DESC','requestId,DESC'],{permitRequestStatus:null,permitStatus:null,search:'',isApproved:true},[100,50,20,8]),parse:stdPermit,noTotal:true,maxConcurrency:6,timeoutMs:150000,row:permitRow,detail:permitDetailV2()}),
  /* v0.27.53: «طلبات التراخيص» = permit-requests page (same endpoint, NO isApproved). A separate feature (15) with its own job, card and store; list rows only (no detail, no classification). */
  permitReqV2:Object.freeze({id:'v2-permit-requests',feature:15,label:'طلبات التراخيص',kind:'request',authContext:'role:SUPERVISOR:permit',...listPost('/gateway/prmt-be/V2/api/permit/list',0,['permitStartDate,DESC','requestId,DESC'],{permitRequestStatus:null,permitStatus:null,search:''},[100,50,20,8]),parse:stdPermit,noTotal:true,maxConcurrency:4,timeoutMs:90000,row:requestRow}),
  legacy:Object.freeze({id:'v1-permits',feature:5,label:'Legacy',kind:'permit',authContext:'api:v1:permit',...listPost('/gateway/prmt-be/api/v1/permit/list',1,['excavationStartDate,DESC'],{status:12}),row:permitRow,
    // legacy list rows omit coordinates: detail by permitId is required for classification
    detail:Object.freeze({required:true,cacheable:true,method:'GET',key:'permitId',path:({permitId})=>`/gateway/prmt-be/V2/api/permit/${encodeURIComponent(permitId)}?isPermit=true`,fallbackPath:({permitId})=>`/gateway/prmt-be/api/v1/permit/${encodeURIComponent(permitId)}`,coordinates:routeCoords,fields:mapPermitDetailFields})}),
  emergency:Object.freeze({id:'emergency-unblocking',feature:6,label:'Emergency',kind:'emergency',authContext:'emergency',method:'POST',path:'/gateway/prmt-be/V2/api/unblocking/permit/list',pageBase:1,pageSizes:[50,20,8],
    body:({page,pageSize})=>({page,pageSize,sort:['permitUnblockingStatusId,ASC'],unBlockingId:null,projectName:null,ownerPartner:null,contractorProfileId:null,intersectionType:null,permitId:null,streetName:null,submissionStartDate:null,submissionEndDate:null,governorate:null,neighborhood:null,permitType:1,permitUnblockingStatusId:null}),
    parse:std,row:emergencyRow,
    // list rows carry permitDetailModel=null -> coordinates only in the detail; one detail per unique permitId
    detail:Object.freeze({required:true,cacheable:true,maxConcurrency:48,method:'GET',key:'permitId',requestKey:'rowId',fields:mapEmergencyFields,path:({rowId})=>`/gateway/prmt-be/V2/api/unblocking/permit/${encodeURIComponent(rowId)}`,
      coordinates:d=>{const r=d?.permitDetailModel?.tblPermitRoutesDtos?.[0];const x=Number(r?.xCoordinate),y=Number(r?.yCoordinate);return Number.isFinite(x)&&Number.isFinite(y)&&x&&y?{lng:x,lat:y}:null;}}),
    maxConcurrency:24,timeoutMs:90000}),
  mgmtOwner:Object.freeze({id:'v2-management-owner',feature:3,label:'Management Owner',kind:'flow',authContext:'role:SUPERVISOR:flow',...listPost('/gateway/prmt-be/V2/api/flow/list?role=SUPERVISOR',0,['addedDate,DESC'],{}),row:flowRow,detail:Object.freeze({required:true,method:'GET',key:'flowId',path:({flowId})=>`/gateway/prmt-be/V2/api/flow/${encodeURIComponent(flowId)}?role=SUPERVISOR`})}),
  mgmtCoordinator:Object.freeze({id:'v2-management-supervisory',feature:3,label:'Management Supervisory',kind:'flow',authContext:'role:PERMIT_CLOSURE_SUPERVISOR:flow',...listPost('/gateway/prmt-be/V2/api/flow/list?role=PERMIT_CLOSURE_SUPERVISOR',0,['addedDate,DESC'],{}),row:flowRow,detail:Object.freeze({required:true,method:'GET',key:'flowId',path:({flowId})=>`/gateway/prmt-be/V2/api/flow/${encodeURIComponent(flowId)}?role=PERMIT_CLOSURE_SUPERVISOR`})}),
  mgmtLegacy:Object.freeze({id:'v1-management',feature:3,label:'Management Legacy',kind:'flow',authContext:'api:v1:flow',...listPost('/gateway/prmt-be/api/v1/flow/list',1,['addedDate,DESC'],{}),row:flowRow,detail:Object.freeze({required:false})}),
  encMy:Object.freeze({id:'enc-my',feature:8,label:'My reports',kind:'encroachment',authContext:'encroachments',method:'GET',pageBase:1,pageSizes:[100,50,20],
    query:({page,pageSize})=>`size=${pageSize}&page=${page}&sort=&partnerProfileId=&encroachmentPartnerProfileId=&governorateId=&neighborhoodId=&streetId=&statusId=`,path:'/gateway/encroachments-be/api/report/browse/MY_REPORTS',parse:stdNested,row:r=>({licenseNumber:String(r?.reportNumber||'').trim(),rowId:String(r?.reportNumber||''),permitId:''}),detail:Object.freeze({required:true,method:'GET',key:'rowId',fields:mapEncFields,coordinates:encCoords,path:({rowId})=>`/gateway/encroachments-be/api/report/details/${encodeURIComponent(rowId)}`})}),
  encPartner:Object.freeze({id:'enc-partner',feature:8,label:'Partner reports',kind:'encroachment',authContext:'encroachments',method:'GET',pageBase:1,pageSizes:[100,50,20],
    query:({page,pageSize})=>`size=${pageSize}&page=${page}&sort=&partnerProfileId=&encroachmentPartnerProfileId=&governorateId=&neighborhoodId=&streetId=&statusId=`,path:'/gateway/encroachments-be/api/report/browse/PARTNER_REPORTS',parse:stdNested,row:r=>({licenseNumber:String(r?.reportNumber||'').trim(),rowId:String(r?.reportNumber||''),permitId:''}),detail:Object.freeze({required:true,method:'GET',key:'rowId',fields:mapEncFields,coordinates:encCoords,path:({rowId})=>`/gateway/encroachments-be/api/report/details/${encodeURIComponent(rowId)}`})})
});
const features=Object.freeze({3:['mgmtOwner','mgmtCoordinator','mgmtLegacy'],5:['ownerV2','legacy'],6:['emergency'],7:['ownerV2','legacy'],8:['encMy','encPartner'],15:['permitReqV2']});
/** Build the HTTP request for one list page of a source. */
function buildListRequest(src,page,pageSize){
  if(src.method==='GET')return {method:'GET',url:`${src.path}?${src.query({page,pageSize})}`};
  return {method:'POST',url:src.path,body:src.body({page,pageSize})};
}
function buildDetailRequest(src,ref){return {method:'GET',url:src.detail.path(ref)};}
const api={mapPermitDetailFields,cellText,sources,features,buildListRequest,buildDetailRequest,sourcesForFeature:f=>(features[f]||[]).map(k=>({key:k,...sources[k]}))};
root.RasidVNext=Object.assign(root.RasidVNext||{},{registry:api});
if(typeof module!=='undefined'&&module.exports)module.exports=api;
})(typeof globalThis!=='undefined'?globalThis:this);
