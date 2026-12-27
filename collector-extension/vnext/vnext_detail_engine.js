/* Rasid vNext — Detail Engine. Fetches the details a source's list lacks (coordinates, status...), once per unique detail key. */
(function(root){'use strict';
const R=()=>root.RasidVNext||{};
function genericCoordinates(d){ // fallback walker when a source has no explicit extractor
  let best=null;const walk=o=>{if(best||!o||typeof o!=='object')return;const x=Number(o.xCoordinate??o.lng??o.longitude??o.x),y=Number(o.yCoordinate??o.lat??o.latitude??o.y);
    if(Number.isFinite(x)&&Number.isFinite(y)&&x&&y&&x>30&&x<60&&y>15&&y<35){best={lng:x,lat:y};return;}for(const v of Object.values(o))walk(v);};
  walk(d);return best;
}
function createDetailEngine({engine,metrics,sleep=ms=>new Promise(r=>setTimeout(r,ms)),concurrency=12}){
  /** run(run, existing?) — returns {byLicence: Map, stats}. */
  async function run(srcRun,src,{existing,onProgress,onResult,known}={}){
    const cfg=src.detail||{};const stats={cached:0,required:Boolean(cfg.required),target:0,processed:0,failed:0,withCoordinates:0,unclassifiable_missing_coordinates:0};
    const byLicence=existing||new Map();const rk=r=>r.rowId?r.licenseNumber+'~'+r.rowId:r.licenseNumber;
    if(!cfg.required)return {byLicence,stats,skipped:true};
    // one request per unique detail key (e.g. permitId); every list row sharing the key receives the same result
    const groups=new Map();
    for(const ref of srcRun.state.refs.values()){const k=ref[cfg.key]||ref.rowId;if(!k)continue;(groups.get(k)||groups.set(k,[]).get(k)).push(ref);}
    stats.target=groups.size;
    // coordinates already known (Collector DB) are reused: one request is saved per fully-known group. Only sources that opt in (cfg.cacheable).
    if(known&&cfg.cacheable){for(const [k,refs] of groups){if(refs.every(r=>known.get(String(r.licenseNumber))&&!byLicence.get(rk(r))?.ok)){const c=known.get(String(refs[0].licenseNumber));const entry={ok:true,coords:c,fields:undefined,cached:true};for(const r of refs)byLicence.set(rk(r),entry);stats.cached++;stats.withCoordinates+=refs.length;onResult&&onResult(refs,entry);}}}
    const keys=[...groups.keys()].filter(k=>![...groups.get(k)].every(r=>byLicence.get(rk(r))?.ok));
    stats.processed=stats.target-keys.length;
    let cursor=0;
    const extract=cfg.coordinates||genericCoordinates;
    const worker=async()=>{
      while(cursor<keys.length&&!srcRun.ctx.stopped()){
        const key=keys[cursor++];const refs=groups.get(key);
        try{
          const ref=refs[0];const reqRef={...ref,[cfg.key]:key,rowId:ref.rowId};
          const j=await engine.call(R().registry.buildDetailRequest(src,reqRef),srcRun.ctx);
          const coords=extract(j?.data??j);const fields=cfg.fields?cfg.fields(j?.data??j):undefined;
          const entry={ok:true,coords,fields};for(const r of refs){byLicence.set(rk(r),entry);}onResult&&onResult(refs,entry);
          stats.processed++;coords?stats.withCoordinates+=refs.length:stats.unclassifiable_missing_coordinates+=refs.length;
        }catch(e){if(e.code==='STOPPED')return;stats.failed++;const entry={ok:false,error:e.code||'FAILED'};for(const r of refs)byLicence.set(rk(r),entry);onResult&&onResult(refs,entry);}
        srcRun.state.lastProgressAt=Date.now();metrics?.progress(stats.processed);
        onProgress&&onProgress({...stats});
      }
    };
    await Promise.all(Array.from({length:Math.min(concurrency,Math.max(1,keys.length))},worker));
    return {byLicence,stats};
  }
  /** Streaming detail pipeline: refs are pushed AS LIST PAGES ARRIVE; details are fetched in parallel with the list (one request per unique key). */
  function stream(srcRun,src,{existing,onProgress,onResult,known,forgiven,concurrency:conc=concurrency}={}){
    const cfg=src.detail||{};const stats={cached:0,required:Boolean(cfg.required),target:0,processed:0,failed:0,withCoordinates:0,unclassifiable_missing_coordinates:0};
    const byLicence=existing||new Map();const rk=r=>r.rowId?r.licenseNumber+'~'+r.rowId:r.licenseNumber;
    if(!cfg.required)return {push(){},finish(){},done:Promise.resolve({byLicence,stats,skipped:true}),byLicence,stats};
    const groups=new Map(),queue=[],wakers=[];let finished=false;
    const wake=()=>{while(wakers.length)wakers.shift()();};
    const extract=cfg.coordinates||genericCoordinates;
    const apply=(g,entry)=>{g.entry=entry;for(const r of g.refs)byLicence.set(rk(r),entry);onResult&&onResult(g.refs,entry);};
    const count=(g,entry)=>{if(entry.ok){entry.coords?stats.withCoordinates+=g.refs.length:stats.unclassifiable_missing_coordinates+=g.refs.length;}};
    function push(ref){
      const k=ref[cfg.key]||ref.rowId;if(!k)return;
      let g=groups.get(k);
      if(g){g.refs.push(ref);if(g.entry){byLicence.set(rk(ref),g.entry);if(g.entry.ok){g.entry.coords?stats.withCoordinates++:stats.unclassifiable_missing_coordinates++;}onResult&&onResult([ref],g.entry);}return;}
      g={refs:[ref],entry:null};groups.set(k,g);stats.target++;
      /* v0.27.55: a detail that kept failing across several resume rounds while the connection was healthy is a recorded EXCEPTION (no coordinates -> unclassified / manual triage), never a reason to hold the whole job in an endless resume loop */
      const fg=forgiven&&forgiven.get(src.id+'|'+k);
      if(fg){const entry={ok:true,coords:null,fields:undefined,detailFailed:true,error:String(fg),forgiven:true};stats.processed++;stats.detailExceptions=(stats.detailExceptions||0)+1;(stats.exceptions=stats.exceptions||[]);if(stats.exceptions.length<200)stats.exceptions.push({licenseNumber:String(ref.licenseNumber),key:k,error:String(fg)});apply(g,entry);count(g,entry);return;}
      const have=byLicence.get(rk(ref));
      if(have?.ok&&(have.coords||have.legacyOnly)){g.entry=have;stats.processed++;count(g,have);onResult&&onResult(g.refs,have);return;}
      const kc=known&&cfg.cacheable&&!cfg.fields?known.get(String(ref.licenseNumber)):null;
      if(kc){const entry={ok:true,coords:kc,fields:undefined,cached:true};stats.cached++;stats.processed++;apply(g,entry);count(g,entry);return;}
      queue.push(k);wake();
    }
    // adaptive parallelism: start at `conc`, grow while error-free (up to maxConc), halve on errors; latency alone never throttles
    const maxConc=Math.max(conc,Number(cfg.maxConcurrency||48));let cur=Math.min(maxConc,Math.max(conc,24)),active=0,win={n:0,bad:0};
    const adapt=ok=>{win.n++;if(!ok)win.bad++;if(win.n>=20){if(win.bad>=3)cur=Math.max(8,Math.floor(cur/2));else if(win.bad===0)cur=Math.min(maxConc,cur+8);win={n:0,bad:0};}stats.concurrency=cur;};
    /* legacy (v1-only) permits: street name + gisMapId from the v1 flow detail; coordinates only if the payload really has them */
    const legacyFlowStreet=async(ref,ctx)=>{const fid=ref&&(ref.flowId||ref.rowId);if(!fid)return undefined;
      const j=await engine.call({method:'GET',url:`/gateway/prmt-be/api/v1/flow/${encodeURIComponent(fid)}`},ctx);const d=j?.data??j;const pm=d?.permitDetailModel||d;if(!pm||typeof pm!=='object')return undefined;
      const names=[];const add=v=>{const t=String(v??'').trim();if(t&&!names.includes(t))names.push(t);};
      add(pm.workPath&&pm.workPath.streetsInPath);(Array.isArray(pm.permitRoutes)?pm.permitRoutes:[]).forEach(r=>add(r&&r.streetsName));
      const gis=String(pm.gisMapId??'').trim();const fields={};if(names.length)fields['اسم الشارع']=names.join('، ');if(gis)fields['gisMapId']=gis;const gov=(Array.isArray(pm.permitRoutes)?pm.permitRoutes:[]).map(r=>String(r&&r.governorate||'').trim()).find(Boolean);if(gov)fields['المحافظة']=gov;
      /* v0.27.50: the v1 flow detail (HTTP 200) carries the whole permit (consultant, contractor, project, dates, duration, path size, lab...) -> same Arabic-column mapper as the developed permit detail; never overwrites street/governorate found above */
      try{const mp=R().registry&&R().registry.mapPermitDetailFields;if(mp){const m=mp(pm);for(const [k,v] of Object.entries(m||{}))if(v!==''&&v!=null&&fields[k]===undefined&&!/^(رقم الرخصة|البلدية)$/.test(k))fields[k]=v;}}catch{}
      const x=Number(pm.xcoordinate),y=Number(pm.ycoordinate);const coords=(Number.isFinite(x)&&Number.isFinite(y)&&x>40&&x<55&&y>20&&y<30)?{lat:y,lng:x}:null;
      return Object.keys(fields).length||coords?{fields:Object.keys(fields).length?fields:undefined,coords}:undefined;};
    const worker=async()=>{
      while(true){
        if(srcRun.ctx.stopped())return;
        if(active>=cur&&queue.length){await new Promise(r=>setTimeout(r,10));continue;}
        const key=queue.shift();
        if(key===undefined){if(finished)return;await new Promise(r=>wakers.push(r));continue;}
        const g=groups.get(key);const ref=g.refs[0];active++;
        let requeue=false;
        try{
          const j=await engine.call(R().registry.buildDetailRequest(src,{...ref,[cfg.key]:key,rowId:ref.rowId}),srcRun.ctx);
          const entry={ok:true,coords:extract(j?.data??j),fields:cfg.fields?cfg.fields(j?.data??j):undefined};
          stats.processed++;apply(g,entry);count(g,entry);adapt(true);
        }catch(e){if(e.code==='STOPPED')return;
          /* connection/auth loss is not a per-record failure: keep the key queued and wait for the session to come back */
          if(/AUTH_TOKEN_MISSING|CENTER_LOGIN_REQUIRED|^AUTH_|LOGIN_REQUIRED/i.test(String(e.code||e.message||''))){queue.unshift(key);requeue=true;}
          else if(e.code==='HTTP_400'&&cfg.fallbackPath){ /* permit exists only in the legacy v1 store: it carries no coordinates anywhere in the Center API -> record it as explained (not an error) */
            /* v0.27.47: flow/{flowId} answers 200 (no 401 -> no token renewal) -> read it first; only fall back to the 401-prone v1 permit call when the flow carries nothing */
            let pre;try{pre=await legacyFlowStreet(ref,srcRun.ctx);}catch(e4){if(e4&&e4.code==='STOPPED')return;pre=undefined;}
            if(pre&&(pre.coords||pre.fields)){const entry={ok:true,coords:pre.coords||null,fields:pre.fields,legacyOnly:true,forbidden:!pre.coords,streetOnly:!pre.coords&&!!pre.fields};stats.processed++;stats.legacyOnly=(stats.legacyOnly||0)+1;if(!pre.coords)stats.forbidden=(stats.forbidden||0)+1;apply(g,entry);count(g,entry);adapt(true);}
            else try{const j2=await engine.call({method:'GET',url:cfg.fallbackPath({...ref,[cfg.key]:key})},srcRun.ctx);const entry={ok:true,coords:extract(j2?.data??j2),fields:cfg.fields?cfg.fields(j2?.data??j2):undefined,legacyOnly:true};stats.processed++;stats.legacyOnly=(stats.legacyOnly||0)+1;apply(g,entry);count(g,entry);adapt(true);}
            catch(e2){if(e2.code==='STOPPED')return;
              /* the Center denies this permit to the current account (401/403 on both v2 and v1): explained, not a failure — it stays without coordinates (unclassifiable) and is counted as `forbidden` */
              if(e2.code==='AUTH_FAILED'&&[401,403].includes(Number(e2.status))){
                /* v0.27.47: the permit endpoints deny/miss this legacy permit, but GET /api/v1/flow/{flowId} still carries its street name and gisMapId (no x/y) -> keep them and mark the record as street-only (still unclassifiable by distance, never guessed) */
                let sf;try{sf=await legacyFlowStreet(ref,srcRun.ctx);}catch(e3){if(e3&&e3.code==='STOPPED')return;sf=undefined;}
                const entry={ok:true,coords:sf&&sf.coords||null,fields:sf&&sf.fields,legacyOnly:true,forbidden:true,streetOnly:!!(sf&&sf.fields)};stats.processed++;stats.forbidden=(stats.forbidden||0)+1;apply(g,entry);count(g,entry);adapt(true);}
              else{stats.failed++;(stats.errCodes=stats.errCodes||{})[e2.code||'FAILED']=((stats.errCodes||{})[e2.code||'FAILED']||0)+1;apply(g,{ok:false,error:e2.code||'FAILED'});adapt(false);}}}
          else{stats.failed++;(stats.errCodes=stats.errCodes||{})[e.code||'FAILED']=((stats.errCodes||{})[e.code||'FAILED']||0)+1;apply(g,{ok:false,error:e.code||'FAILED'});adapt(false);}}
        finally{active--;}
        if(requeue){await new Promise(r=>setTimeout(r,3000));continue;}
        srcRun.state.lastProgressAt=Date.now();metrics?.progress(stats.processed);onProgress&&onProgress({...stats});
      }
    };
    const workers=Array.from({length:maxConc},worker);stats.concurrency=cur;
    const done=Promise.all(workers).then(()=>({byLicence,stats}));
    return {push,finish(){finished=true;wake();},done,byLicence,stats};
  }
  return {run,stream,genericCoordinates};
}
root.RasidVNext=Object.assign(root.RasidVNext||{},{createDetailEngine});
if(typeof module!=='undefined'&&module.exports)module.exports={createDetailEngine,genericCoordinates};
})(typeof globalThis!=='undefined'?globalThis:this);
