
(() => {
  if (window.__RASID_PASSIVE_DISCOVERY_INSTALLED__) return;
  window.__RASID_PASSIVE_DISCOVERY_INSTALLED__ = true;
  window.__RASID_PASSIVE_DISCOVERY_VERSION__ = '0.26.52';

  const MAX_BODY = 250000;
  // Kept only inside this page-world closure. It is never posted, persisted,
  // logged, returned to the extension, or included in exported diagnostics.
  let ephemeralXAuthorization = '';
  const ephemeralAuthorizationByContext = new Map();
  const ephemeralRequestTemplateByContext = new Map();
  function authorizationContext(url) {
    const value=String(url||'');
    if(/unblock|un-block|unblocking|blocking.*request|استثناء.?الحظر/i.test(value))return 'emergency';
    const role=(value.match(/[?&]role=([^&]+)/i)||[])[1];
    if(role){
      const roleName=decodeURIComponent(role).toUpperCase();
      // The center can issue different X-Authorization values for permit/list and
      // flow/list even when both use the same role (notably SUPERVISOR). Keep them
      // isolated so the permits token can never overwrite management-owner auth.
      if(/\/api\/flow\//i.test(value))return `role:${roleName}:flow`;
      if(/\/api\/permit\//i.test(value))return `role:${roleName}:permit`;
      return `role:${roleName}`;
    }

    // V1 has different functional contexts even without a role query string.
    // Never allow flow-list authorization to overwrite permit-list authorization.
    if(/\/api\/v1\/permit\//i.test(value))return 'api:v1:permit';
    if(/\/api\/v1\/flow\//i.test(value))return 'api:v1:flow';
    if(/\/api\/v1\//i.test(value))return 'api:v1';

    if(/\/gateway\/encroachments-be\//i.test(value))return 'encroachments';
    if(/\/V2\/api\//i.test(value))return 'api:v2';
    return 'default';
  }

  function rememberRequestTemplate(url,method,body){
    try{
      const ctx=authorizationContext(url);
      if(!ctx || !/api:v1:(permit|flow)|role:|emergency/i.test(ctx))return;
      let parsed=null;
      if(typeof body==='string' && body.trim()){
        try{parsed=JSON.parse(body);}catch{}
      }else if(body && typeof body==='object'){
        parsed=body;
      }
      if(parsed && typeof parsed==='object'){
        // No credentials are stored here; only request body shape + URL/method in page memory.
        ephemeralRequestTemplateByContext.set(ctx,{
          url:String(url||''),
          method:String(method||'POST').toUpperCase(),
          body:JSON.parse(JSON.stringify(parsed)),
          observedAt:Date.now()
        });
      }
    }catch{}
  }

  function safeHeaders(headers) {
    const out = {};
    try {
      if (headers instanceof Headers) {
        headers.forEach((v, k) => {
          out[k] = /authorization|cookie|set-cookie|x-api-key|token|secret/i.test(k)
            ? '[PRESENT_REDACTED]'
            : String(v).slice(0, 500);
        });
      } else if (headers && typeof headers === 'object') {
        for (const [k, v] of Object.entries(headers)) {
          out[k] = /authorization|cookie|set-cookie|x-api-key|token|secret/i.test(k)
            ? '[PRESENT_REDACTED]'
            : String(v).slice(0, 500);
        }
      }
    } catch {}
    return out;
  }

  function emit(payload) {
    try {
      const route = String(location.hash || location.pathname || '');
      const visibleHeadings = Array.from(document.querySelectorAll('h1,h2,h3,[role="tab"]'))
        .filter(el => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        })
        .map(el => String(el.textContent || '').trim())
        .filter(Boolean)
        .slice(0, 12);
      window.postMessage({
        __rasidPassiveDiscovery: true,
        payload: {
          ...payload,
          pageContext: {route, visibleHeadings},
          capturedAt: new Date().toISOString()
        }
      }, '*');
    } catch {}
  }

  const nativeFetch = window.fetch;

  function centerApiAuth(def,path){
    const contexts=[...(def?.authContexts||[]),authorizationContext(path)];
    for(const ctx of contexts){
      const token=ephemeralAuthorizationByContext.get(ctx);
      if(token)return token;
    }
    return ephemeralXAuthorization||'';
  }

  async function executeCenterApi(operation,params={}){
    const registry=window.__RASID_CENTER_API_REGISTRY__||{};
    const def=registry[operation];
    if(!def)return {ok:false,operation,error:'عملية API غير مسجلة في جامع راصد.',code:'CENTER_API_OPERATION_UNKNOWN'};
    const control=params?.__rasidControl&&typeof params.__rasidControl==='object'?params.__rasidControl:{};
    const requestParams={...(params||{})};
    delete requestParams.__rasidControl;
    const id=String(requestParams?.permitClosureRequestId||'').trim();
    if(operation.startsWith('closure.')&&!/^\d+$/.test(id))return {ok:false,operation,error:'رقم أمر الإغلاق غير صالح.',code:'INVALID_CLOSURE_REQUEST_ID'};
    let path='';
    try{path=typeof def.path==='function'?def.path(requestParams):String(def.path||'')}catch(e){return {ok:false,operation,error:String(e?.message||e),code:'CENTER_API_BUILD_FAILED'}}
    const token=centerApiAuth(def,path);
    if(!token)return {ok:false,operation,error:'جلسة المركز موجودة لكن لم يتم التقاط تفويض API بعد. افتح المركز مرة واحدة بعد تسجيل الدخول ثم أعد المحاولة.',code:'CENTER_API_AUTH_UNAVAILABLE'};
    const method=String(def.method||'GET').toUpperCase();
    let body;
    try{body=typeof def.body==='function'?def.body(requestParams):def.body}catch(e){return {ok:false,operation,error:String(e?.message||e),code:'CENTER_API_BUILD_FAILED'}}
    const headers={'Accept':'application/json, text/plain, */*','X-Authorization':token};
    if(body!==undefined&&!(typeof FormData!=='undefined'&&body instanceof FormData))headers['Content-Type']='application/json';
    const started=performance.now();
    const timeoutMs=Math.max(1000,Number(control.timeoutMs||25000));
    const controller=new AbortController();
    let timeoutTriggered=false;
    const forwardAbort=()=>controller.abort(control.signal?.reason);
    if(control.signal?.aborted)forwardAbort();
    else control.signal?.addEventListener?.('abort',forwardAbort,{once:true});
    const timer=setTimeout(()=>{timeoutTriggered=true;controller.abort(new DOMException('Request timed out','TimeoutError'));},timeoutMs);
    try{
      const response=await nativeFetch(path,{
        method,credentials:'include',cache:'no-store',headers,signal:controller.signal,
        ...(body!==undefined?{body:(typeof FormData!=='undefined'&&body instanceof FormData)?body:JSON.stringify(body)}:{})
      });
      const text=await response.text();
      let payload=null;try{payload=text?JSON.parse(text):null}catch{}
      const apiStatus=String(payload?.statusCode||'').toUpperCase();
      const apiOk=response.ok&&(!apiStatus||apiStatus==='OK'||apiStatus==='200'||apiStatus==='1001');
      const apiError=apiOk?'':String(payload?.statusMsgAr||payload?.statusMsgEn||payload?.message||payload?.error?.message||payload?.error||'').trim();
      const conflictReason=response.status===409?(apiError||'رفض المركز الطلب بسبب تغير حالة المعاملة أو تنفيذ الإجراء مسبقًا. أعد قراءة الحالة الحالية قبل المحاولة.') : '';
      const errorClass=apiOk?'':response.status===401?'auth':response.status===429?'rate-limit':response.status>=500?'server':response.status>=400?'non-retryable-4xx':'api';
      return {
        ok:apiOk,
        operation,
        httpStatus:response.status,
        statusText:response.statusText,
        durationMs:Math.round(performance.now()-started),
        payload,
        error:apiOk?'':(conflictReason||apiError||`تعذر تنفيذ طلب المركز (HTTP ${response.status}).`),
        code:apiOk?'':(response.status===409?'CENTER_STATE_CONFLICT':'CENTER_API_REJECTED'),
        errorClass,
        retryable:[429,500,502,503,504].includes(response.status),
        ...(response.status===409?{conflict:{reason:conflictReason,currentStatus:payload?.currentStatus||payload?.data?.currentStatus||'',details:payload?.details||payload?.errors||null}}:{})
      };
    }catch(e){
      const stopped=Boolean(control.signal?.aborted)&&!timeoutTriggered;
      return {ok:false,operation,httpStatus:0,durationMs:Math.round(performance.now()-started),error:timeoutTriggered?'انتهت مهلة طلب API.':String(e?.message||e),code:stopped?'CENTER_API_ABORTED':timeoutTriggered?'CENTER_API_TIMEOUT':'CENTER_API_NETWORK_FAILED',errorClass:stopped?'aborted':timeoutTriggered?'timeout':'network',retryable:!stopped};
    }finally{
      clearTimeout(timer);
      control.signal?.removeEventListener?.('abort',forwardAbort);
    }
  }

  Object.defineProperty(window,'__RASID_CENTER_API_EXECUTE__',{configurable:true,enumerable:false,value:executeCenterApi});
  Object.defineProperty(window,'__RASID_CENTER_API_STATUS__',{configurable:true,enumerable:false,value:()=>({
    ok:true,
    version:'1.0.0',
    catalogVersion:window.__RASID_CENTER_API_CATALOG_INFO__?.()?.version||'unknown',
    operations:window.__RASID_CENTER_API_CATALOG_INFO__?.()?.operations||[],
    authReady:Boolean(ephemeralXAuthorization||ephemeralAuthorizationByContext.size),
    authContexts:[...ephemeralAuthorizationByContext.keys()]
  })});
  window.fetch = async function(...args) {
    const started = performance.now();
    let reqUrl = '', method = 'GET', requestHeaders = {}, postData = '';

    try {
      const input = args[0], init = args[1] || {};
      let ephemeralFetchAuthorization = '';

      if (input instanceof Request) {
        reqUrl = input.url || '';
        method = input.method || method;
        requestHeaders = safeHeaders(input.headers);
        try{
          ephemeralFetchAuthorization =
            input.headers?.get?.('X-Authorization') ||
            input.headers?.get?.('x-authorization') ||
            '';
        }catch{}
      } else reqUrl = String(input || '');

      method = init.method || method;

      if (init.headers) {
        requestHeaders = safeHeaders(init.headers);
        try{
          if(init.headers instanceof Headers){
            ephemeralFetchAuthorization =
              init.headers.get('X-Authorization') ||
              init.headers.get('x-authorization') ||
              ephemeralFetchAuthorization;
          }else if(Array.isArray(init.headers)){
            const pair=init.headers.find(([k])=>/^x-authorization$/i.test(String(k||'')));
            if(pair)ephemeralFetchAuthorization=String(pair[1]||'');
          }else if(typeof init.headers==='object'){
            const key=Object.keys(init.headers).find(k=>/^x-authorization$/i.test(String(k||'')));
            if(key)ephemeralFetchAuthorization=String(init.headers[key]||'');
          }
        }catch{}
      }

      if(ephemeralFetchAuthorization){
        ephemeralXAuthorization = ephemeralFetchAuthorization;
        ephemeralAuthorizationByContext.set(
          authorizationContext(reqUrl),
          ephemeralFetchAuthorization
        );
      }

      if (typeof init.body === 'string') postData = init.body.slice(0, MAX_BODY);
      rememberRequestTemplate(reqUrl,method,typeof init.body==='string'?init.body:null);
    } catch {}

    const response = await nativeFetch.apply(this, args);

    try {
      const clone = response.clone();
      const ctype = clone.headers.get('content-type') || '';
      let text = '';
      if (/json|text|javascript|xml|html/i.test(ctype) || !ctype) {
        text = await clone.text();
      }
      emit({
        transport:'fetch',
        url:reqUrl,
        method,
        requestHeaders,
        postData,
        status:response.status,
        statusText:response.statusText,
        mimeType:ctype,
        durationMs:Math.round(performance.now()-started),
        bodyPreview:String(text||'').slice(0,MAX_BODY),
        bodyLength:String(text||'').length
      });
    } catch {}

    return response;
  };

  const XHR = window.XMLHttpRequest;
  if (XHR && XHR.prototype) {
    const nativeOpen = XHR.prototype.open;
    const nativeSend = XHR.prototype.send;
    const nativeSetRequestHeader = XHR.prototype.setRequestHeader;

    XHR.prototype.open = function(method, url, ...rest) {
      this.__rasidMeta = {method:method||'GET',url:String(url||''),requestHeaders:{},postData:'',started:0};
      return nativeOpen.call(this, method, url, ...rest);
    };

    XHR.prototype.setRequestHeader = function(k, v) {
      try {
        if (/^x-authorization$/i.test(String(k||''))) {
          ephemeralXAuthorization = String(v||'');
          this.__rasidEphemeralAuthorization = String(v||'');
        }
        if (!this.__rasidMeta) this.__rasidMeta = {requestHeaders:{}};
        if (!this.__rasidMeta.requestHeaders) this.__rasidMeta.requestHeaders = {};
        this.__rasidMeta.requestHeaders[k] =
          /authorization|cookie|set-cookie|x-api-key|token|secret/i.test(k)
            ? '[PRESENT_REDACTED]'
            : String(v).slice(0,500);
      } catch {}
      return nativeSetRequestHeader.call(this, k, v);
    };

    XHR.prototype.send = function(body) {
      try {
        if (!this.__rasidMeta) this.__rasidMeta = {};
        this.__rasidMeta.started = performance.now();
        if (typeof body === 'string') this.__rasidMeta.postData = body.slice(0,MAX_BODY);
        rememberRequestTemplate(this.__rasidMeta.url,this.__rasidMeta.method,typeof body==='string'?body:null);
        if(this.__rasidEphemeralAuthorization){
          ephemeralAuthorizationByContext.set(authorizationContext(this.__rasidMeta.url),this.__rasidEphemeralAuthorization);
        }

        this.addEventListener('loadend', () => {
          try {
            let text = '';
            const ctype = this.getResponseHeader('content-type') || '';
            if (!this.responseType || this.responseType === '' || this.responseType === 'text') {
              text = String(this.responseText || '');
            } else if (this.responseType === 'json') {
              try { text = JSON.stringify(this.response); } catch {}
            }
            emit({
              transport:'xhr',
              url:this.__rasidMeta.url||'',
              method:this.__rasidMeta.method||'GET',
              requestHeaders:this.__rasidMeta.requestHeaders||{},
              postData:this.__rasidMeta.postData||'',
              status:this.status,
              statusText:this.statusText,
              mimeType:ctype,
              durationMs:Math.round(performance.now()-(this.__rasidMeta.started||performance.now())),
              bodyPreview:text.slice(0,MAX_BODY),
              bodyLength:text.length
            });
          } catch {}
        }, {once:true});
      } catch {}
      return nativeSend.call(this, body);
    };
  }

  Object.defineProperty(window, '__RASID_FAST_API_PROBE__', {
    configurable: true,
    enumerable: false,
    value: async function() {
      const endpoint='/gateway/prmt-be/V2/api/flow/list?role=SUPERVISOR';
      const sizes=[8,64,100,250,500];
      const results=[];
      if(!ephemeralXAuthorization){
        return {ok:false,endpoint,results,error:'يلزم بدء اكتشاف API ثم الانتقال صفحة واحدة لالتقاط جلسة المنصة مؤقتاً.'};
      }
      for(const pageSize of sizes){
        const started=performance.now();
        try{
          const response=await nativeFetch(endpoint,{
            method:'POST',credentials:'include',cache:'no-store',
            headers:{
              'Accept':'application/json, text/plain, */*',
              'Content-Type':'application/json',
              'X-Authorization':ephemeralXAuthorization
            },
            body:JSON.stringify({page:0,pageSize,sort:['addedDate,DESC']})
          });
          const text=await response.text();
          let payload=null; try{payload=text?JSON.parse(text):null;}catch{}
          const data=Array.isArray(payload?.data)?payload.data:[];
          results.push({pageSize,ok:response.ok,httpStatus:response.status,statusText:response.statusText,
            durationMs:Math.round(performance.now()-started),returned:data.length,
            totalCount:Number(payload?.totalCount||0),apiMessage:payload?.statusMsgAr||payload?.statusMsgEn||''});
          if(!response.ok||[401,403,429].includes(response.status))break;
          await new Promise(resolve=>setTimeout(resolve,300));
        }catch(e){results.push({pageSize,ok:false,httpStatus:0,durationMs:Math.round(performance.now()-started),error:String(e?.message||e)});break;}
      }
      const successes=results.filter(x=>x.ok),best=successes.at(-1)||null;
      return {ok:successes.length>0,endpoint,results,bestPageSize:best?.pageSize||0,
        bestReturned:best?.returned||0,totalCount:best?.totalCount||0};
    }
  });

  let directCollectorStop=false;
  let directAbortController=null;
  let directStopRequestedAt=0;
  let directPlatformCollectorJobId='';
  let directResumeOptions={};
  // v0.26.76: one Center-session renewal per source for F4/F5/F6 (see auth_renewal_singleflight.js).
  const renewalSingleFlight=window.__RASID_RENEWAL_SF__||(window.__RASID_RENEWAL_SF__=(window.RasidAuthRenewal&&typeof window.RasidAuthRenewal.create==='function')?window.RasidAuthRenewal.create({hardTimeoutMs:20000,cooldownMs:6000}):null);
  const directEmit=(payload)=>{let out=(directPlatformCollectorJobId&&!payload?.targetLookupRequestId)?{...payload,platformCollectorJobId:directPlatformCollectorJobId}:payload;if(directPlatformCollectorJobId&&!payload?.targetLookupRequestId){out={...out,workerId:String(directResumeOptions?.workerId||''),requestId:String(directResumeOptions?.requestId||''),centerTabId:Number(directResumeOptions?.centerTabId||0)||null};}if(out?.platformCollectorJobId&&['worker-snapshot','worker-progress','worker-source-done','error'].includes(String(out.type||'')))window.__RASID_PROCESSING_WORKER_RESULT__={...out,_at:Date.now()};window.postMessage({__rasidDirectCollector:true,payload:out},'*');};
  let directCheckpointAckSequence=0;
  const directCheckpointAckWaiters=new Map();
  window.addEventListener('message',event=>{
    if(event.source!==window||event.data?.__rasidDirectCollectorAck!==true)return;
    const id=String(event.data.checkpointAckId||''),waiter=directCheckpointAckWaiters.get(id);
    if(!waiter)return;
    directCheckpointAckWaiters.delete(id);clearTimeout(waiter.timer);
    if(event.data.ok===true)waiter.resolve(event.data.response||{ok:true});
    else waiter.reject(Object.assign(new Error('CHECKPOINT_PERSIST_FAILED'),{code:'CHECKPOINT_PERSIST_FAILED'}));
  });
  const directEmitCheckpoint=payload=>new Promise((resolve,reject)=>{
    const checkpointAckId=`${directPlatformCollectorJobId||'direct'}:${Date.now()}:${++directCheckpointAckSequence}`;
    const timer=setTimeout(()=>{directCheckpointAckWaiters.delete(checkpointAckId);reject(Object.assign(new Error('CHECKPOINT_ACK_TIMEOUT'),{code:'CHECKPOINT_ACK_TIMEOUT'}));},30000);
    directCheckpointAckWaiters.set(checkpointAckId,{resolve,reject,timer});
    directEmit({...payload,checkpointAckId});
  });
  const targetLookupControllers=new Map();
  Object.defineProperty(window,'__RASID_CANCEL_TARGET_LICENSE_LOOKUP__',{configurable:true,enumerable:false,value:function(requestId){
    const id=String(requestId||'');
    const c=targetLookupControllers.get(id);
    if(c){try{c.abort();}catch{} targetLookupControllers.delete(id);}
    return !!c;
  }});
  const ar=(x)=>typeof x==='string'?x:(x?.descAr||x?.descEn||'');
  // The management grid displays the current request status.  Operation-specific
  // statuses (closure/cancellation/extension/suspension) describe a nested flow
  // and can lag behind the request itself, so they must only be fallbacks.
  // Feature 3 is explicitly a closure-request search.  The current general
  // request status belongs to a different workflow and must never classify it.
  const flowRequestStatus=x=>ar(x?.closureRequestStatusJson||x?.cancellationRequestStatusJson||x?.extensionRequestStatusJson||x?.suspensionRequestStatusJson);

  const firstText=(...vals)=>{
    for(const v of vals){
      if(v===0)return '0';
      if(v!==null&&v!==undefined&&String(v).trim()!=='')return String(v).trim();
    }
    return '';
  };

  const numVal=(...vals)=>{
    for(const v of vals){
      if(v===null||v===undefined||String(v).trim()==='')continue;
      const n=Number(String(v).replace(/,/g,'').trim());
      if(Number.isFinite(n))return n;
    }
    return null;
  };

  const walkObject=(root,cb,maxDepth=6,maxNodes=7000)=>{
    const seen=new Set(), q=[{v:root,d:0}];
    let nodes=0;
    while(q.length && nodes<maxNodes){
      const {v,d}=q.shift(); nodes++;
      if(v===null||v===undefined)continue;
      if(typeof v!=='object'){
        cb(v,'',null);
        continue;
      }
      if(seen.has(v)||d>maxDepth)continue;
      seen.add(v);
      if(Array.isArray(v)){
        for(const x of v.slice(0,200))q.push({v:x,d:d+1});
      }else{
        for(const [k,x] of Object.entries(v)){
          cb(x,k,v);
          if(x&&typeof x==='object')q.push({v:x,d:d+1});
        }
      }
    }
  };


  const toEnglishDigits=s=>String(s||'').replace(/[٠-٩]/g,d=>String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))).replace(/[۰-۹]/g,d=>String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)));
  const formatDeadlineLocal=(d)=>{
    const x=d instanceof Date?d:new Date(d);
    if(!Number.isFinite(x.getTime()))return '';
    try{
      const parts=Object.fromEntries(
        new Intl.DateTimeFormat('en-CA',{
          timeZone:'Asia/Riyadh',
          year:'numeric',month:'2-digit',day:'2-digit',
          hour:'2-digit',minute:'2-digit',hourCycle:'h23'
        }).formatToParts(x).filter(p=>p.type!=='literal').map(p=>[p.type,p.value])
      );
      return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
    }catch{
      const pad=n=>String(n).padStart(2,'0');
      return `${x.getFullYear()}-${pad(x.getMonth()+1)}-${pad(x.getDate())} ${pad(x.getHours())}:${pad(x.getMinutes())}`;
    }
  };
  const parseDeadlineText=(text)=>{
    const raw=toEnglishDigits(String(text||'')).replace(/\s+/g,' ').trim();
    if(!raw)return '';

    const phrasePatterns=[
      /قبول\s*الطلب\s*متاح(?:ة|ه)?\s*خلال([^\n]{0,160})/iu,
      /متاح(?:ة|ه)?\s*للإغلاق\s*خلال([^\n]{0,160})/iu,
      /متاح(?:ة|ه)?\s*للاغلاق\s*خلال([^\n]{0,160})/iu,
      /الإغلاق\s*متاح(?:ة|ه)?\s*خلال([^\n]{0,160})/iu,
      /الاغلاق\s*متاح(?:ة|ه)?\s*خلال([^\n]{0,160})/iu,
      /متاح(?:ة|ه)?\s*خلال([^\n]{0,160})/iu
    ];

    let target=raw;
    for(const rx of phrasePatterns){
      const m=raw.match(rx);
      if(m?.[1]){target=m[1];break;}
    }

    const day=Number((target.match(/(\d+)\s*يوم/u)||[])[1]||0);
    const hour=Number((target.match(/(\d+)\s*ساعة/u)||[])[1]||0);
    const minute=Number((target.match(/(\d+)\s*دقيق(?:ة|ه)/u)||target.match(/(\d+)\s*د(?:قيقة)?/u)||[])[1]||0);
    if(day===0&&hour===0&&minute===0)return '';
    return formatDeadlineLocal(new Date(Date.now()+((((day*24)+hour)*60+minute)*60000)));
  };
  const processingDeadlineText=(obj,statusText='')=>{
    const st=String(statusText||'');
    if(!/تحت\s*معالجة\s*الجهة\s*المشرفة/u.test(st))return '';

    // 1) Prefer an explicit absolute deadline if the API exposes one.
    let absolute='';
    walkObject(obj,(v,k)=>{
      if(absolute||v===null||v===undefined)return;
      const key=String(k||'');
      if(/(?:closure|accept|supervisor|processing|action).*(?:deadline|availableAt|availableDate|dueAt|dueDate|expiry|expireAt)|(?:deadline|dueAt|dueDate).*(?:closure|accept|supervisor|processing)/i.test(key)){
        const d=new Date(v);
        if(Number.isFinite(d.getTime()))absolute=formatDeadlineLocal(d);
      }
    },8,16000);
    if(absolute)return absolute;

    // 2) Prefer the literal UI wording: "متاحة للإغلاق خلال" / "قبول الطلب متاح خلال".
    const texts=[];
    walkObject(obj,(v,k)=>{
      if(typeof v==='string')texts.push(v);
      if(k && typeof v!=='object' && typeof v!=='function')texts.push(`${k}: ${v}`);
    },8,18000);

    for(const t of texts){
      if(/متاح(?:ة|ه)?\s*(?:للإغلاق|للاغلاق)?\s*خلال|قبول\s*الطلب\s*متاح/iu.test(String(t))){
        const d=parseDeadlineText(t);
        if(d)return d;
      }
    }

    // 3) Structured countdown keys. Avoid bare "day/hour" keys because they
    // can belong to license duration rather than the closure countdown.
    let day=null,hour=null,minute=null;
    walkObject(obj,(v,k)=>{
      const key=String(k||'');
      const n=Number(String(v??'').trim());
      if(!Number.isFinite(n))return;

      const relevant=/(remaining|left|countdown|available|accept|closure|closing|supervisor|processing)/i.test(key);
      if(!relevant)return;

      if(day===null && /day/i.test(key))day=n;
      if(hour===null && /hour/i.test(key))hour=n;
      if(minute===null && /minute|min/i.test(key))minute=n;
    },8,16000);

    if(day!==null||hour!==null||minute!==null){
      return formatDeadlineLocal(new Date(Date.now()+(((((day||0)*24)+(hour||0))*60+(minute||0))*60000)));
    }

    return '';
  };

  const normalizeClosureDateValue=(v)=>{
    if(v===null||v===undefined||v==='')return '';
    const raw=String(v).trim();

    if(/^\d{10,13}$/.test(raw)){
      const n=Number(raw.length===10?Number(raw)*1000:raw);
      const d=new Date(n);
      return Number.isFinite(d.getTime())?formatDeadlineLocal(d):'';
    }

    if(/^\d{4}-\d{1,2}-\d{1,2}$/.test(raw)){
      const [y,m,d]=raw.split('-').map(Number);
      return `${String(y).padStart(4,'0')}-${String(m).padStart(2,'0')}-${String(d).padStart(2,'0')}`;
    }

    if(/^\d{1,2}[\/-]\d{1,2}[\/-]\d{4}$/.test(raw))return raw;

    const date=new Date(raw);
    return Number.isFinite(date.getTime())?formatDeadlineLocal(date):'';
  };

  const initialClosureDateText=(obj,statusText='')=>{
    const st=String(statusText||'');
    if(!/(?:مغلق(?:\s*أولي(?:ا|اً)?)?|مقبول(?:ة)?)/u.test(st))return '';

    const candidates=[];
    const add=(rank,key,value)=>{
      const parsed=normalizeClosureDateValue(value);
      if(parsed)candidates.push({rank,key:String(key||''),value:parsed});
    };

    walkObject(obj,(v,k)=>{
      if(v===null||v===undefined)return;
      const key=String(k||'');

      if(/initial.*clos|prelim.*clos|preliminary.*clos|first.*clos|primary.*clos|initialClosureDate|preliminaryClosureDate|firstClosureDate/i.test(key)){
        add(1,key,v); return;
      }
      if(/closure.*approv.*(?:date|at)|clos.*accept.*(?:date|at)|acceptedAt|acceptanceDate|approvalDate/i.test(key)){
        add(2,key,v); return;
      }
      if(/closureDate|closingDate|closedAt|closedDate|closure.*processed|processedAt|processingDate/i.test(key)){
        add(3,key,v); return;
      }
    },9,22000);

    // Search status/action-history objects where the status itself is
    // مغلق/مغلق أولياً/مقبول, then take a date from that same object only.
    const visit=(node,depth=0)=>{
      if(!node||typeof node!=='object'||depth>8)return;
      if(Array.isArray(node)){
        for(const x of node)visit(x,depth+1);
        return;
      }

      const statusText=Object.entries(node)
        .filter(([k,v])=>/status|state|action|result|حالة/i.test(String(k)) && typeof v!=='object')
        .map(([,v])=>ar(v)||String(v||''))
        .join(' ');

      if(/(?:مغلق(?:\s*أولي(?:ا|اً)?)?|مقبول(?:ة)?)/u.test(statusText)){
        for(const [k,v] of Object.entries(node)){
          if(/date|time|At$|actionDate|processed/i.test(k) && !/create|added|requestDate|startDate/i.test(k)){
            add(4,k,v);
          }
        }
      }

      for(const v of Object.values(node))visit(v,depth+1);
    };
    visit(obj);

    candidates.sort((a,b)=>a.rank-b.rank);
    return candidates[0]?.value||'';
  };

  const coordinateText=(obj)=>{
    const latKeys=/^(lat|latitude|y|ycoordinate)$/i;
    const lonKeys=/^(lon|lng|longitude|x|xcoordinate)$/i;
    let lat=null,lon=null;

    walkObject(obj,(v,k)=>{
      const n=Number(String(v??'').trim());
      if(!Number.isFinite(n))return;
      if(lat===null && latKeys.test(String(k)) && n>=20 && n<=30)lat=n;
      if(lon===null && lonKeys.test(String(k)) && n>=40 && n<=55)lon=n;
    });
    if(lat!==null&&lon!==null)return `${lat}, ${lon}`;

    const textCandidates=[];
    walkObject(obj,(v,k)=>{
      if(typeof v!=='string')return;
      const key=String(k||'').toLowerCase();
      if(/coordinate|coord|location|lat|lon|lng|gis|map|point|geometry/.test(key) || /(?:2[0-9]\.\d{3,}|4[0-9]\.\d{3,})/.test(v)){
        textCandidates.push(v);
      }
    });
    for(const txt of textCandidates){
      const nums=(String(txt).match(/-?\d{1,3}\.\d{3,}/g)||[]).map(Number).filter(Number.isFinite);
      for(const n of nums){
        if(lat===null && n>=20 && n<=30)lat=n;
        else if(lon===null && n>=40 && n<=55)lon=n;
      }
      if(lat!==null&&lon!==null)return `${lat}, ${lon}`;
    }

    // Never scan every numeric value in the whole payload: IDs, lengths and
    // timestamps can look like Riyadh coordinates and create false positives.
    const coordinateContainers=[];
    walkObject(obj,(v,k)=>{
      if(!v || typeof v!=='object')return;
      const key=String(k||'').toLowerCase();
      if(/coordinate|coord|location|gis|geometry|point|map/.test(key))coordinateContainers.push(v);
    },7,12000);

    for(const c of coordinateContainers){
      let cLat=null,cLon=null;
      walkObject(c,(v,k)=>{
        const n=Number(String(v??'').trim());
        if(!Number.isFinite(n))return;
        const key=String(k||'');
        if(cLat===null && latKeys.test(key) && n>=20 && n<=30)cLat=n;
        if(cLon===null && lonKeys.test(key) && n>=40 && n<=55)cLon=n;
      },4,2000);
      if(cLat!==null&&cLon!==null)return `${cLat}, ${cLon}`;

      const nums=[];
      walkObject(c,(v)=>{
        const n=Number(String(v??'').trim());
        if(Number.isFinite(n))nums.push(n);
      },3,1000);
      const a=nums.find(n=>n>=20&&n<=30);
      const b=nums.find(n=>n>=40&&n<=55);
      if(a!==undefined&&b!==undefined)return `${a}, ${b}`;
    }

    return '';
  };

  const streetText=(obj)=>{
    const out=[];
    const seen=new Set();
    const add=v=>{
      const t=String(v??'').replace(/\s+/g,' ').trim();
      if(!t||t.length>180)return;
      // Never store the raw JSON payload as a street name. The approved output is
      // only the value of streetName/nameAr/name/etc. Example:
      // [{"streetName":"ديراب","streetWidth":84,"streetType":"H"}] -> ديراب
      if(/^[\[{]/.test(t) || /"?(?:streetName|streetWidth|streetType)"?\s*:/i.test(t))return;
      if(/^(عرض|اسم الشارع|عرض الشارع)$/u.test(t))return;
      const key=t.replace(/[\u200e\u200f\u202a-\u202e]/g,'').trim();
      if(!key||seen.has(key))return;
      seen.add(key);out.push(key);
    };
    const extractStreetValue=v=>{
      if(v===null||v===undefined)return;
      if(Array.isArray(v)){for(const x of v)extractStreetValue(x);return;}
      if(v&&typeof v==='object'){
        add(firstText(v.streetName,v.nameAr,v.roadName,v.name,v.descAr));
        for(const key of ['streets','streetInfo','streetInfos','streetInfoDtos','streetsInPath','routeStreets']){
          if(v[key]!==undefined)extractStreetValue(v[key]);
        }
        return;
      }
      if(typeof v==='string'){
        const raw=v.trim();
        if((raw.startsWith('[')||raw.startsWith('{')) && /streetName|streetWidth|streetType/i.test(raw)){
          try{extractStreetValue(JSON.parse(raw));return;}catch{}
          const matches=[...raw.matchAll(/["']?streetName["']?\s*:\s*["']([^"']+)["']/gi)];
          if(matches.length){for(const m of matches)add(m[1]);return;}
        }
        add(raw);
      }
    };

    walkObject(obj,(v,k)=>{
      if(v===null||v===undefined)return;
      const key=String(k||'');
      if(/streetName|streetInfo|streetsInPath|routeStreets|اسم.?الشارع/i.test(key))extractStreetValue(v);
      else if(/street|road|route|الشارع|الطريق/i.test(key) && (Array.isArray(v)||(v&&typeof v==='object')))extractStreetValue(v);
    });

    // Text fallback is intentionally restricted to human-readable values only.
    walkObject(obj,(v)=>{
      if(typeof v!=='string')return;
      const t=v.replace(/\s+/g,' ').trim();
      if(/^[\[{]/.test(t)||/streetName|streetWidth|streetType/i.test(t))return;
      if((/\bشارع\b/u.test(t)||/\bطريق\b/u.test(t)) && t.length<=140)add(t);
    });

    const clean=[];
    for(const raw of out){
      for(const part of raw.split(/[،|;\n]+/)){
        const t=part.trim();
        if(t && !clean.includes(t))clean.push(t);
      }
    }
    return clean.slice(0,12).join('، ');
  };


  const banSupervisorText=(obj)=>{
    const names=[];
    const add=v=>{
      const t=String(v??'').replace(/\s+/g,' ').trim();
      if(!t||t.length<3||t.length>160)return;
      if(!names.includes(t))names.push(t);
    };
    const explicit=obj?.permitDetailModel?.unBlockingRequests||obj?.unBlockingRequests;
    if(Array.isArray(explicit))for(const req of explicit){const v=req?.blockingRequestDetailModel?.supervisor?.partner_name;if(v)add(v)}
    walkObject(obj,(v,k)=>{
      if(v===null||v===undefined)return;
      const key=String(k||'');
      if(/banSupervisor|banSupervisorName|unBlockingSupervisor|unblock.*supervisor|requestSupervisorName|مشرف.?الحظر|مشرف.?رفع.?الحظر/i.test(key)){
        if(typeof v==='string'||typeof v==='number')add(v);
        else if(v&&typeof v==='object')add(firstText(v.nameAr,v.name,v.fullName,v.username));
      }
    },8,16000);
    return names.join('، ');
  };

  const explicitNoBan=(obj)=>{
    const candidates=[];
    walkObject(obj,(v,k)=>{
      if(/unBlockingRequests|unblockingRequests|رفع.?الحظر|banRequests/i.test(String(k||'')))candidates.push(v);
    },6,8000);
    return candidates.some(v=>Array.isArray(v)&&v.length===0);
  };

  const warrantyFields=(obj,statusText)=>{
    const status=String(statusText||'');
    if(!/(مغلق|مغلق\s*أولي|مغلق\s*أوليا|مغلق\s*أولياً)/u.test(status))return {
      start:'',end:'',remaining:''
    };

    const dateByKey=(regex)=>{
      let found='';
      walkObject(obj,(v,k)=>{
        if(found||v===null||v===undefined)return;
        if(regex.test(String(k||''))){
          const t=String(v).trim();
          if(t && /\d{4}[-/]\d{1,2}[-/]\d{1,2}|^\d{1,2}[-/]\d{1,2}[-/]\d{4}/.test(t))found=t;
        }
      },8,16000);
      return found;
    };

    let start=dateByKey(/warranty.*start|guarantee.*start|warrantyStartDate|guaranteeStartDate|processedAt|processingDate|requestActionDate|closure.*date|closedAt/i);
    let end=dateByKey(/warranty.*end|warranty.*expir|guarantee.*end|guarantee.*expir|warrantyEndDate|warrantyExpiryDate|guaranteeEndDate/i);

    const parseDate=v=>{
      const d=new Date(v);
      return Number.isNaN(d.getTime())?null:d;
    };
    const fmt=d=>{
      if(!d)return '';
      const y=d.getFullYear(),m=String(d.getMonth()+1).padStart(2,'0'),day=String(d.getDate()).padStart(2,'0');
      return `${y}-${m}-${day}`;
    };

    const sd=parseDate(start), ed=parseDate(end);
    let finalStart=sd?fmt(sd):'';
    let finalEnd=ed?fmt(ed):'';

    // Approved Rasid warranty rule: 24 months from processing date when an explicit
    // warranty-end date is not present.
    if(sd && !ed){
      const x=new Date(sd);
      x.setMonth(x.getMonth()+24);
      finalEnd=fmt(x);
    }

    let remaining='';
    const finalEndDate=parseDate(finalEnd);
    if(finalEndDate){
      const diff=finalEndDate.getTime()-Date.now();
      if(diff<0)remaining='انتهت فترة الضمان';
      else{
        const days=Math.ceil(diff/86400000);
        const years=Math.floor(days/365);
        const months=Math.floor((days%365)/30);
        const remDays=(days%365)%30;
        remaining=`${years} سنة و${months} شهر و${remDays} يوم`;
      }
    }
    return {start:finalStart,end:finalEnd,remaining};
  };

  const ownerText=(p,flow)=>firstText(
    p?.owner?.nameAr,p?.owner?.name,p?.assetOwner?.nameAr,p?.assetOwner?.name,
    p?.assetOwnerName,p?.ownerEntityName,p?.supervisorEntityName,
    p?.project?.ownerEntityName,p?.project?.projectSupervisorEntityAr,
    flow?.ownerName,flow?.supervisorName
  );

  const deepTextByKey=(obj,regex,{maxDepth=9,maxNodes=22000}={})=>{
    let found='';
    walkObject(obj,(v,k)=>{
      if(found||v===null||v===undefined)return;
      if(!regex.test(String(k||'')))return;
      if(typeof v==='string'||typeof v==='number'){
        const t=String(v).replace(/\s+/g,' ').trim();
        if(t)found=t;
      }else if(v&&typeof v==='object'){
        const t=firstText(v.nameAr,v.name,v.fullName,v.company_name_ar,v.companyNameAr,v.descAr,v.descriptionAr,v.valueAr,v.labelAr);
        if(t)found=t;
      }
    },maxDepth,maxNodes);
    return found;
  };

  const consultantText=(p,flow)=>firstText(
    p?.consultant?.consultant_name_ar,p?.consultant?.name,p?.consultant?.company_name_ar,p?.consultant?.nameAr,
    p?.consultantName,p?.consultantCompanyName,p?.consultant_company_name_ar,
    flow?.consultant?.name,flow?.consultant?.nameAr,flow?.consultantName,flow?.consultantCompanyName,
    deepTextByKey(flow||p,/(?:consultant|consultancy|engineeringConsultant|supervisionConsultant|consultantCompany|اسم.?الاستشاري)/i)
  );

  const workDescriptionText=(p,flow)=>firstText(
    p?.excavationDetails?.description,p?.workDescription,p?.workDescriptionAr,p?.descriptionOfWork,p?.workDesc,p?.permitWorkDescription,
    p?.project?.workDescription,p?.project?.descriptionOfWork,
    flow?.workDescription,flow?.workDescriptionAr,flow?.descriptionOfWork,flow?.workDesc,
    deepTextByKey(flow||p,/(?:workDescription|descriptionOfWork|workDesc|permitWorkDescription|scopeOfWork|workScope|وصف.?العمل)/i)
  );

  const projectText=(p,flow)=>firstText(
    p?.projectName,p?.project?.name,p?.project?.projectName,p?.project?.nameAr,flow?.projectName,
    deepTextByKey(flow||p,/(?:projectName|projectTitle|project_name|اسم.?المشروع)/i),
    workDescriptionText(p,flow)
  );

  // v0.24.33 - Raw API trace for the platform's temporary diagnostic sheet.
  // This intentionally does NOT impose Rasid's 37-column schema on API data.
  // Every primitive leaf returned for the matched license is preserved with its
  // original API path/key so we can discover the real source of any field.
  const collectFullApiTrace=(obj,sourceLabel,{maxNodes=60000}={})=>{
    const out=[];
    const seen=new WeakSet();
    let nodes=0;
    const sensitive=/(?:authorization|x-authorization|cookie|token|password|passwd|secret|session(?:id)?|refreshToken|accessToken)/i;
    const push=(path,key,value,type)=>{
      if(sensitive.test(String(key||''))||sensitive.test(String(path||'')))return;
      let v=value;
      if(v===undefined)v='[undefined]';
      else if(v===null)v='[null]';
      else if(typeof v==='object'){try{v=JSON.stringify(v)}catch{v=String(v)}}
      else v=String(v);
      out.push({source:String(sourceLabel||''),path:String(path||''),key:String(key||''),value:v,type:String(type||typeof value)});
    };
    const walk=(value,path,key,depth)=>{
      if(nodes++>=maxNodes)return;
      if(value===null||value===undefined){push(path,key,value,value===null?'null':'undefined');return;}
      const t=typeof value;
      if(t!=='object'){push(path,key,value,t);return;}
      if(seen.has(value)){push(path,key,'[Circular]','circular');return;}
      seen.add(value);
      if(Array.isArray(value)){
        push(path,key,`[Array(${value.length})]`,'array');
        for(let i=0;i<value.length;i++)walk(value[i],`${path}[${i}]`,String(i),depth+1);
      }else{
        const keys=Object.keys(value);
        push(path,key,`[Object(${keys.length})]`,'object');
        for(const k of keys)walk(value[k],path?`${path}.${k}`:k,k,depth+1);
      }
    };
    walk(obj,'$','$',0);
    return out;
  };

  const visibleProcessingDeadlineForFlow=(flow)=>{
    try{
      const p=flow?.permitDetailModel||{};
      const flowId=String(flow?.id||'').trim();
      const licenseNo=String(p?.requestId||'').trim();
      const text=String(document?.body?.innerText||'').replace(/\s+/g,' ').trim();
      if(!text)return '';
      const flowMatch=flowId&&new RegExp(`(?:#|رقم\\s*#?\\s*)${flowId}(?!\\d)`,'u').test(text);
      const licenseMatch=licenseNo&&new RegExp(`(?:^|\\D)${licenseNo}(?!\\d)`,'u').test(text);
      if(!flowMatch&&!licenseMatch)return '';
      return parseDeadlineText(text);
    }catch{return '';}
  };

  const historyExtras=(flow)=>{
    const p=flow?.permitDetailModel||{}, logs=Array.isArray(flow?.changeLog)?flow.changeLog:[];
    const last=logs.filter(Boolean).slice().sort((a,b)=>new Date(b?.actionDate||0)-new Date(a?.actionDate||0))[0]||{};
    const returns=logs.filter(x=>/معاد|اعاد|return|reject/i.test(`${ar(x?.status||x?.action||x?.result)} ${x?.action||''}`));
    const submissions=logs.filter(x=>/تقديم|اعادة تقديم|submit|resubmit/i.test(`${ar(x?.status||x?.action||x?.result)} ${x?.action||''}`));
    const approval=(arr)=>{const a=Array.isArray(arr)&&arr.length?arr[arr.length-1]:null;return {ok:a?ar(a?.status||a?.decision||a?.action)||'مسجل':'',date:a?.addedDate||a?.actionDate||''}};
    const consultant=approval(flow?.consultantClosureApproveReasons),owner=approval(flow?.ownerClosureApproveReasons),center=approval(flow?.ripcClosureApproveReasons);
    return {'وصف العمل':workDescriptionText(p,flow),'تاريخ الإغلاق الأولي':p?.initialClosureDate||initialClosureDateText(flow,`${ar(p?.permitStatus||p?.permitRequesStatus)} ${ar(flow?.closureRequestStatusJson||flow?.cancellationRequestStatusJson)}`),'تاريخ الإغلاق النهائي':p?.finalClosureDate||'','تاريخ بدء الإجراء الحالي':flow?.requestActionDate||'','اسم المعالج':last?.requestReviewer||last?.reviewerName||'','تاريخ آخر إجراء':last?.actionDate||'','قبول الاستشاري':consultant.ok,'تاريخ قبول الاستشاري':consultant.date,'قبول الجهة المالكة':owner.ok,'تاريخ قبول الجهة المالكة':owner.date,'قبول المركز':center.ok,'تاريخ قبول المركز':center.date,'عدد مرات الإعادة':returns.length,'عدد مرات تقديم الطلب':submissions.length||((flow?.addedDate||flow?.requestActionDate)?1:0),'آخر جهة أعادت الطلب':returns.length?ar(returns[returns.length-1]?.requestReviewer||returns[returns.length-1]?.actor||returns[returns.length-1]?.action):'','تاريخ آخر إعادة':returns.length?(returns[returns.length-1]?.actionDate||''):''};
  };
  const directDetails=(flow)=>{
    const p=flow?.permitDetailModel||{}, w=p.workPath||{}, e=p.excavationDetails||{}, routes=Array.isArray(p.tblPermitRoutesDtos)?p.tblPermitRoutesDtos:[],r0=routes[0]||{};
    const requestStatus=ar(flow?.closureRequestStatusJson||flow?.cancellationRequestStatusJson),licenseStatus=ar(p.permitStatus||p.permitRequesStatus);
    const processingDeadline=visibleProcessingDeadlineForFlow(flow)||processingDeadlineText(flow,requestStatus), warranty=warrantyFields(flow,licenseStatus),extra=historyExtras(flow);
    const L=numVal(r0.pathLength,w.pathLength,p.pathLength,w.length,p.length),W=numVal(r0.pathWidth,w.pathWidth,p.pathWidth,w.width,p.width),D=numVal(r0.pathDepth,w.pathDepth,p.pathDepth,w.depth,p.depth);
    const projectName=firstText(p?.project?.projectName,p?.projectName,p?.project?.name,p?.project?.nameAr,flow?.projectName,workDescriptionText(p,flow));
    const contractor=firstText(p?.contractor?.company_name_ar,p?.contractor?.name,p?.contractor?.nameAr);
    const district=(()=>{const parseN=x=>{if(typeof x==='string'&&/^\s*[\[{]/.test(x)){try{return JSON.parse(x);}catch{}}return x;};const legacyRoutes=Array.isArray(p.permitRoutes)?p.permitRoutes:[];const vals=[...routes.map(x=>parseN(x?.neighborhood)),parseN(w?.district),...legacyRoutes.map(x=>parseN(x?.district)),parseN(p?.district)];const items=vals.flat(2);return [...new Set(items.map(x=>x&&typeof x==='object'?firstText(x.nameAr,x.descAr,x.arabicName,x.name,x.value):ar(x)).map(x=>String(x||'').trim()).filter(Boolean))].join('، ')})();
    const d={
      'رقم الرخصة':String(p.requestId||''),'اسم المقاول':contractor,'رقم أمر الإغلاق':String(flow?.id||''),'مدة الرخصة':e.duration??w.duration??'','تاريخ إصدار الرخصة':p.permitActivationDate||p.permitRequestDate||'','تاريخ نهاية الرخصة':p.permitEndDate||'','حالة الرخصة':licenseStatus,'اسم الجهة المشرفة':ownerText(p,flow),'اسم الاستشاري':consultantText(p,flow),'اسم المشروع':projectName,'طول الرخصة':L??'','عرض المسار':W??'','عمق المسار':D??'','حجم الحفرية':[L,W,D].every(x=>x!==null)?L*W*D:'','نوع الحفر':ar(e.excavationTypes)||w.excavationTypeDescription||'','المختبر':firstText(p?.laboratory?.Laboratory_Name_Ar,p?.laboratory?.name,p?.laboratory?.company_name_ar),'اسم الشارع':streetText(routes.length?routes:p)||streetText(p)||firstText(w.streetsInPath),'الحي':district,'البلدية':ownerText(p,flow)||p.municipality?.nameAr||p.municipalityName||'','إحداثيات الموقع':coordinateText(routes.length?routes:p)||coordinateText(p),'الجهات الحاضرة':banSupervisorText(flow)||banSupervisorText(p)||(explicitNoBan(flow)||explicitNoBan(p)?'لايوجد':''),'نوع الخدمة الفرعية':ar(e.subserviceTypes),'نوع الخدمة':ar(p.assetType||e.excavationTypes),'تاريخ طلب الإغلاق':flow?.addedDate||'','حالة طلب الإغلاق':requestStatus,'انتهاء فترة المعالجة':processingDeadline,'تاريخ بداية فترة الضمان':warranty.start,'تاريخ نهاية فترة الضمان':warranty.end,'المتبقي على فترة الضمان':warranty.remaining,'وصف طريقة الحفر':ar(e.excavationMethods)||'','اسم القطاع':ownerText(p,flow),...extra,'مصدر انتهاء فترة المعالجة':processingDeadline?(visibleProcessingDeadlineForFlow(flow)?'قبول الطلب متاح خلال / الصفحة':'API'):'','_flowId':flow?.id??'','_permitId':flow?.permitId??p.id??'','_unBlockingRequests':p.unBlockingRequests??null,'_source':'direct-api-v0.24.36'};
    const required=['رقم الرخصة','اسم المقاول','رقم أمر الإغلاق','مدة الرخصة','تاريخ إصدار الرخصة','تاريخ نهاية الرخصة','حالة الرخصة','اسم الجهة المشرفة','اسم الاستشاري','اسم المشروع','طول الرخصة','عرض المسار','عمق المسار','حجم الحفرية','نوع الحفر','المختبر','اسم الشارع','الحي','البلدية','إحداثيات الموقع','الجهات الحاضرة','نوع الخدمة الفرعية','نوع الخدمة','تاريخ طلب الإغلاق','حالة طلب الإغلاق','وصف طريقة الحفر','اسم القطاع'];d._coverage={found:required.filter(k=>d[k]!==''&&d[k]!=null).length,required:required.length};return d;
  };
  // v0.24.9 - Targeted lookup requested by Rasid platform.
  // Routing rule approved for feature (4):
  // - License numbers shorter than 7 digits are padded with leading zeros to 7 digits
  //   for the actual center search, and are searched ONLY in legacy management requests.
  // - 7-digit license numbers starting with 2 are searched ONLY in developed management
  //   requests (both supervisory and owner contexts).
  // - Other 7-digit numbers are treated as legacy unless a future rule says otherwise.
  Object.defineProperty(window,'__RASID_TARGET_LICENSE_LOOKUP__',{configurable:true,enumerable:false,value:async function(options={}){
    const requestId=String(options?.requestId||'');
    const requested=[...new Set((Array.isArray(options?.licenseNumbers)?options.licenseNumbers:[]).map(x=>String(x||'').trim()).filter(Boolean))];
    if(!requestId||!requested.length){
      directEmit({type:'target-lookup-error',targetLookupRequestId:requestId,error:'لا توجد أرقام رخص صالحة للبحث.'});
      return false;
    }
    try{targetLookupControllers.get(requestId)?.abort();}catch{}
    const targetController=new AbortController();
    targetLookupControllers.set(requestId,targetController);
    const ensureTargetActive=()=>{if(targetController.signal.aborted)throw new DOMException('تم إلغاء طلب البحث من راصد.','AbortError');};
    const normalizeDigits=v=>String(v||'').replace(/\D/g,'');
    const searchNumbersOf=original=>{
      const digits=normalizeDigits(original);
      if(!digits)return [String(original||'').trim()].filter(Boolean);
      // Preserve the proven lookup order: original first, then the seven-digit
      // legacy representation when it differs (123 -> 123, then 0000123).
      if(digits.length<7)return [...new Set([digits,digits.padStart(7,'0')])];
      return [digits];
    };
    const routeOf=original=>{const digits=normalizeDigits(original);return (digits.length===7&&digits.startsWith('2'))?'developed':'legacy';};
    const lookupPlan=requested.map(original=>{const searchNumbers=searchNumbersOf(original);return {original,searchNumbers,searchNumber:searchNumbers[0]||String(original||'').trim(),matchedSearchNumber:'',route:routeOf(original),checked:new Set(),failed:new Set()};});
    const found=new Map();
    const emit=payload=>directEmit({...payload,targetLookupRequestId:requestId});
    const baseHeaders={'Accept':'application/json, text/plain, */*','Content-Type':'application/json'};
    // Feature 4 uses the two developed management contexts because each flow row
    // already carries permitDetailModel and the full detail endpoint. The V2 permit
    // list contexts add no required fields here and can stall on role re-auth.
    const wantedIds=[
      'v2-management-supervisory','v2-management-owner',
      // v0.27.61: developed licences that have NO management request (active, waiting
      // activation, expired…) exist only in «التراخيص». Search them there when they were
      // not found in «إدارة التراخيص», and read the full permit detail.
      'v2-permits-owner','v2-permits-coordinator',
      'v1-management','v1-permits'
    ];
    // v0.27.75: F1 fast mode — management lists only (إدارة التراخيص), direct token, filter by permitRequestNumber, no page scans, no page scraping.
    const mgmtOnly=/^F1CHK-/.test(requestId);
    const fastIds=['v2-management-supervisory','v2-management-owner','v1-management'];
    const sources=(mgmtOnly?fastIds:wantedIds).map(id=>unifiedSources.find(x=>x.id===id)).filter(Boolean);
    const applicableSources=t=>sources.filter(s=>s.version===t.route);
    // v0.24.25: do not declare a license complete merely because its processing
    // deadline was found. Feature (4) must return the actual license details too.
    const enrichmentFields=[
      'رقم الرخصة','اسم المقاول','رقم أمر الإغلاق','مدة الرخصة','تاريخ إصدار الرخصة','تاريخ نهاية الرخصة',
      'حالة الرخصة','اسم الجهة المشرفة','اسم الاستشاري','اسم المشروع','طول الرخصة','عرض المسار','عمق المسار',
      'حجم الحفرية','نوع الحفر','المختبر','اسم الشارع','الحي','البلدية','إحداثيات الموقع','الجهات الحاضرة',
      'نوع الخدمة الفرعية','نوع الخدمة','تاريخ طلب الإغلاق','حالة طلب الإغلاق','وصف طريقة الحفر','اسم القطاع'
    ];
    const valuePresent=(k,v)=>{
      const t=String(v??'').trim();if(!t)return false;
      if(k==='اسم الشارع' && (/^[\[{]/.test(t)||/streetName|streetWidth|streetType/i.test(t)))return false;
      return true;
    };
    const missingEnrichment=r=>{
      const d=r?.details||{};
      const missing=enrichmentFields.filter(k=>!valuePresent(k,d[k]));
      const status=String(r?.closureRequestStatus||d['حالة طلب الإغلاق']||'');
      const supervisor=/تحت\s*معالجة\s*الجهة\s*المشرفة/u.test(status);
      if(supervisor&&!String(r?.processingDeadline||d['انتهاء فترة المعالجة']||'').trim())missing.push('انتهاء فترة المعالجة');
      return [...new Set(missing)];
    };
    const needsEnrichment=t=>{const r=found.get(t.original);if(!r)return true;const d=r.details||{};const st=String(r.closureRequestStatus||d['حالة طلب الإغلاق']||'');const sup=/تحت\s*معالجة\s*الجهة\s*المشرفة/u.test(st);return sup&&!String(r.processingDeadline||d['انتهاء فترة المعالجة']||'').trim();};/* v0.27.72: fast mode — found record is final unless deadline pending */
    const legacySourceIds=['v1-management','v1-permits'];
    const legacyBothSettled=t=>t.route!=='legacy'||legacySourceIds.every(id=>t.checked.has(id)||t.failed.has(id));
    // Feature (4): every legacy license must actually pass through BOTH legacy sources.
    // Finding a complete-looking record in one source is not enough to skip the other one,
    // because management requests and permits complement each other with different fields.
    const needsSourcePass=(t,sourceId)=>needsEnrichment(t)||(t.route==='legacy'&&legacySourceIds.includes(sourceId)&&!t.checked.has(sourceId)&&!t.failed.has(sourceId));
    const allSatisfied=()=>lookupPlan.every(t=>!needsEnrichment(t)&&legacyBothSettled(t));
    // v0.24.51: Feature (4) only — once every requested license has been found,
    // stop the remaining lookup work immediately and return the current results.
    // Do not change tab/bridge/reconnect/source preparation behavior from v0.24.46.
    const allRequestedFound=()=>found.size>=requested.length;
    const primeCenterSource=async(s,reason='before-source')=>{
      ensureTargetActive();
      const runPrimeOnce=()=>{
      const primeId=`${requestId}:${s.id}:${Date.now()}:${Math.random().toString(36).slice(2)}`;
      return new Promise(resolve=>{
        let settled=false;
        const finish=value=>{if(settled)return;settled=true;clearTimeout(timer);window.removeEventListener('message',onMessage);resolve(value||{ok:false});};
        const onMessage=ev=>{if(ev.source!==window)return;const d=ev.data;if(!d||d.__rasidTargetPrimeResult!==true||d.primeId!==primeId)return;finish(d.result||{ok:false});};
        const timer=setTimeout(()=>finish({ok:false,error:'انتهت مهلة تجهيز صلاحية مسار المركز.'}),14000);
        window.addEventListener('message',onMessage);
        window.postMessage({__rasidTargetPrime:true,primeId,requestId,sourceId:s.id,reason},'*');
      });
      };
      if(!renewalSingleFlight)return await runPrimeOnce();
      return await renewalSingleFlight.run(`prime:${s.id}`,runPrimeOnce,{sourceId:s.id,reason,emit:e=>emit({...e,type:'target-lookup-progress'})});
    };
    const sameLicense=(a,b)=>{const x=normalizeDigits(a),y=normalizeDigits(b);if(!x||!y)return String(a||'').trim()===String(b||'').trim();return x===y||x.replace(/^0+/,'')===y.replace(/^0+/,'');};
    const payloadItems=payload=>Array.isArray(payload?.data)?payload.data:Array.isArray(payload?.content)?payload.content:[];
    // v0.24.46: old center list responses are not perfectly uniform. Some V1
    // flow/list builds expose the permit number under the nested permitDetailModel,
    // while others also expose it at the row root or under license/permit aliases.
    // Read every known license-number alias before deciding that a row is unrelated.
    const itemLicense=(item,s)=>{
      const p=s.kind==='flow'?(item?.permitDetailModel||{}):item;
      const vals=[
        p?.requestId,p?.permitRequestNumber,p?.licenseNumber,p?.permitNumber,p?.permitRequestId,
        item?.requestId,item?.permitRequestNumber,item?.licenseNumber,item?.permitNumber,item?.permitRequestId
      ];
      for(const v of vals){const t=String(v??'').trim();if(t)return t;}
      return '';
    };
    emit({type:'target-lookup-progress',phase:'started',total:requested.length,completed:0,found:0,message:'بدأ مساران متوازيان للميزة 4: مجموعة مستقلة للرخص القديمة ومجموعة مستقلة للرخص المطورة، مع التحقق من اكتمال البيانات وإعادة محاولة المتعثر.'});

    try{
      const runRouteGroup=async routeName=>{
      const routeSources=sources.filter(s=>s.version===routeName);
      emit({type:'target-lookup-progress',phase:'route-started',route:routeName,total:lookupPlan.filter(t=>t.route===routeName).length,found:0,message:`بدأ Worker مجموعة ${routeName==='legacy'?'الرخص القديمة':'الرخص المطورة'} بالتوازي.`});
      const runSource=async s=>{
        ensureTargetActive();
        const targets=lookupPlan.filter(t=>t.route===s.version&&needsSourcePass(t,s.id)&&!(s.version==='developed'&&s.section==='permits'&&found.has(t.original)));
        if(!targets.length)return;
        const sourceContext=authorizationContext(s.url);
        emit({type:'target-lookup-progress',phase:'source-preparing',source:sm(s),authorizationContext:sourceContext,message:`جاري تجهيز ${s.id} تلقائيًا…`});
        let auth='';
        const legacyRoleContext=sourceContext.replace(/:(flow|permit)$/,'');
        const isLegacyExactSource=s.id==='v1-management'||s.id==='v1-permits';
        // Feature (4) legacy routes must use the exact request context generated by
        // the exact center page. A generic api:v1/global token is NOT enough here,
        // because it can make the UI look prepared while the requested V1 route was
        // never opened and its real request template was never captured.
        const readAuth=()=>isLegacyExactSource
          ? (ephemeralAuthorizationByContext.get(sourceContext)||'')
          : (ephemeralAuthorizationByContext.get(sourceContext)||ephemeralAuthorizationByContext.get(legacyRoleContext)||(s.version==='legacy'?ephemeralAuthorizationByContext.get('api:v1'):ephemeralAuthorizationByContext.get('api:v2'))||ephemeralXAuthorization||'');
        const exactReady=()=>{
          const a=readAuth();
          const tpl=ephemeralRequestTemplateByContext.get(sourceContext)||null;
          return {ok:!!a&&(!isLegacyExactSource||!!tpl),auth:a,template:tpl};
        };
        let ready=exactReady();
        // v0.27.73: direct token — V2 sources read the Center access token straight from localStorage (no page priming); priming stays as fallback.
        if(!ready.ok&&!isLegacyExactSource){try{const tk=localStorage.getItem('logged-in-user-access-token');if(tk&&/^eyJ/.test(tk)){const a=/^Bearer /i.test(tk)?tk:'Bearer '+tk;ephemeralAuthorizationByContext.set(sourceContext,a);ready=exactReady();}}catch{}}
        // For legacy feature-4 sources, preparation succeeds only after BOTH the
        // exact X-Authorization and the observed request template exist. This fixes
        // the old v1-permits false-ready state where the page opened but no
        // /api/v1/permit/list request had actually been captured.
        for(let attempt=1;attempt<=5&&!ready.ok;attempt++){
          emit({type:'target-lookup-progress',phase:'source-preparing',source:sm(s),authorizationContext:sourceContext,message:`جاري تجهيز ${s.id} (${attempt}/5) والتأكد من طلب المسار الفعلي…`});
          try{await primeCenterSource(s,`target-prime-${attempt}`);}catch{}
          for(let wait=0;wait<8&&!ready.ok;wait++){
            await new Promise(r=>setTimeout(r,220));
            ready=exactReady();
          }
        }
        auth=ready.auth||'';
        if(!ready.ok){
          for(const t of targets)t.failed.add(s.id);
          emit({type:'target-lookup-progress',phase:'source-deferred',source:sm(s),authorizationContext:sourceContext,message:`تعذر التقاط الطلب الفعلي لـ ${s.id} بعد التهيئة؛ سيكمل الجامع المسار الآخر ولن يصنف الرخصة كمفقودة بسبب هذا المسار.`});
          return;
        }
        const headers={...baseHeaders,'X-Authorization':auth};
        const observed=ready.template||ephemeralRequestTemplateByContext.get(sourceContext)||null;
        let pageSize=100;
        const makeBody=(page,filterKey='',filterValue='')=>{
          let b={};
          const registered=s.operation?registeredBody(s.operation,null,{page,pageSize}):null;
          if(registered&&typeof registered==='object'){try{b=JSON.parse(JSON.stringify(registered));}catch{b={};}}
          if(observed?.body&&typeof observed.body==='object'){try{b={...b,...JSON.parse(JSON.stringify(observed.body))};}catch{}}
          b.page=page;b.pageSize=pageSize;if(s.sort)b.sort=s.sort;
          if(filterKey)b[filterKey]=filterValue;
          if(s.kind==='permit'){if(b.status===undefined&&s.status!==undefined)b.status=s.status;if(s.approved&&b.isApproved===undefined)b.isApproved=true;}
          if(s.kind==='emergency')b.permitType=1;
          return b;
        };
        const fetchPayload=async(page,filterKey='',filterValue='')=>{
          ensureTargetActive();
          const doFetch=()=>nativeFetch(s.url,{method:'POST',credentials:'include',cache:'no-store',headers,signal:targetController.signal,body:JSON.stringify(makeBody(page,filterKey,filterValue))});
          let r=await doFetch();
          if(r.status===400&&pageSize===100){pageSize=64;r=await doFetch();}
          if(r.status===401||r.status===403){
            emit({type:'target-lookup-progress',phase:'source-auth-refresh',source:sm(s),httpStatus:r.status,message:`يجري تجديد صلاحية ${s.id} تلقائيًا…`});
            const failedAuth=headers['X-Authorization'];
            const authStillFailed=()=>readAuth()===failedAuth;
            try{if(authStillFailed())ephemeralAuthorizationByContext.delete(sourceContext);}catch{}
            for(let attempt=1;attempt<=3&&(r.status===401||r.status===403);attempt++){
              try{await primeCenterSource(s,`target-auth-${attempt}`);}catch{}
              let refreshed=exactReady();
              for(let wait=0;wait<6&&!refreshed.ok;wait++){await new Promise(x=>setTimeout(x,220));refreshed=exactReady();}
              const fresh=refreshed.auth||readAuth();if(fresh&&(!isLegacyExactSource||refreshed.ok)){auth=fresh;headers['X-Authorization']=fresh;}
              await new Promise(x=>setTimeout(x,300*attempt));r=await doFetch();
            }
          }
          if(!r.ok)throw Object.assign(new Error(`${s.id}: HTTP ${r.status}`),{httpStatus:r.status});
          return await r.json();
        };
        const fetchDevelopedDetail=async(item)=>{
          if(!(s.version==='developed'&&s.kind==='flow'&&s.detail&&item?.id))return item;
          let last=item;
          for(let attempt=1;attempt<=3;attempt++){
            ensureTargetActive();
            try{
              const detailUrl=registeredPath(s.detailOperation||'feature3.management.v2.detail',`/gateway/prmt-be/V2/api/flow/${encodeURIComponent(item.id)}?role=${encodeURIComponent(s.role||'SUPERVISOR')}`,{flowId:item.id,role:s.role||'SUPERVISOR'});let rr=await nativeFetch(detailUrl,{credentials:'include',cache:'no-store',headers,signal:targetController.signal});
              if(rr.status===401||rr.status===403){try{await primeCenterSource(s,`detail-auth-${attempt}`);}catch{}const fresh=readAuth();if(fresh){auth=fresh;headers['X-Authorization']=fresh;rr=await nativeFetch(`/gateway/prmt-be/V2/api/flow/${item.id}?role=${encodeURIComponent(s.role||'SUPERVISOR')}`,{credentials:'include',cache:'no-store',headers,signal:targetController.signal});}}
              if(rr.ok){last=(await rr.json())?.data||last;const dd=directDetails(last);if(String(dd['انتهاء فترة المعالجة']||'').trim())break;break;}
            }catch{}
            if(attempt<3)await new Promise(r=>setTimeout(r,250*attempt));
          }
          return last;
        };
        const fetchDevelopedPermitFlow=async(item)=>{
          const synth=(data)=>({id:'',permitId:item?.id??data?.id??'',permitDetailModel:data||item||{},closureRequestStatusJson:null,cancellationRequestStatusJson:null,addedDate:'',_fromPermitList:true});
          if(!item?.id)return synth(item);
          const role=s.persona==='coordinator'?'COORDINATOR':'SUPERVISOR';
          for(let attempt=1;attempt<=3;attempt++){
            ensureTargetActive();
            try{
              const url=`/gateway/prmt-be/V2/api/permit/${encodeURIComponent(item.id)}?role=${role}`;
              let rr=await nativeFetch(url,{credentials:'include',cache:'no-store',headers:{...headers},signal:targetController.signal});
              if(rr.status===401||rr.status===403){try{await primeCenterSource(s,`permit-detail-auth-${attempt}`);}catch{}const fresh=readAuth();if(fresh){auth=fresh;headers['X-Authorization']=fresh;rr=await nativeFetch(url,{credentials:'include',cache:'no-store',headers:{...headers},signal:targetController.signal});}}
              if(rr.ok){const data=(await rr.json())?.data;if(data&&typeof data==='object')return synth({...item,...data});}
            }catch(e){if(e?.name==='AbortError')throw e;}
            if(attempt<3)await new Promise(r=>setTimeout(r,250*attempt));
          }
          return synth(item);
        };
        const processItems=async(items)=>{
          for(const item of items||[]){
            const n=itemLicense(item,s);if(!n)continue;
            const target=targets.find(t=>needsSourcePass(t,s.id)&&(t.searchNumbers||[t.searchNumber]).some(q=>sameLicense(n,q)));if(!target)continue;
            if(!target.matchedSearchNumber)target.matchedSearchNumber=n;
            const devPermit=s.version==='developed'&&s.kind==='permit';
            const flow=devPermit?await fetchDevelopedPermitFlow(item):await fetchDevelopedDetail(item);
            const p=(s.kind==='flow'||devPermit)?(flow?.permitDetailModel||item?.permitDetailModel||{}):item;
            const d=(s.kind==='permit'&&!devPermit)?permitListDetails(p,s):directDetails(flow);
            const prev=found.get(target.original)||{};const mergedDetails={...(prev.details||{})};for(const [k,v] of Object.entries(d||{})){if(v!==''&&v!=null)mergedDetails[k]=v;}
            // Always normalize street output before it leaves the collector.
            if(mergedDetails['اسم الشارع']){
              const cleaned=streetText({streetName:mergedDetails['اسم الشارع']});
              if(cleaned)mergedDetails['اسم الشارع']=cleaned;
              else if(/^[\[{]/.test(String(mergedDetails['اسم الشارع']).trim()))mergedDetails['اسم الشارع']='';
            }
            const traceNow=[];
            try{
              /* production: temporary raw API trace disabled */
              /* production: temporary raw API trace disabled */
            }catch{}
            const prevTrace=Array.isArray(prev.apiTrace)?prev.apiTrace:[];
            const traceSeen=new Set();
            const mergedTrace=[];
            for(const x of [...prevTrace,...traceNow]){
              if(!x)continue;
              const k=`${x.source||''}|${x.path||''}|${x.key||''}|${x.value||''}|${x.type||''}`;
              if(traceSeen.has(k))continue;
              traceSeen.add(k);mergedTrace.push(x);
            }
            const result={...prev,licenseNumber:target.original,searchedLicenseNumber:target.matchedSearchNumber||target.searchNumber,found:true,source:s.id,version:s.version,searchRoute:target.route,closureRequestStatus:String(d?.['حالة طلب الإغلاق']||prev.closureRequestStatus||''),processingDeadline:String(d?.['انتهاء فترة المعالجة']||prev.processingDeadline||''),attendingEntity:String(d?.['الجهات الحاضرة']||prev.attendingEntity||''),closureOrderNumber:String(d?.['رقم أمر الإغلاق']||prev.closureOrderNumber||''),details:{...mergedDetails,'مصدر الرخصة':s.version==='developed'?'مطورة':'قديمة'},apiTrace:mergedTrace};
            // v0.24.27: classification must wait for the processing deadline check.
            // A license is available for closure only when BOTH conditions are true:
            // 1) closure request status is under supervisory processing, and
            // 2) an actual processing deadline was extracted from the center.
            // If the status matches but the deadline is still missing, keep searching
            // the remaining exact sources for that field before final classification.
            // v0.27.74: deadline computed directly (Center rule verified: requestActionDate + 28 days = "قبول الطلب متاح خلال"); no page scraping, no retries.
            try{
              const stDirect=String(result.closureRequestStatus||'');
              if(/تحت\s*معالجة\s*الجهة\s*المشرفة/u.test(stDirect)&&!String(result.processingDeadline||result.details?.['انتهاء فترة المعالجة']||'').trim()){
                const st0=String(result.details?.['تاريخ بدء الإجراء الحالي']||flow?.requestActionDate||'').trim();const d0=new Date(st0);
                if(st0&&Number.isFinite(d0.getTime())){d0.setDate(d0.getDate()+28);const dl=formatDeadlineLocal(d0);result.processingDeadline=dl;result.details['انتهاء فترة المعالجة']=dl;result.details['مصدر انتهاء فترة المعالجة']='requestActionDate + 28 يوم';}
              }
            }catch{}
            const closureNorm=String(result.closureRequestStatus||'').replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g,'').replace(/\u00A0/g,' ').replace(/\s+/g,' ').trim();
            const supervisorProcessing=/تحت\s*معالجة\s*الجهة\s*المشرفة/u.test(closureNorm);
            const hasProcessingDeadline=Boolean(String(result.processingDeadline||result.details?.['انتهاء فترة المعالجة']||'').trim());
            result.deadlineLookupPending=supervisorProcessing&&!hasProcessingDeadline;
            result.classificationReady=!result.deadlineLookupPending;
            result.isAvailableForClosure=supervisorProcessing&&hasProcessingDeadline;
            result.centerBucket=result.isAvailableForClosure?'الرخص المتاحة للإغلاق':result.deadlineLookupPending?'قيد التحقق من تاريخ المعالجة':'رخص بدون معالجة';
            result.lifecycleStage=result.deadlineLookupPending?'ENRICHING':'READY_TO_CLASSIFY';
            result.missingFields=missingEnrichment(result);
            result.coverage={found:enrichmentFields.length-result.missingFields.filter(x=>x!=='انتهاء فترة المعالجة').length,required:enrichmentFields.length,missing:result.missingFields};
            found.set(target.original,result);
            emit({type:'target-lookup-result',row:result,completed:found.size,found:found.size,remaining:Math.max(0,requested.length-found.size),total:requested.length,message:`تم الوصول للرخصة ${target.original}${result.missingFields.length?` — يجري استكمال ${result.missingFields.length} حقل ناقص`:' — اكتملت بيانات الرخصة'}`});
          }
        };

        // Fast path: ask the center for the requested license directly before scanning pages.
        // If the backend ignores the filter we simply validate the returned license and fall back to paging.
        // Exact per-license probing is ideal for small ad-hoc requests, but it
        // multiplies aliases × licenses × sources for benchmark-sized batches.
        // For 20+ licenses, scan each source once with the route worker pool.
        // v0.27.64: big batches scan pages once (first source). For later sources, only the few
        // still-unresolved licenses are probed directly by exact filter instead of scanning
        // hundreds of pages (the owner list has ~1000 pages).
        const pendingDirect=targets.filter(t=>needsSourcePass(t,s.id)&&!found.has(t.original));
        // v0.27.67: always probe exact licences by filter first (fast, ~1 request each) instead of scanning hundreds of pages; page scan stays as fallback only for licences whose filter was not honored.
        let directTargets=requested.length<20?targets.filter(t=>needsSourcePass(t,s.id)):pendingDirect;
        let directCursor=0;
        const directWorker=async()=>{while(directCursor<directTargets.length&&!allSatisfied()){
          const t=directTargets[directCursor++];if(!needsSourcePass(t,s.id))continue;
          let matched=false;
          const candidates=t.searchNumbers||[t.searchNumber];
          // Try the exact number first, then the 7-digit padded form. For V1 routes
          // also try the field aliases used by different center builds. A rejected
          // filter (HTTP 400) is not a missing license; it only means this alias is
          // unsupported and the next alias/page-scan must still run.
          const observedKeys=observed?.body&&typeof observed.body==='object'?Object.keys(observed.body).filter(k=>/request|permit|license|search|keyword/i.test(k)):[];
          // v0.27.78 fix: the center's flow/list endpoint for v2-management-supervisory
          // (non-owner/supervisory licenses such as SEC/water/telecom, e.g. 2120986)
          // only honors the body field named "search" for a license-number match —
          // confirmed live via the center's own "تصفية" filter ({"search":"2120986"}
          // returns the exact flow row instantly). "search" was missing from allKeys,
          // so this fast path never found these licenses and fell through to a full
          // page-by-page scan, producing the ~180s lookupOne timeout and stalled
          // closure-decision modal. Try "search" first.
          const allKeys=[...new Set(['search',...observedKeys.filter(k=>k!=='requestId'),'permitRequestNumber'])];s._goodKey=s._goodKey||null;s._badKeys=s._badKeys||new Set();const filterKeys=s._goodKey?[s._goodKey]:allKeys.filter(k=>!s._badKeys.has(k));
          for(const candidate of candidates){
            for(const key of filterKeys){
              try{
                const payload=await fetchPayload(s.start||0,key,candidate);
                const items=payloadItems(payload);
                const exact=items.filter(x=>sameLicense(itemLicense(x,s),candidate));
                // v0.27.85 fix: a small (<20-item) response does NOT prove the filter
                // key actually worked — it is equally what an UNfiltered page looks
                // like for any source whose real total is naturally small (seen live:
                // the owner-managed developed source, with few owner licenses, always
                // returns a short page-0 regardless of filter key). The old code
                // treated that as "honoredEmpty" proof and both (a) cached that wrong
                // key as s._goodKey for every later probe on this source, and (b)
                // marked the license checked/not-found right here — skipping the
                // page-scan fallback entirely. That produced the mass false "غير
                // موجودة" result confirmed live for license 2318950, which really
                // exists under إدارة التراخيص. Only an ACTUAL match may now set
                // s._goodKey or finish the target; anything else always falls through
                // to the page-scan fallback below, which is the one reliable method.
                if(exact.length){t.matchedSearchNumber=candidate;if(!s._goodKey)s._goodKey=key;await processItems(exact);matched=true;break;}
              }catch(e){
                if(e?.httpStatus===401||e?.httpStatus===403){t.failed.add(s.id);break;}
                if(e?.httpStatus===400||e?.httpStatus===422)s._badKeys.add(key);
                // 400/422 means this filter key is not accepted by this endpoint.
                // Continue trying aliases, then fall back to a complete page scan.
              }
            }
            if(matched||t.failed.has(s.id))break;
          }
          if(matched)t.checked.add(s.id);
        }};
        // Feature 4 benchmark runs up to 100 targeted licenses. Use the same bounded
        // concurrency advertised by the Rasid upload UI instead of serializing the
        // work through only four workers. Requests remain scoped to exact targets.
        const runDirect=async(list)=>{directTargets=list;directCursor=0;await Promise.all(Array.from({length:Math.min(48,Math.max(1,directTargets.length))},directWorker))};
        await runDirect(directTargets);
        if(mgmtOnly)return;
        if(allSatisfied()){emit({type:'target-lookup-progress',phase:'all-found',found:found.size,total:requested.length,remaining:0,message:`تم العثور على ${found.size} من ${requested.length} واكتملت البيانات المطلوبة — أوقف الجامع بقية البحث.`});return;}

        // Fallback page scanning is only for a license that was not found at all.
        // If a direct exact match was already found, enrichment continues by exact
        // lookup in the next relevant source instead of wasting time scanning pages.
        const unresolvedTargets=targets.filter(t=>!t.checked.has(s.id)&&!t.failed.has(s.id)&&(!found.has(t.original)||t.route==='legacy'));
        if(!unresolvedTargets.length){for(const t of targets)t.checked.add(s.id);return;}
        let first;
        try{first=await fetchPayload(s.start||0);}catch(e){for(const t of targets.filter(x=>needsSourcePass(x,s.id)))t.failed.add(s.id);emit({type:'target-lookup-progress',phase:'source-error',source:sm(s),message:String(e?.message||e)});return;}
        await processItems(payloadItems(first));
        const firstItems=payloadItems(first);
        const total=Number(first?.totalCount??first?.totalElements??first?.total??0);
        // v0.24.46 critical V1 pagination fix: the old center can silently cap a
        // requested pageSize=100 to 64 while still returning HTTP 200. Previously
        // we calculated pages using 100, so only ~60% of the old list could be
        // scanned (e.g. 3745 rows => 38 pages instead of 59), producing false
        // "not found" results for licenses that visibly exist in the center.
        const reportedSize=Number(first?.pageSize??first?.size??first?.numberOfElements??0);
        const actualPageSize=Math.max(1,Number.isFinite(reportedSize)&&reportedSize>0?reportedSize:(firstItems.length>0?firstItems.length:pageSize));
        if(s.version==='legacy'&&actualPageSize<pageSize)pageSize=actualPageSize;
        // v0.27.63: the center's V2 flow/permit lists no longer return totalCount/totalPages
        // (they return totalCount:null and hasNext). Previously that meant pages=1, so only the
        // first 100 rows were scanned and almost every license was reported missing.
        // Unknown total => keep paging until hasNext===false or a short/empty page.
        const unknownTotal=!total&&(first?.hasNext===true||firstItems.length>=actualPageSize);
        let exhausted=false;
        const pages=unknownTotal?100000:Math.max(1,total?Math.ceil(total/actualPageSize):1);
        let nextIdx=1,finishedPages=1,scanned=firstItems.length;
        const pendingNow=()=>targets.filter(t=>needsSourcePass(t,s.id)&&!found.has(t.original));
        let scanCapped=false;
        const capReached=()=>{if(!unknownTotal||finishedPages<30)return false;const n=pendingNow().length;return n>0&&n<=80&&n<requested.length};
        const pageWorker=async()=>{while(nextIdx<pages&&!exhausted&&!scanCapped&&targets.some(needsEnrichment)&&!allSatisfied()){if(capReached()){scanCapped=true;break}ensureTargetActive();const idx=nextIdx++,pg=(s.start||0)+idx;try{const payload=await fetchPayload(pg);const items=payloadItems(payload);scanned+=items.length;if(unknownTotal&&(payload?.hasNext===false||items.length<actualPageSize))exhausted=true;await processItems(items);}catch(e){emit({type:'target-lookup-progress',phase:'page-error',source:sm(s),page:pg,message:String(e?.message||e)});}finishedPages++;if(finishedPages%2===0||finishedPages>=pages)emit({type:'target-lookup-progress',phase:'searching',route:routeName,source:sm(s),page:pg,pages,scanned,found:found.size,remaining:Math.max(0,requested.length-found.size),total:requested.length,message:`${routeName==='legacy'?'القديمة':'المطورة'} — ${s.id}: ${finishedPages}${unknownTotal?'':'/'+pages} صفحة — وجد ${found.size}/${requested.length}`});}};
        const routeWorkerBudget=40;
        const sourceWorkerBudget=6;
        await Promise.all(Array.from({length:Math.min(sourceWorkerBudget,Math.max(1,pages-1))},pageWorker));
        if(scanCapped){emit({type:'target-lookup-progress',phase:'scan-capped',source:sm(s),message:`${s.id}: تم إيقاف مسح الصفحات والبحث المباشر عن الرخص المتبقية (${pendingNow().length}).`});await runDirect(pendingNow())}
        for(const t of targets)t.checked.add(s.id);
        if(allSatisfied()){emit({type:'target-lookup-progress',phase:'all-found',found:found.size,total:requested.length,remaining:0,message:`تم العثور على ${found.size} من ${requested.length} واكتملت البيانات المطلوبة — أوقف الجامع بقية البحث.`});return;}
      };
      // v0.27.65: management sources (supervisory + owner) run in parallel, 6 page workers each; permits sources afterwards (only for licenses not found).
      await Promise.all(routeSources.filter(x=>x.section!=='permits').map(runSource));
      await Promise.all(routeSources.filter(x=>x.section==='permits').map(runSource));
      emit({type:'target-lookup-progress',phase:'route-complete',route:routeName,found:lookupPlan.filter(t=>t.route===routeName&&found.has(t.original)).length,total:lookupPlan.filter(t=>t.route===routeName).length,message:`اكتمل Worker مجموعة ${routeName==='legacy'?'الرخص القديمة':'الرخص المطورة'}، ويجري التحقق النهائي من الحقول.`});
      };
      await Promise.all([runRouteGroup('legacy'),runRouteGroup('developed')]);

      // v0.24.35: final deadline gate. The visible center countdown is authoritative.
      // v0.24.51: when Feature (4) already reached N/N, return immediately as requested.
      for(const [licenseNumber,r] of found.entries()){
        const closure=String(r?.closureRequestStatus||r?.details?.['حالة طلب الإغلاق']||'');
        if(!/تحت\s*معالجة\s*الجهة\s*المشرفة/u.test(closure)||String(r?.processingDeadline||r?.details?.['انتهاء فترة المعالجة']||'').trim())continue;
        let deadline='';
        for(let attempt=0;!mgmtOnly&&attempt<4&&!deadline;attempt++){
          const body=String(document?.body?.innerText||'');
          if(/قبول\s*الطلب\s*متاح(?:ة|ه)?\s*خلال/iu.test(body))deadline=parseDeadlineText(body);
          if(!deadline&&attempt<3)await new Promise(resolve=>setTimeout(resolve,220));
        }
        if(deadline){r.processingDeadline=deadline;r.details['انتهاء فترة المعالجة']=deadline;r.details['مصدر انتهاء فترة المعالجة']='قبول الطلب متاح خلال / الصفحة';}
        else{
          const start=String(r?.details?.['تاريخ بدء الإجراء الحالي']||'').trim();const d=new Date(start);
          if(start&&Number.isFinite(d.getTime())){d.setDate(d.getDate()+28);deadline=formatDeadlineLocal(d);r.processingDeadline=deadline;r.details['انتهاء فترة المعالجة']=deadline;r.details['مصدر انتهاء فترة المعالجة']='requestActionDate + 28 يوم (fallback)';}
        }
      }

      const rows=lookupPlan.map(t=>{
        const r=found.get(t.original);
        if(r){
          // Finalize the operational bucket only after every applicable source has had
          // its chance to provide the processing deadline. Never erase a deadline that
          // was already found from an earlier source.
          const closureNorm=String(r.closureRequestStatus||r.details?.['حالة طلب الإغلاق']||'').replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g,'').replace(/\u00A0/g,' ').replace(/\s+/g,' ').trim();
          const supervisorProcessing=/تحت\s*معالجة\s*الجهة\s*المشرفة/u.test(closureNorm);
          const deadline=String(r.processingDeadline||r.details?.['انتهاء فترة المعالجة']||'').trim();
          r.processingDeadline=deadline;
          if(deadline&&r.details&&!String(r.details['انتهاء فترة المعالجة']||'').trim())r.details['انتهاء فترة المعالجة']=deadline;
          r.deadlineLookupPending=false;
          r.deadlineLookupComplete=true;
          r.classificationReady=true;
          r.isAvailableForClosure=supervisorProcessing&&Boolean(deadline);
          const processed=/(?:معاد\s*من\s*(?:الجهة\s*المشرفة|المركز)|مقبول(?:ة)?(?:\s*تلقائيا|\s*تلقائياً)?)/u.test(closureNorm);r.centerBucket=processed?'الرخص المعالجة':r.isAvailableForClosure?'الرخص المتاحة للإغلاق':supervisorProcessing?'رخص بدون معالجة':'تحت الإجراء';
          r.lifecycleStage='COMPLETE';
          return r;
        }
        const applicable=applicableSources(t).map(s=>s.id);const checked=applicable.filter(id=>t.checked.has(id));const failed=applicable.filter(id=>t.failed.has(id));const verifiedMissing=checked.length===applicable.length&&failed.length===0;
        return {licenseNumber:t.original,searchedLicenseNumber:(t.searchNumbers||[t.searchNumber]).join(' → '),found:false,verificationIncomplete:!verifiedMissing,verifiedMissing,checkedSources:checked,failedSources:failed,source:'',version:'',searchRoute:t.route,closureRequestStatus:'',processingDeadline:'',attendingEntity:'',closureOrderNumber:'',isAvailableForClosure:false,centerBucket:verifiedMissing?'رخص غير موجودة':'تعذر التحقق',details:{}};
      });
      emit({type:'target-lookup-done',rows,total:requested.length,found:rows.filter(x=>x.found).length,missing:rows.filter(x=>x.verifiedMissing).length,unverified:rows.filter(x=>x.verificationIncomplete).length,completed:requested.length});
      targetLookupControllers.delete(requestId);return true;
    }catch(e){
      targetLookupControllers.delete(requestId);
      if(e?.name==='AbortError'){emit({type:'target-lookup-progress',phase:'cancelled',cancelled:true,message:'تم إلغاء طلب البحث من راصد.'});return false;}
      emit({type:'target-lookup-error',error:String(e?.message||e)});return false;
    }
  }});

  Object.defineProperty(window,'__RASID_DIRECT_COLLECT__',{configurable:true,enumerable:false,value:async function(){
    if(window.__RASID_DIRECT_RUNNING__)return false;
    if(!ephemeralXAuthorization){directEmit({type:'error',error:'ابدأ اكتشاف API وانتقل صفحة واحدة أولاً لتهيئة جلسة RIPC.'});return false;}
    window.__RASID_DIRECT_RUNNING__=true; directCollectorStop=false;
    const headers={'Accept':'application/json, text/plain, */*','Content-Type':'application/json','X-Authorization':ephemeralXAuthorization};
    const listUrl='/gateway/prmt-be/V2/api/flow/list?role=SUPERVISOR';
    try{
      const getPage=async page=>{const r=await nativeFetch(listUrl,{method:'POST',credentials:'include',cache:'no-store',headers,body:JSON.stringify({page,pageSize:100,sort:['addedDate,DESC']})});if(!r.ok)throw new Error(`List HTTP ${r.status}`);return await r.json();};
      const first=await getPage(0), total=Number(first?.totalCount||0), pages=Math.ceil(total/100), all=[...(first?.data||[])];
      directEmit({type:'progress',phase:'list',total,pages,completedPages:1});
      let nextPage=1,donePages=1;
      const listWorker=async()=>{while(!directCollectorStop){const page=nextPage++;if(page>=pages)return;const x=await getPage(page);all.push(...(x?.data||[]));donePages++;directEmit({type:'progress',phase:'list',total,pages,completedPages:donePages});}};
      await Promise.all(Array.from({length:Math.min(25,Math.max(0,pages-1))},listWorker));
      // The list contains multiple workflow requests for the same license.
      // It is sorted newest-first, so keep the first flow for each license.
      const uniqueByLicense=new Map();
      for(const f of all){const n=String(f?.permitDetailModel?.requestId||'');if(n&&!uniqueByLicense.has(n))uniqueByLicense.set(n,f);}
      const uniqueFlows=[...uniqueByLicense.values()];
      directEmit({type:'progress',phase:'plan',rawTotal:all.length,total:uniqueFlows.length,duplicates:all.length-uniqueFlows.length});
      const rows=uniqueFlows.map(f=>({licenseNumber:String(f?.permitDetailModel?.requestId||''),requestNumber:String(f?.id||''),flowId:f?.id,permitId:f?.permitId,requestType:ar(f?.requestTypeJson),licenseType:ar(f?.permitDetailModel?.permitType),requestDate:f?.addedDate||'',requestStatus:flowRequestStatus(f)})).filter(x=>x.licenseNumber);
      for(let i=0;i<rows.length;i+=100)directEmit({type:'rows',rows:rows.slice(i,i+100)});
      let cursor=0,completed=0,failed=0,detailBuffer=[];
      const flushDetails=()=>{if(detailBuffer.length)directEmit({type:'details',items:detailBuffer.splice(0,10)});};
      const detailWorker=async()=>{while(!directCollectorStop){const i=cursor++;if(i>=uniqueFlows.length)return;const f=uniqueFlows[i];try{const r=await nativeFetch(`/gateway/prmt-be/V2/api/flow/${f.id}?role=SUPERVISOR`,{credentials:'include',cache:'no-store',headers});if(!r.ok)throw new Error(`HTTP ${r.status}`);const payload=await r.json(),flow=payload?.data;detailBuffer.push({licenseNumber:String(flow?.permitDetailModel?.requestId||f?.permitDetailModel?.requestId||''),details:directDetails(flow)});if(detailBuffer.length>=10)flushDetails();completed++;}catch(e){failed++;}if((completed+failed)%5===0)directEmit({type:'progress',phase:'details',total:uniqueFlows.length,completed,failed,concurrency:10});}};
      await Promise.all(Array.from({length:10},detailWorker));
      flushDetails();
      directEmit({type:directCollectorStop?'stopped':'done',total:uniqueFlows.length,rawTotal:all.length,completed,failed});
    }catch(e){directEmit({type:'error',error:String(e?.message||e)});}finally{window.__RASID_DIRECT_RUNNING__=false;}
    return true;
  }});
  Object.defineProperty(window,'__RASID_DIRECT_STOP__',{configurable:true,enumerable:false,value:()=>{
    directCollectorStop=true;
    directStopRequestedAt=Date.now();
    try{directAbortController?.abort();}catch{}
    directEmit({
      type:'progress',
      phase:'stopping',
      stopRequested:true,
      stopRequestedAt:directStopRequestedAt,
      message:'تم طلب الإيقاف الآمن. أُلغيت الطلبات الجارية ولن تبدأ صفحات أو تفاصيل جديدة.'
    });
    return true;
  }});

  const autoPrimeSource=async(s,reason='direct-auto')=>{
    const runPrimeOnce=()=>{
    const primeId=`direct:${s.id}:${Date.now()}:${Math.random().toString(36).slice(2)}`;
    return new Promise(resolve=>{
      let settled=false;
      const finish=value=>{if(settled)return;settled=true;clearTimeout(timer);window.removeEventListener('message',onMessage);resolve(value||{ok:false});};
      const onMessage=ev=>{if(ev.source!==window)return;const d=ev.data;if(!d||d.__rasidTargetPrimeResult!==true||d.primeId!==primeId)return;finish(d.result||{ok:false});};
      const timer=setTimeout(()=>finish({ok:false,error:'تعذر تجهيز جلسة المسار تلقائيًا.'}),12000);
      window.addEventListener('message',onMessage);
      window.postMessage({__rasidTargetPrime:true,primeId,requestId:'direct-auto',sourceId:s.id,reason},'*');
    });
    };
    if(!renewalSingleFlight)return await runPrimeOnce();
    return await renewalSingleFlight.run(`prime:${s.id}`,runPrimeOnce,{sourceId:s.id,reason,emit:e=>directEmit(e)});
  };
  const apiRegistry=()=>window.__RASID_CENTER_API_REGISTRY__||{};
  const registeredPath=(operation,fallback,params={})=>{const d=apiRegistry()[operation];try{return typeof d?.path==='function'?d.path(params):(d?.path||fallback)}catch{return fallback}};
  const registeredBody=(operation,fallback,params={})=>{const d=apiRegistry()[operation];try{return typeof d?.body==='function'?d.body(params):(d?.body||fallback)}catch{return fallback}};
  const unifiedSources=[
    // Feature 3
    {id:'v2-management-supervisory',operation:'feature3.management.supervisor.list',version:'developed',section:'management',persona:'supervisory',url:registeredPath('feature3.management.supervisor.list','/gateway/prmt-be/V2/api/flow/list?role=PERMIT_CLOSURE_SUPERVISOR'),role:'PERMIT_CLOSURE_SUPERVISOR',kind:'flow',start:0,sort:['addedDate,DESC'],detail:true,detailOperation:'feature3.management.v2.detail',priorityStage:1},
    {id:'v2-management-owner',operation:'feature3.management.owner.list',version:'developed',section:'management',persona:'owner',url:registeredPath('feature3.management.owner.list','/gateway/prmt-be/V2/api/flow/list?role=SUPERVISOR'),role:'SUPERVISOR',kind:'flow',start:0,sort:['addedDate,DESC'],detail:true,detailOperation:'feature3.management.v2.detail',priorityStage:1},
    {id:'v1-management',operation:'feature3.management.legacy.list',version:'legacy',section:'management',persona:'default',url:registeredPath('feature3.management.legacy.list','/gateway/prmt-be/api/v1/flow/list'),kind:'flow',start:1,sort:['addedDate,DESC'],priorityStage:1},
    // Feature 5
    {id:'v2-permits-coordinator',operation:'feature5.permits.coordinator.list',version:'developed',section:'permits',persona:'coordinator',url:registeredPath('feature5.permits.coordinator.list','/gateway/prmt-be/V2/api/permit/list?role=COORDINATOR'),kind:'permit',start:0,sort:['permitStartDate,DESC'],approved:true,detailOperation:'feature5.permit.v2.detail',priorityStage:2},
    {id:'v2-permits-owner',operation:'feature5.permits.owner.list',version:'developed',section:'permits',persona:'owner',url:registeredPath('feature5.permits.owner.list','/gateway/prmt-be/V2/api/permit/list?role=SUPERVISOR'),kind:'permit',start:0,sort:['permitStartDate,DESC'],approved:true,detailOperation:'feature5.permit.v2.detail',priorityStage:2},
    {id:'v1-permits',operation:'feature5.permits.legacy.list',version:'legacy',section:'permits',persona:'default',url:registeredPath('feature5.permits.legacy.list','/gateway/prmt-be/api/v1/permit/list'),kind:'permit',start:1,sort:['excavationStartDate,DESC'],status:12,detailOperation:'feature5.permit.legacy.detail',priorityStage:2},
    // Feature 6
    {id:'emergency-unblocking',operation:'feature6.emergency.list',version:'developed',section:'emergency',persona:'default',url:registeredPath('feature6.emergency.list','/gateway/prmt-be/V2/api/unblocking/permit/list'),kind:'emergency',start:1,sort:['permitUnblockingStatusId,ASC'],bodyDefaults:registeredBody('feature6.emergency.list',{unBlockingId:null,projectName:null,ownerPartner:null,contractorProfileId:null,intersectionType:null,permitId:null,streetName:null,submissionStartDate:null,submissionEndDate:null,governorate:null,neighborhood:null,permitType:1,permitUnblockingStatusId:null},{page:1,pageSize:100}),detailOperation:'feature6.emergency.detail',priorityStage:2}
  ];
  const sm=s=>({id:s.id,version:s.version,section:s.section,persona:s.persona});
  const unifiedRow=(x,s)=>{const p=s.kind==='flow'?(x?.permitDetailModel||{}):(x?.permitDetailModel||x?.permit||x);return {licenseNumber:String(p?.requestId||p?.permitRequestNumber||x?.licenseNumber||x?.requestId||(s.kind==='emergency'?x?.permitRequestId:'')||''),requestNumber:String(s.kind==='flow'?(x?.id||''):(x?.id||p?.id||'')),flowId:s.kind==='flow'?x?.id:'',permitId:s.kind==='flow'?(x?.permitId||p?.id):((s.kind==='emergency'&&x?.permitId)?x.permitId:(p?.id||'')),requestType:s.kind==='flow'?ar(x?.requestTypeJson):ar(x?.requestTypeJson||x?.requestType),licenseType:ar(p?.permitType||x?.permitType||x?.licenseType),requestDate:s.kind==='flow'?(x?.addedDate||''):(x?.addedDate||p?.permitRequestDate||p?.excavationStartDate||''),requestStatus:s.kind==='flow'?flowRequestStatus(x):ar(x?.requestStatus||p?.permitStatus),source:sm(s),sources:[sm(s)],emergency:s.id==='emergency-unblocking'};};
  /* ---- v0.26.62: closure data that exists only in the permit DETAIL (not in the F5 list) ----
     data.initialClosureDate / finalClosureDate (permit level), and the closure request (رقم أمر الإغلاق,
     حالة الطلب, تاريخ الطلب, مرفقات) inside permitRequestManagementModels. */
  const closureExtraByItem=new WeakMap();
  const CLOSURE_STATUS_AR={RETURNED_BY_RIPC:'معاد من قبل المركز',RETURNED_BY_SUPERVISOR:'معاد من الجهة المشرفة',RETURNED_BY_CONSULTANT:'معاد من الاستشاري',APPROVED:'مقبول',AUTO_APPROVED:'مقبول تلقائياً',AUTOMATICALLY_APPROVED:'مقبول تلقائياً',APPROVED_AFTER_RETURN:'مقبول معاد',RE_APPROVED:'مقبول معاد'};
  const closureStatusText=j=>{const d=ar(j);if(d)return d;const c=String(j?.closureStatus||'');if(CLOSURE_STATUS_AR[c])return CLOSURE_STATUS_AR[c];if(/AUTO/i.test(c))return 'مقبول تلقائياً';if(/RETURN/i.test(c))return 'معاد';return ''};
  const dateOnly=v=>{const t=String(v||'').trim();const m=t.match(/^(\d{4})-(\d{2})-(\d{2})/);return m?`${m[1]}-${m[2]}-${m[3]}`:t};
  const closureAttachments=(m)=>{const out=[];for(const r of (Array.isArray(m?.closureReturnReasons)?m.closureReturnReasons:[])){const raw=String(r?.attachmentFileIds||'').trim();if(!raw)continue;for(const part of raw.split(/[,;|]\s*/)){const [code,name,kind]=part.split('=');if(code)out.push({code:code.trim(),name:(name||'').trim(),type:(kind||'').trim(),by:String(r?.userType||''),date:String(r?.addedDate||'')})}}return out};
  const closureExtraFromDetail=(d)=>{
    if(!d||typeof d!=='object')return null;
    const models=(Array.isArray(d.permitRequestManagementModels)?d.permitRequestManagementModels:[]).filter(m=>m&&m.closureRequestStatus!=null);
    models.sort((a,b)=>String(b.addedDate||'').localeCompare(String(a.addedDate||''))||Number(b.id||0)-Number(a.id||0));
    const m=models[0]||null;
    const out={};
    const ic=dateOnly(d.initialClosureDate||m?.initialClosureDate),fc=dateOnly(d.finalClosureDate||m?.finalClosureDate);
    if(ic)out['تاريخ الإغلاق الأولي']=ic;
    if(fc)out['تاريخ الإغلاق النهائي']=fc;
    if(m){
      if(m.id!=null)out['رقم أمر الإغلاق']=String(m.id);
      const st=closureStatusText(m.closureRequestStatusJson);if(st)out['حالة طلب الإغلاق']=st;
      const rd=dateOnly(m.addedDate);if(rd)out['تاريخ طلب الإغلاق']=rd;
      const act=m.requestActionDate;if(act)out['تاريخ بدء الإجراء الحالي']=String(act);
      const att=closureAttachments(m);if(att.length)out._closureAttachments=att;
    }
    return Object.keys(out).length?out:null;
  };
  const permitListDetails=(p,s)=>{
    const wp=p?.workPath||{}, ex=p?.excavationDetails||{};
    const permitStatus=ar(p?.permitStatus||p?.permitRequesStatus);
    const permitRequestStatus=ar(p?.closureRequestStatusJson||p?.closureStatus||p?.requestStatus);
    const permitProcessingDeadline=processingDeadlineText(p,permitRequestStatus);
    const permitInitialClosureDate=initialClosureDateText(p,`${permitStatus} ${permitRequestStatus}`);
    const L=numVal(wp.pathLength,p?.pathLength,wp.length,p?.length);
    const W=numVal(wp.pathWidth,p?.pathWidth,wp.width,p?.width);
    const D=numVal(wp.pathDepth,p?.pathDepth,wp.depth,p?.depth);
    const owner=ownerText(p,{});
    const d={
      'رقم الرخصة':String(p?.requestId||p?.permitRequestNumber||''),
      'اسم المقاول':firstText(p?.contractorName,p?.contractor?.name,p?.contractor?.company_name_ar),
      'مدة الرخصة':firstText(p?.duration,wp?.duration,ex?.duration),
      'تاريخ إصدار الرخصة':firstText(ex?.excavationStartDate,p?.permitActivationDate,p?.permitRequestDate,p?.excavationStartDate),
      'تاريخ نهاية الرخصة':firstText(ex?.excavationEndDate,p?.permitEndDate,p?.excavationEndDate),
      'حالة الرخصة':permitStatus,
      'اسم الجهة المشرفة':owner,
      'اسم الاستشاري':consultantText(p,null),
      'اسم المشروع':projectText(p,null),
      'طول الرخصة':L??'',
      'عرض المسار':W??'',
      'عمق المسار':D??'',
      'حجم الحفرية':[L,W,D].every(x=>x!==null)?L*W*D:'',
      'نوع الحفر':firstText(p?.excavationType?.excavationType,p?.excavationType?.excavationTypeEn,ar(ex?.excavationTypes)),
      'المختبر':firstText(p?.laboratory?.Laboratory_Name_Ar,p?.laboratory?.name,p?.laboratory?.company_name_ar),
      'اسم الشارع':streetText(p),
      'الحي':firstText(ar(wp?.district),ar(p?.district)),
      'البلدية':owner||firstText(p?.municipality?.nameAr,p?.municipalityName),
      'إحداثيات الموقع':coordinateText(p),
      'الجهات الحاضرة':banSupervisorText(p)||(explicitNoBan(p)?'لايوجد':''),
      'نوع الخدمة الفرعية':ar(p?.subserviceType||ex?.subserviceTypes),
      'نوع الخدمة':ar(ex?.excavationTypes)||firstText(p?.excavationType?.excavationType,p?.excavationType?.excavationTypeEn),
      'تاريخ الإغلاق الأولي':permitInitialClosureDate,
      'انتهاء فترة المعالجة':permitProcessingDeadline,
      'متاح للإغلاق خلال - تاريخ ووقت':permitProcessingDeadline,
      'تاريخ بداية فترة الضمان':warrantyFields(p,permitStatus).start,
      'تاريخ نهاية فترة الضمان':warrantyFields(p,permitStatus).end,
      'المتبقي على فترة الضمان':warrantyFields(p,permitStatus).remaining,
      'وصف طريقة الحفر':ar(ex?.excavationMethods),
      'اسم القطاع':owner,
      '_permitId':p?.id??'',
      '_source':s.id,
      '_sourceMeta':sm(s)
    };
    {const ex2=closureExtraByItem.get(p);if(ex2){for(const [k,v] of Object.entries(ex2)){if(v===''||v==null)continue;if(k==='_closureAttachments'){d['مرفقات طلب الإغلاق (JSON)']=JSON.stringify(v);continue}d[k]=v}
      if(d['تاريخ الإغلاق الأولي']&&/مغلق/u.test(String(d['حالة الرخصة']||''))){const w=warrantyFields({initialClosureDate:d['تاريخ الإغلاق الأولي'],warrantyStartDate:d['تاريخ الإغلاق الأولي']},String(d['حالة الرخصة']||'مغلق'));if(w.start&&!d['تاريخ بداية فترة الضمان'])d['تاريخ بداية فترة الضمان']=w.start;if(w.end)d['تاريخ نهاية فترة الضمان']=w.end;if(w.remaining)d['المتبقي على فترة الضمان']=w.remaining}}}
    if(s.version==='legacy' && d['إحداثيات الموقع']){
      d['_legacyCoordinateValidated']=/^2\d\.\d+,\s*4\d\.\d+$/u.test(d['إحداثيات الموقع']);
    }
    d['_streetKeywordValidated']=/(شارع|طريق)/u.test(d['اسم الشارع']||'');
    const keys=['رقم الرخصة','اسم المقاول','مدة الرخصة','تاريخ إصدار الرخصة','حالة الرخصة','اسم الجهة المشرفة','اسم الاستشاري','طول الرخصة','عرض المسار','اسم الشارع','إحداثيات الموقع'];
    d._coverage={found:keys.filter(k=>d[k]!==''&&d[k]!=null).length,required:keys.length};
    return d;
  };

  Object.defineProperty(window,'__RASID_DIRECT_COLLECT__',{configurable:true,enumerable:false,value:async function(resumeOptions={}){
    if(window.__RASID_DIRECT_RUNNING__)return false;
    window.__RASID_DIRECT_RUNNING__=true;
    directCollectorStop=false;
    directStopRequestedAt=0;
    directAbortController=new AbortController();
    directResumeOptions=resumeOptions&&typeof resumeOptions==='object'?resumeOptions:{};

    const ensureNotStopped=()=>{
      if(directCollectorStop){
        const e=new Error('SAFE_STOP_REQUESTED');
        e.name='AbortError';
        throw e;
      }
    };

    const collectorFetch=(url,opts={})=>{
      ensureNotStopped();
      return nativeFetch(url,{...opts,signal:directAbortController.signal});
    };

    directPlatformCollectorJobId=String(resumeOptions?.platformCollectorJobId||'');
    const stagedPlatformMode=!!(resumeOptions?.stagedPlatformMode&&directPlatformCollectorJobId);
    const baseHeaders={'Accept':'application/json, text/plain, */*','Content-Type':'application/json'};
    const initialConcurrency=Math.max(5,Number(resumeOptions?.initialConcurrency||20));
    const adaptiveMax=200,adaptiveMin=8;
    let listConcurrency=initialConcurrency,detailConcurrency=initialConcurrency;
    const stage1Numbers=new Set(),stage2Numbers=new Set(),phase3Tasks=[];
    let stage1ReadySent=false,stage2ReadySent=false;
    const stage1SourceIds=new Set(['v2-management-supervisory','v2-management-owner','v1-management']);
    const stage1Settled=new Set();
    const maybeEmitStage1Ready=(reason='complete')=>{
      if(!stagedPlatformMode||stage1ReadySent||stage1Settled.size<stage1SourceIds.size)return false;
      stage1ReadySent=true;
      directEmit({type:'collector-stage-ready',stage:1,stageName:'أولوية طلبات إدارة التراخيص',count:stage1Numbers.size,concurrency:listConcurrency,partial:unresolvedSources.some(x=>stage1SourceIds.has(String(x?.source?.id||''))),reason,message:'اكتملت المرحلة الأولى. الدفعة الأولى جاهزة الآن للتحليل في راصد، ويستمر جلب المرحلة الثانية بالخلفية.'});
      return true;
    };
    const isSupervisorProcessing=v=>{const t=String(v||'').replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g,'').replace(/\u00A0/g,' ').replace(/\s+/g,' ').trim();return /تحت\s*معالجة\s*الجهة\s*المشرفة/u.test(t)||/تحت\s*معالجة\s*الاستشاري/u.test(t)||/WAITING_(?:SUPERVISOR|CONSULTANT)_REVIEW/i.test(t);};
    const adaptiveAdjust=(current,stats)=>{const throttle=Number(stats?.throttle||0),failed=Number(stats?.failed||0),avg=Number(stats?.avgMs||0);if(throttle>0||failed>Math.max(1,Number(stats?.count||0)*0.08))return Math.max(adaptiveMin,Math.floor(current*.7));if((!failed)&&avg>0&&avg<1600)return Math.min(adaptiveMax,current+10);if((!failed)&&avg>0&&avg<3000)return Math.min(adaptiveMax,current+5);return current;};
    let grandRaw=Number(resumeOptions?.grandRaw||0),grandUnique=Number(resumeOptions?.grandUnique||0),grandCompleted=Number(resumeOptions?.grandCompleted||0),grandFailed=Number(resumeOptions?.grandFailed||0);
    const unresolvedSources=[];
    const resumeSourceId=String(resumeOptions?.sourceId||'');
    const autoHealBySource=(resumeOptions?.autoHealBySource&&typeof resumeOptions.autoHealBySource==='object')?resumeOptions.autoHealBySource:null;
    const autoHealMode=!!autoHealBySource;
    const autoHealSourceIds=autoHealMode?new Set(Object.keys(autoHealBySource)):null;
    const resumeCompletedPages=new Set((resumeOptions?.completedPages||[]).map(Number).filter(Number.isFinite));
    const resumeSourceIndex=resumeSourceId?unifiedSources.findIndex(x=>x.id===resumeSourceId):-1;
    const onlySourceIds=new Set((resumeOptions?.onlySourceIds||[]).map(String));
    const localLicenseIds=new Set((resumeOptions?.localLicenseIds||[]).map(String));
    const localDetailReadyIds=new Set((resumeOptions?.localDetailReadyIds||[]).map(String));
    const processingFilter=String(resumeOptions?.processingFilter||'').trim();
    const normalizedStatus=v=>ar(v).replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g,'').replace(/\u00A0/g,' ').replace(/\s+/g,' ').trim();
    const requestStatusPath=()=> 'closureRequestStatusJson|cancellationRequestStatusJson|extensionRequestStatusJson|suspensionRequestStatusJson';
    try{for(let si=0;si<unifiedSources.length;si++){
      ensureNotStopped();
      if(resumeSourceIndex>=0 && si<resumeSourceIndex)continue;
      const s=unifiedSources[si];
      if(s.id==='emergency-unblocking'&&!onlySourceIds.has(s.id))continue;
      if(onlySourceIds.size&&!onlySourceIds.has(s.id))continue;
      if(autoHealMode && !autoHealSourceIds.has(s.id))continue;
      const sourceContext=authorizationContext(s.url);
      const requiresRoleContext=sourceContext.startsWith('role:');
      const requiresExactV1Context=s.version==='legacy' && /api:v1:(permit|flow)/i.test(sourceContext);
      const legacyRoleContext=sourceContext.replace(/:(flow|permit)$/,'');
      const coordinatorPermitFallback=()=>s.id==='v2-permits-coordinator'
        ? (ephemeralAuthorizationByContext.get('role:COORDINATOR')||'')
        : '';
      const readSourceAuthorization=()=>requiresRoleContext
        ? (ephemeralAuthorizationByContext.get(sourceContext)||coordinatorPermitFallback())
        : requiresExactV1Context
          ? (ephemeralAuthorizationByContext.get(sourceContext)||'')
          : (ephemeralAuthorizationByContext.get(sourceContext)||ephemeralAuthorizationByContext.get(s.version==='legacy'?'api:v1':'api:v2')||ephemeralXAuthorization);
      let sourceAuthorization=readSourceAuthorization();
      const verifiedFeature5BrowserSession=()=>{
        if(!resumeOptions?.feature5SkipGoogleExisting||typeof window.__RASID_FEATURE5_API_CONTEXT__!=='function')return false;
        try{
          const ctx=window.__RASID_FEATURE5_API_CONTEXT__(s.id)||{};
          return Boolean(ctx.ready&&ctx.contractVerified&&String(ctx.sourceId||'')===String(s.id));
        }catch{return false;}
      };

      if(!sourceAuthorization&&!verifiedFeature5BrowserSession()){
        directEmit({type:'progress',phase:'source-auto-prime',source:sm(s),authorizationContext:sourceContext,message:`جاري تجهيز ${s.id} تلقائيًا من جلسة المركز…`});
        for(let primeAttempt=1;primeAttempt<=6 && !sourceAuthorization;primeAttempt++){
          try{await autoPrimeSource(s,`direct-before-source-${primeAttempt}`);}catch{}
          await new Promise(resolve=>setTimeout(resolve,500*primeAttempt));
          sourceAuthorization=readSourceAuthorization();
        }
      }

      if(!sourceAuthorization&&!verifiedFeature5BrowserSession()){
        const issue={
          source:sm(s),
          phase:'source-auth-required',
          authorizationContext:sourceContext,
          error:s.id==='v1-permits'
            ? 'تعذر تجهيز جلسة النسخة القديمة تلقائيًا من جلسة المركز الحالية.'
            : `تعذر تجهيز صلاحية ${sourceContext} تلقائيًا من جلسة المركز الحالية.`
        };
        unresolvedSources.push(issue);
        directEmit({
          type:'progress',
          phase:'source-auth-required',
          source:sm(s),
          sourceIndex:si+1,
          sourceCount:unifiedSources.length,
          authorizationContext:sourceContext,
          error:issue.error
        });
        if(stage1SourceIds.has(s.id)){stage1Settled.add(s.id);maybeEmitStage1Ready('auth-unavailable');}
        continue;
      }

      // A verified exact Feature 5 request can use the authenticated browser
      // session without exposing an authorization header. Keep TLS/cookies and
      // omit only the empty header; no token is persisted or surfaced.
      const sourceHeaders={...baseHeaders,...(sourceAuthorization?{'X-Authorization':sourceAuthorization}:{})};
      const requestStats={throttle:0,failed:0,count:0,totalMs:0};
      const refreshAuthorizationIfChanged=async()=>{
        for(let i=0;i<6;i++){
          ensureNotStopped();
          await new Promise(resolve=>setTimeout(resolve,500));
          ensureNotStopped();
          const latest=readSourceAuthorization();
          if(latest && latest!==sourceAuthorization){
            sourceAuthorization=latest;
            sourceHeaders['X-Authorization']=latest;
            return true;
          }
        }
        return false;
      };
      // Recovery must retain the page size that produced its persisted page
      // indexes. A fresh registered run negotiates one immutable size below.
      let size=Math.max(1,Number(resumeOptions?.pageSize||((resumeOptions?.feature5SkipGoogleExisting||resumeOptions?.verifiedEmergencyPrime)?8:100)));
      const observedTemplateRaw=ephemeralRequestTemplateByContext.get(sourceContext)||null;
      // A captured request is useful only when it is for this worker's own
      // endpoint.  In particular, a request observed while priming Owner must
      // never redirect Coordinator, Legacy, or Emergency to that endpoint.
      const sameSourceUrl=(candidate,expected)=>{
        try{
          const a=new URL(String(candidate||''),location.origin),b=new URL(String(expected||''),location.origin);
          return a.pathname===b.pathname&&a.search===b.search;
        }catch{return false;}
      };
      const observedTemplate=sameSourceUrl(observedTemplateRaw?.url,s.url)?observedTemplateRaw:null;
      const sourceUrl=s.url;
      const body=page=>{
        let b={};
        if(observedTemplate?.body && typeof observedTemplate.body==='object'){
          try{b=JSON.parse(JSON.stringify(observedTemplate.body));}catch{b={};}
        }
        if(s.bodyDefaults)b={...s.bodyDefaults,...b};

        // Preserve the platform's actual filters/body shape for V1.
        // Only paging/sorting is controlled by the collector.
        b.page=page;
        b.pageSize=size;
        if(s.sort)b.sort=s.sort;

        // Defaults are used only if the observed request did not already specify them.
        // Never send permit IDs to the V2 flow-details endpoint. fatalAuthError is handled by source-level auth recovery.
          if(s.kind==='permit'){
          if(b.status===undefined && s.status!==undefined)b.status=s.status;
          if(s.approved && b.isApproved===undefined)b.isApproved=true;
        }
        if(s.kind==='emergency'){
          // The center's API contract uses the numeric permit type, not the
          // Arabic UI label.  Preserve the rest of the observed body shape.
          b.permitType=1;
          if(b.permitUnblockingStatusId===undefined)b.permitUnblockingStatusId=null;
        }
        return b;
      };
      const useRegisteredSourceList=Boolean(
        ((resumeOptions?.registeredListExecution&&['v2-permits-owner','v2-permits-coordinator','v1-permits','emergency-unblocking'].includes(s.id))||
          (resumeOptions?.feature5SkipGoogleExisting&&['v2-permits-owner','v2-permits-coordinator','v1-permits'].includes(s.id))||
          (resumeOptions?.verifiedEmergencyPrime&&s.id==='emergency-unblocking')) &&
        typeof window.__RASID_CENTER_API_EXECUTE__==='function'
      );
      const executor=window.RasidBoundedPageExecutor;
      if(useRegisteredSourceList&&!executor)throw new Error('BOUNDED_PAGE_EXECUTOR_UNAVAILABLE');
      const registeredRateLimiter=useRegisteredSourceList?executor.createRateLimiter({
        maxPerSecond:Math.min(200,Math.max(4,Number(resumeOptions?.maxRequestsPerSecond||20))),
        initialPerSecond:Math.min(200,Math.max(4,Number(resumeOptions?.initialRequestsPerSecond||resumeOptions?.maxRequestsPerSecond||20))),
        minPerSecond:4
      }):null;
      let pageSizeLocked=Boolean(resumeOptions?.recoveryResume&&Number(resumeOptions?.pageSize));
      let authoritativeTargetForValidation=Math.max(0,Number(resumeOptions?.authoritativeTarget||0));
      let registeredInFlight=0;
      const reprimeRegisteredSource=async(status,page)=>{
        // The registered executor uses the browser-session context held by the
        // exact permit route.  Re-prime that route and verify the learned
        // contract became ready before retrying the same page; a blind retry
        // after 401 merely burns the retry budget and marks a recoverable page
        // partial.
        const before=typeof window.__RASID_FEATURE5_API_CONTEXT__==='function'
          ? Number(window.__RASID_FEATURE5_API_CONTEXT__(s.id)?.lastSeenAt||0):0;
        let prime={ok:false};
        try{prime=await autoPrimeSource(s,`registered-http-${status}-page-${page}`);}catch{}
        for(let wait=0;wait<8;wait++){
          ensureNotStopped();
          const ctx=typeof window.__RASID_FEATURE5_API_CONTEXT__==='function'
            ?window.__RASID_FEATURE5_API_CONTEXT__(s.id)||{}:{};
          if(prime?.ok&&ctx.ready&&ctx.contractVerified&&String(ctx.sourceId||'')===String(s.id)&&Number(ctx.lastSeenAt||0)>=before)return true;
          await new Promise(resolve=>setTimeout(resolve,250));
        }
        directEmit({type:'progress',phase:'source-auth-blocked',source:sm(s),failedPage:page,httpStatus:Number(status||401),authorizationContext:sourceContext,message:`تعذر تجديد جلسة ${s.id} للصفحة ${page}; حُفظت نقطة الاستئناف ولن يبدأ الجامع صفحة جديدة قبل استعادة الجلسة.`});
        return false;
      };
      const registeredTimeoutMs=s.kind==='emergency'?45000:25000;
      const fetchRegisteredSourcePage=async page=>{
        registeredInFlight++;
        window.__RASID_DIRECT_IN_FLIGHT__=registeredInFlight;
        directEmit({type:'source-request-heartbeat',phase:'source-list',source:sm(s),page:Number(page),requestState:'started',inFlight:registeredInFlight,activeQueue:true});
        const started=performance.now();
        try{
          const result=await window.__RASID_CENTER_API_EXECUTE__(s.operation,{...body(page),__rasidControl:{signal:directAbortController.signal,timeoutMs:registeredTimeoutMs}});
          const durationMs=performance.now()-started;
          requestStats.count++;
          requestStats.totalMs+=durationMs;
          const status=Number(result?.httpStatus||0);
          if(status===429)requestStats.throttle++;
          if(!result?.ok&&status!==401&&status!==403&&status!==429)requestStats.failed++;
          return {...result,__rasidDurationMs:durationMs};
        }finally{
          registeredInFlight=Math.max(0,registeredInFlight-1);
          window.__RASID_DIRECT_IN_FLIGHT__=registeredInFlight;
          directEmit({type:'source-request-heartbeat',phase:'source-list',source:sm(s),page:Number(page),requestState:'settled',inFlight:registeredInFlight,activeQueue:window.__RASID_DIRECT_RUNNING__===true});
        }
      };
      const fetchTimed=async(page,attempt)=>{const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),25000),t0=performance.now();try{const r=await collectorFetch(sourceUrl,{method:'POST',credentials:'include',cache:'no-store',headers:sourceHeaders,signal:controller.signal,body:JSON.stringify(body(page))});requestStats.count++;requestStats.totalMs+=performance.now()-t0;if(r.status===429)requestStats.throttle++;if(!r.ok&&r.status!==400&&r.status!==401&&r.status!==403&&r.status!==429)requestStats.failed++;return r;}catch(e){requestStats.count++;requestStats.failed++;requestStats.totalMs+=performance.now()-t0;throw e;}finally{clearTimeout(timer);}};
      const responseRows=x=>Array.isArray(x?.data)?x.data:Array.isArray(x?.content)?x.content:Array.isArray(x?.items)?x.items:Array.isArray(x?.results)?x.results:[];
      const responseTotal=x=>Number(x?.totalCount??x?.totalElements??x?.total??x?.count??0);
      const expectedRowsForPage=(page,target=authoritativeTargetForValidation)=>{
        const total=Math.max(0,Number(target||0));if(!total)return null;
        return Math.min(size,Math.max(0,total-Math.max(0,Number(page)-Number(s.start))*size));
      };
      const validateRegisteredPage=(page,result)=>{
        if(!result?.ok)return result;
        const payload=result?.payload;
        const target=authoritativeTargetForValidation||responseTotal(payload);
        const returned=responseRows(payload).length;
        executor.validatePageShape({page,pageBase:s.start,pageSize:size,target,returnedRows:returned});
        return result;
      };
      const get=async page=>{
        if(useRegisteredSourceList){
          const direct=await executor.withRetry(async()=>validateRegisteredPage(page,await fetchRegisteredSourcePage(page)),{
            maxAttempts:4,
            baseDelayMs:500,
            shouldStop:()=>directCollectorStop,
            beforeAttempt:()=>registeredRateLimiter.acquire(),
            onSuccess:()=>registeredRateLimiter.reward(),
            reauth:async failure=>{
              const status=Number(failure?.httpStatus||401);
              return reprimeRegisteredSource(status,page);
            },
            onRetry:({attempt,delayMs,failure})=>{
              const rateLimit=registeredRateLimiter.penalize(failure);
              directEmit({
                type:'progress',phase:'source-page-retry',source:sm(s),failedPage:page,
                attempt,maxAttempts:4,retryDelayMs:delayMs,errorClass:failure.kind,
                httpStatus:failure.status,concurrency:listConcurrency,requestsPerSecond:rateLimit,
                message:`إعادة الصفحة ${page} فقط بعد خطأ عابر (${failure.kind}) وخفض المعدل إلى ${rateLimit}/ث.`
              });
            }
          });
          return direct.payload;
        }
        let last;for(let attempt=1;attempt<=6;attempt++){try{let r=await fetchTimed(page,attempt);if(r.status===400&&size===100&&!pageSizeLocked){size=64;r=await fetchTimed(page,attempt);}if(r.status===401||r.status===403){
          const failedStatus=r.status;
          // Fully automatic recovery: force the center UI to emit a fresh authorized
          // request for the exact source context, then retry without asking the user
          // to run discovery or open a specific route.
          try{if(readSourceAuthorization()===sourceHeaders['X-Authorization'])ephemeralAuthorizationByContext.delete(sourceContext);}catch{}
          directEmit({type:'progress',phase:'source-auto-reauth',source:sm(s),authorizationContext:sourceContext,httpStatus:failedStatus,message:`انتهت صلاحية ${s.id}. يجددها راصد تلقائيًا…`});
          try{await autoPrimeSource(s,`http-${failedStatus}-page-${page}-attempt-${attempt}`);}catch{}
          await new Promise(resolve=>setTimeout(resolve,700*attempt));
          const latest=readSourceAuthorization();
          if(latest){
            sourceAuthorization=latest;
            sourceHeaders['X-Authorization']=latest;
            r=await fetchTimed(page,attempt);
            if(r.ok)return r.json();
          }
          const refreshed=await refreshAuthorizationIfChanged();
          if(refreshed){r=await fetchTimed(page,attempt);if(r.ok)return r.json();}
          if(attempt<6)continue;
          const err=new Error(`${s.id}: HTTP ${failedStatus}`);
          err.authExpired=true;err.httpStatus=failedStatus;err.page=page;throw err;
        }if(!r.ok){if([429,500,502,503,504].includes(r.status)){last=new Error(`HTTP ${r.status}`);await new Promise(resolve=>setTimeout(resolve,attempt*1000));continue;}throw new Error(`${s.id}: HTTP ${r.status}`);}return r.json();}catch(e){
        last=e;
        if(directCollectorStop || e?.name==='AbortError')throw e;
        if(e?.authExpired)throw e;
        const msg=String(e?.message||e||'');
        const networkFailure=/Failed to fetch|NetworkError|Load failed|ERR_CONNECTION|ERR_NETWORK|fetch failed/i.test(msg);
        if(networkFailure){
          const previousConcurrency=listConcurrency;
          listConcurrency=Math.max(adaptiveMin,Math.floor(listConcurrency*.7));
          directEmit({type:'progress',phase:'source-network-retry',source:sm(s),authorizationContext:sourceContext,failedPage:page,attempt,maxAttempts:6,concurrency:listConcurrency,previousConcurrency,message:`تعذر اتصال مؤقت في ${s.id} صفحة ${page}. يعيد جامع راصد نفس الصفحة فقط ويخفض الضغط تلقائيًا (${previousConcurrency} ← ${listConcurrency}).`});
          if(attempt===2||attempt===4){
            try{await autoPrimeSource(s,`network-page-${page}-attempt-${attempt}`);}catch{}
            const latest=readSourceAuthorization();
            if(latest){sourceAuthorization=latest;sourceHeaders['X-Authorization']=latest;}
          }
          if(attempt<6){
            const waitMs=[0,300,600,1200,2000,3000][attempt]||3000;
            await new Promise(resolve=>setTimeout(resolve,waitMs));
            ensureNotStopped();
            continue;
          }
        }
        if(attempt<6){
          await new Promise(resolve=>setTimeout(resolve,Math.min(3000,attempt*750)));
          ensureNotStopped();
        }
      }}const err=new Error(`${s.id} page ${page}: ${String(last?.message||last)}`);err.networkFailure=/Failed to fetch|NetworkError|Load failed|ERR_CONNECTION|ERR_NETWORK|fetch failed/i.test(String(last?.message||last||''));err.page=page;throw err;};
      if(useRegisteredSourceList&&!resumeOptions?.recoveryResume&&!Number(resumeOptions?.pageSize)){
        let selected=0;
        const probes=[];
        // Two bounded samples are required. Feature 5 uses its explicitly
        // approved descending sizes; other registered modes retain their
        // existing negotiation policy and are outside this change.
        const pageSizeCandidates=s.kind==='emergency'?[50,20,8]:(resumeOptions?.feature5SkipGoogleExisting?[100,50,20,8]:[200,100,50,20,8]);
        for(const candidate of pageSizeCandidates){
          size=candidate;
          const samples=[];
          for(let sample=0;sample<2;sample++){
            try{
              await registeredRateLimiter.acquire();
              const result=await fetchRegisteredSourcePage(s.start);
              const rows=responseRows(result?.payload);
              const target=responseTotal(result?.payload);
              let expected=null,shapeOk=false;
              try{const shape=executor.validatePageShape({page:s.start,pageBase:s.start,pageSize:candidate,target,returnedRows:rows.length});expected=shape.expectedRows;shapeOk=expected!==null;}catch{}
              const stable=Boolean(result?.ok)&&Number(result?.httpStatus||0)===200&&shapeOk;
              samples.push({ok:stable,httpStatus:Number(result?.httpStatus||0),target,returned:rows.length,expectedRows:expected,durationMs:Math.round(Number(result.__rasidDurationMs||0))});
              if(!stable)break;
            }catch(error){samples.push({ok:false,httpStatus:Number(error?.httpStatus||0),errorClass:executor.classify(error).kind});break;}
          }
          const stable=samples.length===2&&samples.every(x=>x.ok)&&new Set(samples.map(x=>x.target)).size===1;
          probes.push({pageSize:candidate,stable,samples});
          if(stable){selected=candidate;break;}
        }
        if(!selected)throw Object.assign(new Error(`${s.id}: PAGE_SIZE_NEGOTIATION_FAILED`),{code:'PAGE_SIZE_NEGOTIATION_FAILED',probes});
        size=selected;
        directEmit({type:'progress',phase:'source-page-size-selected',source:sm(s),pageSize:size,probes,requestsPerSecond:registeredRateLimiter.snapshot().limit,message:`اختار جامع راصد pageSize=${size} بعد اختبار حي ثابت.`});
      }
      const savePermitPage=async data=>{if(!['permit','emergency'].includes(s.kind)||!data?.length)return;const pairs=data.map(p=>{const row=unifiedRow(p,s),d=permitListDetails(p?.permitDetailModel||p?.permit||p,s);if(s.kind==='emergency'){d['مصدر الرخصة']='رخصة طارئة';d._source='emergency-unblocking'}return {row,licenseNumber:String(row.licenseNumber||''),permitId:String(row.permitId||d._permitId||'').trim(),details:d};}).filter(x=>x.licenseNumber);const rows=pairs.map(x=>x.row);if(rows.length)directEmit({type:'rows',section:`${s.version}:${s.section}:${s.persona}`,rows});const items=pairs.map(({licenseNumber,details})=>({licenseNumber,details}));if(items.length)directEmit({type:'details',items});grandCompleted+=items.length;
        // Legacy list rows omit location fields. Enrich only that source with
        // the registered detail operation, using the already-observed session
        // context. A detail failure never invalidates the authoritative list.
        if(s.id!=='v1-permits'||typeof window.__RASID_FEATURE5_FETCH_DETAILS__!=='function')return;
        const missing=pairs.filter(x=>!String(x.details?.['إحداثيات الموقع']||'').trim()&&x.permitId);
        if(!missing.length)return;
        try{const fetched=await window.__RASID_FEATURE5_FETCH_DETAILS__(s.id,missing.map(x=>x.permitId));const enriched=missing.map(x=>{const patch=fetched?.items?.[x.permitId];return patch?.ok?{licenseNumber:x.licenseNumber,details:{...x.details,...(patch.patch||{})}}:null;}).filter(Boolean);if(enriched.length)directEmit({type:'details',items:enriched});}
        catch(error){directEmit({type:'progress',phase:'legacy-detail-enrichment-warning',source:sm(s),message:`تعذر إثراء تفاصيل بعض رخص النسخة القديمة دون تعطيل جلب القائمة: ${String(error?.message||error)}`});}
      };
      let sourceAuthFailure=null;
      // The Full Collector cards must reflect rows actually received, not a
      // projected page count.  Keep a per-source unique set for live telemetry.
      const listedLicenseIds=new Set((resumeOptions?.processedUniqueIds||[]).map(x=>String(x).split('~')[0]).filter(Boolean)),listedNewLicenseIds=new Set();
      // 0.26.77: emergency list rows are unblocking REQUESTS (several per licence); progress is counted per source row (licence~rowId) so processed can reach the Center totalCount.
      const emergencyRowKeys=new Set(s.kind==='emergency'?(resumeOptions?.processedUniqueIds||[]).map(String).filter(x=>x.includes('~')):[]);
      const progressIds=rows=>(Array.isArray(rows)?rows:[]).map(item=>{const u=unifiedRow(item,s),id=String(u.licenseNumber||'').trim();if(s.kind!=='emergency'||!id)return id;const rk=String(u.requestNumber||'').trim();if(!rk)return id;const key=`${id}~${rk}`;emergencyRowKeys.add(key);return key;});
      const progressCount=()=>s.kind==='emergency'?emergencyRowKeys.size:listedLicenseIds.size;
      const pageAudits=new Map(),duplicateLicenseIds=new Set();
      let rawRecordsAccepted=0,blankLicenseRecords=0,duplicateLicenseRecords=0;
      const auditAcceptedPage=(page,data,phase='fetch')=>{
        const rows=Array.isArray(data)?data:[],seenOnPage=new Set(),duplicates=[],blanks=[];
        for(let index=0;index<rows.length;index++){
          const id=String(unifiedRow(rows[index],s).licenseNumber||'').trim();
          if(!id){blanks.push(index);continue;}
          if(seenOnPage.has(id)||listedLicenseIds.has(id)){duplicates.push(id);duplicateLicenseIds.add(id);}
          seenOnPage.add(id);
        }
        if(phase==='fetch'){
          rawRecordsAccepted+=rows.length;blankLicenseRecords+=blanks.length;duplicateLicenseRecords+=duplicates.length;
          pageAudits.set(Number(page),{page:Number(page),rawRecords:rows.length,uniqueIds:seenOnPage.size,blankIds:blanks.length,duplicateIds:duplicates.length,duplicateIdSamples:[...new Set(duplicates)].slice(0,25)});
        }
        directEmit({type:'progress',phase:'source-page-audit',source:sm(s),page:Number(page),auditPhase:phase,rawRecords:rows.length,uniqueIds:seenOnPage.size,blankIds:blanks.length,duplicateIds:duplicates.length,duplicateIdSamples:[...new Set(duplicates)].slice(0,25)});
        return {rows,ids:[...seenOnPage],blanks,duplicates};
      };
      let discoveredTotal=0;
      const reportLiveSourceProgress=data=>{
        if(processingFilter||!['permits','emergency'].includes(s.section))return;
        for(const item of (Array.isArray(data)?data:[])){
          const id=String(unifiedRow(item,s).licenseNumber||'').trim();
          if(id){
            listedLicenseIds.add(id);
            if(!localLicenseIds.has(id))listedNewLicenseIds.add(id);
          }
        }
        directEmit({type:s.section==='emergency'?'emergency-progress':'full-group-progress',source:sm(s),targetCount:discoveredTotal,listedCount:listedLicenseIds.size,newCount:listedNewLicenseIds.size});
      };
      const isResumeSource=resumeSourceIndex===si;
      const completedPageSet=isResumeSource?new Set(resumeCompletedPages):new Set();
      const nextMissingPage=(completed,pageCount)=>{
        for(let offset=0;offset<Math.max(1,Number(pageCount||resumeOptions?.expectedPages||1));offset++){
          const candidate=s.start+offset;if(!completed.has(candidate))return candidate;
        }
        return s.start+Math.max(1,Number(pageCount||resumeOptions?.expectedPages||completed.size));
      };
      const emitCheckpoint=(total,pages,lastSuccessfulPage,processedIds=[])=>directEmitCheckpoint({
        type:'source-checkpoint',phase:'source-list',source:sm(s),jobId:directPlatformCollectorJobId,
        authoritativeTarget:Number(total||0),pageBase:s.start,pageSize:size,expectedPages:Number(pages||0),
        completedPages:[Number(lastSuccessfulPage)],completedPageCount:completedPageSet.size,lastSuccessfulPage:Number(lastSuccessfulPage),
        nextPage:nextMissingPage(completedPageSet,pages),processedUniqueIds:[...new Set(processedIds.map(String).filter(Boolean))],
        processedRecords:executor.sourceProgress(total,progressCount()).processedRecords
      });
      let first;
      try{
        first=completedPageSet.has(s.start)&&Number(resumeOptions?.authoritativeTarget)>0
          ? {totalCount:Number(resumeOptions.authoritativeTarget),data:[]}
          : await get(s.start);
        // Page indexes are meaningful only for one immutable page size. Once
        // the first page is accepted, never change size for this job.
        pageSizeLocked=true;
      }catch(e){
        if(directCollectorStop || e?.name==='AbortError')throw e;
        if(e?.authExpired){
          const issue={
            source:sm(s),
            phase:'source-auth-required',
            failedPage:s.start,
            httpStatus:e.httpStatus||401,
            authorizationContext:sourceContext,
            error:`${s.id}: HTTP ${e.httpStatus||401} — تعذر تجديد صلاحية هذا المسار تلقائيًا بعد عدة محاولات. سيحفظ راصد التقدم ويعيد المحاولة آليًا.`
          };
          unresolvedSources.push(issue);
          directEmit({
            type:'progress',
            phase:'source-auth-required',
            source:sm(s),
            sourceIndex:si+1,
            sourceCount:unifiedSources.length,
            failedPage:s.start,
            httpStatus:e.httpStatus||401,
            authorizationContext:sourceContext,
            error:issue.error
          });
          continue;
        }
        if(e?.networkFailure || /Failed to fetch|NetworkError|Load failed|ERR_CONNECTION|ERR_NETWORK|fetch failed/i.test(String(e?.message||e||''))){
          const issue={source:sm(s),phase:'source-network-partial',failedPage:s.start,authorizationContext:sourceContext,error:`${s.id}: تعذر الاتصال مؤقتًا عند الصفحة ${s.start} بعد إعادة نفس الصفحة. تم حفظ بقية التقدم وسيعيد راصد هذا المسار تلقائيًا دون إسقاط عملية الجلب كاملة.`};
          unresolvedSources.push(issue);
          directEmit({type:'progress',phase:'source-network-partial',source:sm(s),sourceIndex:si+1,sourceCount:unifiedSources.length,failedPage:s.start,authorizationContext:sourceContext,error:issue.error,message:issue.error});
          continue;
        }
        throw e;
      }
      const total=Number(first?.totalCount??first?.totalElements??first?.total??first?.count??responseRows(first).length),pages=Math.ceil(total/size),all=[];
      authoritativeTargetForValidation=total;
      discoveredTotal=total;
      if(!completedPageSet.has(s.start)){
        const firstRows=responseRows(first);
        auditAcceptedPage(s.start,firstRows);
        all.push(...firstRows);
        await savePermitPage(firstRows);
        reportLiveSourceProgress(firstRows);
        completedPageSet.add(s.start);
        await emitCheckpoint(total,pages,s.start,progressIds(firstRows));
      }else{
        await emitCheckpoint(total,pages,s.start,[]);
      }
      let next=1,done=completedPageSet.size;
      directEmit({type:'progress',phase:'source-list',source:sm(s),sourceIndex:si+1,sourceCount:unifiedSources.length,total,pages,completedPages:done,completedPageIndexes:[...completedPageSet].sort((a,b)=>a-b),resumed:isResumeSource,authorizationContext:sourceContext,observedRequestTemplate:!!observedTemplate});
      const pendingPages=[];
      for(let offset=1;offset<pages;offset++){
        const page=s.start+offset;
        if(!completedPageSet.has(page))pendingPages.push(page);
      }
      const failedPages=[];
      const queueConcurrency=useRegisteredSourceList?Math.min(s.kind==='emergency'?8:200,Math.max(4,listConcurrency)):listConcurrency;
      if(useRegisteredSourceList)listConcurrency=queueConcurrency;
      await executor.runQueue({
        pages:pendingPages,
        concurrency:queueConcurrency,
        shouldStop:()=>directCollectorStop,
        execute:get,
        onSuccess:async(page,payload)=>{
          if(directCollectorStop)return;
          const rows=responseRows(payload);
          auditAcceptedPage(page,rows);
          all.push(...rows);
          await savePermitPage(rows);
          reportLiveSourceProgress(rows);
          completedPageSet.add(page);
          try{await emitCheckpoint(total,pages,page,progressIds(rows));}
          catch(error){completedPageSet.delete(page);throw error;}
          done=completedPageSet.size;
          directEmit({type:'progress',phase:'source-list',source:sm(s),sourceIndex:si+1,sourceCount:unifiedSources.length,total,pages,completedPages:done,completedPageIndexes:[...completedPageSet].sort((a,b)=>a-b),resumed:isResumeSource,concurrency:listConcurrency,adaptive:false});
        },
        onFailure:async(page,error)=>{
          grandFailed++;
          const failure=executor.classify(error);
          failedPages.push({page,errorClass:failure.kind,httpStatus:failure.status||0,message:String(error?.message||error)});
          if(failure.kind==='auth'&&!sourceAuthFailure)sourceAuthFailure={page,httpStatus:failure.status||401,message:String(error?.message||error)};
          directEmit({type:'progress',phase:'source-page-failed',source:sm(s),failedPage:page,errorClass:failure.kind,httpStatus:failure.status||0,nonRetryable:!failure.retryable,completedPages:completedPageSet.size,nextPage:nextMissingPage(completedPageSet,pages),message:`تعذر اعتماد الصفحة ${page} بعد سياسة المحاولة المحددة؛ حُفظت بقية الصفحات الناجحة.`});
        }
      });
      // A stable full page can still overlap its neighbor when the live source
      // changes between requests and the API sort is not unique. Re-read only
      // pages that actually contained blank/duplicate IDs (plus one neighbor),
      // with a strict two-round/48-page bound. New IDs are unioned; target is
      // never reduced and no synthetic ID is created.
      const reconciliationTrace=[];
      if(useRegisteredSourceList&&completedPageSet.size>=pages&&progressCount()<total){
        const suspicious=[...pageAudits.values()].filter(x=>x.blankIds>0||x.duplicateIds>0).flatMap(x=>[x.page-1,x.page,x.page+1]).filter(page=>page>=s.start&&page<s.start+pages);
        const candidates=[...new Set(suspicious)].slice(0,48);
        for(let round=1;round<=2&&progressCount()<total&&candidates.length;round++){
          for(const page of candidates){
            ensureNotStopped();
            const before=progressCount(),payload=await get(page),rows=responseRows(payload),audit=auditAcceptedPage(page,rows,'reconciliation');
            const recoveredRows=rows.filter(item=>{const id=String(unifiedRow(item,s).licenseNumber||'').trim();return id&&!listedLicenseIds.has(id);});
            if(recoveredRows.length){all.push(...recoveredRows);await savePermitPage(recoveredRows);reportLiveSourceProgress(recoveredRows);await emitCheckpoint(total,pages,page,progressIds(recoveredRows));}
            reconciliationTrace.push({round,page,rawRecords:rows.length,blankIds:audit.blanks.length,duplicateIds:audit.duplicates.length,recoveredUnique:progressCount()-before});
            if(progressCount()>=total)break;
          }
        }
        directEmit({type:'progress',phase:'source-unique-reconciliation',source:sm(s),authoritativeTarget:total,rawRecords:rawRecordsAccepted,uniqueRecords:listedLicenseIds.size,blankLicenseRecords,duplicateLicenseRecords,duplicateIdSamples:[...duplicateLicenseIds].slice(0,50),candidatePages:candidates,reconciliationTrace,remaining:Math.max(0,total-listedLicenseIds.size),bounded:true,maxRounds:2,maxPagesPerRound:48});
      }
      if(failedPages.length&&!sourceAuthFailure){
        const failure=failedPages[0];
        const issue={source:sm(s),phase:'source-page-partial',failedPage:failure.page,httpStatus:failure.httpStatus,errorClass:failure.errorClass,completedPages:completedPageSet.size,completedPageIndexes:[...completedPageSet].sort((a,b)=>a-b),pages,error:`تم حفظ الصفحات الناجحة. تعذر استكمال ${s.id} من الصفحة ${failure.page} (${failure.errorClass}).`};
        unresolvedSources.push(issue);
      }
      if(!sourceAuthFailure && pages>0 && completedPageSet.size>=pages){
        directEmit({type:'progress',phase:'source-list-complete',source:sm(s),sourceIndex:si+1,sourceCount:unifiedSources.length,total,pages,completedPages:pages,completedPageIndexes:[...completedPageSet].sort((a,b)=>a-b),concurrency:listConcurrency,adaptive:true,message:`اكتملت قائمة ${s.id} (${pages}/${pages} صفحة). ينتقل جامع راصد فورًا للخطوة التالية دون انتظار حدث إضافي.`});
      }
      if(sourceAuthFailure){
        const issue={
          source:sm(s),
          phase:'source-auth-partial',
          failedPage:sourceAuthFailure.page,
          httpStatus:sourceAuthFailure.httpStatus,
          completedPages:done,
          completedPageIndexes:[...completedPageSet].sort((a,b)=>a-b),
          pages,
          error:`تم حفظ الصفحات الناجحة. تعذر استكمال ${s.id} من الصفحة ${sourceAuthFailure.page} بسبب HTTP ${sourceAuthFailure.httpStatus}.`
        };
        unresolvedSources.push(issue);
        directEmit({
          type:'progress',
          phase:'source-auth-partial',
          source:sm(s),
          sourceIndex:si+1,
          sourceCount:unifiedSources.length,
          total,pages,completedPages:done,completedPageIndexes:issue.completedPageIndexes,
          failedPage:sourceAuthFailure.page,
          httpStatus:sourceAuthFailure.httpStatus,
          partialRows:all.length,
          message:`${issue.error} سيكمل راصد بقية المسارات.`
        });
      }
      const map=new Map();
      for(const x of all){
        const n=String(unifiedRow(x,s).licenseNumber||'');
        if(n&&!map.has(n))map.set(n,x);
      }
      const uniqueAll=[...map.values()];
      const healTargets=autoHealMode?new Set((autoHealBySource[s.id]||[]).map(String)):null;
      const unique=healTargets?uniqueAll.filter(x=>healTargets.has(String((s.kind==='flow'?x?.permitDetailModel?.requestId:x?.requestId)||''))):uniqueAll;
      grandRaw+=all.length;grandUnique+=unique.length;

      const statusMatchedRowsCount=processingFilter?unique.filter(x=>normalizedStatus(unifiedRow(x,s).requestStatus)===normalizedStatus(processingFilter)).length:unique.length;
      const filterMismatch=Boolean(processingFilter&&all.length>0&&statusMatchedRowsCount===0);
      const rowPairs=unique.map(x=>({item:x,row:unifiedRow(x,s)})).filter(x=>(s.kind!=='emergency'||/ترخيص\s*طارئ/u.test(normalizedStatus(unifiedRow(x,s).licenseType)))&&(!processingFilter||normalizedStatus(x.row.requestStatus)===normalizedStatus(processingFilter)));
      const snapshotIds=rowPairs.map(x=>String(x.row.licenseNumber||'')).filter(Boolean);
      if(!processingFilter&&['permit','emergency'].includes(s.kind)){
        const snapshotSet=new Set(snapshotIds);
        for(const id of listedLicenseIds)if(!snapshotSet.has(id)){snapshotIds.push(id);snapshotSet.add(id);}
      }
      const actualFoundIds=[...new Set(snapshotIds)];
      const dependentCount=rowPairs.filter(x=>String(x.row.isRelated??x.row.dependency??x.row['التبعية']??'')==='تابع').length;
      const deltaPairs=rowPairs.filter(x=>!localLicenseIds.has(String(x.row.licenseNumber||'')));
      if(processingFilter){const alreadyReady=snapshotIds.filter(id=>localDetailReadyIds.has(String(id))).length;directEmit({type:'worker-snapshot',source:sm(s),targetCount:snapshotIds.length,snapshotIds,newCount:deltaPairs.length,processedCount:alreadyReady,statusFieldPath:requestStatusPath(s),filter:processingFilter,totalPages:pages,completedPages:completedPageSet.size,concurrency:listConcurrency,rawRowsCount:all.length,normalizedRowsCount:unique.length,statusMatchedRowsCount,uniqueLicenseCount:snapshotIds.length,sourceValid:!filterMismatch,diagnostic:filterMismatch?'FILTER_MISMATCH':''});directEmit({type:'worker-progress',source:sm(s),targetCount:snapshotIds.length,processedCount:alreadyReady,newCount:deltaPairs.length,filter:processingFilter,phase:'details',concurrency:listConcurrency});}
      const prioritySource=Number(s.priorityStage||2)===1;
      // v0.24.43: developed priority requests can be labelled by the center as 'تحت معالجة الاستشاري'; include them in batch 1 instead of leaving batch 1 legacy-only.
      // Feature 3 workers are already scoped by their exact processingFilter.
      // Keep every matched A/B/C row in the analyzable Feature 3 dataset; the
      // generic supervisor-only stage split would otherwise hide owner rows.
      const stage1Pairs=processingFilter?rowPairs:(prioritySource?rowPairs.filter(x=>isSupervisorProcessing(x.row.requestStatus||x.item?.closureRequestStatusJson?.descAr||x.item?.closureRequestStatusJson?.descEn)):[]);
      const stage2Pairs=prioritySource?rowPairs.filter(x=>!stage1Pairs.includes(x)):rowPairs;
      for(const x of stage1Pairs)stage1Numbers.add(String(x.row.licenseNumber||''));
      for(const x of stage2Pairs){const n=String(x.row.licenseNumber||'');if(n&&!stage1Numbers.has(n))stage2Numbers.add(n);}
      const emitRows=(pairs,stage)=>{for(let i=0;i<pairs.length;i+=100){const rows=pairs.slice(i,i+100).map(x=>({...x.row,_collectorJobId:directPlatformCollectorJobId||'',_collectorStage:stage}));if(rows.length)directEmit({type:'rows',section:`${s.version}:${s.section}:${s.persona}`,rows});}};
      if(stagedPlatformMode){emitRows(stage1Pairs,1);emitRows(stage2Pairs,2);}else{for(let i=0;i<rowPairs.length;i+=100)directEmit({type:'rows',section:`${s.version}:${s.section}:${s.persona}`,rows:rowPairs.slice(i,i+100).map(x=>x.row)});}

      const fetchPriorityDetail=async(pair)=>{
        const item=pair.item;
        if(s.version==='developed'&&s.kind==='flow'&&item?.id){
          for(let attempt=1;attempt<=3;attempt++){
            const t0=performance.now();
            try{
              let rr=await collectorFetch(`/gateway/prmt-be/V2/api/flow/${item.id}?role=${encodeURIComponent(s.role||'SUPERVISOR')}`,{credentials:'include',cache:'no-store',headers:sourceHeaders});
              if(rr.status===429)requestStats.throttle++;
              if(rr.status===401||rr.status===403){try{await autoPrimeSource(s,'priority-detail-auth');}catch{}const fresh=readSourceAuthorization();if(fresh){sourceHeaders['X-Authorization']=fresh;rr=await collectorFetch(`/gateway/prmt-be/V2/api/flow/${item.id}?role=${encodeURIComponent(s.role||'SUPERVISOR')}`,{credentials:'include',cache:'no-store',headers:sourceHeaders});}}
              requestStats.count++;requestStats.totalMs+=performance.now()-t0;
              if(rr.ok)return (await rr.json())?.data||item;
              if([429,500,502,503,504].includes(rr.status)&&attempt<3){await new Promise(r=>setTimeout(r,250*attempt));continue;}
              requestStats.failed++;break;
            }catch{requestStats.failed++;requestStats.count++;requestStats.totalMs+=performance.now()-t0;if(attempt<3)await new Promise(r=>setTimeout(r,250*attempt));}
          }
        }
        return item;
      };
      // "New" remains snapshot minus local IDs, while detail enrichment is a
      // separate decision: existing sparse rows must still receive full data.
      const priorityDetailPairs=processingFilter
        ? rowPairs.filter(x=>!localDetailReadyIds.has(String(x.row.licenseNumber||'')))
        : stage1Pairs;
      if(priorityDetailPairs.length){
        let q=0,cur=Math.max(25,detailConcurrency);
        directEmit({type:'progress',phase:'priority-details',source:sm(s),completed:0,total:priorityDetailPairs.length,concurrency:cur,adaptive:true,message:`اكتملت قائمة المسار. يجري الآن استكمال تفاصيل ${priorityDetailPairs.length} رخصة جديدة/ناقصة قبل التسليم.`});
        while(q<priorityDetailPairs.length){
          const wave=priorityDetailPairs.slice(q,q+cur);q+=wave.length;
          const b={t:requestStats.throttle,f:requestStats.failed,c:requestStats.count,m:requestStats.totalMs};
          const enriched=await Promise.all(wave.map(async pair=>({pair,flow:await fetchPriorityDetail(pair)})));
          const items=enriched.map(({pair,flow})=>{const d=directDetails(flow,{closureRequestStatus:pair.row?.closureRequestStatus||pair.row?.requestStatus||'',currentActionStart:pair.row?.currentActionStart||pair.item?.requestActionDate||'',processingFilter});d._source=s.id;d._sourceMeta=sm(s);d._collectorPriority=true;return {licenseNumber:String(pair.row.licenseNumber||''),details:d};});
          for(let i=0;i<items.length;i+=20)directEmit({type:'details',items:items.slice(i,i+20)});
          grandCompleted+=items.length;
          const dc=requestStats.count-b.c,dm=requestStats.totalMs-b.m,dt=requestStats.throttle-b.t,df=requestStats.failed-b.f;cur=adaptiveAdjust(cur,{count:dc,avgMs:dc?dm/dc:0,throttle:dt,failed:df});detailConcurrency=cur;
          directEmit({type:'progress',phase:'priority-details',source:sm(s),completed:q,total:priorityDetailPairs.length,concurrency:cur,adaptive:true});if(processingFilter){const readyBefore=snapshotIds.length-priorityDetailPairs.length;directEmit({type:'worker-progress',source:sm(s),targetCount:snapshotIds.length,processedCount:Math.min(snapshotIds.length,readyBefore+q),newCount:deltaPairs.length,filter:processingFilter,phase:'details',concurrency:cur});}
        }
      }

      const enrichPermitClosure=async(pairs)=>{
        if(s.kind!=='permit'||s.version!=='developed')return;
        const need=pairs.filter(({item})=>item?.id&&/(?:مغلق|الاغلاق|الإغلاق|اغلاق)/u.test(normalizedStatus(item?.permitStatus||item?.permitRequesStatus||item?.closureRequestStatusJson||'')));
        if(!need.length)return;
        const fetchOne=async(item)=>{
          const url=registeredPath(s.detailOperation||'feature5.permit.v2.detail',`/gateway/prmt-be/V2/api/permit/${encodeURIComponent(item.id)}?isPermit=true`,{permitId:item.id});
          for(let attempt=1;attempt<=3;attempt++){
            const t0=performance.now();
            try{
              let rr=await collectorFetch(url,{credentials:'include',cache:'no-store',headers:sourceHeaders});
              if(rr.status===429)requestStats.throttle++;
              if(rr.status===401||rr.status===403){try{await autoPrimeSource(s,'closure-detail-auth');}catch{}const fresh=readSourceAuthorization();if(fresh){sourceHeaders['X-Authorization']=fresh;rr=await collectorFetch(url,{credentials:'include',cache:'no-store',headers:sourceHeaders});}}
              requestStats.count++;requestStats.totalMs+=performance.now()-t0;
              if(rr.ok){const ex=closureExtraFromDetail((await rr.json())?.data);if(ex)closureExtraByItem.set(item,ex);return}
              if([429,500,502,503,504].includes(rr.status)&&attempt<3){await new Promise(r=>setTimeout(r,250*attempt));continue}
              requestStats.failed++;return;
            }catch{requestStats.failed++;requestStats.count++;requestStats.totalMs+=performance.now()-t0;if(attempt<3)await new Promise(r=>setTimeout(r,250*attempt))}
          }
        };
        let done=0,conc=6;
        directEmit({type:'progress',phase:'closure-details',source:sm(s),completed:0,total:need.length,concurrency:conc,adaptive:false,message:`جلب تاريخ الإغلاق الأولي ورقم طلب الإغلاق من تفاصيل الرخص (${need.length})`});
        while(done<need.length){
          const wave=need.slice(done,done+conc);done+=wave.length;
          await Promise.all(wave.map(({item})=>fetchOne(item)));
          directEmit({type:'progress',phase:'closure-details',source:sm(s),completed:done,total:need.length,concurrency:conc,adaptive:false});
        }
      };
      if(s.kind==='permit'||s.kind==='emergency'){
        const pairs=stagedPlatformMode?stage2Pairs:rowPairs;
        await enrichPermitClosure(pairs);
        for(let i=0;i<pairs.length;i+=20){const items=pairs.slice(i,i+20).map(({item,row})=>({licenseNumber:String(row.licenseNumber||''),details:permitListDetails(item,s)}));directEmit({type:'details',items});grandCompleted+=items.length;}
      }else{
        const nonPriority=stagedPlatformMode?stage2Pairs:rowPairs;
        for(let i=0;i<nonPriority.length;i+=100){const items=nonPriority.slice(i,i+100).map(({item,row})=>{const d=directDetails(item);d._source=s.id;d._sourceMeta=sm(s);d._bulkListOnly=true;return {licenseNumber:String(row.licenseNumber||''),details:d};});directEmit({type:'details',items});grandCompleted+=items.length;}
        if(stagedPlatformMode&&s.version==='developed')for(const {item,row} of stage2Pairs){if(item?.id)phase3Tasks.push({source:s,flowId:item.id,licenseNumber:String(row.licenseNumber||'')});}
        directEmit({type:'progress',phase:'source-list-only-summary',source:sm(s),sourceIndex:si+1,sourceCount:unifiedSources.length,total:nonPriority.length,completed:nonPriority.length,failed:0,concurrency:listConcurrency,message:'اكتمل جلب القائمة. التفاصيل غير العاجلة ستستكمل بالخلفية.'});
      }

      const finalProgress=executor.sourceProgress(total,progressCount());
      const sourcePartial=Boolean(sourceAuthFailure||failedPages.length||completedPageSet.size<pages||progressCount()<total||filterMismatch);
      if(stage1SourceIds.has(s.id)){stage1Settled.add(s.id);maybeEmitStage1Ready(sourcePartial?'partial-source':'source-complete');}
      ensureNotStopped();
      directEmit({type:'worker-source-done',source:sm(s),targetCount:total,foundCount:actualFoundIds.length,newCount:deltaPairs.length,dependentCount,processedCount:finalProgress.processedRecords,remainingCount:finalProgress.remaining,failedCount:failedPages.length+(sourceAuthFailure?1:0),snapshotIds,actualFoundIds,statusFieldPath:requestStatusPath(s),filter:processingFilter,rawTotal:all.length,totalPages:pages,currentPage:completedPageSet.size,completedPageIndexes:[...completedPageSet].sort((a,b)=>a-b),concurrency:listConcurrency,requests:requestStats.count,totalLatencyMs:requestStats.totalMs,throttles:requestStats.throttle,partial:sourcePartial,failureReason:filterMismatch?'FILTER_MISMATCH':failedPages[0]?.errorClass||'',rawRowsCount:rawRecordsAccepted,normalizedRowsCount:unique.length,statusMatchedRowsCount,uniqueLicenseCount:snapshotIds.length,blankLicenseRecords,duplicateLicenseRecords,duplicateIdSamples:[...duplicateLicenseIds].slice(0,50),pageAudits:[...pageAudits.values()],reconciliationTrace,sourceValid:!filterMismatch,failedPage:sourceAuthFailure?.page||failedPages[0]?.page||null,httpStatus:sourceAuthFailure?.httpStatus||failedPages[0]?.httpStatus||null});
      directEmit({type:'progress',phase:'source-done',source:sm(s),sourceIndex:si+1,sourceCount:unifiedSources.length,rawTotal:all.length,total:total,processedRecords:finalProgress.processedRecords,remaining:finalProgress.remaining,grandRaw,grandUnique,grandCompleted,grandFailed,partial:sourcePartial,failedPage:sourceAuthFailure?.page||failedPages[0]?.page||null,httpStatus:sourceAuthFailure?.httpStatus||failedPages[0]?.httpStatus||null,completedPageIndexes:[...completedPageSet].sort((a,b)=>a-b)});}
      ensureNotStopped();
      // v0.24.41: stage 2 must never overtake stage 1. If the stage-1 event was lost
      // because the extension context reconnected, emit a recovery snapshot first.
      if(stagedPlatformMode && !stage1ReadySent){
        for(const id of stage1SourceIds)stage1Settled.add(id);
        maybeEmitStage1Ready('final-recovery');
      }
      if(stagedPlatformMode && !stage2ReadySent){
        stage2ReadySent=true;
        directEmit({type:'collector-stage-ready',stage:2,stageName:'بقية قاعدة التراخيص',count:stage2Numbers.size,stage1Count:stage1Numbers.size,stage1Complete:true,message:'اكتملت الدفعة الثانية وأصبحت جاهزة للمراجعة والتحليل. بدأ استكمال التفاصيل الكاملة بالخلفية.'});
      }
      if(stagedPlatformMode && phase3Tasks.length){
        let queue=phase3Tasks.slice(),completedEnrichment=0,failedEnrichment=0,cur=Math.max(25,detailConcurrency),round=0;
        while(queue.length&&!directCollectorStop){
          round++;const wave=queue.splice(0,cur),retry=[];let throttle=0,totalMs=0,failedWave=0;
          const results=await Promise.all(wave.map(async task=>{const t0=performance.now();try{const ctx=authorizationContext(task.source.url);let auth=ephemeralAuthorizationByContext.get(ctx)||'';if(!auth){try{await autoPrimeSource(task.source,'background-enrichment-prime');}catch{}auth=ephemeralAuthorizationByContext.get(ctx)||'';}if(!auth)throw Object.assign(new Error('AUTH'),{auth:true});const headers={...baseHeaders,'X-Authorization':auth};let r=await collectorFetch(`/gateway/prmt-be/V2/api/flow/${task.flowId}?role=${encodeURIComponent(task.source.role||'SUPERVISOR')}`,{credentials:'include',cache:'no-store',headers});if(r.status===429){throttle++;throw Object.assign(new Error('HTTP 429'),{retry:true});}if(r.status===401||r.status===403){try{await autoPrimeSource(task.source,'background-enrichment-auth');}catch{}const fresh=ephemeralAuthorizationByContext.get(ctx)||'';if(fresh){headers['X-Authorization']=fresh;r=await collectorFetch(`/gateway/prmt-be/V2/api/flow/${task.flowId}?role=${encodeURIComponent(task.source.role||'SUPERVISOR')}`,{credentials:'include',cache:'no-store',headers});}}if(!r.ok){if([429,500,502,503,504].includes(r.status))throw Object.assign(new Error(`HTTP ${r.status}`),{retry:true});throw new Error(`HTTP ${r.status}`);}const flow=(await r.json())?.data;const d=directDetails(flow);d._source=task.source.id;d._sourceMeta=sm(task.source);d._backgroundEnriched=true;directEmit({type:'details',items:[{licenseNumber:task.licenseNumber,details:d}]});completedEnrichment++;return {ok:true};}catch(e){failedWave++;task._attempts=Number(task._attempts||0)+1;if((e?.retry||e?.auth)&&task._attempts<4)retry.push(task);else failedEnrichment++;return {ok:false};}finally{totalMs+=performance.now()-t0;}}));
          if(retry.length){await new Promise(r=>setTimeout(r,Math.min(4000,500*round)));queue.push(...retry);}
          cur=adaptiveAdjust(cur,{count:wave.length,avgMs:wave.length?totalMs/wave.length:0,throttle,failed:failedWave});
          directEmit({type:'collector-enrichment-progress',stage:3,completed:completedEnrichment,failed:failedEnrichment,remaining:queue.length,total:phase3Tasks.length,concurrency:cur,adaptive:true,message:`استكمال التفاصيل بالخلفية: ${completedEnrichment}/${phase3Tasks.length}`});
          if(round>10000)break;
        }
        directEmit({type:'collector-enrichment-complete',stage:3,completed:completedEnrichment,failed:failedEnrichment,total:phase3Tasks.length,message:'اكتمل استكمال تفاصيل الرخص بالخلفية.'});
      }
      const finalType=unresolvedSources.length?'partial-complete':'done';
      directEmit({
        type:finalType,
        phase:unresolvedSources.length?'completed-with-issues':'completed',
        total:grandUnique,
        rawTotal:grandRaw,
        completed:grandCompleted,
        failed:grandFailed,
        sourceCount:unifiedSources.length,
        unresolvedSources,
        unresolvedCount:unresolvedSources.length,
        autoHealMode,
        autoHealCompleted:autoHealMode
      });
    }catch(e){
      if(directCollectorStop || e?.name==='AbortError'){
        directEmit({
          type:'stopped',
          phase:'stopped',
          stopRequested:true,
          stopRequestedAt:directStopRequestedAt||Date.now(),
          total:grandUnique,
          rawTotal:grandRaw,
          completed:grandCompleted,
          failed:grandFailed,
          sourceCount:unifiedSources.length,
          message:'تم الإيقاف الآمن فعلياً. تم حفظ آخر نقطة تقدم مكتملة ويمكن الاستئناف منها.'
        });
      }else{
        directEmit({type:'error',error:String(e?.message||e)});
      }
    }finally{
      window.__RASID_DIRECT_RUNNING__=false;
      directPlatformCollectorJobId='';
      directAbortController=null;
    }
    return true;
  }});

  emit({transport:'system',url:location.href,method:'INSTALL',status:0,bodyPreview:'passive-discovery-installed'});
})();
