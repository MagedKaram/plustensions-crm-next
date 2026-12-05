# المرحلة 1 (الجزء الأول): تنبيهات الأخطاء + سؤال Mollie قبل Resend

**التاريخ:** 5 ديسمبر 2026
**الملفات الجديدة:** `n8n json/phase1/`

---

## 1) سؤال Mollie قبل أي Resend (Reminder v6)

**المشكلة:** لما تضغط Resend (من الـ CRM أو من زرار Telegram)، الفلو كان بيبعت للعميل إيميل تذكير من غير ما يسأل Mollie. لو العميل دفع ولسه الـ CRM مااتحدّثش (الـ webhook وقع، والـ backup بيشتغل كل 6 ساعات بس)، كان بيوصله تذكير بفاتورة دافعها.

**دلوقتي:** قبل ما الإيميل يتبعت، v6 بيسأل Mollie عن لينك الدفع بتاع الفاتورة:

| رد Mollie | اللي بيحصل |
|---|---|
| مفيش دفع | Resend بيكمل عادي زي v5 بالظبط |
| مدفوعة، والمبلغ والعملة مظبوطين | الفاتورة بتتعلّم `paid` (بنفس طريقة Mollie v11)، **مفيش إيميل للعميل**، وبتوصلك رسالة "Customer already paid in Mollie" |
| مدفوعة بمبلغ أقل، أو عملة تانية، أو اترجعت (refund / chargeback) | مفيش إيميل، ومفيش تغيير في الفاتورة. بتوصلك رسالة فيها السبب عشان تراجع بنفسك |
| فيه دفع لسه بيتعمل (pending، أو تحويل بنكي اتفتح من أقل من 7 أيام) | مفيش إيميل، ومفيش تغيير. رسالة بالسبب. التحويل البنكي اللي عدّى عليه 7 أيام من غير دفع مابيمنعش التذكير |
| Mollie مش بيرد أو رجّع خطأ | مفيش إيميل، ومفيش تغيير. رسالة "Could not check Mollie". جرّب Resend تاني بعدين |
| الفاتورة مالهاش لينك أصلاً | Resend بيكمل زي v5 (بيعمل لينك جديد) |

**ملاحظات:**
- لو الفاتورة اتعلّمت paid من هنا، **إيميل الشكر مش بيتبعت** (Mollie v11 هو اللي بيبعته، وهو مش هيشوفها لأنها بقت paid). الرسالة بتقولك كده.
- بنسأل عن اللينك الحالي بس. لو الفاتورة اتعمل لها لينك جديد قبل كده، الدفع على اللينك القديم بيمسكه Mollie v11.
- الـ CRM: لو ضغطت Resend والعميل كان دافع، هيظهرلك "Invoice is already paid. No reminder was sent." بدل "Reminder was not recorded as sent".
- لو Mollie v11 علّم الفاتورة paid في نفس اللحظة، v6 بيعتبرها نجاح ومابيبعتلكش تنبيه غلط.
- في الحالات اللي بتتمنع (خطأ Mollie، مبلغ مش مظبوط...)، الـ CRM لسه بيستنى لحد 45 ثانية وبعدين يقول "still processing". السبب الحقيقي في Telegram. ده هيتصلح لما الفلو يرجّع النتيجة للـ CRM مباشرة (خطوة 1B.1).

**الملف:** `n8n json/phase1/Invoice Reminder - v6 Mollie Check Before Resend.json`. نفس مسار الـ webhook (`invoice-reminder-action`) ونفس الـ cron، فلازم v5 يتوقف قبل ما v6 يشتغل.

---

## 2) تنبيه لما أي فلو يقع (Invoice Error Alert v1)

**المشكلة:** لو node وقعت في نص الفلو (الداتابيز واقعة، Google Drive رجّع خطأ، إلخ)، التنفيذ كان بيقف في صمت. مفيش حد بيعرف إن الفاتورة مااتبعتتش.

**دلوقتي:** فلو صغير (3 nodes) بيشتغل تلقائياً لما أي فلو من فلوز الفواتير يقع، ويبعتلك على `ADMIN_CHAT_ID`:

```
🚨 n8n workflow failed

Workflow: Invoice - Email First + Paid Upfront + v41 No-Email Save
Step: 🗄️ Upsert Invoice
Error: connect ECONNREFUSED
Execution: 981 (webhook)
https://n8n.moodmee.nl/workflow/.../executions/981

If this was an invoice upload, it was not finished. The invoice lock clears by itself within 15 minutes; then send the invoice again.
```

- أي توكن أو باسورد في رسالة الخطأ بيتشال قبل الإرسال.
- نفس الخطأ في نفس الخطوة بيتبعت مرة واحدة كل 10 دقايق، عشان ماتتغرقش برسايل.
- بيشتغل مع التنفيذ الحقيقي بس (webhook و cron)، مش لما تشغّل فلو يدوي من المحرر.
- **مش بيفك الـ lock** بتاع الفاتورة: n8n مش بيدي رقم الفاتورة للـ Error Trigger. الـ lock بيتفك لوحده بعد 15 دقيقة.

**التركيب:** الفلو ده بيتعمل import ويتفعّل، وبعدين كل فلو من دول بيتظبط عليه كـ Error Workflow (Settings → Error workflow):
Main v41، Reminder v6، Mollie v11، Delete v5، Accounting Delete v1.

**الملف:** `n8n json/phase1/Invoice Error Alert v1.json`.

---

## 3) خطوات التركيب والاختبار

1. Import `Invoice Error Alert v1` وفعّله.
2. ظبّط الـ Error workflow على الخمس فلوز.
3. **اختبار التنبيه:** أسهل طريقة إنك تعمل فلو تجريبي فيه node بترمي خطأ، تظبط عليه نفس الـ Error workflow، وتشغّله من webhook. لازم تجيلك الرسالة.
4. Import Reminder v6. **Deactivate v5 الأول**، وبعدين Activate v6.
5. **اختبار v6** على فاتورة تجريبية بإيميلك:
   - فاتورة pending مش مدفوعة → Resend → لازم يوصل الإيميل زي الأول.
   - ادفع اللينك (Mollie test mode أو مبلغ صغير)، ومن غير ما تستنى الـ backup اضغط Resend → لازم مايوصلش إيميل، والفاتورة تبقى paid، وتوصلك رسالة "already paid".
6. Deploy الـ CRM (التعديل في `app/api/actions/route.ts` و `app/actions.tsx`).

**الرجوع:** Deactivate v6 و Activate v5. شيل الـ Error workflow من الإعدادات لو عايز توقف التنبيهات.

---

## 4) اتركّب على n8n يوم 5 ديسمبر 2026

| الفلو | ID | الحالة |
|---|---|---|
| Invoice Error Alert v1 | `tlq1t5NfS1VcowDT` | شغال |
| Reminder v6 Mollie Check Before Resend | `HwlO56CR7jK44apW` | شغال |
| Reminder v5 No-Email Reminders | `VDNsOw5OzwQku0yH` | متوقف (للرجوع) |

- الـ Error workflow اتظبط على: Main v41، Reminder v6، Mollie v11، Delete v5، Accounting Delete v1. الأربعة القديمة فضلوا شغالين بنفس النسخة، والـ staticData بتاعتهم ماتلمستش.
- **اختبار التنبيه:** فلو مؤقت وقع عن قصد، والرسالة وصلت Telegram. الفلو المؤقت اتمسح.
- **لسه ماتجربش:** Resend حقيقي على v6 (الخطوة 5 فوق). والـ CRM لسه محتاج deploy.
- فلوز تانية شغالة ومش متظبط عليها التنبيه: HubSpot Sync، و CRM Delete v6، و Accounting Extractor v7.1.

---

## 5) التذكير بيرجّع النتيجة الحقيقية للـ CRM (Reminder v7)

**المشكلة:** الـ CRM كان بيبعت الأمر لـ n8n، و n8n يرد فوراً "استلمت". بعدها الـ CRM يفضل يبص على الداتابيز لحد 45 ثانية يخمّن حصل إيه. لو الأمر اتمنع (مفيش إيميل، مفيش PDF، Mollie مش بيرد...)، كان بيقول "still processing" ومايقولش السبب، والسبب يوصلك في Telegram بس.

**دلوقتي:** v7 بيرد على الـ CRM لما يخلص، بالنتيجة والسبب:

| النتيجة | اللي بيظهر في الـ CRM |
|---|---|
| اتبعت / اتأجل / اتدفع | زي الأول: "Reminder sent" أو "Snoozed for 7 days" أو "Marked paid" |
| العميل كان دافع في Mollie | "Invoice is already paid. No reminder was sent." |
| اتمنع (إيميل ناقص، PDF ناقص، Mollie محتاج مراجعة أو مش بيرد، الزرار قديم) | رسالة بالسبب على طول، من غير انتظار |
| فشل (Drive، SMTP، لينك Mollie، الداتابيز) | رسالة بالسبب على طول |
| الإيميل اتبعت بس الـ CRM ماتحدّثش | تحذير: "Do not press Resend again" |

- رسايل Telegram زي ما هي، مفيش حاجة اتشالت.
- **زراير Telegram** (اللي بتعدّي من الفلو الرئيسي v41): بتاخد رد فوري زي الأول، والأمر بيكمل بعده.
- الـ CRM بيستنى الرد لحد 80 ثانية. لو n8n اتأخر أكتر، أو الـ proxy قطع الطلب (502 أو 504)، بيرجع للطريقة القديمة (يبص على الداتابيز) بدل ما يقول "فشل"، عشان ماتضغطش Resend تاني والإيميل يتبعت مرتين.
- لو node وقعت في النص، الـ CRM بيقول "The n8n reminder workflow failed… Check Telegram"، وتنبيه الخطأ بيوصلك.
- سؤال Mollie قبل Resend بقى أسرع: 20 ثانية كحد أقصى للمحاولة، ومحاولتين بس.

**الملف:** `n8n json/phase1/Invoice Reminder - v7 Result To CRM.json`. نفس مسار الـ webhook، فلازم v6 يتوقف قبل v7.
**الـ CRM:** `lib/n8n.ts` و `app/api/actions/route.ts`. الـ CRM الجديد بيشتغل مع v6 كمان (بيرجع للطريقة القديمة)، و v7 بيشتغل مع الـ CRM القديم (الـ CRM القديم بيتجاهل الرد ويبص على الداتابيز). يعني ترتيب الـ deploy مش مهم.
**الرجوع:** Deactivate v7 و Activate v6.

### اتركّب يوم 5 ديسمبر 2026
| الفلو | ID | الحالة |
|---|---|---|
| Reminder v7 Result To CRM | `iknnImAQPi3MiipC` | شغال، والـ Error workflow متظبط عليه |
| Reminder v6 Mollie Check Before Resend | `HwlO56CR7jK44apW` | متوقف (للرجوع) |

- **اختبار طلب جاي من الـ CRM** (من غير secret): الرد وصل بعد 2.5 ثانية: `outcome: invalid`، والسبب `invalid secret`.
- **اختبار طلب جاي من Telegram:** الرد الفوري `{ok:true, accepted:true}` وصل، والتنفيذ كمّل بعده عادي.
- **مشكلة اتصلحت أثناء التركيب:** أول نسخة كانت بتبعت status code للرد الفوري كنص ("200") بدل رقم، و n8n رفضه. لمدة دقيقتين تقريباً (17:39 لـ 17:41)، زراير Telegram كان الـ bridge بتاعها بياخد خطأ، بس الأمر نفسه كان بيتنفذ.
- **لسه ماتجربش:** Resend و Snooze و Mark paid حقيقيين من الـ CRM الجديد بعد الـ deploy.
