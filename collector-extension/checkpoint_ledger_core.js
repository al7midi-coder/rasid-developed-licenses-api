(function(root){
'use strict';
const PREFIX='rasidPlatformCheckpointPageV1:';
const key=(jobId,page)=>`${PREFIX}${encodeURIComponent(String(jobId||''))}:${Number(page)}`;
const record=(jobId,event={})=>{
  const pages=(event.completedPages||[]).map(Number).filter(Number.isFinite),page=Number(event.lastSuccessfulPage??pages[0]);
  if(!Number.isFinite(page))throw new Error('CHECKPOINT_PAGE_REQUIRED');
  return {jobId:String(jobId||''),page,ids:[...new Set((event.processedUniqueIds||[]).map(String).filter(Boolean))],authoritativeTarget:Math.max(0,Number(event.authoritativeTarget||0)),pageBase:Number(event.pageBase||0),pageSize:Math.max(1,Number(event.pageSize||1)),expectedPages:Math.max(0,Number(event.expectedPages||0)),savedAt:Date.now()};
};
function ensure(session){
  if(!(session._checkpointCompletedPages instanceof Set))session._checkpointCompletedPages=new Set((session.completedPages||[]).map(Number).filter(Number.isFinite));
  if(!(session._checkpointProcessedIds instanceof Set))session._checkpointProcessedIds=new Set((session.processedUniqueIds||[]).map(String).filter(Boolean));
  return session;
}
function apply(session,input){
  ensure(session);session._checkpointCompletedPages.add(Number(input.page));for(const id of input.ids||[])session._checkpointProcessedIds.add(String(id));
  session.authoritativeTarget=Math.max(Number(session.authoritativeTarget||0),Number(input.authoritativeTarget||0));
  session.pageSize=Number(input.pageSize||session.pageSize||0);session.expectedPages=Math.max(Number(session.expectedPages||0),Number(input.expectedPages||0));session.pageBase=Number(input.pageBase??session.pageBase??0);
  session.lastProgressAt=Date.now();session.completedPageCount=session._checkpointCompletedPages.size;session.lastSuccessfulPage=Math.max(Number(session.lastSuccessfulPage??-1),Number(input.page));
  session.processedRecords=Math.min(session.authoritativeTarget||session._checkpointProcessedIds.size,Math.max(Number(session.processedRecords||0),session._checkpointProcessedIds.size));
  session.remaining=Math.max(0,session.authoritativeTarget-session.processedRecords);
  return session;
}
function hydrate(session,records=[]){
  ensure(session);for(const item of records.sort((a,b)=>Number(a.page)-Number(b.page)))apply(session,item);
  session.completedPages=[...session._checkpointCompletedPages].sort((a,b)=>a-b);session.processedUniqueIds=[...session._checkpointProcessedIds];
  const first=Number(session.pageBase||0),pages=Number(session.expectedPages||0);let next=first;
  while(pages>0&&next<first+pages&&session._checkpointCompletedPages.has(next))next++;
  session.nextPage=next;session.pendingPages=[];for(let p=next;p<first+pages;p++)if(!session._checkpointCompletedPages.has(p))session.pendingPages.push(p);
  return session;
}
root.RasidCheckpointLedgerCore={PREFIX,key,record,apply,hydrate};
})(typeof globalThis!=='undefined'?globalThis:this);
