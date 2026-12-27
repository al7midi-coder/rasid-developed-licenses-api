(()=>{
'use strict';
if(globalThis.__RASID_CLOSURE_FILE_OBSERVER__)return;
globalThis.__RASID_CLOSURE_FILE_OBSERVER__=true;

const FILE_KEY='rasidClosureLearningLastFileMeta';
const FORM_KEY='rasidClosureLearningFormDataMeta';

document.addEventListener('change',async event=>{
  const input=event?.target;
  if(!(input instanceof HTMLInputElement)||String(input.type||'').toLowerCase()!=='file')return;
  const files=[...(input.files||[])].map(file=>({
    name:String(file.name||''),
    type:String(file.type||''),
    size:Number(file.size||0),
    lastModified:Number(file.lastModified||0)
  }));
  const meta={
    capturedAt:new Date().toISOString(),
    pageUrl:String(location.href||''),
    input:{name:String(input.name||''),id:String(input.id||''),accept:String(input.accept||''),multiple:!!input.multiple},
    files
  };
  try{await chrome.storage.local.set({[FILE_KEY]:meta});}catch{}
},true);

window.addEventListener('message',async event=>{
  if(event.source!==window||event.data?.__rasidClosureFormData!==true)return;
  const entries=Array.isArray(event.data.entries)?event.data.entries.slice(-40):[];
  try{await chrome.storage.local.set({[FORM_KEY]:{capturedAt:new Date().toISOString(),pageUrl:String(location.href||''),entries}});}catch{}
});
})();
