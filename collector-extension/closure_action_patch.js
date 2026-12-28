(()=>{
'use strict';
if(globalThis.__RASID_CLOSURE_ACTION_BACKGROUND_V4__)return;
globalThis.__RASID_CLOSURE_ACTION_BACKGROUND_V4__=true;

const ACTION_TYPE='PLATFORM_CLOSURE_ACTION_EXECUTE';
const RESULT_TYPE='PLATFORM_CLOSURE_ACTION_RESULT';
const actionRuns=new Map();
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const safe=v=>String(v??'').trim();
const norm=v=>safe(v).normalize('NFKD').replace(/[\u064B-\u065F\u0670ـ]/g,'').replace(/[أإآٱ]/g,'ا').replace(/ى/g,'ي').replace(/ة/g,'ه').replace(/\s+/g,' ').trim().toLowerCase();
const supervisor=s=>/تحت معالج[هة] الجه[هة] (?:المشرف[هة]|الاشرافي[هة])/u.test(norm(s));
const owner=s=>norm(s).includes(norm('تحت معالجة الجهة المالكة'));
const centerReview=s=>norm(s).includes(norm('تحت معالجة المركز'))||norm(s).includes('waiting ripc review');

function validateAttachments(items){const list=Array.isArray(items)?items:[];if(list.length>8)throw new Error('الحد الأعلى 8 مرفقات لكل إجراء.');let total=0;const allowed=new Set(['application/pdf','image/png','image/jpeg']);return list.map(item=>{const name=safe(item?.name),type=safe(item?.type).toLowerCase(),size=Math.max(0,Number(item?.size)||0),base64=safe(item?.base64);const ext=(name.split('.').pop()||'').toLowerCase(),extOk=['pdf','png','jpg','jpeg'].includes(ext),mimeOk=!type||allowed.has(type);if(!name||!base64||!extOk||!mimeOk)throw new Error(`المرفق «${name||'غير مسمى'}» غير مدعوم. المسموح PDF / PNG / JPEG فقط.`);if(size>10*1024*1024)throw new Error(`المرفق «${name}» أكبر من 10 MB.`);total+=size;return {name,type:type||({'pdf':'application/pdf','png':'image/png','jpg':'image/jpeg','jpeg':'image/jpeg'}[ext]),size,base64};}).map((x,i,arr)=>{if(i===arr.length-1&&total>25*1024*1024)throw new Error('إجمالي المرفقات أكبر من 25 MB.');return x;});}
async function executeCenterApiInSession(operation,params){
  const tabs=await chrome.tabs.query({url:'https://es.ripc.gov.sa/*'});
  const candidates=tabs.filter(t=>Number.isInteger(t.id)&&t.status==='complete');
  let lastFailure=null;
  for(const tab of candidates){
    try{
      const r=await chrome.scripting.executeScript({
        target:{tabId:tab.id,allFrames:false},
        world:'MAIN',
        func:async (op,args)=>{
          if(typeof window.__RASID_CENTER_API_EXECUTE__!=='function')return {ok:false,code:'CENTER_API_EXECUTOR_MISSING',error:'محرك API الخلفي غير محمل في جلسة المركز.'};
          return await window.__RASID_CENTER_API_EXECUTE__(op,args);
        },
        args:[operation,params||{}]
      });
      const result=r?.[0]?.result;
      if(result?.ok)return {...result,centerTabId:tab.id};
      // v0.27.79: a stale/expired Center tab must not block a healthier one that is
      // also open. Previously the first candidate tab's failure (e.g. HTTP 401 from
      // an old/expired session) was returned immediately, so a second, freshly
      // logged-in tab was never even tried. Now every open Center tab is tried in
      // turn, and the last failure is only surfaced once none of them worked.
      if(result)lastFailure={...result,centerTabId:tab.id};
      // v0.27.107: a decision may already have reached the Center when its request fails, so try another
      // tab only when this one was refused for its session; never re-send after a timeout or network error.
      if(operation==='closure.decision.submit'&&result&&!(result.httpStatus===401||/AUTH|EXECUTOR_MISSING/.test(String(result.code||''))))return lastFailure;
    }catch{}
  }
  return lastFailure||{ok:false,code:'CENTER_SESSION_TAB_REQUIRED',error:'لا توجد جلسة مركز جاهزة للعمل بالخلفية. افتح المركز وسجل الدخول مرة واحدة فقط.'};
}
function flowData(payload){return payload?.data??payload??{};}
function nestedText(value,keys){const data=flowData(value),queue=[data],seen=new Set();while(queue.length){const item=queue.shift();if(!item||typeof item!=='object'||seen.has(item))continue;seen.add(item);for(const key of keys){const v=item?.[key];if(typeof v==='string'&&safe(v))return safe(v);if(v&&typeof v==='object'){const x=safe(v.descAr||v.nameAr||v.descriptionAr||v.statusMsgAr);if(x)return x;}}for(const v of Object.values(item))if(v&&typeof v==='object')queue.push(v);}return'';}
function flowStatus(payload){return nestedText(payload,['closureRequestStatus','closureRequestStatusJson','requestStatus','status','requestStatusAfterAction']);}
function flowReason(payload){return nestedText(payload,['returnReason','returnReasonName','rejectionReason','centerReason','reason']);}
function closureCode(payload){const d=flowData(payload);const j=d?.closureRequestStatusJson?.code;const n=Number(/^\d+$/.test(String(j??''))?j:d?.closureRequestStatus);return Number.isFinite(n)?n:0;}
function decisionFromStatus(status){const s=norm(status);if(/معاد|اعاده|اعيد|مرفوض|رفض/u.test(s))return'مرفوض';if(/مقبول|تم القبول|مغلق/u.test(s))return'مقبول';return'';}
function normalizedFlow(result,permitClosureRequestId,licenseNumber){const payload=result?.payload??result?.data??result,closureStatus=flowStatus(payload),data=flowData(payload),maker=norm(data?.activePersona?.makerUser);return {ok:Boolean(result?.ok),closureStatus:closureStatus||(maker==='owner'?'تحت معالجة الجهة المالكة':maker==='supervisor'?'تحت معالجة الجهة المشرفة':''),centerReason:flowReason(payload),closureOrderNumber:safe(permitClosureRequestId),licenseNumber:safe(licenseNumber),decision:decisionFromStatus(closureStatus),pageRead:false,payload};}
async function readFlowInSession(permitClosureRequestId,licenseNumber){const result=await executeCenterApiInSession('closure.flow.read',{permitClosureRequestId});if(!result?.ok)throw Object.assign(new Error(safe(result?.error)||'تعذر قراءة طلب الإغلاق عبر API؛ لم يتم تنفيذ أي قرار.'),{code:safe(result?.code)||'CENTER_FLOW_READ_FAILED',centerResponse:result});return normalizedFlow(result,permitClosureRequestId,licenseNumber);}
function terminalResult(center,requestedDecision,requestId){const centerDecision=decisionFromStatus(center?.closureStatus)||safe(center?.decision);if(!centerDecision)return null;return {ok:true,requestId,reconciled:true,alreadyApplied:centerDecision===requestedDecision,centerStateChanged:centerDecision!==requestedDecision,requestedDecision,decision:centerDecision,centerDecision,currentStatus:safe(center?.closureStatus),centerStatus:safe(center?.closureStatus),centerReason:safe(center?.centerReason),permitClosureRequestId:safe(center?.closureOrderNumber),licenseNumber:safe(center?.licenseNumber),source:'closure-flow-read-api',pageRead:false,centerApplied:true};}
async function runCenterAction(msg){
  const requestId=safe(msg?.requestId)||`CLOSURE-${Date.now()}-${Math.random().toString(36).slice(2,8)}`;
  const decision=safe(msg?.decision),licenseNumber=safe(msg?.licenseNumber),rejectionReason=safe(msg?.rejectionReason);
  if(!['مقبول','مرفوض'].includes(decision))return {ok:false,requestId,error:'لا يتم إرسال هذا النوع من المعالجة إلى المركز.',code:'UNSUPPORTED_DECISION'};
  if(!/^\d+$/.test(licenseNumber))return {ok:false,requestId,error:'رقم الرخصة غير متوفر أو غير صالح.',code:'INVALID_LICENSE_NUMBER'};
  if(decision==='مرفوض'&&!rejectionReason)return {ok:false,requestId,error:'سبب الرفض مطلوب لإعادة الطلب في المركز.',code:'REJECTION_REASON_REQUIRED'};
  let attachments;try{attachments=validateAttachments(msg?.attachments);}catch(e){return {ok:false,requestId,error:String(e?.message||e),code:'INVALID_ATTACHMENT'};}
  try{
    const permitClosureRequestId=safe(msg?.permitClosureRequestId);
    if(!/^\d+$/.test(permitClosureRequestId))return {ok:false,requestId,error:'رقم أمر الإغلاق الحالي غير متوفر أو غير صالح؛ لم يتم تنفيذ أي قرار.',code:'INVALID_CLOSURE_REQUEST_ID'};
    const before=await readFlowInSession(permitClosureRequestId,licenseNumber);
    const terminalBefore=terminalResult(before,decision,requestId);
    if(terminalBefore)return terminalBefore;
    if(centerReview(before.closureStatus)){
      return {
        ok:true,requestId,intermediate:true,ownerAccepted:true,alreadyApplied:true,
        requestedDecision:decision,decision:'',centerDecision:'',
        currentStatus:safe(before.closureStatus),centerStatus:safe(before.closureStatus),
        centerReason:safe(before.centerReason),permitClosureRequestId:safe(before.closureOrderNumber),
        licenseNumber:safe(before.licenseNumber)||licenseNumber,
        source:'shared-feature4-reader-center-processing'
      };
    }
    const ownerStage=owner(before.closureStatus);
    if(!ownerStage&&!supervisor(before.closureStatus))return {ok:false,requestId,error:`حالة الطلب في المركز «${safe(before.closureStatus)||'غير محددة'}» ليست تحت معالجة الجهة المالكة أو الجهة المشرفة؛ لم يتم تنفيذ أي قرار.`,code:'CENTER_STATE_CHANGED',centerStatus:before.closureStatus};
    const reject=decision==='مرفوض';
    if(ownerStage&&attachments.length)return {ok:false,requestId,error:'قرار الجهة المالكة لا يدعم المرفقات؛ لم يتم تنفيذ أي قرار.',code:'OWNER_ATTACHMENT_UNSUPPORTED',centerStatus:before.closureStatus};
    // Owner acceptance requires the user's own rating (3 criteria, 1..5). No defaults are ever sent.
    // The Center's return form is the same for the owner and the supervising body (actionType 3 with a reason), without a rating.
    let ratings;
    if(ownerStage&&!reject){
      const raw=Array.isArray(msg?.ratings)?msg.ratings:[];
      const byId=new Map(raw.map(x=>[Number(x?.permitRateId),Number(x?.rate)]));
      const okAll=[1,2,3].every(id=>Number.isInteger(byId.get(id))&&byId.get(id)>=1&&byId.get(id)<=5);
      if(!okAll)return {ok:false,requestId,error:'تقييم المقاول (3 معايير من 1 إلى 5) مطلوب لقبول الجهة المالكة؛ لم يتم تنفيذ أي قرار.',code:'OWNER_RATINGS_REQUIRED',centerStatus:before.closureStatus};
      ratings=[1,2,3].map(id=>({permitRateId:id,rate:byId.get(id)}));
    }
    // 1) upload attachments first (supervisor contract: upload-files -> attachmentFileIds).
    let attachmentFileIds=[];
    if(attachments.length){
      const up=await executeCenterApiInSession('closure.attachment.upload',{permitClosureRequestId,files:attachments});
      const rows=Array.isArray(up?.payload?.data)?up.payload.data:[];
      const okRows=rows.filter(x=>safe(x?.documentMetaNo)&&safe(x?.documentName)&&String(x?.status||'').toUpperCase()==='SAVED');
      if(!up?.ok||okRows.length!==attachments.length)return {ok:false,requestId,error:`فشل رفع المرفقات إلى المركز؛ لم يتم تنفيذ القرار. ${safe(up?.error)}`.trim(),code:'ATTACHMENT_UPLOAD_FAILED',centerStatus:safe(before.closureStatus),permitClosureRequestId,licenseNumber};
      attachmentFileIds=okRows.map(x=>`${safe(x.documentMetaNo)}=${safe(x.documentName)}=addition`);
    }
    // 2) execute the learned decision contract.
    const sent=await executeCenterApiInSession('closure.decision.submit',{permitClosureRequestId,actionType:reject?'3':'1',returnReasonIds:reject?'26':'',returnReason:reject?rejectionReason:'',attachmentFileIds,ratings});
    let after;
    if(!sent?.ok){
      // never trust a failed/unknown response blindly: re-read the Center before reporting.
      try{after=await readFlowInSession(permitClosureRequestId,licenseNumber);}catch{}
      const moved=after&&terminalResult(after,decision,requestId);
      if(moved)return moved;
      if(ownerStage&&!reject&&after&&(centerReview(after.closureStatus)||supervisor(after.closureStatus)))return {ok:true,requestId,intermediate:true,ownerAccepted:true,ownerStage:true,ratings,requestedDecision:decision,decision:'',centerDecision:'',currentStatus:safe(after.closureStatus),centerStatus:safe(after.closureStatus),centerReason:safe(after.centerReason),permitClosureRequestId,licenseNumber,submitted:true,source:'owner-learned-changeStatus+flow-reread'};
      // Shown only after a refusal: the Center lists what this account may do on this request.
      const actions=flowData(before.payload)?.activePersona?.actions,need=reject?'REJECT_REQUEST_CLOUSRE':'ACCEPT_REQUEST_CLOUSRE';
      const hint=Array.isArray(actions)&&!actions.includes(need)?` المركز لا يعرض لحسابك صلاحية ${reject?'إعادة':'قبول'} هذا الطلب.`:'';
      return {...sent,ok:false,requestId,error:`${safe(sent?.error)||'تعذر تنفيذ القرار في المركز.'}${hint}`,centerStatus:safe(after?.closureStatus||before.closureStatus),permitClosureRequestId,licenseNumber};
    }
    await sleep(900);
    after=await readFlowInSession(permitClosureRequestId,licenseNumber);
    const movedTo=safe(after?.closureStatus),code=closureCode(after?.payload);
    const base={requestId,requestedDecision:decision,currentStatus:movedTo,centerStatus:movedTo,centerReason:safe(after?.centerReason),permitClosureRequestId:safe(after?.closureOrderNumber)||permitClosureRequestId,licenseNumber:safe(after?.licenseNumber)||licenseNumber,submitted:true,pageVerified:true,pageRead:false,attachmentFileIds,httpStatus:sent.httpStatus};
    if(ownerStage&&!reject){
      if(centerReview(movedTo)||supervisor(movedTo))return {ok:true,...base,intermediate:true,ownerAccepted:true,ownerStage:true,ratings,decision:'',centerDecision:'',message:`تم قبول طلب اغلاق الرخصة رقم ${licenseNumber} وتم احالتها الى المركز`,source:'owner-learned-changeStatus+flow-reread'};
      return {ok:false,...base,error:`تم إرسال قبول الجهة المالكة لكن لم يثبت انتقال الطلب إلى المركز؛ الحالة الحالية «${movedTo||'غير محددة'}».`,code:'OWNER_STAGE_UNVERIFIED'};
    }
    const finalDecision=decisionFromStatus(movedTo)||(code===7?'مقبول':code===16||(ownerStage&&(code===12||code===19))?'مرفوض':'');
    if(finalDecision===decision){
      return {ok:true,...base,ownerStage,decision,centerDecision:decision,centerApplied:true,alreadyApplied:false,closureStatusCode:code,
        message:reject?`تم إعادة طلب اغلاق الرخصة رقم ${licenseNumber} إلى المقاول لتصحيح الملاحظات : "${rejectionReason}"`:`تم قبول طلب اغلاق الرخصة رقم ${licenseNumber} وتم اغلاق الرخصة`,
        source:'closure-changeStatus+flow-reread'};
    }
    return {ok:false,...base,error:`تم إرسال القرار لكن حالة الطلب بعد إعادة القراءة «${movedTo||'غير محددة'}» لا تطابق القرار المطلوب؛ لم تُحدَّث راصد.`,code:ownerStage?'OWNER_STAGE_UNVERIFIED':'SUPERVISOR_DECISION_UNVERIFIED',closureStatusCode:code};
  }catch(e){return {ok:false,requestId,error:String(e?.message||e),code:String(e?.code||'CENTER_ACTION_FAILED'),centerResponse:e?.centerResponse||null};}
}
async function executeOnce(msg){const requestId=safe(msg?.requestId)||`CLOSURE-${Date.now()}-${Math.random().toString(36).slice(2,8)}`;const existing=actionRuns.get(requestId);if(existing)return existing.promise||existing.result;const record={createdAt:Date.now(),promise:null,result:null};record.promise=runCenterAction({...msg,requestId}).then(result=>{record.result=result;record.promise=null;return result;}).catch(e=>{const result={ok:false,requestId,error:String(e?.message||e),code:'CENTER_ACTION_FAILED'};record.result=result;record.promise=null;return result;});actionRuns.set(requestId,record);for(const [id,x] of actionRuns)if(Date.now()-Number(x.createdAt||0)>10*60*1000)actionRuns.delete(id);return record.promise;}
async function deliverResult(sender,requestId,result){const tabId=Number(sender?.tab?.id);if(!Number.isInteger(tabId))return false;try{await chrome.tabs.sendMessage(tabId,{type:RESULT_TYPE,requestId,result});return true;}catch{return false;}}
chrome.runtime.onMessage.addListener((msg,sender,sendResponse)=>{if(msg?.type!==ACTION_TYPE)return;const requestId=safe(msg?.requestId)||`CLOSURE-${Date.now()}-${Math.random().toString(36).slice(2,8)}`;try{sendResponse({ok:true,accepted:true,pending:true,requestId});}catch{}executeOnce({...msg,requestId}).then(result=>deliverResult(sender,requestId,result)).catch(e=>deliverResult(sender,requestId,{ok:false,requestId,error:String(e?.message||e),code:'CENTER_ACTION_FAILED'}));return false;});
Object.defineProperty(globalThis,'RasidClosureActionBackground',{configurable:true,enumerable:false,value:{version:'0.27.108',ACTION_TYPE,RESULT_TYPE,executeOnce}});
})();
