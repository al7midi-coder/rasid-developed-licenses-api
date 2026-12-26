# Rasid License Engine v32

خدمة API لوحدة التراخيص مبنية على Fastify وPostgreSQL/PostGIS.

Endpoints:

- `GET /health`
- `GET /api/v1/licenses/summary`
- `GET /api/v1/licenses/facets`
- `GET /api/v1/licenses?page=1&pageSize=25`
- `GET /api/v1/licenses/closures`
- `GET /api/v1/licenses/map?bbox=west,south,east,north&zoom=10`
- `POST /api/v1/licenses/:id/refer`
- `POST /api/v1/licenses/:id/decision`

تشترك جميع نقاط القراءة في فلاتر `q`, `dependency`, `department`, `status`, `completion`, `contractor`, `supervisor`, `road`, `dateFrom`, `dateTo`.

## Collector Service (المرحلة 1 — متصفح داخلي يشتغل جوا نفس الخدمة)

بديل سيرفري لإضافة الجامع (Chrome extension) — متصفح Chromium حقيقي يشتغل داخل هذا السيرفر نفسه (نفس حاوية Docker، نفس حزمة `playwright-core` + Chromium المثبتة أصلاً لتصدير PDF المحاضر التنسيقية)، مسجّل دخول للمركز، وتُحقن فيه نفس ملفات الجامع (`src/collector-scripts/`) بدون تعديل.

- `GET /api/v1/collector-service/center-login/status`
- `POST /api/v1/collector-service/center-login/password-start` `{username,password}`
- `POST /api/v1/collector-service/center-login/otp-verify` `{otp}`
- `POST /api/v1/collector-service/center-login/nafath-start` `{id}`
- `POST /api/v1/collector-service/center-login/nafath-check`
- `POST /api/v1/collector-service/center-login/cancel`
- `POST /api/v1/collector-service/feature11/run` `{sourceKeys?}`
- `GET /api/v1/collector-service/feature11/status`
- `GET /api/v1/collector-service/feature11/stream` (Server-Sent Events — نفس شكل أحداث `feature11-progress` الحالية)

**قيود مهمة بهالمرحلة الأولى (لسا ما حُلّت):**
1. **الجلسة ما تنجو من إعادة التشغيل.** جلسة دخول المركز تعيش بذاكرة العملية + localStorage الصفحة فقط — أي إعادة نشر (deploy) أو ريستارت على DigitalOcean App Platform يمسحها، ولازم تسجيل دخول (OTP/نفاذ) من جديد. الحل لاحقًا: حفظ `storageState` على قرص دائم (volume) وتحميله عند الإقلاع.
2. **نسخة واحدة فقط (instance count = 1).** حالة تسجيل الدخول والمتصفح محفوظة بذاكرة عملية Node وحدة — لو الخدمة اتشغّلت بأكثر من نسخة (scaling)، كل نسخة بتكون لها متصفح وجلسة منفصلة. خلّ عدد النسخ لهذي الخدمة = 1.
3. **ملفات `src/collector-scripts/` نسخة يدوية** من مستودع الجامع (`al7midi-coder/Rasid`) — لازم تُحدَّث يدويًا كل مرة يتغيّر فيها منطق الجامع الفعلي.
4. واجهة راصد (`rasid-center-login.js`) لسا ما تتصل بهذي الـ endpoints — هذي خطوة لاحقة (تبديل طبقة النقل من `postMessage` للإضافة إلى `fetch` لهذي الـ API، عند تفعيل "الوضع البعيد").
