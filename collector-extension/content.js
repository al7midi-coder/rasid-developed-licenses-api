(() => {
  const norm = (s) => (s || '')
    .replace(/[\u064B-\u065F\u0670]/g, '')
    .replace(/ـ/g, '')
    .replace(/أ|إ|آ/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/\s+/g, ' ')
    .trim();

  const rawNorm = (s) => (s || '').replace(/[\u064B-\u065F\u0670]/g, '').replace(/ـ/g, '').replace(/\s+/g, ' ').trim();
  const visible = el => !!(el && (el.offsetWidth || el.offsetHeight || el.getClientRects().length) && getComputedStyle(el).visibility !== 'hidden');
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  // Query داخل المستند وكل Shadow DOM المفتوح. بعض شاشات المنصة تستخدم مكوّنات
  // لا تظهر لعناصر document.querySelectorAll التقليدية.
  function deepAll(selector, root=document){
    const out=[]; const seen=new Set();
    const walk=(node)=>{
      if(!node||seen.has(node))return; seen.add(node);
      try{ out.push(...node.querySelectorAll(selector)); }catch{}
      let all=[]; try{ all=[...node.querySelectorAll('*')]; }catch{}
      for(const el of all){ if(el.shadowRoot) walk(el.shadowRoot); }
    };
    walk(root); return [...new Set(out)];
  }
  function deepText(){
    const parts=[]; const seen=new Set();
    const walk=(node)=>{
      if(!node||seen.has(node))return; seen.add(node);
      try{ const t=node===document ? document.body?.innerText : node.host?.innerText || node.textContent; if(t)parts.push(t); }catch{}
      let all=[]; try{ all=[...node.querySelectorAll('*')]; }catch{}
      for(const el of all){ if(el.shadowRoot) walk(el.shadowRoot); }
    };
    walk(document); return rawNorm(parts.join('\n'));
  }
  function parentCross(el){
    if(!el)return null;
    if(el.parentElement)return el.parentElement;
    const r=el.getRootNode?.(); return r?.host||null;
  }

  function detectPage() {
    const text = norm(deepText());
    const hasMgmt = text.includes(norm('طلبات ادارة التراخيص'));

    // مهم: لا نعتبر مجرد وجود عبارة "طلب ... رخصة رقم" دليلاً على أننا داخل صفحة التفاصيل،
    // لأن هذه العبارة قد تظهر في صفوف القائمة نفسها.
    const strongDetailMarkers = [
      'تفاصيل ترخيص الحفر',
      'بيانات المقاول',
      'بيانات الاستشاري',
      'بيانات رفع الحظر'
    ];
    const markerHits = strongDetailMarkers.filter(x=>text.includes(norm(x))).length;
    const hasPathFields = text.includes(norm('طول المسار')) && text.includes(norm('عرض المسار'));
    const details = markerHits >= 1 || (hasPathFields && text.includes(norm('رقم الرخصة')));

    let activeSection = 'غير محدد';
    const candidates = [...document.querySelectorAll('button,a,div,span')].filter(el => {
      const t = norm(el.textContent);
      return t === norm('جهة مالكة') || t === norm('جهة اشرافية');
    });
    for (const el of candidates) {
      const st = getComputedStyle(el), cls = String(el.className || ''), aria = el.getAttribute('aria-selected');
      if (aria === 'true' || /active|selected|mat-tab-label-active/i.test(cls) || parseInt(st.fontWeight || '400',10) >= 600) activeSection = rawNorm(el.textContent);
    }
    const sectionNorm=norm(activeSection);
    const sectionType=sectionNorm.includes(norm('اشراف')) || sectionNorm.includes(norm('إشراف'))
      ? 'supervisory'
      : (sectionNorm.includes(norm('مالكة')) ? 'owner' : 'unknown');

    return {
      isManagementList: hasMgmt && !details,
      isDetail: details,
      detailMarkerHits: markerHits,
      section: activeSection,
      sectionType,
      title: rawNorm(document.title),
      url: location.href
    };
  }

  function bestTable(){
    return deepAll('table').find(t=>{const x=norm(t.innerText);return (x.includes(norm('رقم الطلب'))&&x.includes(norm('رقم الرخصة')))||x.includes(norm('حالة الطلب'));})||null;
  }

  function parseTableRow(tr, headers, rowIndex) {
    const cells = [...tr.querySelectorAll('td,th')].map(x => rawNorm(x.innerText));
    if (!cells.length) return null;
    const map = {}; if (headers.length === cells.length) headers.forEach((h,i)=>map[h]=cells[i]);
    const get=(label)=>{const k=Object.keys(map).find(x=>norm(x)===norm(label));return k?map[k]:''};
    const nums = cells.flatMap(c => (c.match(/\b\d{5,12}\b/g)||[]));
    const licenseNumber = get('رقم الرخصة') || nums.find(n => n.length >= 6) || '';
    const requestNumber = get('رقم الطلب') || nums.find(n => n !== licenseNumber) || '';
    if (!licenseNumber && !requestNumber) return null;
    return {
      requestNumber, licenseNumber,
      requestType: get('نوع الطلب') || cells.find(c=>/اغلاق رخصة|إغلاق رخصة|تجديد رخصة|الغاء الرخصة|إلغاء الرخصة/.test(c)) || '',
      licenseType: get('نوع الترخيص') || cells.find(c=>/ترخيص عادي|ترخيص طارئ/.test(c)) || '',
      requestDate: get('تاريخ تقديم الطلب') || cells.find(c=>/\b\d{1,2}\/\d{1,2}\/\d{4}\b|\b\d{4}-\d{2}-\d{2}\b/.test(c)) || '',
      requestStatus: get('حالة الطلب') || cells.find(c=>/تحت معالجة|مقبول|مرفوض|معاد|اعادة|إعادة/.test(c)) || '',
      rowIndex, rowText: cells.join(' | ')
    };
  }

  function tableRows(){
    const table=bestTable();
    if(!table)return [];
    const headers=[...table.querySelectorAll('thead th,thead td')].map(x=>rawNorm(x.innerText));
    return [...table.querySelectorAll('tbody tr')].map((tr,i)=>parseTableRow(tr,headers,i)).filter(Boolean);
  }

  const FIELD_SCHEMA = [
    ['رقم الرخصة',['رقم الرخصة','رقم الترخيص']],
    ['اسم المقاول',['اسم المقاول','المقاول']],
    ['رقم أمر الإغلاق',['رقم أمر الإغلاق','رقم امر الاغلاق','رقم طلب الإغلاق','رقم طلب الاغلاق']],
    ['مدة الرخصة',['مدة الرخصة','مدة الترخيص','مدة الحفر']],
    ['تاريخ إصدار الرخصة',['تاريخ إصدار الرخصة','تاريخ اصدار الرخصة','تاريخ الإصدار','تاريخ الاصدار','تاريخ بداية الحفر']],
    ['تاريخ نهاية الرخصة',['تاريخ نهاية الرخصة','تاريخ انتهاء الرخصة','تاريخ نهاية الترخيص','تاريخ انتهاء الترخيص','تاريخ انتهاء الحفر']],
    ['حالة الرخصة',['حالة الرخصة','حالة الترخيص']],
    ['اسم الجهة المشرفة',['اسم الجهة المشرفة','الجهة المشرفة','الجهه المشرفه','الجهة المالكة','الجهه المالكه']],
    ['اسم الاستشاري',['اسم الاستشاري','الاستشاري']],
    ['طول الرخصة',['طول الرخصة','طول الترخيص','طول المسار']],
    ['عرض المسار',['عرض المسار']],
    ['عمق المسار',['عمق المسار']],
    ['حجم الحفرية',['حجم الحفرية','حجم الحفريه']],
    ['نوع الحفر',['نوع الحفر','طريقة الحفر','طريقه الحفر']],
    ['المختبر',['المختبر','اسم المختبر']],
    ['اسم الشارع',['اسم الشارع','الشارع']],
    ['الحي',['الحي']],
    ['البلدية',['البلدية','البلديه']],
    ['إحداثيات الموقع',['إحداثيات الموقع','احداثيات الموقع']],
    ['الجهات الحاضرة',['الجهات الحاضرة','الجهات الحاظرة','الجهات المشاركة']],
    ['نوع الخدمة الفرعية',['نوع الخدمة الفرعية','نوع الخدمه الفرعيه','الخدمة الفرعية']],
    ['نوع الخدمة',['نوع الخدمة','نوع الخدمه']],
    ['تاريخ طلب الإغلاق',['تاريخ طلب الإغلاق','تاريخ طلب الاغلاق','تاريخ تقديم الطلب']],
    ['حالة طلب الإغلاق',['حالة طلب الإغلاق','حالة طلب الاغلاق','حالة الطلب']],
    ['تاريخ الإغلاق الأولي',['تاريخ الإغلاق الأولي','تاريخ الاغلاق الاولي','تاريخ الإغلاق الاولي']],
    ['اسم المعالج',['اسم المعالج','المعالج','تمت المعالجة بواسطة','معالج الطلب']],
    ['وصف العمل',['وصف العمل','وصف المشروع','الأعمال','العمل']],
    ['وصف طريقة الحفر',['وصف طريقة الحفر','وصف طريقه الحفر','وصف الحفر','طريقة الحفر','طريقه الحفر']],
    ['اسم القطاع',['اسم القطاع','القطاع']]
  ];

  const SECTION_NAMES = [
    'بيانات المقاول','بيانات الاستشاري','بيانات الترخيص','بيانات الرخصة','بيانات الحفر',
    'بيانات المشروع','بيانات الخدمة','بيانات الموقع','معلومات المسار','بيانات المسار','الجهات الحاضرة','بيانات رفع الحظر'
  ];

  function clickTarget(el){
    return el?.closest('button,a,[role="button"],[role="tab"],mat-expansion-panel-header,.mat-expansion-panel-header,.accordion-button') || el;
  }

  async function expandRelevantSections(){
    let clicks=0;
    for(const name of SECTION_NAMES){
      const n=norm(name);
      const matches=deepAll('button,a,[role="button"],[role="tab"],mat-expansion-panel-header,.mat-expansion-panel-header,.accordion-button,h2,h3,h4,div,span')
        .filter(visible)
        .filter(el=>{
          const t=norm(el.textContent);
          return t===n || (t.startsWith(n) && t.length<n.length+8);
        });
      for(const m of matches.slice(0,2)){
        const target=clickTarget(m); if(!target || !visible(target)) continue;
        const aria=target.getAttribute?.('aria-expanded');
        const cls=String(target.className||'');
        // لا نضغط إذا كان واضحاً أنه مفتوح، وإلا جرّب الضغط الآمن على رأس القسم فقط.
        if(aria==='true' || /expanded|open/i.test(cls)) continue;
        const txt=norm(target.textContent);
        if(/قبول|رفض|اعاده الطلب|اعادة الطلب/.test(txt)) continue;
        try{ target.scrollIntoView({block:'center'}); target.click(); clicks++; await sleep(120); }catch{}
      }
    }
    return clicks;
  }

  function isLabelText(text, aliases){
    const n=norm(text).replace(/[:：]$/,'');
    return aliases.some(a=>n===norm(a));
  }

  function cleanValue(v,label=''){
    let s=rawNorm(v);
    if(!s)return '';
    const nl=norm(label);
    if(norm(s)===nl)return '';
    if(norm(s).startsWith(nl)) s=rawNorm(s.slice(rawNorm(label).length));
    return s.replace(/^[:：\-–—]+\s*/,'').trim();
  }

  function toEnglishDigits(s){
    return String(s||'').replace(/[٠-٩]/g,d=>String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))).replace(/[۰-۹]/g,d=>String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)));
  }

  function formatDeadlineLocal(date){
    const d=date instanceof Date?date:new Date(date);
    if(!Number.isFinite(d.getTime()))return '';
    const pad=n=>String(n).padStart(2,'0');
    return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function parseProcessingDeadlineFromText(text){
    const raw=toEnglishDigits(rawNorm(text||''));
    if(!raw)return '';
    const near=(raw.match(/قبول الطلب متاح خلال([^\n]{0,120})/i)||raw.match(/متاح خلال([^\n]{0,120})/i)||[])[1] || raw;
    const day=Number((near.match(/(\d+)\s*يوم/)||[])[1]||0);
    const hour=Number((near.match(/(\d+)\s*ساعة/)||[])[1]||0);
    const minute=Number((near.match(/(\d+)\s*دقيق(?:ة|ه)/) || near.match(/(\d+)\s*د/) || [])[1]||0);
    if(day===0&&hour===0&&minute===0)return '';
    return formatDeadlineLocal(new Date(Date.now()+((((day*24)+hour)*60+minute)*60000)));
  }

  function valueNearElement(el,label){
    if(!el)return '';
    const labelN=norm(label);
    const parent=el.parentElement;
    if(parent){
      const kids=[...parent.children]; const idx=kids.indexOf(el);
      if(idx>=0){
        for(let i=idx+1;i<kids.length;i++){
          const v=cleanValue(kids[i].innerText||kids[i].textContent,label);
          if(v && norm(v)!==labelN && v.length<600)return v;
        }
      }
      const ptxt=rawNorm(parent.innerText||parent.textContent);
      if(norm(ptxt).startsWith(labelN)){
        const rest=cleanValue(ptxt,label); if(rest&&rest.length<600)return rest;
      }
    }
    // تعريف/قيمة من نفس الصف أو البطاقة
    const row=el.closest('tr');
    if(row){
      const cells=[...row.children]; const c=el.closest('td,th'); const idx=c?cells.indexOf(c):-1;
      if(idx>=0 && cells[idx+1]){const v=cleanValue(cells[idx+1].innerText,label);if(v)return v;}
    }
    const container=el.closest('dl,.row,.form-group,.field,.form-field,.info-row,.card,.mat-card') || parent?.parentElement;
    if(container){
      const txt=rawNorm(container.innerText||container.textContent);
      const lines=(container.innerText||'').split(/\n+/).map(rawNorm).filter(Boolean);
      const li=lines.findIndex(x=>norm(x)===labelN);
      if(li>=0 && lines[li+1])return cleanValue(lines[li+1],label);
      if(norm(txt).startsWith(labelN)){
        const rest=cleanValue(txt,label); if(rest&&rest.length<600)return rest;
      }
    }
    return '';
  }

  function findFieldValue(aliases, root=document){
    const scope = root?.querySelectorAll ? root : document;
    const els=deepAll('label,th,td,dt,dd,span,div,p,strong,small,b,[data-label],[aria-label]',scope).filter(visible);
    for(const alias of aliases){
      const a=norm(alias);
      const matches=els.filter(el=>{
        const t=rawNorm(el.innerText||el.textContent||el.getAttribute?.('data-label')||el.getAttribute?.('aria-label'));
        const n=norm(t).replace(/[:：]$/,'');
        return t.length<=140 && (n===a || n.startsWith(a+':') || n.startsWith(a+'：'));
      });
      for(const hit of matches){
        const v=valueNearElement(hit,alias); if(v)return v;
        // form controls داخل نفس الحاوية
        let p=hit;
        for(let depth=0;p&&depth<4;depth++,p=parentCross(p)){
          const ctl=deepAll('input,textarea,select',p).find(x=>x!==hit && (x.value||'').trim());
          if(ctl?.value)return rawNorm(ctl.value);
        }
      }
    }
    return '';
  }

  function findSectionContainer(sectionName){
    const n=norm(sectionName);
    const headers=deepAll('h1,h2,h3,h4,h5,button,[role="button"],mat-expansion-panel-header,.mat-expansion-panel-header,div,span')
      .filter(visible).filter(el=>norm(el.textContent)===n || norm(el.textContent).startsWith(n+' '));
    for(const h of headers){
      let p=h;
      for(let i=0;p&&i<7;i++,p=parentCross(p)){
        const txt=rawNorm(p.innerText||p.textContent||'');
        if(txt.length>20 && txt.length<15000 && norm(txt).includes(n)) return p;
      }
    }
    return null;
  }

  function extractContractorConsultant(out){
    const contractor=findSectionContainer('بيانات المقاول');
    if(contractor){
      out['اسم المقاول']=findFieldValue(['اسم المقاول','المقاول','اسم الشركة','مقدم الطلب'],contractor)||out['اسم المقاول']||'';
    } else {
      out['اسم المقاول']=findFieldValue(['اسم المقاول','المقاول'])||out['اسم المقاول']||'';
    }
    const consultant=findSectionContainer('بيانات الاستشاري');
    if(consultant){
      out['اسم الاستشاري']=findFieldValue(['اسم الاستشاري','الاستشاري','اسم الشركة'],consultant)||out['اسم الاستشاري']||'';
    } else {
      out['اسم الاستشاري']=findFieldValue(['اسم الاستشاري','الاستشاري'])||out['اسم الاستشاري']||'';
    }
  }

  function extractPathInfo(out){
    for(const table of deepAll('table')){
      const hs=[...table.querySelectorAll('thead th,thead td')].map(x=>rawNorm(x.textContent));
      if(!hs.length) continue;
      const idx=(re)=>hs.findIndex(h=>re.test(norm(h)));
      const ix=idx(/محور\s*x/i), iy=idx(/محور\s*y/i);
      const len=idx(/طول المسار/), wid=idx(/عرض المسار/), dep=idx(/عمق المسار/), district=idx(/^الحي$/), muni=idx(/البلديه/);
      if([ix,iy,len,wid,dep,district,muni].every(x=>x<0)) continue;
      const rows=[...table.querySelectorAll('tbody tr')];
      if(!rows.length)continue;
      // أول صف مسار صالح، ثم اجمع القيم الفريدة عند تعدد المسارات.
      const vals={x:[],y:[],len:[],wid:[],dep:[],district:[],muni:[]};
      for(const row of rows){
        const cs=[...row.children].map(x=>rawNorm(x.textContent));
        if(ix>=0&&cs[ix])vals.x.push(cs[ix]); if(iy>=0&&cs[iy])vals.y.push(cs[iy]);
        if(len>=0&&cs[len])vals.len.push(cs[len]); if(wid>=0&&cs[wid])vals.wid.push(cs[wid]); if(dep>=0&&cs[dep])vals.dep.push(cs[dep]);
        if(district>=0&&cs[district])vals.district.push(cs[district]); if(muni>=0&&cs[muni])vals.muni.push(cs[muni]);
      }
      const uniq=a=>[...new Set(a.filter(Boolean))].join(' | ');
      if(vals.x.length||vals.y.length){
        out['_X']=uniq(vals.x); out['_Y']=uniq(vals.y);
        const pairs=[]; for(let i=0;i<Math.max(vals.x.length,vals.y.length);i++){if(vals.x[i]||vals.y[i])pairs.push([vals.x[i]||'',vals.y[i]||''].filter(Boolean).join(', '));}
        if(pairs.length)out['إحداثيات الموقع']=pairs.join(' | ');
      }
      if(vals.len.length)out['طول الرخصة']=uniq(vals.len);
      if(vals.wid.length)out['عرض المسار']=uniq(vals.wid);
      if(vals.dep.length)out['عمق المسار']=uniq(vals.dep);
      if(vals.district.length)out['الحي']=uniq(vals.district);
      if(vals.muni.length)out['البلدية']=uniq(vals.muni);
      break;
    }
  }

  function findStreetInfoButton(){
    const txt=el=>rawNorm(el?.innerText||el?.textContent||el?.value||el?.getAttribute?.('aria-label')||el?.title||'');

    // الحالة الأساسية: ابحث عن زر نصه "عرض" داخل جدول المسار الذي يحتوي
    // على عنوان "عرض معلومات الشوارع في المسار".
    for(const table of deepAll('table')){
      const tableText=norm(table.innerText||table.textContent||'');
      const hasStreetAction=
        tableText.includes(norm('عرض معلومات الشوارع في المسار')) ||
        tableText.includes(norm('معلومات الشوارع في المسار')) ||
        tableText.includes(norm('عرض الشوارع في المسار'));

      if(!hasStreetAction)continue;

      // أولاً: زر صريح مكتوب عليه "عرض".
      const direct=[...table.querySelectorAll('button,a,[role="button"],[role="link"],input')].filter(visible).find(el=>{
        const t=norm(txt(el));
        return t===norm('عرض') ||
               t.includes(norm('عرض معلومات الشوارع في المسار'));
      });
      if(direct)return direct;

      // ثانياً: حدد العمود من رأس الجدول ثم نفس الخلية في صف البيانات.
      const headerCells=[...table.querySelectorAll('thead th,thead td')];
      let idx=headerCells.findIndex(h=>{
        const t=norm(txt(h));
        return t.includes(norm('عرض معلومات الشوارع في المسار')) ||
               t.includes(norm('معلومات الشوارع في المسار'));
      });

      if(idx>=0){
        const rows=[...table.querySelectorAll('tbody tr')];
        for(const row of rows){
          const cell=row.children[idx];
          if(!cell)continue;

          const inside=[...cell.querySelectorAll('button,a,[role="button"],[role="link"],input,span,div')].filter(visible);
          const btn=inside.find(el=>norm(txt(el))===norm('عرض'));
          if(btn)return btn.closest?.('button,a,[role="button"],[role="link"]')||btn;

          // حتى لو "عرض" مرسومة كنص داخل عنصر غير button.
          const pointer=inside.find(el=>{
            const st=getComputedStyle(el);
            return st.cursor==='pointer' || typeof el.onclick==='function' || el.hasAttribute?.('onclick');
          });
          if(pointer)return pointer;
        }
      }
    }

    // fallback قوي: أي "عرض" ظاهر في الصفحة، لكن يجب أن يكون أقرب سياقه يحتوي "الشوارع".
    const shows=deepAll('button,a,[role="button"],[role="link"],span,div').filter(visible).filter(el=>norm(txt(el))===norm('عرض'));
    for(const el of shows){
      let box=el;
      for(let i=0;i<6 && box;i++,box=box.parentElement){
        const context=norm(box.innerText||box.textContent||'');
        if(context.includes(norm('الشوارع في المسار')) || context.includes(norm('معلومات الشوارع'))){
          return el.closest?.('button,a,[role="button"],[role="link"]')||el;
        }
      }
    }

    return null;
  }

  function hardClick(el){
    if(!el)return false;
    try{el.scrollIntoView({block:'center',inline:'center'});}catch{}
    const r=el.getBoundingClientRect();
    const x=r.left+r.width/2, y=r.top+r.height/2;

    // جرّب click الطبيعي أولاً.
    try{el.click();}catch{}

    // ثم سلسلة أحداث فعلية للمكونات المبنية بـ Angular/Material.
    const target=document.elementFromPoint(x,y)||el;
    for(const type of ['pointerdown','mousedown','pointerup','mouseup','click']){
      try{
        const C=type.startsWith('pointer')?PointerEvent:MouseEvent;
        target.dispatchEvent(new C(type,{
          bubbles:true,cancelable:true,clientX:x,clientY:y,
          button:0,buttons:type.includes('down')?1:0
        }));
      }catch{}
    }
    return true;
  }

  function streetDialogVisible(){
    return deepAll('[role="dialog"],.modal,.mat-dialog-container,.cdk-overlay-pane,dialog,.modal-content')
      .filter(visible)
      .some(el=>{
        const t=norm(el.innerText||el.textContent||'');
        return t.includes(norm('عرض معلومات الشوارع في المسار')) &&
               t.includes(norm('اسم الشارع')) &&
               t.includes(norm('عرض الشارع'));
      });
  }

  function extractStreetModal(){
    const candidates=deepAll('[role="dialog"],.modal,.mat-dialog-container,.cdk-overlay-pane,dialog,.modal-content').filter(visible);
    const modal=candidates.find(el=>{
      const t=norm(el.innerText||el.textContent||'');
      return t.includes(norm('عرض معلومات الشوارع في المسار')) ||
             (t.includes(norm('اسم الشارع')) && t.includes(norm('عرض الشارع')));
    }) || candidates[0];
    if(!modal)return [];

    const names=[];
    const isNumberLike=v=>/^\s*\d+(?:[.,]\d+)?\s*$/.test(String(v||''));
    const badText=v=>{
      const n=norm(v);
      return !n ||
             n===norm('اسم الشارع') ||
             n===norm('عرض الشارع') ||
             n===norm('عرض معلومات الشوارع في المسار') ||
             n===norm('معرف المسار') ||
             n===norm('عرض') ||
             n===norm('إغلاق') ||
             n===norm('اغلاق');
    };

    // لا نعتمد على ترتيب الأعمدة لأن الجدول RTL وقد يكون ترتيب DOM عكس العرض المرئي.
    // في كل صف بيانات: عرض الشارع رقم (مثل 8)، واسم الشارع نص.
    for(const table of modal.querySelectorAll('table')){
      let rows=[...table.querySelectorAll('tbody tr')];
      if(!rows.length){
        const all=[...table.querySelectorAll('tr')];
        rows=all.slice(1);
      }

      for(const tr of rows){
        const cells=[...tr.children]
          .map(x=>rawNorm(x.innerText||x.textContent||''))
          .filter(Boolean);

        if(!cells.length)continue;

        // استبعد الخلايا الرقمية (عرض الشارع) والعناوين/الأزرار،
        // وخذ الخلية النصية كاسم شارع.
        const textual=cells.filter(v=>!isNumberLike(v) && !badText(v));

        // إذا كان الصف يحوي بالضبط قيمة نصية واحدة، فهي اسم الشارع.
        if(textual.length===1){
          names.push(textual[0]);
          continue;
        }

        // إذا ظهرت أكثر من قيمة بسبب RTL/مكونات داخلية، فضّل النص العربي الأطول.
        if(textual.length>1){
          const ranked=[...textual].sort((a,b)=>{
            const ar=(a.match(/[\u0600-\u06FF]/g)||[]).length;
            const br=(b.match(/[\u0600-\u06FF]/g)||[]).length;
            if(br!==ar)return br-ar;
            return b.length-a.length;
          });
          if(ranked[0])names.push(ranked[0]);
        }
      }
    }

    // fallback نصي: نقرأ السطور بعد العنوان ونستبعد الأرقام وعرض الشارع.
    if(!names.length){
      const lines=(modal.innerText||'').split(/\n+/).map(rawNorm).filter(Boolean);
      for(const v of lines){
        if(isNumberLike(v) || badText(v))continue;
        // تجاهل معرّف المسار الطويل
        if(/^PRMT-/i.test(v) || /^[A-Z0-9-]{12,}$/i.test(v))continue;
        // أسماء الشوارع غالباً نصوص عربية قصيرة/متوسطة
        if(/[\u0600-\u06FF]/.test(v) && v.length<120)names.push(v);
      }
    }

    return [...new Set(names.map(rawNorm).filter(Boolean))];
  }

  function extractAttendingEntities(){
    const results=[];
    const cleanEntity=v=>rawNorm(v||'')
      .replace(/^(الجهات الحاضرة|الجهة الحاضرة|اسم الجهة|الجهة)\s*[:：-]?\s*/,'')
      .trim();

    const bad=v=>{
      const n=norm(v);
      return !n ||
        n===norm('بيانات رفع الحظر') ||
        n===norm('الجهات الحاضرة') ||
        n===norm('الجهة الحاضرة') ||
        n===norm('اسم الجهة') ||
        n===norm('الجهة') ||
        n===norm('عرض') ||
        n===norm('تحميل') ||
        n===norm('مرفقات') ||
        n===norm('إضافة') ||
        n===norm('اضافة');
    };

    const section=findSectionContainer('بيانات رفع الحظر');

    // 1) الحقل الصريح إن وجد داخل القسم
    if(section){
      const explicit=findFieldValue(
        ['الجهات الحاضرة','الجهة الحاضرة','الجهات المشاركة','الجهات المشاركة في رفع الحظر'],
        section
      );
      if(explicit && !bad(explicit))results.push(cleanEntity(explicit));
    }

    // 2) الجداول داخل "بيانات رفع الحظر"
    if(section){
      for(const table of section.querySelectorAll('table')){
        const headers=[...table.querySelectorAll('thead th,thead td')].map(x=>rawNorm(x.innerText||x.textContent||''));
        let idx=headers.findIndex(h=>
          norm(h).includes(norm('الجهات الحاضرة')) ||
          norm(h).includes(norm('الجهة الحاضرة')) ||
          norm(h)===norm('اسم الجهة') ||
          norm(h)===norm('الجهة')
        );

        let rows=[...table.querySelectorAll('tbody tr')];
        if(!rows.length){
          const all=[...table.querySelectorAll('tr')];
          rows=all.slice(1);
        }

        if(idx>=0){
          for(const tr of rows){
            const cells=[...tr.children].map(x=>rawNorm(x.innerText||x.textContent||''));
            const v=cleanEntity(cells[idx]||'');
            if(v && !bad(v))results.push(v);
          }
        }else{
          // fallback: صفوف قد تكون "اسم جهة | حاضر/نعم"
          for(const tr of rows){
            const cells=[...tr.children].map(x=>rawNorm(x.innerText||x.textContent||'')).filter(Boolean);
            if(!cells.length)continue;
            const textual=cells.filter(v=>!bad(v) && !/^(نعم|لا|حاضر|غير حاضر|تم|—|-|\d+)$/i.test(v));
            if(textual.length===1)results.push(cleanEntity(textual[0]));
          }
        }
      }
    }

    // 3) بطاقات/قوائم داخل القسم
    if(section && !results.length){
      const labels=[...section.querySelectorAll('label,span,strong,b,p,div,td,dt')];
      for(const el of labels){
        const t=rawNorm(el.innerText||el.textContent||'');
        if(!/الجهات الحاضرة|الجهة الحاضرة|اسم الجهة|الجهة/.test(t))continue;

        const parent=el.parentElement;
        if(!parent)continue;
        const kids=[...parent.children];
        const i=kids.indexOf(el);
        for(let j=i+1;j<kids.length;j++){
          const v=cleanEntity(kids[j].innerText||kids[j].textContent||'');
          if(v && !bad(v))results.push(v);
        }
      }
    }

    // 4) fallback نصي داخل القسم: نقرأ الأسطر بعد عنوان "الجهات الحاضرة"
    if(section && !results.length){
      const lines=(section.innerText||section.textContent||'')
        .split(/\n+/).map(rawNorm).filter(Boolean);

      const anchors=['الجهات الحاضرة','الجهة الحاضرة','الجهات المشاركة'];
      let idx=lines.findIndex(x=>anchors.some(a=>norm(x)===norm(a)));
      if(idx>=0){
        for(let i=idx+1;i<lines.length;i++){
          const v=cleanEntity(lines[i]);
          if(bad(v))continue;
          if(/^(مرفقات|ملاحظات|تاريخ|رقم|حالة|سبب|اعتماد|إغلاق|اغلاق)/.test(v))break;
          if(v.length>1 && !/^\d+$/.test(v))results.push(v);
        }
      }
    }

    // 5) fallback أوسع: إذا "بيانات رفع الحظر" عبارة عن accordion ولم يحتوِ
    // الحقل داخل container واضح، ابحث في كامل الصفحة عن label ثم القيمة التالية.
    if(!results.length){
      const explicit=findFieldValue(['الجهات الحاضرة','الجهة الحاضرة','الجهات المشاركة']);
      if(explicit && !bad(explicit))results.push(cleanEntity(explicit));
    }

    // إزالة التكرارات والمحارف الزائدة
    return [...new Set(results.map(cleanEntity).filter(v=>v && !bad(v)))];
  }


  function findBanSection(){
    const heading=deepAll('div,span,h1,h2,h3,h4,h5,h6,p,strong,b')
      .find(el=>visible(el) && norm(rawNorm(el.innerText||el.textContent||''))===norm('بيانات رفع الحظر'));
    if(!heading)return null;

    let box=heading;
    for(let i=0;i<7 && box;i++,box=box.parentElement){
      const txt=norm(box.innerText||box.textContent||'');
      if(txt.includes(norm('بيانات رفع الحظر')) && box.querySelector?.('table'))return box;
    }
    return heading.parentElement||null;
  }

  function findActionCellButtonInRow(tr){
    if(!tr)return null;
    const cells=[...tr.querySelectorAll(':scope > td,:scope > th')];
    const actionCell=cells[cells.length-1]||tr.lastElementChild;
    if(!actionCell)return null;

    const candidates=[...actionCell.querySelectorAll('button,a,[role="button"],svg,mat-icon,.mat-icon,.material-icons,span,div')]
      .filter(visible);

    const explicit=candidates.find(el=>{
      const t=norm(rawNorm(el.innerText||el.textContent||el.getAttribute?.('aria-label')||el.title||''));
      const cls=String(el.className||'').toLowerCase();
      return t==='...' || t==='⋯' ||
             /more_vert|more_horiz|المزيد|خيارات|إجراء|اجراء/.test(t) ||
             /more|ellipsis|menu|dropdown/.test(cls);
    });
    if(explicit)return explicit.closest?.('button,a,[role="button"]')||explicit;

    const pointer=candidates.find(el=>{
      const st=getComputedStyle(el);
      return st.cursor==='pointer' || typeof el.onclick==='function' || el.hasAttribute?.('onclick');
    });
    if(pointer)return pointer.closest?.('button,a,[role="button"]')||pointer;

    const r=actionCell.getBoundingClientRect();
    if(r.width>0 && r.height>0){
      const hit=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);
      if(hit && actionCell.contains(hit))return hit.closest?.('button,a,[role="button"]')||hit;
    }
    return actionCell;
  }

  function findBanActionByActionsColumn(section){
    if(!section)return null;

    // القاعدة من واجهة المنصة:
    // رأس العمود اسمه "الإجراءات"، والثلاث نقاط تكون في نفس العمود أسفل الكلمة مباشرة.
    const tables=[...section.querySelectorAll('table')];

    for(const table of tables){
      const headerCells=[...table.querySelectorAll('thead th,thead td')];
      const headers=headerCells.map(x=>rawNorm(x.innerText||x.textContent||''));

      let actionIdx=headers.findIndex(h=>
        norm(h)===norm('الإجراءات') ||
        norm(h)===norm('الاجراءات') ||
        norm(h).includes(norm('الإجراءات')) ||
        norm(h).includes(norm('الاجراءات'))
      );

      if(actionIdx<0)continue;

      let rows=[...table.querySelectorAll('tbody tr')];
      if(!rows.length){
        const all=[...table.querySelectorAll('tr')];
        rows=all.slice(1);
      }

      for(const tr of rows){
        const cells=[...tr.children];
        const cell=cells[actionIdx];
        if(!cell)continue;

        // أولاً: ابحث داخل خلية "الإجراءات" فقط.
        const candidates=[...cell.querySelectorAll('button,a,[role="button"],svg,mat-icon,.mat-icon,.material-icons,span,div')]
          .filter(visible);

        const explicit=candidates.find(el=>{
          const t=norm(rawNorm(el.innerText||el.textContent||el.getAttribute?.('aria-label')||el.title||''));
          const cls=String(el.className||'').toLowerCase();
          return t==='...' || t==='⋯' ||
                 /more_vert|more_horiz|المزيد|خيارات|إجراء|اجراء/.test(t) ||
                 /more|ellipsis|menu|dropdown/.test(cls);
        });
        if(explicit){
          return explicit.closest?.('button,a,[role="button"]')||explicit;
        }

        const pointer=candidates.find(el=>{
          const st=getComputedStyle(el);
          return st.cursor==='pointer' || typeof el.onclick==='function' || el.hasAttribute?.('onclick');
        });
        if(pointer){
          return pointer.closest?.('button,a,[role="button"]')||pointer;
        }

        // fallback: اضغط منتصف خلية الإجراءات نفسها.
        const r=cell.getBoundingClientRect();
        if(r.width>0 && r.height>0){
          const hit=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);
          if(hit && cell.contains(hit)){
            return hit.closest?.('button,a,[role="button"]')||hit;
          }
          return cell;
        }
      }
    }

    return null;
  }


  function findBanDetailsDialog(){
    const dialogs=deepAll('[role="dialog"],.modal,.mat-dialog-container,.cdk-overlay-pane,dialog,.modal-content,.drawer,.offcanvas')
      .filter(visible);
    return dialogs.find(el=>{
      const t=norm(el.innerText||el.textContent||'');
      return t.includes(norm('بيانات الحظر')) &&
             (t.includes(norm('مشرف الحظر')) || t.includes(norm('رقم الجوال')));
    }) || null;
  }

  function extractBanSupervisorFromDialog(dialog){
    if(!dialog)return '';
    const txt=rawNorm(dialog.innerText||dialog.textContent||'');

    let m=txt.match(/مشرف\s+الحظر\s*[:：-]?\s*(.+?)(?=\s+رقم\s+الجوال\s*[:：-]?|\s+الجوال\s*[:：-]?|$)/i);
    if(m && rawNorm(m[1]))return rawNorm(m[1]);

    const labels=[...dialog.querySelectorAll('label,span,div,p,strong,b,td,dt')];
    for(const el of labels){
      const t=norm(rawNorm(el.innerText||el.textContent||''));
      if(t!==norm('مشرف الحظر'))continue;
      const parent=el.parentElement;
      if(parent){
        const children=[...parent.children];
        const idx=children.indexOf(el);
        for(let i=idx+1;i<children.length;i++){
          const v=rawNorm(children[i].innerText||children[i].textContent||'');
          if(v && norm(v)!==norm('مشرف الحظر') && !norm(v).includes(norm('رقم الجوال')))return v;
        }
      }
    }
    return '';
  }

  async function closeBanDetailsDialog(dialog){
    if(!dialog)return;
    const candidates=[...dialog.querySelectorAll('button,a,[role="button"],span,div')].filter(visible);
    let close=candidates.find(el=>{
      const t=norm(rawNorm(el.innerText||el.textContent||el.getAttribute?.('aria-label')||el.title||''));
      return t==='×' || t==='x' || t===norm('إغلاق') || t===norm('اغلاق');
    });
    if(close){
      try{hardClick(close.closest?.('button,a,[role="button"]')||close);}catch{}
      for(let i=0;i<8;i++){await sleep(150);if(!visible(dialog))break;}
    }
  }


  async function ensureBanSectionExpanded(){
    const matches=deepAll('div,span,h1,h2,h3,h4,h5,h6,p,strong,b,button,[role="button"]')
      .filter(visible)
      .filter(el=>norm(rawNorm(el.innerText||el.textContent||''))===norm('بيانات رفع الحظر'));

    if(!matches.length)return {exists:false,heading:null};

    // اختر العنصر الأقرب كرأس القسم، واضغطه إن كان قابلًا للنقر أو له عنصر أب قابل للنقر.
    const heading=matches[0];
    let clicker=heading.closest?.('button,[role="button"],mat-expansion-panel-header,.mat-expansion-panel-header')||heading;
    try{
      const st=getComputedStyle(clicker);
      const isClickable=clicker.tagName==='BUTTON' || clicker.getAttribute?.('role')==='button' ||
                        st.cursor==='pointer' || typeof clicker.onclick==='function';
      if(isClickable){
        hardClick(clicker);
        await sleep(450);
      }
    }catch{}
    return {exists:true,heading};
  }

  function findBanTableByHeading(heading){
    // أولاً: اصعد من عنوان "بيانات رفع الحظر" حتى تجد container يحوي جدولاً.
    let box=heading;
    for(let i=0;i<9 && box;i++,box=box.parentElement){
      const tables=[...box.querySelectorAll?.('table')||[]];
      if(tables.length){
        // فضّل الجدول الذي يحتوي "رقم الطلب" أو "الإجراءات".
        const preferred=tables.find(t=>{
          const txt=norm(t.innerText||t.textContent||'');
          return txt.includes(norm('الإجراءات')) ||
                 txt.includes(norm('الاجراءات')) ||
                 txt.includes(norm('رقم الطلب'));
        });
        return preferred||tables[0];
      }
    }

    // fallback عالمي: أي جدول يحتوي رؤوس بيانات رفع الحظر المعروفة.
    for(const t of deepAll('table')){
      const txt=norm(t.innerText||t.textContent||'');
      if((txt.includes(norm('رقم الطلب')) || txt.includes(norm('اسم الجهة المالكة'))) &&
         (txt.includes(norm('الإجراءات')) || txt.includes(norm('الاجراءات')))){
        return t;
      }
    }
    return null;
  }

  function findActionTargetByGeometry(table){
    if(!table)return null;

    // ابحث عن رأس "الإجراءات" نفسه بصرف النظر عن ترتيب DOM/RTL.
    const headerEls=[...table.querySelectorAll('thead th,thead td,th')].filter(visible);
    const actionHeader=headerEls.find(h=>{
      const t=norm(rawNorm(h.innerText||h.textContent||''));
      return t===norm('الإجراءات') || t===norm('الاجراءات') ||
             t.includes(norm('الإجراءات')) || t.includes(norm('الاجراءات'));
    });
    if(!actionHeader)return null;

    const hr=actionHeader.getBoundingClientRect();
    const hx=hr.left+hr.width/2;

    let rows=[...table.querySelectorAll('tbody tr')].filter(visible);
    if(!rows.length){
      const all=[...table.querySelectorAll('tr')].filter(visible);
      rows=all.filter(r=>r!==actionHeader.closest('tr'));
    }
    if(!rows.length)return null;

    const row=rows[0];
    const cells=[...row.querySelectorAll(':scope > td,:scope > th')].filter(visible);
    if(!cells.length)return null;

    // اختر الخلية الواقعة عمودياً تحت مركز رأس "الإجراءات".
    let cell=cells[0], best=Infinity;
    for(const c of cells){
      const r=c.getBoundingClientRect();
      const cx=r.left+r.width/2;
      const d=Math.abs(cx-hx);
      if(d<best){best=d;cell=c;}
    }

    // ابحث عن أي عنصر قابل للنقر داخل هذه الخلية.
    const candidates=[...cell.querySelectorAll('button,a,[role="button"],svg,mat-icon,.mat-icon,.material-icons,span,div')]
      .filter(visible);

    const explicit=candidates.find(el=>{
      const t=norm(rawNorm(el.innerText||el.textContent||el.getAttribute?.('aria-label')||el.title||''));
      const cls=String(el.className||'').toLowerCase();
      return t==='...' || t==='⋯' ||
             /more_vert|more_horiz|المزيد|خيارات|إجراء|اجراء/.test(t) ||
             /ellipsis|more|menu|dropdown/.test(cls);
    });
    if(explicit)return {target:explicit.closest?.('button,a,[role="button"]')||explicit,cell,header:actionHeader};

    const pointer=candidates.find(el=>{
      const st=getComputedStyle(el);
      return st.cursor==='pointer' || typeof el.onclick==='function' || el.hasAttribute?.('onclick');
    });
    if(pointer)return {target:pointer.closest?.('button,a,[role="button"]')||pointer,cell,header:actionHeader};

    // fallback: نفس خلية الإجراءات.
    return {target:cell,cell,header:actionHeader};
  }

  function findAnyVisibleShowMenu(){
    // القوائم المنبثقة قد تضاف إلى body خارج القسم.
    const els=deepAll('button,a,[role="menuitem"],[role="option"],li,span,div')
      .filter(visible)
      .filter(el=>norm(rawNorm(el.innerText||el.textContent||''))===norm('عرض'));

    // فضّل العناصر الموجودة داخل overlay/menu.
    const preferred=els.find(el=>{
      let p=el;
      for(let i=0;i<5&&p;i++,p=p.parentElement){
        const cls=String(p.className||'').toLowerCase();
        const role=p.getAttribute?.('role')||'';
        if(/overlay|menu|dropdown|popover/.test(cls) || role==='menu')return true;
      }
      return false;
    });
    return preferred||els[els.length-1]||null;
  }

  function findSupervisorAnywhere(){
    // بعد الضغط على "عرض" قد تظهر لوحة جانبية وليست dialog.
    const all=deepAll('body *').filter(visible);
    for(const el of all){
      const t=rawNorm(el.innerText||el.textContent||'');
      if(!t || !norm(t).includes(norm('مشرف الحظر')))continue;

      // التقط النص من نفس العنصر إذا كان بالشكل: "مشرف الحظر: فلان رقم الجوال: ..."
      let m=t.match(/مشرف\s+الحظر\s*[:：-]?\s*(.+?)(?=\s+رقم\s+الجوال\s*[:：-]?|\s+الجوال\s*[:：-]?|$)/i);
      if(m && rawNorm(m[1]))return rawNorm(m[1]);

      // أو من نفس الأب/الإخوة.
      const parent=el.parentElement;
      if(parent){
        const pt=rawNorm(parent.innerText||parent.textContent||'');
        m=pt.match(/مشرف\s+الحظر\s*[:：-]?\s*(.+?)(?=\s+رقم\s+الجوال\s*[:：-]?|\s+الجوال\s*[:：-]?|$)/i);
        if(m && rawNorm(m[1]))return rawNorm(m[1]);
      }
    }
    return '';
  }


  function findBanDotsDirectly(){
    // ابحث عن عنصر "..." أو "⋯" في الجزء المرتبط ببيانات رفع الحظر.
    const headings=deepAll('div,span,h1,h2,h3,h4,h5,h6,p,strong,b')
      .filter(visible)
      .filter(el=>norm(rawNorm(el.innerText||el.textContent||''))===norm('بيانات رفع الحظر'));

    if(!headings.length)return null;

    // اصعد لمجال يحتوي العنوان والجدول، ثم ابحث عن الثلاث نقاط داخله.
    for(const heading of headings){
      let box=heading;
      for(let level=0; level<10 && box; level++, box=box.parentElement){
        const txt=norm(box.innerText||box.textContent||'');
        if(!txt.includes(norm('بيانات رفع الحظر')))continue;

        const nodes=[...box.querySelectorAll?.('button,a,[role="button"],span,div,svg,mat-icon,.mat-icon,.material-icons')||[]]
          .filter(visible);

        // أولوية قصوى للنص المرئي "..." كما في الصورة.
        let dots=nodes.find(el=>{
          const t=rawNorm(el.innerText||el.textContent||el.getAttribute?.('aria-label')||el.title||'');
          return t==='...' || t==='⋯' || t==='•••';
        });
        if(dots)return dots.closest?.('button,a,[role="button"]')||dots;

        // ثم أيقونات more/menu داخل نفس المنطقة.
        dots=nodes.find(el=>{
          const t=norm(rawNorm(el.innerText||el.textContent||el.getAttribute?.('aria-label')||el.title||''));
          const cls=String(el.className||'').toLowerCase();
          return /more_vert|more_horiz|المزيد|خيارات/.test(t) ||
                 /more|ellipsis|menu/.test(cls);
        });
        if(dots)return dots.closest?.('button,a,[role="button"]')||dots;

        // إذا وجدنا جدول بيانات رفع الحظر، ركز على صف البيانات نفسه وابحث عن ...
        const tables=[...box.querySelectorAll?.('table')||[]];
        for(const table of tables){
          const tableText=norm(table.innerText||table.textContent||'');
          if(!tableText.includes(norm('رقم الطلب')) && !tableText.includes(norm('الإجراءات')))continue;
          const rows=[...table.querySelectorAll('tbody tr')].filter(visible);
          for(const tr of rows){
            const rowNodes=[...tr.querySelectorAll('button,a,[role="button"],span,div,svg,mat-icon,.mat-icon,.material-icons')]
              .filter(visible);
            const rowDots=rowNodes.find(el=>{
              const t=rawNorm(el.innerText||el.textContent||el.getAttribute?.('aria-label')||el.title||'');
              return t==='...' || t==='⋯' || t==='•••';
            });
            if(rowDots)return rowDots.closest?.('button,a,[role="button"]')||rowDots;
          }
        }
      }
    }
    return null;
  }

  function readBanSupervisorFromVisiblePage(){
    const text=rawNorm(deepText());

    // القاعدة المطلوبة: ابحث عن "مشرف الحظر:" وخذ الاسم الذي يليها
    // وتوقف قبل رقم الجوال أو أي حقل تالٍ.
    const patterns=[
      /مشرف\s*الحظر\s*[:：]?\s*([^\n\r|،]+?)(?=\s+رقم\s*الجوال|رقم\s*الجوال|$)/u,
      /مشرف\s*الحظر\s*[:：]?\s*([^\n\r|،]{2,80})/u
    ];

    for(const rx of patterns){
      const m=text.match(rx);
      if(m && m[1]){
        const name=rawNorm(m[1])
          .replace(/\s+/g,' ')
          .replace(/[:：]+$/,'')
          .trim();
        if(name && !/رقم\s*الجوال/u.test(name))return name;
      }
    }

    // fallback بعلاقة label + العنصر المجاور.
    const labels=deepAll('div,span,p,label,strong,b,td,th').filter(visible);
    for(const el of labels){
      const t=rawNorm(el.innerText||el.textContent||'');
      if(!/مشرف\s*الحظر/u.test(t))continue;

      const direct=t.match(/مشرف\s*الحظر\s*[:：]?\s*(.+)/u);
      if(direct?.[1]){
        const val=rawNorm(direct[1]).split(/رقم\s*الجوال/u)[0].trim();
        if(val)return val;
      }

      const parent=el.parentElement;
      if(parent){
        const pt=rawNorm(parent.innerText||parent.textContent||'');
        const m=pt.match(/مشرف\s*الحظر\s*[:：]?\s*(.+?)(?=\s+رقم\s*الجوال|$)/u);
        if(m?.[1])return rawNorm(m[1]).trim();
      }
    }
    return '';
  }

  function findBanActionsGeometry(){
    // حدد عنوان "بيانات رفع الحظر"
    const heading=deepAll('div,span,h1,h2,h3,h4,h5,h6,p,strong,b')
      .filter(visible)
      .find(el=>norm(rawNorm(el.innerText||el.textContent||''))===norm('بيانات رفع الحظر'));
    if(!heading)return null;

    // ابحث عن جدول قريب يحتوي رأس "الإجراءات"
    let tables=[];
    let box=heading;
    for(let i=0;i<10 && box;i++,box=box.parentElement){
      tables=[...box.querySelectorAll?.('table')||[]];
      if(tables.length)break;
    }
    if(!tables.length)tables=deepAll('table');

    let table=null, actionHeader=null;
    for(const t of tables){
      const headers=[...t.querySelectorAll('thead th,thead td,th')].filter(visible);
      const h=headers.find(el=>{
        const tx=norm(rawNorm(el.innerText||el.textContent||''));
        return tx===norm('الإجراءات') || tx===norm('الاجراءات') ||
               tx.includes(norm('الإجراءات')) || tx.includes(norm('الاجراءات'));
      });
      if(h){
        table=t;
        actionHeader=h;
        break;
      }
    }
    if(!table||!actionHeader)return null;

    let rows=[...table.querySelectorAll('tbody tr')].filter(visible);
    if(!rows.length){
      const headerRow=actionHeader.closest('tr');
      rows=[...table.querySelectorAll('tr')].filter(r=>visible(r)&&r!==headerRow);
    }
    if(!rows.length)return null;

    const row=rows[0];
    const hr=actionHeader.getBoundingClientRect();
    const rr=row.getBoundingClientRect();
    const x=hr.left+hr.width/2;
    const y=rr.top+rr.height/2;

    // العنصر الموجود فعلياً أسفل كلمة "الإجراءات"
    const hit=document.elementFromPoint(x,y);

    // كذلك حدد الخلية التي تغطي هذا الموضع
    let cell=null;
    for(const c of [...row.querySelectorAll(':scope > td,:scope > th')].filter(visible)){
      const r=c.getBoundingClientRect();
      if(x>=r.left && x<=r.right){
        cell=c;
        break;
      }
    }

    return {table,actionHeader,row,cell,hit,x,y};
  }

  function clickBanActionsByGeometry(info){
    if(!info)return false;
    const {x,y,hit,cell}=info;
    let target=hit||cell;
    if(!target)return false;

    // إذا وقع hit على span/svg داخلي، صعد لأقرب عنصر قابل للنقر إن وجد.
    const clickable=target.closest?.('button,a,[role="button"],[tabindex]')||target;
    try{clickable.scrollIntoView({block:'center',inline:'center'});}catch{}

    // انقر في الإحداثي نفسه الذي يقع تحت "الإجراءات" مباشرة.
    for(const type of ['pointerdown','mousedown','pointerup','mouseup','click']){
      try{
        const C=type.startsWith('pointer')?PointerEvent:MouseEvent;
        (document.elementFromPoint(x,y)||clickable).dispatchEvent(new C(type,{
          bubbles:true,cancelable:true,clientX:x,clientY:y,
          button:0,buttons:type.includes('down')?1:0
        }));
      }catch{}
    }
    try{clickable.click();}catch{}
    return true;
  }


  function visibleShowCandidates(){
    return deepAll('button,a,[role="menuitem"],[role="option"],li,span,div')
      .filter(visible)
      .filter(el=>norm(rawNorm(el.innerText||el.textContent||''))===norm('عرض'));
  }

  function elementKey(el){
    if(!el)return '';
    const r=el.getBoundingClientRect();
    return [
      el.tagName,
      String(el.className||''),
      Math.round(r.left),Math.round(r.top),Math.round(r.width),Math.round(r.height)
    ].join('|');
  }

  function findNewShowFromBanMenu(beforeKeys, actionInfo){
    const now=visibleShowCandidates();

    // 1) أولوية لعنصر "عرض" ظهر بعد الضغط على نقاط رفع الحظر.
    const fresh=now.filter(el=>!beforeKeys.has(elementKey(el)));
    const choose=list=>{
      if(!list.length)return null;

      // فضّل العناصر داخل overlay/menu/dropdown.
      let p=list.find(el=>{
        let x=el;
        for(let i=0;i<6 && x;i++,x=x.parentElement){
          const cls=String(x.className||'').toLowerCase();
          const role=x.getAttribute?.('role')||'';
          if(/cdk-overlay|overlay|mat-menu|menu|dropdown|popover/.test(cls) || role==='menu')return true;
        }
        return false;
      });
      if(p)return p;

      // وإلا خذ الأقرب لموضع زر الإجراءات.
      if(actionInfo?.x!=null && actionInfo?.y!=null){
        return [...list].sort((a,b)=>{
          const ar=a.getBoundingClientRect(), br=b.getBoundingClientRect();
          const ad=Math.hypot(ar.left+ar.width/2-actionInfo.x, ar.top+ar.height/2-actionInfo.y);
          const bd=Math.hypot(br.left+br.width/2-actionInfo.x, br.top+br.height/2-actionInfo.y);
          return ad-bd;
        })[0];
      }
      return list[list.length-1];
    };

    return choose(fresh);
  }

  function banDetailsVisible(){
    // النجاح الحقيقي ليس مجرد الضغط على "عرض"؛ يجب أن تظهر تفاصيل الحظر نفسها.
    const text=norm(rawNorm(deepText()));
    return text.includes(norm('بيانات الحظر')) &&
           text.includes(norm('مشرف الحظر'));
  }

  async function clickMenuItem(el){
    if(!el)return false;
    const target=el.closest?.('button,a,[role="menuitem"],[role="option"],li')||el;
    try{target.scrollIntoView({block:'nearest',inline:'nearest'});}catch{}
    await sleep(80);
    const r=target.getBoundingClientRect();
    const x=r.left+r.width/2, y=r.top+r.height/2;

    const real=await realChromeClick(x,y);
    if(real?.ok)return true;

    try{target.click();return true;}catch{}
    return false;
  }

  // v0.26.76: a CDP click that never acknowledges (hidden/background tab, detached
  // debugger, restarted service worker) used to leave this promise pending forever,
  // freezing the whole Center-prime routine. Callers already fall back to a DOM click
  // when the result is not ok.
  const CDP_CLICK_TIMEOUT_MS=6000;
  async function realChromeClick(x,y){
    return await new Promise(resolve=>{
      let settled=false,timer=null;
      const finish=value=>{if(settled)return;settled=true;clearTimeout(timer);resolve(value);};
      timer=setTimeout(()=>finish({ok:false,error:'CDP_CLICK_TIMEOUT'}),CDP_CLICK_TIMEOUT_MS);
      try{
        chrome.runtime.sendMessage({type:'CDP_CLICK',x,y},resp=>finish(resp||{ok:false}));
      }catch(e){
        finish({ok:false,error:String(e?.message||e)});
      }
    });
  }


  async function realChromeWheel(x,y,deltaY=140){
    return await new Promise(resolve=>{
      try{
        chrome.runtime.sendMessage({type:'CDP_WHEEL',x,y,deltaY},resp=>resolve(resp||{ok:false}));
      }catch(e){
        resolve({ok:false,error:String(e?.message||e)});
      }
    });
  }


  function getBanActionsHeader(){
    const headings=deepAll('div,span,h1,h2,h3,h4,h5,h6,p,strong,b')
      .filter(visible)
      .filter(el=>norm(rawNorm(el.innerText||el.textContent||''))===norm('بيانات رفع الحظر'));
    if(!headings.length)return null;

    // اختر عنوان القسم الظاهر الأقرب لأسفل الصفحة (القسم الفعلي في تفاصيل الرخصة).
    const heading=[...headings].sort((a,b)=>
      b.getBoundingClientRect().top-a.getBoundingClientRect().top
    )[0];
    const hr=heading.getBoundingClientRect();

    // اختر فقط الجدول الواقع مباشرة أسفل عنوان "بيانات رفع الحظر"
    // والذي يحمل أعمدة هذا القسم تحديداً.
    const candidates=deepAll('table').filter(visible).map(table=>{
      const r=table.getBoundingClientRect();
      const txt=norm(table.innerText||table.textContent||'');
      const valid =
        txt.includes(norm('رقم الطلب')) &&
        txt.includes(norm('نوع الحظر')) &&
        (txt.includes(norm('الإجراءات')) || txt.includes(norm('الاجراءات')));
      const below=r.top>=hr.bottom-5;
      return {table,r,valid,below,distance:Math.max(0,r.top-hr.bottom)};
    }).filter(x=>x.valid&&x.below);

    if(!candidates.length)return null;
    candidates.sort((a,b)=>a.distance-b.distance);
    const table=candidates[0].table;

    const headers=[...table.querySelectorAll('thead th,thead td,th')].filter(visible);
    const actionHeader=headers.find(el=>{
      const t=norm(rawNorm(el.innerText||el.textContent||''));
      return t===norm('الإجراءات') || t===norm('الاجراءات');
    });
    return actionHeader||null;
  }

  function getBanActionRowGeometry(){
    const header=getBanActionsHeader();
    if(!header)return null;

    const table=header.closest('table');
    if(!table)return null;

    let rows=[...table.querySelectorAll('tbody tr')].filter(visible);
    if(!rows.length){
      const headerRow=header.closest('tr');
      rows=[...table.querySelectorAll('tr')].filter(r=>visible(r)&&r!==headerRow);
    }
    if(!rows.length)return null;

    const row=rows[0];
    const hr=header.getBoundingClientRect();
    const rr=row.getBoundingClientRect();

    const cells=[...row.querySelectorAll(':scope > td,:scope > th')].filter(visible);
    let cell=null;
    for(const c of cells){
      const r=c.getBoundingClientRect();
      if((hr.left+hr.width/2)>=r.left && (hr.left+hr.width/2)<=r.right){
        cell=c; break;
      }
    }
    if(!cell && cells.length){
      cell=[...cells].sort((a,b)=>{
        const ar=a.getBoundingClientRect(), br=b.getBoundingClientRect();
        const hx=hr.left+hr.width/2;
        return Math.abs((ar.left+ar.width/2)-hx)-Math.abs((br.left+br.width/2)-hx);
      })[0];
    }

    return {
      header,table,row,cell,
      x:hr.left+hr.width/2,
      y:rr.top+rr.height/2
    };
  }


  async function focusAndResolveBanTable(){
    // 1) ابحث عن عنوان "بيانات رفع الحظر" نفسه.
    const headings=deepAll('div,span,h1,h2,h3,h4,h5,h6,p,strong,b')
      .filter(visible)
      .filter(el=>norm(rawNorm(el.innerText||el.textContent||''))===norm('بيانات رفع الحظر'));

    if(!headings.length){
      return {ok:false,stage:'ban-heading-not-found'};
    }

    // اختر العنوان الأقرب للقسم الفعلي في أسفل صفحة التفاصيل.
    let heading=[...headings].sort((a,b)=>
      b.getBoundingClientRect().top-a.getBoundingClientRect().top
    )[0];

    // 2) انزل إلى القسم فعلياً وانتظر استقرار الصفحة.
    try{
      heading.scrollIntoView({behavior:'auto',block:'center',inline:'nearest'});
    }catch{}
    await sleep(700);

    // أعد جلب العنوان بعد التمرير لأن DOM/الموقع قد يتغير.
    const headings2=deepAll('div,span,h1,h2,h3,h4,h5,h6,p,strong,b')
      .filter(visible)
      .filter(el=>norm(rawNorm(el.innerText||el.textContent||''))===norm('بيانات رفع الحظر'));
    if(headings2.length){
      heading=[...headings2].sort((a,b)=>
        Math.abs(a.getBoundingClientRect().top-window.innerHeight/2)-
        Math.abs(b.getBoundingClientRect().top-window.innerHeight/2)
      )[0];
    }

    // 3) لا نستخدم موضع المعايرة الآن. أولاً نحدد الجدول الصحيح.
    const hr=heading.getBoundingClientRect();
    const candidates=deepAll('table').filter(visible).map(table=>{
      const r=table.getBoundingClientRect();
      const txt=norm(rawNorm(table.innerText||table.textContent||''));
      const correct =
        txt.includes(norm('رقم الطلب')) &&
        txt.includes(norm('نوع الحظر')) &&
        (txt.includes(norm('الإجراءات')) || txt.includes(norm('الاجراءات')));
      return {
        table,r,correct,
        distance:Math.abs(r.top-hr.bottom)
      };
    }).filter(x=>x.correct);

    if(!candidates.length){
      return {ok:false,stage:'ban-table-not-found'};
    }

    candidates.sort((a,b)=>a.distance-b.distance);
    const table=candidates[0].table;

    // 4) اجعل الجدول نفسه في وسط الشاشة.
    try{
      table.scrollIntoView({behavior:'auto',block:'center',inline:'nearest'});
    }catch{}
    await sleep(500);

    // 5) أعد تحديد الجدول والرأس والصف بعد التمرير النهائي.
    const headers=[...table.querySelectorAll('thead th,thead td,th')].filter(visible);
    const actionHeader=headers.find(el=>{
      const t=norm(rawNorm(el.innerText||el.textContent||''));
      return t===norm('الإجراءات') || t===norm('الاجراءات');
    });
    if(!actionHeader){
      return {ok:false,stage:'actions-header-not-found',table};
    }

    let rows=[...table.querySelectorAll('tbody tr')].filter(visible);
    if(!rows.length){
      const hrow=actionHeader.closest('tr');
      rows=[...table.querySelectorAll('tr')].filter(r=>visible(r)&&r!==hrow);
    }
    if(!rows.length){
      return {ok:false,stage:'ban-row-not-found',table,actionHeader};
    }

    const row=rows[0];
    const hr2=actionHeader.getBoundingClientRect();
    const hx=hr2.left+hr2.width/2;

    const cells=[...row.querySelectorAll(':scope > td,:scope > th')].filter(visible);
    if(!cells.length){
      return {ok:false,stage:'actions-cell-not-found',table,actionHeader,row};
    }

    let cell=[...cells].sort((a,b)=>{
      const ar=a.getBoundingClientRect(), br=b.getBoundingClientRect();
      return Math.abs((ar.left+ar.width/2)-hx)-Math.abs((br.left+br.width/2)-hx);
    })[0];

    return {
      ok:true,
      stage:'resolved',
      heading,table,actionHeader,row,cell
    };
  }

  async function clickBanDotsByMeasuredOffset(){
    // مهم: بعد إغلاق نافذة الشوارع لا نستخدم أي إحداثيات قديمة.
    // نعود أولاً إلى "بيانات رفع الحظر"، ثم نحدد الجدول والرأس والخلية من جديد.
    const resolved=await focusAndResolveBanTable();
    if(!resolved?.ok){
      return {
        ok:false,
        headerFound:false,
        tableResolved:false,
        stage:resolved?.stage||'resolve-failed',
        menuOpened:false,
        calibrated:false
      };
    }

    const cell=resolved.cell;
    const cr=cell.getBoundingClientRect();

    // بعد تحديد الجدول والخلية فقط نطبق المعايرة التي نجحت:
    // 88% أفقياً و21.9% رأسياً داخل خلية الإجراءات.
    const calibratedX=cr.left+(cr.width*0.88);
    const calibratedY=cr.top +(cr.height*0.219);

    const beforeKeys=new Set(visibleShowCandidates().map(elementKey));
    const clickResult=await realChromeClick(calibratedX,calibratedY);

    if(!clickResult?.ok){
      return {
        ok:false,
        headerFound:true,
        tableResolved:true,
        stage:'calibrated-click-failed',
        menuOpened:false,
        calibrated:true,
        x:calibratedX,
        y:calibratedY
      };
    }

    let show=null;
    for(let i=0;i<24;i++){
      await sleep(140);
      show=findNewShowFromBanMenu(beforeKeys,{x:calibratedX,y:calibratedY});
      if(show)break;
    }

    return {
      ok:true,
      headerFound:true,
      tableResolved:true,
      stage:show?'menu-found':'menu-not-found',
      menuOpened:!!show,
      calibrated:true,
      x:calibratedX,
      y:calibratedY,
      show
    };
  }


  async function tripleClickFarRightToClose(){
    const vw=Math.max(document.documentElement.clientWidth,window.innerWidth||0);
    const vh=Math.max(document.documentElement.clientHeight,window.innerHeight||0);

    // أقصى يمين الشاشة، في منتصف الارتفاع تقريباً.
    // ثلاث نقرات متتالية كما طلب المستخدم.
    const x=Math.max(5,vw-8);
    const ys=[
      Math.round(vh*0.35),
      Math.round(vh*0.50),
      Math.round(vh*0.65)
    ];

    let ok=true;
    for(const y of ys){
      try{
        const r=await realChromeClick(x,y);
        if(!r?.ok)ok=false;
      }catch{
        ok=false;
      }
      await sleep(180);
    }
    return ok;
  }

  async function extractAttendingEntitiesFromBanDetails(){
    const normalizedPageText=norm(rawNorm(deepText()));
    const explicitNoBan=
      normalizedPageText.includes(norm('لا يوجد أي طلبات رفع حظر')) ||
      normalizedPageText.includes(norm('لايوجد أي طلبات رفع حظر')) ||
      normalizedPageText.includes(norm('لا يوجد طلبات رفع حظر'));

    // إذا قالت المنصة صراحة إنه لا توجد طلبات رفع حظر:
    // الجهات الحاضرة = لايوجد، ويُعتبر الحقل مكتملًا 26/26.
    if(explicitNoBan){
      return {
        names:['لايوجد'],
        hasBanSection:false,
        explicitNoBan:true,
        strictBanTable:false,
        tableResolved:false,
        headerFound:false,
        calibratedPoint:false,
        menuOpened:false,
        clickedShow:false,
        openedBanDetails:false,
        foundSupervisor:false,
        banDialogClosed:true,
        banStage:'explicit-no-ban'
      };
    }

    const hasBanSection=normalizedPageText.includes(norm('بيانات رفع الحظر'));

    if(!hasBanSection){
      return {
        names:[],
        hasBanSection:false,
        explicitNoBan:false,
        strictBanTable:false,
        tableResolved:false,
        headerFound:false,
        calibratedPoint:false,
        menuOpened:false,
        clickedShow:false,
        openedBanDetails:false,
        foundSupervisor:false,
        banDialogClosed:true,
        banStage:'ban-section-not-found'
      };
    }

    const action=await clickBanDotsByMeasuredOffset();

    if(!action?.headerFound){
      return {
        names:[],
        hasBanSection:true,
        explicitNoBan:false,
        strictBanTable:false,
        tableResolved:false,
        headerFound:false,
        calibratedPoint:false,
        menuOpened:false,
        clickedShow:false,
        openedBanDetails:false,
        foundSupervisor:false,
        banDialogClosed:false
      };
    }

    if(!action?.menuOpened || !action?.show){
      return {
        names:[],
        hasBanSection:true,
        explicitNoBan:false,
        strictBanTable:!!action?.tableResolved,
        tableResolved:!!action?.tableResolved,
        headerFound:true,
        calibratedPoint:!!action?.calibrated,
        menuOpened:false,
        clickedShow:false,
        openedBanDetails:false,
        foundSupervisor:false,
        banDialogClosed:false,
        clickX:action?.x,
        clickY:action?.y,
        banStage:action?.stage
      };
    }

    const clickedShow=await clickMenuItem(action.show);

    let openedBanDetails=false;
    for(let i=0;i<28;i++){
      await sleep(180);
      if(banDetailsVisible()){
        openedBanDetails=true;
        break;
      }
    }

    if(!openedBanDetails){
      return {
        names:[],
        hasBanSection:true,
        explicitNoBan:false,
        strictBanTable:!!action?.tableResolved,
        tableResolved:!!action?.tableResolved,
        headerFound:true,
        calibratedPoint:true,
        menuOpened:true,
        clickedShow,
        openedBanDetails:false,
        foundSupervisor:false,
        banDialogClosed:false,
        clickX:action?.x,
        clickY:action?.y,
        banStage:action?.stage
      };
    }

    let supervisor='';
    for(let i=0;i<14;i++){
      await sleep(150);
      supervisor=readBanSupervisorFromVisiblePage();
      if(supervisor)break;
    }

    // بعد القراءة: أغلق نافذة بيانات الحظر بثلاث نقرات في أقصى يمين الشاشة.
    let banDialogClosed=await tripleClickFarRightToClose();

    // تحقق هل اختفت النافذة فعلياً، وإن بقيت استخدم آلية الإغلاق الاحتياطية.
    await sleep(250);
    if(banDetailsVisible()){
      const fallbackClosed=await closeVisibleOverlayByTitle(['بيانات الحظر','مشرف الحظر']);
      banDialogClosed=banDialogClosed && fallbackClosed;
    }else{
      banDialogClosed=true;
    }

    return {
      names:supervisor?[supervisor]:[],
      hasBanSection:true,
      explicitNoBan:false,
      strictBanTable:!!action?.tableResolved,
      tableResolved:!!action?.tableResolved,
      headerFound:true,
      calibratedPoint:true,
      menuOpened:true,
      clickedShow,
      openedBanDetails:true,
      foundSupervisor:!!supervisor,
      banDialogClosed,
      clickX:action?.x,
      clickY:action?.y,
      banStage:action?.stage
    };
  }


  async function closeVisibleOverlayByTitle(titleNeedles=[]){
    const normalizedNeedles=titleNeedles.map(x=>norm(x));

    const candidateSelectors=[
      '[role="dialog"]',
      'dialog',
      '.modal',
      '.modal-content',
      '.mat-dialog-container',
      '.cdk-overlay-pane',
      '.offcanvas',
      '.drawer'
    ].join(',');

    let candidates=deepAll(candidateSelectors).filter(visible);

    // لو ما وجدنا overlay معروف، ابحث عن أقرب حاوية كبيرة تحتوي عنوان النافذة.
    if(!candidates.length && normalizedNeedles.length){
      const textEls=deepAll('div,section,aside').filter(visible);
      candidates=textEls.filter(el=>{
        const t=norm(rawNorm(el.innerText||el.textContent||''));
        return normalizedNeedles.some(n=>t.includes(n));
      }).filter(el=>{
        const r=el.getBoundingClientRect();
        return r.width>250 && r.height>120;
      });
    }

    let target=null;
    if(normalizedNeedles.length){
      target=candidates.find(el=>{
        const t=norm(rawNorm(el.innerText||el.textContent||''));
        return normalizedNeedles.some(n=>t.includes(n));
      }) || null;
    }
    if(!target && candidates.length)target=candidates[candidates.length-1];
    if(!target)return true;

    const isGone=()=>!target.isConnected || !visible(target);

    // 1) ابحث عن زر إغلاق صريح داخل النافذة.
    const closers=[...target.querySelectorAll('button,a,[role="button"],span,i,svg')].filter(visible);
    const closeBtn=closers.find(el=>{
      const txt=norm(rawNorm(
        el.innerText || el.textContent ||
        el.getAttribute?.('aria-label') ||
        el.getAttribute?.('title') || ''
      ));
      return txt==='×' || txt==='x' ||
             txt===norm('إغلاق') || txt===norm('اغلاق') ||
             txt===norm('close');
    });

    if(closeBtn){
      try{
        const btn=closeBtn.closest?.('button,a,[role="button"]')||closeBtn;
        const r=btn.getBoundingClientRect();
        await realChromeClick(r.left+r.width/2,r.top+r.height/2);
      }catch{}
      for(let i=0;i<12;i++){
        await sleep(120);
        if(isGone())return true;
      }
    }

    // 2) اضغط خارج حدود النافذة فعلياً.
    const r=target.getBoundingClientRect();
    const vw=Math.max(document.documentElement.clientWidth, window.innerWidth||0);
    const vh=Math.max(document.documentElement.clientHeight, window.innerHeight||0);

    const outside=[
      [10,10],
      [vw-10,10],
      [10,vh-10],
      [vw-10,vh-10],
      [Math.max(10,r.left-20), Math.max(10,r.top-20)],
      [Math.min(vw-10,r.right+20), Math.max(10,r.top-20)],
      [Math.max(10,r.left-20), Math.min(vh-10,r.bottom+20)],
      [Math.min(vw-10,r.right+20), Math.min(vh-10,r.bottom+20)]
    ];

    for(const [x,y] of outside){
      if(x>=r.left && x<=r.right && y>=r.top && y<=r.bottom)continue;
      try{await realChromeClick(x,y);}catch{}
      await sleep(180);
      if(isGone())return true;
    }

    // 3) Escape حقيقي عبر debugger إن أمكن.
    try{
      await new Promise(resolve=>{
        chrome.runtime.sendMessage({type:'CDP_KEY',key:'Escape',code:'Escape',windowsVirtualKeyCode:27},()=>resolve());
      });
    }catch{}
    for(let i=0;i<10;i++){
      await sleep(120);
      if(isGone())return true;
    }

    // 4) fallback DOM keyboard.
    try{
      document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',code:'Escape',keyCode:27,which:27,bubbles:true}));
      document.dispatchEvent(new KeyboardEvent('keyup',{key:'Escape',code:'Escape',keyCode:27,which:27,bubbles:true}));
    }catch{}
    await sleep(250);

    return isGone();
  }

  async function extractRequiredLicenseFields(){
    const __tExtractStart=performance.now();
    const __timing={};
    const __tExpand=performance.now();
    const expanded=await expandRelevantSections();
    if(expanded)await sleep(350);
    __timing.expandSectionsMs=Math.round(performance.now()-__tExpand);

    const out={_meta:{url:location.href,pageTitle:rawNorm(document.title),extractedAt:new Date().toISOString(),expandedSections:expanded}};

    const __tBase=performance.now();
    const body=deepText();

    // رقم الرخصة لا يؤخذ من عنوان الطلب؛ عنوان مثل
    // "طلب إغلاق رخصة رقم 86105" يحتوي رقم أمر الإغلاق، وليس رقم الرخصة.
    // لذلك رقم الرخصة يؤخذ فقط من حقل "رقم الرخصة" داخل الصفحة.
    for(const [field,aliases] of FIELD_SCHEMA){
      if(out[field])continue;
      const v=findFieldValue(aliases); if(v)out[field]=v;
    }
    extractContractorConsultant(out);
    if(out['اسم الاستشاري'])out['مصدر اسم الاستشاري']='DOM: بيانات الاستشاري/الحقل الظاهر';
    extractPathInfo(out);

    // قواعد التحويل المعتمدة لراصد
    // أعلى الصفحة مثال: "طلب اغلاق رخصة رقم 86105 مسجلة"
    // 86105 = رقم أمر الإغلاق
    // مسجلة = حالة طلب الإغلاق
    const requestTitle = body.match(
      /طلب\s+(?:الغاء|إلغاء|اغلاق|إغلاق)\s+(?:الرخصه|الرخصة|رخصه|رخصة)\s+رقم\s*(\d{3,12})/i
    );
    if(requestTitle){
      out['رقم أمر الإغلاق']=requestTitle[1] || out['رقم أمر الإغلاق'] || '';

      const knownStatuses=[
        'تحت معالجة الجهة المشرفة',
        'تحت معالجة الجهة المالكة',
        'تحت معالجة المركز',
        'تحت معالجة الاستشاري',
        'مقبول',
        'مرفوض',
        'معاد من قبل الجهة المشرفة',
        'معاد من قبل الجهة المالكة',
        'معاد من قبل الاستشاري',
        'معاد من قبل المركز',
        'تم القبول تلقائياً',
        'تم القبول تلقائيا',
        'معاد تلقائياً',
        'معاد تلقائيا',
        'خلال مرحلة التفتيش',
        'بانتظار الدفع',
        'ملغية',
        'مسودة',
        'معاد'
      ];

      const titleStart=requestTitle.index||0;
      const around=rawNorm(body.slice(titleStart,titleStart+500));
      let matchedStatus=knownStatuses.find(st=>norm(around).includes(norm(st)))||'';

      if(!matchedStatus){
        const tail=around.match(/رقم\s*\d{3,12}\s+(.{2,100}?)(?=تفاصيل\s+ترخيص|بيانات\s+|$)/i);
        const candidate=rawNorm(tail?.[1]||'')
          .replace(/^(حالة|الحالة)\s*[:：-]?\s*/,'')
          .trim();
        if(candidate && !/^(تفاصيل|ترخيص|الحفر|بيانات)/.test(candidate)){
          matchedStatus=candidate;
        }
      }
      if(matchedStatus)out['حالة طلب الإغلاق']=matchedStatus;
    }

    if(String(out['حالة طلب الإغلاق']||'').includes('تحت معالجة الجهة المشرفة')){
      const deadline=parseProcessingDeadlineFromText(body);
      if(deadline){
        out['انتهاء فترة المعالجة']=deadline;
        out['متاح للإغلاق خلال - تاريخ ووقت']=deadline;
        out['مصدر انتهاء فترة المعالجة']='DOM: عداد/مهلة معالجة الجهة المشرفة';
      }
    }
    if(!out['اسم المشروع']){
      const projectName=findFieldValue(['اسم المشروع','المشروع']);
      const workDescription=findFieldValue(['وصف العمل','وصف المشروع','الأعمال']);
      if(projectName){out['اسم المشروع']=projectName;out['مصدر اسم المشروع']='DOM: اسم المشروع';}
      else if(workDescription){out['اسم المشروع']=workDescription;out['وصف العمل']=workDescription;out['مصدر اسم المشروع']='DOM: وصف العمل كبديل';}
    }
    if(!out['اسم المعالج']){
      const handler=findFieldValue(['اسم المعالج','المعالج','معالج الطلب','تمت المعالجة بواسطة']);
      if(handler)out['اسم المعالج']=handler;
    }
    out['آخر تحديث من المركز']=new Date().toISOString();

    // الجهة المالكة هي المرجع للجهة المشرفة والبلدية والقطاع
    if(!out['اسم الجهة المشرفة']){
      const owner=findFieldValue(['الجهة المالكة','الجهه المالكه']);
      if(owner)out['اسم الجهة المشرفة']=owner;
    }
    if(out['اسم الجهة المشرفة']){
      if(!out['البلدية'])out['البلدية']=out['اسم الجهة المشرفة'];
      if(!out['اسم القطاع'])out['اسم القطاع']=out['اسم الجهة المشرفة'];
    }

    // حساب حجم الحفرية = الطول × العرض × العمق
    const numVal=(v)=>{
      const m=String(v||'').replace(/,/g,'').match(/-?\d+(?:\.\d+)?/);
      return m?Number(m[0]):NaN;
    };
    const L=numVal(out['طول الرخصة']), W=numVal(out['عرض المسار']), D=numVal(out['عمق المسار']);
    if(!out['حجم الحفرية'] && Number.isFinite(L) && Number.isFinite(W) && Number.isFinite(D)){
      out['حجم الحفرية']=String(L*W*D);
    }

    // نوع الخدمة في قالب راصد = نوع الحفر
    if(out['نوع الحفر']){
      out['نوع الخدمة']=out['نوع الحفر'];
    }

    __timing.baseFieldsMs=Math.round(performance.now()-__tBase);

    // الشوارع تحتاج نافذة منبثقة منفصلة.
    // لا نقرأ اسم الشارع إلا بعد التأكد أن زر "عرض" انضغط ونافذة الشوارع ظهرت.
    const __tStreet=performance.now();
    const btn=findStreetInfoButton();
    out['_streetButtonFound']=!!btn;
    out['_streetButtonText']=btn?rawNorm(btn.innerText||btn.textContent||btn.value||btn.getAttribute?.('aria-label')||''):'';

    if(btn){
      try{
        hardClick(btn);

        let opened=false;
        for(let i=0;i<12;i++){
          await sleep(250);
          if(streetDialogVisible()){opened=true;break;}
          // بعض الأزرار تحتاج نقرة ثانية بعد اكتمال الرسم.
          if(i===3)hardClick(btn);
        }

        out['_streetDialogOpened']=opened;

        if(opened){
          const streets=extractStreetModal();
          if(streets.length)out['اسم الشارع']=streets.join('، ');
          out['_streetCount']=streets.length;

          // الشوارع هي آخر خطوة تفاعلية، وبعد القراءة نغلق النافذة أيضاً.
          out['_streetDialogClosed']=await closeVisibleOverlayByTitle(['عرض معلومات الشوارع في المسار','اسم الشارع','عرض الشارع']);
        }else{
          // لا نخزن "عرض الشارع" كاسم شارع إذا لم تفتح النافذة.
          if(norm(out['اسم الشارع'])===norm('عرض الشارع') ||
             norm(out['اسم الشارع'])===norm('عرض')){
            out['اسم الشارع']='';
          }
          out['_streetCount']=0;
        }
      }catch{
        out['_streetDialogOpened']=false;
        out['_streetCount']=0;
      }
    }else{
      out['_streetDialogOpened']=false;
      out['_streetCount']=0;
    }





    __timing.streetsMs=Math.round(performance.now()-__tStreet);

    // الجهات الحاضرة = اسم "مشرف الحظر".
    // المسار: بيانات رفع الحظر > الثلاث نقاط > عرض > بيانات الحظر > مشرف الحظر.
    // إذا لا يوجد جدول بيانات رفع الحظر، تسجل "لايوجد".
    const __tBan=performance.now();
    const banAttending=await extractAttendingEntitiesFromBanDetails();
    __timing.banMs=Math.round(performance.now()-__tBan);

    if(!banAttending.hasBanSection){
      out['الجهات الحاضرة']='لايوجد';
    }else if(banAttending.names.length){
      out['الجهات الحاضرة']=banAttending.names.join('، ');
    }else{
      // توجد "بيانات رفع الحظر" لكن لم ننجح في فتح التفاصيل أو قراءة مشرف الحظر.
      // نترك الحقل فارغاً حتى يظهر كناقص بدلاً من تسجيل معلومة خاطئة.
      out['الجهات الحاضرة']='';
    }

    out['_attendingHasBanSection']=banAttending.hasBanSection;
    out['_attendingExplicitNoBan']=banAttending.explicitNoBan;
    out['_attendingStrictBanTable']=banAttending.strictBanTable;
    out['_attendingTableResolved']=banAttending.tableResolved;
    out['_attendingHeaderFound']=banAttending.headerFound;
    out['_attendingCalibratedPoint']=banAttending.calibratedPoint;
    out['_attendingMenuOpened']=banAttending.menuOpened;
    out['_attendingClickedShow']=banAttending.clickedShow;
    out['_attendingOpenedBanDetails']=banAttending.openedBanDetails;
    out['_attendingFoundSupervisor']=banAttending.foundSupervisor;
    out['_banDialogClosed']=banAttending.banDialogClosed;
    out['_attendingClickX']=banAttending.clickX;
    out['_attendingClickY']=banAttending.clickY;
    out['_attendingBanStage']=banAttending.banStage;







    // حماية: عناوين الجدول ليست أسماء شوارع.
    if(norm(out['اسم الشارع'])===norm('عرض الشارع') ||
       norm(out['اسم الشارع'])===norm('اسم الشارع') ||
       norm(out['اسم الشارع'])===norm('عرض')){
      out['اسم الشارع']='';
    }

    // حماية نهائية من خلط رقم الرخصة برقم أمر الإغلاق.
    // إذا تساويا، أعد قراءة "رقم الرخصة" من الحقل الصريح فقط.
    if(out['رقم الرخصة'] && out['رقم أمر الإغلاق'] &&
       String(out['رقم الرخصة']).trim()===String(out['رقم أمر الإغلاق']).trim()){
      const explicitLicense=findFieldValue(['رقم الرخصة','رقم الترخيص']);
      if(explicitLicense && String(explicitLicense).trim()!==String(out['رقم أمر الإغلاق']).trim()){
        out['رقم الرخصة']=explicitLicense;
      }
    }

    // ملخص التغطية للواجهة.
    const required=FIELD_SCHEMA.map(x=>x[0]);
    const found=required.filter(k=>String(out[k]||'').trim());
    const missing=required.filter(k=>!String(out[k]||'').trim());
    out._coverage={required:required.length,found:found.length,missing};
    out._debug={bodyTextLength:body.length,frameUrl:location.href,frameTitle:rawNorm(document.title),tables:deepAll('table').length,labels:deepAll('label,th,td,dt,span').length,shadowHosts:deepAll('*').filter(x=>x.shadowRoot).length,detailMarkers:detectPage().detailMarkerHits||0};
    __timing.finalizeMs=Math.max(0,Math.round(performance.now()-__tExtractStart-__timing.expandSectionsMs-__timing.baseFieldsMs-__timing.streetsMs-__timing.banMs));
    __timing.totalExtractionMs=Math.round(performance.now()-__tExtractStart);
    out._timing=__timing;
    return out;
  }

  function findActionInRow(tr){
    const textOf=el=>norm(el?.innerText||el?.textContent||el?.getAttribute?.('aria-label')||el?.getAttribute?.('title')||'');
    const visibleEls=[...tr.querySelectorAll('*')].filter(visible);

    // 1) عناصر معروفة صراحةً كزر قائمة/المزيد.
    const explicit=visibleEls.find(el=>{
      const t=textOf(el).toLowerCase();
      const aria=norm(el.getAttribute?.('aria-haspopup')||'');
      const cls=String(el.className||'').toLowerCase();
      return /more_vert|more_horiz|more|menu|المزيد|إجراء|اجراء|خيارات/.test(t) ||
             aria==='menu' ||
             /dropdown|menu|ellipsis|more/.test(cls);
    });
    if(explicit){
      return explicit.closest?.('button,a,[role="button"],[role="menuitem"]')||explicit;
    }

    // 2) نركز على خلية الإجراءات (آخر خلية في الصف) لأنها مكان الثلاث نقاط في المنصة.
    const cells=[...tr.querySelectorAll(':scope > td,:scope > th')];
    const lastCell=cells[cells.length-1]||tr.lastElementChild;
    if(lastCell){
      const clickable=[...lastCell.querySelectorAll('button,a,[role="button"],input,[tabindex],svg,mat-icon,.mat-icon,.material-icons')].filter(visible);
      if(clickable.length){
        // اختر العنصر الأقرب لوسط الخلية، وغالباً هو الثلاث نقاط.
        const cr=lastCell.getBoundingClientRect();
        clickable.sort((a,b)=>{
          const ar=a.getBoundingClientRect(), br=b.getBoundingClientRect();
          const acx=ar.left+ar.width/2, bcx=br.left+br.width/2, ccx=cr.left+cr.width/2;
          return Math.abs(acx-ccx)-Math.abs(bcx-ccx);
        });
        const el=clickable[0];
        return el.closest?.('button,a,[role="button"]')||el;
      }

      // 3) أحياناً النقاط مرسومة داخل div بدون button؛ ابحث عن أي عنصر قابل للنقر.
      const pointer=visibleEls.filter(el=>lastCell.contains(el)).find(el=>{
        const st=getComputedStyle(el);
        return st.cursor==='pointer' || typeof el.onclick==='function' || el.hasAttribute?.('onclick');
      });
      if(pointer)return pointer;
    }

    return null;
  }

  function clickAtCellCenter(cell){
    if(!cell)return false;
    const r=cell.getBoundingClientRect();
    const x=r.left+r.width/2, y=r.top+r.height/2;
    let el=document.elementFromPoint(x,y)||cell;
    const events=['pointerdown','mousedown','pointerup','mouseup','click'];
    for(const type of events){
      try{
        const C=type.startsWith('pointer')?PointerEvent:MouseEvent;
        el.dispatchEvent(new C(type,{bubbles:true,cancelable:true,clientX:x,clientY:y,button:0,buttons:type.includes('down')?1:0}));
      }catch{}
    }
    return true;
  }

  function findVisibleMenuAction(labels){
    const wanted=labels.map(norm);
    const els=deepAll('button,a,[role="menuitem"],[role="option"],li,div,span').filter(visible).filter(el=>{const t=norm(el.textContent);return t&&t.length<=40&&wanted.some(w=>t===w||t.includes(w));});
    return els.find(el=>el.matches('button,a,[role="menuitem"],[role="option"],li'))||els[0]||null;
  }

  async function openDetailsForRow(rowIndex){
    const table=bestTable();
    if(!table)return {ok:false,error:'لم أجد جدول طلبات إدارة التراخيص.'};

    const trs=[...table.querySelectorAll('tbody tr')];
    const tr=trs[rowIndex];
    if(!tr)return {ok:false,error:'تعذر تحديد صف الرخصة.'};

    tr.scrollIntoView({behavior:'auto',block:'center'});
    await sleep(250);

    const cells=[...tr.querySelectorAll(':scope > td,:scope > th')];
    const lastCell=cells[cells.length-1]||tr.lastElementChild;
    let action=findActionInRow(tr);
    let method='عنصر زر';

    if(action){
      try{
        action.scrollIntoView({block:'center',inline:'center'});
        action.click();
      }catch{
        action=null;
      }
    }

    // إذا لم نجد button واضح، انقر منتصف خلية الإجراءات نفسها.
    if(!action && lastCell){
      method='منتصف خلية الإجراءات';
      clickAtCellCenter(lastCell);
    }

    if(!action && !lastCell){
      tr.style.outline='3px solid #c99b2e';
      return {ok:false,needsManual:true,error:'حددّت الصف باللون الذهبي، ولم أجد خلية إجراءات يمكن النقر عليها.'};
    }

    // انتظر القائمة المنبثقة؛ بعض مكونات Angular تحتاج وقتاً أطول.
    let show=null;
    for(let i=0;i<8;i++){
      await sleep(220);
      show=findVisibleMenuAction(['عرض']);
      if(show)break;
    }

    if(show){
      const clickable=show.closest('button,a,[role="menuitem"],[role="option"],li')||show;
      try{clickable.click();}catch{}
      return {ok:true,opened:true,method,message:`تم فتح قائمة الإجراءات بواسطة ${method} ثم الضغط على عرض.`};
    }

    // محاولة أخيرة: انقر منتصف آخر خلية مرة ثانية ثم ابحث عن "عرض".
    if(lastCell){
      clickAtCellCenter(lastCell);
      for(let i=0;i<5;i++){
        await sleep(220);
        show=findVisibleMenuAction(['عرض']);
        if(show)break;
      }
      if(show){
        (show.closest('button,a,[role="menuitem"],[role="option"],li')||show).click();
        return {ok:true,opened:true,method:'إحداثيات خلية الإجراءات',message:'تم الضغط على خلية الإجراءات ثم عرض.'};
      }
    }

    tr.style.outline='3px solid #c99b2e';
    const debug={
      cellCount:cells.length,
      lastCellText:rawNorm(lastCell?.innerText||lastCell?.textContent||''),
      lastCellHtml:String(lastCell?.innerHTML||'').slice(0,700),
      candidateCount:lastCell?[...lastCell.querySelectorAll('*')].filter(visible).length:0
    };
    return {
      ok:false,
      needsManual:true,
      debug,
      error:'حددّت الصف باللون الذهبي وحاولت زر الإجراءات ووسط الخلية، لكن قائمة «عرض» لم تظهر.'
    };
  }


  async function maybeRunAutoJob(){
    try{
      const st=await chrome.storage.local.get(['rasidAutoJob']);
      const job=st.rasidAutoJob;
      if(!job || job.status!=='pending')return;

      // لا نقرأ فوراً. ننتظر حتى نتأكد أن صفحة التفاصيل الحقيقية ظهرت
      // وأن عناصرها ثبتت بعد تحميل الـSPA/الإطارات.
      let best=null, bestScore=-1, stable=0, lastLen=0;

      for(let attempt=0; attempt<24; attempt++){
        await sleep(attempt===0 ? 800 : 650);

        const page=detectPage();
        const bodyLen=deepText().length;

        if(!page.isDetail){
          stable=0;
          lastLen=bodyLen;
          continue;
        }

        // انتظر ثبات طول محتوى الصفحة مرتين متتاليتين تقريباً.
        if(Math.abs(bodyLen-lastLen) < 120) stable++;
        else stable=0;
        lastLen=bodyLen;

        if(stable < 1) continue;

        const details=await extractRequiredLicenseFields();
        const score=(details?._coverage?.found||0);
        if(score>bestScore){
          best=details;
          bestScore=score;
        }

        // بما أن الاستخراج اليدوي سابقاً قرأ أغلب الحقول، لا نحفظ نتيجة ضعيفة 3/26.
        // إذا وصلنا 10 حقول أو أكثر نعتبر أننا على الصفحة الصحيحة.
        if(bestScore>=10) break;
      }

      if(!best || bestScore<6){
        // اترك المهمة pending حتى يستطيع المستخدم إعادة فتح الإضافة أو الاستخراج يدوياً،
        // ولا تحفظ نتيجة خاطئة من صفحة القائمة.
        return;
      }

      const page=detectPage();
      const licenseHint=job.licenseNumber || best['رقم الرخصة'] || '';
      chrome.runtime.sendMessage({
        type:'AUTO_SAVE_DETAILS',
        details:best,
        page,
        licenseNumberHint:licenseHint,
        frameUrl:location.href
      });
    }catch{}
  }

  // تعمل بعد تحميل صفحة الرخصة. التأخير والانتظار الداخلي يمنع القراءة المبكرة من صفحة القائمة.
  setTimeout(maybeRunAutoJob, 500);


  function findLicenseRequestsSidebarLink(){
    const exactNeedle=norm('طلبات ادارة التراخيص');

    // ابحث عن النص نفسه أولاً، ثم اصعد لأقرب عنصر قابل للنقر.
    const els=deepAll('a,button,[role="button"],[role="menuitem"],li,span,div')
      .filter(visible)
      .filter(el=>{
        const t=norm(rawNorm(el.innerText||el.textContent||''));
        return t===exactNeedle;
      });

    if(!els.length)return null;

    // فضّل العنصر الموجود داخل قائمة/شريط جانبي.
    const scored=els.map(el=>{
      let clickable=el.closest?.('a,button,[role="button"],[role="menuitem"],li')||el;
      let score=0;
      let p=clickable;
      for(let i=0;i<7 && p;i++,p=p.parentElement){
        const cls=String(p.className||'').toLowerCase();
        const role=p.getAttribute?.('role')||'';
        if(/sidebar|side-menu|sidenav|nav|menu/.test(cls))score+=5;
        if(role==='navigation' || role==='menu')score+=4;
      }
      const r=clickable.getBoundingClientRect();
      // القائمة الجانبية في الصورة تقع يسار الشاشة؛ فضّل العناصر القريبة من الطرف.
      if(r.left < window.innerWidth*0.35)score+=2;
      return {el:clickable,score};
    }).sort((a,b)=>b.score-a.score);

    return scored[0]?.el||null;
  }

  function licenseRequestsListVisible(){
    const text=norm(rawNorm(deepText()));
    if(!text.includes(norm('طلبات ادارة التراخيص')))return false;

    // مؤشرات وجود جدول/قائمة الطلبات وليس صفحة تفاصيل رخصة.
    const tables=deepAll('table').filter(visible);
    const hasRequestTable=tables.some(t=>{
      const tx=norm(rawNorm(t.innerText||t.textContent||''));
      return tx.includes(norm('رقم الطلب')) &&
             (tx.includes(norm('رقم الرخصة')) || tx.includes(norm('حالة الطلب')) || tx.includes(norm('الإجراءات')));
    });

    // إذا اختفى عنوان طلب الإغلاق/الإلغاء/التجديد فهذا مؤشر إضافي أننا عدنا للقائمة.
    const isDetail=/طلب\s+(?:اغلاق|إغلاق|الغاء|إلغاء|تجديد)\s+(?:الرخصة\s+)?رقم/u.test(rawNorm(deepText()));
    return hasRequestTable && !isDetail;
  }

  async function returnToLicenseRequestsList(){
    // أغلق أي overlay متبقٍ قبل التنقل.
    try{await closeVisibleOverlayByTitle(['بيانات الحظر','عرض معلومات الشوارع في المسار']);}catch{}

    // 1) الحل الأساسي: "طلبات ادارة التراخيص" داخل قائمة التراخيص - النسخة المطورة.
    let link=findLicenseRequestsSidebarLink();
    if(link){
      try{link.scrollIntoView({behavior:'auto',block:'center',inline:'nearest'});}catch{}
      await sleep(250);

      const r=link.getBoundingClientRect();
      let clicked=false;
      try{
        const res=await realChromeClick(r.left+r.width/2,r.top+r.height/2);
        clicked=!!res?.ok;
      }catch{}

      if(!clicked){
        try{link.click();clicked=true;}catch{}
      }

      if(clicked){
        for(let i=0;i<35;i++){
          await sleep(200);
          if(licenseRequestsListVisible()){
            return {ok:true,method:'sidebar',listVisible:true};
          }
        }
      }
    }

    // 2) fallback: رجوع Chrome/المتصفح.
    try{
      history.back();
    }catch{}

    for(let i=0;i<35;i++){
      await sleep(200);
      if(licenseRequestsListVisible()){
        return {ok:true,method:'history',listVisible:true};
      }
    }

    return {
      ok:false,
      method:link?'sidebar+history':'history',
      listVisible:false,
      reason:'لم تظهر قائمة طلبات ادارة التراخيص بعد المحاولتين'
    };
  }


  let rasidBatchRunnerBusy=false;

  function batchMessage(msg){
    return new Promise(resolve=>{
      try{chrome.runtime.sendMessage(msg,r=>resolve(r||{}));}
      catch(e){resolve({ok:false,error:String(e?.message||e)});}
    });
  }

  async function currentChromeTabContext(){
    const r=await batchMessage({type:'GET_CONTEXT_TAB_ID'});
    return {
      tabId:Number.isInteger(r?.tabId)?r.tabId:null,
      url:r?.url||location.href,
      origin:location.origin
    };
  }


  async function realChromeKey(key,code,windowsVirtualKeyCode){
    return await batchMessage({
      type:'CDP_KEY',
      key,
      code,
      windowsVirtualKeyCode
    });
  }

  async function batchBelongsToThisTab(job){
    if(!job)return false;
    const ctx=await currentChromeTabContext();

    // قفل صارم: أي مهمة آلية يجب أن تكون مرتبطة صراحةً بتبويب وأصل.
    // إذا القيم ناقصة، لا نسمح بالتشغيل على أي صفحة أخرى.
    if(!Number.isInteger(job.boundTabId) || !Number.isInteger(ctx.tabId))return false;
    if(job.boundTabId!==ctx.tabId)return false;

    if(!job.boundOrigin)return false;
    if(job.boundOrigin!==location.origin)return false;

    return true;
  }

  async function workerBatchStorageKey(){
    try{
      const ctx=await currentChromeTabContext();
      if(Number.isInteger(ctx?.tabId))return `rasidWorkerBatchJob_${ctx.tabId}`;
    }catch{}
    return null;
  }

  async function getBatchJob(){
    // Worker jobs are isolated per Chrome tab. This prevents concurrent
    // workers from overwriting the old single-tab rasidPageBatchJob.
    const wk=await workerBatchStorageKey();
    if(wk){
      const wr=(await chrome.storage.local.get(wk))[wk];
      if(wr && wr.workerMode===true)return wr;
    }
    return (await chrome.storage.local.get('rasidPageBatchJob')).rasidPageBatchJob||null;
  }

  async function setBatchJob(job){
    if(job?.workerMode===true){
      const wk=job.storageKey || await workerBatchStorageKey();
      if(!wk)throw new Error('تعذر إنشاء مفتاح مستقل لمهمة العامل.');
      job.storageKey=wk;
      await chrome.storage.local.set({[wk]:job});
      return job;
    }
    await chrome.storage.local.set({rasidPageBatchJob:job});
    return job;
  }

  async function waitUntil(fn,tries=40,delay=250){
    for(let i=0;i<tries;i++){
      try{if(await fn())return true;}catch{}
      await sleep(delay);
    }
    return false;
  }

  function batchFindRowByLicense(rows,licenseNumber){
    const key=String(licenseNumber||'').trim();
    if(!key)return null;
    return (rows||[]).find(r=>String(r.licenseNumber||'').trim()===key)||null;
  }


  const RASID_THREE_PAGE_TEST_MAX = 3;

  async function getThreePageJob(){
    const r=await chrome.storage.local.get('rasidThreePageTestJob');
    if(r.rasidThreePageTestJob)return r.rasidThreePageTestJob;
    try{
      const db=await batchMessage({type:'DB_GET_PROGRESS'});
      const job=db?.record?.job||null;
      if(job)await chrome.storage.local.set({rasidThreePageTestJob:job});
      return job;
    }catch{return null;}
  }

  async function saveThreePageJob(job){
    await chrome.storage.local.set({rasidThreePageTestJob:job});
    try{await batchMessage({type:'DB_SAVE_PROGRESS',job});}catch{}
  }


  async function threePageDiag(message,extra={}){
    const job=await getThreePageJob();
    if(!job)return;
    job.lastDiagnostic={
      at:new Date().toISOString(),
      message:String(message||''),
      page:readCurrentPageFromPaginator(findPaginatorContainer())||null,
      rowCount:tableRows().filter(r=>String(r.licenseNumber||'').trim()).length,
      isList:licenseRequestsListVisible(),
      isDetail:!!detectPage()?.isDetail,
      ...extra
    };
    await saveThreePageJob(job);
  }

  async function threePageStatus(){
    const job=await getThreePageJob();
    if(!job)return {ok:true,exists:false};

    const db=await batchMessage({type:'DB_COUNT'});
    const pages=[...(job.completedPages||[])];
    const uniquePages=[...new Set(pages.map(x=>Number(x.page)).filter(Number.isFinite))];
    const processedPages=uniquePages.length;

    const lastCompletedPage=Number(job.lastCompletedPage||0);
    const endPage=Number(job.endPage||job.totalPages||0);
    const remainingPages=endPage
      ? Math.max(0,endPage-lastCompletedPage)
      : Math.max(0,Number(job.maxPages||0)-processedPages);

    const cov=job.lastCoverage||job.lastPageResult?.lastCoverage||{found:0,required:26};

    let humanStatus='جاهز';
    if(job.status==='running')humanStatus='جاري معالجة بقية الصفحات';
    else if(job.status==='done')humanStatus='اكتمل تحليل جميع الصفحات';
    else if(job.status==='stopped')humanStatus='تم إيقاف التحليل بواسطة المستخدم';
    else if(job.status==='paused')humanStatus='متوقف مؤقتاً بسبب تعثر';
    else if(job.status==='error')humanStatus='تعثر التحليل';

    return {
      ok:true,
      exists:true,
      status:job.status,
      humanStatus,
      mode:job.mode||'',
      sectionPhase:job.sectionPhase||'',
      sectionName:job.sectionName||'',
      currentPage:job.currentPage||null,
      lastCompletedPage:lastCompletedPage||null,
      endPage:endPage||null,
      totalPages:job.totalPages||null,
      uploadedLicenses:db?.count??0,
      processedPages,
      remainingPages,
      lastCoverage:{
        found:Number(cov?.found||0),
        required:Number(cov?.required||26)
      },
      currentLicense:job.currentLicense||null,
      phase:job.phase||'',
      lastFailure:job.lastFailure||null,
      lastReadPage:job.lastReadPage||null,
      lastDiagnostic:job.lastDiagnostic||null,
      completedPages:pages,
      totalFetchedNew:Number(job.totalFetchedNew||0),
      totalSkippedExisting:Number(job.totalSkippedExisting||0),
      totalStatusUpdated:Number(job.totalStatusUpdated||0),
      unresolvedLicenses:job.unresolvedLicenses||[],
      lastSheetSync:job.lastSheetSync||null,
      finalSummary:job.finalSummary||null,
      error:job.error||''
    };
  }


  async function setItemsPerPage64(){
    let container=findPaginatorContainer();
    if(!container)return {ok:false,error:'لم أجد شريط الصفحات.'};

    try{container.scrollIntoView({behavior:'auto',block:'end',inline:'nearest'});}catch{}
    await sleep(450);
    container=findPaginatorContainer()||container;

    const before=currentPageSizeValue(container) || readItemsPerPageFromPaginator(container);
    const totalRowsText=rawNorm(container.innerText||container.textContent||'');
    const totalMatch=totalRowsText.match(/من\s+(\d+)\s+عنصر/u);
    const totalItems=totalMatch?Number(totalMatch[1]):null;

    if(Number(before)===64){
      const visible=tableRows().filter(r=>String(r.licenseNumber||'').trim()).length;
      return {ok:true,changed:false,before:64,after:64,method:'already-64',visibleRows:visible};
    }

    if(!Number.isFinite(Number(before))){
      return {ok:false,error:'تعذر قراءة عدد الرخص الحالي لكل صفحة.'};
    }

    const valueEl=findPageSizeValueElement(container);
    if(!valueEl){
      return {ok:false,error:`قرأت العدد الحالي ${before} لكن لم أجد تحكم عدد العناصر.`};
    }

    // افتح القائمة كما في النسخة السابقة.
    const opened=await findAndOpenPageSizeMenuByPixelScan(container,valueEl);
    if(!opened?.ok){
      return {ok:false,error:'تعذر فتح قائمة عدد العناصر لكل صفحة.',before,details:opened};
    }

    let option64=opened.option64||pageSizeMenuOpen()?.option64||null;
    if(!option64){
      return {ok:false,error:'فتحت القائمة لكن لم أجد خيار 64.',before};
    }

    // لا نعتبر ظهور "64" نجاحاً. النجاح فقط إذا:
    // 1) القائمة أغلقت بعد الاختيار
    // 2) النص المختار صار 64
    // 3) وعدد الصفوف الظاهرة زاد فعلياً عن 8 (إلا لو إجمالي السجلات أقل من 64)
    async function verifyReal64(){
      const c=findPaginatorContainer()||container;
      const val=currentPageSizeValue(c) || readItemsPerPageFromPaginator(c);
      const rows=tableRows().filter(r=>String(r.licenseNumber||'').trim()).length;
      const menuStillOpen=!!pageSizeMenuOpen();
      const expectedMin=Number.isFinite(totalItems)?Math.min(64,totalItems):Math.min(64,Number(before)+1);
      const rowsProve64 = rows>=expectedMin || (Number.isFinite(totalItems) && totalItems<=64 && rows===totalItems);
      return {
        ok:Number(val)===64 && !menuStillOpen && rowsProve64,
        val:Number(val)||null,
        rows,
        menuStillOpen,
        expectedMin
      };
    }

    // نبني مساحة النقر من الخيار نفسه ومن الآباء القريبين.
    const rects=[];
    let node=option64;
    for(let level=0;level<5 && node;level++,node=node.parentElement){
      const r=node.getBoundingClientRect();
      if(r.width>=10 && r.height>=12 && r.width<=320 && r.height<=100){
        rects.push({r,level});
      }
      if(node===opened.menu)break;
    }

    // فضّل صف الخيار الأكبر قليلاً من النص، لأن المشكلة كانت الوصول للرقم دون تفعيل الاختيار.
    rects.sort((a,b)=>{
      const aa=a.r.width*a.r.height, bb=b.r.width*b.r.height;
      const aGood=a.r.height>=24&&a.r.height<=70&&a.r.width>=35;
      const bGood=b.r.height>=24&&b.r.height<=70&&b.r.width>=35;
      if(aGood!==bGood)return bGood-aGood;
      return aa-bb;
    });

    const attempts=[];
    let lastVerify={val:Number(before),rows:tableRows().filter(r=>String(r.licenseNumber||'').trim()).length,menuStillOpen:true};

    // الطريقة الأولى: نقرات حقيقية داخل صف 64.
    for(const item of rects.slice(0,4)){
      const r=item.r;
      const points=[
        [r.left+r.width/2,r.top+r.height/2],
        [r.left+r.width*0.25,r.top+r.height/2],
        [r.left+r.width*0.75,r.top+r.height/2],
        [r.left+r.width*0.50,r.top+r.height*0.30],
        [r.left+r.width*0.50,r.top+r.height*0.70]
      ];

      for(const [x,y] of points){
        attempts.push({method:'real-click',x:Math.round(x),y:Math.round(y),level:item.level});
        try{await realChromeClick(x,y);}catch{}

        for(let w=0;w<15;w++){
          await sleep(140);
          lastVerify=await verifyReal64();
          if(lastVerify.ok){
            return {
              ok:true,changed:true,before:Number(before),after:64,
              method:'verified-option64-real-click',
              visibleRows:lastVerify.rows,
              successfulX:Math.round(x),successfulY:Math.round(y),
              attempts:attempts.length
            };
          }
        }

        // إذا القائمة أغلقت لكن بقي 8، أعد فتحها قبل المحاولة التالية.
        if(!lastVerify.menuStillOpen && Number(lastVerify.val)!==64){
          container=findPaginatorContainer()||container;
          const currentEl=findPageSizeValueElement(container);
          if(currentEl){
            const re=await findAndOpenPageSizeMenuByPixelScan(container,currentEl);
            if(re?.ok) option64=re.option64||pageSizeMenuOpen()?.option64||option64;
          }
        }
      }
    }

    // الطريقة الثانية: بعد فتح القائمة، استخدم لوحة المفاتيح للوصول لآخر خيار (64) ثم Enter.
    // هذا مفيد إذا كان الـ option يعالج keyboard selection ولا يستجيب للنقر على النص.
    container=findPaginatorContainer()||container;
    let curEl=findPageSizeValueElement(container);
    if(curEl){
      const re=await findAndOpenPageSizeMenuByPixelScan(container,curEl);
      if(re?.ok){
        try{
          await realChromeKey('End','End',35);
          await sleep(180);
          await realChromeKey('Enter','Enter',13);
          attempts.push({method:'keyboard-end-enter'});
        }catch{}

        for(let w=0;w<25;w++){
          await sleep(160);
          lastVerify=await verifyReal64();
          if(lastVerify.ok){
            return {
              ok:true,changed:true,before:Number(before),after:64,
              method:'verified-keyboard-end-enter',
              visibleRows:lastVerify.rows,
              attempts:attempts.length
            };
          }
        }
      }
    }

    return {
      ok:false,
      error:`وصلت إلى خيار 64 لكن لم يتم تفعيله فعلياً. القيمة المختارة ما زالت ${lastVerify.val||before}، وعدد الرخص الظاهرة ${lastVerify.rows}.`,
      before:Number(before),
      after:lastVerify.val,
      visibleRows:lastVerify.rows,
      menuStillOpen:lastVerify.menuStillOpen,
      attempts:attempts.slice(-50)
    };
  }

  async function startPagedAnalysis(mode='three-page-test'){
    if(window.top!==window.self)return {ok:false,error:'يجب تشغيل التحليل من الإطار الرئيسي.'};
    if(!licenseRequestsListVisible())return {ok:false,error:'افتح صفحة «طلبات ادارة التراخيص» أولاً.'};

    const ctx=await currentChromeTabContext();
    if(!Number.isInteger(ctx.tabId))return {ok:false,error:'تعذر تثبيت تبويب منصة التراخيص.'};

    let pageSizeResult=null;
    if(mode==='full-analysis'){
      pageSizeResult=await setItemsPerPage64();
      if(!pageSizeResult?.ok){
        return {ok:false,error:'تعذر ضبط عدد الرخص لكل صفحة إلى 64: '+(pageSizeResult?.error||'سبب غير معروف'),pageSizeResult};
      }
      // بعد تغيير 8 -> 64 انتظر استقرار الجدول قبل قراءة الصفوف.
      await sleep(800);
    }

    const rows=tableRows().filter(r=>String(r.licenseNumber||'').trim());
    if(!rows.length)return {ok:false,error:'لم أجد رخصاً في الصفحة الحالية.'};

    const container=findPaginatorContainer();
    const pageNow=readCurrentPageFromPaginator(container) || 1;
    const totalPages=readTotalPagesFromPaginator(container);

    if(mode==='full-analysis'){
      if(!Number.isFinite(totalPages) || totalPages<1){
        return {ok:false,error:'تعذر قراءة إجمالي عدد صفحات التراخيص.'};
      }

      const previous=await getThreePageJob();
      if(
        previous &&
        previous.mode==='full-analysis' &&
        Number(previous.lastCompletedPage||0)<Number(previous.endPage||previous.totalPages||totalPages) &&
        previous.boundOrigin===location.origin
      ){
        const resumePage=Math.max(1,Number(previous.lastCompletedPage||0)+1);
        const resumed={
          ...previous,
          status:'running',
          phase:'resume-persistent',
          currentPage:resumePage,
          endPage:totalPages,
          totalPages,
          maxPages:totalPages,
          boundTabId:ctx.tabId,
          boundOrigin:location.origin,
          boundStartUrl:location.href,
          error:'',
          resumedAt:new Date().toISOString()
        };
        await saveThreePageJob(resumed);
        setTimeout(()=>runThreePageTest(),100);
        return {
          ok:true,
          resumed:true,
          startPage:resumePage,
          endPage:totalPages,
          totalPages,
          maxPages:Math.max(0,totalPages-resumePage+1),
          rowsOnCurrentPage:rows.length,
          itemsPerPage:64,
          pageSizeResult
        };
      }
    }

    let maxPages=RASID_THREE_PAGE_TEST_MAX;
    let endPage=pageNow+RASID_THREE_PAGE_TEST_MAX-1;

    if(mode==='full-analysis'){
      endPage=totalPages;
      maxPages=totalPages;
    }

    const job={
      status:'running',
      mode,
      pageTestIndex:1,
      maxPages,
      endPage,
      totalPages:totalPages||null,
      startPage:pageNow,
      currentPage:pageNow,
      lastCompletedPage:pageNow-1,
      lastCoverage:{found:0,required:26},
      totalProcessed:0,
      totalFetchedNew:0,
      totalSkippedExisting:0,
      totalStatusUpdated:0,
      totalFailed:0,
      completedPages:[],
      boundTabId:ctx.tabId,
      boundOrigin:location.origin,
      boundStartUrl:location.href,
      createdAt:new Date().toISOString()
    };

    await saveThreePageJob(job);
    setTimeout(()=>runThreePageTest(),100);

    return {
      ok:true,
      resumed:false,
      startPage:pageNow,
      endPage,
      totalPages:totalPages||null,
      maxPages,
      rowsOnCurrentPage:rows.length,
      itemsPerPage:mode==='full-analysis'?64:(readItemsPerPageFromPaginator(findPaginatorContainer())||null),
      pageSizeResult
    };
  }

  async function startThreePageTest(){
    return await startPagedAnalysis('three-page-test');
  }

  async function startFullAnalysis(){
    return await startDevelopedLicensesCollection();
  }

  async function startDevelopedLicensesCollection(){
    if(window.top!==window.self)return {ok:false,error:'يجب تشغيل الجلب من الإطار الرئيسي.'};

    // الخطوة الأولى الإلزامية:
    // 1) العثور على «التراخيص» مع شارة «النسخة المطورة» في القائمة الرئيسية.
    // 2) فتحها إذا كانت مطوية.
    // 3) العثور على «طلبات ادارة التراخيص».
    // 4) فتحها إذا كانت صفحة فرعية أخرى هي المفتوحة.
    // 5) التحقق من ظهور جدول طلبات إدارة التراخيص.
    const preflight=await ensureDevelopedLicensesManagementPage();
    if(!preflight?.ok){
      return {
        ok:false,
        stage:'developed-licenses-menu-navigation',
        error:'فشل الوصول إلى «التراخيص - النسخة المطورة > طلبات ادارة التراخيص»: '+(preflight?.error||'سبب غير معروف'),
        preflight
      };
    }

    const ctx=await currentChromeTabContext();
    if(!Number.isInteger(ctx.tabId))return {ok:false,error:'تعذر تثبيت تبويب منصة التراخيص.'};

    // مهما كانت الجهة الحالية، نبدأ بالجهة المالكة.
    const owner=await prepareSection('owner');
    if(!owner?.ok)return {ok:false,error:'تعذر تجهيز الجهة المالكة: '+(owner?.error||'')};

    const now=new Date().toISOString();
    const job={
      status:'running',
      mode:'developed-dual-sections',
      phase:'reading-page',
      sectionPhase:'owner',
      sectionName:'جهة مالكة',
      currentPage:1,
      lastCompletedPage:0,
      endPage:Number(owner.totalPages||1),
      totalPages:Number(owner.totalPages||1),
      pageTestIndex:1,
      maxPages:Number(owner.totalPages||1),
      completedPages:[],
      ownerCompletedPages:[],
      supervisoryCompletedPages:[],
      ownerSummary:null,
      supervisorySummary:null,
      unresolvedLicenses:[],
      totalFetchedNew:0,
      totalSkippedExisting:0,
      totalStatusUpdated:0,
      boundTabId:ctx.tabId,
      boundOrigin:location.origin,
      boundStartUrl:location.href,
      startedAt:now,
      createdAt:now
    };

    await chrome.storage.local.set({
      rasidThreePageTestJob:job,
      rasidPageBatchJob:{status:'cancelled'},
      rasidAutoJob:{status:'cancelled'}
    });
    await saveThreePageJob(job);

    setTimeout(()=>runThreePageTest(),80);

    return {
      ok:true,
      resumed:false,
      workflow:'developed-dual-sections',
      startSection:'جهة مالكة',
      startPage:1,
      endPage:Number(owner.totalPages||1),
      totalPages:Number(owner.totalPages||1),
      maxPages:Number(owner.totalPages||1),
      itemsPerPage:64,
      rowsOnCurrentPage:owner.rows,
      ownerPages:Number(owner.totalPages||1)
    };
  }



  const NEXT_ARROW_CALIB_KEY='rasidNextArrowCalibration';

  async function getNextArrowCalibration(){
    const r=await chrome.storage.local.get(NEXT_ARROW_CALIB_KEY);
    return r[NEXT_ARROW_CALIB_KEY]||null;
  }

  async function saveNextArrowCalibration(cal){
    await chrome.storage.local.set({[NEXT_ARROW_CALIB_KEY]:cal});
    return cal;
  }

  async function tryCalibratedNextArrow(current,next,beforeRows){
    if(Number(next)!==Number(current)+1)return {ok:false,skipped:true,error:'المعايرة مخصصة للصفحة التالية فقط.'};

    const cal=await getNextArrowCalibration();
    if(!cal)return {ok:false,skipped:true,error:'لا توجد معايرة محفوظة لسهم الصفحة التالية.'};

    const container=findPaginatorContainer();
    if(!container)return {ok:false,error:'لم أجد شريط الصفحات لتطبيق المعايرة.'};

    try{container.scrollIntoView({behavior:'auto',block:'end',inline:'nearest'});}catch{}
    await sleep(250);

    const c=findPaginatorContainer()||container;
    const r=c.getBoundingClientRect();
    const x=r.left + Number(cal.xRatio)*r.width;
    const y=r.top + Number(cal.yRatio)*r.height;

    try{
      const click=await realChromeClick(x,y);
      if(!click?.ok)return {ok:false,error:'فشل تنفيذ النقرة الحقيقية على موضع السهم المعاير.',x,y};
    }catch(e){
      return {ok:false,error:String(e?.message||e),x,y};
    }

    // التحقق من تغير الصفحة والرخص.
    for(let i=0;i<55;i++){
      await sleep(180);
      const p=readCurrentPageFromPaginator(findPaginatorContainer());
      const rows=tableRows()
        .filter(r=>String(r.licenseNumber||'').trim())
        .map(r=>String(r.licenseNumber||'').trim())
        .join('|');
      const rowsChanged=!!rows && rows!==beforeRows;

      if(Number(p)===Number(next) && rowsChanged){
        return {
          ok:true,
          from:current,
          to:next,
          method:'calibrated-next-arrow',
          x,y,
          rowsChanged:true,
          calibration:cal
        };
      }
    }

    return {
      ok:false,
      error:`تم الضغط على السهم المعاير لكن لم يثبت الانتقال من ${current} إلى ${next}.`,
      x,y,
      calibration:cal
    };
  }

  async function calibrateNextArrow(){
    if(window.top!==window.self)return {ok:false,error:'يجب تنفيذ المعايرة من الإطار الرئيسي.'};
    if(!licenseRequestsListVisible())return {ok:false,error:'افتح صفحة «طلبات ادارة التراخيص» أولاً.'};

    let container=findPaginatorContainer();
    if(!container)return {ok:false,error:'لم أجد شريط الصفحات.'};

    try{container.scrollIntoView({behavior:'auto',block:'end',inline:'nearest'});}catch{}
    await sleep(350);
    container=findPaginatorContainer()||container;

    const current=readCurrentPageFromPaginator(container);
    const total=readTotalPagesFromPaginator(container);
    const itemsPerPage=readItemsPerPageFromPaginator(container);

    if(!Number.isFinite(current))return {ok:false,error:'تعذر قراءة رقم الصفحة الحالية.'};
    if(Number.isFinite(total) && current>=total)return {ok:false,error:'أنت في آخر صفحة؛ انتقل لصفحة قبل الأخيرة ثم أعد المعايرة.'};

    const next=current+1;
    const beforeRows=tableRows()
      .filter(r=>String(r.licenseNumber||'').trim())
      .map(r=>String(r.licenseNumber||'').trim())
      .join('|');

    if(!beforeRows)return {ok:false,error:'تعذر قراءة رخص الصفحة الحالية قبل المعايرة.'};

    const cr=container.getBoundingClientRect();

    // من الصورة: شريط الصفحات يحتوي زرين في أقصى اليسار.
    // "التالي" في RTL هو السهم الموجود في أقصى اليسار.
    // ابدأ بأزرار DOM الموجودة يسار الحاوية، ثم امسح رقعة صغيرة جداً حول أقصى اليسار.
    const domButtons=deepAll('button,a,[role="button"]',container)
      .filter(visible)
      .map(el=>({el,r:el.getBoundingClientRect()}))
      .filter(x=>!x.el.disabled && x.el.getAttribute?.('aria-disabled')!=='true')
      .filter(x=>x.r.width>=18 && x.r.height>=18 && x.r.width<=90 && x.r.height<=70)
      .sort((a,b)=>a.r.left-b.r.left);

    const attempts=[];

    // جرب أول 3 أزرار من أقصى اليسار.
    for(const cand of domButtons.slice(0,3)){
      const x=cand.r.left+cand.r.width/2;
      const y=cand.r.top+cand.r.height/2;
      attempts.push({type:'dom-leftmost',x:Math.round(x),y:Math.round(y)});
      try{await realChromeClick(x,y);}catch{}

      for(let i=0;i<35;i++){
        await sleep(160);
        const p=readCurrentPageFromPaginator(findPaginatorContainer());
        const rows=tableRows()
          .filter(r=>String(r.licenseNumber||'').trim())
          .map(r=>String(r.licenseNumber||'').trim())
          .join('|');
        if(Number(p)===Number(next) && rows && rows!==beforeRows){
          const c=findPaginatorContainer()||container;
          const rr=c.getBoundingClientRect();
          const cal={
            xRatio:(x-rr.left)/rr.width,
            yRatio:(y-rr.top)/rr.height,
            calibratedAt:new Date().toISOString(),
            method:'dom-leftmost',
            from:current,
            to:next,
            itemsPerPage
          };
          await saveNextArrowCalibration(cal);
          return {ok:true,from:current,to:next,itemsPerPage,calibration:cal,attempts};
        }
      }
    }

    // إذا لم ينجح DOM: مسح محدود لأقصى 110px يسار شريط الصفحات.
    const left=Math.max(1,Math.floor(cr.left));
    const right=Math.min(window.innerWidth-2,Math.floor(cr.left+Math.min(110,cr.width*0.18)));
    const top=Math.max(1,Math.floor(cr.top+2));
    const bottom=Math.min(window.innerHeight-2,Math.floor(cr.bottom-2));

    for(let x=left+8;x<=right;x+=6){
      for(let y=top+8;y<=bottom;y+=6){
        attempts.push({type:'left-zone-scan',x,y});
        let clicked=false;
        try{clicked=!!(await realChromeClick(x,y))?.ok;}catch{}
        if(!clicked)continue;

        for(let i=0;i<18;i++){
          await sleep(140);
          const p=readCurrentPageFromPaginator(findPaginatorContainer());
          const rows=tableRows()
            .filter(r=>String(r.licenseNumber||'').trim())
            .map(r=>String(r.licenseNumber||'').trim())
            .join('|');
          if(Number(p)===Number(next) && rows && rows!==beforeRows){
            const c=findPaginatorContainer()||container;
            const rr=c.getBoundingClientRect();
            const cal={
              xRatio:(x-rr.left)/rr.width,
              yRatio:(y-rr.top)/rr.height,
              calibratedAt:new Date().toISOString(),
              method:'left-zone-scan',
              from:current,
              to:next,
              itemsPerPage
            };
            await saveNextArrowCalibration(cal);
            return {ok:true,from:current,to:next,itemsPerPage,calibration:cal,attempts};
          }
        }
      }
    }

    return {
      ok:false,
      error:`لم تنجح معايرة سهم الصفحة التالية. تمت ${attempts.length} محاولة داخل أقصى يسار شريط الصفحات.`,
      current,
      next,
      total,
      itemsPerPage,
      attempts:attempts.slice(-80)
    };
  }

  async function tryNextPageArrow(current,next,beforeRows){
    const container=findPaginatorContainer();
    if(!container)return {ok:false,error:'لم أجد شريط الصفحات لاستخدام سهم التالي.'};

    try{container.scrollIntoView({behavior:'auto',block:'end',inline:'nearest'});}catch{}
    await sleep(350);

    const controls=[...container.querySelectorAll('button,a,[role="button"]')]
      .filter(visible)
      .filter(el=>{
        const disabled=el.disabled || el.getAttribute('aria-disabled')==='true';
        const r=el.getBoundingClientRect();
        return !disabled && r.width>=18 && r.height>=18 && r.width<90 && r.height<70;
      });

    const currentControl=findCurrentPageControl(container);
    const cr=currentControl?.getBoundingClientRect?.();

    const scored=controls.map(el=>{
      const r=el.getBoundingClientRect();
      const txt=norm(rawNorm(
        (el.getAttribute('aria-label')||'')+' '+
        (el.getAttribute('title')||'')+' '+
        (el.innerText||el.textContent||'')
      ));
      let score=0;
      if(/next|التالي|الصفحه التاليه|الصفحة التالية/.test(txt))score+=1000;
      if(cr && r.right<=cr.left+10)score+=300;
      score+=(window.innerWidth-r.left)/1000;
      return {el,r,score,txt};
    }).sort((a,b)=>b.score-a.score);

    for(const c of scored.slice(0,6)){
      const x=c.r.left+c.r.width/2;
      const y=c.r.top+c.r.height/2;
      try{
        const click=await realChromeClick(x,y);
        if(!click?.ok)continue;
      }catch{continue;}

      for(let i=0;i<45;i++){
        await sleep(180);
        const after=readCurrentPageFromPaginator(findPaginatorContainer());
        const nowRows=tableRows()
          .filter(r=>String(r.licenseNumber||'').trim())
          .map(r=>String(r.licenseNumber||'').trim())
          .join('|');
        const changed=!!nowRows && nowRows!==beforeRows;
        if(after===next && changed){
          return {ok:true,from:current,to:after,method:'next-arrow-real-click',x,y,rowsChanged:true};
        }
      }
    }
    return {ok:false,error:`تعذر الانتقال بالسهم من الصفحة ${current} إلى ${next}.`};
  }

  async function changeToNextPageBySavedCalibration(){
    const container=findPaginatorContainer();
    if(!container)return {ok:false,error:'لم أجد شريط الصفحات.'};

    const current=readCurrentPageFromPaginator(container);
    if(!Number.isFinite(current))return {ok:false,error:'تعذر قراءة رقم الصفحة الحالية.'};

    const beforeRows=tableRows()
      .filter(r=>String(r.licenseNumber||'').trim())
      .map(r=>String(r.licenseNumber||'').trim())
      .join('|');

    if(!beforeRows)return {ok:false,error:'تعذر قراءة رخص الصفحة الحالية قبل الانتقال.'};

    const cal=await getNextArrowCalibration();
    if(!cal){
      return {
        ok:false,
        error:'لا توجد معايرة محفوظة لسهم الصفحة التالية. شغّل «معايرة سهم الصفحة التالية» أولاً.'
      };
    }

    return await tryCalibratedNextArrow(current,current+1,beforeRows);
  }

  async function changeToNextPageNumber(targetPage=null){
    let container=findPaginatorContainer();
    if(!container)return {ok:false,error:'لم أجد شريط الصفحات.'};

    try{container.scrollIntoView({behavior:'auto',block:'end',inline:'nearest'});}catch{}
    await sleep(550);
    container=findPaginatorContainer()||container;

    const current=readCurrentPageFromPaginator(container);
    if(!Number.isFinite(current)){
      return {ok:false,error:'تعذر قراءة رقم الصفحة الحالية.'};
    }
    const next=Number.isFinite(Number(targetPage))?Number(targetPage):(current+1);
    if(next===current)return {ok:true,from:current,to:current,method:'already-on-target',rowsChanged:true};

    const beforeRows=tableRows()
      .filter(r=>String(r.licenseNumber||'').trim())
      .map(r=>String(r.licenseNumber||'').trim())
      .join('|');

    // الأولوية الأولى: سهم الصفحة التالية المعاير والمحفوظ محلياً.
    if(Number(next)===Number(current)+1){
      const calibrated=await tryCalibratedNextArrow(current,next,beforeRows);
      if(calibrated?.ok)return calibrated;
    }

    const control=findCurrentPageControl(container);
    if(!control){
      return await tryNextPageArrow(current,next,beforeRows);
    }

    // افتح قائمة رقم الصفحة بالطريقة الديناميكية التي نجحت سابقاً في v0.10.9.
    const opened=await openPageNumberMenuByPixelScan(container,control,next);

    if(!opened?.ok){
      const arrow=await tryNextPageArrow(current,next,beforeRows);
      if(arrow?.ok)return arrow;
      return {ok:false,error:`تعذر فتح قائمة الصفحة ${next} وكذلك تعذر استخدام سهم التالي.`,details:opened,arrow};
    }

    // بعد أن تفتح القائمة، لا نعتمد على ArrowDown/Enter.
    // نبحث عن الرقم التالي نفسه داخل القائمة وننقر عليه نقرة Chrome حقيقية.
    let option=opened.option;
    let dropdownScroll=null;
    if(!option){
      const found=pageNumberMenuOpen(next);
      option=found?.option||null;
    }

    if(!option && opened.menu){
      dropdownScroll=await scrollDropdownUntilOption(opened.menu,next,16);
      option=dropdownScroll?.option||null;
    }

    if(!option){
      const arrow=await tryNextPageArrow(current,next,beforeRows);
      if(arrow?.ok)return arrow;
      return {
        ok:false,
        error:`قائمة الصفحات فتحت، لكن تعذر الوصول للصفحة ${next} داخل السلايدر، وفشل سهم التالي أيضاً.`,
        openerX:opened.x,openerY:opened.y,
        openMethod:opened.openMethod||'',
        scrolls:dropdownScroll?.scrolls??opened.scrolls??0,
        scrollError:dropdownScroll?.error||opened.scrollError||'',
        arrow
      };
    }

    // في هذه القائمة الرقمية الضيقة، النقر الأدق هو مركز الرقم نفسه.
    // لا نصعد للأب إلا إذا كان الرقم نفسه صغيراً جداً وغير قابل للنقر.
    let op=option;
    let rr=op.getBoundingClientRect();

    if(rr.width<6 || rr.height<10){
      const parent=option.closest?.('[role="option"],[role="menuitem"],li,button,a,[role="button"]');
      if(parent){
        op=parent;
        rr=op.getBoundingClientRect();
      }
    }

    const cx=rr.left+rr.width/2;
    const cy=rr.top+rr.height/2;

    let clicked=false;
    try{clicked=!!(await realChromeClick(cx,cy))?.ok;}catch{}

    // fallback خاص للانتقال 1→2 باستخدام الإحداثيات التي سبق وثبت نجاحها.
    if(!clicked && current===1 && next===2){
      try{clicked=!!(await realChromeClick(401,754))?.ok;}catch{}
    }

    if(!clicked){
      const arrow=await tryNextPageArrow(current,next,beforeRows);
      if(arrow?.ok)return arrow;
      return {ok:false,error:`وجدت خيار الصفحة ${next} لكن تعذر النقر عليه، وفشل سهم التالي أيضاً.`,optionX:cx,optionY:cy,arrow};
    }

    // تحقق مزدوج: رقم الصفحة تغير + صفوف الرخص تغيرت.
    let after=current;
    let rowsChanged=false;

    for(let i=0;i<60;i++){
      await sleep(180);
      const nc=findPaginatorContainer()||container;
      after=readCurrentPageFromPaginator(nc);

      const nowRows=tableRows()
        .filter(r=>String(r.licenseNumber||'').trim())
        .map(r=>String(r.licenseNumber||'').trim())
        .join('|');

      rowsChanged=!!nowRows && nowRows!==beforeRows;

      if(after===next && rowsChanged){
        return {
          ok:true,
          from:current,
          to:after,
          method:opened.openMethod||'numeric-page-popup-click',
          openerX:opened.x,
          detectedBy:opened.detectedBy||'',
          openerAttempts:opened.attempts||[],
          dropdownScrolls:dropdownScroll?.scrolls??opened.scrolls??0,
          openerY:opened.y,
          optionX:cx,
          optionY:cy,
          rowsChanged:true
        };
      }
    }

    const arrow=await tryNextPageArrow(current,next,beforeRows);
    if(arrow?.ok)return arrow;
    return {
      ok:false,
      error:`تم فتح/اختيار رقم الصفحة ${next} لكن لم يثبت تغير الصفحة أو الرخص.`,
      from:current,expected:next,after,rowsChanged,
      openerX:opened.x,openerY:opened.y,
      optionX:cx,optionY:cy,
      openMethod:opened.openMethod||'',
      detectedBy:opened.detectedBy||'',
      openerAttempts:opened.attempts||[],
      arrow
    };
  }

  // إشارة إيقاف مشتركة لكل منسقات الجلب في content.js.
  // يجب أن تكون في النطاق العام داخل الإضافة، وليس داخل callback فرعي.
  let rasidForceStopNow=false;

  async function isForceStopRequested(){
    if(rasidForceStopNow)return true;
    try{
      const d=await chrome.storage.local.get([
        'rasidForceStop',
        'rasidThreePageTestJob',
        'rasidPageBatchJob'
      ]);
      if(d?.rasidForceStop===true)return true;
      if(d?.rasidThreePageTestJob?.status==='stopped')return true;
      if(d?.rasidPageBatchJob?.status==='stopped')return true;
    }catch{}
    return false;
  }

  let rasidThreePageRunnerBusy=false;
  async function runThreePageTest(){
    if(window.top!==window.self || rasidThreePageRunnerBusy)return;
    let job=await getThreePageJob();
    if(!job)return;

    // إذا سبق أن انتقلنا لصفحة جديدة لكن المنسق توقف أثناء انتظارها،
    // تأكد أن الصفحة أصبحت جاهزة ثم أعد المهمة إلى running تلقائياً.
    if(job.status==='paused' && job.phase==='waiting-next-page'){
      const p=readCurrentPageFromPaginator(findPaginatorContainer());
      const pageRows=tableRows().filter(r=>String(r.licenseNumber||'').trim());
      if(Number(p)===Number(job.currentPage) && pageRows.length>0){
        job.status='running';
        job.phase='reading-next-page';
        job.resumeAfterPageChange=false;
        job.error='';
        await saveThreePageJob(job);
      }
    }

    if(job.status!=='running')return;
    if(!(await batchBelongsToThisTab(job)))return;
    rasidThreePageRunnerBusy=true;
    try{
      while(true){
        if(await isForceStopRequested())break;
        job=await getThreePageJob();
        if(!job || job.status!=='running')break;
        if(!(await batchBelongsToThisTab(job)))break;

        await threePageDiag('بداية دورة المنسق',{
          expectedPage:job.currentPage,
          phase:job.phase||''
        });

        let currentPaginatorPage=readCurrentPageFromPaginator(findPaginatorContainer());
        let currentListRows=tableRows().filter(r=>String(r.licenseNumber||'').trim());

        // الاستئناف الحقيقي: إذا آخر صفحة مكتملة 640 فالهدف يصبح 641.
        // حتى لو أعادت المنصة فتح صفحة أخرى، نرجع مباشرة للصفحة المحفوظة.
        if(
          job.mode==='full-analysis' &&
          Number.isFinite(Number(job.currentPage)) &&
          Number(currentPaginatorPage)!==Number(job.currentPage)
        ){
          job.phase='navigating-to-resume-page';
          await saveThreePageJob(job);

          const jump=await changeToNextPageNumber(Number(job.currentPage));
          if(!jump?.ok){
            job.status='error';
            job.lastFailure={
              page:job.currentPage,
              license:job.currentLicense||'',
              reason:jump?.error||'تعذر الرجوع إلى صفحة الاستئناف.'
            };
            job.error=`تعذر الرجوع إلى الصفحة ${job.currentPage}: ${job.lastFailure.reason}`;
            await saveThreePageJob(job);
            break;
          }

          await sleep(900);
          currentPaginatorPage=readCurrentPageFromPaginator(findPaginatorContainer());
          currentListRows=tableRows().filter(r=>String(r.licenseNumber||'').trim());
        }

        if(
          licenseRequestsListVisible() &&
          currentListRows.length>0 &&
          (!job.currentPage || Number(currentPaginatorPage)===Number(job.currentPage))
        ){
          if(job.phase==='waiting-next-page' || job.phase==='ready-next-page' || job.phase==='reading-next-page'){
            job.phase='reading-page';
            job.error='';
            job.resumeAfterPageChange=false;
            job.retryContinueCount=(job.retryContinueCount||0)+1;
            await saveThreePageJob(job);
            await threePageDiag('تم تأكيد الصفحة الجديدة وسيتم قراءة صفوفها الآن',{
              page:currentPaginatorPage,
              rows:currentListRows.map(r=>String(r.licenseNumber||'').trim())
            });
          }
        }

        if(!licenseRequestsListVisible()){
          const back=await returnToLicenseRequestsList();
          if(!back?.ok){job.status='error';job.error='تعذر الرجوع إلى قائمة طلبات إدارة التراخيص.';await saveThreePageJob(job);break;}
          await sleep(700);
        }

        const rows=tableRows().filter(r=>String(r.licenseNumber||'').trim());
        if(!rows.length){job.status='error';job.error='لم أجد رخصاً في الصفحة الحالية.';await saveThreePageJob(job);break;}

        const pageNo=readCurrentPageFromPaginator(findPaginatorContainer()) || job.currentPage || job.pageTestIndex;

        // تحقق أن المنسق يقرأ فعلياً الصفحة التي وصل إليها.
        // إذا currentPage = 2 فلا يبدأ إلا بعد أن يرى pageNo = 2.
        if(job.currentPage && Number(pageNo)!==Number(job.currentPage)){
          job.phase='waiting-correct-page';
          await saveThreePageJob(job);
          await sleep(500);
          continue;
        }

        job.phase='reading-page';
        job.lastReadPage=pageNo;
        job.lastReadLicenses=rows.map(r=>String(r.licenseNumber||'').trim());
        await saveThreePageJob(job);
        await threePageDiag('تمت قراءة رخص الصفحة',{
          page:pageNo,
          licenses:job.lastReadLicenses
        });

        // افحص الصفوف الثمانية أولاً قبل فتح أي تفاصيل.
        const plan=await batchMessage({type:'DB_PLAN_PAGE',rows,sectionType:job.sectionPhase||'owner'});
        await threePageDiag('تمت مقارنة الصفحة مع القاعدة',{
          page:pageNo,
          fetchCount:(plan?.fetchRows||[]).length,
          unchangedCount:(plan?.unchanged||[]).length,
          statusUpdatedCount:(plan?.statusUpdated||[]).length
        });
        if(!plan?.ok){
          job.status='error';
          job.error=plan?.error||'تعذر مقارنة رخص الصفحة مع القاعدة المحلية.';
          await saveThreePageJob(job);
          break;
        }

        // فقط الجديدة أو الموجودة بدون تفاصيل كاملة ستُفتح.
        const fetchRows=plan.fetchRows||[];
        const queue=fetchRows.map((r,i)=>({
          licenseNumber:String(r.licenseNumber||'').trim(),
          requestNumber:String(r.requestNumber||'').trim(),
          rowIndex:Number.isInteger(r.rowIndex)?r.rowIndex:i
        }));

        let pb={status:'done',total:0,completed:[],failed:[]};

        // إذا كل الصفوف موجودة، لا نفتح أي رخصة إطلاقاً.
        if(queue.length){
          const pageBatch={
            status:'running',phase:'list',index:0,total:queue.length,queue,
            completed:[],failed:[],boundTabId:job.boundTabId,boundOrigin:job.boundOrigin,
            boundStartUrl:location.href,createdAt:new Date().toISOString()
          };
          await chrome.storage.local.set({rasidPageBatchJob:pageBatch});
          await runPageBatchJob();

          pb=null;
          for(let i=0;i<600;i++){
            await sleep(300);
            const r=await chrome.storage.local.get('rasidPageBatchJob');
            pb=r.rasidPageBatchJob;
            if(pb && pb.status!=='running')break;
          }
          if(!pb || pb.status==='running'){job.status='error';job.error='انتهت مهلة معالجة الرخص الجديدة في الصفحة الحالية.';await saveThreePageJob(job);break;}
          if(pb.status==='error'){job.status='error';job.error=pb.error||'فشلت معالجة الرخص الجديدة في الصفحة الحالية.';await saveThreePageJob(job);break;}
        }

        let retryFailed=[...(pb.failed||[])];
        let retryRound=0;

        // أعد محاولة أي رخصة متعثرة مرتين قبل الانتقال للصفحة التالية.
        while(retryFailed.length && retryRound<5){
          if(await isForceStopRequested())break;
          retryRound++;

          if(!licenseRequestsListVisible()){
            await returnToLicenseRequestsList();
            await waitUntil(()=>licenseRequestsListVisible(),40,220);
          }
          await sleep(900);

          const currentRows=tableRows().filter(r=>String(r.licenseNumber||'').trim());
          const retryQueue=[];

          for(const fail of retryFailed){
            const lic=String(fail?.licenseNumber||'').trim();
            if(!lic)continue;

            const matchingRows=currentRows.filter(r=>String(r.licenseNumber||'').trim()===lic);
            const replan=await batchMessage({type:'DB_PLAN_PAGE',rows:matchingRows,sectionType:job.sectionPhase||'owner'});

            // إذا أصبحت محفوظة فعلياً، لا نعيد فتحها.
            if(replan?.ok && !(replan.fetchRows||[]).length)continue;

            const row=matchingRows[0];
            if(row){
              retryQueue.push({
                licenseNumber:lic,
                requestNumber:String(row.requestNumber||'').trim(),
                rowIndex:Number.isInteger(row.rowIndex)?row.rowIndex:0
              });
            }
          }

          if(!retryQueue.length){
            retryFailed=[];
            break;
          }

          const retryBatch={
            status:'running',phase:'list',index:0,total:retryQueue.length,queue:retryQueue,
            completed:[],failed:[],boundTabId:job.boundTabId,boundOrigin:job.boundOrigin,
            boundStartUrl:location.href,createdAt:new Date().toISOString(),retryRound
          };
          await chrome.storage.local.set({rasidPageBatchJob:retryBatch});
          await sleep(350);
          await runPageBatchJob();

          let retryPb=null;
          for(let i=0;i<450;i++){
            await sleep(300);
            const r=await chrome.storage.local.get('rasidPageBatchJob');
            retryPb=r.rasidPageBatchJob;
            if(retryPb && retryPb.status!=='running')break;
          }

          if(!retryPb || retryPb.status==='running')break;

          pb.completed=[...(pb.completed||[]),...(retryPb.completed||[])];
          retryFailed=[...(retryPb.failed||[])];
          pb.failed=retryFailed;

          if(!licenseRequestsListVisible()){
            await returnToLicenseRequestsList();
            await waitUntil(()=>licenseRequestsListVisible(),40,220);
          }
          await sleep(700);
        }

        const fetched=(pb.completed||[]).length;
        const unchanged=(plan.unchanged||[]).length;
        const statusUpdated=(plan.statusUpdated||[]).length;
        const finalFailed=(pb.failed||[]).length;

        const expectedTotal=rows.length;

        // آخر نتيجة تغطية للرخصة التي تم فتحها، أو 26/26 إذا كانت الصفحة كلها موجودة ومكتملة.
        const batchCov=pb?.lastCoverage;
        if(batchCov){
          job.lastCoverage={
            found:Number(batchCov.found||0),
            required:Number(batchCov.required||26)
          };
        }else if(!queue.length){
          job.lastCoverage={found:26,required:26};
        }

        // إعادة فحص حقيقي بعد الجلب. DB_PLAN_PAGE هو الحكم النهائي:
        // إذا بقي fetchRows فهناك رخصة ناقصة ولا يجوز الانتقال.
        if(!licenseRequestsListVisible()){
          const back=await returnToLicenseRequestsList();
          if(!back?.ok){
            job.status='error';
            job.lastFailure={
              page:pageNo,
              license:pb?.lastLicense||job.currentLicense||'',
              reason:'تعذر الرجوع لقائمة الرخص لإعادة التحقق من اكتمال الصفحة.'
            };
            job.error=`تعثر عند الصفحة ${pageNo}: ${job.lastFailure.reason}`;
            await saveThreePageJob(job);
            break;
          }
          await waitUntil(()=>licenseRequestsListVisible(),40,220);
        }

        await sleep(600);
        const verifyRows=tableRows().filter(r=>String(r.licenseNumber||'').trim());
        const verifyPlan=await batchMessage({type:'DB_PLAN_PAGE',rows:verifyRows,sectionType:job.sectionPhase||'owner'});
        const missingRows=verifyPlan?.fetchRows||[];
        const accountedSuccess=Math.max(0,verifyRows.length-missingRows.length);

        job.lastPageResult={
          page:pageNo,
          total:verifyRows.length||expectedTotal,
          fetched,
          unchanged,
          statusUpdated,
          failed:finalFailed,
          accountedSuccess,
          lastCoverage:job.lastCoverage
        };
        await saveThreePageJob(job);

        if(!verifyPlan?.ok){
          job.status='error';
          job.lastFailure={
            page:pageNo,
            license:job.currentLicense||'',
            reason:verifyPlan?.error||'تعذر التحقق النهائي من قاعدة البيانات.'
          };
          job.error=`تعثر عند الصفحة ${pageNo}: ${job.lastFailure.reason}`;
          await saveThreePageJob(job);
          break;
        }

        const unresolved=missingRows.map(r=>({
          page:Number(pageNo),
          licenseNumber:String(r.licenseNumber||''),
          reason:'بقيت ناقصة بعد 5 جولات إعادة محاولة'
        })).filter(x=>x.licenseNumber);

        // لا نوقف المسح بسبب رخصة متعثرة؛ نسجلها للتقرير النهائي ونكمل بقية الصفحات.
        if(unresolved.length){
          const uMap=new Map((job.unresolvedLicenses||[]).map(x=>[String(x.licenseNumber),x]));
          unresolved.forEach(x=>uMap.set(String(x.licenseNumber),x));
          job.unresolvedLicenses=[...uMap.values()];
          job.lastFailure={
            page:pageNo,
            license:unresolved[0]?.licenseNumber||'',
            reason:`بقيت ${unresolved.length} رخصة غير مكتملة في الصفحة بعد إعادة المحاولة`
          };
          job.error='';
          job.phase='page-complete-with-unresolved';
          await saveThreePageJob(job);
        }

        // احفظ الصفحة كاملة في Google Sheet قبل الانتقال للصفحة التالية.
        // يستمر في إعادة المحاولة حتى تنجح المزامنة أو يضغط المستخدم زر الإيقاف.
        const pageLicenseNumbers=verifyRows.map(r=>String(r.licenseNumber||'').trim()).filter(Boolean);
        job.phase='syncing-page-to-google-sheet';
        await saveThreePageJob(job);

        while(true){
          if(await isForceStopRequested())break;
          const fresh=await getThreePageJob();
          if(!fresh || fresh.status==='stopped')break;

          const sync=await batchMessage({type:'GS_SYNC_PAGE',licenseNumbers:pageLicenseNumbers,sectionType:job.sectionPhase||'owner'});
          job=await getThreePageJob()||job;
          job.lastSheetSync={
            page:Number(pageNo),
            sheetName:(job.sectionPhase==='supervisory'?'النسخة المطورة-رخص جهة اشرافية':'النسخة المطورة-رخص جهة مالكة'),
            ok:!!sync?.ok,
            total:Number(sync?.total||pageLicenseNumbers.length),
            success:Number(sync?.success||0),
            failed:Number(sync?.failed||0),
            at:new Date().toISOString()
          };
          await saveThreePageJob(job);

          if(sync?.ok)break;

          job.phase='waiting-google-sheet';
          job.error=`تعذر حفظ الصفحة ${pageNo} في Google Sheet، ستتم إعادة المحاولة تلقائياً.`;
          await saveThreePageJob(job);
          await sleep(2500);
        }

        job=await getThreePageJob()||job;
        if(job.status==='stopped')break;
        job.error='';

        // الصفحة انتهت فعلياً. نسجلها مرة واحدة فقط.
        const completedMap=new Map((job.completedPages||[]).map(x=>[Number(x.page),x]));
        completedMap.set(Number(pageNo),{
          page:Number(pageNo),
          total:verifyRows.length||expectedTotal,
          fetchedNew:fetched,
          skippedExisting:unchanged,
          statusUpdated,
          failed:unresolved.length,
          accountedSuccess:Math.max(0,(verifyRows.length||expectedTotal)-unresolved.length),
          unresolved:unresolved.map(x=>x.licenseNumber),
          sheetSynced:true,
          sheetName:(job.sectionPhase==='supervisory'?'النسخة المطورة-رخص جهة اشرافية':'النسخة المطورة-رخص جهة مالكة'),
          completedAt:new Date().toISOString()
        });
        job.completedPages=[...completedMap.values()].sort((a,b)=>a.page-b.page);
        job.totalFetchedNew=job.completedPages.reduce((a,x)=>a+Number(x.fetchedNew||0),0);
        job.totalSkippedExisting=job.completedPages.reduce((a,x)=>a+Number(x.skippedExisting||0),0);
        job.totalStatusUpdated=job.completedPages.reduce((a,x)=>a+Number(x.statusUpdated||0),0);
        job.totalUnresolved=job.completedPages.reduce((a,x)=>a+Number(x.failed||0),0);
        job.lastCompletedPage=Number(pageNo);
        job.currentPage=Number(pageNo);
        job.error='';
        job.lastFailure=null;
        await saveThreePageJob(job);

        await waitUntil(()=>licenseRequestsListVisible(),40,220);
        await sleep(650);


        if(
          job.mode==='developed-dual-sections' &&
          job.sectionPhase==='owner' &&
          Number(job.currentPage)>=Number(job.endPage)
        ){
          // أنهينا الجهة المالكة: خزّن ملخصها ثم انتقل للجهة الاشرافية وابدأ من الصفحة الأولى.
          job.ownerCompletedPages=[...(job.completedPages||[])];
          job.ownerSummary={
            pages:(job.completedPages||[]).length,
            fetchedNew:Number(job.totalFetchedNew||0),
            statusUpdatedOnly:Number(job.totalStatusUpdated||0),
            skippedExisting:Number(job.totalSkippedExisting||0)
          };
          job.phase='switching-to-supervisory';
          await saveThreePageJob(job);

          const prep=await prepareSection('supervisory');
          if(!prep?.ok){
            job.status='error';
            job.error='تعذر تجهيز الجهة الاشرافية: '+(prep?.error||'سبب غير معروف');
            await saveThreePageJob(job);
            break;
          }

          job=await getThreePageJob()||job;
          job.sectionPhase='supervisory';
          job.sectionName='جهة اشرافية';
          job.currentPage=1;
          job.lastCompletedPage=0;
          job.endPage=Number(prep.totalPages||1);
          job.totalPages=Number(prep.totalPages||1);
          job.pageTestIndex=1;
          job.maxPages=Number(prep.totalPages||1);
          job.completedPages=[];
          job.totalFetchedNew=0;
          job.totalSkippedExisting=0;
          job.totalStatusUpdated=0;
          job.error='';
          job.lastFailure=null;
          job.phase='reading-page';
          await saveThreePageJob(job);
          await sleep(700);
          continue;
        }

        if(
          (job.mode==='developed-dual-sections' && job.sectionPhase==='supervisory' && Number(job.currentPage)>=Number(job.endPage)) ||
          (job.mode==='full-analysis' && Number(job.currentPage)>=Number(job.endPage)) ||
          (job.mode!=='full-analysis' && job.mode!=='developed-dual-sections' && job.pageTestIndex>=job.maxPages)
        ){
          const finalSummary=await batchMessage({type:'DB_ANALYSIS_SUMMARY'});
          job.status='done';
          job.phase='done';
          job.finishedAt=new Date().toISOString();
          if(job.mode==='developed-dual-sections'){
            job.supervisoryCompletedPages=[...(job.completedPages||[])];
            job.supervisorySummary={
              pages:(job.completedPages||[]).length,
              fetchedNew:Number(job.totalFetchedNew||0),
              statusUpdatedOnly:Number(job.totalStatusUpdated||0),
              skippedExisting:Number(job.totalSkippedExisting||0)
            };
          }
          job.finalSummary={
            totalPages:Number((job.ownerSummary?.pages||0)+(job.supervisorySummary?.pages||0)) || Number(job.endPage||job.totalPages||0),
            processedPages:Number((job.ownerSummary?.pages||0)+(job.supervisorySummary?.pages||0)) || (job.completedPages||[]).length,
            ownerPages:Number(job.ownerSummary?.pages||0),
            supervisoryPages:Number(job.supervisorySummary?.pages||0),
            totalLicenses:Number(finalSummary?.total||0),
            completed26:Number(finalSummary?.completeCount||0),
            incompleteCount:Number(finalSummary?.incompleteCount||0),
            incompleteLicenses:finalSummary?.incomplete||[],
            fetchedNew:Number(job.ownerSummary?.fetchedNew||0)+Number(job.supervisorySummary?.fetchedNew||0),
            statusUpdatedOnly:Number(job.ownerSummary?.statusUpdatedOnly||0)+Number(job.supervisorySummary?.statusUpdatedOnly||0),
            skippedExisting:Number(job.ownerSummary?.skippedExisting||0)+Number(job.supervisorySummary?.skippedExisting||0),
            ownerSheet:'النسخة المطورة-رخص جهة مالكة',
            supervisorySheet:'النسخة المطورة-رخص جهة اشرافية',
            combinedSheet:'التراخيص-النسخة المطورة'
          };
          await saveThreePageJob(job);
          break;
        }
        const targetNext=Number(job.lastCompletedPage||job.currentPage)+1;
        job.phase='before-page-transition';
        job.nextTargetPage=targetNext;
        job.checkpointAt=new Date().toISOString();
        await saveThreePageJob(job);

        let next=null;
        let transitionAttempts=0;
        while(true){
          if(await isForceStopRequested())break;
          const fresh=await getThreePageJob();
          if(!fresh || fresh.status==='stopped')break;

          transitionAttempts++;
          next=await changeToNextPageBySavedCalibration();
          if(next?.ok)break;

          job=await getThreePageJob()||job;
          job.phase='retrying-next-page';
          job.transitionAttempts=transitionAttempts;
          job.lastFailure={
            page:job.lastCompletedPage||job.currentPage,
            license:job.currentLicense||'',
            reason:next?.error||'تعذر الانتقال للصفحة التالية بالسهم المعاير.'
          };
          job.error=`تعذر الانتقال للصفحة التالية؛ إعادة المحاولة تلقائياً (${transitionAttempts}).`;
          await saveThreePageJob(job);
          await sleep(1800);
        }

        job=await getThreePageJob()||job;
        if(job.status==='stopped')break;
        job.error='';
        job.transitionAttempts=transitionAttempts;

        job.pageTestIndex+=1;
        job.currentPage=targetNext;
        job.nextTargetPage=null;
        job.checkpointAt=new Date().toISOString();
        job.phase='waiting-next-page';
        job.resumeAfterPageChange=true;
        job.lastTransition={from:next.from,to:next.to,method:next.method||'unknown',at:new Date().toISOString()};
        await saveThreePageJob(job);

        // انتظر حتى يظهر رقم الصفحة الجديدة وصفوفها فعلياً.
        await sleep(900);
        const ready=await waitUntil(()=>{
          const p=readCurrentPageFromPaginator(findPaginatorContainer());
          const pageRows=tableRows().filter(r=>String(r.licenseNumber||'').trim());
          return p===job.currentPage && pageRows.length>0;
        },55,180);

        if(!ready){
          job.status='paused';
          job.phase='waiting-next-page';
          job.error=`تم الانتقال إلى الصفحة ${job.currentPage} لكن صفوف الرخص لم تظهر بعد.`;
          await saveThreePageJob(job);
          break;
        }

        // الصفحة الجديدة جاهزة: لا نوقف المنسق ولا ننتظر إعادة تشغيل.
        // ارجع مباشرة إلى بداية while، وهناك سيعيد:
        // 1) قراءة rows من الصفحة الجديدة
        // 2) فحصها مع القاعدة
        // 3) جلب الجديد فقط
        job=await getThreePageJob();
        if(job){
          job.status='running';
          job.phase='reading-next-page';
          job.resumeAfterPageChange=false;
          job.error='';
          await saveThreePageJob(job);
        }

        await sleep(350);
        continue;
      }
    }catch(e){
      const j=await getThreePageJob();
      if(j){j.status='error';j.error=String(e?.message||e);await saveThreePageJob(j);}
    }finally{rasidThreePageRunnerBusy=false;}
  }


  function profilerNow(){ return Date.now(); }

  function profilerDuration(start,end){
    const a=Number(start||0), b=Number(end||0);
    return a>0 && b>=a ? b-a : 0;
  }

  function profilerSummary(job){
    const p=job?.profile||{};
    const ex=p.extraction||{};
    const totalEnd=p.finishedAtMs||profilerNow();
    return {
      licenseNumber:job?.queue?.[0]?.licenseNumber||job?.lastLicense||'',
      openActionMs:profilerDuration(p.openStartedAtMs,p.openClickedAtMs),
      detailLoadMs:profilerDuration(p.openClickedAtMs,p.detailReadyAtMs),
      preExtractWaitMs:profilerDuration(p.detailReadyAtMs,p.extractStartedAtMs),
      extractionMs:Number(ex.totalExtractionMs||profilerDuration(p.extractStartedAtMs,p.extractFinishedAtMs)||0),
      expandSectionsMs:Number(ex.expandSectionsMs||0),
      baseFieldsMs:Number(ex.baseFieldsMs||0),
      streetsMs:Number(ex.streetsMs||0),
      banMs:Number(ex.banMs||0),
      finalizeMs:Number(ex.finalizeMs||0),
      saveMs:profilerDuration(p.saveStartedAtMs,p.saveFinishedAtMs),
      returnToListMs:profilerDuration(p.returnStartedAtMs,p.returnFinishedAtMs),
      totalMs:profilerDuration(p.startedAtMs,totalEnd),
      coverage:job?.lastCoverage||null,
      error:job?.error||'',
      status:job?.status||''
    };
  }

  async function startSpeedProfiler(){
    if(window.top!==window.self){
      return {ok:false,error:'يجب تشغيل قياس السرعة من الإطار الرئيسي.'};
    }
    if(!licenseRequestsListVisible()){
      return {ok:false,error:'افتح صفحة «طلبات ادارة التراخيص» أولاً.'};
    }

    const ctx=await currentChromeTabContext();
    if(!Number.isInteger(ctx.tabId)){
      return {ok:false,error:'تعذر تثبيت تبويب منصة التراخيص.'};
    }

    const rows=tableRows().filter(r=>String(r.licenseNumber||'').trim());
    if(!rows.length){
      return {ok:false,error:'لم أجد رخصاً ظاهرة في الصفحة الحالية.'};
    }

    const row=rows[0];
    const queue=[{
      licenseNumber:String(row.licenseNumber||'').trim(),
      requestNumber:row.requestNumber||'',
      rowIndex:Number(row.rowIndex||0)
    }];

    const started=profilerNow();
    await chrome.storage.local.set({
      rasidAutoJob:{status:'cancelled'},
      rasidPageBatchJob:{
        status:'running',
        phase:'list',
        profileMode:true,
        index:0,
        total:1,
        queue,
        boundTabId:ctx.tabId,
        boundOrigin:location.origin,
        boundStartUrl:location.href,
        completed:[],
        failed:[],
        currentLicense:queue[0].licenseNumber,
        section:detectPage()?.section||'غير محدد',
        startedAt:new Date(started).toISOString(),
        profile:{
          startedAtMs:started,
          listReadyAtMs:started
        }
      }
    });

    await batchMessage({
      type:'DB_SAVE_ROWS',
      rows:[row],
      section:detectPage()?.section,
      sectionType:detectPage()?.sectionType||'owner'
    });

    setTimeout(runPageBatchJob,120);
    return {ok:true,licenseNumber:queue[0].licenseNumber};
  }

  async function runPageBatchJob(){
    // تشغيل المنسق في الإطار الرئيسي فقط.
    if(window.top!==window.self || rasidBatchRunnerBusy)return;

    // لا تبدأ أبداً إذا كان هذا ليس نفس تبويب Chrome الذي بدأ منه التشغيل.
    let initialJob=await getBatchJob();
    if(!initialJob || initialJob.status!=='running')return;
    if(!(await batchBelongsToThisTab(initialJob)))return;

    rasidBatchRunnerBusy=true;

    try{
      while(true){
        if(await isForceStopRequested())break;
        let job=await getBatchJob();
        if(!job || job.status!=='running')break;

        // لو المستخدم انتقل إلى تبويب آخر، content.js في التبويب الآخر لا يلمس شيئاً.
        if(!(await batchBelongsToThisTab(job)))break;

        const queue=Array.isArray(job.queue)?job.queue:[];
        if(job.index>=queue.length){
          job.status='done';
          job.phase='done';
          job.finishedAt=new Date().toISOString();
          await setBatchJob(job);
          break;
        }

        const target=queue[job.index];
        const targetLicense=String(target?.licenseNumber||'').trim();
        if(!targetLicense){
          job.failed=[...(job.failed||[]),{index:job.index,licenseNumber:'',reason:'رقم الرخصة فارغ'}];
          job.index++;
          await setBatchJob(job);
          continue;
        }

        let page=detectPage();

        // إذا نحن داخل صفحة تفاصيل الرخصة: استخرج كل شيء ثم ارجع للقائمة.
        if(page.isDetail){
          if(await isForceStopRequested())break;
          job.phase='extracting';
          job.currentLicense=targetLicense;
          if(job.profileMode){
            job.profile=job.profile||{};
            if(!job.profile.detailReadyAtMs)job.profile.detailReadyAtMs=profilerNow();
            job.profile.extractStartedAtMs=profilerNow();
          }
          await setBatchJob(job);

          let details=null;
          try{
            details=await extractRequiredLicenseFields();
          }catch(e){
            job.failed=[...(job.failed||[]),{
              index:job.index,
              licenseNumber:targetLicense,
              reason:'فشل استخراج التفاصيل: '+String(e?.message||e)
            }];
            job.index++;
            job.phase='returning';
            await setBatchJob(job);

            const backFail=await returnToLicenseRequestsList();
            if(!backFail?.ok){
              job.status='paused';
              job.error='تعذر الرجوع للقائمة بعد فشل استخراج الرخصة '+targetLicense;
              await setBatchJob(job);
              break;
            }
            await sleep(500);
            continue;
          }

          if(job.profileMode){
            job.profile=job.profile||{};
            job.profile.extractFinishedAtMs=profilerNow();
            job.profile.extraction=details?._timing||{};
            job.profile.saveStartedAtMs=profilerNow();
          }

          const actual=String(details?.['رقم الرخصة']||'').trim();
          const cov=details?._coverage||{};
          await batchMessage({
            type:job.workerMode===true ? 'WORKER_SAVE_DETAILS_LOCAL' : 'DB_SAVE_DETAILS',
            details,
            page:detectPage(),
            licenseNumberHint:targetLicense,
            workerTaskId:job.workerTaskId||'',
            sectionType:(await getThreePageJob())?.sectionPhase||detectPage()?.sectionType||'owner'
          });

          if(job.profileMode){
            job.profile.saveFinishedAtMs=profilerNow();
          }

          const found=Number(cov.found??0);
          const required=Number(cov.required??26);

          if(found<required){
            job.failed=[...(job.failed||[]),{
              index:job.index,
              licenseNumber:targetLicense,
              reason:`استخراج غير مكتمل ${found}/${required}`,
              found,
              required
            }];
          }else{
            job.completed=[...(job.completed||[]),{
              index:job.index,
              licenseNumber:targetLicense,
              actualLicense:actual,
              found,
              required,
              savedAt:new Date().toISOString()
            }];
          }

          job.index++;
          job.phase='returning';
          job.lastLicense=targetLicense;
          job.lastCoverage={found,required};
          await setBatchJob(job);

          // بعد كل رخصة ارجع لقائمة الطلبات حتى لو كانت آخر رخصة في الصفحة.
          if(job.profileMode){
            job.profile=job.profile||{};
            job.profile.returnStartedAtMs=profilerNow();
            await setBatchJob(job);
          }
          const back=await returnToLicenseRequestsList();
          if(!back?.ok){
            job=await getBatchJob();
            job.status='paused';
            job.error='تم حفظ الرخصة '+targetLicense+' لكن تعذر الرجوع إلى قائمة طلبات ادارة التراخيص.';
            await setBatchJob(job);
            break;
          }

          await waitUntil(()=>licenseRequestsListVisible(),35,220);

          job=await getBatchJob();
          if(job?.profileMode){
            job.profile=job.profile||{};
            job.profile.returnFinishedAtMs=profilerNow();
            if(job.index>=queue.length){
              job.profile.finishedAtMs=profilerNow();
              job.profile.summary=profilerSummary(job);
            }
            await setBatchJob(job);
          }
          if(job.index>=queue.length){
            job.status='done';
            job.phase='done';
            job.finishedAt=new Date().toISOString();
            await setBatchJob(job);
            break;
          }

          job.phase='list';
          await setBatchJob(job);
          await sleep(450);
          continue;
        }

        // لسنا في صفحة التفاصيل: يجب أن نكون على قائمة طلبات إدارة التراخيص.
        if(!licenseRequestsListVisible()){
          job.phase='finding-list';
          await setBatchJob(job);
          const back=await returnToLicenseRequestsList();
          if(!back?.ok){
            job.status='paused';
            job.error='تعذر الوصول إلى قائمة طلبات ادارة التراخيص أثناء معالجة الصفحة.';
            await setBatchJob(job);
            break;
          }
          await waitUntil(()=>licenseRequestsListVisible(),35,220);
        }

        // أعد قراءة الجدول في كل مرة لأن الـDOM يتغير بعد الرجوع من كل رخصة.
        const currentRows=tableRows();
        let row=batchFindRowByLicense(currentRows,targetLicense);

        // fallback: استخدم rowIndex الأصلي إذا لم نجد رقم الرخصة بسبب تأخر تحديث الجدول.
        if(!row && Number.isInteger(target?.rowIndex)){
          row=currentRows.find(r=>Number(r.rowIndex)===Number(target.rowIndex))||null;
        }

        if(!row){
          job.failed=[...(job.failed||[]),{
            index:job.index,
            licenseNumber:targetLicense,
            reason:'لم أجد الرخصة في جدول الصفحة بعد الرجوع.'
          }];
          job.index++;
          job.phase='list';
          await setBatchJob(job);
          continue;
        }

        // حدّث بيانات الصف الأساسية في قاعدة البيانات.
        await batchMessage({
          type:'DB_SAVE_ROWS',
          rows:[row],
          section:detectPage()?.section,
          sectionType:(await getThreePageJob())?.sectionPhase||detectPage()?.sectionType||'owner'
        });

        job.phase='opening';
        job.currentLicense=targetLicense;
        if(job.profileMode){
          job.profile=job.profile||{};
          job.profile.openStartedAtMs=profilerNow();
        }
        await setBatchJob(job);

        if(await isForceStopRequested())break;
        const opened=await openDetailsForRow(row.rowIndex||0);
        if(job.profileMode){
          job=await getBatchJob();
          job.profile=job.profile||{};
          job.profile.openClickedAtMs=profilerNow();
          await setBatchJob(job);
        }
        if(!opened?.ok){
          job.failed=[...(job.failed||[]),{
            index:job.index,
            licenseNumber:targetLicense,
            reason:opened?.error||'تعذر فتح تفاصيل الرخصة'
          }];
          job.index++;
          job.phase='list';
          await setBatchJob(job);
          continue;
        }

        job.phase='waiting-detail';
        await setBatchJob(job);

        const detailReady=await waitUntil(()=>detectPage().isDetail,45,240);
        if(!detailReady){
          // إذا حدث تنقل كامل للصفحة فسيعيد content.js التحميل وسيستأنف من التخزين.
          // نعطيه فرصة؛ وإن بقيت القائمة، نسجل الفشل ونكمل.
          if(licenseRequestsListVisible()){
            job=await getBatchJob();
            job.failed=[...(job.failed||[]),{
              index:job.index,
              licenseNumber:targetLicense,
              reason:'تم الضغط على عرض لكن صفحة التفاصيل لم تظهر.'
            }];
            job.index++;
            job.phase='list';
            await setBatchJob(job);
          }
        }else{
          job=await getBatchJob();
          if(job?.profileMode){
            job.profile=job.profile||{};
            job.profile.detailReadyAtMs=profilerNow();
            await setBatchJob(job);
          }
          await sleep(650);
        }
      }
    }catch(e){
      const job=await getBatchJob();
      if(job?.status==='running'){
        job.status='paused';
        job.error=String(e?.message||e);
        job.phase='error';
        await setBatchJob(job);
      }
    }finally{
      rasidBatchRunnerBusy=false;
    }
  }

  async function startPageBatch(){
    if(window.top!==window.self){
      return {ok:false,error:'يجب تشغيل معالجة الصفحة من الإطار الرئيسي.'};
    }

    if(!licenseRequestsListVisible()){
      return {ok:false,error:'افتح صفحة «طلبات ادارة التراخيص» أولاً.'};
    }

    // اربط الدفعة بالتبويب الحالي نفسه، وليس فقط بالموقع.
    const ctx=await currentChromeTabContext();
    if(!Number.isInteger(ctx.tabId)){
      return {ok:false,error:'تعذر تثبيت تبويب منصة التراخيص. أعد تحميل الصفحة وحاول مرة أخرى.'};
    }

    const rows=tableRows().filter(r=>String(r.licenseNumber||'').trim());
    if(!rows.length){
      return {ok:false,error:'لم أجد رخصاً ظاهرة في الصفحة الحالية.'};
    }

    // نخزن لقطة الصفحة الحالية فقط. لن ننتقل للصفحة التالية تلقائياً في هذه النسخة.
    const queue=rows.map(r=>({
      licenseNumber:String(r.licenseNumber||'').trim(),
      requestNumber:r.requestNumber||'',
      rowIndex:Number(r.rowIndex||0)
    }));

    await chrome.storage.local.set({
      rasidAutoJob:{status:'cancelled'},
      rasidPageBatchJob:{
        status:'running',
        phase:'list',
        index:0,
        total:queue.length,
        queue,
        boundTabId:ctx.tabId,
        boundOrigin:location.origin,
        boundStartUrl:location.href,
        completed:[],
        failed:[],
        currentLicense:'',
        section:detectPage()?.section||'غير محدد',
        startedAt:new Date().toISOString()
      }
    });

    await batchMessage({
      type:'DB_SAVE_ROWS',
      rows,
      section:detectPage()?.section,
      sectionType:detectPage()?.sectionType||'owner'
    });

    setTimeout(runPageBatchJob,120);
    return {ok:true,total:queue.length,licenses:queue.map(x=>x.licenseNumber),boundTabId:ctx.tabId,boundOrigin:location.origin};
  }

  async function batchStatus(){
    const job=await getBatchJob();
    if(!job)return {ok:true,exists:false};
    return {
      ok:true,
      exists:true,
      status:job.status,
      phase:job.phase,
      index:job.index||0,
      total:job.total||0,
      currentLicense:job.currentLicense||'',
      lastLicense:job.lastLicense||'',
      lastCoverage:job.lastCoverage||null,
      completed:(job.completed||[]).length,
      failed:(job.failed||[]).length,
      error:job.error||'',
      boundTabId:job.boundTabId??null,
      boundOrigin:job.boundOrigin||'',
      profileMode:!!job.profileMode,
      profile:job.profileMode ? (job.profile?.summary||profilerSummary(job)) : null,
      workerMode:!!job.workerMode,
      workerTaskId:job.workerTaskId||'',
      completedItems:job.workerMode ? (job.completed||[]) : undefined,
      failedItems:job.workerMode ? (job.failed||[]) : undefined
    };
  }


  if(window.top===window.self){
    setTimeout(async()=>{
      const t=await getThreePageJob();
      if(
        t &&
        (
          t.status==='running' ||
          (t.status==='paused' && t.phase==='waiting-next-page')
        ) &&
        await batchBelongsToThisTab(t)
      ){
        runThreePageTest();
        return;
      }

      const job=await getBatchJob();
      if(job?.status==='running' && await batchBelongsToThisTab(job)){
        runPageBatchJob();
      }
    },1300);

    // تطبيق المنصة SPA وقد يغيّر الصفحة بدون إعادة تحميل content.js.
    // لذلك نفحص دورياً: إذا وصلنا للصفحة الجديدة ولم يبدأ الجلب، نكمله تلقائياً.
    setInterval(async()=>{
      try{
        const t=await getThreePageJob();
        if(!t || !(await batchBelongsToThisTab(t)) || rasidThreePageRunnerBusy)return;

        const p=readCurrentPageFromPaginator(findPaginatorContainer());
        const rows=tableRows().filter(r=>String(r.licenseNumber||'').trim());

        if(
          (t.status==='paused' || t.status==='running') &&
          rows.length>0 &&
          (!t.currentPage || Number(p)===Number(t.currentPage))
        ){
          if(t.status==='paused'){
            t.status='running';
            t.error='';
            t.phase='reading-next-page';
            t.retryContinueCount=(t.retryContinueCount||0)+1;
            await saveThreePageJob(t);
          }
          runThreePageTest();
        }
      }catch{}
    },1200);
  }


  function paginatorText(){
    return rawNorm(deepText());
  }

  function findPaginatorContainer(){
    const needles=['عنصر لكل صفحة','صفحات'];
    const candidates=deepAll('div,section,footer,nav').filter(visible).filter(el=>{
      const t=norm(rawNorm(el.innerText||el.textContent||''));
      return needles.every(n=>t.includes(norm(n)));
    }).filter(el=>{
      const r=el.getBoundingClientRect();
      return r.width>300 && r.height>20 && r.height<180;
    });

    if(!candidates.length)return null;

    // فضّل الحاوية الأقرب لأسفل الشاشة والأقل ارتفاعاً.
    return [...candidates].sort((a,b)=>{
      const ar=a.getBoundingClientRect(), br=b.getBoundingClientRect();
      const as=(window.innerHeight-ar.bottom)*0.1 + ar.height;
      const bs=(window.innerHeight-br.bottom)*0.1 + br.height;
      return as-bs;
    })[0];
  }

  function findExactVisibleText(text,root=document){
    const target=norm(text);
    const all=(root===document?deepAll('button,a,span,div,li,[role="option"],[role="button"],input'):Array.from(root.querySelectorAll('button,a,span,div,li,[role="option"],[role="button"],input')))
      .filter(visible);
    return all.filter(el=>{
      const v=el.tagName==='INPUT' ? (el.value||'') : (el.innerText||el.textContent||'');
      return norm(rawNorm(v))===target;
    });
  }

  function centerOf(el){
    const r=el.getBoundingClientRect();
    return {x:r.left+r.width/2,y:r.top+r.height/2,w:r.width,h:r.height};
  }

  function markCalibrationPoint(id,x,y,label,ok=true){
    try{document.getElementById(id)?.remove();}catch{}
    const d=document.createElement('div');
    d.id=id;
    d.style.position='fixed';
    d.style.left=(x-9)+'px';
    d.style.top=(y-9)+'px';
    d.style.width='18px';
    d.style.height='18px';
    d.style.border=ok?'4px solid #16a34a':'3px solid #d4a017';
    d.style.borderRadius='50%';
    d.style.background='#fff';
    d.style.zIndex='2147483647';
    d.style.pointerEvents='none';

    const l=document.createElement('div');
    l.textContent=label||'';
    l.style.position='absolute';
    l.style.whiteSpace='nowrap';
    l.style.top='22px';
    l.style.right='0';
    l.style.font='12px sans-serif';
    l.style.background='#fff';
    l.style.border='1px solid #aaa';
    l.style.padding='2px 5px';
    l.style.borderRadius='4px';
    d.appendChild(l);
    document.documentElement.appendChild(d);
  }

  function readCurrentPageFromPaginator(container){
    if(!container)return null;
    const inputs=[...container.querySelectorAll('input')].filter(visible);
    for(const inp of inputs){
      const v=String(inp.value||'').trim();
      if(/^\d+$/.test(v))return Number(v);
    }

    const txt=rawNorm(container.innerText||container.textContent||'');
    const m=txt.match(/(?:^|\s)(\d+)\s*(?:من\s+\d+\s+صفحات)/u);
    if(m)return Number(m[1]);

    // fallback: الرقم المنفرد القريب من "من ... صفحات"
    const nums=findExactVisibleText('1',container);
    if(nums.length)return 1;
    return null;
  }



  function readItemsPerPageFromPaginator(container){
    if(!container)return null;
    const txt=rawNorm(container.innerText||container.textContent||'');

    // مثال واجهة المنصة: "8 عنصر لكل صفحة"
    let m=txt.match(/(\d+)\s*عنصر\s*لكل\s*صفحة/u);
    if(m)return Number(m[1]);

    // fallback من النطاق: 17-24 من 2228 عنصر => 8 عناصر
    m=txt.match(/(\d+)\s*[-–]\s*(\d+)\s+من\s+\d+\s+عنصر/u);
    if(m){
      const a=Number(m[1]), b=Number(m[2]);
      if(Number.isFinite(a)&&Number.isFinite(b)&&b>=a)return (b-a)+1;
    }
    return null;
  }

  function readTotalPagesFromPaginator(container){
    if(!container)return null;
    const txt=rawNorm(container.innerText||container.textContent||'');
    const m=txt.match(/من\s+(\d+)\s+صفحات/u);
    if(m)return Number(m[1]);

    const m2=txt.match(/(\d+)\s+صفحات/u);
    if(m2)return Number(m2[1]);
    return null;
  }

  function findPageSizeValueElement(container){
    if(!container)return null;
    const text=rawNorm(container.innerText||container.textContent||'');
    const m=text.match(/(\d+)\s*عنصر\s*لكل\s*صفحة/u);
    const current=m?.[1]||null;

    if(current){
      const matches=findExactVisibleText(current,container);
      if(matches.length){
        // فضّل أصغر عنصر قابل للنقر
        return [...matches].sort((a,b)=>{
          const ac=!!a.closest?.('button,[role="button"],select,.dropdown,.mat-select');
          const bc=!!b.closest?.('button,[role="button"],select,.dropdown,.mat-select');
          if(ac!==bc)return bc-ac;
          const ar=a.getBoundingClientRect(),br=b.getBoundingClientRect();
          return ar.width*ar.height-br.width*br.height;
        })[0];
      }
    }
    return null;
  }


  function pageSizeMenuOpen(){
    const a16=findExactVisibleText('16').filter(visible);
    const a32=findExactVisibleText('32').filter(visible);
    const a64=findExactVisibleText('64').filter(visible);

    for(const e64 of a64){
      let p=e64;
      for(let i=0;i<8 && p;i++,p=p.parentElement){
        const txt=norm(rawNorm(p.innerText||p.textContent||''));
        const r=p.getBoundingClientRect();
        if(
          txt.includes(norm('16')) &&
          txt.includes(norm('32')) &&
          txt.includes(norm('64')) &&
          r.width>25 && r.height>45 && r.height<350
        ){
          const has16=a16.some(x=>p.contains(x));
          const has32=a32.some(x=>p.contains(x));
          if(has16 && has32)return {menu:p,option64:e64};
        }
      }
    }
    return null;
  }

  async function findAndOpenPageSizeMenuByPixelScan(container,valueEl){
    const target=valueEl.closest?.('button,[role="button"],select,.mat-select,.dropdown')||valueEl;
    const r=target.getBoundingClientRect();

    // نبدأ من محيط الرقم الحالي (8) ونمسح مساحة التحكم بكسل-بكسل بسرعة.
    // حركة متعرجة: فوق/تحت ثم 3px يمين/يسار.
    const left=Math.max(1,Math.floor(r.left-18));
    const right=Math.min(window.innerWidth-2,Math.ceil(r.right+28));
    const top=Math.max(1,Math.floor(r.top-12));
    const bottom=Math.min(window.innerHeight-2,Math.ceil(r.bottom+12));

    const centerX=Math.round((r.left+r.right)/2);
    const xOrder=[centerX];
    for(let d=3; d<=Math.max(centerX-left,right-centerX); d+=3){
      if(centerX+d<=right)xOrder.push(centerX+d);
      if(centerX-d>=left)xOrder.push(centerX-d);
    }

    let tried=0;
    for(let xi=0; xi<xOrder.length; xi++){
      const x=xOrder[xi];
      const ys=[];
      if(xi%2===0){
        for(let y=top;y<=bottom;y+=3)ys.push(y);
      }else{
        for(let y=bottom;y>=top;y-=3)ys.push(y);
      }

      for(const y of ys){
        markCalibrationPoint('rasid-page-size-scan',x,y,'بحث فتح القائمة',false);
        let clickOk=false;
        try{clickOk=!!(await realChromeClick(x,y))?.ok;}catch{}
        tried++;

        if(clickOk){
          for(let w=0;w<3;w++){
            await sleep(90);
            const menu=pageSizeMenuOpen();
            if(menu){
              markCalibrationPoint('rasid-page-size-scan',x,y,'مكان فتح القائمة ✓',true);
              return {ok:true,x,y,tried,...menu};
            }
          }
        }
      }
    }

    return {ok:false,tried};
  }


  function currentPageSizeValue(container){
    if(!container)return null;
    const text=rawNorm(container.innerText||container.textContent||'');

    const m=text.match(/(\d+)\s*عنصر\s*لكل\s*صفحة/u);
    if(m)return Number(m[1]);

    // fallback من نطاق النتائج: 1-64 من ...
    const range=text.match(/(?:^|\s)(\d+)\s*[-–]\s*(\d+)\s+من\s+\d+\s+عنصر/u);
    if(range && Number(range[1])===1)return Number(range[2]);

    const valEl=findPageSizeValueElement(container);
    if(valEl){
      const v=rawNorm(valEl.tagName==='INPUT'?(valEl.value||''):(valEl.innerText||valEl.textContent||''));
      if(/^\d+$/.test(v))return Number(v);
    }
    return null;
  }

  function findCurrentPageControl(container){
    if(!container)return null;
    const current=readCurrentPageFromPaginator(container);
    if(!Number.isFinite(current))return null;

    const all=[...container.querySelectorAll('input,button,a,[role="button"],span,div')].filter(visible);
    const matches=all.filter(el=>{
      const v=el.tagName==='INPUT' ? String(el.value||'') : rawNorm(el.innerText||el.textContent||'');
      return norm(v)===norm(String(current));
    });

    if(!matches.length)return null;

    // فضّل input/select-like/clickable وأصغر عنصر.
    return [...matches].sort((a,b)=>{
      const ac=!!a.closest?.('button,[role="button"],input,.select,.dropdown,.mat-select');
      const bc=!!b.closest?.('button,[role="button"],input,.select,.dropdown,.mat-select');
      if(ac!==bc)return bc-ac;
      const ar=a.getBoundingClientRect(), br=b.getBoundingClientRect();
      return ar.width*ar.height-br.width*br.height;
    })[0];
  }

  function findNumericDropdownMenu(){
    // القائمة قد تظهر في Portal خارج شريط الصفحات، وقد لا تعرض الرقم التالي مباشرةً
    // لأنها تحتوي سلايدر/scrollbar صغير.
    const candidates=deepAll('[role="listbox"],[role="menu"],ul,div')
      .filter(visible)
      .map(el=>{
        const r=el.getBoundingClientRect();
        const txt=rawNorm(el.innerText||el.textContent||'');
        const nums=(txt.match(/(?:^|\s)\d+(?=\s|$)/g)||[]).length;
        const cls=String(el.className||'').toLowerCase();
        const role=el.getAttribute?.('role')||'';
        const scrollable=(el.scrollHeight||0)>(el.clientHeight||0)+4;
        const looksMenu=
          role==='listbox' || role==='menu' ||
          /menu|dropdown|select|overlay|option|popover|panel/.test(cls) ||
          scrollable;
        return {el,r,txt,nums,looksMenu,scrollable};
      })
      .filter(x=>
        x.looksMenu &&
        x.r.width>=35 && x.r.width<=320 &&
        x.r.height>=35 && x.r.height<=600 &&
        x.nums>=1
      );

    if(!candidates.length)return null;

    // فضّل القائمة قرب أسفل الشاشة (مكان paginator) والصغيرة نسبياً.
    candidates.sort((a,b)=>{
      const as=(window.innerHeight-a.r.bottom)*0.4 + a.r.width*0.02 + a.r.height*0.01 - (a.scrollable?80:0);
      const bs=(window.innerHeight-b.r.bottom)*0.4 + b.r.width*0.02 + b.r.height*0.01 - (b.scrollable?80:0);
      return as-bs;
    });
    return candidates[0];
  }


  function findNumericPagePopupCluster(targetNumber){
    // واجهة المنصة تعرض قائمة ضيقة فوق رقم الصفحة مثل:
    // 2
    // 3
    // 4
    // 5
    // وقد لا تحمل role/class واضح. لذلك نكتشفها هندسياً.
    const numeric=deepAll('div,span,li,button,a,[role="option"],[role="menuitem"]')
      .filter(visible)
      .map(el=>{
        const txt=rawNorm(el.innerText||el.textContent||'');
        const r=el.getBoundingClientRect();
        return {el,txt,r};
      })
      .filter(x=>/^\d+$/.test(x.txt))
      .filter(x=>x.r.width>=8 && x.r.width<=140 && x.r.height>=10 && x.r.height<=60)
      .filter(x=>x.r.top>=0 && x.r.bottom<=window.innerHeight+5);

    if(!numeric.length)return null;

    // كوّن مجموعات من أرقام ذات مركز X متقارب ومصفوفة رأسياً.
    const groups=[];
    for(const item of numeric){
      const cx=item.r.left+item.r.width/2;
      let g=groups.find(g=>Math.abs(g.cx-cx)<=22);
      if(!g){
        g={cx,items:[]};
        groups.push(g);
      }
      g.items.push(item);
      g.cx=(g.items.reduce((a,x)=>a+x.r.left+x.r.width/2,0)/g.items.length);
    }

    const candidates=[];
    for(const g of groups){
      const items=[...g.items].sort((a,b)=>a.r.top-b.r.top);
      if(items.length<2)continue;

      // قلل العناصر المكررة الناتجة من الأب/الابن لنفس الرقم.
      const compact=[];
      for(const it of items){
        const same=compact.find(x=>
          x.txt===it.txt &&
          Math.abs((x.r.top+x.r.height/2)-(it.r.top+it.r.height/2))<8
        );
        if(!same)compact.push(it);
        else{
          const area=it.r.width*it.r.height;
          const oldArea=same.r.width*same.r.height;
          if(area<oldArea){
            compact[compact.indexOf(same)]=it;
          }
        }
      }
      if(compact.length<2)continue;

      const ys=compact.map(x=>x.r.top+x.r.height/2);
      const gaps=[];
      for(let i=1;i<ys.length;i++)gaps.push(ys[i]-ys[i-1]);
      const reasonable=gaps.filter(g=>g>=12 && g<=70).length;

      const minLeft=Math.min(...compact.map(x=>x.r.left));
      const maxRight=Math.max(...compact.map(x=>x.r.right));
      const minTop=Math.min(...compact.map(x=>x.r.top));
      const maxBottom=Math.max(...compact.map(x=>x.r.bottom));

      // قائمة الصفحات في الصورة ضيقة وطويلة نسبياً وموجودة قرب أسفل الشاشة.
      const width=maxRight-minLeft;
      const height=maxBottom-minTop;
      const hasTarget=compact.some(x=>Number(x.txt)===Number(targetNumber));
      if(reasonable>=1 && width<=180 && height>=30){
        const nearBottom=minTop>window.innerHeight*0.45;
        let score=reasonable*100 + compact.length*20 + (hasTarget?500:0) + (nearBottom?120:0) - width*0.2;
        candidates.push({items:compact,hasTarget,score,bounds:{left:minLeft,right:maxRight,top:minTop,bottom:maxBottom,width,height}});
      }
    }

    if(!candidates.length)return null;
    candidates.sort((a,b)=>b.score-a.score);
    const best=candidates[0];
    const option=best.items.find(x=>Number(x.txt)===Number(targetNumber))||null;
    return {group:best,option:option?.el||null};
  }

  function pageNumberMenuOpen(nextNumber){
    // أولاً: اكتشف القائمة الرقمية نفسها هندسياً حتى لو بلا role/class.
    const cluster=findNumericPagePopupCluster(nextNumber);
    if(cluster?.option){
      return {
        menu:null,
        option:cluster.option,
        detectedBy:'numeric-popup-cluster',
        cluster:cluster.group
      };
    }

    // ثانياً: الطريقة التقليدية عبر role/class.
    const exact=findExactVisibleText(String(nextNumber)).filter(visible);
    for(const el of exact){
      let p=el;
      for(let i=0;i<9 && p;i++,p=p.parentElement){
        const r=p.getBoundingClientRect();
        const cls=String(p.className||'').toLowerCase();
        const role=p.getAttribute?.('role')||'';
        const scrollable=(p.scrollHeight||0)>(p.clientHeight||0)+4;
        if(
          r.height>30 && r.height<600 &&
          r.width>30 && r.width<360 &&
          (role==='listbox' || role==='menu' || /menu|dropdown|select|overlay|option|panel/.test(cls) || scrollable)
        ){
          return {menu:p,option:el,detectedBy:'role-class'};
        }
      }
    }
    return null;
  }

  async function scrollDropdownUntilOption(menu,nextNumber,maxScrolls=12){
    let option=pageNumberMenuOpen(nextNumber)?.option||null;
    if(option)return {ok:true,option,scrolls:0};

    const base=menu?.el||menu;
    if(!base)return {ok:false,scrolls:0,error:'لم أجد قائمة الصفحات المفتوحة.'};

    const r=base.getBoundingClientRect();
    const x=Math.max(2,Math.min(window.innerWidth-2,r.left+r.width/2));
    const y=Math.max(2,Math.min(window.innerHeight-2,r.top+r.height/2));

    for(let i=1;i<=maxScrolls;i++){
      // من الصورة: الاختيارات تتحرك لأسفل داخل سلايدر صغير.
      // scroll wheel موجب = نزول للقيم التالية.
      try{await realChromeWheel(x,y,140);}catch{}
      await sleep(140);

      option=pageNumberMenuOpen(nextNumber)?.option||null;
      if(option)return {ok:true,option,scrolls:i,x,y};

      // fallback DOM scroll إذا كان العنصر نفسه scrollable.
      try{
        if((base.scrollHeight||0)>(base.clientHeight||0)+4){
          base.scrollTop=Math.min(base.scrollHeight,base.scrollTop+Math.max(35,base.clientHeight*0.7));
        }
      }catch{}
      await sleep(80);

      option=pageNumberMenuOpen(nextNumber)?.option||null;
      if(option)return {ok:true,option,scrolls:i,x,y,domScroll:true};
    }

    return {ok:false,scrolls:maxScrolls,x,y,error:`فتحت قائمة الصفحات لكن لم يظهر الخيار ${nextNumber} بعد التمرير لأسفل.`};
  }

  async function openPageNumberMenuByPixelScan(container,control,nextNumber){
    const target=control.closest?.('button,[role="button"],input,.select,.dropdown,.mat-select')||control;
    const r=target.getBoundingClientRect();

    // من الصورة يوجد سهم صغير ملاصق لرقم الصفحة.
    // نختبر منتصف الرقم ثم يمينه ويساره وعلى حافة التحكم.
    const points=[
      [r.left+r.width/2,r.top+r.height/2,'center'],
      [r.left+Math.max(2,r.width*0.18),r.top+r.height/2,'left-inside'],
      [r.right-Math.max(2,r.width*0.18),r.top+r.height/2,'right-inside'],
      [r.left-8,r.top+r.height/2,'left-chevron'],
      [r.right+8,r.top+r.height/2,'right-chevron']
    ];

    let tried=0;
    const attempts=[];

    for(const [x0,y0,label] of points){
      const x=Math.max(2,Math.min(window.innerWidth-2,x0));
      const y=Math.max(2,Math.min(window.innerHeight-2,y0));
      try{await realChromeClick(x,y);}catch{}
      tried++;
      attempts.push({x:Math.round(x),y:Math.round(y),label});

      for(let w=0;w<8;w++){
        await sleep(100);

        const exact=pageNumberMenuOpen(nextNumber);
        if(exact?.option){
          return {
            ok:true,x,y,tried,
            menu:exact.menu,
            option:exact.option,
            openMethod:'numeric-popup-detected',
            detectedBy:exact.detectedBy||'unknown',
            attempts
          };
        }

        const cluster=findNumericPagePopupCluster(nextNumber);
        if(cluster){
          // القائمة مفتوحة لكن الهدف قد يكون خارج الجزء الظاهر؛ جرّب التمرير.
          const any=findNumericDropdownMenu();
          if(any){
            const sc=await scrollDropdownUntilOption(any,nextNumber,18);
            if(sc.ok){
              return {
                ok:true,x,y,tried,
                menu:any.el,
                option:sc.option,
                scrolls:sc.scrolls,
                openMethod:'numeric-popup-slider-scroll',
                detectedBy:'numeric-popup-cluster',
                attempts
              };
            }
          }

          // لو القائمة نفسها واضحة ونقدر رؤية target من cluster استخدمه مباشرة.
          if(cluster.option){
            return {
              ok:true,x,y,tried,
              menu:null,
              option:cluster.option,
              openMethod:'numeric-popup-cluster',
              detectedBy:'numeric-popup-cluster',
              attempts
            };
          }
        }
      }
    }

    // fallback صغير جداً حول خانة رقم الصفحة.
    const left=Math.max(1,Math.floor(r.left-15));
    const right=Math.min(window.innerWidth-2,Math.ceil(r.right+15));
    const top=Math.max(1,Math.floor(r.top-8));
    const bottom=Math.min(window.innerHeight-2,Math.ceil(r.bottom+8));

    for(let x=left;x<=right;x+=6){
      for(let y=top;y<=bottom;y+=6){
        let ok=false;
        try{ok=!!(await realChromeClick(x,y))?.ok;}catch{}
        tried++;
        if(!ok)continue;

        await sleep(120);
        const exact=pageNumberMenuOpen(nextNumber);
        if(exact?.option){
          return {
            ok:true,x,y,tried,
            menu:exact.menu,
            option:exact.option,
            openMethod:'small-scan-popup-detected',
            detectedBy:exact.detectedBy||'unknown',
            attempts
          };
        }
      }
    }

    return {
      ok:false,
      tried,
      attempts,
      error:'لم أكتشف قائمة الأرقام بعد النقر على رقم الصفحة والسهم الصغير.'
    };
  }

  async function calibrateNextPageByNumber(){
    let container=findPaginatorContainer();
    if(!container)return {ok:false,stage:'paginator-not-found',message:'لم أجد شريط الصفحات.'};

    try{container.scrollIntoView({behavior:'auto',block:'end',inline:'nearest'});}catch{}
    await sleep(450);
    container=findPaginatorContainer()||container;

    const current=readCurrentPageFromPaginator(container);
    if(!Number.isFinite(current)){
      return {ok:false,stage:'current-page-not-found',message:'لم أستطع قراءة رقم الصفحة الحالية.'};
    }

    const next=current+1;
    const control=findCurrentPageControl(container);
    if(!control){
      return {ok:false,stage:'page-control-not-found',message:'قرأت رقم الصفحة لكن لم أحدد عنصر تغيير رقم الصفحة.'};
    }

    const opened=await openPageNumberMenuByPixelScan(container,control,next);
    if(!opened?.ok){
      return {
        ok:false,
        stage:'page-number-menu-not-opened',
        pixelsTried:opened?.tried||0,
        message:'حددت مكان رقم الصفحة لكن لم أفتح قائمة/سلايدر أرقام الصفحات.'
      };
    }

    // اختر رقم الصفحة التالية من القائمة.
    let option=opened.option;
    let op=option.closest?.('[role="option"],[role="menuitem"],li,button,a,[role="button"]')||option;
    let rr=op.getBoundingClientRect();

    // لو العنصر صغير مجرد نص، اصعد لحاوية صف معقولة.
    if(rr.width<24 || rr.height<18){
      let p=option.parentElement;
      while(p && p!==opened.menu){
        const pr=p.getBoundingClientRect();
        if(pr.width>=35 && pr.height>=20 && pr.height<=60){
          op=p; rr=pr; break;
        }
        p=p.parentElement;
      }
    }

    const oc={x:rr.left+rr.width/2,y:rr.top+rr.height/2};
    markCalibrationPoint('rasid-page-number-option',oc.x,oc.y,String(next)+' ✓',true);

    let clicked=false;
    try{clicked=!!(await realChromeClick(oc.x,oc.y))?.ok;}catch{}
    if(!clicked){
      return {
        ok:false,stage:'next-page-number-click-failed',
        message:`فتحت قائمة الصفحات وحددت ${next} لكن تعذر النقر عليه.`,
        optionX:oc.x,optionY:oc.y
      };
    }

    let verified=false,after=current;
    for(let i=0;i<40;i++){
      await sleep(180);
      const nc=findPaginatorContainer()||container;
      after=readCurrentPageFromPaginator(nc);
      if(Number.isFinite(after) && after===next){
        verified=true;break;
      }
    }

    if(!verified){
      return {
        ok:false,
        stage:'next-page-number-not-applied',
        message:`تم النقر على الصفحة ${next} لكن لم أتأكد أن رقم الصفحة تغير.`,
        from:current,to:after,
        openerX:opened.x,openerY:opened.y,
        optionX:oc.x,optionY:oc.y,
        pixelsTried:opened.tried
      };
    }

    const pr=(findPaginatorContainer()||container).getBoundingClientRect();
    await chrome.storage.local.set({
      rasidPaginationCalibration:{
        ...(await chrome.storage.local.get('rasidPaginationCalibration')).rasidPaginationCalibration,
        nextPageByNumber:{
          openerX:opened.x,
          openerY:opened.y,
          relativeX:(opened.x-pr.left)/Math.max(1,pr.width),
          relativeY:(opened.y-pr.top)/Math.max(1,pr.height),
          optionX:oc.x,
          optionY:oc.y,
          verifiedFrom:current,
          verifiedTo:after,
          pixelsTried:opened.tried,
          calibratedAt:new Date().toISOString()
        }
      }
    });

    return {
      ok:true,
      stage:'next-page-number-ready',
      x:opened.x,y:opened.y,
      optionX:oc.x,optionY:oc.y,
      from:current,to:after,
      pixelsTried:opened.tried,
      message:`تم تغيير الصفحة من ${current} إلى ${after} عن طريق رقم الصفحة.`
    };
  }

  async function calibratePageSize64(){
    let container=findPaginatorContainer();
    if(!container)return {
      ok:false,stage:'paginator-not-found',
      message:'لم أجد شريط الصفحات.'
    };

    try{container.scrollIntoView({behavior:'auto',block:'end',inline:'nearest'});}catch{}
    await sleep(500);
    container=findPaginatorContainer()||container;

    // إذا كانت 64 مطبقة فعلاً من محاولة سابقة، لا نعيد فتح القائمة ولا نعتبرها فشلاً.
    const already=currentPageSizeValue(container);
    if(already===64){
      return {
        ok:true,
        stage:'64-already-active',
        message:'64 عنصر لكل صفحة مطبقة مسبقاً.',
        x:0,y:0,option64X:0,option64Y:0,
        pixelsTried:0,
        verification:'already-64'
      };
    }

    const valueEl=findPageSizeValueElement(container);
    if(!valueEl)return {
      ok:false,stage:'page-size-value-not-found',
      message:'وجدت شريط الصفحات لكن لم أحدد قيمة عدد العناصر الحالية.'
    };

    // لا نعتمد على click() للعنصر؛ نعاير مكان فتح القائمة بالنقر الحقيقي بكسل-بكسل.
    const opened=await findAndOpenPageSizeMenuByPixelScan(container,valueEl);
    if(!opened?.ok){
      return {
        ok:false,
        stage:'page-size-menu-not-opened',
        pixelsTried:opened?.tried||0,
        message:'مسحت منطقة زر عدد العناصر ولم تفتح قائمة 16/32/64.'
      };
    }

    // بعد فتح القائمة: نحدد صف 64 نفسه.
    let option64=opened.option64;
    let op=option64.closest?.('[role="option"],[role="menuitem"],li,button,a,[role="button"]')||option64;

    // إذا كان العنصر داخل قائمة ذات scrollbar/slider، نأخذ مركز صف 64 نفسه لا مركز النص فقط.
    let rr=op.getBoundingClientRect();
    if(rr.width<25 || rr.height<18){
      let p=option64.parentElement;
      while(p && p!==opened.menu){
        const pr=p.getBoundingClientRect();
        if(pr.width>=40 && pr.height>=20 && pr.height<=60){
          op=p; rr=pr; break;
        }
        p=p.parentElement;
      }
    }

    const oc={
      x:rr.left+rr.width/2,
      y:rr.top+rr.height/2
    };
    markCalibrationPoint('rasid-page-size-option64',oc.x,oc.y,'64 ✓',true);

    let selected=false;
    try{selected=!!(await realChromeClick(oc.x,oc.y))?.ok;}catch{}
    if(!selected){
      return {
        ok:false,
        stage:'64-click-failed',
        menuX:opened.x,menuY:opened.y,
        option64X:oc.x,option64Y:oc.y,
        message:'فتحت قائمة 16/32/64 وحددت 64 لكن تعذر النقر عليها.'
      };
    }

    // تحقق من أن القيمة تغيرت فعلاً إلى 64.
    let changed=false,verification='',rowsCount=0;
    for(let i=0;i<50;i++){
      await sleep(180);
      container=findPaginatorContainer()||container;
      const ct=rawNorm(container.innerText||container.textContent||'');
      const nt=norm(ct);

      if(nt.includes(norm('64 عنصر لكل صفحة')) || nt.includes(norm('64 عنصر لكل صفحه'))){
        changed=true;verification='label-64';break;
      }
      if(/1\s*[-–]\s*64\s+من\s+\d+\s+عنصر/u.test(ct)){
        changed=true;verification='range-1-64';break;
      }

      const valEl=findPageSizeValueElement(container);
      if(valEl){
        const v=rawNorm(valEl.tagName==='INPUT'?(valEl.value||''):(valEl.innerText||valEl.textContent||''));
        if(v==='64'){
          changed=true;verification='selected-value-64';break;
        }
      }

      try{
        const rows=tableRows().filter(r=>String(r.licenseNumber||'').trim());
        rowsCount=rows.length;
        if(rowsCount>8){
          changed=true;verification='rows-'+rowsCount;break;
        }
      }catch{}
    }

    if(!changed){
      return {
        ok:false,
        stage:'64-not-applied',
        menuX:opened.x,menuY:opened.y,
        option64X:oc.x,option64Y:oc.y,
        pixelsTried:opened.tried,
        rowsCount,
        message:'تم فتح قائمة 16/32/64 والنقر على 64، لكن لم يتغير عدد العناصر فعلياً.'
      };
    }

    container=findPaginatorContainer()||container;
    const pr=container.getBoundingClientRect();

    await chrome.storage.local.set({
      rasidPaginationCalibration:{
        ...(await chrome.storage.local.get('rasidPaginationCalibration')).rasidPaginationCalibration,
        pageSize64:{
          openerX:opened.x,
          openerY:opened.y,
          relativeX:(opened.x-pr.left)/Math.max(1,pr.width),
          relativeY:(opened.y-pr.top)/Math.max(1,pr.height),
          option64X:oc.x,
          option64Y:oc.y,
          pixelsTried:opened.tried,
          verification,
          calibratedAt:new Date().toISOString()
        }
      }
    });

    return {
      ok:true,
      stage:'64-ready',
      message:'تم فتح القائمة بالنقر الحقيقي واختيار 64 بنجاح.',
      x:opened.x,y:opened.y,
      option64X:oc.x,option64Y:oc.y,
      pixelsTried:opened.tried,
      verification
    };
  }

  function paginatorClickableCandidates(container){
    if(!container)return [];
    const all=[...container.querySelectorAll('button,a,[role="button"],[tabindex]')].filter(visible);
    return all.filter(el=>{
      const r=el.getBoundingClientRect();
      return r.width>=12 && r.height>=12 && r.width<90 && r.height<80;
    });
  }

  async function calibrateNextPageArrow(){
    let container=findPaginatorContainer();
    if(!container)return {ok:false,stage:'paginator-not-found',message:'لم أجد شريط الصفحات.'};

    try{container.scrollIntoView({behavior:'auto',block:'end',inline:'nearest'});}catch{}
    await sleep(450);
    container=findPaginatorContainer()||container;

    const currentPage=readCurrentPageFromPaginator(container);
    const pr=container.getBoundingClientRect();
    const candidates=paginatorClickableCandidates(container);

    // من صورة الواجهة: سهم التالي يقع في الجهة اليسرى من شريط الصفحات.
    // جرّب الأزرار القريبة من الطرف الأيسر، مع استبعاد المعطل.
    const enabled=candidates.filter(el=>{
      const disabled=el.disabled || el.getAttribute('aria-disabled')==='true' || /\bdisabled\b/i.test(String(el.className||''));
      return !disabled;
    }).sort((a,b)=>a.getBoundingClientRect().left-b.getBoundingClientRect().left);

    if(!enabled.length)return {ok:false,stage:'next-candidate-not-found',message:'لم أجد زر صفحة تالية قابل للنقر.'};

    let found=null;
    for(const el of enabled.slice(0,4)){
      const c=centerOf(el);
      const before=readCurrentPageFromPaginator(findPaginatorContainer()||container);
      markCalibrationPoint('rasid-next-page-mark',c.x,c.y,'التالي',false);

      let clicked=false;
      try{clicked=!!(await realChromeClick(c.x,c.y))?.ok;}catch{}
      if(!clicked){try{el.click();clicked=true;}catch{}}
      if(!clicked)continue;

      let after=before;
      for(let i=0;i<22;i++){
        await sleep(180);
        const nc=findPaginatorContainer()||container;
        after=readCurrentPageFromPaginator(nc);
        if(Number.isFinite(before) && Number.isFinite(after) && after===before+1)break;
      }

      if(Number.isFinite(before) && Number.isFinite(after) && after===before+1){
        found={el,c,before,after};
        markCalibrationPoint('rasid-next-page-mark',c.x,c.y,'التالي ✓',true);
        break;
      }
    }

    if(!found){
      return {ok:false,stage:'next-not-verified',message:'جربت أزرار التنقل لكن لم أتحقق من انتقال رقم الصفحة للصفحة التالية.'};
    }

    // حفظ الموضع النسبي داخل شريط الصفحات.
    container=findPaginatorContainer()||container;
    const pr2=container.getBoundingClientRect();
    await chrome.storage.local.set({
      rasidPaginationCalibration:{
        ...(await chrome.storage.local.get('rasidPaginationCalibration')).rasidPaginationCalibration,
        nextPage:{
          x:found.c.x,y:found.c.y,
          relativeX:(found.c.x-pr2.left)/Math.max(1,pr2.width),
          relativeY:(found.c.y-pr2.top)/Math.max(1,pr2.height),
          verifiedFrom:found.before,
          verifiedTo:found.after,
          calibratedAt:new Date().toISOString()
        }
      }
    });

    return {
      ok:true,
      stage:'next-ready',
      x:found.c.x,y:found.c.y,
      from:found.before,to:found.after,
      message:`تم تحديد سهم التالي والتحقق منه: ${found.before} → ${found.after}.`
    };
  }

  async function calibratePaginationControls(){
    // معايرة 64 أولاً، ثم تغيير الصفحة من رقم الصفحة نفسه (1→2) بدل السهم.
    const size=await calibratePageSize64();
    if(!size?.ok)return {ok:false,part:'page-size',...size};

    await sleep(700);
    const next=await calibrateNextPageByNumber();
    if(!next?.ok)return {ok:false,part:'page-number',pageSize:size,...next};

    return {
      ok:true,
      pageSize:size,
      nextPage:next,
      message:'تمت معايرة 64 عنصر لكل صفحة وتغيير الصفحة من رقم الصفحة.'
    };
  }

  
  async function testNextPageTransition(){
    const out={
      ok:false,
      currentPage:null,
      targetPage:null,
      totalPages:null,
      itemsPerPage:null,
      afterPage:null,
      rowCountBefore:0,
      rowCountAfter:0,
      licensesBefore:[],
      licensesAfter:[],
      method:'calibrated-next-arrow',
      reason:'',
      transitionResult:null,
      checks:{
        paginatorFound:false,
        currentPageRead:false,
        totalPagesRead:false,
        rowsRead:false,
        calibrationFound:false,
        pageChanged:false,
        rowsChanged:false
      }
    };

    try{
      if(window.top!==window.self){
        out.reason='يجب تشغيل الاختبار من الإطار الرئيسي.';
        return out;
      }

      if(!licenseRequestsListVisible()){
        out.reason='الصفحة الحالية ليست قائمة طلبات ادارة التراخيص.';
        return out;
      }

      let container=findPaginatorContainer();
      out.checks.paginatorFound=!!container;
      if(!container){
        out.reason='لم أجد شريط الصفحات.';
        return out;
      }

      try{container.scrollIntoView({behavior:'auto',block:'end',inline:'nearest'});}catch{}
      await sleep(300);
      container=findPaginatorContainer()||container;

      out.currentPage=readCurrentPageFromPaginator(container);
      out.totalPages=readTotalPagesFromPaginator(container);
      out.itemsPerPage=readItemsPerPageFromPaginator(container);
      out.checks.currentPageRead=Number.isFinite(out.currentPage);
      out.checks.totalPagesRead=Number.isFinite(out.totalPages);

      if(!Number.isFinite(out.currentPage)){
        out.reason='تعذر قراءة رقم الصفحة الحالية.';
        return out;
      }

      if(Number.isFinite(out.totalPages) && out.currentPage>=out.totalPages){
        out.reason=`أنت في آخر صفحة بالفعل (${out.currentPage}/${out.totalPages}).`;
        return out;
      }

      const cal=await getNextArrowCalibration();
      out.checks.calibrationFound=!!cal;
      out.calibration=cal||null;

      if(!cal){
        out.reason='لا توجد معايرة محفوظة لسهم الصفحة التالية. شغّل «معايرة سهم الصفحة التالية» أولاً.';
        return out;
      }

      out.targetPage=out.currentPage+1;

      const beforeRows=tableRows().filter(r=>String(r.licenseNumber||'').trim());
      out.licensesBefore=beforeRows.map(r=>String(r.licenseNumber||'').trim());
      out.rowCountBefore=out.licensesBefore.length;
      out.checks.rowsRead=out.rowCountBefore>0;

      if(!out.rowCountBefore){
        out.reason='تعذر قراءة رخص الصفحة الحالية قبل الاختبار.';
        return out;
      }

      const beforeKey=out.licensesBefore.join('|');

      const tr=await tryCalibratedNextArrow(out.currentPage,out.targetPage,beforeKey);
      out.transitionResult=tr||null;

      if(!tr?.ok){
        out.reason=tr?.error||'فشل الانتقال باستخدام السهم المعاير.';
        return out;
      }

      await sleep(500);

      container=findPaginatorContainer()||container;
      out.afterPage=readCurrentPageFromPaginator(container);

      const afterRows=tableRows().filter(r=>String(r.licenseNumber||'').trim());
      out.licensesAfter=afterRows.map(r=>String(r.licenseNumber||'').trim());
      out.rowCountAfter=out.licensesAfter.length;

      out.checks.pageChanged=Number(out.afterPage)===Number(out.targetPage);
      out.checks.rowsChanged=
        out.licensesAfter.length>0 &&
        out.licensesAfter.join('|')!==beforeKey;

      if(out.checks.pageChanged && out.checks.rowsChanged){
        out.ok=true;
        out.reason=`نجح الانتقال بالسهم المعاير من الصفحة ${out.currentPage} إلى ${out.targetPage}.`;
      }else{
        out.reason=`تمت نقرة السهم المعاير لكن لم يثبت الانتقال. الصفحة بعد الاختبار: ${out.afterPage||'غير معروفة'}.`;
      }

      return out;
    }catch(e){
      out.reason='استثناء أثناء اختبار السهم المعاير: '+String(e?.message||e);
      return out;
    }
  }



  async function switchToSupervisorySection(){
    if(window.top!==window.self)return {ok:false,error:'يجب تنفيذ الانتقال من الإطار الرئيسي.'};
    if(!licenseRequestsListVisible())return {ok:false,error:'افتح صفحة «طلبات ادارة التراخيص» أولاً.'};

    const labels=['جهة اشرافية','جهة إشرافية','جهه اشرافيه','جهه إشرافية'];
    const matches=deepAll('button,a,[role="tab"],[role="button"],div,span')
      .filter(visible)
      .filter(el=>labels.some(x=>norm(rawNorm(el.innerText||el.textContent||''))===norm(x)));

    if(!matches.length)return {ok:false,error:'لم أجد زر «جهة اشرافية» في الصفحة الحالية.'};

    const el=[...matches].sort((a,b)=>{
      const ar=a.getBoundingClientRect(),br=b.getBoundingClientRect();
      const ac=!!a.closest?.('button,a,[role="tab"],[role="button"]');
      const bc=!!b.closest?.('button,a,[role="tab"],[role="button"]');
      if(ac!==bc)return bc-ac;
      return ar.width*ar.height-br.width*br.height;
    })[0];

    const target=el.closest?.('button,a,[role="tab"],[role="button"]')||el;
    const r=target.getBoundingClientRect();
    const x=r.left+r.width/2;
    const y=r.top+r.height/2;

    let clicked=false;
    try{clicked=!!(await realChromeClick(x,y))?.ok;}catch{}
    if(!clicked){
      try{target.click();clicked=true;}catch{}
    }
    if(!clicked)return {ok:false,error:'وجدت «جهة اشرافية» لكن تعذر النقر عليها.'};

    for(let i=0;i<30;i++){
      await sleep(160);
      const p=detectPage();
      const txt=norm(p.section||'');
      if(txt.includes(norm('اشراف')) || txt.includes(norm('إشراف'))){
        return {ok:true,section:p.section||'جهة اشرافية',x,y};
      }
    }

    // قد لا تعكس الواجهة active state بطريقة detectPage، لكن النقرة تمت.
    return {ok:true,section:'جهة اشرافية',x,y,verified:false};
  }



  function findDevelopedLicensesMainMenu(){
    // المطلوب في القائمة الرئيسية حسب الصورة:
    // "التراخيص" وبجواره/ضمنه شارة "النسخة المطورة".
    const all=deepAll('a,button,[role="button"],[role="menuitem"],div,span')
      .filter(visible);

    const licenseEls=all.filter(el=>{
      const t=rawNorm(el.innerText||el.textContent||'');
      return norm(t)===norm('التراخيص');
    });

    for(const el of licenseEls){
      let p=el;
      for(let level=0;level<5 && p;level++,p=p.parentElement){
        const txt=rawNorm(p.innerText||p.textContent||'');
        if(norm(txt).includes(norm('التراخيص')) && norm(txt).includes(norm('النسخة المطورة'))){
          return {
            labelEl:el,
            container:p,
            text:txt,
            target:el.closest?.('a,button,[role="button"],[role="menuitem"]')||el
          };
        }
      }
    }

    // fallback: حاوية كاملة تحتوي الكلمتين حتى لو DOM قسم النص إلى عناصر.
    const combined=all.find(el=>{
      const t=norm(rawNorm(el.innerText||el.textContent||''));
      return t.includes(norm('التراخيص')) && t.includes(norm('النسخة المطورة'));
    });
    if(combined){
      const label=deepAll('a,button,[role="button"],[role="menuitem"],div,span',combined)
        .filter(visible)
        .find(el=>norm(rawNorm(el.innerText||el.textContent||''))===norm('التراخيص'));
      return {
        labelEl:label||combined,
        container:combined,
        text:rawNorm(combined.innerText||combined.textContent||''),
        target:(label||combined).closest?.('a,button,[role="button"],[role="menuitem"]')||(label||combined)
      };
    }

    return null;
  }

  function findLicenseManagementSubMenu(){
    const variants=[
      'طلبات ادارة التراخيص',
      'طلبات إدارة التراخيص'
    ];

    const matches=deepAll('a,button,[role="button"],[role="menuitem"],div,span')
      .filter(visible)
      .filter(el=>{
        const t=rawNorm(el.innerText||el.textContent||'');
        return variants.some(v=>norm(t)===norm(v));
      });

    if(!matches.length)return null;

    const el=[...matches].sort((a,b)=>{
      const ac=!!a.closest?.('a,button,[role="button"],[role="menuitem"]');
      const bc=!!b.closest?.('a,button,[role="button"],[role="menuitem"]');
      if(ac!==bc)return bc-ac;
      const ar=a.getBoundingClientRect(),br=b.getBoundingClientRect();
      return ar.width*ar.height-br.width*br.height;
    })[0];

    const target=el.closest?.('a,button,[role="button"],[role="menuitem"]')||el;
    const cls=String(target.className||'')+' '+String(el.className||'');
    const selected=
      target.getAttribute?.('aria-current')==='page' ||
      target.getAttribute?.('aria-selected')==='true' ||
      /active|selected|current/i.test(cls);

    return {
      el,
      target,
      text:rawNorm(el.innerText||el.textContent||''),
      selected
    };
  }

  function validateDevelopedLicensesPage(){
    const main=findDevelopedLicensesMainMenu();
    const sub=findLicenseManagementSubMenu();
    const listReady=licenseRequestsListVisible();

    return {
      ok:!!main && !!sub && listReady,
      mainMenuFound:!!main,
      developedBadgeFound:!!main,
      mainMenuText:main?.text||'',
      subMenuFound:!!sub,
      subMenuText:sub?.text||'',
      subMenuSelected:!!sub?.selected,
      listReady,
      detectedPage:detectPage(),
      error:(!main
        ? 'لم أجد القائمة الرئيسية «التراخيص» المرتبطة بشارة «النسخة المطورة».'
        : (!sub
          ? 'وجدت «التراخيص - النسخة المطورة» لكن لم أجد القائمة الفرعية «طلبات ادارة التراخيص».'
          : (!listReady
            ? 'القائمة الرئيسية والفرعية موجودتان، لكن صفحة «طلبات ادارة التراخيص» ليست مفتوحة بعد.'
            : '')))
    };
  }

  async function ensureDevelopedLicensesManagementPage(){
    if(window.top!==window.self)return {ok:false,error:'يجب تنفيذ التحقق من الإطار الرئيسي.'};

    let main=findDevelopedLicensesMainMenu();
    if(!main){
      return {
        ok:false,
        stage:'main-developed-licenses-menu-not-found',
        error:'لم أجد في القائمة الرئيسية «التراخيص» مع شارة «النسخة المطورة».'
      };
    }

    // إذا القائمة الفرعية غير ظاهرة، اضغط القائمة الرئيسية لتوسيعها.
    let sub=findLicenseManagementSubMenu();
    if(!sub){
      const target=main.target;
      const r=target.getBoundingClientRect();
      const x=r.left+r.width/2,y=r.top+r.height/2;

      let clicked=false;
      try{clicked=!!(await realChromeClick(x,y))?.ok;}catch{}
      if(!clicked){try{target.click();clicked=true;}catch{}}
      if(!clicked){
        return {
          ok:false,
          stage:'open-developed-licenses-menu-failed',
          error:'وجدت «التراخيص - النسخة المطورة» لكن تعذر فتح القائمة الفرعية.'
        };
      }

      for(let i=0;i<25;i++){
        await sleep(140);
        sub=findLicenseManagementSubMenu();
        if(sub)break;
      }
    }

    if(!sub){
      return {
        ok:false,
        stage:'license-management-submenu-not-found',
        error:'لم يظهر خيار «طلبات ادارة التراخيص» بعد فتح «التراخيص - النسخة المطورة».'
      };
    }

    // إذا صفحة الطلبات ليست مفتوحة، اضغط العنوان الفرعي المطلوب بالضبط.
    if(!licenseRequestsListVisible()){
      const target=sub.target;
      const r=target.getBoundingClientRect();
      const x=r.left+r.width/2,y=r.top+r.height/2;

      let clicked=false;
      try{clicked=!!(await realChromeClick(x,y))?.ok;}catch{}
      if(!clicked){try{target.click();clicked=true;}catch{}}
      if(!clicked){
        return {
          ok:false,
          stage:'license-management-click-failed',
          error:'وجدت «طلبات ادارة التراخيص» لكن تعذر فتحها.'
        };
      }

      const ready=await waitUntil(()=>licenseRequestsListVisible(),55,180);
      if(!ready){
        return {
          ok:false,
          stage:'license-management-page-not-ready',
          error:'تم الضغط على «طلبات ادارة التراخيص» لكن جدول الطلبات لم يظهر.'
        };
      }
    }

    await sleep(350);
    const check=validateDevelopedLicensesPage();
    if(!check?.ok){
      return {
        ok:false,
        stage:'developed-licenses-path-not-verified',
        error:check?.error||'تعذر التحقق من مسار القائمة.',
        check
      };
    }

    return {
      ok:true,
      stage:'developed-licenses-management-ready',
      mainMenu:'التراخيص',
      versionBadge:'النسخة المطورة',
      subMenu:'طلبات ادارة التراخيص',
      listReady:true,
      section:detectPage()?.section||'غير محدد'
    };
  }

  async function switchToOwnerSection(){
    if(window.top!==window.self)return {ok:false,error:'يجب تنفيذ الانتقال من الإطار الرئيسي.'};
    if(!licenseRequestsListVisible())return {ok:false,error:'افتح صفحة «طلبات ادارة التراخيص» أولاً.'};

    const labels=['جهة مالكة','جهه مالكه','الجهة المالكة'];
    const matches=deepAll('button,a,[role="tab"],[role="button"],div,span')
      .filter(visible)
      .filter(el=>labels.some(x=>norm(rawNorm(el.innerText||el.textContent||''))===norm(x)));

    if(!matches.length)return {ok:false,error:'لم أجد زر «جهة مالكة» في الصفحة الحالية.'};

    const el=[...matches].sort((a,b)=>{
      const ar=a.getBoundingClientRect(),br=b.getBoundingClientRect();
      const ac=!!a.closest?.('button,a,[role="tab"],[role="button"]');
      const bc=!!b.closest?.('button,a,[role="tab"],[role="button"]');
      if(ac!==bc)return bc-ac;
      return ar.width*ar.height-br.width*br.height;
    })[0];

    const target=el.closest?.('button,a,[role="tab"],[role="button"]')||el;
    const r=target.getBoundingClientRect();
    const x=r.left+r.width/2,y=r.top+r.height/2;

    let clicked=false;
    try{clicked=!!(await realChromeClick(x,y))?.ok;}catch{}
    if(!clicked){try{target.click();clicked=true;}catch{}}
    if(!clicked)return {ok:false,error:'وجدت «جهة مالكة» لكن تعذر النقر عليها.'};

    await sleep(600);
    return {ok:true,section:'جهة مالكة',sectionType:'owner',x,y};
  }

  async function ensureSectionFirstPage(){
    const container=findPaginatorContainer();
    if(!container)return {ok:false,error:'لم أجد شريط الصفحات.'};
    const p=readCurrentPageFromPaginator(container);
    if(Number(p)===1)return {ok:true,page:1,changed:false};

    const jump=await changeToNextPageNumber(1);
    if(!jump?.ok)return {ok:false,error:jump?.error||'تعذر الرجوع للصفحة الأولى.'};

    await sleep(700);
    const after=readCurrentPageFromPaginator(findPaginatorContainer());
    return {ok:Number(after)===1,page:after,changed:true};
  }

  async function prepareSection(sectionType){
    let p=detectPage();
    if(sectionType==='owner'){
      if(p.sectionType!=='owner'){
        const sw=await switchToOwnerSection();
        if(!sw?.ok)return sw;
        await sleep(500);
      }
    }else{
      if(p.sectionType!=='supervisory'){
        const sw=await switchToSupervisorySection();
        if(!sw?.ok)return sw;
        await sleep(500);
      }
    }

    const first=await ensureSectionFirstPage();
    if(!first?.ok)return first;

    const size=await setItemsPerPage64();
    if(!size?.ok)return {ok:false,error:'تعذر ضبط 64 رخصة لكل صفحة: '+(size?.error||'')};

    await sleep(700);
    const rows=tableRows().filter(r=>String(r.licenseNumber||'').trim());
    const container=findPaginatorContainer();
    return {
      ok:true,
      sectionType,
      sectionName:sectionType==='owner'?'جهة مالكة':'جهة اشرافية',
      page:readCurrentPageFromPaginator(container)||1,
      totalPages:readTotalPagesFromPaginator(container)||1,
      rows:rows.length,
      itemsPerPage:readItemsPerPageFromPaginator(container)||64
    };
  }


  async function autoPrepareTargetLookupSources(){
    if(window.top!==window.self)return {ok:false,error:'يجب تنفيذ التهيئة من الإطار الرئيسي.'};

    const clickVersionMenu=async(versionLabel)=>{
      const all=deepAll('a,button,[role="button"],[role="menuitem"],div,span').filter(visible);
      const badges=all.filter(el=>norm(rawNorm(el.innerText||el.textContent||''))===norm(versionLabel));
      for(const badge of badges){
        let container=badge;
        for(let level=0;level<6&&container;level++,container=container.parentElement){
          const txt=norm(rawNorm(container.innerText||container.textContent||''));
          if(!txt.includes(norm('التراخيص'))||!txt.includes(norm(versionLabel)))continue;
          const labels=deepAll('a,button,[role="button"],[role="menuitem"],div,span',container)
            .filter(visible)
            .filter(el=>norm(rawNorm(el.innerText||el.textContent||''))===norm('التراخيص'));
          const el=labels[0]||badge;
          const target=el.closest?.('a,button,[role="button"],[role="menuitem"]')||container.closest?.('a,button,[role="button"],[role="menuitem"]')||el;
          const r=target.getBoundingClientRect();
          let clicked=false;
          try{clicked=!!(await realChromeClick(r.left+r.width/2,r.top+r.height/2))?.ok;}catch{}
          if(!clicked){try{target.click();clicked=true;}catch{}}
          if(clicked){await sleep(450);return {ok:true};}
        }
      }
      return {ok:false,error:`لم أجد قائمة ${versionLabel}.`};
    };

    const clickManagementSubMenu=async()=>{
      for(let retry=0;retry<20;retry++){
        const sub=findLicenseManagementSubMenu();
        if(sub){
          const target=sub.target;
          const r=target.getBoundingClientRect();
          let clicked=false;
          try{clicked=!!(await realChromeClick(r.left+r.width/2,r.top+r.height/2))?.ok;}catch{}
          if(!clicked){try{target.click();clicked=true;}catch{}}
          if(clicked){
            await waitUntil(()=>licenseRequestsListVisible(),45,160);
            await sleep(350);
            return {ok:true};
          }
        }
        await sleep(150);
      }
      return {ok:false,error:'لم أجد «طلبات ادارة التراخيص».'};
    };

    const result={ok:true,developed:{},legacy:{}};

    // Prime developed owner + supervisory contexts automatically. Merely switching
    // the visible section makes the center application issue its own authorized API
    // request, which the page-world collector observes without reading storage/tokens.
    try{
      const dev=await ensureDevelopedLicensesManagementPage();
      result.developed.path=dev;
      if(dev?.ok){
        result.developed.owner=await switchToOwnerSection();
        await sleep(650);
        result.developed.supervisory=await switchToSupervisorySection();
        await sleep(650);
      }
    }catch(e){result.developed.error=String(e?.message||e);}

    // Prime legacy management context with no user action. We intentionally use the
    // center's own UI so the center itself creates the authorized V1 request.
    try{
      const oldMenu=await clickVersionMenu('النسخة القديمة');
      result.legacy.menu=oldMenu;
      if(oldMenu?.ok){
        result.legacy.management=await clickManagementSubMenu();
        if(result.legacy.management?.ok){
          // Force a harmless list refresh/page-size action when possible so the V1
          // management request is observable even if the route was already cached.
          try{result.legacy.pageSize=await setItemsPerPage64();}catch{}
          await sleep(650);
        }
      }
    }catch(e){result.legacy.error=String(e?.message||e);}

    return result;
  }


  async function autoPrepareTargetLookupSource(sourceId){
    if(window.top!==window.self)return {ok:false,error:'يجب تنفيذ التهيئة من الإطار الرئيسي.'};
    const id=String(sourceId||'');
    // v0.26.76: a logged-out Center (redirected to #/registration/login) can never be
    // primed through its menus. Fail immediately and explicitly instead of looping.
    if(/#\/registration\/login/i.test(String(location.hash||location.href||''))){
      return {ok:false,sourceId:id,code:'CENTER_LOGIN_REQUIRED',error:'انتهت جلسة المركز: صفحة تسجيل الدخول مفتوحة.'};
    }
    // The center can leave several visible danger dialogs stacked above the side
    // navigation after opening a dedicated tab. They block real clicks even though
    // the authenticated list is already rendered underneath. Dismiss only generic
    // error-dialog "إغلاق" buttons; never touch logout/approval actions.
    for(let pass=0;pass<4;pass++){
      const blockers=deepAll('button').filter(visible).filter(el=>norm(rawNorm(el.innerText||el.textContent||''))===norm('إغلاق'));
      if(!blockers.length)break;
      for(const button of blockers){
        try{button.click();}catch{try{const r=button.getBoundingClientRect();await realChromeClick(r.left+r.width/2,r.top+r.height/2);}catch{}}
      }
      await sleep(180);
    }
    if(id==='v2-management-owner'){
      const page=await ensureDevelopedLicensesManagementPage();
      if(!page?.ok)return {ok:false,sourceId:id,page};
      // Always force a real owner-list request. Clicking an already-active tab may
      // not trigger Angular to call the API, leaving a stale/missing owner token.
      try{await switchToSupervisorySection();await sleep(350);}catch{}
      const section=await switchToOwnerSection();
      await sleep(900);
      try{await ensureSectionFirstPage();}catch{}
      await sleep(300);
      return {ok:!!section?.ok,sourceId:id,page,section};
    }
    if(id==='v2-management-supervisory'){
      const page=await ensureDevelopedLicensesManagementPage();
      if(!page?.ok)return {ok:false,sourceId:id,page};
      // Same principle for supervisory: toggle away then back to force the center
      // to emit a fresh flow/list request in the exact role context.
      try{await switchToOwnerSection();await sleep(350);}catch{}
      const section=await switchToSupervisorySection();
      await sleep(900);
      try{await ensureSectionFirstPage();}catch{}
      await sleep(300);
      return {ok:!!section?.ok,sourceId:id,page,section};
    }
    if(id==='v1-management'){
      // Feature (4) must explicitly enter: النسخة القديمة -> طلبات إدارة التراخيص.
      // Do not reuse the broad preparation routine here because another route may
      // become active first and the exact V1 management request may never be emitted.
      const oldMenu=await clickVersionMenu('النسخة القديمة');
      if(!oldMenu?.ok)return {ok:false,sourceId:id,menu:oldMenu,error:'تعذر فتح النسخة القديمة.'};
      const management=await clickManagementSubMenu();
      if(!management?.ok)return {ok:false,sourceId:id,menu:oldMenu,management,error:'تعذر فتح طلبات إدارة التراخيص في النسخة القديمة.'};
      try{await setItemsPerPage64();}catch{}
      await sleep(700);
      try{await ensureSectionFirstPage();}catch{}
      await sleep(350);
      return {ok:true,sourceId:id,menu:oldMenu,management};
    }
    if(id==='emergency-unblocking'){
      const route='#/restrictions-v2/main/unblocking-permit-requests/unblocking-permit-requests-list';
      if(location.hash!==route){location.hash=route;await sleep(1800)}
      await sleep(900);
      const emergencyType=deepAll('input,button,[role="combobox"],[role="option"],div,span').filter(visible).find(el=>norm(rawNorm(el.innerText||el.textContent||el.value||''))===norm('ترخيص طارئ'));
      if(emergencyType){try{(emergencyType.closest?.('button,[role="option"]')||emergencyType).click()}catch{}await sleep(900)}
      try{await ensureSectionFirstPage()}catch{}
      await sleep(700);
      return {ok:true,sourceId:id,route:location.hash,filter:'ترخيص طارئ'};
    }

    // v0.24.19 — Prime permit-list contexts automatically as well. The old code only
    // primed management requests, which left Coordinator/legacy permit sources waiting
    // for manual discovery. We navigate using the center UI so the center itself emits
    // the authorized request and the page-world observer captures the exact context.
    const clickVersionAndLicensesList=async(versionLabel)=>{
      const all=deepAll('a,button,[role="button"],[role="menuitem"],div,span').filter(visible);
      const badge=all.find(el=>norm(rawNorm(el.innerText||el.textContent||''))===norm(versionLabel));
      if(!badge)return {ok:false,error:`لم أجد ${versionLabel}.`};
      let container=badge;
      let main=null;
      for(let level=0;level<7&&container;level++,container=parentCross(container)){
        const txt=norm(rawNorm(container.innerText||container.textContent||''));
        if(!txt.includes(norm('التراخيص'))||!txt.includes(norm(versionLabel)))continue;
        const labels=deepAll('a,button,[role="button"],[role="menuitem"],div,span',container).filter(visible).filter(el=>norm(rawNorm(el.innerText||el.textContent||''))===norm('التراخيص'));
        main=labels[0]||badge;break;
      }
      if(!main)return {ok:false,error:`تعذر تحديد قائمة التراخيص لـ ${versionLabel}.`};
      const clickEl=async el=>{const t=el.closest?.('a,button,[role="button"],[role="menuitem"]')||el;const r=t.getBoundingClientRect();let ok=false;try{ok=!!(await realChromeClick(r.left+r.width/2,r.top+r.height/2))?.ok;}catch{}if(!ok){try{t.click();ok=true}catch{}}await sleep(450);return ok;};
      await clickEl(main);
      // Pick the deepest/smallest visible "التراخيص" entry after expanding. This is
      // normally the submenu item, not the version parent label.
      const candidates=deepAll('a,button,[role="button"],[role="menuitem"],div,span').filter(visible).filter(el=>norm(rawNorm(el.innerText||el.textContent||''))===norm('التراخيص')).sort((a,b)=>{const ar=a.getBoundingClientRect(),br=b.getBoundingClientRect();return ar.width*ar.height-br.width*br.height;});
      for(const el of candidates){
        if(el===main)continue;
        if(await clickEl(el)){await sleep(800);return {ok:true};}
      }
      // In some builds clicking the parent label itself opens the list directly.
      await sleep(700);return {ok:true,verified:false};
    };
    const switchPermitPersona=async(persona)=>{
      const variants=persona==='coordinator'?['Coordinator','COORDINATOR','منسق','المنسق']:['جهة مالكة','جهه مالكه','الجهة المالكة','SUPERVISOR'];
      const matches=deepAll('button,a,[role="tab"],[role="button"],div,span').filter(visible).filter(el=>variants.some(v=>norm(rawNorm(el.innerText||el.textContent||''))===norm(v)));
      if(!matches.length)return {ok:false,error:`لم أجد تبويب ${persona}.`};
      const el=matches[0],t=el.closest?.('button,a,[role="tab"],[role="button"]')||el,r=t.getBoundingClientRect();
      let ok=false;try{ok=!!(await realChromeClick(r.left+r.width/2,r.top+r.height/2))?.ok;}catch{}if(!ok){try{t.click();ok=true}catch{}}
      await sleep(900);try{await ensureSectionFirstPage();}catch{}return {ok};
    };
    if(id==='v2-permits-coordinator'||id==='v2-permits-owner'){
      const page=await clickVersionAndLicensesList('النسخة المطورة');
      if(!page?.ok)return {ok:false,sourceId:id,page};
      const persona=await switchPermitPersona(id==='v2-permits-coordinator'?'coordinator':'owner');
      return {ok:!!persona?.ok,sourceId:id,page,persona};
    }
    if(id==='v1-permits'){
      // Feature (4): this route is not considered prepared merely because the old
      // licenses page opened. Force the center to emit a fresh V1 permit-list call;
      // passive_inject.js will then verify the exact api:v1:permit auth + template.
      if(location.hash!=='#/permits/main/permits-list'){location.hash='/permits/main/permits-list';await sleep(1100);}
      const page=await clickVersionAndLicensesList('النسخة القديمة');
      if(!page?.ok)return {ok:false,sourceId:id,page,error:'تعذر فتح النسخة القديمة → التراخيص.'};
      // The legacy menu contains both "طلبات التراخيص" and "التراخيص". Text-only
      // matching can select permits-requests, which never emits /api/v1/permit/list.
      // Use the center's exact, observed legacy permits-list route.
      const exactLegacyList=deepAll('a').find(el=>String(el.getAttribute?.('href')||'').includes('#/permits/main/permits-list'));
      if(exactLegacyList){
        const r=exactLegacyList.getBoundingClientRect();let clicked=false;
        try{clicked=!!(await realChromeClick(r.left+r.width/2,r.top+r.height/2))?.ok;}catch{}
        if(!clicked){try{exactLegacyList.click();clicked=true;}catch{}}
        if(clicked)await sleep(900);
      }
      await sleep(500);
      try{await setItemsPerPage64();}catch{}
      await sleep(450);
      try{await ensureSectionFirstPage();}catch{}
      await sleep(550);
      // A second harmless pagination/page-size refresh covers the case where the
      // first list was served from the SPA cache and emitted no network request.
      try{await setItemsPerPage64();}catch{}
      await sleep(450);
      try{await ensureSectionFirstPage();}catch{}
      await sleep(650);
      return {ok:true,sourceId:id,page,forcedRequest:true};
    }
    return {ok:false,sourceId:id,error:'تعذر تجهيز هذا المسار تلقائيًا من واجهة المركز.'};
  }

  // v0.26.76: one prime routine per Center source. Concurrent requests (many page
  // workers hitting 401 together) JOIN the running routine instead of starting
  // overlapping UI-driving routines that click/toggle the same Center tab.
  const primeInFlightBySource=new Map();
  const PRIME_ABANDON_MS=45000;
  window.addEventListener('message',ev=>{
    if(ev.source!==window)return;
    const d=ev.data;
    if(!d||d.__rasidTargetPrime!==true||!d.primeId)return;
    (async()=>{
      const key=String(d.sourceId||'');
      let entry=primeInFlightBySource.get(key);
      if(entry&&Date.now()-entry.startedAt>PRIME_ABANDON_MS){primeInFlightBySource.delete(key);entry=null;}
      if(!entry){
        entry={startedAt:Date.now(),promise:null};
        entry.promise=(async()=>{
          try{return await autoPrepareTargetLookupSource(d.sourceId);}
          catch(e){return {ok:false,error:String(e?.message||e),sourceId:key};}
          finally{if(primeInFlightBySource.get(key)===entry)primeInFlightBySource.delete(key);}
        })();
        primeInFlightBySource.set(key,entry);
      }
      const result=await entry.promise;
      window.postMessage({__rasidTargetPrimeResult:true,primeId:d.primeId,requestId:d.requestId||'',sourceId:d.sourceId||'',result},'*');
    })();
  });

  async function forceStopImmediately(){
    rasidForceStopNow=true;
    const now=new Date().toISOString();

    try{
      const data=await chrome.storage.local.get(['rasidThreePageTestJob','rasidPageBatchJob']);
      const patch={rasidForceStop:true,rasidStopRequestedAt:now};

      if(data?.rasidThreePageTestJob){
        const j={
          ...data.rasidThreePageTestJob,
          status:'stopped',
          previousStatus:data.rasidThreePageTestJob.status||'',
          previousPhase:data.rasidThreePageTestJob.phase||'',
          phase:'stopped-by-user',
          error:'تم إيقاف كافة العمليات قسرياً بواسطة المستخدم.',
          stoppedAt:now
        };
        patch.rasidThreePageTestJob=j;
        try{await saveThreePageJob(j);}catch{}
      }

      if(data?.rasidPageBatchJob){
        patch.rasidPageBatchJob={
          ...data.rasidPageBatchJob,
          status:'stopped',
          previousStatus:data.rasidPageBatchJob.status||'',
          previousPhase:data.rasidPageBatchJob.phase||'',
          phase:'stopped-by-user',
          error:'تم إيقاف كافة العمليات قسرياً بواسطة المستخدم.',
          stoppedAt:now
        };
      }

      await chrome.storage.local.set(patch);
    }catch{}

    return {ok:true,stopped:true,at:now};
  }

  async function resumeAnalysisFromCheckpoint(){
    rasidForceStopNow=false;
    await chrome.storage.local.set({
      rasidForceStop:false,
      rasidStopRequestedAt:null,
      rasidResumedAt:new Date().toISOString()
    });

    let data=await chrome.storage.local.get(['rasidThreePageTestJob','rasidPageBatchJob']);
    let main=data?.rasidThreePageTestJob||null;
    let batch=data?.rasidPageBatchJob||null;

    if(!main){
      try{
        const db=await batchMessage({type:'DB_GET_PROGRESS'});
        main=db?.record?.job||null;
        if(main)await chrome.storage.local.set({rasidThreePageTestJob:main});
      }catch{}
    }

    if(!main)return {ok:false,error:'لا توجد نقطة تقدم محفوظة للاستئناف.'};

    const now=new Date().toISOString();

    main={
      ...main,
      status:'running',
      error:'',
      phase:'resume-from-checkpoint',
      resumedAt:now,
      resumeCount:Number(main.resumeCount||0)+1
    };
    await saveThreePageJob(main);

    // إذا كان الإيقاف حصل أثناء معالجة رخص الصفحة، استكملها أولاً من index المحفوظ.
    if(batch && Number(batch.index||0)<Number(batch.total||0)){
      batch={
        ...batch,
        status:'running',
        error:'',
        phase:(batch.previousPhase && batch.previousPhase!=='stopped-by-user')?batch.previousPhase:'list',
        resumedAt:now,
        resumeCount:Number(batch.resumeCount||0)+1
      };
      await chrome.storage.local.set({rasidPageBatchJob:batch});
      setTimeout(()=>runPageBatchJob(),50);
    }

    // المنسق الرئيسي سيقرأ آخر صفحة/قسم/صفحة مكتملة من التخزين ويكمل.
    setTimeout(()=>runThreePageTest(),250);

    return {
      ok:true,
      resumed:true,
      sectionName:main.sectionName||'',
      sectionPhase:main.sectionPhase||'',
      currentPage:Number(main.currentPage||0),
      lastCompletedPage:Number(main.lastCompletedPage||0),
      currentLicense:String(batch?.currentLicense||main.currentLicense||''),
      message:'تم استئناف المهمة من آخر نقطة محفوظة.'
    };
  }


  function officialExportCandidates(){
    const pageCheck=validateDevelopedLicensesPage();
    if(!pageCheck?.listReady){
      return {
        ok:false,
        error:'صفحة «طلبات ادارة التراخيص» ليست مفتوحة أو جدول الطلبات غير جاهز.',
        candidates:[]
      };
    }

    const exactLabels=[
      'تصدير',
      'تصدير اكسل',
      'تصدير إكسل',
      'تصدير excel',
      'تصدير الرخص',
      'تصدير قائمة الرخص',
      'تحميل اكسل',
      'تحميل إكسل',
      'تحميل excel',
      'export',
      'export excel'
    ];

    const exportWords=['تصدير','export'];
    const excelWords=['اكسل','إكسل','excel','xlsx','xls'];

    const nodes=deepAll('button,a,[role="button"],[title],[aria-label]')
      .filter(visible);

    const out=[];
    const seen=new Set();

    for(const el of nodes){
      const text=rawNorm(el.innerText||el.textContent||'');
      const title=rawNorm(el.getAttribute?.('title')||'');
      const aria=rawNorm(el.getAttribute?.('aria-label')||'');
      const all=rawNorm([text,title,aria].filter(Boolean).join(' '));
      const n=norm(all);

      if(!n)continue;

      let score=0,reasons=[];

      if(exactLabels.some(v=>n===norm(v))){
        score+=100; reasons.push('exact-label');
      }

      if(exportWords.some(v=>n.includes(norm(v)))){
        score+=40; reasons.push('export-word');
      }

      if(excelWords.some(v=>n.includes(norm(v)))){
        score+=35; reasons.push('excel-word');
      }

      // تجنب أزرار تنزيل المرفقات داخل صفوف الرخص.
      if(el.closest?.('tbody,tr,[role="row"]')){
        score-=60; reasons.push('inside-row');
      }

      // فضّل عناصر التحكم أعلى الصفحة فوق الجدول.
      const r=el.getBoundingClientRect();
      if(r.top>=0 && r.top<450){
        score+=15; reasons.push('upper-page');
      }

      const cls=String(el.className||'');
      if(/download|export|excel/i.test(cls)){
        score+=10; reasons.push('class-hint');
      }

      if(score<40)continue;

      const target=el.closest?.('button,a,[role="button"]')||el;
      const key=target.outerHTML?.slice(0,500)||`${all}|${Math.round(r.left)}|${Math.round(r.top)}`;
      if(seen.has(key))continue;
      seen.add(key);

      out.push({
        text,
        title,
        ariaLabel:aria,
        score,
        reasons,
        top:Math.round(r.top),
        left:Math.round(r.left),
        width:Math.round(r.width),
        height:Math.round(r.height),
        tag:String(target.tagName||'').toLowerCase(),
        disabled:!!target.disabled || target.getAttribute?.('aria-disabled')==='true',
        element:target
      });
    }

    out.sort((a,b)=>b.score-a.score);

    return {
      ok:true,
      pageCheck,
      candidates:out
    };
  }

  async function testOfficialExportButton(){
    if(window.top!==window.self){
      return {ok:false,error:'يجب تنفيذ اختبار التصدير من الإطار الرئيسي.'};
    }

    // أولاً تأكد من الوصول للمسار الصحيح.
    const path=await ensureDevelopedLicensesManagementPage();
    if(!path?.ok){
      return {
        ok:false,
        stage:'page-navigation',
        error:path?.error||'تعذر فتح «طلبات ادارة التراخيص».'
      };
    }

    await sleep(350);

    const scan=officialExportCandidates();
    if(!scan?.ok)return scan;

    const usable=(scan.candidates||[]).filter(c=>!c.disabled);

    if(!usable.length){
      return {
        ok:false,
        stage:'export-control-not-found',
        error:'لم أجد زر تصدير رسمي واضح في صفحة «طلبات ادارة التراخيص».',
        candidates:(scan.candidates||[]).map(({element,...rest})=>rest)
      };
    }

    const best=usable[0];

    // لا نضغط إذا المرشح ضعيف/ملتبس.
    if(best.score<70){
      return {
        ok:false,
        stage:'export-control-ambiguous',
        error:'وجدت عناصر محتملة للتصدير لكن لم أصل لمرشح موثوق بما يكفي للنقر تلقائياً.',
        candidates:usable.slice(0,10).map(({element,...rest})=>rest)
      };
    }

    const target=best.element;
    try{target.scrollIntoView({behavior:'auto',block:'center',inline:'nearest'});}catch{}
    await sleep(120);

    let clicked=false;
    try{
      target.click();
      clicked=true;
    }catch{}

    if(!clicked){
      try{
        const ev=new MouseEvent('click',{bubbles:true,cancelable:true,view:window});
        clicked=target.dispatchEvent(ev);
      }catch{}
    }

    return {
      ok:clicked,
      clicked,
      stage:'export-clicked',
      selected:{
        text:best.text,
        title:best.title,
        ariaLabel:best.ariaLabel,
        score:best.score,
        reasons:best.reasons,
        top:best.top,
        left:best.left,
        tag:best.tag
      },
      candidates:usable.slice(0,10).map(({element,...rest})=>rest),
      error:clicked?'':'تعذر تنفيذ نقرة DOM على زر التصدير الرسمي.'
    };
  }


  function exportDialogDiagnostics(){
    const selectors=[
      '[role="dialog"]',
      '.modal',
      '.dialog',
      '.cdk-overlay-pane',
      '.mat-dialog-container',
      '.mat-mdc-dialog-container',
      '.ant-modal',
      '.p-dialog',
      '.popover',
      '.dropdown-menu',
      '.menu',
      '[role="menu"]',
      '[role="listbox"]'
    ];

    const roots=[];
    const seen=new Set();

    for(const sel of selectors){
      for(const el of deepAll(sel).filter(visible)){
        if(seen.has(el))continue;
        seen.add(el);
        roots.push(el);
      }
    }

    // If no formal overlay root, inspect visible upper-layer containers with buttons/inputs.
    if(!roots.length){
      const fallback=deepAll('div,section,form')
        .filter(visible)
        .filter(el=>{
          const r=el.getBoundingClientRect();
          if(r.width<220 || r.height<80)return false;
          const z=parseInt(getComputedStyle(el).zIndex||'0',10);
          const hasControls=el.querySelector?.('button,input,select,[role="button"],[role="option"]');
          return hasControls && (z>=100 || getComputedStyle(el).position==='fixed');
        })
        .slice(0,20);
      roots.push(...fallback);
    }

    const dialogs=roots.slice(0,15).map((el,idx)=>{
      const r=el.getBoundingClientRect();
      const controls=[...el.querySelectorAll('button,a,input,select,option,[role="button"],[role="option"],[role="menuitem"],[aria-label],[title]')]
        .filter(visible)
        .slice(0,50)
        .map(c=>({
          tag:String(c.tagName||'').toLowerCase(),
          text:rawNorm(c.innerText||c.textContent||''),
          value:rawNorm(c.value||''),
          title:rawNorm(c.getAttribute?.('title')||''),
          ariaLabel:rawNorm(c.getAttribute?.('aria-label')||''),
          role:rawNorm(c.getAttribute?.('role')||''),
          disabled:!!c.disabled || c.getAttribute?.('aria-disabled')==='true'
        }));

      return {
        index:idx,
        text:rawNorm(el.innerText||el.textContent||'').slice(0,5000),
        top:Math.round(r.top),
        left:Math.round(r.left),
        width:Math.round(r.width),
        height:Math.round(r.height),
        className:String(el.className||'').slice(0,500),
        role:rawNorm(el.getAttribute?.('role')||''),
        controls
      };
    });

    // Also capture page-level visible controls likely related to export.
    const keywords=['تصدير','تحميل','excel','xlsx','xls','csv','بحث','تأكيد','تنفيذ','إنشاء','ارسال','إرسال','اختيار','اختر'];
    const related=deepAll('button,a,[role="button"],[role="menuitem"],[role="option"],label,input,select')
      .filter(visible)
      .map(el=>{
        const text=rawNorm([
          el.innerText||el.textContent||'',
          el.getAttribute?.('title')||'',
          el.getAttribute?.('aria-label')||'',
          el.value||''
        ].join(' '));
        return {el,text};
      })
      .filter(x=>{
        const n=norm(x.text);
        return keywords.some(k=>n.includes(norm(k)));
      })
      .slice(0,80)
      .map(({el,text})=>{
        const r=el.getBoundingClientRect();
        return {
          tag:String(el.tagName||'').toLowerCase(),
          text,
          top:Math.round(r.top),
          left:Math.round(r.left),
          disabled:!!el.disabled || el.getAttribute?.('aria-disabled')==='true'
        };
      });

    return {
      ok:true,
      url:location.href,
      title:document.title,
      dialogs,
      relatedControls:related
    };
  }

  async function testOfficialExportWithDiagnostics(){
    const click=await testOfficialExportButton();
    if(!click?.ok)return click;

    // Wait for any modal/dropdown/secondary action to appear.
    await sleep(1000);
    const d1=exportDialogDiagnostics();

    await sleep(1500);
    const d2=exportDialogDiagnostics();

    return {
      ok:true,
      clicked:true,
      selected:click.selected,
      diagnostics:{
        after1s:d1,
        after2_5s:d2
      }
    };
  }


  // ============================================================
  // v0.18.0 - Logical Worker page runner
  // Each logical worker owns pages: N, N+100, N+200, ...
  // This reuses the existing page navigation + page batch logic.
  // ============================================================

  async function waitForBatchDoneLocal(timeoutMs=20*60*1000){
    const started=Date.now();
    while(Date.now()-started<timeoutMs){
      const st=await batchStatus();
      if(!st?.exists)return {ok:false,error:'لم أجد حالة معالجة الصفحة.'};
      if(st.status==='done')return {ok:true,status:st};
      if(st.status==='paused' || st.status==='error' || st.status==='stopped' || st.status==='cancelled'){
        return {ok:false,error:st.error||`توقفت المعالجة بالحالة ${st.status}`,status:st};
      }
      if(await isForceStopRequested())return {ok:false,error:'تم إيقاف العملية بواسطة المستخدم.',status:st};
      await sleep(800);
    }
    return {ok:false,error:'انتهت مهلة انتظار معالجة الصفحة.'};
  }

  async function workerGoToPage(targetPage){
    targetPage=Number(targetPage||0);
    if(!Number.isFinite(targetPage) || targetPage<1){
      return {ok:false,error:'رقم الصفحة غير صالح.'};
    }

    if(!licenseRequestsListVisible()){
      const nav=await ensureDevelopedLicensesManagementPage();
      if(!nav?.ok)return {ok:false,error:nav?.error||'تعذر الوصول لقائمة طلبات التراخيص.'};
    }

    const p=detectPage();
    const current=Number(p?.pageNumber||readCurrentPageNumber?.()||0);

    if(current===targetPage){
      return {ok:true,page:targetPage,method:'already-there'};
    }

    // For random access we intentionally use the existing direct page-number jump,
    // not the frozen sequential calibrated-arrow logic.
    if(typeof changeToPageNumber==='function'){
      const r=await changeToPageNumber(targetPage);
      if(r?.ok){
        await waitUntil(()=>Number(detectPage()?.pageNumber||0)===targetPage,40,250);
        return {ok:true,page:targetPage,method:'page-number'};
      }
    }

    if(typeof ensurePageNumber==='function'){
      const r=await ensurePageNumber(targetPage);
      if(r?.ok){
        await waitUntil(()=>Number(detectPage()?.pageNumber||0)===targetPage,40,250);
        return {ok:true,page:targetPage,method:'ensure-page'};
      }
    }

    return {ok:false,error:`تعذر الانتقال مباشرة إلى الصفحة ${targetPage}.`};
  }

  async function runLogicalWorkerPage(targetPage, workerId, totalWorkers=100){
    if(window.top!==window.self){
      return {ok:false,error:'يجب تشغيل العامل في الإطار الرئيسي.'};
    }

    const nav=await ensureDevelopedLicensesManagementPage();
    if(!nav?.ok)return {ok:false,error:nav?.error||'تعذر فتح صفحة طلبات إدارة التراخيص.'};

    const jump=await workerGoToPage(targetPage);
    if(!jump?.ok)return jump;

    await sleep(350);

    // Reuse the proven 64-per-page logic exactly as-is.
    if(typeof setItemsPerPage64==='function'){
      const size=await setItemsPerPage64();
      if(!size?.ok){
        return {ok:false,error:size?.error||'تعذر تثبيت 64 عنصر لكل صفحة.',stage:'page-size'};
      }
    }

    await waitUntil(()=>tableRows().length>0,40,250);

    const rows=tableRows().filter(r=>String(r.licenseNumber||'').trim());
    if(!rows.length){
      return {ok:false,error:`لا توجد رخص ظاهرة في الصفحة ${targetPage}.`,stage:'rows'};
    }

    const sec=detectPage()?.sectionType||'owner';

    const start=await startPageBatch();
    if(!start?.ok){
      return {ok:false,error:start?.error||'تعذر بدء معالجة الصفحة.',stage:'page-batch-start'};
    }

    const done=await waitForBatchDoneLocal();
    if(!done?.ok)return {...done,stage:'page-batch'};

    return {
      ok:true,
      workerId:Number(workerId||0),
      totalWorkers:Number(totalWorkers||100),
      page:Number(targetPage),
      nextPage:Number(targetPage)+Number(totalWorkers||100),
      visibleRows:rows.length,
      sectionType:sec,
      batch:done.status||null
    };
  }



  // ============================================================
  // v0.18.1 - Auto Sharded Workers
  // Detect total records from the currently displayed paginator,
  // recalculate pages at 64 rows/page, then split every page into
  // disjoint chunks of 25 licenses.
  // ============================================================

  function parsePaginatorTotalItems(container){
    const txt=rawNorm(container?.innerText||container?.textContent||'');
    const patterns=[
      /من\s+([\d,٬]+)\s+عنصر/u,
      /إجمالي\s*[:：]?\s*([\d,٬]+)\s*(?:عنصر|سجل|طلب)?/u,
      /([\d,٬]+)\s+عنصر/u
    ];
    for(const rx of patterns){
      const m=txt.match(rx);
      if(m){
        const n=Number(String(m[1]).replace(/[,\u066C]/g,''));
        if(Number.isFinite(n) && n>0)return n;
      }
    }
    return null;
  }

  function paginationSnapshot(){
    const container=findPaginatorContainer();
    if(!container)return {ok:false,error:'لم أجد شريط الصفحات في الصفحة الحالية.'};

    const currentPage=readCurrentPageFromPaginator(container)||1;
    const pageSize=Number(currentPageSizeValue(container)||readItemsPerPageFromPaginator(container)||0);
    const visibleRows=tableRows().filter(r=>String(r.licenseNumber||'').trim()).length;
    const totalItems=parsePaginatorTotalItems(container);

    let currentPages=null;
    if(Number.isFinite(totalItems) && pageSize>0){
      currentPages=Math.ceil(totalItems/pageSize);
    }else{
      const txt=rawNorm(container.innerText||container.textContent||'');
      const nums=(txt.match(/\d+/g)||[]).map(Number).filter(Number.isFinite);
      currentPages=nums.length?Math.max(...nums):null;
    }

    if(!Number.isFinite(totalItems) || totalItems<=0){
      return {
        ok:false,
        error:'تعذر قراءة إجمالي عدد الرخص من شريط الصفحات.',
        currentPage,pageSize,visibleRows,currentPages
      };
    }

    const targetPageSize=64;
    const shardSize=25;
    const targetPages=Math.ceil(totalItems/targetPageSize);

    let taskCount=0;
    for(let p=1;p<=targetPages;p++){
      const remaining=totalItems-(p-1)*targetPageSize;
      const rowsOnPage=Math.min(targetPageSize,Math.max(0,remaining));
      taskCount+=Math.ceil(rowsOnPage/shardSize);
    }

    return {
      ok:true,
      currentPage,
      currentPageSize:pageSize,
      currentPages,
      visibleRows,
      totalItems,
      targetPageSize,
      targetPages,
      shardSize,
      taskCount,
      maxWorkers:Math.min(100,taskCount),
      sectionType:detectPage()?.sectionType||'owner',
      section:detectPage()?.section||''
    };
  }

  async function workerGoToExactPage(targetPage){
    targetPage=Number(targetPage||0);
    if(!Number.isFinite(targetPage)||targetPage<1)return {ok:false,error:'رقم صفحة العامل غير صالح.'};

    if(!licenseRequestsListVisible()){
      const nav=await ensureDevelopedLicensesManagementPage();
      if(!nav?.ok)return {ok:false,error:nav?.error||'تعذر فتح قائمة طلبات التراخيص.'};
    }

    let container=findPaginatorContainer();
    if(!container)return {ok:false,error:'لم أجد شريط الصفحات.'};
    const current=readCurrentPageFromPaginator(container);
    if(Number(current)===targetPage)return {ok:true,page:targetPage,method:'already-there'};

    // Random-access worker jump. The frozen calibrated arrow remains untouched
    // for ordinary sequential N→N+1 navigation.
    const jump=await changeToNextPageNumber(targetPage);
    if(!jump?.ok)return {ok:false,error:jump?.error||`تعذر الانتقال للصفحة ${targetPage}.`};

    const ready=await waitUntil(()=>{
      const p=readCurrentPageFromPaginator(findPaginatorContainer());
      const rows=tableRows().filter(r=>String(r.licenseNumber||'').trim());
      return Number(p)===targetPage && rows.length>0;
    },70,180);

    return ready
      ? {ok:true,page:targetPage,method:jump.method||'direct-page-number'}
      : {ok:false,error:`انتقلت للصفحة ${targetPage} لكن الصفوف لم تثبت.`};
  }

  async function waitWorkerBatchDone(timeoutMs=30*60*1000){
    const started=Date.now();
    while(Date.now()-started<timeoutMs){
      const st=await batchStatus();
      if(!st?.exists)return {ok:false,error:'لم أجد حالة العامل.'};
      if(st.status==='done')return {ok:true,status:st};
      if(['paused','error','stopped','cancelled'].includes(st.status)){
        return {ok:false,error:st.error||`توقفت المهمة بالحالة ${st.status}`,status:st};
      }
      await sleep(650);
    }
    return {ok:false,error:'انتهت مهلة انتظار العامل.'};
  }

  async function startWorkerSubsetBatch(rows,taskMeta){
    const ctx=await currentChromeTabContext();
    if(!Number.isInteger(ctx.tabId))return {ok:false,error:'تعذر تثبيت تبويب العامل.'};

    const unique=[];
    const seen=new Set();
    for(const row of rows||[]){
      const n=String(row?.licenseNumber||'').trim();
      if(!n || seen.has(n))continue;
      seen.add(n);
      unique.push(row);
    }

    if(!unique.length){
      return {ok:true,empty:true,total:0};
    }

    const storageKey=`rasidWorkerBatchJob_${ctx.tabId}`;
    const queue=unique.map(r=>({
      licenseNumber:String(r.licenseNumber||'').trim(),
      requestNumber:r.requestNumber||'',
      rowIndex:Number(r.rowIndex||0)
    }));

    const job={
      status:'running',
      phase:'list',
      index:0,
      total:queue.length,
      queue,
      boundTabId:ctx.tabId,
      boundOrigin:location.origin,
      boundStartUrl:location.href,
      completed:[],
      failed:[],
      currentLicense:'',
      section:detectPage()?.section||'غير محدد',
      startedAt:new Date().toISOString(),
      workerMode:true,
      workerTaskId:String(taskMeta?.taskId||''),
      workerId:Number(taskMeta?.workerId||0),
      workerPage:Number(taskMeta?.page||0),
      storageKey
    };
    await chrome.storage.local.set({[storageKey]:job});
    setTimeout(runPageBatchJob,100);
    return {ok:true,total:queue.length,storageKey};
  }

  async function runAutoShardTask(task,workerId){
    if(window.top!==window.self)return {ok:false,error:'يجب تشغيل العامل في الإطار الرئيسي.'};

    const page=Number(task?.page||0);
    const from=Number(task?.from||0);
    const to=Number(task?.to||0);
    const taskId=String(task?.id||'');
    if(!page || from<0 || to<=from || !taskId){
      return {ok:false,error:'بيانات مهمة العامل غير مكتملة.'};
    }

    const nav=await ensureDevelopedLicensesManagementPage();
    if(!nav?.ok)return {ok:false,error:nav?.error||'تعذر فتح طلبات ادارة التراخيص.',stage:'navigation'};

    // v0.18.3 critical fix:
    // First convert this worker tab to the proven 64/page mode.
    // Only after the paginator recalculates from ~687 pages to ~86 pages
    // do we jump to the worker's target page.
    const size=await setItemsPerPage64();
    if(!size?.ok)return {ok:false,error:size?.error||'تعذر تغيير العرض إلى 64.',stage:'page-size'};

    const sizeReady=await waitUntil(()=>{
      const c=findPaginatorContainer();
      const ps=Number(currentPageSizeValue(c)||readItemsPerPageFromPaginator(c)||0);
      return ps===64 && tableRows().filter(r=>String(r.licenseNumber||'').trim()).length>0;
    },60,180);
    if(!sizeReady){
      return {ok:false,error:'تم اختيار 64 لكن شريط الصفحات لم يثبت على 64.',stage:'page-size-verify'};
    }

    const jump=await workerGoToExactPage(page);
    if(!jump?.ok)return {...jump,stage:'page-jump'};

    await waitUntil(()=>tableRows().filter(r=>String(r.licenseNumber||'').trim()).length>0,50,180);
    const allRows=tableRows().filter(r=>String(r.licenseNumber||'').trim());
    if(!allRows.length){
      return {ok:false,error:`الصفحة ${page} لا تحتوي صفوفاً بعد تثبيت 64.`,stage:'rows-after-jump'};
    }

    // Only this worker's non-overlapping slice.
    const slice=allRows.slice(from,Math.min(to,allRows.length));
    const localSeen=new Set();
    const clean=slice.filter(r=>{
      const n=String(r.licenseNumber||'').trim();
      if(!n || localSeen.has(n))return false;
      localSeen.add(n);
      return true;
    });

    if(!clean.length){
      return {
        ok:true,
        taskId,workerId,page,from,to,
        visibleRows:allRows.length,
        discovered:0,claimed:0,skipped:0,completed:0,failed:0,
        empty:true
      };
    }

    // Central background planner:
    // - skips existing complete/unchanged licenses
    // - updates status-only records without opening details
    // - atomically claims only licenses not owned by another worker
    const plan=await batchMessage({
      type:'WORKER_PLAN_AND_CLAIM',
      taskId,
      workerId,
      page,
      rows:clean,
      section:detectPage()?.section,
      sectionType:detectPage()?.sectionType||'owner'
    });
    if(!plan?.ok)return {ok:false,error:plan?.error||'فشل التخطيط ومنع التكرار.',stage:'claim'};

    const claimedRows=Array.isArray(plan.claimedRows)?plan.claimedRows:[];
    let batchDone={ok:true,status:{completedItems:[],failedItems:[]}};
    if(claimedRows.length){
      const started=await startWorkerSubsetBatch(claimedRows,{taskId,workerId,page});
      if(!started?.ok)return {...started,stage:'worker-batch-start'};
      batchDone=await waitWorkerBatchDone();
      if(!batchDone?.ok){
        await batchMessage({
          type:'WORKER_FINISH_TASK',
          taskId,
          workerId,
          page,
          completed:batchDone?.status?.completedItems||[],
          failed:batchDone?.status?.failedItems||[],
          statusUpdated:plan.statusUpdated||[],
          sectionType:detectPage()?.sectionType||'owner',
          releaseAll:true
        });
        return {...batchDone,stage:'worker-batch'};
      }
    }

    const completedItems=batchDone?.status?.completedItems||[];
    const failedItems=batchDone?.status?.failedItems||[];

    const finish=await batchMessage({
      type:'WORKER_FINISH_TASK',
      taskId,
      workerId,
      page,
      completed:completedItems,
      failed:failedItems,
      statusUpdated:plan.statusUpdated||[],
      sectionType:detectPage()?.sectionType||'owner'
    });

    return {
      ok:!!finish?.ok,
      taskId,workerId,page,from,to,
      visibleRows:allRows.length,
      discovered:clean.length,
      claimed:claimedRows.length,
      skipped:Number(plan.skippedComplete||0)+Number(plan.skippedClaimed||0),
      skippedComplete:Number(plan.skippedComplete||0),
      skippedClaimed:Number(plan.skippedClaimed||0),
      statusUpdated:Number(plan.statusUpdated?.length||0),
      completed:completedItems.length,
      failed:failedItems.length,
      needsRetry:failedItems.length>0,
      sync:finish?.sync||null,
      error:finish?.error||''
    };
  }



  // ============================================================
  // v0.18.4 - Durable worker task runner
  //
  // Important architecture fix:
  // Never keep chrome.runtime.sendMessage open while this tab navigates.
  // The background only sends a short START command.
  // The task is stored under a tab-specific storage key and this content
  // script resumes it after each navigation until it reaches a terminal state.
  // ============================================================

  async function durableWorkerTaskKey(){
    const ctx=await currentChromeTabContext();
    return Number.isInteger(ctx?.tabId) ? `rasidDurableWorkerTask_${ctx.tabId}` : null;
  }

  async function getDurableWorkerTask(){
    const key=await durableWorkerTaskKey();
    if(!key)return null;
    return (await chrome.storage.local.get(key))[key]||null;
  }

  async function setDurableWorkerTask(task){
    const key=await durableWorkerTaskKey();
    if(!key)throw new Error('تعذر إنشاء مفتاح المهمة الدائمة.');
    task.storageKey=key;
    await chrome.storage.local.set({[key]:task});
    return task;
  }

  async function patchDurableWorkerTask(patch){
    const cur=await getDurableWorkerTask()||{};
    return setDurableWorkerTask({...cur,...patch,updatedAt:new Date().toISOString()});
  }

  async function reportDurableWorkerProgress(task,extra={}){
    try{
      await batchMessage({
        type:'DURABLE_WORKER_PROGRESS',
        workerId:task.workerId,
        taskId:task.taskId,
        tabId:task.tabId,
        page:task.page,
        phase:task.phase,
        status:task.status,
        ...extra
      });
    }catch{}
  }

  async function startDurableAutoShardTask(task,workerId){
    const ctx=await currentChromeTabContext();
    if(!Number.isInteger(ctx?.tabId))return {ok:false,error:'تعذر تحديد تبويب العامل.'};

    const state={
      version:'0.18.4',
      workerMode:true,
      durable:true,
      workerId:Number(workerId||0),
      tabId:ctx.tabId,
      taskId:String(task?.id||''),
      page:Number(task?.page||0),
      from:Number(task?.from||0),
      to:Number(task?.to||0),
      size:Number(task?.size||0),
      status:'running',
      phase:'navigation',
      startedAt:new Date().toISOString(),
      updatedAt:new Date().toISOString(),
      retries:0,
      result:null,
      lastError:''
    };

    if(!state.workerId || !state.taskId || !state.page){
      return {ok:false,error:'بيانات مهمة العامل غير مكتملة.'};
    }

    await setDurableWorkerTask(state);
    setTimeout(resumeDurableAutoShardTask,80);
    return {ok:true,accepted:true,taskId:state.taskId,workerId:state.workerId,tabId:state.tabId};
  }

  async function durableFail(task,stage,error){
    const result={
      ok:false,
      taskId:task.taskId,
      workerId:task.workerId,
      page:task.page,
      stage,
      error:String(error||'فشل غير محدد'),
      failed:Number(task.size||0),
      completed:0,
      skipped:0,
      claimed:0
    };
    const next=await patchDurableWorkerTask({
      status:'error',
      phase:stage,
      lastError:result.error,
      result,
      finishedAt:new Date().toISOString()
    });
    await reportDurableWorkerProgress(next,{terminal:true,result});
    return result;
  }

  async function resumeDurableAutoShardTask(){
    if(window.top!==window.self)return;

    let task=await getDurableWorkerTask();
    if(!task || task.durable!==true || task.status!=='running')return;

    try{
      // 1. Always ensure correct page first. This may navigate the tab.
      // Since state is durable, losing this JS execution is expected and safe.
      if(task.phase==='navigation'){
        const nav=await ensureDevelopedLicensesManagementPage();
        if(!nav?.ok){
          await durableFail(task,'navigation',nav?.error||'تعذر فتح طلبات ادارة التراخيص.');
          return;
        }
        task=await patchDurableWorkerTask({phase:'page-size'});
      }

      // 2. Switch 8 -> 64 before interpreting worker page number.
      if(task.phase==='page-size'){
        const size=await setItemsPerPage64();
        if(!size?.ok){
          await durableFail(task,'page-size',size?.error||'تعذر تغيير العرض إلى 64.');
          return;
        }
        const sizeReady=await waitUntil(()=>{
          const c=findPaginatorContainer();
          const ps=Number(currentPageSizeValue(c)||readItemsPerPageFromPaginator(c)||0);
          return ps===64 && tableRows().filter(r=>String(r.licenseNumber||'').trim()).length>0;
        },70,180);

        if(!sizeReady){
          await durableFail(task,'page-size-verify','تم اختيار 64 لكن شريط الصفحات لم يثبت على 64.');
          return;
        }
        task=await patchDurableWorkerTask({phase:'page-jump'});
      }

      // 3. Random-access jump only after 64 is stable.
      if(task.phase==='page-jump'){
        const current=readCurrentPageFromPaginator(findPaginatorContainer());
        if(Number(current)!==Number(task.page)){
          // Store the next phase BEFORE the click/navigation.
          task=await patchDurableWorkerTask({phase:'page-jump-wait'});
          const jump=await changeToNextPageNumber(Number(task.page));
          if(!jump?.ok){
            await durableFail(task,'page-jump',jump?.error||`تعذر الانتقال للصفحة ${task.page}.`);
            return;
          }
          // If navigation occurs here, the next content-script instance resumes.
          setTimeout(resumeDurableAutoShardTask,250);
          return;
        }
        task=await patchDurableWorkerTask({phase:'slice'});
      }

      if(task.phase==='page-jump-wait'){
        const ready=await waitUntil(()=>{
          const p=readCurrentPageFromPaginator(findPaginatorContainer());
          const rows=tableRows().filter(r=>String(r.licenseNumber||'').trim());
          return Number(p)===Number(task.page) && rows.length>0;
        },80,180);
        if(!ready){
          await durableFail(task,'page-jump',`لم تثبت الصفحة ${task.page} بعد القفز.`);
          return;
        }
        task=await patchDurableWorkerTask({phase:'slice'});
      }

      // 4. Take only this task's disjoint 25/25/remainder slice.
      if(task.phase==='slice'){
        const allRows=tableRows().filter(r=>String(r.licenseNumber||'').trim());
        if(!allRows.length){
          await durableFail(task,'rows-after-jump',`الصفحة ${task.page} لا تحتوي صفوفاً بعد تثبيت 64.`);
          return;
        }

        const slice=allRows.slice(Number(task.from||0),Math.min(Number(task.to||0),allRows.length));
        const seen=new Set();
        const clean=slice.filter(r=>{
          const n=String(r.licenseNumber||'').trim();
          if(!n || seen.has(n))return false;
          seen.add(n);
          return true;
        });

        if(!clean.length){
          const result={
            ok:true,taskId:task.taskId,workerId:task.workerId,page:task.page,
            from:task.from,to:task.to,visibleRows:allRows.length,
            discovered:0,claimed:0,skipped:0,completed:0,failed:0,empty:true
          };
          const done=await patchDurableWorkerTask({
            status:'done',phase:'done',result,finishedAt:new Date().toISOString()
          });
          await reportDurableWorkerProgress(done,{terminal:true,result});
          return;
        }

        const plan=await batchMessage({
          type:'WORKER_PLAN_AND_CLAIM',
          taskId:task.taskId,
          workerId:task.workerId,
          page:task.page,
          rows:clean,
          section:detectPage()?.section,
          sectionType:detectPage()?.sectionType||'owner'
        });
        if(!plan?.ok){
          await durableFail(task,'claim',plan?.error||'فشل التخطيط ومنع التكرار.');
          return;
        }

        await patchDurableWorkerTask({
          phase:'processing',
          discovered:clean.length,
          claimedRows:plan.claimedRows||[],
          skippedComplete:Number(plan.skippedComplete||0),
          skippedClaimed:Number(plan.skippedClaimed||0),
          statusUpdated:plan.statusUpdated||[],
          visibleRows:allRows.length
        });
        task=await getDurableWorkerTask();
      }

      // 5. Run the old proven per-license batch only on claimed rows.
      if(task.phase==='processing'){
        const claimedRows=Array.isArray(task.claimedRows)?task.claimedRows:[];
        let completedItems=[], failedItems=[];

        if(claimedRows.length){
          const started=await startWorkerSubsetBatch(claimedRows,{
            taskId:task.taskId,workerId:task.workerId,page:task.page
          });
          if(!started?.ok){
            await durableFail(task,'worker-batch-start',started?.error||'تعذر بدء معالجة الرخص.');
            return;
          }

          const done=await waitWorkerBatchDone();
          completedItems=done?.status?.completedItems||[];
          failedItems=done?.status?.failedItems||[];

          if(!done?.ok){
            await batchMessage({
              type:'WORKER_FINISH_TASK',
              taskId:task.taskId,
              workerId:task.workerId,
              page:task.page,
              completed:completedItems,
              failed:failedItems,
              statusUpdated:task.statusUpdated||[],
              sectionType:detectPage()?.sectionType||'owner',
              releaseAll:true
            });
            await durableFail(task,'worker-batch',done?.error||'توقفت معالجة الرخص.');
            return;
          }
        }

        task=await patchDurableWorkerTask({
          phase:'finalize',
          completedItems,
          failedItems
        });
      }

      // 6. Release claims / batch Google sync and report a terminal result.
      if(task.phase==='finalize'){
        const finish=await batchMessage({
          type:'WORKER_FINISH_TASK',
          taskId:task.taskId,
          workerId:task.workerId,
          page:task.page,
          completed:task.completedItems||[],
          failed:task.failedItems||[],
          statusUpdated:task.statusUpdated||[],
          sectionType:detectPage()?.sectionType||'owner'
        });

        const result={
          ok:!!finish?.ok,
          taskId:task.taskId,
          workerId:task.workerId,
          page:task.page,
          from:task.from,to:task.to,
          visibleRows:Number(task.visibleRows||0),
          discovered:Number(task.discovered||0),
          claimed:Array.isArray(task.claimedRows)?task.claimedRows.length:0,
          skipped:Number(task.skippedComplete||0)+Number(task.skippedClaimed||0),
          skippedComplete:Number(task.skippedComplete||0),
          skippedClaimed:Number(task.skippedClaimed||0),
          statusUpdated:Array.isArray(task.statusUpdated)?task.statusUpdated.length:0,
          completed:Array.isArray(task.completedItems)?task.completedItems.length:0,
          failed:Array.isArray(task.failedItems)?task.failedItems.length:0,
          sync:finish?.sync||null,
          error:finish?.error||''
        };

        const done=await patchDurableWorkerTask({
          status:result.ok?'done':'error',
          phase:result.ok?'done':'finalize',
          result,
          lastError:result.error||'',
          finishedAt:new Date().toISOString()
        });
        await reportDurableWorkerProgress(done,{terminal:true,result});
        return;
      }

    }catch(e){
      task=await getDurableWorkerTask()||task;
      await durableFail(task,task?.phase||'unknown',String(e?.message||e));
    }
  }

  // Resume durable worker automatically after every page load.
  setTimeout(()=>{ resumeDurableAutoShardTask().catch(()=>{}); },450);


const CONTENT_MESSAGE_TYPES=new Set(['AUTO_PREPARE_TARGET_LOOKUP','AUTO_SHARD_SNAPSHOT','CALIBRATE_BAN_ACTION','CALIBRATE_NEXT_PAGE_ARROW','CALIBRATE_PAGINATION','CHECK_DEVELOPED_LICENSES_PAGE','EXPORT_DIALOG_DIAGNOSTICS','EXTRACT_DETAILS','EXTRACT_LICENSE_COMPLETE','FORCE_STOP_NOW','OPEN_ROW_DETAILS','PAGE_BATCH_STATUS','RESUME_ANALYSIS_FROM_CHECKPOINT','RETURN_TO_LICENSE_REQUESTS','RUN_AUTO_SHARD_TASK','RUN_LOGICAL_WORKER_PAGE','SCAN_OFFICIAL_EXPORT','SCAN_PAGE','SET_PAGE_SIZE_64','START_DURABLE_AUTO_SHARD_TASK','START_FULL_ANALYSIS','START_PAGE_BATCH','START_SPEED_PROFILER','START_THREE_PAGE_TEST','SWITCH_SUPERVISORY_SECTION','TEST_NEXT_PAGE_TRANSITION','TEST_OFFICIAL_EXPORT','TEST_OFFICIAL_EXPORT_DIAGNOSTIC','THREE_PAGE_BACKGROUND_RESUME','THREE_PAGE_FORCE_CONTINUE','THREE_PAGE_TEST_STATUS','WORKER_GOTO_PAGE']);
chrome.runtime.onMessage.addListener((msg,sender,sendResponse)=>{
  if(!msg||!CONTENT_MESSAGE_TYPES.has(String(msg.type||'')))return false;
  (async()=>{try{
    if(msg?.type==='SCAN_PAGE')sendResponse({ok:true,page:detectPage(),rows:tableRows()});
    else if(msg?.type==='OPEN_ROW_DETAILS')sendResponse(await openDetailsForRow(msg.rowIndex||0));
    else if(msg?.type==='EXTRACT_DETAILS')sendResponse({ok:true,page:detectPage(),details:await extractRequiredLicenseFields()});
    else if(msg?.type==='EXTRACT_LICENSE_COMPLETE')sendResponse({ok:true,page:detectPage(),details:await extractRequiredLicenseFields()});
    else if(msg?.type==='CALIBRATE_BAN_ACTION')sendResponse(await calibrateBanDotsPixelByPixel());
    else if(msg?.type==='RETURN_TO_LICENSE_REQUESTS')sendResponse(await returnToLicenseRequestsList());
    else if(msg?.type==='START_PAGE_BATCH')sendResponse(await startPageBatch());
    else if(msg?.type==='START_SPEED_PROFILER')sendResponse(await startSpeedProfiler());
    else if(msg?.type==='RUN_LOGICAL_WORKER_PAGE')sendResponse(await runLogicalWorkerPage(msg.page,msg.workerId,msg.totalWorkers||100));
    else if(msg?.type==='WORKER_GOTO_PAGE')sendResponse(await workerGoToPage(msg.page));
    else if(msg?.type==='AUTO_SHARD_SNAPSHOT')sendResponse(paginationSnapshot());
    else if(msg?.type==='RUN_AUTO_SHARD_TASK')sendResponse(await runAutoShardTask(msg.task,msg.workerId));
    else if(msg?.type==='START_DURABLE_AUTO_SHARD_TASK')sendResponse(await startDurableAutoShardTask(msg.task,msg.workerId));
    else if(msg?.type==='PAGE_BATCH_STATUS')sendResponse(await batchStatus());
    else if(msg?.type==='START_THREE_PAGE_TEST')sendResponse(await startThreePageTest());
    else if(msg?.type==='START_FULL_ANALYSIS')sendResponse(await startFullAnalysis());
    else if(msg?.type==='TEST_NEXT_PAGE_TRANSITION')sendResponse(await testNextPageTransition());
    else if(msg?.type==='CALIBRATE_NEXT_PAGE_ARROW')sendResponse(await calibrateNextArrow());
    else if(msg?.type==='SET_PAGE_SIZE_64')sendResponse(await setItemsPerPage64());
    else if(msg?.type==='SWITCH_SUPERVISORY_SECTION')sendResponse(await switchToSupervisorySection());
    else if(msg?.type==='CHECK_DEVELOPED_LICENSES_PAGE')sendResponse(await ensureDevelopedLicensesManagementPage());
    else if(msg?.type==='SCAN_OFFICIAL_EXPORT')sendResponse((()=>{const r=officialExportCandidates();return {...r,candidates:(r.candidates||[]).map(({element,...rest})=>rest)};})());
    else if(msg?.type==='TEST_OFFICIAL_EXPORT')sendResponse(await testOfficialExportButton());
    else if(msg?.type==='TEST_OFFICIAL_EXPORT_DIAGNOSTIC')sendResponse(await testOfficialExportWithDiagnostics());
    else if(msg?.type==='EXPORT_DIALOG_DIAGNOSTICS')sendResponse(exportDialogDiagnostics());
    else if(msg?.type==='AUTO_PREPARE_TARGET_LOOKUP')sendResponse(await autoPrepareTargetLookupSources());
    else if(msg?.type==='FORCE_STOP_NOW')sendResponse(await forceStopImmediately());
    else if(msg?.type==='RESUME_ANALYSIS_FROM_CHECKPOINT')sendResponse(await resumeAnalysisFromCheckpoint());
    else if(msg?.type==='THREE_PAGE_TEST_STATUS')sendResponse(await threePageStatus());
    else if(msg?.type==='THREE_PAGE_FORCE_CONTINUE'){
      const j=await getThreePageJob();
      if(!j){
        sendResponse({ok:false,error:'لا توجد مهمة ثلاث صفحات.'});
      }else if(!(await batchBelongsToThisTab(j))){
        sendResponse({ok:false,error:'هذه المهمة مرتبطة بتبويب منصة التراخيص الأصلي فقط.'});
      }else{
        j.status='running';
        j.error='';
        j.phase='force-continue';
        j.retryContinueCount=(j.retryContinueCount||0)+1;
        await saveThreePageJob(j);
        setTimeout(()=>runThreePageTest(),50);
        sendResponse({ok:true});
      }
    }
    else if(msg?.type==='THREE_PAGE_BACKGROUND_RESUME'){
      const j=await getThreePageJob();
      if(j && await batchBelongsToThisTab(j)){
        if(j.status==='paused' && j.phase==='waiting-next-page'){
          j.status='running';
          j.error='';
          j.phase='background-resume';
          await saveThreePageJob(j);
        }
        if(j.status==='running'){
          setTimeout(()=>runThreePageTest(),30);
          sendResponse({ok:true,status:j.status,page:j.currentPage});
        }else{
          sendResponse({ok:false,status:j.status,error:j.error||'المهمة ليست في حالة تشغيل.'});
        }
      }else{
        sendResponse({ok:false,error:'ليست هذه علامة التبويب المرتبطة بالمهمة.'});
      }
    }
    else if(msg?.type==='CALIBRATE_PAGINATION')sendResponse(await calibratePaginationControls());
  }catch(e){sendResponse({ok:false,error:String(e?.message||e)});}})();return true;});
})();


// ================= Passive API Discovery Bridge =================
(() => {
  if (window.__RASID_PASSIVE_BRIDGE_INSTALLED__) return;
  window.__RASID_PASSIVE_BRIDGE_INSTALLED__ = true;

  function classifyPassiveCapture(capture){
    const combined=String(capture.url||'')+'\n'+String(capture.postData||'')+'\n'+String(capture.bodyPreview||'');
    const groups={
      list:['رقم الرخصة','licenseNumber','licenseNo','رقم الطلب','requestNumber','حالة الطلب','pageSize','pageNumber','totalElements','totalCount'],
      detail:['اسم المقاول','اسم الاستشاري','مدة الحفر','تاريخ بداية الحفر','تاريخ انتهاء الحفر','طول المسار','عرض المسار','عمق المسار','نوع الحفر','طريقة الحفر','licenseDetails','contractor','consultant'],
      streets:['اسم الشارع','عرض الشارع','streetName','streetWidth','streets'],
      ban:['بيانات رفع الحظر','مشرف الحظر','نوع الحظر','رفع الحظر','ban','restriction','supervisor']
    };
    let best='other',score=0,hits=[];
    const low=combined.toLowerCase();
    for(const [type,words] of Object.entries(groups)){
      const hs=words.filter(w=>low.includes(String(w).toLowerCase()));
      if(hs.length>score){best=type;score=hs.length;hits=hs;}
    }
    const nums=combined.match(/\b\d{6,12}\b/g)||[];
    if(nums.length>=8 && best==='other'){best='list';score=1;hits=['many-license-like-numbers'];}
    return {candidateType:best,candidateScore:score,candidateHits:hits};
  }

  let rasidDirectEventQueue=Promise.resolve();
  const acknowledgeDirectCheckpoint=(payload,ok,response)=>{
    const checkpointAckId=String(payload?.checkpointAckId||'');if(!checkpointAckId)return;
    window.postMessage({__rasidDirectCollectorAck:true,checkpointAckId,ok:ok===true,response:ok===true?{ok:true}:undefined},'*');
  };
  const relayDirectCheckpoint=async payload=>{
    let last=null;
    for(let attempt=1;attempt<=3;attempt++){
      try{
        const response=await chrome.runtime.sendMessage({type:'DIRECT_API_EVENT',event:payload});
        if(response?.ok){acknowledgeDirectCheckpoint(payload,true,response);return response;}
        last=new Error('CHECKPOINT_NOT_ACKNOWLEDGED');
      }catch(error){last=error;}
      await new Promise(resolve=>setTimeout(resolve,100*attempt));
    }
    acknowledgeDirectCheckpoint(payload,false,null);
    throw last||new Error('CHECKPOINT_RELAY_FAILED');
  };
  window.addEventListener('message', async ev => {
    if (ev.source !== window) return;
    const msg=ev.data;
    if(msg?.__rasidDirectCollector===true && msg.payload){
      if(msg.payload.type==='source-checkpoint'&&msg.payload.checkpointAckId){
        // Checkpoints bypass the heavy row/detail queue and apply backpressure to
        // the page worker. A successful API page is not claimed as durable until
        // chrome.storage.local has acknowledged it in the service worker.
        // Each page has an independent write-ahead key. Keep requests
        // concurrent so one storage acknowledgement cannot serialize the
        // bounded page workers behind unrelated successful pages.
        relayDirectCheckpoint(msg.payload).catch(()=>null);
        return;
      }
      if(msg.payload.type==='source-request-heartbeat'){
        // Request activity must reach recovery supervision immediately rather
        // than waiting behind row/detail batches in rasidDirectEventQueue.
        chrome.runtime.sendMessage({type:'DIRECT_API_EVENT',event:msg.payload}).catch(()=>null);
        return;
      }
      // Always forward platform jobs through the persistent content-script bridge.
      // The lightweight relay is only an early-event optimization and can become
      // invalid after an extension reload or center SPA route transition.
      // Preserve event order and wait for acknowledgement so MV3 cannot suspend
      // the worker while hundreds of result batches race.
      rasidDirectEventQueue=rasidDirectEventQueue
        .then(()=>chrome.runtime.sendMessage({type:'DIRECT_API_EVENT',event:msg.payload}))
        .catch(()=>null);
      return;
    }
    if (!msg || msg.__rasidPassiveDiscovery !== true || !msg.payload) return;
    try {
      const st=await chrome.storage.local.get('rasidPassiveDiscovery');
      if (!st?.rasidPassiveDiscovery?.active) return;
      chrome.runtime.sendMessage({
        type:'PASSIVE_DISCOVERY_CAPTURE',
        capture:{...msg.payload,...classifyPassiveCapture(msg.payload)}
      });
    } catch {}
  });
})();
