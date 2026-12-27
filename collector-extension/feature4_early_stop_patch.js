(()=>{
  'use strict';

  if(window.__RASID_FEATURE4_EARLY_STOP_02643__)return;
  window.__RASID_FEATURE4_EARLY_STOP_02643__=true;

  const original=window.__RASID_TARGET_LICENSE_LOOKUP__;
  if(typeof original!=='function')return;

  const safe=v=>String(v??'').trim();
  const normLicense=v=>safe(v).replace(/\D/g,'').replace(/^0+(?=\d)/,'');
  const active=new Map();

  function requestedKey(v){
    const digits=normLicense(v);
    return digits||safe(v);
  }

  function completeEarly(state){
    if(!state||state.done||state.rows.size<state.total)return;
    const rows=[];
    for(const originalNumber of state.requested){
      const row=state.rows.get(requestedKey(originalNumber));
      if(!row||row.found!==true)return;
      rows.push(row);
    }

    state.done=true;
    clearTimeout(state.settleTimer);

    const payload={
      type:'target-lookup-done',
      targetLookupRequestId:state.requestId,
      rows,
      total:state.total,
      found:rows.length,
      missing:0,
      unverified:0,
      completed:state.total,
      earlyStopped:true,
      earlyStopVersion:'0.26.43'
    };

    // Send the same event shape Feature 4 already uses. Consumers therefore get
    // an immediate N/N completion without any navigation or a second workflow.
    window.postMessage({__rasidDirectCollector:true,payload},'*');

    // Stop the still-running page/source scan only after the final result is sent.
    // Any later AbortError emitted by the old worker is harmless because the
    // request has already completed and its consumer removes the pending request.
    queueMicrotask(()=>{
      try{window.__RASID_CANCEL_TARGET_LICENSE_LOOKUP__?.(state.requestId);}catch{}
      active.delete(state.requestId);
    });
  }

  function scheduleEarlyCompletion(state){
    if(!state||state.done||state.rows.size<state.total)return;
    clearTimeout(state.settleTimer);
    // Give the current source a very short chance to publish a richer row, while
    // preventing Feature 4 from continuing into another full source/page scan.
    state.settleTimer=setTimeout(()=>completeEarly(state),250);
  }

  window.addEventListener('message',ev=>{
    if(ev.source!==window)return;
    const envelope=ev.data;
    if(!envelope||envelope.__rasidDirectCollector!==true)return;
    const p=envelope.payload||{};
    const requestId=safe(p.targetLookupRequestId);
    if(!requestId)return;
    const state=active.get(requestId);
    if(!state||state.done)return;

    if(p.type==='target-lookup-result'&&p.row?.found===true){
      const key=requestedKey(p.row.licenseNumber);
      if(key)state.rows.set(key,p.row);
      scheduleEarlyCompletion(state);
      return;
    }

    if(p.type==='target-lookup-done'||p.type==='target-lookup-error'){
      state.done=true;
      clearTimeout(state.settleTimer);
      active.delete(requestId);
    }
  });

  const wrapped=async function(options={}){
    const requestId=safe(options?.requestId);
    const requested=[...new Set((Array.isArray(options?.licenseNumbers)?options.licenseNumbers:[]).map(safe).filter(Boolean))];
    if(requestId&&requested.length){
      active.set(requestId,{requestId,requested,total:requested.length,rows:new Map(),done:false,settleTimer:null});
    }
    try{
      return await original.call(this,options);
    }finally{
      const state=active.get(requestId);
      if(state&&!state.done){clearTimeout(state.settleTimer);active.delete(requestId);}
    }
  };

  Object.defineProperty(window,'__RASID_TARGET_LICENSE_LOOKUP__',{
    configurable:true,
    enumerable:false,
    value:wrapped
  });
})();
