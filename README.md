# Plus Tensions CRM

Next.js CRM واحد بيجمع **فواتير العملاء** (جدول `invoices`) و**فواتير الموردين / الضرائب** (جدول `invoice_records`)
في تطبيق واحد بواجهة موحّدة. ده MVP وهيتطوّر.

## اللي اتعمل في النسخة دي

1. **UI جديد بالكامل** — design system موحّد: sidebar + topbar، KPI cards، جداول، badges، شارتات، responsive.
2. **إصلاح الـ auth بالكامل** — كوكي واحدة (`crm_session`) هي مصدر الحقيقة. اتشال نظام الـ localStorage + الـ self-healing بتاع صفحة اللوجين، واتشال الـ logout اللي كان GET ورا `<Link>` (سبب الـ flash). الـ logout بقى `POST` من زرار في الـ sidebar، فمستحيل أي prefetch يشغّله.
3. **دمج الـ Tax CRM** — قسم جديد تحت `/tax` بيقرا من `invoice_records`: dashboard، قايمة فواتير الموردين بفلاتر، صفحة تفاصيل + line items + تعديل يدوي، رفع فاتورة لـ n8n، و Export CSV.

## الصفحات

| Route | الوظيفة |
|---|---|
| `/` | فواتير العملاء: الحالات، Mollie، أزرار التذكير (resend/snooze/paid) |
| `/customers` | فهرس العملاء + فولدرات Drive |
| `/tax` | لوحة محاسبة الموردين (spend / VAT / status) |
| `/tax/invoices` | قايمة فواتير الموردين بفلاتر |
| `/tax/invoices/[id]` | تفاصيل الفاتورة + line items + تعديل الحالة/الملاحظات |
| `/tax/upload` | رفع فاتورة (PDF/صورة) لـ n8n |
| `/api/tax/export` | تحميل CSV لسجلات الضرائب. الـ IBAN متخبي (`NL91 **** **** **** 4300`) إلا لو `?iban=full`. فلاتر اختيارية: `q`، `status`، `from`، `to` (YYYY-MM-DD). |
| `/invoices/[number]` | تفاصيل فاتورة العميل + الـ timeline (كل الأحداث مين عملها وامتى) + الأزرار |
| `/customers/[key]` + `/statement` | صفحة العميل (فلوس مفتوحة/متأخرة لكل عملة) + كشف حساب يتطبع |
| `/accountant` | الفواتير اللي محتاجة متابعة المحاسب |
| `/bank`, `/bank/[id]` | المصروفات (Expenses): نفس شكل البضاعة، تعديل، إلغاء (void)، تصدير |
| `/reports/goods`, `/reports/expenses` | تقارير شهر / ربع / سنة + ملخص BTW لكل نسبة + PDF |
| `/reports/pnl` | الأرباح والخسائر (Invoiced أو Paid) + تقدير موقف الـ VAT + CSV |
| `/periods` | قفل الأرباع (بعد القفل مفيش تعديل/إلغاء/حذف لسجلات الربع ده) |
| `/users` | المستخدمين والأدوار (admin بس) |
| `/api/invoices/export`, `/api/bank/export` | CSV لفواتير العملاء وللمصروفات بنفس فلاتر الصفحة |
| `/login`, `/api/logout` | دخول / خروج |
| `/api/health` | صحة السيرفر (public). من غير login بيرجع `{"ok": true}` بس؛ التفاصيل (الـ config flags والـ hosts) بتظهر بس لو انت عامل login. |

## Environment variables

| Variable | Required | الوصف |
|---|---|---|
| `DATABASE_URL` | yes | Postgres بتاع جدول `invoices`. داخل Coolify استخدم الـ internal host وبورت `5432`. |
| `CRM_USERNAME` / `CRM_PASSWORD` | yes | الـ admin الاحتياطي (break-glass): بيشتغل دايماً حتى لو الـ DB واقعة. المستخدمين العاديين بيتعملوا من `/users`. |
| `CRM_AUTH_TOKEN` | yes | سر طويل وعشوائي. بيتستخدم لتوقيع كوكي الـ session لو `CRM_SESSION_SECRET` مش متظبط. |
| `CRM_SESSION_SECRET` | optional | السر اللي بيوقّع (HMAC) كوكي الـ session. لو فاضي بيستخدم `CRM_AUTH_TOKEN`. لازم 16 حرف على الأقل (وإلا محدش هيعرف يعمل login)، استخدم قيمة طويلة وعشوائية (مثلاً `openssl rand -hex 32`). |
| `CRM_SESSION_VERSION` | optional | default `1`. غيّره (`2`، `3`، ...) واعمل redeploy عشان تعمل logout لكل المتصفحات مرة واحدة. |
| `CRM_COOKIE_SECURE` | optional | الكوكي `Secure` تلقائي في الـ production. حطه `false` بس لو السيرفر شغال HTTP عادي من غير HTTPS. |
| `CRM_PUBLIC_URL` | optional | العنوان العام للـ CRM (مثلاً `https://crm.example.com`). بيتستخدم للـ redirect بعد الـ logout، وبيتقبل كـ Origin مسموح للطلبات. لو فاضي بيتاخد من `X-Forwarded-Host` / `Host`. |
| `CRM_TRUST_X_REAL_IP` | optional | `1` = حد محاولات الـ login يستخدم `X-Real-IP`. بس لو الـ proxy دايماً بيكتبه بنفسه (Traefik أيوه، Caddy لأ). الافتراضي: آخر قيمة في `X-Forwarded-For`. |
| `N8N_BASE_URL` + `REMINDER_WEBHOOK_SECRET` | for reminders | الـ n8n webhook بتاع `invoice-reminder-action`. |
| `TAX_DATABASE_URL` | optional | Postgres بتاع `invoice_records` لو في قاعدة مختلفة. لو فاضي بيستخدم `DATABASE_URL`. |
| `TAX_INVOICE_TABLE` | optional | اسم الجدول (default `invoice_records`). |
| `CURRENCY_SYMBOL` | optional | رمز العملة في قسم الضرائب (default €). |
| `N8N_UPLOAD_WEBHOOK_URL` + `N8N_WEBHOOK_TOKEN` | for upload | webhook استقبال الفواتير في n8n. |
| `TAX_UPLOAD_MAX_MB` / `TAX_UPLOAD_TIMEOUT_MS` | optional | أقصى حجم للملف (1..50 ميجا، الافتراضي 15)، ووقت انتظار n8n (5000..300000 ms، الافتراضي 180000). |
| `BANK_DATABASE_URL` / `BANK_INVOICE_TABLE` | optional | قاعدة وجدول المصروفات (default `bank_invoice_records`). لو فاضي بيستخدم `TAX_DATABASE_URL` ثم `DATABASE_URL`. |
| `N8N_CUSTOMER_DELETE_WEBHOOK_URL` / `N8N_ACCOUNTING_DELETE_WEBHOOK_URL` | optional | webhooks الحذف (delete v7 / accounting delete v2). الافتراضي من `N8N_BASE_URL`. |
| `REMINDER_MAX_CUSTOMER_REMINDERS` | optional | عدد التذكيرات قبل ما الفاتورة تروح للمحاسب (1..10، الافتراضي 3). لازم تبقى نفس القيمة في n8n. |
| `RESEND_COOLDOWN_HOURS` | optional | ساعات بين تذكيرين من الـ CRM (الافتراضي 24، `0` = من غير، أقصى 168). |
| `PAYMENT_TERM_DAYS` | optional | مدة السداد لو الفاتورة ملهاش due_date (الافتراضي 14). |

> مهم بخصوص الدمج: فواتير العملاء (`invoices`) وفواتير الموردين (`invoice_records`) ممكن يكونوا في قاعدتين مختلفتين.
> لو في نفس القاعدة، `DATABASE_URL` لوحده كفاية. لو في قاعدتين، ظبط `TAX_DATABASE_URL` كمان.

انسخ `.env.example` لـ `.env` واملا القيم.

## المستخدمين والأدوار

بعد ما `DB Migrations v2` يشتغل في n8n (بيعمل جداول `crm_users` و`crm_audit_log` و`accounting_period_locks`):

1. ادخل بالـ admin الاحتياطي (`CRM_USERNAME` / `CRM_PASSWORD`).
2. افتح `/users` ← Create user: اسم المستخدم، الاسم الظاهر، الدور، وباسورد (10 حروف على الأقل، مش زي اسم المستخدم).
3. كل واحد يدخل باسمه. كل حركة بتتسجل باسمه (`crm:<username>`) في الـ timeline والـ audit log.

| الدور | يقدر يعمل |
|---|---|
| admin | كل حاجة: الحذف، إصلاح فاتورة واقفة في `sending`، المستخدمين |
| operator | فواتير العملاء يومياً: resend / snooze / mark paid، تسليم للمحاسب، تصدير |
| accountant | البضاعة والمصروفات والتقارير والـ P&L والتصدير (حتى الـ IBAN كامل) وقفل الأرباع؛ يشوف فواتير العملاء من غير ما يغيّرها |

"Sign out everywhere" في صفحة المستخدم بيطلّعه من كل الأجهزة. المستخدم المتوقف بيخرج في خلال 30 ثانية.
قبل ما الـ migration تتعمل، الـ CRM شغال عادي بالـ admin الاحتياطي بس، والمزايا الجديدة اللي محتاجة أعمدة جديدة بتختفي أو بتقول "run DB Migrations v2".

## Tests and checks

```bash
npm run typecheck   # tsc --noEmit
npm run lint        # eslint
npm test            # vitest (tests/**/*.test.ts)
npm run build
```

نفس الخطوات بتشتغل في GitHub Actions (`.github/workflows/ci.yml`) على كل push و PR، ومعاها `npm audit --omit=dev`.
عقود الـ webhooks بين الـ CRM و n8n وشكل الـ DB موجودين في [docs/contracts.md](docs/contracts.md).

## Run locally

```bash
npm install
cp .env.example .env   # then edit
npm run dev            # http://localhost:3000
```

## Deploy on Coolify

1. Application -> Source = الـ Git repo.
2. Build Pack = Dockerfile، Port = 3000.
3. ضيف الـ environment variables (الجدول فوق).
4. Deploy، وبعدها افتح `/api/health` للتأكد (لازم يرجع `{"ok": true}`؛ اعمل login الأول لو عايز تشوف التفاصيل).
   الـ image فيها `HEALTHCHECK` بيكلّم `/api/health` كل 30 ثانية، والسيرفر شغال بالـ user `node` (مش root).
5. للـ redeploy: `git push` (لو Auto Deploy شغّال) أو زرار Redeploy.

> أول deploy للنسخة اللي فيها الـ session الموقّعة هيعمل logout لكل الناس مرة واحدة
> (الكوكي القديمة كانت قيمتها الـ token نفسه، ودلوقتي مبقتش بتتقبل). اعمل login تاني وخلاص.

## Security

- **الكوكي (`crm_session`)** فيها session موقّعة بـ HMAC وبتنتهي بعد 12 ساعة. مفيهاش الـ password ولا الـ token.
  لعمل logout لكل الأجهزة: غيّر `CRM_SESSION_VERSION` واعمل redeploy.
- **Login rate limit**: 10 محاولات غلط لكل IP في 15 دقيقة، وبعدها الـ login بيرجع `429` للـ IP ده لحد ما الـ 15 دقيقة تعدّي.
- **Login log**: كل محاولة login (ناجحة أو غلط) بتتسجّل في الـ server logs كسطر JSON واحد فيه `"crm_login"`
  (ابحث عنه في Coolify logs).
- **Security headers** على كل الصفحات (`next.config.ts`): Content-Security-Policy، `X-Frame-Options: DENY`،
  `nosniff`، `Referrer-Policy`، `Permissions-Policy`، و HSTS (`max-age=31536000`).
  لو ضفت حاجة بتتحمّل من دومين تاني (script / font / iframe / fetch من المتصفح) لازم تضيفها في الـ CSP.
- **`/api/health`** public بس من غير تفاصيل؛ التفاصيل بتظهر بس للي عامل login.

## ملاحظات

- كل صفحات البيانات `force-dynamic` وبتتعامل مع سقوط الـ DB بـ panel خطأ نضيف بدل 500.
- الرفع بيتفوروورد لـ n8n من السيرفر (الـ token مش بيتعرّض للمتصفح).
- اتحقّقنا من النسخة دي بـ `next build` ناجح بالكامل (compile + types + lint + كل الـ routes).

## Invoice sorting

By default invoices are sorted by numeric invoice number descending, so the newest sequence appears like 1591, 1590, 1589. Column headers on `/` change the sort (number, date, due, customer, total, status, overdue).
