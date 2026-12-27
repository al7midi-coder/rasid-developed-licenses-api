(function(root){
'use strict';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const EMERGENCY_ROUTE='#/restrictions-v2/main/unblocking-permit-requests/unblocking-permit-requests-list';
const EMERGENCY_URL=`https://es.ripc.gov.sa/ripc-main/${EMERGENCY_ROUTE}`;

async function waitEmergencyDocumentReady(tabId,timeoutMs=30000){
  const id=Number(tabId),started=Date.now();
  while(Date.now()-started<timeoutMs){
    try{const tab=await chrome.tabs.get(id),url=String(tab?.url||'');if(tab?.status==='complete'&&url.includes('/restrictions-v2/main/unblocking-permit-requests/unblocking-permit-requests-list'))return true;}catch{}
    await sleep(250);
  }
  return false;
}
async function readEmergencyApiContext(tabId){
  try{const r=await chrome.scripting.executeScript({target:{tabId:Number(tabId),allFrames:false},world:'MAIN',func:()=>typeof window.__RASID_EMERGENCY_API_CONTEXT__==='function'?window.__RASID_EMERGENCY_API_CONTEXT__():null});return r?.[0]?.result||null;}catch{return null;}
}
async function waitEmergencyApiContext(tabId,timeoutMs=14000){
  const started=Date.now();while(Date.now()-started<timeoutMs){const v=await readEmergencyApiContext(tabId);if(v?.ready&&v?.filterVerified)return v;await sleep(250);}return await readEmergencyApiContext(tabId);
}
async function injectEmergencyObservers(tabId){
  const id=Number(tabId);
  await chrome.scripting.executeScript({target:{tabId:id,allFrames:false},world:'ISOLATED',files:['content.js']}).catch(()=>{});
  await chrome.scripting.executeScript({target:{tabId:id,allFrames:false},world:'ISOLATED',files:['target_lookup_relay.js']}).catch(()=>{});
  await chrome.scripting.executeScript({target:{tabId:id,allFrames:false},world:'MAIN',files:['passive_inject.js']}).catch(()=>{});
  await chrome.scripting.executeScript({target:{tabId:id,allFrames:false},world:'MAIN',files:['emergency_network_probe.js']}).catch(()=>{});
}
async function primeFilteredEmergencyApi(tabId){
  try{const r=await chrome.scripting.executeScript({target:{tabId:Number(tabId),allFrames:false},world:'MAIN',func:async()=>typeof window.__RASID_EMERGENCY_PRIME_FILTERED__==='function'?await window.__RASID_EMERGENCY_PRIME_FILTERED__():{ok:false,error:'EMERGENCY_FILTER_PRIMER_NOT_READY'}});return r?.[0]?.result||{ok:false,error:'EMERGENCY_FILTER_PRIMER_EMPTY'};}catch(e){return {ok:false,error:String(e?.message||e)}}
}
async function prepareEmergencyTab(tabId){
  const id=Number(tabId);let tab=await chrome.tabs.get(id);
  if(!String(tab?.url||'').includes('/restrictions-v2/main/unblocking-permit-requests/unblocking-permit-requests-list'))await chrome.tabs.update(id,{url:EMERGENCY_URL});
  if(!await waitEmergencyDocumentReady(id,30000))return {prime:{ok:false,sourceId:'emergency-unblocking',error:'انتهت مهلة تحميل صفحة طلبات استثناء الحظر.'},apiContext:null};
  await injectEmergencyObservers(id);await sleep(250);

  // The learned contract is authoritative: POST /unblocking/permit/list with
  // permitType=1. The probe runs at document_start, so it keeps the live page
  // authorization only in memory and replays the exact filtered request here.
  let prime=await primeFilteredEmergencyApi(id);
  let apiContext=await waitEmergencyApiContext(id,prime?.ok?5000:2500);
  if(!prime?.ok||!apiContext?.ready||!apiContext?.filterVerified){
    // Recovery only: ask the existing UI primer to make any list request if the
    // center page did not expose auth yet, then replay the exact learned API.
    try{await root.RasidRuntimePerformancePatch.primeEmergencySourceOnTab?.(id,12000);}catch{}
    await sleep(250);
    prime=await primeFilteredEmergencyApi(id);
    apiContext=await waitEmergencyApiContext(id,7000);
  }
  return {prime:{...prime,sourceId:'emergency-unblocking',networkObserved:Boolean(prime?.networkObserved||apiContext?.requestObserved),filterVerified:Boolean(prime?.filterVerified||apiContext?.filterVerified),totalCount:Number(apiContext?.totalCount||prime?.totalCount||0)},apiContext};
}

function install(){
  if(root.__RASID_FEATURE6_API_FIRST_RUNTIME_READY__)return true;
  if(typeof startEmergencyCollector_!=='function'||typeof smartLaunchDirect_!=='function'||typeof patchPlatformJob_!=='function')return false;
  root.__RASID_FEATURE6_API_FIRST_RUNTIME_READY__=true;
  startEmergencyCollector_=async function(){
    const jobId=`EMERGENCY-${Date.now()}`;let tab;
    try{tab=await chrome.tabs.create({url:EMERGENCY_URL,active:true});if(!await waitEmergencyDocumentReady(tab.id,30000))throw new Error('لم يكتمل تحميل مسار استثناء الحظر.');}
    catch(e){return {ok:false,error:'تعذر فتح صفحة طلبات استثناء الحظر: '+String(e?.message||e)};}
    await patchPlatformJob_(jobId,{platformTabId:null,centerTabId:tab.id,createdAt:Date.now(),status:'discovering',phase:'priming-emergency-api',concurrency:200,maxRequestsPerSecond:200,initialRequestsPerSecond:40,emergencyCollection:true,source:'emergency-unblocking',filter:'ترخيص طارئ',filterMode:'api-permitType-1',route:EMERGENCY_ROUTE,_stageCache:{1:new Map(),2:new Map()}});
    let prepared={prime:null,apiContext:null};try{prepared=await prepareEmergencyTab(tab.id);}catch(e){prepared={prime:{ok:false,sourceId:'emergency-unblocking',error:String(e?.message||e)},apiContext:null};}
    const {prime,apiContext}=prepared;
    if(!apiContext?.ready||!apiContext?.filterVerified){
      const error=`تعذر التحقق من API التراخيص الطارئة المفلتر permitType=1: ${prime?.error||'لم يُلتقط طلب /unblocking/permit/list المفلتر permitType=1'}`;
      await patchPlatformJob_(jobId,{status:'failed',phase:'emergency-api-not-detected',lastError:error,apiContextReady:false,primeResult:prime});
      return {ok:false,jobId,centerTabId:tab.id,error,primeResult:prime};
    }
    const localLicenseIds=(await allLicenses()).filter(x=>sourceIdsOfLicense(x).includes('emergency-unblocking')).map(x=>String(x.licenseNumber||'')).filter(Boolean);
    root.RasidFeature5FullCollectorPatch?.registerLearnedBaseline?.(jobId,localLicenseIds);
    const learnedTotal=Number(apiContext?.totalCount||prime?.totalCount||0);
    await patchPlatformJob_(jobId,{status:'discovering',phase:'counting-emergency',apiContextReady:true,apiContext,primeResult:prime,filterVerified:true,emergency:{total:learnedTotal,completed:0,newCount:0,dependent:0,status:'تم تحديد العدد',startedAt:Date.now()}});
    const launched=await smartLaunchDirect_({platformCollectorJobId:jobId,stagedPlatformMode:true,initialConcurrency:200,maxRequestsPerSecond:200,initialRequestsPerSecond:40,registeredListExecution:true,detailConcurrency:12,centerTabId:tab.id,multiJob:true,onlySourceIds:['emergency-unblocking'],localLicenseIds,verifiedEmergencyPrime:true,emergencyFilterMode:'api-permitType-1',sourceId:'emergency-unblocking'});
    if(!launched?.ok){const error=String(launched?.error||'تعذر بدء جلب الرخص الطارئة');await patchPlatformJob_(jobId,{status:'failed',phase:'launch-failed',lastError:error,apiContextReady:true,apiContext,primeResult:prime});return {...launched,jobId,centerTabId:tab.id,error};}
    await patchPlatformJob_(jobId,{status:'running',phase:'collecting-emergency',concurrency:200,maxRequestsPerSecond:200,initialRequestsPerSecond:40,apiContextReady:true,apiContext,primeResult:prime,filter:'ترخيص طارئ',filterVerified:true,filterMode:'api-permitType-1',emergency:{total:learnedTotal,completed:0,newCount:0,dependent:0,status:'جاري الجلب',startedAt:Date.now()}});
    return {ok:true,jobId,centerTabId:tab.id,workers:40,totalCount:learnedTotal,apiPrimed:true,filterVerified:true,filterMode:'api-permitType-1',route:EMERGENCY_ROUTE,apiContext,primeResult:prime};
  };
  root.RasidFeature6ApiFirstPatch={waitEmergencyDocumentReady,waitEmergencyApiContext,readEmergencyApiContext,primeFilteredEmergencyApi,prepareEmergencyTab,EMERGENCY_ROUTE,EMERGENCY_URL};return true;
}
if(typeof chrome!=='undefined'&&typeof setTimeout==='function'){const boot=()=>{if(!install())setTimeout(boot,0);};setTimeout(boot,0);}
})(typeof globalThis!=='undefined'?globalThis:this);
