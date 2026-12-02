# تقرير المرحلة 0: فواتير بدون إيميل + إصلاحات أساسية

التاريخ: 2026-12-02  
الفرع: `phase0-no-email-and-fixes` (لم يتم عمل commit لأي شيء)

---

## 1) الملخص

- **الأولوية (اللي طلبتها):** الفاتورة اللي مالهاش إيميل **مابقتش بتقف**. بتتسجل في CRM كفاتورة مستحقة (pending)، من غير إيميل ومن غير لينك Mollie ومن غير تذكيرات. ملف الـ PDF بيتحفظ في فولدر على Google Drive باسم الصالون.
- اتصلح فلتر إيميل المورد في n8n. كان بيرفض أي إيميل جواه كلمة "extensions".
- الحذف في الـ CRM بقى ليه طريقين منفصلين:
  - حذف فواتير العملاء.
  - حذف فواتير البضاعة والمصاريف. ده كان بيفشل دايماً بخطأ 400، ودلوقتي ليه workflow جديد.
- إصلاحات في الـ CRM:
  - الاتصال بقاعدة البيانات.
  - مقارنة التواريخ في أزرار التذكير.
  - عرض الفواتير اللي من غير إيميل.
  - صفحة العملاء.
- ترقية أمنية: Next.js لـ 15.5.29 و React لـ 19.1.10، بسبب ثغرة React2Shell (CVE-2025-55182 و CVE-2025-66478).
- `npx tsc --noEmit` و `npm run build` نجحوا الاتنين.

---

## 2) الفواتير اللي من غير إيميل: إزاي بتشتغل دلوقتي

| الحالة | قبل (v40) | بعد (v41) |
|---|---|---|
| فاتورة مفيش فيها إيميل | الفلو بيقف وبيبعت رسالة Telegram "ابعتها يدوي"، والفاتورة مابتتسجلش في CRM | بتتسجل في CRM كـ `pending` مع `delivery_status = 'no_email'` |
| لينك Mollie | — | **مابيتعملش** |
| إيميل للعميل | — | **مابيتبعتش** |
| التذكيرات | — | **مفيش**، لأن `sent_at` بيفضل فاضي (NULL) |
| مكان الـ PDF | — | فولدر الصالون على Drive والأرشيف المركزي |

### اسم الفولدر على Drive
- لو فيه **كود عميل**: نفس الطريقة القديمة، `CODE - اسم الصالون`.
- لو **مفيش كود** بس فيه اسم: الفولدر بيتسمى **باسم الصالون بس**، والبحث عنه بيبقى بالاسم بالظبط (exact match). يعني فواتير نفس الصالون بتروح لنفس الفولدر.
- لو مفيش كود ولا اسم: الطريقة القديمة، `UNKNOWN-رقم الفاتورة`.

### رسائل Telegram
- رسالة المراجعة بتقول إن الفاتورة "هتتسجل في CRM وتتحفظ في فولدر الصالون، من غير إيميل ومن غير لينك دفع".
- زرار الموافقة بيبقى: **"✅ حفظ بدون إرسال (مفيش إيميل)"**.
- رسالة النجاح بتقول إن الفاتورة اتحفظت من غير إيميل، ومعاها لينك الفولدر.

### حماية الفواتير الموجودة (اتضافت بعد المراجعة)
لو اترفع PDF لفاتورة **موجودة أصلاً** في CRM بس ناقصها الملف (حالة "repair")، سواء فيه إيميل أو لأ:
- v41 **بيحدّث أعمدة Drive بس**: الملف، اللينك، الفولدر، والأرشيف.
- **مابيعملش** لينك Mollie جديد، و**مابيبعتش** إيميل تاني للعميل.
- **مش بيمسح** الإيميل القديم ولا لينك Mollie ولا الحالة. يعني فاتورة مدفوعة مش هترجع pending.
- زرار الموافقة بيبقى "✅ ربط الـ PDF بالفاتورة الموجودة"، ورسالة النجاح بتقول "Missing PDF re-attached to EXISTING invoice".
- لو عايز تبعت الفاتورة للعميل تاني، استخدم **Resend** من الـ CRM (بيستخدم نفس اللينك).
- الاستثناء: لو اخترت "💰 رفع كمدفوعة" في حالة repair، بيتسجل paid upfront زي الأول، لأن ده قرار صريح منك.

---

## 3) التعديلات في n8n

### ملف جديد: `n8n json/Invoice - Email First + Paid Upfront + v41 No-Email Save.json`
مبني من v40. المستورد بيبقى **inactive**.

1. **🧮 Parse & Validate**: فلتر إيميل المورد بقى بيبص على **الدومين بس** (plustensions / plus-tensions …). فيه متغير اختياري `SUPPLIER_EMAIL_DOMAINS` لو عندك دومينات تانية بتاعتك.
2. **📂 Prepare Customer Folder**: تسمية الفولدر زي ما في القسم 2.
3. **🧱 Ensure Invoice Schema + Locks**: بيضيف عمود `delivery_status` لو مش موجود. ده تعديل آمن (`ADD COLUMN IF NOT EXISTS`).
4. **🗄️ Upsert Invoice**: بيكتب `delivery_status`. الفواتير اللي اتبعتت بإيميل بتاخد `'emailed'`.
5. **📧 Has Email Before Mollie?** (جديد): بيتأكد إن فيه إيميل قبل ما يعمل لينك Mollie. لو مفيش، بيروح لـ **🗃️ Prepare No-Email Record**.
6. **📨 No Email — Save Without Sending**: كان اسمه "Send Manually". بقى يحفظ في DB بدل ما يوقف الفلو. اتشالت رسالة "No Valid Email".
7. **🔁 Existing Row (Repair PDF)?** و **🗄️ Update Drive Columns Only** (جداد): الحماية اللي في آخر القسم 2.
8. **🧪 Check DB Upsert Result** و **📣 Build DB Failure Telegram**: بقوا بيشتغلوا في المسارين، بإيميل ومن غير إيميل.
9. **🔁 Repair Existing Invoice PDF?** (جديد): أي repair بيروح لتحديث Drive بس، حتى لو فيه إيميل (القسم 2).
10. **مدة الدفع 14 يوم**: لو الفاتورة مافيهاش تاريخ استحقاق مطبوع، `due_date` بيتحسب تلقائياً = تاريخ الفاتورة + 14 يوم. فيه متغير اختياري `PAYMENT_TERM_DAYS`: رقم صحيح من 1 لـ 90، وأي قيمة تانية = 14، ونفس القاعدة في الـ CRM والتذكيرات.
11. **إيميل العميل** بقى فيه سطر: "Wij verzoeken u vriendelijk het totaalbedrag uiterlijk **DD-MM-YYYY** te voldoen."
12. التوقيت بتاع الفلو بقى `Europe/Amsterdam`.

### ملف جديد: `n8n json/CRM Delete Accounting Record v1.json`
- Webhook: `POST /webhook/crm-delete-accounting-record`.
- الطلب لازم يكون فيه header اسمه `X-CRM-Token`، وقيمته نفس `N8N_WEBHOOK_TOKEN` (المقارنة constant-time).
- بيمسح **صف واحد بس**، وبشرط إن `id` و `dedupe_key` الاتنين يطابقوا. يعني id غلط مستحيل يمسح سجل تاني.
- **مابيمسحش ملف Drive**. بيرجّع لينكه في الرد، وتقدر تمسحه بإيدك لو عايز.
- رسالة الخطأ بقت بتطلع نص خطأ Postgres الحقيقي، مش `[object Object]`.

---

## 4) التعديلات في الـ CRM

| الملف | التعديل |
|---|---|
| `lib/db.ts`, `lib/tax.ts`, `lib/bank.ts` | الـ Pool بيتعمل مرة واحدة في production كمان. اتضاف timeout للاتصال (10 ثواني) واسم للتطبيق. |
| `lib/schema.ts` | كاش 5 دقايق لقائمة الأعمدة بدل query مع كل طلب. دالة `noEmailExpression()` بتحدد الفواتير اللي من غير إيميل (مع `COALESCE` عشان الصفوف القديمة). |
| `app/page.tsx` | فلتر جديد: الكل / اتبعت بإيميل / من غير إيميل. شارة "No email". خانة الدفع بتكتب "No link (no email)" أو "Paid (no email)". خانة التذكير بتكتب "No reminders". رقم الفواتير اللي من غير إيميل بيظهر في كارت المستحق. |
| `app/actions.tsx` | أزرار Resend و Snooze مستخبية للفواتير اللي من غير إيميل. Mark paid و Delete لسه موجودين. |
| `app/api/actions/route.ts` | Resend أو Snooze على فاتورة من غير إيميل بيرجّع 409 برسالة واضحة. اتصلحت مقارنة التواريخ: كانت بتقارن كائنات Date بالمرجع، فكانت دايماً "مختلفة". |
| `lib/n8n.ts` | حذف فواتير العملاء بيستخدم `N8N_CUSTOMER_DELETE_WEBHOOK_URL`، أو `N8N_BASE_URL + /webhook/invoice-delete-everywhere`. اتشال المسار القديم `/crm-delete-invoice`. |
| `lib/delete-everywhere.ts`, `lib/tax.ts`, `lib/bank.ts` | حذف البضاعة والمصاريف بيروح للـ workflow الجديد بـ `{kind, route, id, dedupe_key, confirm}`. |
| `app/page.tsx`, `lib/schema.ts` (متأخرات) | تحت تاريخ الفاتورة بيظهر **Due** (تاريخ الاستحقاق). الفاتورة المستحقة اللي عدّى ميعادها بتاخد شارة **Overdue · N d**، ودي العلامة الوحيدة للفواتير اللي من غير إيميل لأن مالهاش تذكيرات. فيه فلتر جديد `status=overdue`، وكارت المستحق بيبيّن عدد ومبلغ المتأخر، ومنهم كام من غير إيميل. الاستحقاق = `due_date`، أو تاريخ الفاتورة + 14، أو يوم الإرسال + 14. كل التواريخ بتتعرض بتوقيت أمستردام، والتجميع الشهري بقى بتوقيت أمستردام. |
| `lib/customers.ts` (جديد) و `/customers` و `/api/customers` | query واحد مشترك بدل نسختين. الصالون مابقاش بيتقسم لصفين لما ييجي له فاتورة من غير إيميل. الإيميل المعروض هو آخر إيميل **مش فاضي**. |
| `app/api/health/route.ts` | بيبيّن إذا كان كل webhook من webhooks الحذف متظبط. |
| `.env.example` | المتغيرات الجديدة، وملاحظة إن قاعدة بيانات n8n لازم تطابق قاعدة بيانات الضرايب والبنك. |
| `package.json` | next 15.5.29 و react/react-dom 19.1.10. |
| `.gitignore` | `.local-archive/` و `*.tsbuildinfo`. ملفات الـ debug القديمة اتنقلت لـ `.local-archive/`. |

---

## 5) خطوات التركيب والاختبار (بالترتيب)

> **مهم:** v40 و v41 بيستخدموا **نفس بوت Telegram**. ممنوع يبقوا الاتنين active في نفس الوقت.

### أ) قاعدة البيانات والـ CRM
1. اعمل **backup** لجدول `invoices` قبل أي حاجة.
2. في Coolify، ضيف المتغيرات دي (أو سيبها فاضية عشان القيم الافتراضية تشتغل):
   - `N8N_CUSTOMER_DELETE_WEBHOOK_URL=https://<n8n>/webhook/invoice-delete-everywhere`
   - `N8N_ACCOUNTING_DELETE_WEBHOOK_URL=https://<n8n>/webhook/crm-delete-accounting-record`
   - `N8N_DELETE_INVOICE_WEBHOOK_URL` (الاسم القديم) عندك بيشاور فعلاً على `/webhook/invoice-delete-everywhere`، فحذف فواتير العملاء هيفضل شغال من غير أي تغيير.
3. اعمل deploy للـ CRM. افتح `/api/health` واتأكد إن `hasCustomerDeleteWebhook` و `hasAccountingDeleteWebhook` قيمتهم `true`.
4. **غيّر الأسرار** (`AUTH_SECRET`, `N8N_WEBHOOK_TOKEN`, `REMINDER_WEBHOOK_SECRET`، وباسورد قاعدة البيانات). ده إجراء احتياطي بسبب ثغرة React2Shell في النسخة القديمة. لو غيّرت `N8N_WEBHOOK_TOKEN` أو `REMINDER_WEBHOOK_SECRET`، لازم تغيّرهم في n8n كمان.

### ب) n8n: الفلو الرئيسي v41
5. اعمل Import لـ `Invoice - Email First + Paid Upfront + v41 No-Email Save.json`. هيدخل **inactive**.
6. اربط الـ credentials لو n8n طلب: Postgres و Google Drive و Gmail و Mollie و Telegram و OpenAI.
7. (اختياري) ضيف `SUPPLIER_EMAIL_DOMAINS` في env بتاع n8n لو عندك دومينات تانية للمورد.
8. اعمل **Deactivate لـ v40**، وبعدين **Activate لـ v41**.
9. اختبر بـ **فواتير تجريبية** (مش فواتير عملاء حقيقيين):
   - **فاتورة من غير إيميل وبكود عميل:** الزرار لازم يقول "حفظ بدون إرسال". بعد الموافقة:
     - تظهر في CRM بشارة "No email".
     - مفيش لينك.
     - مفيش أزرار Resend أو Snooze.
     - الـ PDF في فولدر `CODE - الاسم`.
   - **فاتورة من غير إيميل ومن غير كود:** الفولدر يتسمى باسم الصالون بس. ارفع فاتورة تانية لنفس الصالون، ولازم تروح لنفس الفولدر.
   - **فاتورة بإيميل جواه "extensions"** (إيميل تجريبي بتاعك): لازم تتقبل وتتبعت عادي، مع لينك Mollie.
   - **فاتورة عادية بإيميل:** نفس سلوك v40 بالظبط.
   - **Mark paid على فاتورة من غير إيميل:** خانة الدفع تكتب "Paid (no email)".
10. لو حصلت أي مشكلة: Deactivate لـ v41 و Activate لـ v40. مفيش حاجة في قاعدة البيانات محتاجة ترجع، والعمود الجديد مش بيأثر على v40.

### ج) n8n: حذف البضاعة والمصاريف
11. اعمل Import لـ `CRM Delete Accounting Record v1.json`، واربط Postgres credential.
    - **لازم** يكون بيوصل لنفس قاعدة البيانات اللي فيها `invoice_records` و `bank_invoice_records`.
    - لو أسماء الجداول مختلفة عندك، ظبط `TAX_INVOICE_TABLE` و `BANK_INVOICE_TABLE` في env بتاع n8n.
12. اتأكد إن `N8N_WEBHOOK_TOKEN` موجود في env بتاع n8n وبنفس القيمة اللي في الـ CRM.
13. اعمل Activate، واختبر الحذف على **سجل تجريبي** إنت عامله، مش سجل حقيقي.

### د) n8n: التلات workflows الجداد (القسم 9)
> كل واحد منهم بيستخدم **نفس مسار الـ webhook** بتاع النسخة القديمة. لازم تعمل **Deactivate للقديم الأول** وبعدين Activate للجديد. لو حصلت مشكلة، ارجع بالعكس.

14. **التذكيرات v4**: Import لـ `Invoice Reminder - v4 Amsterdam + 14-day Terms.json`. بعدين Deactivate لـ v3، وActivate لـ v4.
    - **اختبار:** شغّل node اسمه `Get Due Pending Invoices` لوحده، واتأكد إنه بيرجّع بس الفواتير اللي عدّى ميعاد استحقاقها بتوقيت أمستردام. الفواتير اللي من غير إيميل مش لازم تظهر خالص.
    - في رسالة Telegram لازم يظهر سطر Due وسطر Overdue، والتواريخ بتوقيت أمستردام.
    - بعد Snooze، قيمة `next_admin_reminder_at` لازم تبقى الساعة 00:00 بتوقيت أمستردام، بعد 7 أيام.
15. **Mollie v11**: Import لـ `Invoice Payment Status Checker Mollie v11 - Safe Alerts.json`. بعدين Deactivate لـ v10، وActivate لـ v11.
    - محتاج `MOLLIE_API_KEY` و `ADMIN_CHAT_ID`. رسايل Telegram كلها بقت بتتبعت من credential اسمه "Telegram account"، فلازم تكون عامل Start مع البوت ده في الشات الشخصي.
    - **اختبار بـ test key أو فاتورة تجريبية:**
      - دفعة مدفوعة لفاتورة pending: لازم تتعلّم paid، وتوصلك رسالة "Payment received".
      - شغّلها تاني: مفيش رسالة فاضية.
      - دفعة بمبلغ أقل من الفاتورة: مش لازم تتعلّم paid، ولازم يوصلك تنبيه.
16. **الحذف v5**: Import لـ `CRM Delete Main Invoice v5 - Archive Mollie Link.json`. بعدين Deactivate لـ v4، وActivate لـ v5.
    - محتاج `MOLLIE_API_KEY` في n8n.
    - **اختبار:**
      - امسح فاتورة **تجريبية** pending ليها لينك: لازم الرد يرجّع `mollie_link_archived: true`، واللينك يبطّل يقبل دفع.
      - فاتورة تجريبية من غير لينك: الرد يرجّع `'skipped'`.
      - لو Mollie رفض الأرشفة، الحذف **بيتلغي** والـ CRM بيعرض رسالة خطأ.
17. (اختياري) `PAYMENT_TERM_DAYS=14` في env بتاع n8n وبتاع الـ CRM. لو مش متظبط، القيمة الافتراضية 14.

---

## 6) حدود معروفة

- حذف البضاعة والمصاريف **مابيمسحش ملف Drive**. ده مقصود عشان ماحدش يخسر ملفات بالغلط.
- لو `bank_invoice_records` مافيهوش عمود `dedupe_key`، أو قيمته فاضية، حذف المصاريف هيرفض. ماقدرتش أتأكد من ده من غير الوصول لقاعدة البيانات.
- لو قاعدة بيانات الضرايب أو البنك منفصلة عن قاعدة n8n، حذفهم هيفشل لحد ما الـ credential في n8n يتظبط عليها.
- فيه تحذير `postcss` في `npm audit` لسه موجود. ده بيستخدمه Next وقت الـ build بس، وحله محتاج Next 16.
- الفواتير **القديمة** اللي مالهاش إيميل (لو موجودة) هتتعرض كـ "No email" برضه، لأن الـ CRM بيعتبر أي فاتورة إيميلها فاضي "no email".
- كل الـ SQL الجديد اتراجع واتجرّب بمحاكاة، بس **ماتشغّلش على Postgres حقيقي**. أول تشغيل تجريبي هو اللي هيأكد.
- v41 والتذكيرات لسه بيحطوا توكن البوت في رابط Telegram (زي v40 و v3). اتصلح في Mollie v11 بس. لو حصل خطأ هناك، التوكن ممكن يظهر في سجل التنفيذ.
- حذف v5 بيأرشف اللينك قبل مسح Drive. لو مسح Drive فشل بعدها، اللينك بيبقى متأرشف والفاتورة لسه pending.
- تنبيه refund/chargeback في Mollie v11 ممكن يتكرر لو Mollie بعت نفس الـ webhook كذا مرة.
- مفيش `errorWorkflow` (workflow للتنبيه لما أي فلو يقع) في أي فلو. مقترح للمرحلة الجاية.

---

## 7) الأسئلة المفتوحة: ردودك

| # | السؤال | ردك | المعنى |
|---|---|---|---|
| 1 | فيه workflow بيحدّث حالة الدفع من Mollie؟ | أيوة: `Invoice Payment Status Checker Mollie v10 - Webhook + Backup.json` | اتراجع مع v41 (القسم 9) |
| 2 | قيمة `N8N_DELETE_INVOICE_WEBHOOK_URL` | `.../webhook/invoice-delete-everywhere` | حذف فواتير العملاء شغال صح. مش لازم تغيّر حاجة، وتقدر بعدين تغيّر الاسم لـ `N8N_CUSTOMER_DELETE_WEBHOOK_URL` بنفس القيمة |
| 3 | `ADMIN_CHAT_ID` | شات شخصي | القسم 9 |
| 4 | التوقيت | Europe/Amsterdam | القسم 9 |
| 5 | مدة الدفع | 14 يوم | القسم 9 |

---

## 8) الملفات

**جديدة:**
- `n8n json/Invoice - Email First + Paid Upfront + v41 No-Email Save.json`
- `n8n json/CRM Delete Accounting Record v1.json`
- `n8n json/Invoice Reminder - v4 Amsterdam + 14-day Terms.json`
- `n8n json/Invoice Payment Status Checker Mollie v11 - Safe Alerts.json`
- `n8n json/CRM Delete Main Invoice v5 - Archive Mollie Link.json`
- `lib/customers.ts`
- `docs/IMPROVEMENT_PLAN.md`
- `docs/review-findings.md`
- `docs/PHASE0_REPORT_AR.md`

**متعدلة:**
- `.env.example`
- `.gitignore`
- `app/actions.tsx`
- `app/api/actions/route.ts`
- `app/api/customers/route.ts`
- `app/api/health/route.ts`
- `app/customers/page.tsx`
- `app/page.tsx`
- `lib/bank.ts`
- `lib/db.ts`
- `lib/delete-everywhere.ts`
- `lib/n8n.ts`
- `lib/schema.ts`
- `lib/tax.ts`
- `lib/types.ts`
- `package.json`
- `package-lock.json`
- `next-env.d.ts`

**مالمسناش:** ملفات v40 و delete v4 و reminder v3 و Mollie v10 الأصلية. لسه موجودة زي ما هي عشان ترجع لها لو احتجت.

---

## 9) اللي اتعمل بناءً على ردودك

اتراجع Mollie v10 مع v41 والـ CRM بـ 3 مراجعين، وكل مراجع وراه مدقق مستقل. بعدين اتنفذت التعديلات في ملفات جديدة (inactive)، وكل ملف اتراجع تاني واتصلح اللي اتلاقى.

### Mollie v10: متوافق مع v41
- الفواتير اللي من غير إيميل **مابيلمسهاش خالص**، لأن مالهاش `mollie_payment_id`.
- إيميل الشكر بيتبعت بس لو فيه إيميل.
- حالة الـ repair محافظة على بيانات Mollie، فالدفع لسه بيتربط بالفاتورة صح.

### مشاكل كانت موجودة في v10 واتصلحت في v11
| المشكلة | الإصلاح |
|---|---|
| لو إيميل الشكر فشل، الفلو كان بيقف. تنبيه "Payment received" مكانش بيوصلك، والفواتير التانية في نفس التشغيلة مكانتش بتاخد إيميل الشكر | التنبيه بقى بيتبعت **الأول**. فشل الإيميل بيبعتلك تنبيه منفصل "Thank-you Email Failed" |
| رسالة "Payment received" فاضية كانت بتوصل لو الفاتورة مدفوعة أصلاً، أو مع refund، أو مع أي حد بيبعت طلب للـ webhook | node اسمه `Row updated?` بيمنعها |
| دفعة مدفوعة لفاتورة اتمسحت أو مش موجودة كانت بتضيع من غير أي تنبيه | تنبيه **"Mollie Payment Needs Attention"** في الحالات دي: دفع من غير فاتورة، دفع مكرر محتمل، مبلغ مش مطابق (ومابتتعلّمش paid)، refund أو chargeback، وخطأ في API |
| توكن البوت كان في الـ URL | Telegram node بالـ credential |
| الـ Backup كان بيشيك على أقدم 50 فاتورة بس | بقى بيشيك على أحدث 100 فاتورة لينكها لسه شغال |
| الربط بالـ checkout URL عمره ما كان بيشتغل | اتصلح |

### الحذف v5
- لما تمسح فاتورة pending، **لينك الدفع بيتأرشف في Mollie الأول**، عشان العميل مايدفعش فاتورة ممسوحة.
- لو الأرشفة فشلت، الحذف بيتلغي.

### التوقيت: Europe/Amsterdam
- **التذكيرات v3 كانت متظبطة على Africa/Cairo.** في v4 بقت Amsterdam، والتذكير اليومي على 15:31 بتوقيت أمستردام، زي المعتاد.
- ميعاد التذكير الجاي بقى بيتحسب من بداية اليوم بتوقيت أمستردام. قبل كدا التذكيرات اللي اتجاهلتها كانت بتتكرر كل يومين بدل كل يوم.
- كل الفلوز الجديدة متظبطة على Amsterdam.
- الـ CRM بيعرض الأوقات بتوقيت أمستردام، والتواريخ (تاريخ الفاتورة والاستحقاق) من غير أي إزاحة.

### مدة الدفع: 14 يوم
- **قبل كدا أول تذكير كان بيطلع بعد 7 أيام من الإرسال، يعني قبل ميعاد الدفع بأسبوع.** في v4 أول تذكير بقى بعد ما ميعاد الاستحقاق يعدّي، والتذكيرات بعدها كل 7 أيام زي الأول.
- `due_date` بيتحسب تلقائياً (تاريخ الفاتورة + 14) لو مش مطبوع.
- الإيميل بيقول للعميل آخر ميعاد للدفع.
- الـ CRM بيعرض Due و Overdue.
- لينك Mollie لسه صالح 90 يوم. ده مقصود، عشان اللي يتأخر يقدر يدفع.

### `ADMIN_CHAT_ID` شات شخصي
- كله شغال عادي. التنبيهات الجديدة كلها بتروحلك على الشات ده.
- **ملحوظة:** رسايل نتيجة التذكير (اتبعت، اتأجل، اتدفع) لسه بتروح لاللي رفع الفاتورة بس. لو موظف تاني بيرفع الفواتير، مش هتشوفها. ممكن نخليها توصلك إنت كمان في المرحلة الجاية لو حبيت.
