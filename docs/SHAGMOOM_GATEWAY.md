# بوابة شغموم (shagmoom)

الأساس: `https://rasid-developed-licenses-api-7nbyw.ondigitalocean.app/api/v1/collector-service/shagmoom`

كل طلب، ومنه القراءة، يحمل `Authorization: Bearer <SHAGMOOM_API_KEY>`. لا يوجد تسجيل دخول لراصد.
المفتاح 64 خانة سداسية عشرية، ويوضع في إعدادات الخادم وفي مخزن أسرار مدار فقط، لا في المستودع ولا السجلات.
بدون المفتاح تبقى البوابة مغلقة (403). لإيقاف شغموم: احذف المتغير أو غيّره.

| الطلب | الوظيفة |
|---|---|
| `GET /status` | اتصال المركز ووقت انتهاء الجلسة والميزات |
| `GET /summary` | أعداد الرخص التابعة |
| `POST /licenses/lookup` `{"licenseNumber"}` | حالة رخصة من قاعدة راصد |
| `POST /reports/lookup` `{"reportNumber"}` | حالة بلاغ تعدٍّ أو حادث من قاعدة راصد |
| `POST /fetch/:feature/start` | بدء الجلب من المركز |
| `GET /fetch/:feature` | التقدم والنتيجة |
| `POST /fetch/:feature/stop` | الإيقاف (غير متاح للتعديات والحوادث) |

`feature`: ‏`licenses` (5) · `emergency` (6) · `sync` (7) · `unblocking` · `restrictions` · `encroachments` · `accidents`

- الجلب يعمل داخل جلسة المركز لحساب `SHAGMOOM_OWNER_EMAIL` في المتصفح الداخلي. إذا لم يكن المركز متصلًا يرجع 409؛ ابدأ الدخول كما يلي.
- الحد 60 طلبًا في الدقيقة. استعلم عن التقدم كل 5 ثوانٍ أو أكثر.
- الحفظ في قاعدة راصد والإحالة يتمّان من صفحة راصد، لأن تصنيف الإدارات يعمل هناك. اكتمال الجلب لا يعني الحفظ.
- لا يوجد مسار إغلاق أو قبول أو رفض.
- كل عملية (عدا قراءة الحالة والتقدم) تُسجل باسم `shagmoom` في `developed_licenses.agent_audit` قبل تنفيذها.

## دخول المركز من المحادثة

كل رد فيه `prompt` (الجملة التي تُعرض للمالك) و`step` و`next` (الطلب التالي). الأرقام العربية مقبولة.

| الطلب | الجسم | الرد |
|---|---|---|
| `GET /login` | | `connected` أو `choose_method` |
| `POST /login/start` | `{"method":"nafath","nationalId"}` | `approve_in_nafath` ومعه `number` |
| `POST /login/start` | `{"method":"center","username","password"}` | `code_required` |
| `POST /login/code` | `{"code":"1234"}` | `connected` أو `code_required` من جديد |
| `POST /login/nafath/check` | | `approve_in_nafath` حتى الموافقة ثم `connected`؛ كرره كل 5 ثوانٍ |
| `POST /login/cancel` | | `cancelled` |

- نقص أي حقل في `start` يرجع `input_required` ومعه السؤال المناسب، فيمكن جمع البيانات سؤالًا سؤالًا.
- المركز متصل أصلًا؟ يرجع `connected` دون دخول جديد. لفرض دخول جديد أضف `"restart":true`.
- الحد 5 محاولات دخول كل 10 دقائق حتى لا يُقفل حساب المركز.
- راصد لا يحفظ رقم الهوية ولا كلمة المرور ولا الرمز ولا يسجلها. **على مدار كذلك** ألا يحفظها في سجل المحادثة ولا الذاكرة ولا السجلات، وألا يمررها إلى نموذج سحابي: التقطها بالكود وأرسلها مباشرة إلى البوابة.
- لا يبدأ الدخول إلا بطلب من المالك من رقمه المعتمد.
