(()=>{
'use strict';
if(window.__RASID_CENTER_API_REGISTRY__)return;

const merge=(base,params={})=>({...base,...Object.fromEntries(Object.entries(params||{}).filter(([k])=>!['id','permitId','flowId','unblockingId','permitClosureRequestId','role'].includes(k)))});
const registry=Object.freeze({
  // Feature 3 — requests under processing.
  'feature3.management.supervisor.list':Object.freeze({
    method:'POST',
    path:()=>'/gateway/prmt-be/V2/api/flow/list?role=PERMIT_CLOSURE_SUPERVISOR',
    authContexts:['role:PERMIT_CLOSURE_SUPERVISOR:flow','role:PERMIT_CLOSURE_SUPERVISOR','api:v2','default'],
    body:(p={})=>merge({page:0,pageSize:100,sort:['addedDate,DESC']},p)
  }),
  'feature3.management.owner.list':Object.freeze({
    method:'POST',
    path:()=>'/gateway/prmt-be/V2/api/flow/list?role=SUPERVISOR',
    authContexts:['role:SUPERVISOR:flow','role:SUPERVISOR','api:v2','default'],
    body:(p={})=>merge({page:0,pageSize:100,sort:['addedDate,DESC']},p)
  }),
  'feature3.management.legacy.list':Object.freeze({
    method:'POST',
    path:()=>'/gateway/prmt-be/api/v1/flow/list',
    authContexts:['api:v1:flow','api:v1','default'],
    body:(p={})=>merge({page:1,pageSize:100,sort:['addedDate,DESC']},p)
  }),
  'feature3.management.v2.detail':Object.freeze({
    method:'GET',
    path:({flowId,id,role='SUPERVISOR'}={})=>`/gateway/prmt-be/V2/api/flow/${encodeURIComponent(String(flowId||id||''))}?role=${encodeURIComponent(String(role||'SUPERVISOR'))}`,
    authContexts:['role:PERMIT_CLOSURE_SUPERVISOR:flow','role:SUPERVISOR:flow','api:v2','default']
  }),

  // Feature 5 — complete permit lists.
  'feature5.permits.owner.list':Object.freeze({
    method:'POST',
    path:()=>'/gateway/prmt-be/V2/api/permit/list?role=SUPERVISOR',
    authContexts:['role:SUPERVISOR:permit','role:SUPERVISOR','api:v2','default'],
    body:(p={})=>merge({page:0,pageSize:100,status:null,sort:['permitStartDate,DESC'],isApproved:true},p)
  }),
  'feature5.permits.coordinator.list':Object.freeze({
    method:'POST',
    path:()=>'/gateway/prmt-be/V2/api/permit/list?role=COORDINATOR',
    authContexts:['role:COORDINATOR:permit','role:COORDINATOR','api:v2','default'],
    body:(p={})=>merge({page:0,pageSize:100,status:null,sort:['permitStartDate,DESC'],isApproved:true},p)
  }),
  'feature5.permits.legacy.list':Object.freeze({
    method:'POST',
    path:()=>'/gateway/prmt-be/api/v1/permit/list',
    authContexts:['api:v1:permit','api:v1','default'],
    body:(p={})=>merge({page:1,pageSize:100,status:12,sort:['excavationStartDate,DESC']},p)
  }),
  'feature5.permit.v2.detail':Object.freeze({
    method:'GET',
    path:({permitId,id}={})=>`/gateway/prmt-be/V2/api/permit/${encodeURIComponent(String(permitId||id||''))}?isPermit=true`,
    authContexts:['role:SUPERVISOR:permit','role:COORDINATOR:permit','api:v2','default']
  }),
  'feature5.permit.legacy.detail':Object.freeze({
    method:'GET',
    path:({permitId,id}={})=>`/gateway/prmt-be/api/v1/permit/${encodeURIComponent(String(permitId||id||''))}`,
    authContexts:['api:v1:permit','api:v1','default']
  }),

  // Feature 11 — the three sections live inside the Center's DEVELOPED "إدارة
  // التراخيص" page (hash route #/permits-v2/main/permit-management/*), as THREE
  // TABS within it ("التراخيص" / "طلبات التراخيص" / "طلبات إدارة التراخيص") — a
  // user-provided correction after an earlier attempt wrongly used the plain V1
  // legacy page instead. Verified live by intercepting each tab's own fetch/XHR:
  // all three are V2, but with NO ?role= query (a bare "api:v2" auth context the
  // dedicated tab's default landing page never captures on its own), confirming
  // the previous V2 role=SUPERVISOR/COORDINATOR pair was yet another, unrelated
  // page.
  // "التراخيص" tab — 7,769 real records. isApproved:true appears even on its own
  // "الكل" status tab, i.e. it is the real, Center-applied default — not a filter
  // we're adding.
  'feature11.licenses.v2.list':Object.freeze({
    method:'POST',
    path:()=>'/gateway/prmt-be/V2/api/permit/list',
    authContexts:['api:v2','default'],
    body:(p={})=>merge({permitRequestStatus:null,permitStatus:null,search:'',page:0,pageSize:100,sort:['permitStartDate,DESC'],isApproved:true},p)
  }),
  // "طلبات التراخيص" tab — same bare endpoint, body has NO filter fields at all.
  'feature11.permit-requests.v2.list':Object.freeze({
    method:'POST',
    path:()=>'/gateway/prmt-be/V2/api/permit/list',
    authContexts:['api:v2','default'],
    body:(p={})=>merge({page:0,pageSize:100,sort:['permitStartDate,DESC']},p)
  }),
  // "طلبات إدارة التراخيص" tab — bare V2 flow/list (no ?role=), 12,874 real records.
  'feature11.management-requests.v2.list':Object.freeze({
    method:'POST',
    path:()=>'/gateway/prmt-be/V2/api/flow/list',
    authContexts:['api:v2','default'],
    body:(p={})=>merge({page:0,pageSize:100,sort:['addedDate,DESC']},p)
  }),

  // Feature 6 — emergency/unblocking permits, permitType=1 is mandatory.
  'feature6.emergency.list':Object.freeze({
    method:'POST',
    path:()=>'/gateway/prmt-be/V2/api/unblocking/permit/list',
    authContexts:['emergency','api:v2','default'],
    body:(p={})=>merge({
      sort:['permitUnblockingStatusId,ASC'],
      unBlockingId:null,projectName:null,ownerPartner:null,contractorProfileId:null,
      intersectionType:null,permitId:null,streetName:null,submissionStartDate:null,
      submissionEndDate:null,governorate:null,neighborhood:null,
      permitType:1,permitUnblockingStatusId:null,page:1,pageSize:100
    },{...p,permitType:1})
  }),
  // Feature 11 — same "unblocking/permit/list" endpoint, but WITHOUT the
  // permitType:1 filter that feature6.emergency.list forces (that one is
  // intentionally emergency-only — Feature 6 depends on exactly that
  // scoping). "طلبات استثناء الحظر" here must cover every permit type
  // (permitType:2 is used elsewhere for a different, non-emergency subset —
  // see v37-coordination.js), matching the "شامل/بدون فلتر" requirement.
  'feature11.unblocking.all.list':Object.freeze({
    method:'POST',
    path:()=>'/gateway/prmt-be/V2/api/unblocking/permit/list',
    authContexts:['emergency','api:v2','default'],
    body:(p={})=>merge({
      sort:['permitUnblockingStatusId,ASC'],
      unBlockingId:null,projectName:null,ownerPartner:null,contractorProfileId:null,
      intersectionType:null,permitId:null,streetName:null,submissionStartDate:null,
      submissionEndDate:null,governorate:null,neighborhood:null,
      permitType:null,permitUnblockingStatusId:null,page:1,pageSize:100
    },p)
  }),
  'feature6.emergency.detail':Object.freeze({
    method:'GET',
    path:({unblockingId,id}={})=>`/gateway/prmt-be/V2/api/unblocking/permit/${encodeURIComponent(String(unblockingId||id||''))}`,
    authContexts:['emergency','api:v2','default']
  }),

  // Feature 8 — encroachments and incidents (learned from live RIPC traffic).
  'feature8.encroachments.my.list':Object.freeze({
    method:'GET',
    path:({size=100,page=1,sort='',partnerProfileId='',encroachmentPartnerProfileId='',governorateId='',neighborhoodId='',streetId='',statusId=''}={})=>{
      const q=new URLSearchParams({size:String(size),page:String(page),sort:String(sort),partnerProfileId:String(partnerProfileId??''),encroachmentPartnerProfileId:String(encroachmentPartnerProfileId??''),governorateId:String(governorateId??''),neighborhoodId:String(neighborhoodId??''),streetId:String(streetId??''),statusId:String(statusId??'')});
      return '/gateway/encroachments-be/api/report/browse/MY_REPORTS?'+q.toString();
    },
    authContexts:['encroachments','default']
  }),
  'feature8.encroachments.partner.list':Object.freeze({
    method:'GET',
    path:({size=100,page=1,sort='',partnerProfileId='',encroachmentPartnerProfileId='',governorateId='',neighborhoodId='',streetId='',statusId=''}={})=>{
      const q=new URLSearchParams({size:String(size),page:String(page),sort:String(sort),partnerProfileId:String(partnerProfileId??''),encroachmentPartnerProfileId:String(encroachmentPartnerProfileId??''),governorateId:String(governorateId??''),neighborhoodId:String(neighborhoodId??''),streetId:String(streetId??''),statusId:String(statusId??'')});
      return '/gateway/encroachments-be/api/report/browse/PARTNER_REPORTS?'+q.toString();
    },
    authContexts:['encroachments','default']
  }),
  'feature8.encroachments.detail':Object.freeze({method:'GET',path:({reportNumber,id}={})=>'/gateway/encroachments-be/api/report/details/'+encodeURIComponent(String(reportNumber||id||'')),authContexts:['encroachments','default']}),
  'feature8.encroachments.media':Object.freeze({method:'GET',path:({metaNumber,id}={})=>'/gateway/encroachments-be/api/report/media/'+encodeURIComponent(String(metaNumber||id||'')),authContexts:['encroachments','default']}),
  'feature8.encroachments.status.lookup':Object.freeze({method:'GET',path:()=>'/gateway/encroachments-be/api/lookup/STATUS',authContexts:['encroachments','default']}),
  // Feature 9 — traffic accidents (traffic-accidents-be).
  'feature9.accidents.list':Object.freeze({method:'GET',path:({size=50,page=1,sort='',trafficDivisionId='',governorateId='',neighborhoodId='',streetId='',statusId=''}={})=>'/gateway/traffic-accidents-be/api/report/browse?'+new URLSearchParams({size:String(size),page:String(page),sort:String(sort),trafficDivisionId:String(trafficDivisionId??''),governorateId:String(governorateId??''),neighborhoodId:String(neighborhoodId??''),streetId:String(streetId??''),statusId:String(statusId??'')}).toString(),authContexts:['traffic-accidents','encroachments','default']}),
  'feature9.accidents.detail':Object.freeze({method:'GET',path:({reportNumber,id}={})=>'/gateway/traffic-accidents-be/api/report/details/'+encodeURIComponent(String(reportNumber||id||'')),authContexts:['traffic-accidents','encroachments','default']}),
  'feature9.accidents.media':Object.freeze({method:'GET',path:({metaNumber,id}={})=>'/gateway/traffic-accidents-be/api/report/media/'+encodeURIComponent(String(metaNumber||id||'')),authContexts:['traffic-accidents','encroachments','default']}),
  'feature9.accidents.status.lookup':Object.freeze({method:'GET',path:()=>'/gateway/traffic-accidents-be/api/lookup/STATUS',authContexts:['traffic-accidents','encroachments','default']}),

  // Closure workflow.
  'closure.flow.read':Object.freeze({
    method:'GET',
    path:({permitClosureRequestId})=>`/gateway/prmt-be/V2/api/flow/${encodeURIComponent(String(permitClosureRequestId||''))}`,
    authContexts:['api:v2','role:OWNER:flow','role:SUPERVISOR:flow','default']
  }),
  // Learned from Rasid-Closure-Learning recordings (supervisor: accept/return, with/without attachment).
  // 0.27.108: the Center's own page uses this one return form for the owner stage too.
  'closure.attachment.upload':Object.freeze({
    method:'POST',
    path:()=>'/gateway/prmt-be/V2/api/permit/files/upload-files',
    authContexts:['api:v2','role:OWNER:flow','role:SUPERVISOR:flow','default'],
    body:({files})=>{
      const fd=new FormData();
      for(const f of (Array.isArray(files)?files:[])){
        const bin=atob(String(f.base64||'')),bytes=new Uint8Array(bin.length);
        for(let i=0;i<bin.length;i++)bytes[i]=bin.charCodeAt(i);
        fd.append('files',new Blob([bytes],{type:f.type||'application/octet-stream'}),f.name);
      }
      return fd;
    }
  }),
  'closure.decision.submit':Object.freeze({
    method:'POST',
    path:()=>'/gateway/prmt-be/V2/api/flow/closure/changeStatus',
    authContexts:['api:v2','role:OWNER:flow','role:SUPERVISOR:flow','default'],
    body:({permitClosureRequestId,actionType,returnReasonIds,returnReason,attachmentFileIds,ratings})=>{
      const reject=String(actionType)==='3';
      const body={
        permitClosureRequestId:String(permitClosureRequestId||''),
        actionType:reject?'3':'1',
        isWorkNeedForCorrection:reject,
        returnReasonIds:reject?String(returnReasonIds||''):'',
        returnReason:reject?String(returnReason||''):'',
        attachmentFileIds:Array.isArray(attachmentFileIds)?attachmentFileIds.map(String):[],
        supervisorProfileId:'',
        supervisorPolygonMapIds:[]
      };
      if(Array.isArray(ratings)&&ratings.length)body.permitRateRequestDtos=ratings.map(x=>({permitRateId:Number(x.permitRateId),rate:Number(x.rate)}));
      return body;
    }
  }),
  'closure.owner.accept':Object.freeze({
    method:'POST',
    path:()=>'/gateway/prmt-be/V2/api/flow/closure/changeStatus',
    authContexts:['api:v2','role:OWNER:flow','role:SUPERVISOR:flow','default'],
    body:({permitClosureRequestId})=>({
      permitClosureRequestId:String(permitClosureRequestId||''),
      actionType:'1',
      isWorkNeedForCorrection:false,
      returnReasonIds:'',
      returnReason:'',
      attachmentFileIds:[],
      supervisorProfileId:'',
      supervisorPolygonMapIds:[],
      permitRateRequestDtos:[
        {permitRateId:1,rate:4},
        {permitRateId:2,rate:4},
        {permitRateId:3,rate:4}
      ]
    })
  })
});

Object.defineProperty(window,'__RASID_CENTER_API_REGISTRY__',{configurable:true,enumerable:false,value:registry});
Object.defineProperty(window,'__RASID_CENTER_API_CATALOG_INFO__',{configurable:true,enumerable:false,value:()=>({
  version:'2.0.0',
  operations:Object.keys(registry),
  groups:{
    feature3:['feature3.management.supervisor.list','feature3.management.owner.list','feature3.management.legacy.list','feature3.management.v2.detail'],
    feature5:['feature5.permits.owner.list','feature5.permits.coordinator.list','feature5.permits.legacy.list','feature5.permit.v2.detail','feature5.permit.legacy.detail'],
    feature6:['feature6.emergency.list','feature6.emergency.detail'],
    feature11:['feature11.licenses.v2.list','feature11.permit-requests.v2.list','feature11.management-requests.v2.list','feature11.unblocking.all.list'],
    feature9:['feature9.accidents.list','feature9.accidents.detail','feature9.accidents.media','feature9.accidents.status.lookup'],
    feature8:['feature8.encroachments.my.list','feature8.encroachments.partner.list','feature8.encroachments.detail','feature8.encroachments.media','feature8.encroachments.status.lookup'],
    closure:['closure.flow.read','closure.owner.accept','closure.attachment.upload','closure.decision.submit']
  }
})});
})();