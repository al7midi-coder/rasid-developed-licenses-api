(()=>{
'use strict';
if(globalThis.__RASID_CENTER_LICENSE_READER_V02640__)return;
globalThis.__RASID_CENTER_LICENSE_READER_V02640__=true;

const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const safe=v=>String(v??'').trim();
const norm=v=>safe(v).normalize('NFKD').replace(/[\u064B-\u065F\u0670ـ]/g,'').replace(/[أإآٱ]/g,'ا').replace(/ى/g,'ي').replace(/ة/g,'ه').replace(/\s+/g,' ').trim().toLowerCase();
const pending=new Map();

function isTerminalStatus(v){const s=norm(v);return /مقبول|تم القبول|معاد|اعاده|اعيد|مرفوض|رفض|مغلق/u.test(s)}
function decisionFromStatus(v){const s=norm(v);if(/معاد|اعاده|اعيد|مرفوض|رفض/u.test(s))return'مرفوض';if(/مقبول|تم القبول|مغلق/u.test(s))return'مقبول';return''}

chrome.runtime.onMessage.addListener((msg,_sender,_sendResponse)=>{
  if(msg?.type!=='DIRECT_API_EVENT')return;
  const ev=msg.event||{},id=safe(ev.targetLookupRequestId),p=pending.get(id);
  if(!p)return;
  if(ev.type==='target-lookup-done'){pending.delete(id);clearTimeout(p.timer);p.resolve(ev);return;}
  if(ev.type==='target-lookup-error'){pending.delete(id);clearTimeout(p.timer);p.reject(new Error(safe(ev.error)||'تعذر قراءة بيانات الرخصة من المركز.'));}
});

async function waitLoaded(tabId,timeout=30000){
  const started=Date.now();
  while(Date.now()-started<timeout){const tab=await chrome.tabs.get(Number(tabId));if(tab?.status==='complete')return tab;await sleep(250)}
  throw new Error('انتهت مهلة تحميل صفحة المركز.');
}
async function waitAngular(tabId,timeout=10000){
  const started=Date.now();
  while(Date.now()-started<timeout){
    try{const r=await chrome.scripting.executeScript({target:{tabId:Number(tabId),allFrames:false},world:'MAIN',func:()=>({text:(document.body?.innerText||'').trim(),ready:document.readyState})});if((r?.[0]?.result?.text||'').length>120)return r[0].result;}catch{}
    await sleep(350);
  }
  return null;
}
async function makeTab(active=false){
  if(typeof createDedicatedCenterTab_==='function'){const t=await createDedicatedCenterTab_(`shared-reader:${Date.now()}`,{active:Boolean(active)});if(t?.id)return t;}
  const t=await chrome.tabs.create({url:'https://es.ripc.gov.sa/ripc-main/#/registration/otp',active:Boolean(active)});await waitLoaded(t.id,30000);return t;
}
async function ensureReader(tabId){
  await waitLoaded(tabId,30000);
  try{await chrome.scripting.executeScript({target:{tabId:Number(tabId),allFrames:false},world:'ISOLATED',files:['target_lookup_relay.js']});}catch{}
  try{await chrome.scripting.executeScript({target:{tabId:Number(tabId),allFrames:false},world:'MAIN',files:['passive_inject.js']});}catch{}
  const r=await chrome.scripting.executeScript({target:{tabId:Number(tabId),allFrames:false},world:'MAIN',func:()=>({lookup:typeof window.__RASID_TARGET_LICENSE_LOOKUP__==='function'})});
  if(!r?.[0]?.result?.lookup)throw new Error('محرك Feature 4 غير محمل في صفحة المركز.');
}
function waitLookup(requestId,timeout=180000){return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{pending.delete(requestId);reject(new Error('انتهت مهلة قراءة Feature 4 من المركز.'));},timeout);pending.set(requestId,{resolve,reject,timer})})}
async function runFeature4(tabId,licenseNumbers,timeout=180000){
  const requestId=`SHARED-READER-${Date.now()}-${Math.random().toString(36).slice(2,8)}`,waiter=waitLookup(requestId,timeout);
  const r=await chrome.scripting.executeScript({target:{tabId:Number(tabId),allFrames:false},world:'MAIN',func:opts=>{if(typeof window.__RASID_TARGET_LICENSE_LOOKUP__!=='function')throw new Error('محرك Feature 4 غير محمل.');window.__RASID_TARGET_LICENSE_LOOKUP__(opts);return true;},args:[{requestId,licenseNumbers}]});
  if(!r?.[0]?.result){pending.delete(requestId);throw new Error('تعذر بدء قارئ Feature 4.');}
  return waiter;
}

async function readRenderedClosurePage(tabId,closureOrderNumber,licenseNumber){
  if(!closureOrderNumber)return null;
  const url=`https://es.ripc.gov.sa/ripc-main/#/permits-v2/main/Perimt-Requset-Managment/view/${encodeURIComponent(closureOrderNumber)}`;
  try{
    await chrome.tabs.update(Number(tabId),{url});await waitLoaded(tabId,30000);await waitAngular(tabId,12000);await sleep(600);
    const r=await chrome.scripting.executeScript({
      target:{tabId:Number(tabId),allFrames:false},world:'MAIN',
      func:(input)=>{
        const text=String(document.body?.innerText||'').replace(/\r/g,'');
        const lines=text.split('\n').map(x=>x.trim()).filter(Boolean);
        const norm=s=>String(s||'').replace(/[أإآ]/g,'ا').replace(/ة/g,'ه').replace(/\s+/g,' ').trim();
        const statusCandidates=['معاد من قبل الجهة المشرفة','معاد من قبل الجهة الإشرافية','معاد من قبل الجهة الاشرافية','تحت معالجة الجهة المشرفة','تحت معالجة الجهة الإشرافية','تحت معالجة الجهة الاشرافية','تحت معالجة الجهة المالكة','مقبول','مرفوض'];
        let closureStatus='';
        const joined=norm(text);
        const labelIndexes=[];
        lines.forEach((line,i)=>{if(/حالة\s*(?:طلب\s*)?الإغلاق|حالة\s*الطلب/u.test(line))labelIndexes.push(i)});
        for(const i of labelIndexes){for(let j=i;j<=Math.min(lines.length-1,i+3);j++){for(const s of statusCandidates){if(norm(lines[j]).includes(norm(s))){closureStatus=s;break;}}if(closureStatus)break;}if(closureStatus)break;}
        if(!closureStatus){for(const s of statusCandidates){if(joined.includes(norm(s))){closureStatus=s;break;}}}
        let centerReason='';
        const reasonPatterns=[/سبب\s*الإعادة\s*من\s*الجهة\s*(?:الإشرافية|الاشرافية|المشرفة)\s*[:：]?\s*([^\n]+)/u,/سبب\s*الرفض\s*[:：]?\s*([^\n]+)/u,/سبب\s*الإعادة\s*[:：]?\s*([^\n]+)/u];
        for(const re of reasonPatterns){const m=text.match(re);if(m?.[1]){centerReason=m[1].trim();break;}}
        if(!centerReason){const i=lines.findIndex(x=>/سبب\s*الإعادة|سبب\s*الرفض/u.test(x));if(i>=0){const same=lines[i].replace(/^.*?(?:سبب\s*الإعادة(?:\s*من\s*الجهة\s*(?:الإشرافية|الاشرافية|المشرفة))?|سبب\s*الرفض)\s*[:：]?\s*/u,'').trim();centerReason=same&&same!==lines[i]?same:(lines[i+1]||'');}}
        return {ok:Boolean(closureStatus),licenseNumber:String(input.licenseNumber||''),closureStatus,centerReason,closureOrderNumber:String(input.closureOrderNumber||''),source:'center-page',pageRead:true,url:location.href};
      },args:[{closureOrderNumber,licenseNumber}]
    });
    return r?.[0]?.result||null;
  }catch{return null;}
}

async function readMany(input={}){
  const numbers=[...new Set((Array.isArray(input.licenseNumbers)?input.licenseNumbers:[]).map(safe).filter(Boolean))];
  if(!numbers.length)return {ok:false,error:'NO_LICENSE_NUMBERS',rows:[]};
  let tabId=Number(input.tabId||0)||0,created=false;const closeWhenDone=input.closeWhenDone!==false;
  try{
    if(!tabId){const t=await makeTab(Boolean(input.active));tabId=t.id;created=true;}
    await ensureReader(tabId);
    const ev=await runFeature4(tabId,numbers,Number(input.timeout||240000)),raw=Array.isArray(ev?.rows)?ev.rows:[];
    const rows=[];
    for(const number of numbers){
      const base=raw.find(x=>safe(x?.licenseNumber)===number)||{licenseNumber:number,found:false,verificationIncomplete:true};
      let closureStatus=safe(base?.closureRequestStatus||base?.details?.['حالة طلب الإغلاق']);
      let centerReason=safe(base?.centerReason||base?.details?.['سبب الإعادة']||base?.details?.['سبب آخر إعادة']);
      let closureOrderNumber=safe(base?.closureOrderNumber||base?.details?.['رقم أمر الإغلاق']);
      const needsPage=Boolean(base?.found&&closureOrderNumber&&(!closureStatus||(decisionFromStatus(closureStatus)==='مرفوض'&&!centerReason)));
      if(needsPage){const page=await readRenderedClosurePage(tabId,closureOrderNumber,number);if(page?.closureStatus)closureStatus=page.closureStatus;if(page?.centerReason)centerReason=page.centerReason;}
      const ok=Boolean(base?.found)&&Boolean(closureStatus);
      rows.push({...base,ok,licenseNumber:number,closureStatus,closureRequestStatus:closureStatus,centerReason,closureOrderNumber,decision:decisionFromStatus(closureStatus),source:'center-page',pageRead:ok,error:ok?'':(base?.verifiedMissing?'NOT_FOUND':'STATUS_NOT_READ')});
      if(needsPage&&number!==numbers[numbers.length-1]){try{await ensureReader(tabId);}catch{}}
    }
    return {ok:true,rows,total:numbers.length,read:rows.filter(x=>x.ok).length,failed:rows.filter(x=>!x.ok).map(x=>x.licenseNumber),tabId};
  }finally{if(created&&closeWhenDone&&tabId){try{await chrome.tabs.remove(tabId);}catch{}}}
}
async function readOne(licenseNumber,input={}){const r=await readMany({...input,licenseNumbers:[licenseNumber]});return r.rows?.[0]||{ok:false,licenseNumber:safe(licenseNumber),error:safe(r.error)||'STATUS_NOT_READ',source:'center-page'}}

try{
  if(typeof startPlatformCenterLookup==='function'&&!startPlatformCenterLookup.__sharedReader02640){
    const original=startPlatformCenterLookup;
    const wrapped=async function(msg,sender){
      if(!msg?.statusOnly)return original(msg,sender);
      const requestId=safe(msg.requestId),licenseNumbers=Array.isArray(msg.licenseNumbers)?msg.licenseNumbers.map(safe).filter(Boolean):[],platformTabId=Number(sender?.tab?.id);
      if(!requestId||!licenseNumbers.length||!Number.isInteger(platformTabId))return {ok:false,error:'طلب تحديث الحالة غير مكتمل.'};
      (async()=>{
        try{
          try{await chrome.tabs.sendMessage(platformTabId,{type:'PLATFORM_CENTER_LOOKUP_EVENT',requestId,event:{type:'target-lookup-progress',phase:'shared-reader-start',message:`جاري فحص ${licenseNumbers.length} رخصة بنفس قارئ Feature 4…`}})}catch{}
          const result=await readMany({licenseNumbers,closeWhenDone:true,timeout:300000});
          try{await chrome.tabs.sendMessage(platformTabId,{type:'PLATFORM_CENTER_LOOKUP_EVENT',requestId,event:{type:'target-lookup-done',rows:result.rows||[],total:licenseNumbers.length,found:(result.rows||[]).filter(x=>x.ok).length,missing:(result.rows||[]).filter(x=>x.error==='NOT_FOUND').length,unverified:(result.rows||[]).filter(x=>!x.ok&&x.error!=='NOT_FOUND').length,completed:licenseNumbers.length,failedLicenses:result.failed||[]}})}catch{}
        }catch(e){try{await chrome.tabs.sendMessage(platformTabId,{type:'PLATFORM_CENTER_LOOKUP_EVENT',requestId,event:{type:'target-lookup-error',error:String(e?.message||e)}})}catch{}}
      })();
      return {ok:true,started:true,statusOnly:true,total:licenseNumbers.length,reader:'feature4-shared'};
    };
    wrapped.__sharedReader02640=true;startPlatformCenterLookup=wrapped;
  }
}catch(e){console.error('shared center reader hook failed',e);}

Object.defineProperty(globalThis,'RasidCenterLicenseReader',{configurable:true,enumerable:false,value:{version:'0.26.40',readMany,readOne,isTerminalStatus,decisionFromStatus}});
})();
