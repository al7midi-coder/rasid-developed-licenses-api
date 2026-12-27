(()=>{
'use strict';
if(window.__RASID_CLOSURE_FORMDATA_PROBE__)return;
window.__RASID_CLOSURE_FORMDATA_PROBE__=true;
const recent=[];
const MAX=100;
const sensitive=/authorization|token|password|cookie|secret|session|jwt|api[-_]?key/i;
function summary(name,value){
  const key=String(name||'');
  if(sensitive.test(key))return {name:key,value:'[REDACTED]'};
  if(typeof File!=='undefined'&&value instanceof File)return {name:key,file:{name:String(value.name||''),type:String(value.type||''),size:Number(value.size||0)}};
  if(typeof Blob!=='undefined'&&value instanceof Blob)return {name:key,blob:{type:String(value.type||''),size:Number(value.size||0)}};
  const text=String(value??'');
  return {name:key,value:text.length>500?text.slice(0,500)+'…':text};
}
function emit(item){
  recent.push({...item,at:new Date().toISOString()});
  if(recent.length>MAX)recent.splice(0,recent.length-MAX);
  try{window.postMessage({__rasidClosureFormData:true,entries:recent.slice(-40)},'*');}catch{}
}
const proto=window.FormData?.prototype;
if(!proto)return;
const nativeAppend=proto.append;
const nativeSet=proto.set;
if(typeof nativeAppend==='function')proto.append=function(name,value,...rest){try{emit({operation:'append',...summary(name,value)});}catch{}return nativeAppend.call(this,name,value,...rest);};
if(typeof nativeSet==='function')proto.set=function(name,value,...rest){try{emit({operation:'set',...summary(name,value)});}catch{}return nativeSet.call(this,name,value,...rest);};
})();
