(()=>{
  if(window.__RASID_TARGET_LOOKUP_RELAY_V2413__) return;
  window.__RASID_TARGET_LOOKUP_RELAY_V2413__=true;
  window.addEventListener('message',ev=>{
    if(ev.source!==window) return;
    // content.js installs the durable, ordered relay once document_idle fires.
    // Keeping this document_start relay active after that point duplicates every
    // collector event and can surface an unhandled "Receiving end does not exist"
    // rejection while the MV3 worker is restarting.
    if(window.__RASID_PASSIVE_BRIDGE_INSTALLED__) return;
    const msg=ev.data;
    if(msg?.__rasidDirectCollector===true && (msg.payload?.targetLookupRequestId||msg.payload?.platformCollectorJobId)){
      try{
        chrome.runtime.sendMessage({type:'DIRECT_API_EVENT',event:msg.payload},()=>{
          // Reading lastError consumes the expected transient channel failure;
          // content.js will own delivery as soon as its durable relay is ready.
          void chrome.runtime.lastError;
        });
      }catch{}
    }
  });
})();
