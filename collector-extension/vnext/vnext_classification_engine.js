/* Rasid vNext — Classification Engine. ONE engine for every feature; the geometry/dependency logic is injected
   (Rasid's existing classifier + settings). Settings are frozen when a stream/run starts.
   It runs as a stream with its own queue so classification proceeds WHILE fetch/details are still running, and never blocks them. */
(function(root){'use strict';
const MISSING='unclassifiable_missing_coordinates';
function createClassificationEngine({classifier,loadSettings,yieldFn=()=>new Promise(r=>setTimeout(r,0)),batch=25}){
  async function freeze(){
    const s=loadSettings?await loadSettings():{};
    return Object.freeze({settingsVersion:s.version||s.updatedAt||'unversioned',settingsSnapshot:JSON.parse(JSON.stringify(s))});
  }
  const hasCoords=r=>Number.isFinite(r.lat)&&Number.isFinite(r.lng)&&r.lat&&r.lng;
  async function createStream({feature}={}){
    let snap=await freeze();
    const recs=new Map(),results=new Map(),queue=[];let running=null;
    const st={total:0,classified:0,dependent:0,nonDependent:0,[MISSING]:0,errors:0,byDepartment:{},byReason:{},byLayer:{}};
    const bump=(o,k,n)=>{if(k===undefined||k===null)return;o[k]=(o[k]||0)+n;if(o[k]<=0)delete o[k];};
    const contrib=(r,n)=>{
      if(!r)return;
      if(r.reason===MISSING){st[MISSING]+=n;return;}
      if(r.error){st.errors+=n;return;}
      st.classified+=n;bump(st.byReason,r.reason||'',n);
      if(r.dependency==='تابع'){st.dependent+=n;bump(st.byDepartment,r.department||'(بدون إدارة)',n);bump(st.byLayer,r.matchedLayer||'(غير محدد)',n);}else st.nonDependent+=n;
    };
    async function one(r){
      if(!hasCoords(r))return {key:r.key,licenseNumber:r.licenseNumber,source:r.source,dependency:null,department:null,distance:null,matchedLayer:null,sensitivity:null,reason:MISSING};
      try{const c=await classifier({licenseNumber:r.licenseNumber,lat:r.lat,lng:r.lng,source:r.source,feature},snap.settingsSnapshot);
        return {key:r.key,licenseNumber:r.licenseNumber,lat:r.lat,lng:r.lng,source:r.source,dependency:c.dependency,department:c.department,distance:c.distance,matchedLayer:c.matchedLayer,sensitivity:c.sensitivity,reason:c.reason||'',settingsVersion:snap.settingsVersion};}
      catch(e){return {key:r.key,licenseNumber:r.licenseNumber,lat:r.lat,lng:r.lng,source:r.source,dependency:null,error:true,reason:'classification_error:'+String(e?.message||e)};}
    }
    function pump(){
      if(running)return running;
      running=(async()=>{try{while(queue.length){const chunk=queue.splice(0,batch);for(const rec of chunk){const prev=results.get(rec.key);const next=await one(rec);contrib(prev,-1);results.set(rec.key,next);contrib(next,1);}await yieldFn();}}finally{running=null;}})();
      return running;
    }
    function push(rec){rec=rec.key===undefined?{...rec,key:rec.licenseNumber}:rec;if(!recs.has(rec.key))st.total++;recs.set(rec.key,rec);queue.push(rec);pump();}
    async function idle(){while(running||queue.length)await pump();}
    const queued=()=>queue.length+(running?1:0);
    /** Plan B. mode 'missing' = only records without a valid result (errors / not yet analysed); 'all' = refreeze settings and redo everything. */
    async function reclassify({mode='missing'}={}){
      await idle();
      if(mode==='all'){snap=await freeze();}
      let n=0;
      for(const [k,rec] of recs){const r=results.get(k);
        const need=mode==='all'||!r||r.error===true||(r.reason===MISSING&&hasCoords(rec));
        if(need){queue.push(rec);n++;}}
      pump();await idle();return n;
    }
    /** Manual override (map: add-as-dependent with a chosen department, or remove). dependency=null restores the automatic result. */
    async function override(licenseNumber,{dependency=null,department=null}={}){
      let key=null;for(const [k,r] of results){if(String(r.licenseNumber)===String(licenseNumber)){key=k;break;}}
      if(key===null)for(const [k,rec] of recs){if(String(rec.licenseNumber)===String(licenseNumber)){key=k;break;}}
      if(key===null)return false;
      const prev=results.get(key),rec=recs.get(key);
      if(!dependency){if(rec){const nx=await one(rec);contrib(prev,-1);results.set(key,nx);contrib(nx,1);}return true;}
      const base=prev||{key,licenseNumber:String(licenseNumber)};
      const next={...base,key,dependency,department:dependency==='تابع'?(department||base.department||null):null,reason:'تصنيف يدوي',matchedLayer:'يدوي',manual:true,error:undefined};delete next.error;
      if(prev)contrib(prev,-1);results.set(key,next);contrib(next,1);return true;
    }
    const stats=()=>({total:st.total,classified:st.classified,analyzed:st.classified,dependent:st.dependent,nonDependent:st.nonDependent,unclassified:st[MISSING],[MISSING]:st[MISSING],errors:st.errors,pending:Math.max(0,st.total-st.classified-st[MISSING]-st.errors),queued:queued(),byDepartment:{...st.byDepartment},byReason:{...st.byReason},byLayer:{...st.byLayer}});
    return {push,idle,reclassify,override,stats,get settingsVersion(){return snap.settingsVersion;},get settingsSnapshot(){return snap.settingsSnapshot;},resultsList:()=>[...results.values()],resultOf:k=>results.get(k),recordCount:()=>recs.size,
      snapshot:()=>({settingsVersion:snap.settingsVersion,settingsSnapshot:snap.settingsSnapshot,results:[...results.values()],stats:stats()}),freshSettings:freeze};
  }
  /** Batch convenience (same engine, same snapshot semantics). */
  async function classify(records,{feature}={}){const s=await createStream({feature});for(const r of records)s.push(r);await s.idle();return s.snapshot();}
  return {createStream,classify};
}
root.RasidVNext=Object.assign(root.RasidVNext||{},{createClassificationEngine});
if(typeof module!=='undefined'&&module.exports)module.exports={createClassificationEngine};
})(typeof globalThis!=='undefined'?globalThis:this);
