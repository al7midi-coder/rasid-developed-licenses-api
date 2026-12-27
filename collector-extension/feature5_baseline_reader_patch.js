(function(root){
'use strict';
if(root.__RASID_FEATURE56_GOOGLE_BASELINE_V2632__)return;
root.__RASID_FEATURE56_GOOGLE_BASELINE_V2632__=true;

const MASTER_SHEET='التراخيص';
const EMERGENCY_SHEET='التراخيص الطارئة';
const norm=v=>String(v??'').trim().replace(/[ـ\s]+/g,' ').replace(/[أإآ]/g,'ا').replace(/ة/g,'ه').replace(/ى/g,'ي');
const clean=v=>String(v??'').replace(/\.0$/,'').trim();
const isLicenseHeader=h=>/^(رقم الرخصه|رقم الترخيص)(?:\s*-\s*.*)?$/u.test(norm(h));
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const BASELINE_CHUNK_SIZE=600;
const BASELINE_READ_CONCURRENCY=10;

async function retryGoogleRead_(label,request,validate,onAttempt){
  let lastError=null;
  for(let attempt=1;attempt<=5;attempt++){
    try{
      if(typeof onAttempt==='function')await onAttempt({attempt,phase:'request-started'});
      const result=await request();
      const validation=validate(result);
      if(validation===true)return result;
      throw new Error(String(validation||'استجابة Google Sheet غير مكتملة'));
    }catch(error){
      lastError=error;
      if(typeof onAttempt==='function')await onAttempt({attempt,phase:'request-failed',errorClass:String(error?.name||'Error')});
      if(attempt<5)await sleep(Math.min(8000,500*Math.pow(2,attempt-1)));
    }
  }
  throw new Error(`${label} بعد 5 محاولات: ${String(lastError?.message||lastError)}`);
}

async function readHealthWithRetry(sheet,onAttempt){
  return retryGoogleRead_(
    `تعذر فحص شيت ${sheet}`,
    ()=>googleSheetPost({action:'healthCheck'},{timeoutMs:60000}),
    health=>{
      if(health?.ok===false)return health?.error||'فشل healthCheck';
      const entry=(health?.results||[]).find(x=>String(x?.sheetName||'').trim()===sheet);
      if(!entry?.exists||entry?.ok===false)return `الشيت ${sheet} غير موجود`;
      return Number.isFinite(Number(entry.rows))&&Number(entry.rows)>=0?true:`عدد صفوف شيت ${sheet} غير صالح`;
    },
    onAttempt
  );
}

async function readChunkWithRetry(sheet,startRow,expectedRows,onAttempt){
  return retryGoogleRead_(
    `تعذر قراءة شيت ${sheet} من الصف ${startRow}`,
    ()=>googleSheetPost(
      {action:'readSheetChunk',sheetName:sheet,startRow,chunkSize:BASELINE_CHUNK_SIZE},
      {timeoutMs:60000}
    ),
    part=>{
      if(part?.ok===false)return part?.error||'فشل readSheetChunk';
      if(Number(part?.startRow)!==Number(startRow))return `أعاد المصدر startRow=${part?.startRow} بدل ${startRow}`;
      const rows=Array.isArray(part?.rows)?part.rows:[];
      if(rows.length!==expectedRows)return `أعاد المصدر ${rows.length} صفًا بدل ${expectedRows}`;
      return Array.isArray(part?.headers)&&part.headers.length?true:'رؤوس الأعمدة مفقودة';
    },
    onAttempt
  );
}

async function runBounded_(items,limit,worker){
  let cursor=0;
  const runners=Array.from({length:Math.min(Math.max(1,limit),items.length)},async()=>{
    while(true){
      const index=cursor++;
      if(index>=items.length)return;
      await worker(items[index],index);
    }
  });
  await Promise.all(runners);
}

async function readGoogleSheetLicenseBaseline_(sheetName,{onProgress,onHeartbeat}={}){
  const sheet=String(sheetName||'').trim();
  const ids=new Set();
  try{
    if(!sheet)throw new Error('اسم الشيت غير محدد');
    if(typeof googleSheetPost!=='function')throw new Error('Google Sheet API helper غير متاح');
    const heartbeat=async info=>{if(typeof onHeartbeat==='function')await onHeartbeat({sheet,...info});};
    const health=await readHealthWithRetry(sheet,info=>heartbeat({operation:'health',...info}));
    const healthEntry=(health.results||[]).find(x=>String(x?.sheetName||'').trim()===sheet);
    const totalRows=Math.max(0,Number(healthEntry?.rows||0));
    const starts=[];
    for(let offset=0;offset<totalRows;offset+=BASELINE_CHUNK_SIZE)starts.push(2+offset);
    const completedStarts=new Set();
    let rowsRead=0;
    if(!starts.length){
      if(typeof onProgress==='function')await onProgress({sheet,startRow:2,rowsRead:0,totalRows,totalChunks:0,completedChunks:0,count:0,done:true});
      return {ok:true,sheet,ids:[],source:`google-sheet:${sheet}`,count:0,rowsRead:0,totalRows,totalChunks:0,done:true,updatedAt:Date.now()};
    }
    await runBounded_(starts,BASELINE_READ_CONCURRENCY,async startRow=>{
      const offset=startRow-2;
      const expectedRows=Math.min(BASELINE_CHUNK_SIZE,totalRows-offset);
      const part=await readChunkWithRetry(sheet,startRow,expectedRows,info=>heartbeat({operation:'chunk',startRow,...info}));
      const headers=part.headers.map(String);
      const indexes=headers.map((h,i)=>isLicenseHeader(h)?i:-1).filter(i=>i>=0);
      if(!indexes.length)throw new Error(`تعذر تحديد عمود رقم الرخصة في شيت ${sheet}`);
      for(const row of part.rows){
        for(const i of indexes){const id=clean(row?.[i]);if(id)ids.add(id);}
      }
      completedStarts.add(startRow);
      rowsRead+=part.rows.length;
      if(typeof onProgress==='function')await onProgress({
        sheet,startRow,rowsRead,totalRows,totalChunks:starts.length,
        completedChunks:completedStarts.size,count:ids.size,
        done:completedStarts.size===starts.length
      });
    });
    const missingStarts=starts.filter(start=>!completedStarts.has(start));
    if(missingStarts.length||rowsRead!==totalRows){
      throw new Error(`قراءة شيت ${sheet} غير مكتملة: الصفوف ${rowsRead}/${totalRows}، الدفعات المفقودة ${missingStarts.join(',')||'لا يوجد'}`);
    }
    return {ok:true,sheet,ids:[...ids],source:`google-sheet:${sheet}`,count:ids.size,rowsRead,totalRows,totalChunks:starts.length,done:true,updatedAt:Date.now()};
  }catch(error){
    return {ok:false,sheet,ids:[],source:`google-sheet-unavailable:${sheet}`,count:0,error:String(error?.message||error),updatedAt:Date.now()};
  }
}

root.readGoogleSheetLicenseBaseline_=readGoogleSheetLicenseBaseline_;
root.readGoogleMasterLicenseBaseline_=async function(options={}){
  const result=await readGoogleSheetLicenseBaseline_(MASTER_SHEET,options);
  root.__RASID_FEATURE5_BASELINE_LAST__=result;
  return result;
};
root.readGoogleEmergencyLicenseBaseline_=async function(options={}){
  const result=await readGoogleSheetLicenseBaseline_(EMERGENCY_SHEET,options);
  root.__RASID_FEATURE6_BASELINE_LAST__=result;
  return result;
};
})(typeof globalThis!=='undefined'?globalThis:this);
