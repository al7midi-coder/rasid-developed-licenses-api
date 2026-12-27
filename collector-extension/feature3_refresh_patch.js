(function(root){
'use strict';

if(root.__RASID_FEATURE3_REFRESH_PATCH_INSTALLED__)return;
root.__RASID_FEATURE3_REFRESH_PATCH_INSTALLED__=true;

const FEATURE3_SOURCES=new Set([
  'v1-management',
  'v2-management-owner',
  'v2-management-supervisory'
]);

const normalizeStatus=value=>String(value||'')
  .replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g,'')
  .replace(/\u00A0/g,' ')
  .replace(/\s+/g,' ')
  .trim();

const sourceIdOf=details=>String(details?._source||details?._sourceMeta?.id||'').trim();
const isOwnerProcessing=status=>/تحت\s*معالجة\s*الجهة\s*المالكة/u.test(normalizeStatus(status));
const isSupervisorProcessing=status=>/تحت\s*معالجة\s*الجهة\s*(?:المشرفة|الاشرافية|الإشرافية)/u.test(normalizeStatus(status));
const isFeature3ProcessingStatus=status=>isOwnerProcessing(status)||isSupervisorProcessing(status);
const nonEmpty=value=>value!==undefined&&value!==null&&String(value).trim()!=='';

function isFreshFeature3Details(details){
  if(!details||typeof details!=='object'||details._collectorPriority!==true)return false;
  if(!FEATURE3_SOURCES.has(sourceIdOf(details)))return false;
  return isFeature3ProcessingStatus(details['حالة طلب الإغلاق']);
}

function install(){
  if(typeof smartLaunchDirect_!=='function'||typeof mergeDetailFields!=='function')return false;
  if(root.__RASID_FEATURE3_REFRESH_RUNTIME_READY__)return true;
  root.__RASID_FEATURE3_REFRESH_RUNTIME_READY__=true;

  const originalSmartLaunchDirect=smartLaunchDirect_;
  smartLaunchDirect_=async function(options={}){
    const processingFilter=normalizeStatus(options?.processingFilter);
    if(!processingFilter)return originalSmartLaunchDirect(options);

    // Restore the proven v0.26.12 contract exactly: Feature 3 represents the
    // current live processing state, so every license in the current processing
    // snapshot gets a fresh detail request. An older local completion marker must
    // never suppress the current center state.
    return originalSmartLaunchDirect({
      ...options,
      localDetailReadyIds:[],
      feature3RefreshExisting:true,
      feature3RefreshPolicy:{mode:'v0.26.12-live-current-state'}
    });
  };

  const originalMergeDetailFields=mergeDetailFields;
  mergeDetailFields=function(oldD,newD){
    const old=oldD&&typeof oldD==='object'?oldD:{};
    const incoming=newD&&typeof newD==='object'?newD:{};
    const merged=originalMergeDetailFields(old,incoming);
    if(!isFreshFeature3Details(incoming))return merged;

    const incomingSource=sourceIdOf(incoming);
    const oldSource=sourceIdOf(old);
    const developedSource=incomingSource==='v2-management-owner'||incomingSource==='v2-management-supervisory';
    const sameSource=Boolean(incomingSource&&oldSource&&incomingSource===oldSource);

    if(developedSource||sameSource){
      for(const [key,value] of Object.entries(incoming)){
        if(key.startsWith('_')||!nonEmpty(value))continue;
        if(key==='إحداثيات الموقع'&&typeof validCoordText==='function'&&!validCoordText(value))continue;
        if(key==='اسم الشارع'&&typeof validStreetText==='function'&&!validStreetText(value))continue;
        merged[key]=value;
      }
    }

    const currentStatus=normalizeStatus(incoming['حالة طلب الإغلاق']||merged['حالة طلب الإغلاق']);
    const incomingDeadline=String(incoming['انتهاء فترة المعالجة']||'').trim();

    if(isOwnerProcessing(currentStatus)&&!incomingDeadline){
      merged['انتهاء فترة المعالجة']='';
      if(Object.prototype.hasOwnProperty.call(merged,'متاح للإغلاق خلال - تاريخ ووقت'))merged['متاح للإغلاق خلال - تاريخ ووقت']='';
      if(Object.prototype.hasOwnProperty.call(merged,'مصدر انتهاء فترة المعالجة'))merged['مصدر انتهاء فترة المعالجة']='';
    }

    if(isSupervisorProcessing(currentStatus)&&!incomingDeadline){
      const newStart=String(incoming['تاريخ بدء الإجراء الحالي']||'').trim();
      const oldStart=String(old['تاريخ بدء الإجراء الحالي']||'').trim();
      if(newStart&&oldStart&&newStart!==oldStart){
        merged['انتهاء فترة المعالجة']='';
        if(Object.prototype.hasOwnProperty.call(merged,'متاح للإغلاق خلال - تاريخ ووقت'))merged['متاح للإغلاق خلال - تاريخ ووقت']='';
        if(Object.prototype.hasOwnProperty.call(merged,'مصدر انتهاء فترة المعالجة'))merged['مصدر انتهاء فترة المعالجة']='';
      }
    }

    merged._feature3RefreshedAt=new Date().toISOString();
    merged._feature3RefreshSource=incomingSource;
    return merged;
  };

  root.RasidFeature3RefreshPatch={
    FEATURE3_SOURCES:[...FEATURE3_SOURCES],
    isOwnerProcessing,
    isSupervisorProcessing,
    isFeature3ProcessingStatus,
    isFreshFeature3Details
  };
  return true;
}

if(!install()&&typeof setTimeout==='function'){
  const boot=()=>{if(!install())setTimeout(boot,0);};
  setTimeout(boot,0);
}

})(typeof globalThis!=='undefined'?globalThis:this);
