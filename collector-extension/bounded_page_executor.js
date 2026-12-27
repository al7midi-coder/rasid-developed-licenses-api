(function(root){
'use strict';

const sleep=ms=>new Promise(resolve=>setTimeout(resolve,Math.max(0,Number(ms||0))));

function classify(resultOrError){
  const value=resultOrError||{};
  const status=Number(value.httpStatus??value.status??0);
  const code=String(value.code||'');
  const name=String(value.name||'');
  const message=String(value.message||value.error||'');
  // A successful HTTP response with fewer rows than the immutable paging
  // contract promises is a transient/incomplete page, not a completed page.
  // Retrying it here keeps checkpoint semantics identical across F5/F6/F7.
  if(code==='SHORT_PAGE')return {kind:'short-page',retryable:true,status};
  if(code==='CENTER_API_ABORTED'||name==='AbortError'&&value.stopped)return {kind:'aborted',retryable:false,status};
  if(code==='CENTER_API_TIMEOUT'||name==='TimeoutError'||/timed?\s*out|timeout|مهلة/i.test(message))return {kind:'timeout',retryable:true,status:0};
  if(status===401||status===403)return {kind:'auth',retryable:true,status};
  if(status===429)return {kind:'rate-limit',retryable:true,status};
  if(status>=500)return {kind:'server',retryable:true,status};
  if(status>=400)return {kind:'non-retryable-4xx',retryable:false,status};
  if(status===0||code==='CENTER_API_NETWORK_FAILED'||/Failed to fetch|NetworkError|Load failed|ERR_CONNECTION|ERR_NETWORK|fetch failed/i.test(message))return {kind:'network',retryable:true,status:0};
  return {kind:'unknown',retryable:false,status};
}

function validatePageShape({page,pageBase=0,pageSize,target,returnedRows}={}){
  const size=Math.max(1,Number(pageSize||1)),total=Math.max(0,Number(target||0));
  if(!total)return {ok:true,expectedRows:null,returnedRows:Math.max(0,Number(returnedRows||0))};
  const offset=Math.max(0,Number(page||0)-Number(pageBase||0)),remaining=Math.max(0,total-offset*size);
  const expectedRows=Math.min(size,remaining),returned=Math.max(0,Number(returnedRows||0));
  if(returned!==expectedRows)throw Object.assign(new Error(`SHORT_PAGE page ${page}: expected ${expectedRows}, received ${returned}`),{code:'SHORT_PAGE',page:Number(page),expectedRows,returnedRows:returned,pageSize:size,authoritativeTarget:total});
  return {ok:true,expectedRows,returnedRows:returned};
}

function sourceProgress(authoritativeTarget,processedUniqueCount){
  const target=Math.max(0,Number(authoritativeTarget||0));
  const processedRecords=Math.min(target||Math.max(0,Number(processedUniqueCount||0)),Math.max(0,Number(processedUniqueCount||0)));
  return {authoritativeTarget:target,processedRecords,remaining:Math.max(0,target-processedRecords),completed:target>0&&processedRecords===target};
}

function createRateLimiter({maxPerSecond=100,minPerSecond=4,initialPerSecond=maxPerSecond,now=()=>Date.now(),wait=sleep}={}){
  const ceiling=Math.max(1,Number(maxPerSecond||1));
  const floor=Math.min(ceiling,Math.max(1,Number(minPerSecond||1)));
  let current=Math.min(ceiling,Math.max(floor,Number(initialPerSecond||ceiling))),successes=0;
  const starts=[];
  const trim=at=>{while(starts.length&&at-starts[0]>=1000)starts.shift();};
  const acquire=async()=>{
    while(true){
      const at=Number(now());trim(at);
      if(starts.length<current){starts.push(at);return {at,limit:current};}
      await wait(Math.max(1,1000-(at-starts[0])));
    }
  };
  const penalize=failure=>{
    const kind=String(failure?.kind||'');
    if(['rate-limit','timeout','network','server'].includes(kind)){
      current=Math.max(floor,Math.floor(current*.7));successes=0;
    }
    return current;
  };
  const reward=()=>{
    successes++;
    if(successes>=Math.max(10,current*2)&&current<ceiling){current=Math.min(ceiling,current+Math.max(1,Math.ceil(current*.05)));successes=0;}
    return current;
  };
  return {acquire,penalize,reward,snapshot:()=>({limit:current,ceiling,floor,inWindow:starts.length})};
}

async function withRetry(run,{maxAttempts=4,baseDelayMs=500,onRetry,onSuccess,beforeAttempt,reauth,shouldStop}={}){
  let last=null,reauthUsed=false;
  for(let attempt=1;attempt<=Math.max(1,Number(maxAttempts||1));attempt++){
    if(shouldStop?.())throw Object.assign(new Error('SAFE_STOP_REQUESTED'),{name:'AbortError',stopped:true});
    try{
      await beforeAttempt?.(attempt);
      // Stop can be requested while a rate-limit slot is pending. Never start
      // the HTTP attempt after that wait unless the job is still active.
      if(shouldStop?.())throw Object.assign(new Error('SAFE_STOP_REQUESTED'),{name:'AbortError',stopped:true});
      const result=await run(attempt);
      if(result?.ok!==false){onSuccess?.(result);return result;}
      last=result;
    }catch(error){last=error;}
    const failure=classify(last);
    if(failure.kind==='aborted'||shouldStop?.())throw Object.assign(new Error('SAFE_STOP_REQUESTED'),{name:'AbortError',stopped:true});
    if(failure.kind==='auth'){
      if(reauthUsed)break;
      reauthUsed=true;
      // Re-authentication is a contract step, not a best-effort side effect.
      // If the exact source context cannot be re-primed, surface an auth
      // failure for this page and let the durable source recovery resume it.
      const reauthResult=await reauth?.(last);
      if(reauthResult===false){
        const error=new Error('CENTER_AUTH_REAUTH_FAILED');
        error.httpStatus=failure.status||401;
        error.code='CENTER_AUTH_REAUTH_FAILED';
        last=error;
        break;
      }
      onRetry?.({attempt,delayMs:0,failure});
      continue;
    }
    if(!failure.retryable||attempt>=maxAttempts)break;
    const delayMs=Math.min(8000,Math.max(0,Number(baseDelayMs||500))*Math.pow(2,attempt-1));
    onRetry?.({attempt,delayMs,failure});
    await sleep(delayMs);
  }
  const failure=classify(last);
  const error=last instanceof Error?last:new Error(String(last?.error||last?.message||`HTTP ${failure.status||0}`));
  error.errorClass=failure.kind;error.httpStatus=failure.status;error.retryable=failure.retryable;
  throw error;
}

async function runQueue({pages=[],concurrency=4,execute,onSuccess,onFailure,shouldStop}={}){
  const queue=[...pages],workerCount=Math.min(queue.length,Math.max(1,Number(concurrency||1)));
  let cursor=0;
  const worker=async()=>{
    while(true){
      if(shouldStop?.())return;
      const index=cursor++;
      if(index>=queue.length)return;
      const page=queue[index];
      if(shouldStop?.())return;
      try{
        const value=await execute(page);
        await onSuccess?.(page,value);
      }catch(error){
        if(error?.name==='AbortError'&&shouldStop?.())return;
        await onFailure?.(page,error);
      }
    }
  };
  await Promise.allSettled(Array.from({length:workerCount},worker));
  return {scheduled:Math.min(cursor,queue.length),workers:workerCount,stopped:Boolean(shouldStop?.())};
}

root.RasidBoundedPageExecutor={classify,validatePageShape,sourceProgress,createRateLimiter,withRetry,runQueue};
})(typeof globalThis!=='undefined'?globalThis:this);
