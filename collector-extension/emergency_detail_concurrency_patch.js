(()=>{
'use strict';
if(window.__RASID_EMERGENCY_DETAIL_CONCURRENCY_V0269__)return;
window.__RASID_EMERGENCY_DETAIL_CONCURRENCY_V0269__=true;
const original=window.__RASID_EMERGENCY_FETCH_DETAILS__;
if(typeof original!=='function')return;
const MAX=12;
Object.defineProperty(window,'__RASID_EMERGENCY_FETCH_DETAILS__',{configurable:true,enumerable:false,value:async ids=>{
  const queue=[...new Set((ids||[]).map(String).filter(Boolean))];
  const items={};let cursor=0,authorizationObserved=false;
  const worker=async()=>{while(true){const i=cursor++;if(i>=queue.length)return;const id=queue[i];try{const r=await original([id]);authorizationObserved=authorizationObserved||Boolean(r?.authorizationObserved);if(r?.items&&r.items[id])items[id]=r.items[id];else items[id]={ok:false,error:'EMPTY_DETAIL_RESPONSE'};}catch(error){items[id]={ok:false,error:String(error?.message||error)};}}};
  await Promise.all(Array.from({length:Math.min(MAX,queue.length)},worker));
  return {ok:true,items,authorizationObserved};
}});
})();
