/* Rasid vNext — Checkpoint store. Written after every successful page; resume only pending pages. */
(function(root){'use strict';
function createCheckpointStore(persist){ // persist: {save(key,obj), load(key)} (chrome.storage in the SW; in-memory in tests)
  const mem=new Map();
  const store=persist||{save:async(k,v)=>{mem.set(k,JSON.stringify(v));},load:async k=>mem.has(k)?JSON.parse(mem.get(k)):null};
  const key=(jobId,sourceId)=>`vnext:cp:${jobId}:${sourceId}`;
  return {
    key,
    async save(jobId,sourceId,cp){const out={jobId,sourceId,authoritativeTarget:cp.authoritativeTarget,processedRows:cp.processedRows,uniqueIds:cp.uniqueIds,completedPages:[...cp.completedPages],pendingPages:[...cp.pendingPages],failedPages:[...cp.failedPages],pageSize:cp.pageSize,lastProgressAt:cp.lastProgressAt,updatedAt:Date.now()};await store.save(key(jobId,sourceId),out);return out;},
    async load(jobId,sourceId){return store.load(key(jobId,sourceId));}
  };
}
root.RasidVNext=Object.assign(root.RasidVNext||{},{createCheckpointStore});
if(typeof module!=='undefined'&&module.exports)module.exports={createCheckpointStore};
})(typeof globalThis!=='undefined'?globalThis:this);
