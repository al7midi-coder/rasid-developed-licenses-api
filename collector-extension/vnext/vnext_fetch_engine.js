/* Rasid vNext — Fetch Engine. Unified pagination: page-size negotiation, bounded + adaptive parallelism, timeout/abort,
   retry, checkpoint per page, dedupe, targeted reconciliation (never a blanket second pass). Feature logic only via source config. */
(function(root){'use strict';
const R=()=>root.RasidVNext||{};
const defaultSleep=ms=>new Promise(r=>setTimeout(r,ms));

/** Global scheduler: bounded slots shared by all sources (FIFO). */
function createScheduler(totalSlots=24){
  let used=0;const q=[];const hi=new Map();let hiSeq=0;
  const pump=()=>{while(used<totalSlots&&q.length){used++;q.shift()();}};
  return {acquire:(h)=>new Promise(res=>{if(h)q.unshift(res);else q.push(res);pump();}),release:()=>{used=Math.max(0,used-1);pump();},stats:()=>({used,waiting:q.length,totalSlots}),
    /* list requests wait in the browser's per-host connection queue behind slow detail requests: details yield while any list request has been outstanding > starveMs */
    hiBegin:()=>{const id=++hiSeq;hi.set(id,Date.now());return id;},hiEnd:id=>{hi.delete(id);},listStarving:(ms=6000)=>{const n=Date.now();for(const t of hi.values())if(n-t>ms)return true;return false;}};
}

function createFetchEngine({transport,auth,metrics,checkpoints,scheduler,sleep=defaultSleep,now=()=>Date.now(),timeoutMs=30000,maxAttempts=4,baseDelayMs=400}){
  const sched=scheduler||createScheduler(24);
  /** one HTTP call with timeout/abort/retry/401 handling. returns parsed JSON. */
  async function call(req,ctx){
    let attempt=0,authRetries=0,lastErr;
    while(attempt<maxAttempts){
      if(ctx.stopped())throw Object.assign(new Error('STOPPED'),{code:'STOPPED'});
      await ctx.waitIfPaused();
      if(!ctx.priority&&sched.listStarving)while(sched.listStarving()&&!ctx.stopped())await sleep(60);
      const hid=ctx.priority&&sched.hiBegin?sched.hiBegin():0;
      await sched.acquire(ctx.priority);const ac=new AbortController();ctx.inflight.add(ac);let tok;
      try{let at;tok=await Promise.race([auth.current(),new Promise((_,rj)=>{at=setTimeout(()=>rj(Object.assign(new Error('AUTH_TIMEOUT'),{code:'AUTH_TIMEOUT',retry:true})),60000);})]).finally(()=>clearTimeout(at));}
      catch(e){ctx.inflight.delete(ac);sched.release();if(hid)sched.hiEnd(hid);
        if(e&&e.code==='AUTH_TIMEOUT'){/* v0.27.58: a token read/renew that hangs must never freeze the whole job: count it as a retryable attempt */lastErr=e;attempt++;if(ctx.stats){ctx.stats.lastError='AUTH_TIMEOUT';ctx.stats.timeouts++;}if(attempt>=maxAttempts)break;await sleep(2000);continue;}
        throw e;}
      const t0=now();let timer;
      try{
        const timed=new Promise((_,rej)=>{timer=setTimeout(()=>{ac.abort('TIMEOUT');rej(Object.assign(new Error('TIMEOUT'),{code:'TIMEOUT'}));},ctx.timeoutMs||timeoutMs);ac.signal.addEventListener('abort',()=>{const r=String(ac.signal.reason);if(r==='STOP')rej(Object.assign(new Error('STOPPED'),{code:'STOPPED'}));else if(r!=='TIMEOUT')rej(Object.assign(new Error('ABORTED_'+r),{code:'ABORTED',retry:true}));});});
        const res=await Promise.race([transport.request({...req,token:tok,signal:ac.signal}),timed]);
        const ms=now()-t0;
        if(res.status===401||res.status===403){metrics?.recordRequest(ms,'401');if(authRetries++>=2)throw Object.assign(new Error('AUTH_FAILED'),{code:'AUTH_FAILED',status:res.status});await auth.handleUnauthorized(tok);continue;}
        if(res.status===429){metrics?.recordRequest(ms,'429');throw Object.assign(new Error('HTTP 429'),{code:'HTTP_429',retry:true});}
        if(res.status>=500){metrics?.recordRequest(ms,'5xx');throw Object.assign(new Error('HTTP '+res.status),{code:'HTTP_5XX',retry:true});}
        if(res.status<200||res.status>=300){metrics?.recordRequest(ms,res.status>=400&&res.status<500?'http4xx':'network');/* a deterministic 4xx (e.g. legacy 'Permit not found') is the server answering, not an unstable link: it must not throttle concurrency */throw Object.assign(new Error('HTTP '+res.status),{code:'HTTP_'+res.status,fatal:true});}
        metrics?.recordRequest(ms,'ok');return res.json;
      }catch(e){
        if(e.code==='STOPPED'||e.fatal||e.code==='AUTH_FAILED'||e.code==='CENTER_LOGIN_REQUIRED')throw e;
                if(e.code==='TIMEOUT'||e.code==='ABORTED'){metrics?.recordRequest(now()-t0,'timeout');}
        else if(!e.retry){metrics?.recordRequest(now()-t0,'network');}
        lastErr=e;attempt++;if(ctx.stats){ctx.stats.lastError=e.code||e.message;if(e.code==='TIMEOUT'||e.code==='ABORTED')ctx.stats.timeouts++;if(attempt<maxAttempts)ctx.stats.retries++;}if(attempt>=maxAttempts)break;
        metrics?.retry();await sleep(baseDelayMs*2**(attempt-1)*(0.7+Math.random()*0.6));
      }finally{clearTimeout(timer);ctx.inflight.delete(ac);sched.release();if(hid)sched.hiEnd(hid);}
    }
    throw Object.assign(new Error(lastErr?.message||'FAILED'),{code:lastErr?.code||'FAILED',cause:lastErr});
  }

  /** Create a controllable run for one source. */
  function createSourceRun({jobId,src,resume,limits={},onRef}){
    const lim={minConcurrency:2,maxConcurrency:src.maxConcurrency||24,initialConcurrency:Math.min(src.maxConcurrency||24,8),adaptEvery:12,p95HighMs:Math.round((src.timeoutMs||timeoutMs)*0.6),reconcileRounds:2,...limits};
    const st={status:'idle',phase:'prepare',pageSize:resume?.pageSize||0,pages:0,initialTarget:resume?.initialTarget||0,authoritativeTarget:resume?.authoritativeTarget||0,finalObservedTarget:resume?.finalObservedTarget||0,completedPages:new Set(resume?.completedPages||[]),failedPages:new Map(),
      rowKeys:new Set(),licences:new Set(),refs:new Map(),lastProgressAt:now(),concurrency:lim.initialConcurrency,startedAt:now(),duplicates:0,flags:[]};
    for(const k of resume?.rowKeys||[])st.rowKeys.add(k);
    for(const [k,ref] of resume?.refs||[]){st.rowKeys.add(k);st.refs.set(k,ref);if(ref.licenseNumber)st.licences.add(ref.licenseNumber);}
    let stopped=false,paused=false,resumeWait=null,resumeRes=null;
    const ctx={priority:1,stats:{retries:0,timeouts:0,lastError:''},timeoutMs:src.timeoutMs||timeoutMs,inflight:new Set(),stopped:()=>stopped,waitIfPaused:async()=>{while(paused&&!stopped){resumeWait=resumeWait||new Promise(r=>{resumeRes=r;});await resumeWait;}}};
    const rowKey=ref=>ref.rowId?`${ref.licenseNumber}~${ref.rowId}`:ref.licenseNumber;
    const total=()=>st.authoritativeTarget;
    const processed=()=>st.rowKeys.size;
    const snapshot=()=>({sourceId:src.id,label:src.label,status:st.status,totalKnown:!src.noTotal||st.status==='completed'||!!st.endConfirmed,phase:st.phase,target:total(),processed:processed(),remaining:Math.max(0,total()-processed()),uniqueLicences:st.licences.size,
      pages:st.pages,completedPages:st.completedPages.size,failedPages:st.failedPages.size,pageSize:st.pageSize,concurrency:st.concurrency,lastProgressAt:st.lastProgressAt,
      initialTarget:st.initialTarget,finalObservedTarget:st.finalObservedTarget,estimatedTarget:(st.endConfirmed||st.status==='completed')?processed():Math.max(st.estTarget||0,processed()),estimateExact:!!st.estExact,discovering:!!st.discovering,flags:[...st.flags],duplicates:st.duplicates,retries:ctx.stats.retries,timeouts:ctx.stats.timeouts,lastError:ctx.stats.lastError,errors:st.failedPages.size,error:st.error||null});
    // balanced paging: deep offsets are slow on the Center (minutes at offset ~95k). For sources flagged `balanced`, the second half of the pages is read from the OTHER end
    // with the sort order flipped (ASC page q covers the same rows as DESC page pages-1-q), so no request is deeper than ~N/2 rows.
    const flipSort=x=>/,DESC$/i.test(x)?x.replace(/,DESC$/i,',ASC'):x.replace(/,ASC$/i,',DESC');
    st.balH=resume?.balH||0;
    const listReq=page=>{
      if(src.balanced&&src.method==='POST'&&st.pageSize&&st.pages>3){
        if(!st.balH)st.balH=Math.ceil(st.pages/2);
        const idx=page-src.pageBase;
        if(idx>=st.balH){const q=src.pageBase+Math.max(0,st.pages-1-idx);const b=src.body({page:q,pageSize:st.pageSize});if(Array.isArray(b.sort))return {method:'POST',url:src.path,body:{...b,sort:b.sort.map(flipSort)}};}
      }
      return R().registry.buildListRequest(src,page,st.pageSize);};

    async function negotiate(){
      st.phase='negotiate-page-size';
      for(const size of src.pageSizes){
        try{
          const j=await call(R().registry.buildListRequest(src,src.pageBase,size),ctx);const p=src.parse(j);
          const expect=Math.min(size,p.totalCount||size);
          if(p.rows.length>0&&p.rows.length>=Math.min(expect,size)){st.pageSize=size;st.initialTarget=st.authoritativeTarget=st.finalObservedTarget=p.totalCount||p.rows.length;st.firstPage=p;return;}
        }catch(e){if(['STOPPED','CENTER_LOGIN_REQUIRED','AUTH_FAILED'].includes(e.code))throw e;}
      }
      throw Object.assign(new Error('PAGE_SIZE_NEGOTIATION_FAILED'),{code:'PAGE_SIZE_NEGOTIATION_FAILED'});
    }
    function accept(page,parsed){
      for(const row of parsed.rows){
        const ref=src.row(row);if(!ref.licenseNumber&&!ref.rowId){st.flags.includes('BLANK_ID')||st.flags.push('BLANK_ID');continue;}
        const k=rowKey(ref);if(st.rowKeys.has(k)){st.duplicates++;continue;}
        st.rowKeys.add(k);if(ref.licenseNumber)st.licences.add(ref.licenseNumber);st.refs.set(k,ref);if(onRef)try{onRef(ref,k);}catch{}
      }
      (st.pageRows||(st.pageRows=new Map())).set(page,parsed.rows.length);
      st.completedPages.add(page);st.failedPages.delete(page);st.lastProgressAt=now();metrics?.progress(processed());
      if(parsed.totalCount){st.finalObservedTarget=parsed.totalCount;
        // dynamic target: accept small live drift; larger jumps are flagged, never silently adopted (no endpoint switching)
        const drift=Math.abs(parsed.totalCount-st.initialTarget);
        if(parsed.totalCount>st.authoritativeTarget){ // the Center list grew while/after we started: ALWAYS adopt growth (same endpoint) so the job never completes against a stale target
          if(drift>Math.max(50,st.initialTarget*0.01)&&!st.flags.includes('TARGET_GREW'))st.flags.push('TARGET_GREW');
          st.authoritativeTarget=parsed.totalCount;st.pages=Math.ceil(st.authoritativeTarget/st.pageSize);}
        else if(parsed.totalCount<st.authoritativeTarget&&drift>Math.max(50,st.initialTarget*0.01)&&!st.flags.includes('TARGET_DRIFT'))st.flags.push('TARGET_DRIFT');}
    }
    async function persist(){await checkpoints?.save(jobId,src.id,{authoritativeTarget:total(),processedRows:processed(),uniqueIds:st.licences.size,completedPages:st.completedPages,pendingPages:pendingPages(),failedPages:[...st.failedPages.keys()],pageSize:st.pageSize,lastProgressAt:st.lastProgressAt});}
    const pendingPages=()=>{const a=[];for(let i=0;i<st.pages;i++){const p=src.pageBase+i;if(!st.completedPages.has(p))a.push(p);}return a;};

    async function drain(pages){
      const queue=[...pages];let active=0,done=0;const window={n:0,bad:0,lat:[]};
      const worker=async()=>{
        while(!stopped){
          if(active>=st.concurrency){await sleep(5);if(!queue.length)return;continue;}
          const page=queue.shift();if(page===undefined)return;
          active++;
          try{
            const j=await call(listReq(page),ctx);accept(page,src.parse(j));await persist();done++;
          }catch(e){
            if(e.code==='STOPPED')return;
            if(e.fatal||e.code==='CENTER_LOGIN_REQUIRED'||e.code==='AUTH_FAILED'){st.fatal=e;stopped=true;return;}
            st.failedPages.set(page,{code:e.code||'FAILED'});window.bad++;
          }finally{active--;}
          window.n++;
          if(window.n>=lim.adaptEvery){ // adaptive concurrency
            const er=metrics?metrics.errorRate():0,p95=metrics?metrics.p95():0;
            // Latency alone is NOT a reason to throttle (a saturated server is slow but stable): only errors or p95 near the timeout are.
            // latency alone never throttles (a loaded server is slow but stable); only errors/timeouts do. Grow quickly to find the server's ceiling.
            if(er>0.05||window.bad>0)st.concurrency=Math.max(lim.minConcurrency,Math.floor(st.concurrency/2));
            else if(er<0.02)st.concurrency=Math.min(lim.maxConcurrency,st.concurrency+2);
            window.n=0;window.bad=0;
          }
        }
      };
      await Promise.all(Array.from({length:lim.maxConcurrency},worker));
      return done;
    }

    /** Re-read the first page: refreshes the live total (stale on resume/restore) and picks up newest rows. */
    async function refreshTarget(){const d0=st.duplicates;try{const j=await call(listReq(src.pageBase),ctx);accept(src.pageBase,src.parse(j));st.duplicates=d0;/* re-reading the head page is not a duplicate */}catch(e){if(['STOPPED','CENTER_LOGIN_REQUIRED','AUTH_FAILED'].includes(e.code))throw e;}}
    /* v0.27.58: COUNT DISCOVERY for sources without a total (V2 permit lists): gallop + binary search over page numbers, sequential and best-effort, running beside the normal listing. It only feeds an ESTIMATE (snapshot.estimatedTarget) for display; completion still depends solely on the confirmed list end. */
    async function discover(){
      st.discovering=true;const ps=st.pageSize;let exact=null,lo=0,hi=1;
      const rd=async p=>{const r=src.parse(await call(listReq(src.pageBase+p),ctx));return {n:(r.rows||[]).length,more:r.hasNext!==false};};
      const stop=()=>stopped||st.fatal||st.endConfirmed;
      try{
        while(!stop()&&exact==null&&hi<=6000){const r=await rd(hi);
          if(r.n>=ps&&r.more){lo=hi;st.estTarget=(lo+1)*ps;hi*=2;}else if(r.n>=ps){exact=(hi+1)*ps;}else if(r.n>0){exact=hi*ps+r.n;}else break;}
        while(!stop()&&exact==null&&hi-lo>1){const mid=(lo+hi)>>1;const r=await rd(mid);
          if(r.n>=ps&&r.more){lo=mid;st.estTarget=(lo+1)*ps;}else if(r.n>=ps){exact=(mid+1)*ps;}else if(r.n>0){exact=mid*ps+r.n;}else hi=mid;}
        if(exact==null&&!stop()&&hi-lo===1)exact=hi*ps;
        if(exact!=null)st.estTarget=exact;
      }catch(e){}
      st.estExact=exact!=null;st.discovering=false;
    }
    /* v0.27.58 stall watchdog: when requests are in flight but NOTHING has progressed for 90 s (a hung tab/SW fetch, a dead socket), abort them so the normal retry path re-issues them. */
    st.kicks=0;st.lastKickAt=0;
    const kick=()=>{if(stopped||paused||st.status!=='fetching')return;const base=Math.max(st.lastProgressAt||0,st.lastKickAt||0);if(now()-base<(src.stallKickMs||90000))return;if(!ctx.inflight.size)return;st.kicks++;st.lastKickAt=now();st.flags.includes('STALL_KICKED')||st.flags.push('STALL_KICKED');for(const ac of [...ctx.inflight]){try{ac.abort('STALL');}catch(_){}}};
    async function run(){const wd=setInterval(kick,Math.min(15000,Math.max(100,(src.stallKickMs||90000)/2)));try{return await run0();}finally{clearInterval(wd);}}
    async function run0(){
      st.status='fetching';
      try{
        if(!st.pageSize){await negotiate();st.pages=Math.ceil(st.authoritativeTarget/st.pageSize);
          if(!st.completedPages.has(src.pageBase)){accept(src.pageBase,st.firstPage);await persist();}}
        else{st.pages=Math.ceil((resume?.authoritativeTarget||st.authoritativeTarget||0)/st.pageSize)||0;await refreshTarget();st.completedPages.delete(src.pageBase);
          /* the journal keeps every row (refs) but may lag on page bookkeeping: if the restored rows already cover the live target, the pages are done - never re-read them */
          if(processed()>=total()&&total()>0){for(let i=0;i<st.pages;i++)st.completedPages.add(src.pageBase+i);}}
        st.phase='list';
        if(src.noTotal&&!resume&&st.pageSize&&!st.discoverStarted){st.discoverStarted=true;discover().catch(()=>{});}
        await drain(pendingPages());
        // gap-fill: rows that moved between pages while paging are missed by every same-order re-read. Read the list once in the OPPOSITE sort order (moved rows land elsewhere) and add only the unseen rows.
        if(!stopped&&!st.fatal&&processed()<total()&&src.method==='POST'&&Array.isArray(src.body({page:0,pageSize:st.pageSize}).sort)){
          st.phase='gap-fill';st.flags.includes('GAP_FILL_REVERSE_SORT')||st.flags.push('GAP_FILL_REVERSE_SORT');
          const flip=s=>/,DESC$/i.test(s)?s.replace(/,DESC$/i,',ASC'):s.replace(/,ASC$/i,',DESC');
          const pgs=Math.ceil(Math.max(total(),processed())/st.pageSize),qs=[];for(let q=0;q<pgs;q++)qs.push(src.pageBase+q);
          const before=processed();const queue=[...qs];
          const gw=async()=>{while(!stopped&&queue.length&&processed()<total()){const page=queue.shift();let tries=0;
            for(;;){try{const b=src.body({page,pageSize:st.pageSize});const j=await call({method:'POST',url:src.path,body:{...b,sort:b.sort.map(flip)}},ctx);accept(page,src.parse(j));break;}catch(e){if(e.code==='STOPPED')return;if(e.fatal||e.code==='CENTER_LOGIN_REQUIRED'||e.code==='AUTH_FAILED'){st.fatal=e;stopped=true;return;}if(++tries>=3)break;await sleep(300*tries);}}}};
          await Promise.all(Array.from({length:Math.max(2,Math.min(st.concurrency,lim.maxConcurrency))},gw));
          st.gapFilled=processed()-before;
        }
        // targeted reconciliation: only pages that failed or are still missing (never a full second pass)
        for(let round=1;round<=lim.reconcileRounds&&!stopped&&!st.fatal;round++){
          const missing=pendingPages();if(!missing.length)break;
          st.phase='reconcile';st.reconcileRounds=round;await drain(missing);
        }
        /* v0.27.53: the Center may omit totalCount (V2 permit lists return totalCount:null and page with hasNext). The END of the list is only a page that was read SUCCESSFULLY and is
           short/empty (or hasNext===false). A page that failed/timed out is NEVER the end: it is retried (backoff, narrower window) and, if it still fails, the source stays «partial». */
        if(!stopped&&!st.fatal&&st.pageSize){
          let q=src.pageBase+Math.max(0,Math.ceil(total()/st.pageSize)-1),guard=0,endFound=false,stuck=0,w=Math.max(2,Math.min(st.concurrency||8,16));
          const lastN=st.pageRows?.get(q);let more=lastN===undefined?true:lastN>=st.pageSize;
          while(more&&!stopped&&!st.fatal&&guard++<4000){
            const batch=[];for(let k=1;k<=w;k++)batch.push(q+k);const res=new Map();
            await Promise.all(batch.map(async pg=>{
              for(let tries=0;tries<4&&!stopped;tries++){
                try{const j=await call(R().registry.buildListRequest(src,pg,st.pageSize),ctx);const parsed=src.parse(j);accept(pg,parsed);res.set(pg,{ok:true,n:parsed.rows.length,hasNext:parsed.hasNext});return;}
                catch(e){if(['STOPPED','CENTER_LOGIN_REQUIRED','AUTH_FAILED'].includes(e.code)||e.fatal){if(e.code!=='STOPPED')st.fatal=e;return;}await sleep(Math.min(15000,1000*2**tries));}
              }
              res.set(pg,{ok:false});}));
            if(stopped||st.fatal)break;
            let adv=q,bad=false;
            for(const pg of batch){const r=res.get(pg);
              if(!r||!r.ok){bad=true;st.failedPages.set(pg,{code:'FAILED'});break;}
              st.failedPages.delete(pg);if(r.n>0)adv=pg;
              if(r.n<st.pageSize||r.hasNext===false){endFound=true;break;}}
            if(adv>q)st.flags.includes('TARGET_EXTENDED')||st.flags.push('TARGET_EXTENDED');
            st.authoritativeTarget=Math.max(st.authoritativeTarget,processed());st.pages=Math.ceil(st.authoritativeTarget/st.pageSize);
            await persist();
            if(endFound)break;
            if(bad){stuck++;st.flags.includes('EXTEND_PAGE_RETRY')||st.flags.push('EXTEND_PAGE_RETRY');w=Math.max(2,w>>1);st.concurrency=Math.max(lim.minConcurrency,Math.min(st.concurrency,w));
              if(stuck>=24)break;await sleep(Math.min(20000,2000*stuck));}
            else{stuck=0;w=Math.max(2,Math.min(st.concurrency||8,16));}
            q=adv;
          }
          if(endFound)st.endConfirmed=true;
          /* pages beyond a confirmed end were never needed: forget failures recorded for them */
          if(endFound)for(const k of [...st.failedPages.keys()])if(k>q+w+1)st.failedPages.delete(k);
          if(!endFound&&!stopped&&!st.fatal&&more){st.flags.includes('LIST_END_UNCONFIRMED')||st.flags.push('LIST_END_UNCONFIRMED');}
          if(processed()>total()&&st.flags.includes('TARGET_EXTENDED')){st.authoritativeTarget=processed();st.finalObservedTarget=processed();}
          /* integrity check for lists without a total: read the OPPOSITE end of the list (reverse sort); any row not seen yet means rows moved while paging -> read the whole list reversed and add only unseen rows */
          if(endFound&&src.noTotal&&pendingPages().length===0&&st.failedPages.size===0&&src.method==='POST'&&Array.isArray(src.body({page:0,pageSize:st.pageSize}).sort)&&!stopped&&!st.fatal){
            st.phase='verify-reverse';
            const flip2=x=>/,DESC$/i.test(x)?x.replace(/,DESC$/i,',ASC'):x.replace(/,ASC$/i,',DESC');
            const addRows=parsed=>{let added=0;for(const row of parsed.rows){const ref=src.row(row);if(!ref.licenseNumber&&!ref.rowId)continue;const k=rowKey(ref);if(st.rowKeys.has(k))continue;st.rowKeys.add(k);if(ref.licenseNumber)st.licences.add(ref.licenseNumber);st.refs.set(k,ref);if(onRef)try{onRef(ref,k);}catch{}added++;}if(added)st.lastProgressAt=now();return added;};
            const readRev=async pg=>{for(let t=0;t<4&&!stopped;t++){try{const b=src.body({page:pg,pageSize:st.pageSize});const j=await call({method:'POST',url:src.path,body:{...b,sort:b.sort.map(flip2)}},ctx);const parsed=src.parse(j);return {ok:true,n:parsed.rows.length,added:addRows(parsed)};}catch(e){if(['STOPPED','CENTER_LOGIN_REQUIRED','AUTH_FAILED'].includes(e.code)||e.fatal){if(e.code!=='STOPPED')st.fatal=e;return {ok:false};}await sleep(Math.min(15000,1000*2**t));}}return {ok:false};};
            const d1=st.duplicates;let found=0,failedRev=0;
            const probe=await Promise.all([0,1,2].map(readRev));for(const r of probe){if(!r.ok)failedRev++;else found+=r.added;}
            if(found>0&&!stopped&&!st.fatal){
              st.flags.includes('GAP_FILL_REVERSE_SORT')||st.flags.push('GAP_FILL_REVERSE_SORT');
              const pgs=Math.ceil(processed()/st.pageSize)+1,queue=[];for(let p2=3;p2<pgs;p2++)queue.push(p2);
              const rw=async()=>{while(!stopped&&!st.fatal&&queue.length){const r=await readRev(queue.shift());if(!r.ok)failedRev++;else found+=r.added;}};
              await Promise.all(Array.from({length:Math.max(2,Math.min(st.concurrency||4,8))},rw));
            }
            st.duplicates=d1;st.gapFilled=found;if(failedRev)st.flags.includes('REVERSE_VERIFY_PARTIAL')||st.flags.push('REVERSE_VERIFY_PARTIAL');
            st.authoritativeTarget=Math.max(st.authoritativeTarget,processed());st.finalObservedTarget=Math.max(st.finalObservedTarget,processed());st.pages=Math.ceil(st.authoritativeTarget/st.pageSize);
          }
        }
        st.pages=Math.ceil(total()/st.pageSize); // target may have grown
        const extra=pendingPages();if(extra.length&&!stopped&&!st.fatal){st.phase='reconcile';await drain(extra);}
        // live-drift reconciliation: rows inserted/removed while paging shift page boundaries; re-read pages from the tail backwards (bounded) until the gap closes
        if(!stopped&&!st.fatal&&processed()<total()&&pendingPages().length===0){
          st.phase='reconcile';st.flags.includes('LIVE_DRIFT_RECONCILE')||st.flags.push('LIVE_DRIFT_RECONCILE');
          // order: head first (new rows land at the top of newest-first lists), then the tail backwards, then the middle - stop as soon as the gap closes
          const first=src.pageBase,last=src.pageBase+st.pages-1,w=lim.maxConcurrency,order=[],seen=new Set();
          const add=q=>{if(q>=first&&q<=last&&!seen.has(q)){seen.add(q);order.push(q);}};
          for(let q=first;q<first+w;q++)add(q);
          for(let q=last;q>last-(lim.driftReconcileMaxPages||60);q--)add(q);
          // (no full middle re-read: same-order re-reads cannot find moved rows; the reverse-order gap-fill below does)
          for(let k=0;k<order.length&&processed()<total()&&!stopped&&!st.fatal;k+=w){
            const batch=order.slice(k,k+w);
            for(const q of batch)st.completedPages.delete(q);
            await drain(batch);
          }
        }
        if(st.fatal){st.status='failed';st.error=st.fatal.code;return snapshot();}
        if(stopped){st.status='stopped';return snapshot();}
        // final live-total check: if the Center grew while we were listing, fetch the newly added tail/head before declaring complete
        for(let k=0;k<3&&!stopped&&!st.fatal;k++){const before=total();await refreshTarget();if(total()<=before&&pendingPages().length===0)break;st.pages=Math.ceil(total()/st.pageSize);st.phase='reconcile';await drain(pendingPages());}
        /* lists without a total: once the end of the list is CONFIRMED, the observed row count IS the target (rows inserted while paging are real rows) */
        if(src.noTotal&&!st.flags.includes('LIST_END_UNCONFIRMED')&&!st.fatal&&pendingPages().length===0&&st.failedPages.size===0&&processed()>=st.authoritativeTarget){st.authoritativeTarget=processed();st.finalObservedTarget=processed();st.pages=Math.ceil(processed()/st.pageSize);}
        st.phase='list-complete';
        st.status=processed()>=total()&&pendingPages().length===0&&!st.flags.includes('LIST_END_UNCONFIRMED')?'completed':'partial';
        return snapshot();
      }catch(e){st.status=e.code==='CENTER_LOGIN_REQUIRED'?'failed':'failed';st.error=e.code||e.message;return snapshot();}
    }
    /** Retry only what is missing/failed (never a blanket second pass). */
    async function retry(){stopped=false;paused=false;st.fatal=null;st.error=null;st.failedPages.clear();st.lastProgressAt=now();return run();}
    return {run,retry,snapshot,state:st,journalState:()=>({balH:st.balH,pageSize:st.pageSize,authoritativeTarget:st.authoritativeTarget,initialTarget:st.initialTarget,finalObservedTarget:st.finalObservedTarget,completedPages:[...st.completedPages],flags:[...st.flags],pages:st.pages}),
      stop(){stopped=true;for(const a of ctx.inflight)a.abort('STOP');if(resumeRes)resumeRes();},
      pause(){paused=true;st.status='paused';},resume(){paused=false;st.status='fetching';if(resumeRes){resumeRes();resumeWait=null;}},
      /** Watchdog action: abort in-flight requests; the retry loop re-issues them (no new job). */
      kick(){let n=0;for(const a of ctx.inflight){a.abort('STALL');n++;}return n;},
      ctx};
  }
  return {createSourceRun,call,scheduler:sched};
}
root.RasidVNext=Object.assign(root.RasidVNext||{},{createFetchEngine,createScheduler});
if(typeof module!=='undefined'&&module.exports)module.exports={createFetchEngine,createScheduler};
})(typeof globalThis!=='undefined'?globalThis:this);
