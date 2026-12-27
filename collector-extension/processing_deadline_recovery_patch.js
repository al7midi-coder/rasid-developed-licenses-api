(()=>{
'use strict';
if(globalThis.__RASID_PROCESSING_DEADLINE_RECOVERY_V02642__)return;
globalThis.__RASID_PROCESSING_DEADLINE_RECOVERY_V02642__=true;

const safe=v=>String(v??'').trim();
const isSupervisorProcessing=v=>/تحت\s*معالجة\s*الجهة\s*(?:المشرفة|الإشرافية|الاشرافية)/u.test(safe(v));

function parseDate(v){
  const s=safe(v);
  if(!s)return null;
  if(/^\d{10,13}$/.test(s)){
    const n=Number(s.length===10?Number(s)*1000:s);
    const d=new Date(n);
    return Number.isFinite(d.getTime())?d:null;
  }
  let d=new Date(s);
  if(Number.isFinite(d.getTime()))return d;
  const m=s.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
  if(m){
    d=new Date(Number(m[3]),Number(m[2])-1,Number(m[1]),Number(m[4]||0),Number(m[5]||0),Number(m[6]||0));
    if(Number.isFinite(d.getTime()))return d;
  }
  return null;
}

function formatLocal(d){
  const x=d instanceof Date?d:new Date(d);
  if(!Number.isFinite(x.getTime()))return '';
  const p=n=>String(n).padStart(2,'0');
  return `${x.getFullYear()}-${p(x.getMonth()+1)}-${p(x.getDate())} ${p(x.getHours())}:${p(x.getMinutes())}`;
}

function remainingText(deadline){
  const d=parseDate(deadline);
  if(!d)return '';
  let ms=d.getTime()-Date.now();
  const expired=ms<0;
  ms=Math.abs(ms);
  const totalMinutes=Math.floor(ms/60000);
  const days=Math.floor(totalMinutes/1440);
  const hours=Math.floor((totalMinutes%1440)/60);
  const minutes=totalMinutes%60;
  const parts=[];
  if(days)parts.push(`${days} يوم`);
  if(hours||days)parts.push(`${hours} ساعة`);
  parts.push(`${minutes} دقيقة`);
  return expired?`منتهية منذ ${parts.join(' و ')}`:`متبقي ${parts.join(' و ')}`;
}

function deriveDeadline(details,row){
  const d=details&&typeof details==='object'?details:{};
  const candidates=[
    row?.processingDeadline,
    row?.processingPeriodEnd,
    row?.deadline,
    d['انتهاء فترة المعالجة'],
    d['متاح للإغلاق خلال - تاريخ ووقت'],
    d['تاريخ المعالجة']
  ];
  for(const value of candidates){const parsed=parseDate(value);if(parsed)return formatLocal(parsed);}

  const status=safe(row?.closureRequestStatus||row?.closureStatus||d['حالة طلب الإغلاق']);
  if(!isSupervisorProcessing(status))return '';
  const start=parseDate(d['تاريخ بدء الإجراء الحالي']||row?.requestActionDate||row?.currentActionStartedAt);
  if(start){const x=new Date(start.getTime());x.setDate(x.getDate()+28);return formatLocal(x);}
  return '';
}

function applyDeadline(row){
  if(!row||typeof row!=='object')return row;
  const details={...(row.details||row.detailsSummary||{})};
  const deadline=deriveDeadline(details,row);
  if(!deadline)return row;
  const remaining=remainingText(deadline);
  details['انتهاء فترة المعالجة']=deadline;
  details['متاح للإغلاق خلال - تاريخ ووقت']=deadline;
  if(remaining){
    details['المتبقي على فترة المعالجة']=remaining;
    details['الوقت المتبقي للمعالجة']=remaining;
  }
  if(!safe(details['مصدر انتهاء فترة المعالجة']))details['مصدر انتهاء فترة المعالجة']='processing-deadline-recovery-v0.26.42';
  return {...row,processingDeadline:deadline,processingRemaining:remaining,details};
}

function patchSharedReader(){
  const reader=globalThis.RasidCenterLicenseReader;
  if(!reader||reader.__deadlineRecovery02642)return false;
  const originalMany=reader.readMany?.bind(reader),originalOne=reader.readOne?.bind(reader);
  if(typeof originalMany!=='function')return false;
  const wrapped={...reader,
    version:'0.26.42',
    __deadlineRecovery02642:true,
    readMany:async input=>{
      const result=await originalMany(input||{});
      if(Array.isArray(result?.rows))result.rows=result.rows.map(applyDeadline);
      return result;
    },
    readOne:async (licenseNumber,input={})=>{
      if(typeof originalOne==='function')return applyDeadline(await originalOne(licenseNumber,input));
      const result=await originalMany({...input,licenseNumbers:[licenseNumber]});
      return applyDeadline(result?.rows?.[0]||{licenseNumber});
    }
  };
  Object.defineProperty(globalThis,'RasidCenterLicenseReader',{configurable:true,enumerable:false,value:wrapped});
  return true;
}

function mergeLookupIntoItem(item,lookup){
  if(!item||!lookup)return item;
  const existing={...(item.details||{})};
  const source=lookup.details||{};
  const deadline=deriveDeadline(source,lookup);
  if(!deadline)return item;
  const remaining=remainingText(deadline);
  existing['انتهاء فترة المعالجة']=deadline;
  existing['متاح للإغلاق خلال - تاريخ ووقت']=deadline;
  if(remaining){
    existing['المتبقي على فترة المعالجة']=remaining;
    existing['الوقت المتبقي للمعالجة']=remaining;
  }
  existing['مصدر انتهاء فترة المعالجة']=safe(source['مصدر انتهاء فترة المعالجة'])||'Feature 4 shared reader enrichment';
  if(!safe(existing['تاريخ بدء الإجراء الحالي'])&&safe(source['تاريخ بدء الإجراء الحالي']))existing['تاريخ بدء الإجراء الحالي']=source['تاريخ بدء الإجراء الحالي'];
  return {...item,details:existing};
}

function patchFeature5Relay(){
  if(typeof globalThis.platformCollectorSend!=='function'||globalThis.platformCollectorSend.__deadlineRecovery02642)return false;
  const original=globalThis.platformCollectorSend;
  const wrapped=async function(jobId,event){
    try{
      const session=globalThis.platformCollectorSessions?.get?.(String(jobId||''));
      const isFeature5=Boolean(session?.parentFullJobId||session?.fullCollectionWorker);
      if(isFeature5&&String(event?.type||'')==='details'&&Array.isArray(event?.items)&&event.items.length&&globalThis.RasidCenterLicenseReader?.readMany){
        const candidates=event.items.filter(item=>{
          const d=item?.details||{};
          const status=safe(d['حالة طلب الإغلاق']||item?.closureRequestStatus);
          return isSupervisorProcessing(status)&&!deriveDeadline(d,item);
        });
        if(candidates.length){
          const numbers=[...new Set(candidates.map(x=>safe(x?.licenseNumber||x?.details?.['رقم الرخصة'])).filter(Boolean))];
          if(numbers.length){
            const lookup=await globalThis.RasidCenterLicenseReader.readMany({licenseNumbers:numbers,closeWhenDone:true,timeout:300000});
            const byNumber=new Map((lookup?.rows||[]).map(r=>[safe(r?.licenseNumber),r]));
            event={...event,items:event.items.map(item=>{
              const n=safe(item?.licenseNumber||item?.details?.['رقم الرخصة']);
              return mergeLookupIntoItem(item,byNumber.get(n));
            })};
          }
        }
      }
    }catch(e){console.warn('processing deadline enrichment skipped',e);}
    return original(jobId,event);
  };
  wrapped.__deadlineRecovery02642=true;
  globalThis.platformCollectorSend=wrapped;
  return true;
}

function install(){
  patchSharedReader();
  patchFeature5Relay();
}
install();
let tries=0;const timer=setInterval(()=>{install();if(++tries>40)clearInterval(timer);},250);

Object.defineProperty(globalThis,'RasidProcessingDeadlineRecovery',{configurable:true,enumerable:false,value:{version:'0.26.42',applyDeadline,remainingText,deriveDeadline}});
})();
