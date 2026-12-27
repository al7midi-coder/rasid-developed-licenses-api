(function(root){
'use strict';
/*
 * Single-flight Center-session renewal (v0.26.76, root-cause fix for the shared
 * F4/F5/F6 "يجري تجديد صلاحية <source> تلقائيًا…" stall).
 *
 * Before: every page worker that saw HTTP 401/403 ran its OWN prime of the same
 * Center source (3-6 attempts x 12-14s, each driving the same Center UI through
 * content.js), so N workers produced N x attempts overlapping UI routines that
 * toggled the same tabs and invalidated each other's freshly captured token.
 * Nothing bounded the total renewal time and nothing recorded lifecycle.
 *
 * Now: one in-flight renewal per source key. Concurrent callers JOIN the same
 * promise. A hard timeout guarantees the promise always settles, and a short
 * cooldown after a failed renewal makes the remaining callers fail fast
 * instead of starting another full prime.
 *
 * Lifecycle events carry NO token, cookie or header value: only source id,
 * reason, counters and elapsed milliseconds.
 */
function create(options={}){
  const now=options.now||(()=>Date.now());
  const hardTimeoutMs=Math.max(1000,Number(options.hardTimeoutMs||20000));
  const cooldownMs=Math.max(0,Number(options.cooldownMs===undefined?6000:options.cooldownMs));
  const loginCooldownMs=Math.max(cooldownMs,Number(options.loginCooldownMs===undefined?30000:options.loginCooldownMs));
  const LOGIN_MESSAGE='انتهت جلسة المركز (صفحة تسجيل الدخول). سجّل الدخول في نفس المتصفح ثم أعد المحاولة؛ حُفظ التقدم.';
  const log=[];
  const flights=new Map();
  const lastFailure=new Map();
  let flightSeq=0;
  const record=(meta,stage,extra={})=>{
    const entry={type:'progress',phase:'auth-renewal-lifecycle',stage,sourceId:String(meta?.sourceId||''),reason:String(meta?.reason||''),at:now(),...extra};
    log.push(entry);if(log.length>200)log.shift();
    try{if(typeof meta?.emit==='function')meta.emit(entry);}catch{}
    try{if(typeof options.onEvent==='function')options.onEvent(entry);}catch{}
    return entry;
  };
  async function run(key,runPrime,meta={}){
    const k=String(key||'');
    const failed=lastFailure.get(k);
    if(failed&&now()-failed.at<(failed.loginRequired?loginCooldownMs:cooldownMs)){
      record(meta,'cooldown-fast-fail',{sinceFailureMs:now()-failed.at});
      return {...failed.result,ok:false,coalesced:true,cooldown:true};
    }
    const existing=flights.get(k);
    if(existing){
      existing.joiners++;
      record(meta,'joined',{flightId:existing.id,joiners:existing.joiners});
      return existing.promise.then(r=>({...r,joined:true}));
    }
    const flight={id:++flightSeq,joiners:0,startedAt:now()};
    record(meta,'start',{flightId:flight.id});
    const body=(async()=>{
      try{
        record(meta,'message-sent',{flightId:flight.id});
        const result=await runPrime();
        const ok=Boolean(result&&result.ok);
        record(meta,'response',{flightId:flight.id,ok,elapsedMs:now()-flight.startedAt});
        return {...(result||{}),ok};
      }catch(error){
        record(meta,'exception',{flightId:flight.id,errorClass:String(error?.name||'Error'),elapsedMs:now()-flight.startedAt});
        return {ok:false,error:String(error?.message||error)};
      }
    })();
    let timer=null;
    const hard=new Promise(resolve=>{timer=setTimeout(()=>{record(meta,'timeout-fired',{flightId:flight.id,elapsedMs:now()-flight.startedAt,hardTimeoutMs});resolve({ok:false,timeout:true,error:'RENEWAL_HARD_TIMEOUT'});},hardTimeoutMs);});
    flight.promise=Promise.race([body,hard]).then(result=>{
      clearTimeout(timer);
      flights.delete(k);
      const loginRequired=!result.ok&&result.code==='CENTER_LOGIN_REQUIRED';
      if(result.ok){lastFailure.delete(k);}else{lastFailure.set(k,{at:now(),result,loginRequired});record(meta,'retry-deferred',{flightId:flight.id,cooldownMs:loginRequired?loginCooldownMs:cooldownMs});}
      record(meta,'terminal',{flightId:flight.id,ok:Boolean(result.ok),timeout:Boolean(result.timeout),loginRequired,elapsedMs:now()-flight.startedAt,joiners:flight.joiners,...(loginRequired?{message:LOGIN_MESSAGE,code:'CENTER_LOGIN_REQUIRED'}:{})});
      return result;
    });
    flights.set(k,flight);
    return flight.promise;
  }
  return {run,log:()=>log.slice(),inFlight:()=>flights.size,reset:()=>{flights.clear();lastFailure.clear();}};
}
root.RasidAuthRenewal={create};
if(typeof module!=='undefined'&&module.exports)module.exports={create};
})(typeof globalThis!=='undefined'?globalThis:this);
