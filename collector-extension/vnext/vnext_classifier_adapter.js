/* Rasid vNext — adapter over Rasid's EXISTING spatial classifier (nearestScopeDistance_ + collector settings).
   Same rule as the legacy path: dependent <=> inside admin scope AND nearest configured route within the configured threshold. */
(function(root){'use strict';
function createSpatialClassifier({nearest,getMeta}){
  return async function classify({lat,lng}){
    // nearestScopeDistance_ reads coord.lon / coord.lat (NOT lng): passing anything else silently yields Infinity.
    const near=await nearest({lat:Number(lat),lon:Number(lng)});
    const actual=Number(near?.actualDistanceM??near?.distanceM);
    if(!Number.isFinite(actual)&&!near?.outsideAdminScope)return {dependency:'غير تابع',department:'',distance:null,matchedLayer:'',sensitivity:Number(near?.configuredThresholdM||50),reason:'no_route_within_search_radius'};
    const thr=Number(near?.configuredThresholdM||50);
    if(near&&near.sourceMode==='dept-scopes'){ /* v0.27.47: dependency from the three department scopes (each with its own threshold); department = the matched scope */
      const hit=!near.outsideAdminScope&&near.deptHit===true&&Number.isFinite(actual)&&actual<=thr;
      return {dependency:hit?'تابع':'غير تابع',department:hit?String(near.deptLabel||''):'',distance:Number.isFinite(actual)?Math.round(actual*10)/10:null,matchedLayer:String(near.roadName||''),sensitivity:thr,reason:near.outsideAdminScope?'outside_admin_scope':(hit?'within_threshold':'beyond_threshold'),scope:hit?String(near.deptKey||''):''};
    }
    const dep=!near?.outsideAdminScope&&Number.isFinite(actual)&&actual<=thr;
    let meta={};try{meta=(getMeta&&await getMeta())||{};}catch{}
    return {dependency:dep?'تابع':'غير تابع',department:dep?String(meta.adminName||meta.adminScopeName||''):'',distance:Number.isFinite(actual)?Math.round(actual*10)/10:null,
      matchedLayer:String(near?.roadName||''),sensitivity:thr,reason:near?.outsideAdminScope?'outside_admin_scope':(dep?'within_threshold':'beyond_threshold')};
  };
}
root.RasidVNext=Object.assign(root.RasidVNext||{},{createSpatialClassifier});
if(typeof module!=='undefined'&&module.exports)module.exports={createSpatialClassifier};
})(typeof globalThis!=='undefined'?globalThis:this);
