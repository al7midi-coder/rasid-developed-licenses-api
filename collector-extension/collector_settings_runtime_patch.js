(()=>{
'use strict';
if(globalThis.__RASID_COLLECTOR_SETTINGS_RUNTIME_V1__)return;
globalThis.__RASID_COLLECTOR_SETTINGS_RUNTIME_V1__=true;

const META_KEY='rasidCollectorSpatialSettingsV1';
const DB_NAME='RasidCollectorSettingsDB';
const DB_VERSION=1;
const DEFAULT_DISTANCE_M=50;
const LEGACY_COMPARE_DISTANCE_M=50;
let cache=null;
let latestMatchedActualDistance=null;

function openSettingsDb(){
  return new Promise((resolve,reject)=>{
    const r=indexedDB.open(DB_NAME,DB_VERSION);
    r.onupgradeneeded=()=>{const db=r.result;if(!db.objectStoreNames.contains('layers'))db.createObjectStore('layers',{keyPath:'id'});};
    r.onsuccess=()=>resolve(r.result);
    r.onerror=()=>reject(r.error||new Error('تعذر فتح قاعدة إعدادات الجامع'));
  });
}
async function getLayer(id){
  const db=await openSettingsDb();
  return await new Promise((resolve,reject)=>{const tx=db.transaction('layers','readonly'),r=tx.objectStore('layers').get(String(id));r.onsuccess=()=>resolve(r.result||null);r.onerror=()=>reject(r.error);});
}
async function getMeta(){
  try{const x=(await chrome.storage.local.get(META_KEY))[META_KEY]||{};const distance=Number(x.distanceMeters);return {...x,distanceMeters:Number.isFinite(distance)&&distance>0?Math.min(5000,Math.max(1,distance)):DEFAULT_DISTANCE_M};}
  catch{return {distanceMeters:DEFAULT_DISTANCE_M};}
}
const num=v=>Number(v);
const validPair=p=>Array.isArray(p)&&p.length>=2&&Number.isFinite(num(p[0]))&&Number.isFinite(num(p[1]));
function featureName(f){const p=f?.properties||{};return String(p['اسم الطريق']||p.roadName||p.name||p.Name||p.ROAD_NAME||p.Road_Name||p.routeName||'').trim();}
function featureId(f){const p=f?.properties||{};return String(p.Road_ID||p.roadId||p.id||p.ID||'').trim();}
function linesOfGeometry(g){
  if(!g)return [];
  if(g.type==='LineString')return [g.coordinates||[]];
  if(g.type==='MultiLineString')return g.coordinates||[];
  if(g.type==='Polygon')return g.coordinates||[];
  if(g.type==='MultiPolygon')return (g.coordinates||[]).flat();
  if(g.type==='GeometryCollection')return (g.geometries||[]).flatMap(linesOfGeometry);
  return [];
}
function polygonSetsOfGeometry(g){
  if(!g)return [];
  if(g.type==='Polygon')return [g.coordinates||[]];
  if(g.type==='MultiPolygon')return g.coordinates||[];
  if(g.type==='GeometryCollection')return (g.geometries||[]).flatMap(polygonSetsOfGeometry);
  return [];
}
function pointInRing(lon,lat,ring){
  let inside=false;
  for(let i=0,j=(ring?.length||0)-1;i<(ring?.length||0);j=i++){
    const a=ring[i],b=ring[j];if(!validPair(a)||!validPair(b))continue;
    const xi=num(a[0]),yi=num(a[1]),xj=num(b[0]),yj=num(b[1]);
    const hit=((yi>lat)!==(yj>lat))&&(lon<(xj-xi)*(lat-yi)/((yj-yi)||1e-12)+xi);
    if(hit)inside=!inside;
  }
  return inside;
}
function pointInPolygonSet(lon,lat,rings){
  if(!rings?.length||!pointInRing(lon,lat,rings[0]))return false;
  for(let i=1;i<rings.length;i++)if(pointInRing(lon,lat,rings[i]))return false;
  return true;
}
function pointAllowedByAdmin(lon,lat,polygons){
  if(!polygons.length)return true;
  return polygons.some(rings=>pointInPolygonSet(lon,lat,rings));
}
function segmentDistanceMeters(lon,lat,a,b){
  if(!validPair(a)||!validPair(b))return Infinity;
  const rad=Math.PI/180,lat0=lat*rad,mPerDegLat=111132.92,mPerDegLon=111412.84*Math.cos(lat0);
  const ax=(num(a[0])-lon)*mPerDegLon,ay=(num(a[1])-lat)*mPerDegLat,bx=(num(b[0])-lon)*mPerDegLon,by=(num(b[1])-lat)*mPerDegLat;
  const vx=bx-ax,vy=by-ay,den=vx*vx+vy*vy;let t=den?-(ax*vx+ay*vy)/den:0;if(t<0)t=0;else if(t>1)t=1;
  const x=ax+t*vx,y=ay+t*vy;return Math.sqrt(x*x+y*y);
}
function normalizeFeatureCollection(value){return value?.type==='FeatureCollection'&&Array.isArray(value.features)?value:{type:'FeatureCollection',features:[]};}
async function builtInLayer(){
  const r=await fetch(chrome.runtime.getURL('data/admin_scope.geojson'));if(!r.ok)throw new Error(`تعذر قراءة نطاق الإدارة الافتراضي: HTTP ${r.status}`);return {id:'builtin',name:'نطاق الإدارة الافتراضي',geojson:await r.json()};
}
async function buildConfiguredIndex(){
  if(cache)return cache;
  const meta=await getMeta();
  const adminRec=await getLayer('adminScope').catch(()=>null);
  const routesRec=await getLayer('routes').catch(()=>null);
  const admin=adminRec?.geojson?adminRec:await builtInLayer();
  const adminGeo=normalizeFeatureCollection(admin.geojson);
  const routesGeo=routesRec?.geojson?normalizeFeatureCollection(routesRec.geojson):null;
  const adminPolygons=[];
  for(const f of adminGeo.features)adminPolygons.push(...polygonSetsOfGeometry(f?.geometry));
  const distanceFeatures=routesGeo?.features?.length?routesGeo.features:adminGeo.features;
  const grid=new Map(),cell=0.002;let featureCount=0,pointCount=0,segmentCount=0;
  const add=(a,b,roadName,roadId)=>{
    if(!validPair(a)||!validPair(b))return;
    const minLon=Math.min(num(a[0]),num(b[0])),maxLon=Math.max(num(a[0]),num(b[0])),minLat=Math.min(num(a[1]),num(b[1])),maxLat=Math.max(num(a[1]),num(b[1]));
    const x1=Math.floor(minLon/cell),x2=Math.floor(maxLon/cell),y1=Math.floor(minLat/cell),y2=Math.floor(maxLat/cell),seg={a,b,roadName,roadId};
    for(let x=x1;x<=x2;x++)for(let y=y1;y<=y2;y++){const k=`${x}:${y}`;if(!grid.has(k))grid.set(k,[]);grid.get(k).push(seg);}segmentCount++;
  };
  for(const f of distanceFeatures){
    featureCount++;const roadName=featureName(f),roadId=featureId(f);
    for(const line of linesOfGeometry(f?.geometry)){
      pointCount+=Array.isArray(line)?line.length:0;
      for(let i=1;i<(line?.length||0);i++)add(line[i-1],line[i],roadName,roadId);
    }
  }
  const dept=await buildDeptScopes(meta,cell);const deptOn=Object.keys(dept.scopes).length>0;
  cache={grid,cell,featureCount,pointCount,segmentCount,adminPolygonCount:adminPolygons.length,adminPolygons,distanceMeters:meta.distanceMeters,adminName:adminRec?.name||'الافتراضي المدمج',routeNames:Array.isArray(routesRec?.names)?routesRec.names:[],sourceMode:deptOn?'dept-scopes':(routesGeo?.features?.length?'custom-routes':'admin-lines'),deptScopes:deptOn?dept.scopes:null,deptSummary:dept.summary,deptSig:Object.keys(dept.summary).length?JSON.stringify(dept.summary):''};
  return cache;
}
/* ===== v0.27.47: department scopes (transport / main / bridge) — each KMZ has its own threshold; dependency = within the threshold of ANY enabled scope ===== */
const DEPT_SCOPES=[['transport','محاور النقل العام',50],['main','المحاور الرئيسية',50],['bridge','الجسور والأنفاق',5]];
const clampThr=(v,d)=>{const n=Number(v);return Number.isFinite(n)&&n>=1&&n<=5000?n:d;};
function gridOf(features,cell){
  const grid=new Map();let featureCount=0,pointCount=0,segmentCount=0;
  for(const f of features||[]){featureCount++;const roadName=featureName(f),roadId=featureId(f);
    for(const line of linesOfGeometry(f?.geometry)){pointCount+=Array.isArray(line)?line.length:0;
      for(let i=1;i<(line?.length||0);i++){const a=line[i-1],b=line[i];if(!validPair(a)||!validPair(b))continue;
        const x1=Math.floor(Math.min(num(a[0]),num(b[0]))/cell),x2=Math.floor(Math.max(num(a[0]),num(b[0]))/cell),y1=Math.floor(Math.min(num(a[1]),num(b[1]))/cell),y2=Math.floor(Math.max(num(a[1]),num(b[1]))/cell),seg={a,b,roadName,roadId};
        for(let x=x1;x<=x2;x++)for(let y=y1;y<=y2;y++){const k=`${x}:${y}`;if(!grid.has(k))grid.set(k,[]);grid.get(k).push(seg);}segmentCount++;}}}
  return {grid,featureCount,pointCount,segmentCount};
}
async function buildDeptScopes(meta,cell){
  const out={},summary={};
  for(const [k,label,def] of DEPT_SCOPES){
    const rec=await getLayer('scope:'+k).catch(()=>null);const c=(meta.deptScopes&&meta.deptScopes[k])||{};
    const enabled=c.enabled!==false,thresholdM=clampThr(c.thresholdM,def);
    if(!rec?.geojson)continue;
    const g=gridOf(normalizeFeatureCollection(rec.geojson).features,cell);
    summary[k]={label,enabled,thresholdM,fileName:rec.name||'',featureCount:g.featureCount,segmentCount:g.segmentCount};
    if(enabled)out[k]={key:k,label,thresholdM,fileName:rec.name||'',...g};
  }
  return {scopes:out,summary};
}
function nearestInGrid(sc,cell,lon,lat){
  const x=Math.floor(lon/cell),y=Math.floor(lat/cell),seen=new Set();let best=Infinity,road='',roadId='';
  for(let radius=0;radius<=3;radius++){
    for(let dx=-radius;dx<=radius;dx++)for(let dy=-radius;dy<=radius;dy++){
      if(radius>0&&Math.abs(dx)!==radius&&Math.abs(dy)!==radius)continue;
      for(const seg of sc.grid.get(`${x+dx}:${y+dy}`)||[]){if(seen.has(seg))continue;seen.add(seg);const d=segmentDistanceMeters(lon,lat,seg.a,seg.b);if(d<best){best=d;road=seg.roadName;roadId=seg.roadId;}}
    }
    if(Number.isFinite(best)&&best<Math.max(100,sc.thresholdM*2))break;
  }
  return {best,road,roadId};
}
async function configuredNearest(coord){
  const idx=await buildConfiguredIndex();
  const lon=Number(coord?.lon),lat=Number(coord?.lat);if(!Number.isFinite(lon)||!Number.isFinite(lat))return {distanceM:Infinity,roadName:'',roadId:'',actualDistanceM:Infinity};
  if(!pointAllowedByAdmin(lon,lat,idx.adminPolygons))return {distanceM:Infinity,roadName:'',roadId:'',actualDistanceM:Infinity,outsideAdminScope:true};
  if(idx.deptScopes){
    const hits=[];let prio=0;for(const [k] of DEPT_SCOPES){const sc=idx.deptScopes[k];prio++;if(!sc)continue;const n=nearestInGrid(sc,idx.cell,lon,lat);if(Number.isFinite(n.best))hits.push({k,label:sc.label,thr:sc.thresholdM,best:n.best,road:n.road,roadId:n.roadId,ok:n.best<=sc.thresholdM,ratio:n.best/sc.thresholdM,prio});}
    const okHits=hits.filter(h=>h.ok).sort((a,b)=>a.best-b.best||a.prio-b.prio);const pick=okHits[0]||hits.sort((a,b)=>a.ratio-b.ratio)[0];
    if(!pick)return {distanceM:Infinity,roadName:'',roadId:'',actualDistanceM:Infinity,sourceMode:'dept-scopes',configuredThresholdM:idx.distanceMeters};
    if(pick.ok)latestMatchedActualDistance=pick.best;
    return {distanceM:pick.ratio*LEGACY_COMPARE_DISTANCE_M,actualDistanceM:pick.best,roadName:pick.road,roadId:pick.roadId,configuredThresholdM:pick.thr,sourceMode:'dept-scopes',deptKey:pick.k,deptLabel:pick.label,deptHit:pick.ok};
  }
  const x=Math.floor(lon/idx.cell),y=Math.floor(lat/idx.cell),seen=new Set();let best=Infinity,bestRoad='',bestRoadId='';
  for(let radius=0;radius<=3;radius++){
    for(let dx=-radius;dx<=radius;dx++)for(let dy=-radius;dy<=radius;dy++){
      if(radius>0&&Math.abs(dx)!==radius&&Math.abs(dy)!==radius)continue;
      for(const seg of idx.grid.get(`${x+dx}:${y+dy}`)||[]){if(seen.has(seg))continue;seen.add(seg);const d=segmentDistanceMeters(lon,lat,seg.a,seg.b);if(d<best){best=d;bestRoad=seg.roadName;bestRoadId=seg.roadId;}}
    }
    if(Number.isFinite(best)&&best<Math.max(100,idx.distanceMeters*2))break;
  }
  if(Number.isFinite(best)&&best<=idx.distanceMeters)latestMatchedActualDistance=best;
  const comparisonDistance=Number.isFinite(best)?best*LEGACY_COMPARE_DISTANCE_M/idx.distanceMeters:Infinity;
  return {distanceM:comparisonDistance,actualDistanceM:best,roadName:bestRoad,roadId:bestRoadId,configuredThresholdM:idx.distanceMeters,sourceMode:idx.sourceMode};
}

/* ===== v0.27.47: expose the configured layers to Rasid (developed analysis map, smart assistant) so they follow Settings instead of the built-in reference ===== */
function geoToLines(geo,limit){const out=[];let i=0;for(const f of normalizeFeatureCollection(geo).features){const name=featureName(f)||('#'+(++i));for(const line of linesOfGeometry(f?.geometry)){const pts=[];for(const p of line||[]){if(validPair(p))pts.push({latitude:num(p[1]),longitude:num(p[0])});}if(pts.length>1)out.push({name,points:pts});}}return out;}
async function exportLayers(since){
  const meta=await getMeta();const stamp=String(meta.updatedAt||'0');
  if(since&&String(since)===stamp)return {ok:true,unchanged:true,updatedAt:stamp};
  const layers={},scopes={};
  const admin=await getLayer('adminScope').catch(()=>null);if(admin?.geojson){layers.administration=geoToLines(admin.geojson);scopes.administration={fileName:admin.name||'',lines:layers.administration.length};}
  const map={transport:'transit',main:'main',bridge:'bridges'};
  for(const [k,label,def] of DEPT_SCOPES){const rec=await getLayer('scope:'+k).catch(()=>null);const c=(meta.deptScopes&&meta.deptScopes[k])||{};const enabled=c.enabled!==false;if(!rec?.geojson)continue;
    scopes[k]={label,enabled,thresholdM:clampThr(c.thresholdM,def),fileName:rec.name||''};if(enabled){layers[map[k]]=geoToLines(rec.geojson);scopes[k].lines=layers[map[k]].length;}}
  return {ok:true,updatedAt:stamp,layers,scopes,distanceMeters:meta.distanceMeters};
}
/* ===== v0.27.47: Rasid "Settings – Collector" tab <-> extension settings (one store, one truth) ===== */
const ADMIN_NAMES=['محمد صالح القرعاوي','مشعل محمد العبدالعزيز','سطام سلمان المطيري'];
const NON_DEPT=[['municipalNorth','التحول البلدي - قطاع الشمال','تراخيص التحول البلدي - قطاع الشمال'],['municipalSouth','التحول البلدي - قطاع الجنوب','تراخيص التحول البلدي - قطاع الجنوب'],['municipalEast','التحول البلدي - قطاع الشرق','تراخيص التحول البلدي - قطاع الشرق'],['municipalWest','التحول البلدي - قطاع الغرب','تراخيص التحول البلدي - قطاع الغرب'],['roadQuality','برنامج رفع جودة الطرق','تراخيص برنامج رفع جودة الطرق'],['municipalitySupport','إدارة دعم بلديات المنطقة','تراخيص ادارة دعم بلديات المنطقة'],['stormwater','الإدارة العامة لشبكات السيول','تراخيص الادارة العامة لشبكات السيول']];
async function putLayerRec(rec){const db=await openSettingsDb();return new Promise((resolve,reject)=>{const tx=db.transaction('layers','readwrite');tx.objectStore('layers').put(rec);tx.oncomplete=()=>resolve(true);tx.onerror=()=>reject(tx.error);});}
async function delLayerRec(id){const db=await openSettingsDb();return new Promise((resolve,reject)=>{const tx=db.transaction('layers','readwrite');tx.objectStore('layers').delete(id);tx.oncomplete=()=>resolve(true);tx.onerror=()=>reject(tx.error);});}
function geoSummary(geo){let lines=0,polygons=0;for(const f of normalizeFeatureCollection(geo).features){const g=f?.geometry||{};if(g.type==='LineString')lines++;else if(g.type==='MultiLineString')lines+=(g.coordinates||[]).length;else if(g.type==='Polygon')polygons++;else if(g.type==='MultiPolygon')polygons+=(g.coordinates||[]).length;}return {features:normalizeFeatureCollection(geo).features.length,lines,polygons};}
async function getAdminConfig(){
  const meta=await getMeta();const o=meta.blockingOwner||{};
  const cfg={schemaVersion:1,version:'0.27.47',blockingOwner:{enabled:o.enabled!==false,names:Array.isArray(o.names)&&o.names.length?o.names:ADMIN_NAMES},dependentScopes:{},nonDependentScopes:{},updatedAt:Date.parse(meta.updatedAt)||0};
  const admin=await getLayer('adminScope').catch(()=>null);
  cfg.dependentScopes.admin={label:'نطاق الإدارة',enabled:meta.adminEnabled!==false,thresholdM:meta.distanceMeters,geojson:null,fileName:admin?.name||''};
  for(const [k,label,def] of DEPT_SCOPES){const rec=await getLayer('scope:'+k).catch(()=>null);const c=(meta.deptScopes&&meta.deptScopes[k])||{};
    cfg.dependentScopes[k]={label,enabled:c.enabled!==false,thresholdM:clampThr(c.thresholdM,def),geojson:null,fileName:rec?.name||''};
    if(k==='bridge')cfg.dependentScopes[k].requireContractorConsultant=c.requireContractorConsultant!==false;}
  for(const [k,label,sheet] of NON_DEPT){const rec=await getLayer('non:'+k).catch(()=>null);const c=(meta.nonDeptScopes&&meta.nonDeptScopes[k])||{};
    cfg.nonDependentScopes[k]={label:c.label||label,enabled:Boolean(c.enabled),thresholdM:clampThr(c.thresholdM,50),geojson:null,fileName:rec?.name||'',sheetName:c.sheetName||sheet};}
  return cfg;
}
async function saveAdminConfig(input){
  const x=input&&typeof input==='object'?input:{};const meta=await getMeta();const next={...meta};
  next.blockingOwner={enabled:x.blockingOwner?.enabled!==false,names:[...new Set((Array.isArray(x.blockingOwner?.names)?x.blockingOwner.names:ADMIN_NAMES).map(v=>String(v||'').trim()).filter(Boolean))]};
  const dep=x.dependentScopes||{};
  /* a scope with a new geojson replaces its layer; with no geojson but a file name keeps the stored layer; with neither it is cleared */
  const a=dep.admin;
  if(a){if(a.geojson&&typeof a.geojson==='object'){await putLayerRec({id:'adminScope',name:String(a.fileName||''),geojson:a.geojson,summary:geoSummary(a.geojson),updatedAt:Date.now()});next.hasAdminScope=true;next.adminName=String(a.fileName||'');}
    else if(!a.fileName){await delLayerRec('adminScope');next.hasAdminScope=false;next.adminName='';next.adminSummary=null;}
    next.distanceMeters=clampThr(a.thresholdM,50);next.adminEnabled=a.enabled!==false;}
  const ds={...(next.deptScopes||{})};
  for(const [k,label,def] of DEPT_SCOPES){const t=dep[k];if(!t)continue;
    if(t.geojson&&typeof t.geojson==='object')await putLayerRec({id:'scope:'+k,name:String(t.fileName||''),geojson:t.geojson,summary:geoSummary(t.geojson),updatedAt:Date.now()});
    else if(!t.fileName)await delLayerRec('scope:'+k);
    ds[k]={enabled:t.enabled!==false,thresholdM:clampThr(t.thresholdM,def),fileName:String(t.fileName||'')};if(k==='bridge')ds[k].requireContractorConsultant=t.requireContractorConsultant!==false;}
  next.deptScopes=ds;
  const nd={...(next.nonDeptScopes||{})};const non=x.nonDependentScopes||{};
  for(const [k,label,sheet] of NON_DEPT){const t=non[k];if(!t)continue;
    if(t.geojson&&typeof t.geojson==='object')await putLayerRec({id:'non:'+k,name:String(t.fileName||''),geojson:t.geojson,summary:geoSummary(t.geojson),updatedAt:Date.now()});
    else if(!t.fileName)await delLayerRec('non:'+k);
    nd[k]={label:String(t.label||label),enabled:Boolean(t.enabled),thresholdM:clampThr(t.thresholdM,50),sheetName:String(t.sheetName||sheet),fileName:String(t.fileName||'')};}
  next.nonDeptScopes=nd;next.schemaVersion=1;next.updatedAt=new Date().toISOString();
  await chrome.storage.local.set({[META_KEY]:next});cache=null;latestMatchedActualDistance=null;
  return getAdminConfig();
}
function install(){
  if(typeof buildScopeSpatialIndex_!=='function'||typeof nearestScopeDistance_!=='function')return false;
  buildScopeSpatialIndex_=buildConfiguredIndex;
  nearestScopeDistance_=configuredNearest;
  if(typeof saveAffiliatedFilterState_==='function'&&!saveAffiliatedFilterState_.__rasidSettingsWrapped){
    const original=saveAffiliatedFilterState_;
    const wrapped=async state=>{const idx=await buildConfiguredIndex().catch(()=>null);const next={...(state||{})};if(idx){next.thresholdMeters=idx.distanceMeters;next.scopeFeatures=idx.featureCount;next.scopePoints=idx.pointCount;next.scopeSegments=idx.segmentCount;next.scopeSource=idx.sourceMode;next.adminScopeName=idx.adminName;next.routeLayerNames=idx.routeNames;if(Number.isFinite(latestMatchedActualDistance)&&Number(next.lastDistanceM)>=0)next.lastDistanceM=Math.round(latestMatchedActualDistance*10)/10;}return original(next);};
    wrapped.__rasidSettingsWrapped=true;saveAffiliatedFilterState_=wrapped;
  }
  globalThis.RasidCollectorSpatialSettings={getMeta,buildConfiguredIndex,exportLayers,getAdminConfig,saveAdminConfig,invalidate:()=>{cache=null;latestMatchedActualDistance=null;}};
  return true;
}
const boot=()=>{if(!install())setTimeout(boot,0);};setTimeout(boot,0);
chrome.storage?.onChanged?.addListener?.((changes,area)=>{if(area==='local'&&changes[META_KEY]){cache=null;latestMatchedActualDistance=null;try{rasidScopeIndexCache=null;}catch{}}});
})();
