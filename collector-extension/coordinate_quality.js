(function(root){
'use strict';
if(root.RasidCoordinateQuality)return;
const MIN_DECIMALS=6;
function rawParts(value){
  if(value===null||value===undefined)return null;
  const s=String(value).trim().replace(/,/g,'.');
  const m=s.match(/^([+-]?\d+)\.(\d+)$/);
  if(!m)return null;
  return {raw:s,integer:m[1],fraction:m[2],decimals:m[2].length,number:Number(s)};
}
function validateAxis(value,axis){
  const p=rawParts(value);
  if(!p||!Number.isFinite(p.number))return {ok:false,reason:'missing-or-non-decimal',axis,decimals:0,value};
  const limit=axis==='latitude'?90:180;
  if(Math.abs(p.number)>limit||p.number===0)return {ok:false,reason:'out-of-range',axis,decimals:p.decimals,value};
  if(p.decimals<MIN_DECIMALS)return {ok:false,reason:'insufficient-original-precision',axis,decimals:p.decimals,value};
  return {ok:true,axis,decimals:p.decimals,value:p.number,raw:p.raw};
}
function validatePair(latitude,longitude){
  const lat=validateAxis(latitude,'latitude'),lng=validateAxis(longitude,'longitude');
  return {ok:lat.ok&&lng.ok,latitude:lat,longitude:lng,reason:!lat.ok?lat.reason:(!lng.ok?lng.reason:'')};
}
function fromCoordinateText(value){
  const s=String(value??'').trim();
  if(!s)return {ok:false,reason:'missing-coordinate-text'};
  const parts=s.split(/\s*,\s*/);
  if(parts.length!==2)return {ok:false,reason:'invalid-coordinate-text'};
  return validatePair(parts[0],parts[1]);
}
function choosePair(candidates){
  for(const c of candidates||[]){const v=validatePair(c?.latitude,c?.longitude);if(v.ok)return {...v,source:c?.source||''};}
  return {ok:false,reason:'no-valid-six-decimal-coordinate'};
}
root.RasidCoordinateQuality=Object.freeze({MIN_DECIMALS,rawParts,validateAxis,validatePair,fromCoordinateText,choosePair});
})(typeof globalThis!=='undefined'?globalThis:this);
