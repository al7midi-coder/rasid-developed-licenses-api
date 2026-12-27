/* Rasid Collector — make the Center render its desktop layout on phones/tablets (its small-screen gate is CSS-width based). */
(function(){
'use strict';
try{
  const small=Math.min(screen.width||9999,window.innerWidth||9999)<1100;
  if(!small)return;
  const apply=()=>{
    const head=document.head||document.documentElement;if(!head)return false;
    let m=document.querySelector('meta[name="viewport"]');
    if(!m){m=document.createElement('meta');m.name='viewport';head.appendChild(m);}
    if(m.getAttribute('content')!=='width=1280')m.setAttribute('content','width=1280');
    return true;
  };
  apply();
  new MutationObserver(apply).observe(document.documentElement,{childList:true,subtree:true,attributes:true,attributeFilter:['content']});
}catch(e){}
})();
