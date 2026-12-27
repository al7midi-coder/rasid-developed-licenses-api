'use strict';
/* Rasid Collector 0.27.24 — automatic reconnection after an extension reload/update.
   Chrome orphans the content scripts already running in open tabs when an MV3 extension is reloaded: the Rasid page then gets
   EXTENSION_CONTEXT_INVALIDATED until the user refreshes it. Here the service worker re-injects the isolated-world scripts into the
   tabs that are ALREADY open (Rasid platform + Center) so the channel comes back on its own. Unfinished jobs resume from the journal. */
(()=>{
  if(typeof chrome==='undefined'||!chrome.runtime||!chrome.tabs||!chrome.scripting||globalThis.__RASID_RECONNECT__)return;
  globalThis.__RASID_RECONNECT__=true;
  const PLATFORM=['https://sustaqua.com/*','https://*.sustaqua.com/*','https://rasid-platform-2026.web.app/*','https://rasid-platform-2026.firebaseapp.com/*','https://*.web.app/*','https://*.firebaseapp.com/*','http://127.0.0.1:8765/*','http://localhost:8765/*'];
  const CENTER=['https://es.ripc.gov.sa/*'];
  const run=(tabId,allFrames,files)=>chrome.scripting.executeScript({target:{tabId,allFrames},files}).catch(()=>{});
  async function reinject(){
    try{for(const t of await chrome.tabs.query({url:PLATFORM})){if(t.id==null||t.discarded)continue;await run(t.id,false,['platform_bridge.js']);}}catch{}
    try{for(const t of await chrome.tabs.query({url:CENTER})){if(t.id==null||t.discarded)continue;await run(t.id,true,['target_lookup_relay.js','content.js','closure_learning_file_observer.js']);}}catch{}
  }
  globalThis.__rasidReinjectTabs=reinject;
  chrome.runtime.onInstalled.addListener(d=>{if(d&&(d.reason==='update'||d.reason==='install'))setTimeout(()=>{reinject();},400);});
})();
