/* Rasid Collector — direct Center login (ID+password+OTP and Nafath) so the Center can be connected from a phone/tablet.
   Flow is the same one the Center's own login page uses (captured from its network traffic):
     OTP    : POST /gateway/idm-main-be/otp/login {username,password} -> {tempPassword,expireInMilliseconds}
              POST /gateway/idm-main-be/auth/login  headers LOGIN_TYPE=OTP, X-OTPV=<otp> body {username,password:tempPassword} -> {token,refreshToken}
     NAFATH : POST /gateway/idm-main-be/nafath/send-auth-request {id} -> {random,transId,timeToExpireInSeconds}
              POST /gateway/idm-main-be/auth/login  header LOGIN_TYPE=NAFATH body {username:id,password:transId}  (400 "in progress" until approved)
   The requests run INSIDE a Center tab (page origin, same browser) and the resulting session is written to that
   origin's localStorage exactly like the Center does. Passwords are never stored or logged; the one-time tempPassword
   is kept only in chrome.storage.session (memory) until the OTP is verified. */
(function(root){
'use strict';
if(root.__RASID_CENTER_LOGIN_0264__)return;
root.__RASID_CENTER_LOGIN_0264__=true;
const ORIGIN='https://es.ripc.gov.sa';
const IDM=ORIGIN+'/gateway/idm-main-be';
const LOGIN_URL=ORIGIN+'/ripc-main/#/registration/login';
const MAIN_URL=ORIGIN+'/ripc-main/#/registration/main';
const KEY='rasidCenterLoginPending';
const clean=v=>String(v??'').trim();
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const sess=()=>chrome.storage.session||chrome.storage.local;
async function getPending_(){try{return (await sess().get(KEY))[KEY]||null}catch{return null}}
async function setPending_(v){try{if(v)await sess().set({[KEY]:v});else await sess().remove(KEY)}catch{}}

async function waitComplete_(tabId,ms=30000){
  const end=Date.now()+ms;
  while(Date.now()<end){
    try{const t=await chrome.tabs.get(tabId);if(t.status==='complete'&&/^https:\/\/es\.ripc\.gov\.sa\//.test(t.url||''))return true}catch{return false}
    await sleep(400);
  }
  return false;
}
async function centerTab_(){
  // v0.27.82: always open a FRESH Center tab for the login flow instead of
  // reusing an existing one. A tab left open a long time can be "discarded"
  // by Chrome (its renderer unloaded to save memory) while chrome.tabs.get
  // still reports status:'complete' with the right URL — so reuse looked
  // fine but chrome.scripting.executeScript on it threw Chrome's own
  // "Cannot access contents of the page" permission error. Opening a new tab
  // every time sidesteps that whole class of bug.
  const t=await chrome.tabs.create({url:LOGIN_URL,active:false});
  if(!await waitComplete_(t.id,30000))throw new Error('تعذر فتح صفحة المركز.');
  // v0.27.81: chrome.tabs reports status "complete" slightly before the tab is
  // actually attachable for scripting on a freshly created (especially
  // background) tab. Without this settle delay, the very first script
  // injection into it can fail with Chrome's own
  // "Cannot access contents of the page" permission error even though the URL
  // is already covered by host_permissions.
  await sleep(600);
  return t.id;
}
async function inTab_(tabId,func,args){
  try{
    const r=await chrome.scripting.executeScript({target:{tabId},world:'MAIN',func,args:args||[]});
    return r?.[0]?.result;
  }catch(e){
    // v0.27.81: retry once after a short wait on Chrome's own "cannot access
    // contents of the page" race (see centerTab_ above) instead of surfacing
    // it straight to the user as a login failure.
    if(!/cannot access contents of the page/i.test(String(e?.message||'')))throw e;
    await sleep(500);
    const r=await chrome.scripting.executeScript({target:{tabId},world:'MAIN',func,args:args||[]});
    return r?.[0]?.result;
  }
}

/* ---- functions that run in the Center page context ---- */
function pagePost_(path,headers,body){
  return fetch('https://es.ripc.gov.sa/gateway/idm-main-be'+path,{
    method:'POST',credentials:'include',
    headers:Object.assign({'Accept':'application/json, text/plain, */*','Content-Type':'application/json'},headers||{}),
    body:JSON.stringify(body)
  }).then(async r=>{let j=null;try{j=await r.json()}catch{}return {status:r.status,json:j}}).catch(e=>({status:0,json:null,error:String(e&&e.message||e)}));
}
function pageWriteSession_(token,refresh){
  try{
    const b64=s=>{s=s.replace(/-/g,'+').replace(/_/g,'/');while(s.length%4)s+='=';return decodeURIComponent(escape(atob(s)))};
    const payload=JSON.parse(b64(token.split('.')[1]));
    localStorage.setItem('logged-in-user-access-token',token);
    localStorage.setItem('logged-in-user-refresh-token',refresh||'');
    localStorage.setItem('logged-in-user-parsed-token',JSON.stringify(payload));
    const a=payload['authorities'];
    localStorage.setItem('logged-in-user-authorities',JSON.stringify(Array.isArray(a)?a:String(a||'').split(',').filter(Boolean)));
    return {ok:true,exp:Number(payload.exp||0)*1000,sub:String(payload.sub||'')};
  }catch(e){return {ok:false,error:String(e&&e.message||e)}}
}
function pageStatus_(){
  try{
    const t=localStorage.getItem('logged-in-user-access-token')||'';
    if(!t)return {connected:false};
    const s=t.split('.')[1].replace(/-/g,'+').replace(/_/g,'/');
    const p=JSON.parse(decodeURIComponent(escape(atob(s+'='.repeat((4-s.length%4)%4)))));
    const exp=Number(p.exp||0)*1000;
    // v0.27.83: the Center's own access token is short-lived (~45 min), but the
    // real session usually lasts far longer via the refresh token — the Center's
    // own frontend silently renews the access token with it. Treat the
    // connection as alive while a refresh token is present too (and use its own
    // expiry, if it's a JWT, as the effective "connected until" time), so the
    // lamp doesn't turn red every 45 minutes while the user is still logged in.
    const refresh=localStorage.getItem('logged-in-user-refresh-token')||'';
    let refreshExp=0;
    if(refresh.split('.').length===3){
      try{
        const rs=refresh.split('.')[1].replace(/-/g,'+').replace(/_/g,'/');
        const rp=JSON.parse(decodeURIComponent(escape(atob(rs+'='.repeat((4-rs.length%4)%4)))));
        refreshExp=Number(rp.exp||0)*1000;
      }catch{}
    }
    const connected=exp>Date.now()||!!refresh;
    const effectiveExp=Math.max(exp,refreshExp)||exp;
    /* account display name: prefer the name as actually shown in this page's own
       header (v0.27.83 — the JWT often has no usable name claim), else any
       name-like claim anywhere in the token, else the login id (sub). */
    const isNameLike=v=>{v=String(v||'').trim();if(!v||v.length>40)return false;if(/\d/.test(v))return false;const w=v.split(/\s+/).filter(Boolean);if(w.length<2||w.length>5)return false;return w.every(x=>/^[؀-ۿ]+$/.test(x))};
    let domName='';
    try{
      const scope=document.querySelectorAll('header *, nav *, [class*="toolbar"] *, [class*="header"] *, [class*="topbar"] *, [class*="top-bar"] *, [class*="navbar"] *');
      for(const el of scope){
        if(el.children&&el.children.length)continue;
        if(isNameLike(el.textContent)){domName=el.textContent.trim();break}
      }
    }catch{}
    const pick=o=>{
      if(!o||typeof o!=='object')return '';
      for(const k of ['name','fullName','full_name','fullNameAr','userFullName','user_full_name','displayName','display_name','nameAr','name_ar','arabicName','employeeName','userName_ar']){if(isNameLike(o[k]))return String(o[k]).trim()}
      for(const k in o){if(isNameLike(o[k]))return String(o[k]).trim()}
      return '';
    };
    const account=domName||pick(p)||pick(p.user||{})||pick(p.userInfo||{})||String(p.sub||'');
    return {connected,exp:effectiveExp,hash:location.hash,account,sub:String(p.sub||'')};
  }catch(e){return {connected:false,error:String(e&&e.message||e)}}
}
function pageSettle_(url){setTimeout(()=>{try{location.href=url;location.reload()}catch{}},250);return true}

const msgOf=r=>clean(r?.json?.msgArabic||r?.json?.msgEnglish||r?.error||('HTTP '+(r?.status||0)));
async function finish_(tabId,res){
  const token=clean(res?.json?.token),refresh=clean(res?.json?.refreshToken);
  if(!token)return {ok:false,step:'error',error:'لم يُرجع المركز جلسة صالحة.'};
  const w=await inTab_(tabId,pageWriteSession_,[token,refresh]);
  if(!w?.ok)return {ok:false,step:'error',error:'تعذر حفظ جلسة المركز: '+(w?.error||'?')};
  await setPending_(null);
  await inTab_(tabId,pageSettle_,[MAIN_URL]).catch(()=>{});
  return {ok:true,step:'connected',expiresAt:w.exp};
}

/* ---- public actions ---- */
async function status_(){
  const tabs=await chrome.tabs.query({url:ORIGIN+'/*'});
  // v0.27.106: a tab opened before the login shows no name, so keep looking for one that does
  // instead of answering from the first connected tab with the bare ID number.
  let best=null;
  for(const t of tabs.reverse()){
    const s=await inTab_(t.id,pageStatus_).catch(()=>null);
    if(!s?.connected)continue;
    const named=!!s.account&&!/\d{5,}/.test(s.account);
    if(!best||named)best={ok:true,connected:true,expiresAt:s.exp,account:s.account||'',sub:s.sub||'',tabs:tabs.length};
    if(named)break;
  }
  if(best)return best;
  return {ok:true,connected:false,tabs:tabs.length};
}
async function passwordStart_(username,password){
  username=clean(username);password=String(password||'');
  if(!/^\d{10}$/.test(username))return {ok:false,step:'error',error:'رقم الهوية يجب أن يكون 10 أرقام.'};
  if(!password)return {ok:false,step:'error',error:'أدخل كلمة المرور.'};
  const tabId=await centerTab_();
  const r=await inTab_(tabId,pagePost_,['/otp/login',{},{username,password}]);
  if(r?.status===200&&r.json?.tempPassword){
    await setPending_({kind:'otp',username,tempPassword:r.json.tempPassword,expiresAt:Date.now()+Number(r.json.expireInMilliseconds||180000),tabId});
    return {ok:true,step:'otp_sent',expiresInMs:Number(r.json.expireInMilliseconds||180000)};
  }
  return {ok:false,step:'error',error:msgOf(r)||'تعذر بدء الدخول.'};
}
async function otpVerify_(otp){
  otp=clean(otp);
  if(!/^\d{4}$/.test(otp))return {ok:false,step:'error',error:'رمز التحقق 4 أرقام.'};
  const p=await getPending_();
  if(!p||p.kind!=='otp')return {ok:false,step:'error',error:'ابدأ الدخول من جديد.'};
  if(Date.now()>p.expiresAt+5000){await setPending_(null);return {ok:false,step:'expired',error:'انتهت صلاحية الرمز. ابدأ من جديد.'};}
  // v0.27.82: don't reuse p.tabId (it may now be a discarded/idle tab — see
  // centerTab_). The login request runs as a page fetch() keyed on the
  // Center's own domain cookies, not on which tab runs it, so a fresh tab
  // works identically and is always attachable for scripting.
  const tabId=await centerTab_();
  const r=await inTab_(tabId,pagePost_,['/auth/login',{'LOGIN_TYPE':'OTP','X-OTPV':otp},{username:p.username,password:p.tempPassword}]);
  if(r?.status===200&&r.json?.token)return finish_(tabId,r);
  return {ok:false,step:'otp_error',error:msgOf(r)||'رمز التحقق غير صحيح.'};
}
async function nafathStart_(id){
  id=clean(id);
  if(!/^\d{10}$/.test(id))return {ok:false,step:'error',error:'رقم الهوية يجب أن يكون 10 أرقام.'};
  const tabId=await centerTab_();
  const r=await inTab_(tabId,pagePost_,['/nafath/send-auth-request',{},{id}]);
  if(r?.status===200&&r.json?.transId){
    const ttl=Number(r.json.timeToExpireInSeconds||120)*1000;
    await setPending_({kind:'nafath',username:id,transId:r.json.transId,expiresAt:Date.now()+ttl,tabId});
    return {ok:true,step:'nafath_sent',random:clean(r.json.random),expiresInMs:ttl};
  }
  return {ok:false,step:'error',error:msgOf(r)||'تعذر إرسال طلب نفاذ.'};
}
async function nafathCheck_(){
  const p=await getPending_();
  if(!p||p.kind!=='nafath')return {ok:false,step:'error',error:'ابدأ الدخول من جديد.'};
  if(Date.now()>p.expiresAt+5000){await setPending_(null);return {ok:false,step:'expired',error:'انتهت مهلة نفاذ. ابدأ من جديد.'};}
  // v0.27.82: nafathCheck_ is polled repeatedly while the user approves in the
  // Nafath app, so (unlike otpVerify_, called once) we avoid opening a new
  // background tab on every poll. Instead reuse the pending tab, but reload
  // it first if Chrome discarded it (see centerTab_) and remember the
  // (possibly new) tab id for the next poll.
  let tabId=p.tabId,reused=false;
  try{
    const t=await chrome.tabs.get(tabId);
    if(t.discarded){
      await chrome.tabs.reload(tabId);
      if(!await waitComplete_(tabId,30000))throw new Error('reload failed');
      await sleep(600);
    }else{
      await waitComplete_(tabId,15000);
      await sleep(350);
    }
    reused=true;
  }catch{tabId=await centerTab_()}
  if(!reused)await setPending_(Object.assign({},p,{tabId}));
  const r=await inTab_(tabId,pagePost_,['/auth/login',{'LOGIN_TYPE':'NAFATH'},{username:p.username,password:p.transId}]);
  if(r?.status===200&&r.json?.token)return finish_(tabId,r);
  const m=msgOf(r);
  if(r?.status===400&&/in progress|قيد|جارى|جاري|انتظار/i.test(m))return {ok:true,step:'pending',remainingMs:Math.max(0,p.expiresAt-Date.now())};
  if(r?.status===400&&!/reject|declin|expire|invalid|blocked|inactive|not match|رفض|منتهي|غير|محظور/i.test(m))return {ok:true,step:'pending',remainingMs:Math.max(0,p.expiresAt-Date.now()),note:m};
  await setPending_(null);
  return {ok:false,step:'error',error:m||'رُفض طلب نفاذ.'};
}
async function cancel_(){await setPending_(null);return {ok:true}}

try{chrome.runtime.onMessage.addListener((msg,_sender,sendResponse)=>{
  if(!msg||!String(msg.type||'').startsWith('CENTER_LOGIN_'))return;
  (async()=>{
    try{
      let out;
      switch(msg.type){
        case 'CENTER_LOGIN_STATUS':out=await status_();break;
        case 'CENTER_LOGIN_PASSWORD_START':out=await passwordStart_(msg.username,msg.password);break;
        case 'CENTER_LOGIN_OTP_VERIFY':out=await otpVerify_(msg.otp);break;
        case 'CENTER_LOGIN_NAFATH_START':out=await nafathStart_(msg.id);break;
        case 'CENTER_LOGIN_NAFATH_CHECK':out=await nafathCheck_();break;
        case 'CENTER_LOGIN_CANCEL':out=await cancel_();break;
        default:out={ok:false,error:'أمر دخول المركز غير معروف.'};
      }
      sendResponse(out);
    }catch(e){sendResponse({ok:false,step:'error',error:String(e?.message||e)})}
  })();
  return true;
})}catch{}
root.RasidCenterLogin={status_,passwordStart_,otpVerify_,nafathStart_,nafathCheck_,cancel_};
})(typeof globalThis!=='undefined'?globalThis:this);
