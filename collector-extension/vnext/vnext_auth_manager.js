/* Rasid vNext — Auth Manager. One implementation: token cache, login detection, single-flight renewal, cooldown, timeout. */
(function(root){'use strict';
const LOGIN_REQUIRED='CENTER_LOGIN_REQUIRED';
function createAuthManager({getToken,renew,isLoginPage,metrics,expiresAt,earlyMs=90000,now=()=>Date.now(),cooldownMs=3000,renewTimeoutMs=20000,pollMs=250}={}){
  let token='',renewing=null,lastRenewAt=0,lastErr=null,lastFailAt=0;
  const withTimeout=(p,ms)=>new Promise((res,rej)=>{const t=setTimeout(()=>rej(Object.assign(new Error('AUTH_RENEW_TIMEOUT'),{code:'AUTH_RENEW_TIMEOUT'})),ms);p.then(v=>{clearTimeout(t);res(v)},e=>{clearTimeout(t);rej(e)});});
  async function assertLoggedIn(){if(isLoginPage&&await isLoginPage())throw Object.assign(new Error(LOGIN_REQUIRED),{code:LOGIN_REQUIRED,fatal:true});}
  async function current(){
    await assertLoggedIn();
    if(renewing){try{await renewing;}catch{}}                         // never hand out a token while a renewal is in flight
    if(!token)token=await getToken();
    if(!token)throw Object.assign(new Error('AUTH_TOKEN_MISSING'),{code:'AUTH_TOKEN_MISSING'});
    // proactive renewal shortly BEFORE expiry (one single-flight renewal; avoids a 401 storm)
    if(expiresAt){const exp=Number(expiresAt(token))||0;if(exp&&exp-now()<earlyMs){try{await handleUnauthorized(token);}catch(e){if(e.fatal||e.code===LOGIN_REQUIRED)throw e;}}}
    return token;}
  /** Called by any request that got 401/403 with the token it used. Only ONE renewal runs; all callers await the same promise. */
  async function handleUnauthorized(usedToken){
    await assertLoggedIn();
    if(token&&usedToken&&token!==usedToken)return token;            // someone already renewed
    if(renewing)return renewing;                                     // single-flight
    if(lastErr&&now()-lastFailAt<cooldownMs)throw lastErr;           // a renewal just failed: do not hammer the Center
    if(now()-lastRenewAt<cooldownMs&&token&&token!==usedToken)return token;
    renewing=(async()=>{try{metrics?.renewal();await withTimeout(Promise.resolve(renew?renew():null),renewTimeoutMs);// The SPA lands the refreshed token asynchronously: wait (bounded) for it to DIFFER from the rejected one instead of failing and renewing again.
      let fresh=await getToken();const t0=now();while(fresh&&usedToken&&fresh===usedToken&&now()-t0<renewTimeoutMs){await new Promise(r=>setTimeout(r,pollMs));fresh=await getToken();}
      lastRenewAt=now();if(fresh&&usedToken&&fresh===usedToken)throw Object.assign(new Error('AUTH_RENEW_NOT_EFFECTIVE'),{code:'AUTH_RENEW_NOT_EFFECTIVE'});token=fresh;if(!token)throw Object.assign(new Error('AUTH_TOKEN_MISSING'),{code:'AUTH_TOKEN_MISSING'});lastErr=null;return token;}catch(e){lastErr=e;lastFailAt=now();throw e;}finally{renewing=null;}})();
    return renewing;
  }
  return {current,handleUnauthorized,isRenewing:()=>Boolean(renewing),invalidate:()=>{token='';}};
}
root.RasidVNext=Object.assign(root.RasidVNext||{},{createAuthManager,LOGIN_REQUIRED});
if(typeof module!=='undefined'&&module.exports)module.exports={createAuthManager,LOGIN_REQUIRED};
})(typeof globalThis!=='undefined'?globalThis:this);
