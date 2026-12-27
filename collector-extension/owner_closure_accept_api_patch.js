(()=>{
'use strict';
if(window.__RASID_OWNER_CLOSURE_ACCEPT_API_02649__)return;
window.__RASID_OWNER_CLOSURE_ACCEPT_API_02649__=true;

let ephemeralXAuthorization='';
const safe=v=>String(v??'').trim();
const norm=v=>safe(v).normalize('NFKD').replace(/[\u064B-\u065F\u0670ـ]/g,'').replace(/[أإآٱ]/g,'ا').replace(/ى/g,'ي').replace(/ة/g,'ه').replace(/\s+/g,' ').trim().toLowerCase();
const sleep=ms=>new Promise(r=>setTimeout(r,ms));

function captureHeader(k,v){
  try{if(/^x-authorization$/i.test(String(k||''))&&safe(v))ephemeralXAuthorization=safe(v);}catch{}
}

try{
  const XHR=window.XMLHttpRequest;
  if(XHR?.prototype){
    const previous=XHR.prototype.setRequestHeader;
    XHR.prototype.setRequestHeader=function(k,v){captureHeader(k,v);return previous.call(this,k,v);};
  }
}catch{}

try{
  const previousFetch=window.fetch;
  window.fetch=async function(input,init={}){
    try{
      const h=input instanceof Request?input.headers:init?.headers;
      if(h instanceof Headers)captureHeader('X-Authorization',h.get('X-Authorization')||h.get('x-authorization'));
      else if(Array.isArray(h)){for(const [k,v] of h)captureHeader(k,v);}
      else if(h&&typeof h==='object'){for(const [k,v] of Object.entries(h))captureHeader(k,v);}
    }catch{}
    return previousFetch.apply(this,arguments);
  };
}catch{}

function authHeaders(){
  return {'Accept':'application/json, text/plain, */*','Content-Type':'application/json','X-Authorization':ephemeralXAuthorization};
}

async function waitForAuthorization(timeout=12000){
  const started=Date.now();
  while(Date.now()-started<timeout){
    if(ephemeralXAuthorization)return true;
    await sleep(250);
  }
  return false;
}

function flowStatus(payload){
  const data=payload?.data??payload??{};
  const direct=[
    data?.closureRequestStatus?.descAr,
    data?.closureRequestStatusJson?.descAr,
    data?.requestStatus?.descAr,
    data?.status?.descAr,
    data?.closureRequestStatus,
    data?.requestStatus
  ];
  for(const x of direct){
    if(typeof x==='string'&&safe(x))return safe(x);
  }
  try{
    const changes=Array.isArray(data?.changeLog)?data.changeLog:[];
    if(changes.length){
      const last=changes[changes.length-1];
      const s=safe(last?.requestStatus?.descAr||last?.requestStatusAfterAction);
      if(s)return s;
    }
  }catch{}
  return '';
}

function isOwnerFlow(payload){
  const data=payload?.data??payload??{};
  const status=flowStatus(payload);
  if(norm(status).includes(norm('تحت معالجة الجهة المالكة')))return true;
  const maker=norm(data?.activePersona?.makerUser);
  const actions=Array.isArray(data?.activePersona?.actions)?data.activePersona.actions.map(x=>safe(x).toUpperCase()):[];
  return maker==='owner'&&actions.includes('ACCEPT_REQUEST_CLOUSRE');
}

async function readFlow(permitClosureRequestId){
  const id=safe(permitClosureRequestId);
  if(!/^\d+$/.test(id))return {ok:false,error:'رقم أمر الإغلاق غير صالح.',code:'INVALID_CLOSURE_REQUEST_ID'};
  if(!await waitForAuthorization())return {ok:false,error:'لم يتم التقاط جلسة المركز. افتح صفحة طلبات الإغلاق في المركز ثم أعد المحاولة.',code:'OWNER_AUTH_UNAVAILABLE'};
  try{
    const response=await fetch(`/gateway/prmt-be/V2/api/flow/${encodeURIComponent(id)}`,{
      method:'GET',credentials:'include',cache:'no-store',headers:authHeaders()
    });
    const text=await response.text();
    let payload=null;try{payload=text?JSON.parse(text):null;}catch{}
    if(!response.ok)return {ok:false,error:safe(payload?.statusMsgAr||payload?.statusMsgEn)||`HTTP ${response.status}`,code:'OWNER_FLOW_READ_FAILED',httpStatus:response.status};
    return {ok:true,payload,status:flowStatus(payload),ownerStage:isOwnerFlow(payload)};
  }catch(e){return {ok:false,error:safe(e?.message)||'تعذر قراءة طلب الإغلاق من المركز.',code:'OWNER_FLOW_READ_FAILED'};}
}

async function acceptOwnerClosure(permitClosureRequestId){
  const id=safe(permitClosureRequestId);
  if(!/^\d+$/.test(id))return {ok:false,error:'رقم أمر الإغلاق غير صالح.',code:'INVALID_CLOSURE_REQUEST_ID'};
  if(!await waitForAuthorization())return {ok:false,error:'لم يتم التقاط جلسة المركز. افتح صفحة طلبات الإغلاق في المركز ثم أعد المحاولة.',code:'OWNER_AUTH_UNAVAILABLE'};
  const body={
    permitClosureRequestId:id,
    actionType:'1',
    isWorkNeedForCorrection:false,
    returnReasonIds:'',
    returnReason:'',
    attachmentFileIds:[],
    supervisorProfileId:'',
    supervisorPolygonMapIds:[],
    permitRateRequestDtos:[
      {permitRateId:1,rate:4},
      {permitRateId:2,rate:4},
      {permitRateId:3,rate:4}
    ]
  };
  try{
    const response=await fetch('/gateway/prmt-be/V2/api/flow/closure/changeStatus',{
      method:'POST',credentials:'include',cache:'no-store',headers:authHeaders(),body:JSON.stringify(body)
    });
    const text=await response.text();
    let payload=null;try{payload=text?JSON.parse(text):null;}catch{}
    const apiOk=response.ok&&String(payload?.statusCode||'').toUpperCase()==='OK';
    if(!apiOk)return {ok:false,error:safe(payload?.statusMsgAr||payload?.statusMsgEn)||`HTTP ${response.status}`,code:'OWNER_API_REJECTED',httpStatus:response.status};
    return {ok:true,submitted:true,pageVerified:false,ownerStage:true,ownerAccepted:true,permitClosureRequestId:id,source:'owner-learned-changeStatus-api-direct',apiData:payload?.data??null};
  }catch(e){return {ok:false,error:safe(e?.message)||'تعذر تنفيذ قبول الجهة المالكة.',code:'OWNER_API_FAILED'};}
}

const original=window.__RASID_EXECUTE_CLOSURE_ACTION__;
if(typeof original==='function'){
  Object.defineProperty(window,'__RASID_EXECUTE_CLOSURE_ACTION__',{configurable:true,enumerable:false,value:async function(input={}){
    const decision=safe(input?.decision),id=safe(input?.permitClosureRequestId);
    if(decision==='مقبول'&&/^\d+$/.test(id)){
      const flow=await readFlow(id);
      if(flow?.ok&&flow?.ownerStage){
        const api=await acceptOwnerClosure(id);
        return api?.ok?{...api,requestId:safe(input?.requestId),licenseNumber:safe(input?.licenseNumber),centerStatus:flow.status||'تحت معالجة الجهة المالكة'}:api;
      }
      if(!flow?.ok&&flow?.code==='OWNER_AUTH_UNAVAILABLE')return flow;
    }
    try{
      return await original(input);
    }catch(e){
      const code=safe(e?.code||'CENTER_ACTION_FAILED');
      if(decision==='مقبول'&&/^\d+$/.test(id)&&['CENTER_ACTION_NOT_AVAILABLE','CENTER_PAGE_UNAVAILABLE','CENTER_CONFIRM_DIALOG_NOT_FOUND'].includes(code)){
        const api=await acceptOwnerClosure(id);
        if(api?.ok)return {...api,requestId:safe(input?.requestId),licenseNumber:safe(input?.licenseNumber)};
      }
      return {ok:false,error:safe(e?.message)||'تعذر تنفيذ الإجراء في المركز.',code};
    }
  }});
}

Object.defineProperty(window,'__RASID_OWNER_CLOSURE_ACCEPT_API__',{configurable:true,enumerable:false,value:acceptOwnerClosure});
Object.defineProperty(window,'__RASID_OWNER_CLOSURE_FLOW_READ__',{configurable:true,enumerable:false,value:readFlow});
})();
