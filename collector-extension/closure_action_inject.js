(()=>{
'use strict';
if(window.__RASID_CLOSURE_ACTION_EXECUTOR_V3__)return;
window.__RASID_CLOSURE_ACTION_EXECUTOR_V3__=true;

const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const safe=v=>String(v??'').trim();
const norm=v=>safe(v).normalize('NFKD').replace(/[\u064B-\u065F\u0670ـ]/g,'').replace(/[أإآٱ]/g,'ا').replace(/ى/g,'ي').replace(/ة/g,'ه').replace(/\s+/g,' ').trim().toLowerCase();
const normNumber=v=>String(v??'').replace(/[^0-9]/g,'').replace(/^0+(?=\d)/,'');
const visible=el=>{if(!el)return false;const r=el.getBoundingClientRect();const s=getComputedStyle(el);return r.width>0&&r.height>0&&s.visibility!=='hidden'&&s.display!=='none'&&!el.disabled&&el.getAttribute('aria-disabled')!=='true'};
const clickableSelector='button,[role="button"],a,.btn';

function decisionFromStatus(status){const s=norm(status);if(/معاد|اعاده|اعيد|مرفوض|رفض/u.test(s))return'مرفوض';if(/مقبول|تم القبول|مغلق/u.test(s))return'مقبول';return''}
function isSupervisor(status){const s=norm(status);return /تحت معالج[هة] الجه[هة] (?:المشرف[هة]|الاشرافي[هة])/u.test(s)}
function isOwner(status){return norm(status).includes(norm('تحت معالجة الجهة المالكة'))}
function isCenter(status){const s=norm(status);return s.includes(norm('تحت معالجة المركز'))||s.includes('waiting ripc review')}
function err(message,code){const e=new Error(message);e.code=code;return e}

function pageState(){
  const text=String(document.body?.innerText||'').replace(/\r/g,'');
  const lines=text.split('\n').map(x=>x.trim()).filter(Boolean);
  const statuses=['معاد من قبل الجهة المشرفة','معاد من قبل الجهة الإشرافية','معاد من قبل الجهة الاشرافية','تحت معالجة الجهة المشرفة','تحت معالجة الجهة الإشرافية','تحت معالجة الجهة الاشرافية','تحت معالجة الجهة المالكة','تحت معالجة المركز','مقبول','مرفوض'];
  let centerStatus='';
  for(let i=0;i<lines.length&&!centerStatus;i++){
    if(!/حالة\s*(?:طلب\s*)?(?:الإغلاق|الاغلاق)|حالة\s*الطلب/u.test(lines[i]))continue;
    for(let j=i;j<=Math.min(lines.length-1,i+4)&&!centerStatus;j++)for(const s of statuses)if(norm(lines[j]).includes(norm(s))){centerStatus=s;break;}
  }
  if(!centerStatus){const joined=norm(text);for(const s of statuses)if(joined.includes(norm(s))){centerStatus=s;break;}}
  let centerReason='';
  for(const re of [/سبب\s*الإعادة\s*من\s*الجهة\s*(?:الإشرافية|الاشرافية|المشرفة)\s*[:：]?\s*([^\n]+)/u,/سبب\s*الرفض\s*[:：]?\s*([^\n]+)/u,/سبب\s*الإعادة\s*[:：]?\s*([^\n]+)/u]){const m=text.match(re);if(m?.[1]){centerReason=m[1].trim();break;}}
  const titleMatch=text.match(/(?:طلب\s*(?:إغلاق|اغلاق|إلغاء|الغاء)\s*رخصة\s*رقم|الرخصة\s*رقم)\s*[:#-]?\s*([0-9٠-٩۰-۹]+)/u);
  const licenseNumber=titleMatch?.[1]?normNumber(titleMatch[1]):'';
  return {centerStatus,centerReason,licenseNumber,text};
}

function textOf(el){return norm(`${el?.innerText||''} ${el?.textContent||''} ${el?.getAttribute?.('aria-label')||''} ${el?.title||''}`)}
function findActionButton(labels,root=document){const wanted=labels.map(norm);const all=[...root.querySelectorAll(clickableSelector)].filter(visible);return all.find(el=>wanted.some(x=>textOf(el)===x||textOf(el).startsWith(`${x} `)||textOf(el).endsWith(` ${x}`)))||null}
function visibleDialog(){const selectors='[role="dialog"],.modal.show,.modal-dialog,.mat-mdc-dialog-container,.mat-dialog-container,.p-dialog,.ant-modal';const a=[...document.querySelectorAll(selectors)].filter(el=>{const r=el.getBoundingClientRect();const s=getComputedStyle(el);return r.width>0&&r.height>0&&s.display!=='none'&&s.visibility!=='hidden'});return a.at(-1)||null}
async function waitDialog(timeout=6000){const t=Date.now();while(Date.now()-t<timeout){const d=visibleDialog();if(d)return d;await sleep(150)}return null}
async function waitTerminal(timeout=25000){const t=Date.now();let last=pageState();while(Date.now()-t<timeout){last=pageState();if(decisionFromStatus(last.centerStatus))return last;await sleep(350)}return last}
async function waitOwnerTransition(timeout=25000){const t=Date.now();let last=pageState();while(Date.now()-t<timeout){last=pageState();if(last.centerStatus&&!isOwner(last.centerStatus))return last;await sleep(350)}return last}
function setNativeValue(el,value){const proto=el instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;const setter=Object.getOwnPropertyDescriptor(proto,'value')?.set;if(setter)setter.call(el,value);else el.value=value;el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}))}
function fillReturnReason(scope,reason){const controls=[...scope.querySelectorAll('textarea,input:not([type="hidden"]),[contenteditable="true"]')].filter(visible);let target=controls.find(el=>/سبب|ملاحظ|تعليق|reason|remark|note/u.test(norm(`${el.name||''} ${el.id||''} ${el.placeholder||''} ${el.getAttribute('aria-label')||''}`)))||null;if(!target&&controls.length===1)target=controls[0];if(!target)throw err('تعذر العثور على حقل سبب الإعادة في نافذة المركز؛ لم يتم اعتماد أي قرار.','CENTER_RETURN_REASON_FIELD_NOT_FOUND');if(target.getAttribute('contenteditable')==='true'){target.textContent=reason;target.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText',data:reason}))}else setNativeValue(target,reason);const selects=[...scope.querySelectorAll('select')].filter(visible);for(const select of selects){const option=[...select.options].find(o=>safe(o.value)==='26');if(option){select.value=option.value;select.dispatchEvent(new Event('change',{bubbles:true}))}}}
function attachFiles(scope,attachments){const list=Array.isArray(attachments)?attachments:[];if(!list.length)return;const input=[...scope.querySelectorAll('input[type="file"]')].find(visible)||scope.querySelector('input[type="file"]');if(!input)throw err('تعذر العثور على حقل المرفقات في نافذة المركز؛ لم يتم اعتماد أي قرار.','CENTER_ATTACHMENT_FIELD_NOT_FOUND');const dt=new DataTransfer();for(const item of list){const binary=atob(safe(item.base64));const bytes=new Uint8Array(binary.length);for(let i=0;i<binary.length;i++)bytes[i]=binary.charCodeAt(i);dt.items.add(new File([bytes],safe(item.name),{type:safe(item.type)||'application/octet-stream'}))}input.files=dt.files;input.dispatchEvent(new Event('change',{bubbles:true}))}
function confirmButton(scope,decision){const labels=decision==='مرفوض'?['تأكيد الإعادة','إعادة الطلب','اعادة الطلب','تأكيد','إرسال','ارسال','اعتماد']:['تأكيد القبول','قبول الطلب','تأكيد','نعم','اعتماد'];return findActionButton(labels,scope)}

Object.defineProperty(window,'__RASID_CLOSURE_ACTION_READY__',{configurable:true,enumerable:false,value:()=>{const s=pageState();const accept=findActionButton(['قبول الطلب']);const reject=findActionButton(['إعادة الطلب','اعادة الطلب']);return {ok:document.readyState==='complete'&&Boolean(document.body),route:String(location.hash||location.pathname||''),version:'3.0.0',centerStatus:s.centerStatus,terminal:Boolean(decisionFromStatus(s.centerStatus)),actions:{accept:Boolean(accept),reject:Boolean(reject)}}}});

Object.defineProperty(window,'__RASID_EXECUTE_CLOSURE_ACTION__',{configurable:true,enumerable:false,value:async function(input={}){
  const decision=safe(input.decision),licenseNumber=safe(input.licenseNumber),rejectionReason=safe(input.rejectionReason);
  if(!['مقبول','مرفوض'].includes(decision))throw err('الجامع يسمح بإرسال مقبول أو مرفوض فقط إلى المركز.','UNSUPPORTED_DECISION');
  if(decision==='مرفوض'&&!rejectionReason)throw err('سبب الرفض مطلوب قبل إعادة الطلب للمركز.','REJECTION_REASON_REQUIRED');
  let state=pageState();const actual=decisionFromStatus(state.centerStatus);
  if(actual)return {ok:true,reconciled:true,alreadyApplied:actual===decision,centerStateChanged:actual!==decision,decision:actual,centerDecision:actual,currentStatus:state.centerStatus,centerStatus:state.centerStatus,centerReason:state.centerReason,licenseNumber:state.licenseNumber||licenseNumber,source:'center-page-dom',pageRead:true};
  if(state.licenseNumber&&licenseNumber&&normNumber(state.licenseNumber)!==normNumber(licenseNumber))throw err(`حماية المطابقة: الرخصة الظاهرة في المركز (${state.licenseNumber}) لا تطابق رخصة راصد (${licenseNumber}).`,'LICENSE_MISMATCH');

  const ownerStage=isOwner(state.centerStatus);
  if(ownerStage&&decision!=='مقبول')throw err('طلبات الجهة المالكة تُعالج أولاً بقبول الطلب وإحالته للمركز؛ لا يتم تنفيذ رفض نهائي في هذه المرحلة.','OWNER_STAGE_ACCEPT_ONLY');
  if(state.centerStatus&&!ownerStage&&!isSupervisor(state.centerStatus))throw err(`حالة الطلب في المركز «${state.centerStatus}» ليست تحت معالجة الجهة المالكة أو الجهة المشرفة؛ لم يتم تنفيذ أي قرار.`,'CENTER_STATE_CHANGED');
  const labels=decision==='مقبول'?['قبول الطلب']:['إعادة الطلب','اعادة الطلب'];const action=findActionButton(labels);
  if(!action)throw err(`حالة الطلب الحالية «${state.centerStatus||'غير مقروءة'}» ولا يظهر زر ${decision==='مقبول'?'قبول الطلب':'إعادة الطلب'}؛ لم يتم تنفيذ أي قرار.`,'CENTER_ACTION_NOT_AVAILABLE');
  action.click();
  if(!ownerStage){let terminal=await waitTerminal(1800);if(decisionFromStatus(terminal.centerStatus))return {ok:true,submitted:true,pageVerified:true,decision:decisionFromStatus(terminal.centerStatus),centerDecision:decisionFromStatus(terminal.centerStatus),currentStatus:terminal.centerStatus,centerStatus:terminal.centerStatus,centerReason:terminal.centerReason,licenseNumber:terminal.licenseNumber||licenseNumber,source:'center-page-dom'};}
  const dialog=await waitDialog(6000);
  if(dialog){if(decision==='مرفوض'){fillReturnReason(dialog,rejectionReason);attachFiles(dialog,input.attachments)}else if(!ownerStage)attachFiles(dialog,input.attachments);await sleep(200);const confirm=confirmButton(dialog,decision);if(!confirm)throw err('تعذر العثور على زر التأكيد داخل نافذة المركز؛ لم يتم اعتماد القرار.','CENTER_CONFIRM_BUTTON_NOT_FOUND');confirm.click()}
  else if(!ownerStage)throw err('فتح إجراء المركز لكن لم تظهر نافذة التأكيد؛ لم يتم اعتماد القرار.','CENTER_CONFIRM_DIALOG_NOT_FOUND');

  if(ownerStage){const moved=await waitOwnerTransition(25000);return {ok:true,submitted:true,pageVerified:Boolean(moved.centerStatus&&!isOwner(moved.centerStatus)),ownerStage:true,ownerAccepted:true,decision:'',centerDecision:'',currentStatus:moved.centerStatus,centerStatus:moved.centerStatus,centerReason:moved.centerReason,licenseNumber:moved.licenseNumber||licenseNumber,source:'center-page-dom-owner'};}
  const terminal=await waitTerminal(25000);const afterDecision=decisionFromStatus(terminal.centerStatus);return {ok:true,submitted:true,pageVerified:Boolean(afterDecision),decision:afterDecision||decision,centerDecision:afterDecision||'',currentStatus:terminal.centerStatus,centerStatus:terminal.centerStatus,centerReason:terminal.centerReason,licenseNumber:terminal.licenseNumber||licenseNumber,source:'center-page-dom'};
}});
})();
