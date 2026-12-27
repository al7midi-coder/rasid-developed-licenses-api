/* Rasid vNext — durable job journal. A job survives a service-worker restart / extension reload: its meta, per-source page checkpoint,
   list refs and fetched details are appended incrementally to a store (IndexedDB in the SW; Map in tests). Resume re-reads ONLY what is missing. */
(function(root){'use strict';
const CHUNK=2000;
function memStore(){const m=new Map();return {async put(k,v){m.set(k,JSON.stringify(v));},async get(k){return m.has(k)?JSON.parse(m.get(k)):null;},async keys(prefix){return [...m.keys()].filter(k=>k.startsWith(prefix)).sort();},async del(k){m.delete(k);},_m:m};}
function createJournal(store=memStore()){
  const seq=new Map(); // jobId|srcId|kind -> next chunk number
  const next=async(jobId,srcId,kind)=>{const id=`${jobId}|${srcId}|${kind}`;if(!seq.has(id)){const ks=await store.keys(`j:${id}|`);seq.set(id,ks.length);}const n=seq.get(id);seq.set(id,n+1);return n;};
  const pad=n=>String(n).padStart(6,'0');
  return {
    store,
    async saveMeta(jobId,meta){await store.put(`m:${jobId}`,{...meta,jobId,savedAt:Date.now()});},
    async append(jobId,srcId,kind,entries){ // kind: 'refs' | 'det' ; entries: [[key,value],...]
      for(let i=0;i<entries.length;i+=CHUNK){const n=await next(jobId,srcId,kind);await store.put(`j:${jobId}|${srcId}|${kind}|${pad(n)}`,entries.slice(i,i+CHUNK));}
    },
    async loadJob(jobId){
      const meta=await store.get(`m:${jobId}`);if(!meta)return null;
      const sources={};
      for(const sid of meta.sourceIds||[]){const refs=new Map(),det=new Map();
        for(const k of await store.keys(`j:${jobId}|${sid}|refs|`))for(const [a,b] of (await store.get(k))||[])refs.set(a,b);
        for(const k of await store.keys(`j:${jobId}|${sid}|det|`))for(const [a,b] of (await store.get(k))||[])det.set(a,b);
        sources[sid]={refs,det};}
      return {meta,sources};
    },
    async listMeta(){const out=[];for(const k of await store.keys('m:')){const m=await store.get(k);if(m)out.push(m);}return out;},
    async listRecentCompleted(maxAgeMs){const out=[];for(const k of await store.keys('m:')){const m=await store.get(k);if(m&&m.status==='completed'&&!m.discarded&&Date.now()-(m.savedAt||0)<=maxAgeMs)out.push(m);}return out;},
    async listUnfinished(){const out=[];for(const k of await store.keys('m:')){const m=await store.get(k);if(m&&!['completed','stopped'].includes(m.status)&&!m.discarded)out.push(m);}return out;},
    async discard(jobId){const m=await store.get(`m:${jobId}`);if(m)await store.put(`m:${jobId}`,{...m,discarded:true});},
    async remove(jobId){for(const k of await store.keys(`j:${jobId}|`))await store.del(k);await store.del(`m:${jobId}`);}
  };
}
root.RasidVNext=Object.assign(root.RasidVNext||{},{createJournal,memJournalStore:memStore});
if(typeof module!=='undefined'&&module.exports)module.exports={createJournal,memStore};
})(typeof globalThis!=='undefined'?globalThis:this);
