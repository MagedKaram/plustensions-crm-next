# Plus Tensions CRM + n8n: verified review findings (appendix)

Generated 2026-12-02 by 6 independent readers. Each area was then re-checked by a separate adversarial verifier. Severity shown is the verifier-corrected value. Secrets and addresses are redacted.


---

## CRM-INV: CRM customer invoices, KPIs, actions, delete

### How it works

## CRM customer invoices: how it works end to end

**Data source.** Everything in this area reads one table, `public.invoices`, through `lib/db.ts`. That file is a single `pg` Pool with max 5 connections, and it does not set custom type parsers, so `timestamptz` and `date` values come back as JS `Date` objects even though `lib/types.ts` types them as `string`. Rows get into this table only through the main n8n workflow "Invoice - Email First + Paid Upfront + v40". The steps are Telegram upload, LLM extraction, human approval, a Drive upload to the customer folder plus a copy to the central archive, a Mollie Payment Link (`🗃️ Prepare Record`, status `pending`, `sent_at: null`), and the customer email. The `🗄️ Upsert Invoice` step (ON CONFLICT on `invoice_number`) runs only after `✅ Email Sent OK?`. `🧪 Check Email Send Result` sets `sent_at`. The paid-upfront path writes `status='paid'` with `paid_at` and `sent_at` set to now. Invoices with no valid email, or whose email failed, never reach the CRM. `due_date` is filled by the LLM: the explicit due date, or invoice_date + N when the invoice says "binnen N dagen".

**Dashboard (`app/page.tsx`, server component, force-dynamic).** Five parallel queries:
- `getInvoices`: parameterised WHERE on `status`, a shared ILIKE `%search%` over number/name/code/email, and `customer_code`. It runs COUNT(*), then LIMIT/OFFSET (10/20/50), ordered by the digits pulled out of `invoice_number` and cast to bigint.
- `getStats`: count and sum for pending/paid, for the KPI tiles.
- `getStatusStats`: grouped by status.
- `getMonthlyStats`: COALESCE(sent_at, invoice_date, created_at), last 6 months.
- `getCustomerOptions`: list of distinct customer codes for the filter.

`lib/schema.ts` checks `information_schema` on each call so it can fill missing optional columns with NULL. Each row shows status, the Mollie link, the link expiry, `reminder_count`, `next_admin_reminder_at` and the PDF link. `due_date`, `sent_at` and `last_customer_reminder_at` are selected but never shown. There is no overdue or aging view.

**Actions (Resend / Snooze / Mark paid).**
1. `app/actions.tsx` (client) sends `POST /api/actions {action, invoice_number}` with the session cookie. `middleware.ts` protects all `/api` routes.
2. `app/api/actions/route.ts` checks that the invoice exists and that `status` is `pending` (409 otherwise). It then arms a one-time token: `reminder_action_token = randomBytes(18)` with a 5-minute expiry, guarded by `lower(status)='pending'`. This deliberately overwrites any Telegram button token.
3. It calls `lib/n8n.ts → POST {N8N_BASE_URL}/webhook/invoice-reminder-action` with the `X-Reminder-Secret` header and body `{action, invoice_number, action_token, callback_*: null}`.
4. The n8n Reminder webhook (`🌐 Reminder Action Webhook`) has no responseMode, so it answers 200 as soon as it receives the request. Then it:
   - parses the request and checks the secret;
   - loads the invoice;
   - atomically claims the token (`🧱 Build Claim Reminder Action SQL`: clear the token WHERE token matches, not expired and pending).
5. It then branches by action:
   - **resend:** check the email (supplier domain and one hard-coded excluded address are blocked), check the PDF, renew the Mollie link if expired, download the PDF, send SMTP, then `reminder_count+1, last_customer_reminder_at=now(), next_admin_reminder_at=now()+7d`.
   - **snooze:** `next_admin_reminder_at=now()+7d`.
   - **paid:** `status='paid', paid_at=now()`, clear the token and schedule, `payment_link_expires_at=now()`, then archive the Mollie link.
6. Failures and blocks are reported only to Telegram.
7. Because n8n acks right away, the CRM route polls the DB every 750 ms for up to 45 s:
   - paid is confirmed by `status='paid'`;
   - resend by a higher count or a changed `last_customer_reminder_at`;
   - snooze by a later `next_admin_reminder_at`.
8. If nothing changes in time, the route returns 202 `{processing:true}`. The client then polls `GET /api/actions` for another 20 s (paid only) and reloads the page.

**Delete.** The client modal sends `DELETE /api/invoices/[n]` with `{confirm:n}`. The route checks that `confirm` matches, that the row exists and that it is not `paid`. Then `callDeleteInvoice` POSTs `{invoice_number, confirm}` with `X-CRM-Token` to `N8N_DELETE_INVOICE_WEBHOOK_URL`, falling back to `/webhook/crm-delete-invoice`. The new export "CRM Delete Main Invoice v4" listens on `/webhook/invoice-delete-everywhere` (responseNode) and:
- checks the token and the `^[A-Za-z0-9._-]+$` pattern;
- looks the row up with a case-insensitive `lower(btrim())` match;
- deletes the customer Drive file (`Delete Customer Drive File`), then the central archive file (`continueOnFail`; any error returns 502);
- runs one CTE that deletes the `invoices` row, the `invoice_processing_locks` row and the `invoice_pending_reviews` row;
- returns `{ok, customer_drive_deleted, central_archive_deleted, database_deleted, …}`.

It never reads status and never touches Mollie. The same env var, `N8N_DELETE_INVOICE_WEBHOOK_URL`, is also used by `lib/delete-everywhere.ts` for Tax/Bank deletes, which send a different body (`{id, route}`).

**Customers.** `app/customers/page.tsx` groups `invoices` by COALESCE(code, email, name, number). It shows counts, the pending total formatted as EUR, and a Drive folder link. It does not link to that customer's invoices. `GET /api/invoices` and `GET /api/customers` copy the page SQL and nothing in the UI calls them.

**Status transitions in this area.**
- `pending` → `paid`: CRM or Telegram "paid" action, or Mollie (workflow not exported).
- `pending` → row deleted: delete.
- Paid upfront: the row is created as `paid`.

`failed` and `manual_review` exist only as filter options and badges. No exported workflow writes them.

**Biggest problems found.**
1. Resend can report false success, because `Date` objects are compared by reference.
2. Operators never see why an n8n action was blocked.
3. The delete endpoint contract is ambiguous and paid invoices are not protected inside n8n.
4. Deleting an invoice leaves its Mollie link payable.
5. KPIs mix currencies, have no notion of overdue, and ignore `due_date`, even though reminders fire at sent+7d.
6. Important UX features are missing: aging, statement, history, bulk actions and a paid date.

> **Verifier corrections to the summary:** Most of the summary matches the code and workflow exports. Corrections:
> 
> 1. **The pool claim is wrong for production.** The summary says lib/db.ts is "a single pg Pool with max 5 connections". That is only true in development. getPool() (lib/db.ts:9-29) stores the pool in `global.__crmPool` only when `NODE_ENV !== 'production'`. In production, every `query()` call creates a new `Pool` that is never reused or ended. Each released client then stays open for idleTimeoutMillis (30 s).
>    - Every query pays connect and auth latency.
>    - The 750 ms polling loop in /api/actions (about 60 queries in 45 s) can keep about 60 idle Postgres connections open at once.
>    - Each dashboard load (about 7 queries) leaves about 7 connections open.
>    - This can exhaust `max_connections` on the database that n8n also uses.
>    - The reviewer missed this, and it is likely the most impactful infrastructure bug in this area.
> 2. **The delete workflow does read status.** "It never reads status" is imprecise. `Load Main Invoice` selects `status`, but no node branches on it.
> 3. **The day-7 reminder is an admin prompt, not a customer email.** The daily reminder (`🧾 Get Due Pending Invoices`, sent_at + 7d) only sends a Telegram decision prompt to the submitter/admin. `🧩 Build Telegram Reminder Message` arms the token with `next_admin_reminder_at = now() + 1 day` and a 2-day token expiry. The customer is emailed only when a human clicks Resend. The summary is correct here, but finding CRM-INV-07 contradicts it.
> 4. **Paid-upfront invoices also need email.** They go through `📧 Has Email?` and email sending too. A paid-upfront invoice with no valid email never reaches the CRM either. The summary implies this but does not say it for the paid path.
> 5. **The 404 path works.** Deleting a missing invoice correctly returns 404, because `Load Main Invoice` has `alwaysOutputData: true`.
> 
> Everything else is accurate:
> - Upsert happens only after `✅ Email Sent OK?`.
> - The reminder webhook has no responseMode.
> - The token arming and claiming SQL.
> - The 45 s poll, then 202, then a 20 s paid-only client poll.
> - The v4 path is `invoice-delete-everywhere`, with case-insensitive lookup and DELETE.
> - Both Drive deletes have `continueOnFail`, and any error returns 502.
> - The CTE deletes from 3 tables.
> - The workflow timezone is Africa/Cairo.

### Findings

#### CRM-INV-01 · HIGH · confirmed · effort S
**Resend is confirmed immediately (false success) for any invoice reminded before: Date objects compared by reference** (bug)

- **Evidence:** app/api/actions/route.ts:53-57 `after.last_customer_reminder_at !== before.last_customer_reminder_at` (repeated at :248-252). lib/db.ts sets no type parser. I checked locally with pg-types 2.2.0 that OID 1184 (timestamptz) parses to a new `Date` each time, so `a !== b` is true even when the values are equal. lib/types.ts wrongly types these fields as string.
- **Impact:** If `last_customer_reminder_at` was already set, `waitForActionResult` sees the action as completed on the first poll, right after n8n's immediate 200. The UI shows 'Reminder sent' and reloads. This happens even when n8n then blocks the action (no email, excluded email, no PDF, Mollie failure, SMTP error). The operator believes the customer was chased when they were not. The only signal is a Telegram message they may never see.
- **Recommendation:** Compare by value: `new Date(x).getTime()` or `String(x)`. Better still, have n8n return an action result (see CRM-INV-02) or record an action-run id. Fix the types (`Date | string | null`), or register a pg type parser that returns ISO strings, so the TS types are honest. Add a unit test for `actionCompleted`.
- **Verifier:** Verified at app/api/actions/route.ts:55-56 and :251-252 (`after.last_customer_reminder_at !== before.last_customer_reminder_at`). lib/db.ts registers no type parser. node_modules/pg-types 2.2.0 textParsers.js:176 registers 1184 (timestamptz) with parseDate, which returns a new Date on every read. The `🧱 Ensure Reminder Columns` node confirms the column is TIMESTAMPTZ. waitForActionResult runs getInvoiceState once before any sleep, so for any invoice reminded at least once the check passes immediately, before n8n has even claimed the token. That turns every blocked or failed resend into a false 'Reminder sent'. When last_customer_reminder_at is NULL, the reminder_count path works correctly. Snooze is unaffected because it uses getTime().

#### CRM-INV-03 · HIGH · confirmed · effort S
**Delete webhook contract collision: one env var serves two incompatible payloads, and the v4 path differs from the CRM fallback** (contract-mismatch)

- **Evidence:** lib/n8n.ts:54 falls back to `/webhook/crm-delete-invoice` and sends `{invoice_number, confirm}`. lib/delete-everywhere.ts:19-20,50-53 posts `{id, route}` to the same `N8N_DELETE_INVOICE_WEBHOOK_URL`. The v4 export node `CRM Delete Webhook` has path `invoice-delete-everywhere`, and `Prepare Delete Request` rejects bodies without `invoice_number` and a matching `confirm` ("invoice_number confirmation is required"). .env.example:14 points the var at `/crm-delete-invoice`.
- **Impact:** However the env var is set, one feature breaks:
- Pointed at v4: every Tax/Bank delete returns 400.
- Pointed at the old receiver: customer-invoice delete hits a flow that (per the context doc) searched the wrong tables.
- Unset, or set per the example file: the CRM calls `/crm-delete-invoice`, which no reviewed export registers, so the result is a 404 or the old behaviour.

n8n also cannot activate two workflows on the same path, so re-using `invoice-delete-everywhere` may have displaced the Tax/Bank receiver.
- **Recommendation:** Give each contract its own path and env var, e.g. `N8N_CUSTOMER_INVOICE_DELETE_URL` → `/webhook/customer-invoice-delete` and `N8N_TAX_DELETE_URL` → the Tax/Bank receiver. Remove the implicit fallback and fail fast at startup if either is missing. Add a `type: 'customer_invoice'` discriminator to the body, and have the receiver reject unknown types. Document both in .env.example.
- **Verifier:** Verified:
- lib/n8n.ts:54 has the `/webhook/crm-delete-invoice` fallback and sends `{invoice_number, confirm}`.
- lib/delete-everywhere.ts:19-20 reads the same N8N_DELETE_INVOICE_WEBHOOK_URL and posts `{id, route}` at :50-53. It is used by lib/tax.ts:641 and lib/bank.ts:607.
- v4 `Prepare Delete Request` returns 400 'invoice_number confirmation is required' when invoice_number or confirm is missing.
- The v4 webhook path is `invoice-delete-everywhere`.
- .env.example:14 uses `/webhook/crm-delete-invoice`.

With one variable, either the Tax/Bank deletes or the customer-invoice delete must hit an incompatible receiver. The context doc (§556) says v4 restored `/invoice-delete-everywhere` 'to match the CRM request', which suggests the variable points there and Tax/Bank deletes now get 400. The deployed value cannot be verified. The claim that v4 'displaced the Tax/Bank receiver' is speculation.

#### CRM-INV-02 · MEDIUM · confirmed · effort M
**Reminder webhook replies before doing anything, so blocked or failed CRM actions show up as an unexplained 45 s 'still processing' and a reload** (reliability)

- **Evidence:** Reminder export, node `🌐 Reminder Action Webhook`: params `{"httpMethod":"POST","path":"invoice-reminder-action","options":{}}`. No responseMode, so n8n responds on receipt. Block reasons (`🧪 Restore Claimed Reminder Action` → `action_block_reason`, `🧪 Validate Reminder Customer Email` → `excluded_customer_email` etc.) go only to Telegram nodes. app/actions.tsx:62-76 handles 202 with 'Still processing. Refreshing…' and then reloads.
- **Impact:** An expected block (no email, excluded customer, missing PDF, stale token, invalid secret, Mollie or SMTP failure) holds the request for the full 45 s. The operator then sees a generic message and the page reloads with no reason given. They retry, which can send a duplicate email when the first run was only slow. Diagnosis needs Telegram or n8n execution logs.
- **Recommendation:** Switch the action webhook to `responseMode: responseNode` and add Respond-to-Webhook nodes on every terminal branch. Return `{ok, action, outcome:'done'|'blocked'|'failed', reason}` with a proper status code (409 blocked, 502 failed). Keep the DB polling only as a fallback for timeouts. In the CRM, show the reason inline. Also pre-disable Resend in the UI when email or PDF is missing (the data is already in the row).
- **Verifier:** `🌐 Reminder Action Webhook` params are `{httpMethod:POST, path:invoice-reminder-action, options:{}}`, with no responseMode, so n8n acks on receipt. Every block or failure branch ends in a Telegram node: `⚠️ Telegram: Invalid Reminder Action`, `⚠️ Telegram: Reminder Action Blocked`, Missing Email/PDF, Mollie, SMTP and DB failure. The client's 202 handling is at app/actions.tsx:62-76. The impact is real but mainly operator UX and diagnosability. For resend on previously reminded invoices, CRM-INV-01 hides it entirely. Medium rather than high.

#### CRM-INV-04 · MEDIUM · confirmed · effort S
**Paid-guard exists only in the CRM: n8n delete never checks status (TOCTOU, and a direct webhook call can delete paid invoices)** (data-integrity)

- **Evidence:** app/api/invoices/[invoiceNumber]/route.ts:54 rejects paid, then :58 `await callDeleteInvoice(invoice)`. v4 `Build Main DB Delete`: `DELETE FROM invoices WHERE lower(btrim(invoice_number::text)) = lower(btrim('...'))` has no status predicate. `Load Main Invoice` selects status but nothing branches on it.
- **Impact:** If Mollie marks the invoice paid between the CRM check and the n8n delete (Drive deletes take seconds), a paid invoice and its PDFs are destroyed. Any caller holding `N8N_WEBHOOK_TOKEN` (Postman, a future script) can delete paid invoices. The lookup and delete are case-insensitive and have no LIMIT on the DELETE, while the CRM matches exactly, so the semantics differ.
- **Recommendation:** In v4, add `IF status = 'paid' → 409` after `Resolve Main Invoice`. Add `AND lower(COALESCE(status,'')) <> 'paid'` to the DELETE, and match `invoice_number = $1` exactly, the same way the CRM does. Re-check the guard in SQL before the Drive deletes too: lock the row with SELECT … FOR UPDATE, or set a `status='deleting'` marker first.
- **Verifier:** The CRM paid check is at app/api/invoices/[invoiceNumber]/route.ts:54, followed by `callDeleteInvoice` at :58. In v4, `Load Main Invoice` selects status, but neither `Resolve Main Invoice` nor any IF node checks it. The `Build Main DB Delete` CTE has no status predicate and matches with `lower(btrim(...))`. The race window is real but narrow: two Drive deletes between the CRM check and the DB delete. The token-holder scenario needs a leaked shared secret. Medium is more accurate than high. The remark that the DELETE has 'no LIMIT' is not meaningful, since Postgres DELETE has no LIMIT. The real point is that the case-insensitive match could hit several rows that differ only by case.

#### CRM-INV-05 · MEDIUM · confirmed · effort S
**Deleting an invoice leaves its Mollie payment link live, so customers can still pay a deleted invoice** (data-integrity)

- **Evidence:** v4 `Prepare Delete Request` selects `mollie_payment_id` in `sql_lookup`, but no node uses it, and the workflow has no Mollie node (only the googleDrive and postgres creds). By contrast, the reminder 'paid' path does archive links (`💳 Mollie: Archive Paid Link`).
- **Impact:** The customer already has the checkout URL by email, and the link lives 90 days. A payment made after deletion reaches the Mollie status webhook with no matching invoice. The money is received but cannot be reconciled, and there is no CRM record to refund against.
- **Recommendation:** Before the DB delete, add a `PATCH https://api.mollie.com/v2/payment-links/{id}` with `{archived:true}` (or an expiresAt set to now) when `mollie_payment_id` is present. Treat failure as blocking, or record it for reconciliation. Return `mollie_archived` in the response and show it in the CRM.
- **Verifier:** The v4 workflow has only googleDrive and postgres credentials and no Mollie or httpRequest node. `mollie_payment_id` is selected in sql_lookup but never used. The main workflow's `💳 Mollie: Payment Link` sets `expiresAt: $now.plus({ days: 90 })`, and the reminder workflow's paid path archives the link (`💳 Mollie: Archive Paid Link`). The impact is real but bounded: the payment still appears in the Mollie dashboard and can be refunded. Medium rather than high.

#### CRM-INV-06 · MEDIUM · confirmed · effort M
**Hard delete of issued invoices with no audit trail; partial Drive/DB failures leave inconsistent state** (data-integrity)

- **Evidence:** v4 order: `Delete Customer Drive File` → `Check Customer Drive Delete` (any error → `Respond Drive Error` 502) → `Delete Central Archive File` → `Delete Main DB Record`. No audit insert anywhere. The CRM modal (app/actions.tsx:141) says 'cannot be undone', yet the Drive node `deleteFile` with `options:{}` trashes the file rather than deleting it permanently.
- **Impact:** 1. If the customer copy is trashed and then the central delete fails, the DB row points at a trashed file and the operator gets a 502. A file that was already hard-deleted (Drive 404) blocks the DB delete forever.
2. No record exists of who deleted which issued invoice, or when. For a NL business, issued invoices must be kept and numbering gaps explained.
3. The UI copy misstates reversibility.
- **Recommendation:** 1. Treat Drive 404 as 'already gone' rather than an error.
2. Make the flow idempotent and resumable: delete the DB row last, return per-step status, and allow retries.
3. Insert an `invoice_audit` row (invoice snapshot, actor, timestamp, results) before deleting.
4. For invoices already emailed (`sent_at` not null), prefer a `void`/`cancelled` status plus a credit note over a hard delete. Allow hard delete only for test or unsent records.
5. Fix the modal copy.
- **Verifier:** The order is verified from the connections: Delete Customer Drive File, Check, OK?, then Respond Drive Error (502) on any error text, then Delete Central, then the DB. No audit insert exists. Both Drive nodes use `deleteFile` with `options:{}` on googleDrive v3, which trashes the file rather than deleting it permanently, so the modal's 'cannot be undone' (app/actions.tsx:141) is inaccurate. One nuance: a retry after a central-delete failure re-trashes the already-trashed customer file, which normally succeeds, so the state is recoverable. Only files that were hard-deleted (404) block the DB delete permanently.

#### CRM-INV-07 · MEDIUM · partially-correct · effort M
**No overdue logic: due_date is fetched but never shown, KPIs ignore it, and reminders fire at sent_at+7d regardless of due_date** (feature-gap)

- **Evidence:** app/page.tsx:80 selects `due_date`, but the table (lines 297-311) never renders it. `getStats` (lines 102-112) counts only `status = 'pending'`. Reminder export `🧾 Get Due Pending Invoices`: `AND sent_at <= now() - interval '7 days'`, where `due_date` is only selected. Main workflow `🧱 Build LLM Request` computes due_date as invoice_date + term (e.g. 14 days).
- **Impact:** The operator chasing unpaid invoices cannot tell 'pending, not yet due' from '30+ days overdue'. The 'Pending' KPI mixes both. Customers on 14- or 30-day terms get a reminder at day 7, before the invoice is due, which looks unprofessional and creates complaints.
- **Recommendation:** 1. Add a Due column with a days-overdue badge.
2. Add KPIs: Overdue count and amount, average days overdue, and aging buckets (not due / 1-30 / 31-60 / 61-90 / 90+), computed as `CURRENT_DATE - COALESCE(due_date, invoice_date + 14)`.
3. Add an 'Overdue' status filter and sort by days overdue.
4. Change the reminder selection to `GREATEST(sent_at + 7d, due_date + grace)` so reminders start only after the due date.
5. Store the business timezone (Europe/Amsterdam) consistently; the reminder export uses `Africa/Cairo`.
- **Verifier:** Correct parts:
- app/page.tsx:80 selects due_date, and the table at :297-311 never renders it.
- getStats ignores due dates.
- `🧾 Get Due Pending Invoices` filters on `sent_at <= now() - interval '7 days'` and does not use due_date.
- The workflow setting is `timezone: Africa/Cairo`.

Incorrect: 'Customers on 14/30-day terms get a reminder at day 7'. The daily job only sends a Telegram decision prompt to the submitter/admin (`📲 Telegram: Ask Submitter`). The customer is emailed only if a human clicks Resend. The real issue is that the admin is prompted before the due date, and the prompt does not show due_date. The overdue and aging visibility gap is valid.

#### CRM-INV-09 · MEDIUM · confirmed · effort S
**Action buttons are shown for non-pending statuses that the API always rejects; no per-row preconditions** (ux)

- **Evidence:** app/actions.tsx:15 hides actions only when `isPaid`. app/api/actions/route.ts:162 returns 409 'Only pending invoices accept CRM actions' for anything that is not pending. Resend is offered even when `customer_email` or `drive_file_id` is empty, or the email is on the n8n exclusion list (`🧪 Validate Reminder Customer Email`).
- **Impact:** For `failed`/`manual_review`/unknown rows, every click produces an error. For pending rows with no email or PDF, or an excluded customer, the click burns 45 s and then reloads (see CRM-INV-02). Operators lose trust in the buttons.
- **Recommendation:** Pass `status`, `customer_email`, `drive_file_id` and `mollie_checkout` into `InvoiceActions`. Show the Resend/Snooze/Paid buttons only for `pending`. Disable Resend with a tooltip ('No email' / 'No PDF') when its preconditions fail. Move the exclusion list from hard-coded node code into a DB table (`reminder_exclusions`) so the CRM can show an 'Excluded from reminders' badge.
- **Verifier:** app/actions.tsx:15 hides the buttons only when the invoice is paid. route.ts:162-167 returns 409 for any status other than pending. No exported workflow writes failed or manual_review, so that part is mostly theoretical. The part that is not theoretical: Resend is offered for pending rows with no email or PDF, or with an excluded email, even though the row already has the data needed to know it will be blocked. It then either waits 45 s or, per CRM-INV-01, reports a false success.

#### CRM-INV-10 · MEDIUM · confirmed · effort M
**No idempotency or cooldown on Resend: retries after a 202 or timeout can email the customer twice** (reliability)

- **Evidence:** app/api/actions/route.ts:172-183 arms a fresh token on every POST, with no check of `last_customer_reminder_at` or of an in-flight action. app/actions.tsx:74-76 reloads after a 202 and the buttons become clickable again. The n8n resend path sends SMTP before `🗄️ Update Reminder Sent`, so a slow DB update looks 'not done'.
- **Impact:** An operator who sees 'Still processing' and clicks Resend again (or opens two tabs) triggers a second SMTP send. The second token overwrites the first. If the first run already claimed its token, both emails go out.
- **Recommendation:** Add an `action_in_progress_at`/`action_in_progress` column, set atomically when arming and cleared by n8n at the end. Reject a new action while it is set (unless older than e.g. 5 min). Add a server-side cooldown such as refusing a resend if `last_customer_reminder_at > now() - interval '10 minutes'` unless `force=true`. Show 'Last reminded X min ago' beside the button.
- **Verifier:** route.ts:172-183 arms a fresh token on every POST without checking for an in-flight action or a cooldown. In n8n, the first run claims its token within seconds of receipt (`🧱 Build Claim Reminder Action SQL` nulls the token). A second CRM POST arms a new token, which the second run then claims, so two SMTP sends are possible. Buttons are disabled only during the client's own request, and two tabs or a retry after a 202 or reload bypass that.

#### CRM-INV-11 · MEDIUM · confirmed · effort M
**Mark paid gives no paid date, method or note, so paid_at is always now()** (feature-gap)

- **Evidence:** Reminder `🧱 Build Manual Paid SQL`: `UPDATE invoices SET status='paid', paid_at=now(), ...`. The CRM sends only `{action:'paid', invoice_number}` (app/actions.tsx run()). `admin_notes` exists in the schema (context doc §7.1) but is never written or shown.
- **Impact:** A bank transfer received last week is recorded as paid today. That skews days-to-pay, monthly cash and later reports and analytics. Nothing records how it was paid or who confirmed it, which is needed for reconciliation against bank statements.
- **Recommendation:** Open a small modal on Mark paid with paid date (default today), method (bank transfer, cash, Mollie, other), reference and note. Pass them through the action contract (`paid_at`, `payment_method`, `note`) and persist them, adding `payment_method`, `payment_reference` and `paid_by` columns. Validate the date server-side (not in the future, not before invoice_date).
- **Verifier:** `🧱 Build Manual Paid SQL` sets `status='paid', paid_at=now(), ...`. The CRM sends only `{action, invoice_number}` (app/actions.tsx run()). admin_notes appears as column 22 in context doc §7.1, and no file under app/, lib/ or 'n8n json/' references it.

#### CRM-INV-12 · MEDIUM · confirmed · effort M
**No reminder or activity history, and key timestamps are hidden** (feature-gap)

- **Evidence:** app/page.tsx:308 shows only `Count: {invoice.reminder_count}` and `Next admin: ...`. `sent_at`, `last_customer_reminder_at`, `paid_at` and `due_date` are selected or available but not rendered. No events table exists in either workflow; reminder writes overwrite single columns (`🧱 Build Resend Update SQL`).
- **Impact:** The operator cannot answer 'when did we last chase this customer, by which channel, with which link?' or 'who snoozed it?'. Disputes and escalations ('we never got a reminder') cannot be resolved from the CRM.
- **Recommendation:** Add an `invoice_events(invoice_number, event_type, actor, channel, payload jsonb, created_at)` table. Insert rows from n8n at: invoice sent, reminder prompt, reminder sent, snooze, paid (manual or Mollie), link renewed, delete or void, and from CRM actions (actor = CRM user). Add an invoice detail drawer or page (`/invoices/[n]`) with a timeline, both PDFs, the Mollie link state and notes.
- **Verifier:** app/page.tsx:302-310 renders only invoice_date, reminder_count and next_admin_reminder_at among the date fields. sent_at, last_customer_reminder_at and due_date are selected but not shown, and paid_at is not selected at all. No events or audit table appears in any export. The reminder SQL overwrites single columns.

#### CRM-INV-14 · MEDIUM · confirmed · effort M
**No sorting or financial filters for collections work; ordering depends on a fragile digit-extraction bigint cast** (ux)

- **Evidence:** lib/schema.ts:76 `NULLIF(regexp_replace(invoice_number, '\\D', '', 'g'), '')::bigint` is the only ORDER BY (app/page.tsx:92). The filters are status, customer and free text only (:264-289).
- **Impact:** The operator cannot sort by amount, due date, days overdue or last reminder, which is the core of chasing unpaid invoices. Invoice numbers with date parts or more than 19 digits overflow bigint and break the page. Mixed formats ('2026-012' and '12') sort unpredictably.
- **Recommendation:** Add whitelisted `sort`/`dir` URL params (invoice_date, due_date, total, days_overdue, last_customer_reminder_at, invoice_number) mapped to fixed SQL fragments. Add filters: overdue only, date range, amount range, 'no email/PDF', 'reminder due'. Guard the bigint cast with `substring(... from 1 for 18)`, or sort by `invoice_date, id` instead.
- **Verifier:** lib/schema.ts:76 `NULLIF(regexp_replace(invoice_number, '\D', '', 'g'), '')::bigint` is the only sort key (app/page.tsx:92), with no user-selectable sort. More than 19 digits would overflow and break the query. The filters are only search, status and customer (:264-289). Whether this is medium or low is a judgement call, since it is a feature gap rather than a defect.

#### CRM-INV-16 · MEDIUM · confirmed · effort M
**Customers page is a dead end: no link to the customer's invoices and no statement view** (ux)

- **Evidence:** app/customers/page.tsx:72-78: rows link only to the Drive folder. The dashboard already supports `?customer=<code>` (app/page.tsx:60-63), but the customer key falls back to email or name (:26) while the filter uses only `customer_code`.
- **Impact:** To see what a customer owes, the operator has to go back to the dashboard and pick them from a dropdown. Customers without a code cannot be filtered at all. There is no printable or emailable statement of open items, the most common dunning artefact.
- **Recommendation:** Link each customer row to `/?customer=...` (support a key based on email or name too). Add a `/customers/[key]` statement page: open items with due date and days overdue, total outstanding, oldest overdue, reminder history, and a 'send statement' action through n8n. Add overdue amount and oldest-overdue columns to the customer list, with sorting by outstanding.
- **Verifier:** Verified:
- app/customers/page.tsx:78 links only to the Drive folder.
- The customer key at :26 falls back to email, then name, then invoice number.
- The dashboard filter at app/page.tsx:60-63 matches only `customer_code`, so customers without a code cannot be filtered.
- The customers page also has a hard `LIMIT 300` (:49) with no pagination, which the reviewer did not mention.

#### CRM-INV-08 · LOW · confirmed · effort S
**KPIs, status totals, monthly volume and customer totals sum all currencies and label the result EUR** (bug)

- **Evidence:** app/page.tsx:18 `function money(value, currency = 'EUR')`. :216 `{money(stats.pending_amount)} outstanding` comes from `SUM(total) FILTER (WHERE status = 'pending')` with no currency grouping (:107). The same happens at :234, :253, and in app/customers/page.tsx:9 `return \`EUR ${...}\``. The main workflow takes `currency: inv.currency || 'EUR'` from the LLM, which is told only to map the euro sign to EUR, so other codes can be stored.
- **Impact:** One USD or GBP invoice silently inflates or distorts outstanding and received totals, monthly volume and per-customer exposure. Collection-rate tiles also count `failed`/`manual_review` rows in the denominator (:198) and are based on counts, not amounts.
- **Recommendation:** GROUP BY currency in the stats queries and render one line per currency, or reject or flag non-EUR at ingestion (add a CHECK on currency plus a manual_review route). Compute collection rate on amounts, and exclude void/failed rows. Add a 'currency' column to the table only when there are rows with currency other than EUR.
- **Verifier:** Verified:
- app/page.tsx:18 defaults `money()` to 'EUR'.
- :107 sums totals without grouping by currency.
- :216, :217, :234 and :253 render with the EUR default.
- app/customers/page.tsx:9 hard-codes 'EUR'.
- The LLM prompt only says 'if the invoice uses the euro sign, return EUR', and `🧮 Parse & Validate` uses `inv.currency || 'EUR'` with no normalization.
- :198 computes the collection rate as a count of paid over all rows.

The code claims are accurate. However, this is a Dutch business billing through Mollie, so non-EUR invoices are probably rare to nonexistent, and the practical impact is low.

#### CRM-INV-13 · LOW · confirmed · effort S
**Pagination uses the unclamped page for OFFSET, so out-of-range or huge page values give empty or failing pages** (bug)

- **Evidence:** app/page.tsx:156 `requestedPage = Math.max(1, Number(params.page || 1) || 1)` is passed to `getInvoices(..., requestedPage, ...)` (:168), but `page = Math.min(requestedPage, pageCount)` is computed only afterwards (:185) for display.
- **Impact:** After a delete, or a filter change that keeps `page=5`, the table is empty while the footer says 'Page 2 of 2'. A crafted `?page=1e20` makes OFFSET overflow bigint and the whole dashboard shows a DB error.
- **Recommendation:** Run the COUNT first, clamp the page, then query. Or redirect to the last valid page. Clamp `page` to a sane integer max. Also use `aria-disabled` or render a span for disabled Prev/Next instead of a pointer-events-none link.
- **Verifier:** The unclamped requestedPage is computed at :156 and passed to getInvoices at :168, and the page is clamped only at :185. `Number('1e20')` passes the check, and the resulting offset is serialized in exponent form, which Postgres rejects. Promise.all then fails and the whole dashboard shows loadError. One correction: the filter form posts a hidden `page=1` (:286), so a filter change does not keep page=5. The empty-page case comes from deleting the last row on the last page or from a stale URL.

#### CRM-INV-15 · LOW · confirmed · effort L
**No bulk actions or export for collections** (feature-gap)

- **Evidence:** Each row renders its own `InvoiceActions` (app/actions.tsx:125-132). There are no row checkboxes, no bulk endpoint and no CSV export on `/`.
- **Impact:** Chasing 20 overdue invoices means 20 separate 45-second round trips. The operator cannot hand an overdue list to an accountant.
- **Recommendation:** Add row selection plus bulk Snooze and bulk 'Send reminder', processed through a queued n8n endpoint that returns per-invoice results (rate-limited, idempotent). Add a CSV export of the current filter, or of aging, with the PII considerations already noted for tax CSVs.
- **Verifier:** Each row renders its own InvoiceActions (buttons at app/actions.tsx:126-131). There are no row checkboxes, no bulk endpoint and no CSV export for customer invoices.

#### CRM-INV-17 · LOW · confirmed · effort S
**Delete result UI depends on a response field v4 never returns, and the modal copy is misleading** (contract-mismatch)

- **Evidence:** app/actions.tsx:108-110 reads `data.result?.driveStatus === 'missing' || 'skipped_no_drive_file'`. v4 `Build Delete Response` returns `customer_drive_deleted`, `central_archive_deleted`, `database_deleted`, `processing_locks_deleted`, `pending_reviews_deleted` and no `driveStatus`. The modal says only 'delete the linked PDF', but v4 also trashes the central archive copy.
- **Impact:** The 'No Drive file was linked' message can never appear. The operator is not told which copies were removed. If a future receiver returns `{ok:false}` with HTTP 200, the client still says 'Deleted' because it checks only `response.ok`.
- **Recommendation:** Define a typed delete response shared by the CRM and n8n (`{ok, database_deleted, customer_drive:'deleted'|'missing'|'skipped', central_drive:..., mollie:'archived'|'none'|'failed'}`). Check `data.result.ok && data.result.database_deleted` in the API route before returning 200. Render the per-target results.
- **Verifier:** app/actions.tsx:108-110 reads `data.result?.driveStatus`. v4 `Build Delete Response` returns customer_drive_deleted, central_archive_deleted, database_deleted, processing_locks_deleted and pending_reviews_deleted, with no driveStatus. callDeleteInvoice checks only `response.ok`. The modal text at :140-141 mentions only 'the linked PDF', but v4 also trashes the central archive copy.

#### CRM-INV-18 · LOW · confirmed · effort S
**Accessibility gaps in the table actions, status messages, modal, filters and nav** (ux)

- **Evidence:** app/actions.tsx:126-131 has identical button names 'Resend/Snooze/Mark paid/Delete' on every row. :133 shows the result message in a plain `<span>` with no live region. :135-151 is a modal with no initial focus, no focus trap and no Escape handling. app/page.tsx:265 has a search input with a placeholder but no label, and the selects have no labels. Sidebar.tsx renderItem has no `aria-current`. Only Resend shows a loading label; the others just disable.
- **Impact:** Screen-reader users hear many identical 'Resend' buttons with no invoice context, never hear 'Reminder sent' or an error, and can tab behind the open delete dialog. Keyboard users cannot dismiss it with Esc.
- **Recommendation:** Add `aria-label={\`Resend reminder for invoice ${n}\`}` (and the same for the other buttons). Wrap messages in `role="status" aria-live="polite"` (errors: `role="alert"`). Use the native `<dialog>` with `showModal()`, or focus-trap plus Esc, and autofocus Cancel. Add visually hidden `<label>`s. Set `aria-current="page"` on the active nav item. Show loading text on all actions.
- **Verifier:** Verified:
- The row buttons all share the same accessible names (:126-131).
- The message is a plain span with no live region (:133).
- The modal (:135-151) has no focus management and no Escape handler.
- The search input relies on a placeholder and the selects have no labels (app/page.tsx:265-285).
- Sidebar.tsx renderItem (line 170) sets only a className, with no aria-current.
- Only Resend shows a loading label.

#### CRM-INV-19 · LOW · confirmed · effort M
**Mobile layout is an 8-column horizontally scrolling table with 4 buttons per row** (ux)

- **Evidence:** app/globals.css:127 `.table-wrap { overflow-x: auto; }`. The only breakpoint (:263-274) reflows the sidebar and grid, not the invoice table. app/page.tsx:297 has 8 columns.
- **Impact:** Chasing payments on a phone (likely, given the Telegram-first workflow) needs sideways scrolling, and tapping small 'btn small' targets next to a red Delete button invites mis-taps.
- **Recommendation:** Below 760px, render a card list: number, customer, amount, a due/overdue badge, and a primary 'Remind' button. Put Snooze, Paid and Delete in an overflow menu, with Delete separated. Keep tap targets at 44px or more.
- **Verifier:** app/globals.css:127 sets `.table-wrap { overflow-x: auto }`, and the only `@media (max-width: 980px)` block (:263) reflows the sidebar and grid, not the table. The invoice table header has 8 columns (app/page.tsx:297).

#### CRM-INV-20 · LOW · confirmed · effort S
**Duplicated SQL and dead endpoints; schema introspection runs on every request** (maintainability)

- **Evidence:** app/api/invoices/route.ts and app/api/customers/route.ts copy the SQL in app/page.tsx and app/customers/page.tsx (including `optionalColumn`), and no UI code calls them. `invoiceOptionalColumns()` (lib/schema.ts:20) queries information_schema twice per dashboard load (app/page.tsx:46 and :122). TableDeleteButton (window.confirm, inline styles) is a second, inconsistent delete pattern used by tax/bank.
- **Impact:** Changes such as the overdue logic, currency grouping or sorting have to be made in 2-4 places, and they will drift. That adds extra DB round trips on every page view. The column-optional plumbing is no longer needed, since all 37 columns exist per the schema dump.
- **Recommendation:** Create `lib/invoices.ts` with `listInvoices`, `invoiceStats` and `listCustomers`, used by both pages and APIs, or delete the unused APIs. Cache the column map once per process, or drop it and rely on a migration. Unify both delete UIs on the accessible modal.
- **Verifier:** app/api/invoices/route.ts and app/api/customers/route.ts copy the page SQL, and the only client fetch to /api/invoices is the DELETE on the [invoiceNumber] route, so the list APIs are unused. invoiceOptionalColumns() is called by both getInvoices (:46) and getMonthlyStats (:122) on every dashboard load. TableDeleteButton uses window.confirm (line 18) and inline styles.

#### CRM-INV-21 · LOW · confirmed · effort S
**Raw database or n8n error text is shown to the operator; secret fallback is mixed across webhooks** (security)

- **Evidence:** app/page.tsx:181 `loadError = error.message` is rendered at :210. app/api/actions/route.ts:282 and the [invoiceNumber] route return `error.message`, including `n8n action failed: ${status} ${text.slice(0,300)}` (lib/n8n.ts). lib/n8n.ts:53 `N8N_WEBHOOK_TOKEN || process.env.REMINDER_WEBHOOK_SECRET`.
- **Impact:** SQL errors, hostnames and upstream bodies leak into the UI (low risk with one admin, but noisy and unhelpful). When N8N_WEBHOOK_TOKEN is unset, the reminder secret is sent to a different webhook. v4 compares only against `$env.N8N_WEBHOOK_TOKEN`, so the result is a confusing 401, and one secret is reused across trust boundaries.
- **Recommendation:** Log full errors server-side with a correlation id and show a friendly message plus the id. Remove the secret fallback and require N8N_WEBHOOK_TOKEN explicitly. Use a constant-time comparison in the n8n code nodes, and stop accepting `body.token` in v4 `Prepare Delete Request`.
- **Verifier:** Verified:
- loadError (app/page.tsx:181) is rendered at :210.
- The routes return `error.message`, including `n8n action failed: ${status} ${text.slice(0,300)}`.
- lib/n8n.ts:53 falls back from N8N_WEBHOOK_TOKEN to REMINDER_WEBHOOK_SECRET.
- v4 `Prepare Delete Request` compares only against `$env.N8N_WEBHOOK_TOKEN`, accepts `body.token`, and uses a plain `!==` comparison.

Only a single authenticated admin sees these errors, so low is appropriate.

#### CRM-INV-22 · LOW · confirmed · effort S
**Hard-coded identifiers in workflows and the example env (location only)** (maintainability)

- **Evidence:** Main workflow `🗃️ Prepare Record` and `🗃️ Prepare Paid Record`: `central_archive_folder_id` falls back to a literal Drive folder id <redacted>. .env.example:36 `CENTRAL_INVOICE_FOLDER_ID=<redacted>`. Reminder export `🧾 Get Due Pending Invoices` (WHERE clause) and `🧪 Validate Reminder Customer Email` contain a literal excluded customer email <redacted> and a supplier domain <redacted>.
- **Impact:** Moving the archive folder or changing exclusions needs edits to workflow code. A real folder id in a committed example file exposes internal resource ids. The CRM cannot display or edit the exclusion list.
- **Recommendation:** Use `$env.CENTRAL_INVOICE_FOLDER_ID` only, and fail if it is missing. Put a placeholder in .env.example. Move exclusions into a `reminder_exclusions` table read by both the daily query and the action path, and surfaced in the CRM.
- **Verifier:** Hard-coded values found (values not reproduced):
- `🗃️ Prepare Record` and `🗃️ Prepare Paid Record`: the `central_archive_folder_id` fallback is a literal Drive folder id <redacted>.
- .env.example:36: CENTRAL_INVOICE_FOLDER_ID is a real-looking 33-character folder id <redacted>.
- Reminder `🧾 Get Due Pending Invoices` WHERE clause: an excluded customer email <redacted>.
- `🧪 Validate Reminder Customer Email`: a supplier email and supplier domain <redacted>, plus the excluded email <redacted>.
- The Mollie jsonBody nodes fall back to a hard-coded n8n base URL host <redacted>.
- The `📧 SMTP: Send Customer Reminder` template has hard-coded business address and phone details.

#### CRM-INV-23 · LOW · confirmed · effort S
**Monthly volume buckets by processing time, and the payment column hides expired or archived link state** (bug)

- **Evidence:** lib/schema.ts:invoiceDateExpression gives `COALESCE(sent_at, invoice_date::timestamptz, created_at)`, so sent_at wins, used at app/page.tsx:126-129. `paymentStatus()` (app/page.tsx:27-34) shows 'Mollie link' whenever `mollie_checkout` is set, even after manual paid sets `payment_link_expires_at=now()` or the link has expired.
- **Impact:** Invoices uploaded late (backlog) land in the wrong month. Paid invoices still show a clickable 'Mollie link'. Pending invoices with expired links look payable, so the operator does not realise the customer cannot pay until a Resend renews the link.
- **Recommendation:** Bucket by `invoice_date` first and fall back to sent_at. In the payment cell, show 'Paid', 'Link expired' (red, with an 'issue new link' hint) or 'Link valid until X' based on status and `payment_link_expires_at`.
- **Verifier:** lib/schema.ts invoiceDateExpression builds `COALESCE(sent_at, invoice_date::timestamptz, created_at)`, so sent_at takes precedence, and it is used at app/page.tsx:126-129. paymentStatus() (:27-34) returns the 'Mollie link' anchor whenever mollie_checkout is set, before checking paid status or expiry. Manual paid sets `payment_link_expires_at=now()` but keeps mollie_checkout, so paid rows still show the link.


---

## CRM-SEC: CRM auth, security, build & deploy

### How it works

## How CRM auth, security, build and deploy work today (D:/mood/plustensions-crm-next)

**Identity model.** There is one shared admin account. `CRM_USERNAME` defaults to `admin` and `CRM_PASSWORD` comes from env. There are no users or sessions tables. The "session" is a static shared secret: `lib/session.ts#getSecret()` returns `CRM_AUTH_TOKEN`, falling back to `CRM_TOKEN` and then `CRM_PASSWORD`. That value itself is stored in the `crm_session` cookie.

**Login flow.** `/login` (`app/login/page.tsx`) renders `LoginForm`, a client component that POSTs JSON `{username,password,next}` to `/api/login`. The route compares username and password with `!==`, then sets `crm_session = <secret>` (HttpOnly, SameSite=lax, maxAge 12h, `secure` only if `CRM_COOKIE_SECURE==='true'`). It returns `{next: safeNext}`, and the browser does `window.location.assign(next)`. Nothing limits the request rate, logs failed attempts, or uses a constant-time comparison. `app/login/actions.ts#loginAction` (a server action) and `lib/auth.ts#requireCrmToken` are older, unused code paths with different secret-selection rules.

**Request guard.** `middleware.ts` (Edge) matches everything except `_next/static`, `_next/image` and `favicon.ico`. It lets `/login`, `/api/login`, `/api/logout` and `/api/health` through without a session. Every other request must have `cookie === getSecret()`. APIs get 401 JSON and pages get a redirect to `/login?next=<path>`. Server actions (the bound `saveTaxInvoice`, `deleteTaxInvoiceAction`, `saveBankInvoice`, `deleteBankInvoiceAction`, `deleteGoodsInvoiceAction`, `deleteExpenseInvoiceAction`) are POSTs to the page URL with a `Next-Action` header, so the same middleware covers them. Middleware is the only auth layer: no route handler or server action re-checks the session. Logout clears the cookie: POST `/api/logout` from the Sidebar form, plus a legacy GET/POST `/logout` route. The server cannot revoke anything, because the token is the same for every login and never changes.

**State-changing endpoints.**
- `POST /api/actions` with `{action: resend|snooze|paid, invoice_number}`. It reads `invoices.status`, `reminder_count`, `last_customer_reminder_at` and `next_admin_reminder_at`. It requires `status='pending'` and arms a one-time `invoices.reminder_action_token` (5 min, `randomBytes(18)`). It then POSTs to n8n `/webhook/invoice-reminder-action` with header `X-Reminder-Secret` and `action_token`, polls the DB every 750 ms for up to 45 s, and returns 200, 202 (still processing) or 502. On failure it clears the token.
- `DELETE /api/invoices/[n]` with `{confirm:n}`. It refuses paid invoices, then POSTs `{invoice_number, confirm}` with `X-CRM-Token` to `N8N_DELETE_INVOICE_WEBHOOK_URL` (fallback `/webhook/crm-delete-invoice`). The repo's "CRM Delete Main Invoice v4" workflow actually listens on `invoice-delete-everywhere`. It deletes the Drive files and the rows in `invoices`, `invoice_processing_locks` and `invoice_pending_reviews`.
- Tax and bank delete server actions call `lib/delete-everywhere.ts`. That sends `{id, route}` to the **same** env URL, which is a different contract.
- `POST /api/tax/upload` forwards multipart data to `N8N_UPLOAD_WEBHOOK_URL` with `X-CRM-Token`.
- The tax and bank save actions `UPDATE invoice_records` or `<BANK_TABLE>` to set `status`, `notes` and `review_reason`.

**SQL hygiene.** All CRM-side SQL uses `$n` parameters. The only interpolated identifiers are `TAX_TABLE` and `BANK_TABLE` (regex-validated env), optional-column fragments, and constant expressions, so I found no SQL injection on the CRM side. The n8n workflows still build SQL by string concatenation with `'` → `''` escaping. Those are reviewed by other areas.

**Data access.** `lib/db.ts`, `lib/tax.ts` and `lib/bank.ts` each create a `pg.Pool` (max 5). They cache it on `global` **only when NODE_ENV !== 'production'**, so in production every query creates a new pool and a new connection.

**Health.** `GET /api/health` is public. It returns the computed public origin, Host and X-Forwarded-* headers, and eight booleans showing which secrets are configured. It does not test the DB or n8n. The README tells operators to check `/health`, which does not exist and redirects to login.

**Build and deploy.** A Dockerfile with three stages (`node:22-alpine`): `npm install` (not `npm ci`), then `COPY . .`, then `next build` (`output: 'standalone'`). The runner runs `node server.js` as root with no HEALTHCHECK. There is no `.dockerignore`. `next.config.ts` sets no security headers and leaves `poweredByHeader` on. Deployment is through Coolify. Per the context doc the CRM is on crm.moodmee.nl and n8n on n8n.moodmee.nl, which are the **same site** for SameSite purposes.

**Toolchain.** `npx tsc --noEmit` **passes with zero errors** (exit 0). `npm run lint` (`next lint`) has no ESLint installed or configured. There are no tests and no CI.

**Versions.** next 15.3.4, react and react-dom 19.0.0 (lockfile matches node_modules), pg 8.16.3, jspdf 4.2.1.
- CVE-2025-29927 (middleware bypass via `x-middleware-subrequest`): fixed in 15.2.3, so 15.3.4 is **not** affected. High confidence.
- The Dec-2025 React Server Components pre-auth RCE (CVE-2025-55182, Next tracking CVE-2025-66478, CVSS 10): affects Next 15.x App Router before 15.3.6 on the 15.3 line, and React RSC 19.0.0 (fixed 19.0.1). 15.3.4 **is** affected. High confidence.
- Follow-ups CVE-2025-55184 (DoS) and CVE-2025-55183 (server-function source exposure), plus a later fix for an incomplete patch (CVE-2025-67779), need a later 15.3.x patch. Medium confidence on the exact version numbers. Advisories after my knowledge horizon may exist, so run `npm audit`.

**Repo hygiene.** These are untracked in the repo root:
- `README-REMINDER-FIX.txt`: stale, says 15 s polling while the code uses 45 s.
- `crm-reminder-debug.txt` and `crm-reminder-debug.zip`: contain an obsolete `lib/n8n.ts` that sent `REMINDER_WEBHOOK_SECRET` as a `?token=` GET query parameter.
- `n8n json/`

A scan of the three workflow JSONs found no hard-coded secrets in node parameters; all secrets are `$env.*` or n8n credentials. `.env.example:36` contains what looks like a real Google Drive folder ID (`<redacted>`), and the CRM code never uses it.

> **Verifier corrections to the summary:** Mostly accurate. Corrections and nuances:
> 1. "A scan of the three workflow JSONs found no hard-coded secrets": I found no hard-coded tokens, API keys or Telegram chat ids, and every chatId is an expression or $env. The exports do contain hard-coded e-mail addresses (.nl domain, values redacted) in these places:
>    - 'Invoice - Email First...': 'Send an Email' (fromEmail, options) and '📎 Prepare Email + WhatsApp' (jsCode, 6 occurrences).
>    - 'Invoice Reminder ... (2)': '🧾 Get Due Pending Invoices' (SQL query), '📧 SMTP: Send Customer Reminder' (fromEmail), '⚙️ Set Stakeholder Email' (jsCode STAKEHOLDER_EMAIL), '📧 Send Stakeholder Preview' (fromEmail) and '🧪 Validate Reminder Customer Email' (jsCode, 2).
>    So the exports are not fully sanitized. This weakens the claim in CRM-SEC-13 that only webhook paths and credential IDs are exposed.
> 2. README: line 23 correctly lists `/api/health`. Only line 57 says `/health`.
> 3. The legacy `/logout` route is not in the middleware PUBLIC list, so it still needs a valid session. It is unused (the Sidebar posts to /api/logout), but it is not an unauthenticated GET endpoint.
> 4. The token fallbacks differ between the two delete callers. `lib/n8n.ts#callDeleteInvoice` uses N8N_WEBHOOK_TOKEN || REMINDER_WEBHOOK_SECRET. `lib/delete-everywhere.ts` requires N8N_WEBHOOK_TOKEN, with no fallback.
> 5. The context doc (line 46) says the crm.moodmee.nl and n8n.moodmee.nl hostnames are historical and were not checked. The same-site premise is therefore unverified.
> 6. Pool lingering: with a 30 s idleTimeout and a 750 ms poll, about 40 (not about 60) idle connections from one action click can be alive at the same time. The client component app/actions.tsx also polls GET /api/actions every 1 s for up to 20 s, which adds more.
> 7. The delete v4 workflow's webhook node uses responseMode=responseNode (typeVersion 2.1), so its Respond nodes work as the summary implies.
> 8. I did not re-run `tsc --noEmit`, because tsconfig has `incremental: true` and running it would write tsconfig.tsbuildinfo inside the repo. The 'passes' claim is unverified by me but plausible.
> Everything else checks out against the source: versions (next 15.3.4, react/react-dom 19.0.0 in package.json, the lockfile and node_modules), the middleware PUBLIC list and matcher, the getSecret chain, cookie options, the Dockerfile, next.config, the health payload, unused auth files, the delete contracts, the 45 s/750 ms polling, no eslint installed, and the .env.example:36 value (33 characters, Drive-ID-like, unused by the CRM code).

### Findings

#### CRM-SEC-01 · CRITICAL · confirmed · effort S
**Next.js 15.3.4 / React 19.0.0 are in the affected range of the Dec-2025 RSC pre-auth RCE (React2Shell); /login is a public App Router page** (security)

- **Evidence:** package.json:14-16 `"next": "15.3.4", ... "react": "19.0.0"`. package-lock.json and node_modules both resolve next 15.3.4 and react 19.0.0. middleware.ts:4 `const PUBLIC = ['/login', '/api/login', '/api/logout', '/api/health'];`. CVE-2025-55182 / CVE-2025-66478 affect Next 15.0.0 through 16.0.6 App Router; the 15.3 line is fixed in 15.3.6, and React RSC 19.0.0 is fixed in 19.0.1. CVE-2025-29927 (middleware bypass) was fixed in 15.2.3, so it does not apply here.
- **Impact:** An unauthenticated attacker can send a crafted Flight/server-action POST (Next-Action header) to a page that middleware lets through, such as /login, and run arbitrary code in the CRM container. That container holds DATABASE_URL, REMINDER_WEBHOOK_SECRET, N8N_WEBHOOK_TOKEN and CRM_AUTH_TOKEN, which gives full access to invoices and accounting data and the ability to trigger customer e-mails, mark invoices paid, or delete records through n8n. The follow-up advisories (CVE-2025-55184 DoS, CVE-2025-55183 source exposure) also allow pre-auth denial of service.
- **Recommendation:** Upgrade immediately to the latest patched Next release on your line: at least 15.3.6 for the RCE, and preferably the newest 15.3.x/15.5.x that also includes the December DoS and source-exposure fixes. Bump react and react-dom to a patched 19.0.x or newer. Run `npm audit` and check the official Next.js and React advisories for the exact minimum versions; my confidence on the follow-up patch numbers is medium. After deploying, rotate every secret the container could read (DB password, REMINDER_WEBHOOK_SECRET, N8N_WEBHOOK_TOKEN, CRM_AUTH_TOKEN/CRM_PASSWORD), because exposure before the patch cannot be ruled out. Add Dependabot or Renovate to catch future advisories.
- **Verifier:** package.json:14-16 and node_modules/next/package.json both give 15.3.4; react and react-dom are 19.0.0. middleware.ts:4 makes /login public, so an App Router POST with a Next-Action header reaches the RSC/action decoder before any auth. Next 15.3.x before 15.3.6 is in the published affected range of CVE-2025-55182/CVE-2025-66478. Next ships its own vendored react-server-dom build, so the Next version is what matters; bumping react alone would not fix it. The follow-up patch numbers (55183/55184/67779) are plausibly 15.3.7/15.3.8, but I could not verify them offline (no npm audit was run). The recommendation to upgrade and rotate secrets is sound.

#### CRM-SEC-02 · HIGH · confirmed · effort S
**Production creates a new pg Pool (and connection) on every query: global caching is disabled when NODE_ENV=production** (reliability)

- **Evidence:** lib/db.ts:25-27 `if (process.env.NODE_ENV !== 'production') { global.__crmPool = pool; }`. getPool() therefore returns a fresh `new Pool({max:5, idleTimeoutMillis:30000})` on every call in production. The same pattern is in lib/tax.ts:42-47 (`global.__crmTaxPool`) and lib/bank.ts:~47 (`getBankPool`). The Dockerfile sets `ENV NODE_ENV=production`.
- **Impact:** Every query() opens a new TCP and auth handshake, and the idle client stays open for 30 s; the pools are never ended. The /api/actions polling loop alone (45 s timeout ÷ 750 ms interval, app/api/actions/route.ts:7-8) can issue about 60 queries per click, which means about 60 connections lingering at once. Each dashboard render adds more, including the information_schema lookup in lib/schema.ts. The Postgres host is shared with n8n (.env.example:2 points at the same Coolify DB), so a few concurrent clicks or page loads can approach max_connections. That would make n8n Postgres nodes (invoice creation, reminders, Mollie status) fail with 'too many clients', and adds latency to every CRM page.
- **Recommendation:** Cache the pool unconditionally: `globalThis.__crmPool ??= new Pool(...)`, or use a module-level singleton, in all three files. Reuse one pool when TAX_DATABASE_URL/BANK_DATABASE_URL equal DATABASE_URL. Set connectionTimeoutMillis, statement_timeout and application_name='plustensions-crm' so the CRM's connections are visible in pg_stat_activity. Cache invoiceOptionalColumns() for the process lifetime instead of querying information_schema on every request.
- **Verifier:** lib/db.ts:9-27 only checks/sets global.__crmPool when NODE_ENV!=='production'. There is no module-level cache, so every query() in production builds a new Pool. lib/tax.ts (~42-47) and lib/bank.ts:47-51 have the identical pattern, and Dockerfile sets NODE_ENV=production. The connection-count figure is inflated: 30 s idle / 0.75 s polling gives about 40 lingering connections per click, not about 60. The client-side GET polling in app/actions.tsx (1 s for 20 s) and the per-request information_schema query in lib/schema.ts add more. The core defect and the risk of exhausting a shared Postgres are real.

#### CRM-SEC-03 · MEDIUM · confirmed · effort S
**Open redirect after login: the `next` check can be bypassed with `/\host` or a tab/newline** (security)

- **Evidence:** app/api/login/route.ts:15 `const safeNext = next.startsWith('/') && !next.startsWith('//') ? next : '/';` app/login/login-form.tsx:28 `window.location.assign(data.next || nextPath || '/');`. app/login/page.tsx:15 passes `params.next` straight from the URL.
- **Impact:** A phishing link like `https://crm…/login?next=/%5Cevil.example` passes the check because the value starts with `/\`, not `//`. Browsers treat `\` as `/` for http(s), so after a genuine login the admin is sent to the attacker's site, which can show a fake 'session expired' page and harvest the shared admin password. `/\t/evil` (tab characters are stripped by the URL parser) also bypasses the check. The unused app/login/actions.ts:32 is weaker still (`next.startsWith('/')` only).
- **Recommendation:** Validate `next` by resolving it: `const u = new URL(next, 'http://x'); if (u.origin !== 'http://x') next = '/'`. Also reject backslashes and control characters, or allow only paths that match `^/[A-Za-z0-9/_\-?=&.%]*$`. Return only `u.pathname + u.search`. While there, keep the query string when middleware builds `next` (middleware.ts:22 drops it today).
- **Verifier:** app/api/login/route.ts:15 only rejects values starting with '//'. The value flows from page.tsx:15 (params.next) to the LoginForm POST, back as safeNext, and then to login-form.tsx:28 window.location.assign(). `/\evil.example` and `/<TAB>/evil.example` become protocol-relative in the browser, so this is a post-login open redirect. middleware.ts:22 sets only the pathname, dropping the query. The unused loginAction:32 is weaker still. All verified.

#### CRM-SEC-04 · MEDIUM · confirmed · effort M
**Session token is a static shared secret: no server-side expiry, no revocation, possible fallback to the plaintext password, Secure flag opt-in** (security)

- **Evidence:** lib/session.ts:7 `return process.env.CRM_AUTH_TOKEN || process.env.CRM_TOKEN || process.env.CRM_PASSWORD || '';`, lib/session.ts:22 `token === expected`, app/api/login/route.ts:33 `response.cookies.set(SESSION_COOKIE, secret, cookieOptions());`, lib/session.ts:15 `secure: process.env.CRM_COOKIE_SECURE === 'true'`.
- **Impact:** (1) Every login gets the identical cookie value, and the 12 h maxAge is enforced only by the browser. A cookie copied from a browser, proxy log, HAR file or backup works indefinitely until someone changes the env var and redeploys. Logout and 'log out everywhere' do nothing server-side. (2) If CRM_AUTH_TOKEN and CRM_TOKEN are unset, the cookie value is CRM_PASSWORD itself, so any cookie leak is a password leak. (3) If CRM_COOKIE_SECURE is missing in Coolify, the never-expiring token travels over plain HTTP. (4) The comparisons are not constant-time. That is low practical risk over the network, but easy to fix.
- **Recommendation:** Issue signed, expiring session tokens: an HMAC (WebCrypto in Edge middleware) or a JWT via `jose`, containing {sub, iat, exp, sessionVersion}. Verify exp in middleware. Add a revocation lever: a SESSION_VERSION env/DB value bumped on logout-all or password change, or a small `crm_sessions` table if you add per-user accounts. Remove the CRM_PASSWORD fallback and refuse to start if CRM_AUTH_TOKEN is shorter than 32 characters. Default `secure: process.env.NODE_ENV === 'production'` unless explicitly disabled. Compare with a constant-time function: crypto.timingSafeEqual in Node routes, or an HMAC compare in Edge.
- **Verifier:** lib/session.ts:7 shows the fallback chain including CRM_PASSWORD, :15 makes secure opt-in, and :22 uses a plain === compare. login/route.ts:33 sets the static secret as the cookie value. No server-side expiry or revocation exists. Accurate.

#### CRM-SEC-05 · MEDIUM · confirmed · effort S
**No brute-force protection or auth logging on /api/login; the username defaults to 'admin'** (security)

- **Evidence:** app/api/login/route.ts:17 `const expectedUsername = process.env.CRM_USERNAME || 'admin';` and line 28 `if (username !== expectedUsername || password !== expectedPassword) { return ... 401 }`. There is no rate limit, delay, lockout or logging anywhere in the route or the middleware.
- **Impact:** The internet-facing login of a CRM that can mark invoices paid, send customer e-mails and delete accounting records can be password-sprayed without limit. With the default username, only the password needs guessing. Failed attempts leave no trace, so an attack goes unnoticed.
- **Recommendation:** Add an in-memory sliding-window limiter keyed by IP (X-Forwarded-For from the Coolify proxy) and by username, for example 5 attempts per 15 min with exponential backoff; a single container makes in-memory acceptable. Log failed and successful logins as structured stdout lines without the password. Require CRM_USERNAME to be set explicitly and the password to have at least 12–16 characters at startup. Optionally put the CRM behind Coolify or Cloudflare access control or an IP allowlist, since it is a single-admin tool. Optionally alert to the admin Telegram chat after N failures.
- **Verifier:** login/route.ts:17 defaults the username to 'admin', and line 28 does a plain compare. No rate limiting, delay or logging exists in the route or the middleware.

#### CRM-SEC-07 · MEDIUM · confirmed · effort S
**One env var (N8N_DELETE_INVOICE_WEBHOOK_URL) serves two incompatible delete contracts; the fallback path does not match the workflow in the repo** (contract-mismatch)

- **Evidence:** lib/n8n.ts:51-54 sends `{invoice_number, confirm}` to `N8N_DELETE_INVOICE_WEBHOOK_URL || ${baseUrl}/webhook/crm-delete-invoice`. lib/delete-everywhere.ts:19-53 sends `body: JSON.stringify({ id, route })` to the same `process.env.N8N_DELETE_INVOICE_WEBHOOK_URL`. Workflow 'CRM Delete Main Invoice v4 - Original Webhook Path', node 'CRM Delete Webhook', has path `invoice-delete-everywhere`. Its node 'Prepare Delete Request' requires `body.invoice_number` and `confirm`, otherwise it returns 400 'invoice_number confirmation is required'. .env.example:14 points the variable at `/webhook/crm-delete-invoice`.
- **Impact:** Whatever URL is configured, one of the two callers sends the wrong payload. If the variable points at the v4 workflow ('Original Webhook Path' suggests v4 replaced the tax/bank delete-everywhere endpoint), every Tax and Bank delete fails with 400 and shows an unhandled server-action error. If it points at crm-delete-invoice, the main-invoice workflow in the repo is never called and the fallback URL does not exist in the export. /api/health reports `hasDeleteInvoiceWebhook: true` either way. Separately, the v4 workflow does not re-check `status != 'paid'`; only the CRM does. Anyone holding N8N_WEBHOOK_TOKEN can therefore hard-delete paid invoices and their Drive PDFs.
- **Recommendation:** Split the variable into N8N_DELETE_MAIN_INVOICE_URL and N8N_DELETE_RECORD_URL (tax/bank), each with an explicit documented payload, and update .env.example and the README. Have health report each one separately. In the v4 workflow, add `AND lower(status) <> 'paid'` to the lookup and delete SQL, and compare tokens in constant time. Confirm in Coolify which URL is actually set before changing anything.
- **Verifier:** Verified. lib/n8n.ts:50-71 sends {invoice_number, confirm} to N8N_DELETE_INVOICE_WEBHOOK_URL with fallback /webhook/crm-delete-invoice. lib/delete-everywhere.ts:19-53 sends {id, route} to the same variable, with no fallback and no REMINDER_WEBHOOK_SECRET token fallback. In the v4 workflow, 'CRM Delete Webhook' has path invoice-delete-everywhere. 'Prepare Delete Request' rejects requests without invoice_number===confirm and returns 400. 'Load Main Invoice' and 'Build Main DB Delete' do not filter on status, so a paid invoice can be deleted by anyone holding the token. The token compare is a plain !==. The server actions (app/tax/invoices/actions.ts:14, app/bank/actions.ts:24, [id]/actions.ts:67) have no try/catch, so a 400 surfaces as a thrown server-action error. Which URL is actually configured is unknown, as the reviewer says.

#### CRM-SEC-08 · MEDIUM · confirmed · effort S
**Dockerfile: npm install instead of npm ci, runs as root, no HEALTHCHECK, no .dockerignore** (security)

- **Evidence:** Dockerfile:4 `RUN npm install`. Dockerfile:9 `COPY . .`. The runner stage (lines 12-23) has no `USER` and no `HEALTHCHECK`, and does not set `HOSTNAME=0.0.0.0`. There is no .dockerignore in the repo root (`ls -a` shows only Dockerfile).
- **Impact:** `npm install` may resolve versions other than those in the lockfile, so builds are not reproducible and a patched lockfile (see CRM-SEC-01) is not guaranteed to be what ships. Running as root makes any RCE (CRM-SEC-01) a root shell inside the container. Without .dockerignore, `COPY . .` puts into the build context whatever is in the checkout or local folder: .git history, and, in local builds, `.env`, the host's Windows node_modules, `n8n json/` (workflow exports), and the debug zip/txt. Without a HEALTHCHECK, Coolify cannot detect a hung process.
- **Recommendation:** Use `RUN npm ci --omit=dev=false` in deps. In the runner, add `RUN chown -R node:node /app`, `USER node`, `ENV HOSTNAME=0.0.0.0`, and `HEALTHCHECK CMD wget -qO- http://127.0.0.1:3000/api/health || exit 1`. Add a .dockerignore excluding `.git .next node_modules .env* *.zip *debug* README-REMINDER-FIX.txt "n8n json"`. Pin the base image to a digest or at least a minor version (node:22.x-alpine).
- **Verifier:** Verified: Dockerfile:4 runs `npm install`, there is no USER, no HEALTHCHECK and no .dockerignore, and the image is node:22-alpine running as root. Impact nuance: Coolify builds from a git checkout, so the gitignored .env and node_modules and the untracked 'n8n json/' and debug files would not be in the build context there; .git would be. The runner stage copies only standalone, public and static. The leakage concern mainly applies to local builds, as the reviewer hedged. `npm ci --omit=dev=false` is an odd flag; plain `npm ci` is correct, since devDependencies are needed for the build. HOSTNAME=0.0.0.0 is the documented Next recommendation.

#### CRM-SEC-14 · MEDIUM · confirmed · effort M
**Shared single admin with no audit trail for destructive or financial actions; raw error text returned to the browser** (feature-gap)

- **Evidence:** lib/n8n.ts:36-37 sends `callback_chat_id: null, callback_from_user_id: null` for CRM-originated actions. There is no audit table or logging in app/api/actions/route.ts, app/api/invoices/[invoiceNumber]/route.ts or the delete server actions. Routes return `error.message` directly, for example app/api/actions/route.ts:282 and lib/n8n.ts:44, which includes up to 300 characters of the n8n response body.
- **Impact:** When an invoice is marked paid, a reminder is sent, or a customer invoice or tax/bank record is hard-deleted (DB row plus Drive PDF), there is no record of who did it, when, or from where. For bookkeeping data this hurts reconciliation and statutory retention (Dutch 7-year rule), and anyone holding the shared password is indistinguishable from the owner. Raw Postgres and n8n error text can expose internal hostnames and SQL to the browser.
- **Recommendation:** Add a `crm_audit_log` table (ts, actor, ip, action, entity, entity_id, before_json, result) and write to it from /api/actions, the delete routes and actions, the save actions, and login success or failure. Pass the actor to n8n in place of the null callback fields. Move to per-user accounts (a users table with a bcrypt or argon2 hash and a role) when a second person needs access. Return generic error messages to the client and log details server-side with a correlation id. Consider soft-delete (deleted_at) instead of hard delete for accounting records.
- **Verifier:** lib/n8n.ts:36-37 sends null callback ids. I found no audit table or logging in the CRM routes or actions, and no audit/log table name in the workflow JSONs. Raw error.message is returned at app/api/actions/route.ts:282 and app/api/invoices/[invoiceNumber]/route.ts:66, including up to 300 characters of the n8n body (lib/n8n.ts:44, 85). This is a feature gap more than a bug; medium is reasonable for accounting data.

#### CRM-SEC-06 · LOW · confirmed · effort S
**Same-site CSRF: route handlers check no Origin, and SameSite=lax does not protect against sibling subdomains such as n8n.moodmee.nl** (security)

- **Evidence:** lib/session.ts:13 `sameSite: 'lax'`. app/api/actions/route.ts:143 `const body = (await request.json())` parses the body regardless of Content-Type. app/api/tax/upload/route.ts:30 `await request.formData()`. No Origin or Sec-Fetch-Site check exists in middleware.ts or the routes. The context doc lists the CRM on crm.moodmee.nl and n8n on n8n.moodmee.nl, which are the same registrable site.
- **Impact:** SameSite=lax cookies are sent on any same-site request, including fetch from another *.moodmee.nl subdomain. A page served from n8n (a Respond-to-Webhook HTML response, an n8n form, or any n8n XSS) or another app on the same domain can send `fetch('https://crm…/api/actions',{method:'POST',mode:'no-cors',credentials:'include',headers:{'Content-Type':'text/plain'},body:'{"action":"paid","invoice_number":"1590"}'})`. That is a simple request with no preflight, and request.json() parses it, so while the admin is logged in the attacker can mark invoices paid or e-mail customers. Junk invoices can likewise be pushed into the tax intake through /api/tax/upload. DELETE needs a preflight and is not exposed this way. Server actions are protected by Next's built-in Origin/Host check.
- **Recommendation:** In middleware, for non-GET/HEAD requests to /api/*, reject the request unless `Origin` (or `Sec-Fetch-Site: same-origin`) matches CRM_PUBLIC_URL. Require `Content-Type: application/json` on /api/actions. Consider SameSite=strict for crm_session, since the CRM is never reached through cross-site links that need the cookie, and the `__Host-` cookie prefix. Optionally add a double-submit CSRF token for the upload route.
- **Verifier:** The code facts are correct. sameSite 'lax' is set (session.ts:13). /api/actions calls request.json() regardless of Content-Type (route.ts:143), and /api/tax/upload accepts multipart, which is a simple request. No Origin or Sec-Fetch-Site check exists anywhere. Server actions do get Next's built-in Origin check, and DELETE needs a preflight. Exploitation, however, needs attacker-controlled script on a same-site sibling (an n8n XSS, or n8n editor access to build an HTML-responding workflow). The context doc (line 46) also says the moodmee.nl hostnames were not verified. I downgraded it to low. The Origin-check hardening is still worth doing because it is cheap.

#### CRM-SEC-09 · LOW · confirmed · effort S
**No security headers (no clickjacking, HSTS or nosniff protection) and X-Powered-By is exposed** (security)

- **Evidence:** next.config.ts:3-5 `const nextConfig: NextConfig = { output: 'standalone', };` has no `headers()` and no `poweredByHeader: false`. No middleware sets response headers.
- **Impact:** The CRM can be framed. Cross-site iframes will not carry the lax cookie, but same-site pages such as an n8n subdomain will, which allows clickjacking of the 'Mark paid' and delete buttons. There is no HSTS, so first visits can be downgraded. Responses advertise the framework (X-Powered-By: Next.js), which helps attackers fingerprint version-specific exploits such as CRM-SEC-01.
- **Recommendation:** Add `poweredByHeader: false` and a `headers()` block for `/:path*` with: `X-Frame-Options: DENY` (or CSP `frame-ancestors 'none'`), `Strict-Transport-Security: max-age=31536000; includeSubDomains`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: same-origin`, and `Permissions-Policy: camera=(), microphone=(), geolocation=()`. Then add a CSP; the Google Fonts origins in app/layout.tsx:13-18 need allowing.
- **Verifier:** next.config.ts sets only output:'standalone'. There is no headers() block and poweredByHeader is not disabled. No middleware adds response headers.

#### CRM-SEC-10 · LOW · confirmed · effort S
**Public /api/health discloses which secrets are configured and does not check dependencies; the README points to a non-existent /health** (reliability)

- **Evidence:** app/api/health/route.ts:7-17 returns `publicOrigin`, `host`, `forwardedHost`, `forwardedProto`, `hasCrmPassword`, `hasReminderSecret`, `hasN8nWebhookToken`, and so on, and it is public per middleware.ts:4. README.md:57 says `Deploy، وبعدها افتح \`/health\` للتأكد`. No DB or n8n probe is made.
- **Impact:** Anyone can learn which integrations are configured, for example whether a reminder secret is missing so that n8n rejects calls. That helps reconnaissance. More importantly, the endpoint returns `ok: true` while Postgres is down or the pool is exhausted (CRM-SEC-02), so it cannot serve as a real liveness or readiness check. `hasN8nWebhookToken` is true even when only REMINDER_WEBHOOK_SECRET is set (secret reuse). Operators following the README hit a login redirect.
- **Recommendation:** Make the public response minimal: `{ok, version/commit}`, plus a `SELECT 1` against each configured pool with a timeout, returning 503 on failure. Move the configuration diagnostics behind auth, for example `/api/health/details` for a logged-in admin. Fix the README path to /api/health.
- **Verifier:** app/api/health/route.ts:5-18 returns the origin, host and forwarded headers plus 8 configuration booleans. It is public (middleware.ts:4) and probes no dependency. hasN8nWebhookToken also counts REMINDER_WEBHOOK_SECRET. README.md:57 says /health, but README.md:23 correctly lists /api/health.

#### CRM-SEC-11 · LOW · confirmed · effort S
**Auth depends entirely on middleware; server actions and route handlers do not re-check the session or validate inputs** (security)

- **Evidence:** app/tax/invoices/[id]/actions.ts:16-40 `saveTaxInvoice(id, formData)` writes any `status` string straight to the DB with no session check. The bank, tax and table delete actions (app/bank/actions.ts, app/tax/invoices/actions.ts) are the same. Route handlers such as app/api/actions/route.ts:138 and app/api/invoices/[invoiceNumber]/route.ts:25 also contain no auth call.
- **Impact:** A single control decides everything. Any future middleware bypass (CVE-2025-29927 was exactly that class, fixed in 15.2.3), a matcher change, or a path added to PUBLIC exposes every destructive operation at once. The status written from the edit form is not restricted to known values, so a typo or crafted POST can create statuses that the reports and filters do not count.
- **Recommendation:** Add `requireSession()` in lib/session.ts, reading `cookies()` and throwing or returning 401. Call it at the top of every server action and every mutating route handler. Validate `status` against an allowlist (for example success, needs_review, failed) in updateTaxInvoice and updateBankInvoice.
- **Verifier:** No route handler or server action calls any auth helper; middleware is the only layer. saveTaxInvoice ([id]/actions.ts:20-40) passes the free-form status straight to updateTaxInvoice (lib/tax.ts UPDATE ... status=$1) without validation. This is defense-in-depth, so low is appropriate.

#### CRM-SEC-12 · LOW · confirmed · effort S
**Dead or legacy auth code with unsafe semantics (lib/auth.ts fails open, loginAction, GET /logout, unused public-url helper)** (maintainability)

- **Evidence:** lib/auth.ts:29-31 `if (!expected) { return; }` fails open when CRM_TOKEN is unset, and lines 35-36 accept `?token=` from the query string. Nothing imports requireCrmToken. app/login/actions.ts:13 `const sessionSecret = process.env.CRM_TOKEN || process.env.CRM_PASSWORD;` uses a different chain from lib/session.ts and is never imported. app/logout/route.ts:24 is a GET logout, the pattern the README says was removed, and is unused (the Sidebar posts to /api/logout). lib/public-url.ts is used only by /api/health.
- **Impact:** If anyone wires these back in (for example to 'protect' a new API), they get an auth check that silently allows everything when CRM_TOKEN is unset, puts secrets in URLs that end up in proxy logs, or sets a cookie that middleware rejects (CRM_TOKEN vs CRM_AUTH_TOKEN), causing a login loop. Three logout and two login implementations make reviews error-prone.
- **Recommendation:** Delete lib/auth.ts, app/login/actions.ts and app/logout/route.ts, keeping /api/logout. Keep one source of truth in lib/session.ts. Either remove public-url.ts or use it consistently for the redirects in middleware and /api/logout if Coolify proxy host issues are seen. Remove the CRM_TOKEN alias once production env is confirmed to use CRM_AUTH_TOKEN.
- **Verifier:** lib/auth.ts:29-31 fails open when CRM_TOKEN is unset, and :35 accepts ?token=. requireCrmToken and loginAction are not imported anywhere (grep). app/login/actions.ts:13 uses a different secret chain. app/logout/route.ts is unused (the Sidebar posts to /api/logout). It is not public: middleware still requires a session for it. lib/public-url is used only by /api/health.

#### CRM-SEC-13 · LOW · partially-correct · effort S
**Untracked debug artifacts and workflow exports in the repo root; stale fix notes and an obsolete pattern that put the secret in the URL** (maintainability)

- **Evidence:** git status shows `?? README-REMINDER-FIX.txt`, `?? crm-reminder-debug.txt`, `?? crm-reminder-debug.zip`, `?? "n8n json/"`. crm-reminder-debug.txt:15 contains the old `url.searchParams.set('token', secret);` (a GET to n8n with REMINDER_WEBHOOK_SECRET in the query string). README-REMINDER-FIX.txt:7 says 'Polls the invoice DB for up to 15 seconds', but app/api/actions/route.ts:7 uses `ACTION_CONFIRM_TIMEOUT_MS = 45000`.
- **Impact:** A careless `git add .` would commit the snapshots and the workflow exports. The exports contain no hard-coded secrets (verified: all are $env.* or credentials), but they do expose webhook paths and credential IDs. Without a .dockerignore, local builds also copy these files into the image. Restoring the debug snapshot would reintroduce a pattern that writes the webhook secret into n8n and proxy access logs. The stale notes mislead future maintainers about the timeouts.
- **Recommendation:** Delete the .txt and .zip snapshots, since git history already has the code. Move the workflow exports into a tracked `n8n/` folder deliberately, after confirming they are sanitized, so the CRM and n8n contracts are versioned together. Add `*.zip`, `*debug*` and scratch notes to .gitignore and .dockerignore. Fold any still-valid notes into README.md.
- **Verifier:** The untracked files, the stale '15 seconds' in README-REMINDER-FIX.txt:7, and crm-reminder-debug.txt:15 `url.searchParams.set('token', secret)` with a GET are all verified. .gitignore also lacks tsconfig.tsbuildinfo. The claim that the exports contain no hard-coded secrets and only expose webhook paths and credential IDs is incomplete. Real-looking .nl e-mail addresses are hard-coded in several nodes: 'Send an Email', '📎 Prepare Email + WhatsApp', '🧾 Get Due Pending Invoices', '📧 SMTP: Send Customer Reminder', '⚙️ Set Stakeholder Email', '📧 Send Stakeholder Preview' and '🧪 Validate Reminder Customer Email' (values redacted). Sanitize them before committing the exports.

#### CRM-SEC-15 · LOW · confirmed · effort M
**Lint script cannot run and there are no tests or CI; typecheck passes** (maintainability)

- **Evidence:** package.json:9 `"lint": "next lint"`, but devDependencies (lines 19-25) contain no eslint or eslint-config-next and there is no ESLint config. There is no test script. README.md:64 claims 'next build ... compile + types + lint' passed. `npx tsc --noEmit -p D:/mood/plustensions-crm-next` exited 0 with no errors.
- **Impact:** Regressions in security-sensitive code (auth, the redirect check, contract payloads) are caught only in production. The recent commits (ba21127, bc42618, ada4501) are three successive fixes to the same action flow, which shows the cost of having no automated checks.
- **Recommendation:** Add eslint and eslint-config-next, a `typecheck` script (`tsc --noEmit`), and a few Vitest unit tests for safeNext validation, session verification and actionCompleted(). Add a GitHub Action or Coolify pre-build step running `npm ci && npm run typecheck && npm run lint && npm test && npm audit --omit=dev --audit-level=high`.
- **Verifier:** package.json:9 has lint='next lint', but eslint and eslint-config-next are absent from devDependencies and node_modules, and there is no ESLint config file. There is no test script and no CI. README.md:64 claims lint passed. I did not re-run tsc, because incremental:true would write tsconfig.tsbuildinfo in the repo.


---

## CRM-ACC: CRM goods/expenses/tax/reports/upload

### How it works

## CRM accounting area (Goods / Expenses / Upload / Reports / Export): how it works

**Data stores and connections.** There are two supplier-side tables. Goods ("Tax") records live in `invoice_records` (30 columns, including `dedupe_key`, `is_duplicate`, `review_reason`, `category`, `document_type` and jsonb `line_items`). Expenses live in `bank_invoice_records` (28 columns, with no `is_duplicate` or `review_reason`). `lib/tax.ts` opens its own `pg` Pool from `TAX_DATABASE_URL`, falling back to `DATABASE_URL`. `lib/bank.ts` opens another from `BANK_DATABASE_URL`, then `TAX_DATABASE_URL`, then `DATABASE_URL`. Table names come from env vars and are checked against an identifier regex. All money columns are `numeric`. `vat_rate` is free text. `currency` defaults to 'EUR'.

**Intake (upload).** `/tax/upload` (client `upload-form.tsx`) posts multipart `invoice` + `route` (`current`|`bank`) + `notes` to `POST /api/tax/upload`. The route checks only that a named File exists and that the route is valid. It then forwards the file server-side to `N8N_UPLOAD_WEBHOOK_URL` with header `X-CRM-Token`, adding `source=crm` and `invoice_type=goods|expense`. Any 2xx from n8n is shown as success. No upload id is returned, and the CRM cannot see the resulting DB row. **None of the three n8n exports in the repo contains the intake workflow.** A search finds zero references to `invoice_records`, `bank_invoice_records` or `invoice-crm-upload`. So OCR/LLM extraction, dedupe (`dedupe_key`), the status values (`success`/`manual_review`/`duplicate`) and the writes to the two tables cannot be verified from the repo.

**Read paths.**
- `/tax` runs four aggregate queries over all goods rows: counts, SUM total/VAT, manual_review, duplicates, this month, top-8 suppliers, last 6 months, and statuses.
- `/tax/invoices` and `/bank` list rows with ILIKE search, status and date filters, `LIMIT 1000` and no pagination.
- `/tax/invoices/[id]` and `/bank/[id]` show `SELECT *`, parsed line items, an edit form and a delete form.
- Reports (`/reports/goods`, `/reports/expenses`) call `getAccountingReport(kind, 'month'|'year', y, m)`. This runs three queries on `invoice_date` in [from, to): full transactions, a per-currency summary, and (for a year) a month × currency breakdown. The page server-renders them and passes the full transaction rows (including iban, notes, line_items) to the client `ReportPdfButton`, which builds a jsPDF report in the browser.
- No report query filters on status or duplicate. There is no quarter period and no VAT-per-rate breakdown.
- The `/tax` KPIs sum across currencies and display everything with one `CURRENCY_SYMBOL` (€).

**Edit paths.** Server actions `saveTaxInvoice` and `saveBankInvoice` update only `status`, `notes`, `review_reason` and `updated_at`. The bank version first queries `information_schema` to see which columns exist. Status is not checked against an allowed list, and amounts, dates, VAT and supplier cannot be corrected. `is_duplicate` is never cleared, so a goods row flagged as duplicate keeps its duplicate badge and stays in the duplicate count even after its status is set back to `success`.

**Delete paths (contract conflict).** The Goods and Expense deletes (list button with `window.confirm`, or detail page with typed `DELETE`) call `deleteInvoiceEverywhere(id, 'current'|'bank')`. This POSTs `{id, route}` with `X-CRM-Token` to `N8N_DELETE_INVOICE_WEBHOOK_URL` and requires `ok:true` in the JSON reply. Customer-invoice delete (`lib/n8n.ts callDeleteInvoice`) posts `{invoice_number, confirm}` to **the same env var**. The new delete v4 workflow (`invoice-delete-everywhere` path) handles only the customer contract:
- Its node "Prepare Delete Request" reads `body.invoice_number` and `body.confirm` and returns 400 when they are missing. It never reads `id` or `route`.
- It looks up and deletes only from `invoices`, plus `invoice_processing_locks` and `invoice_pending_reviews`, after trashing the customer and central-archive Drive files.
- So it can never delete an `invoice_records` or `bank_invoice_records` row.

Git history shows the Goods and Expense deletes used to be a direct SQL `DELETE` and were moved to this webhook. The workflow that once handled `{id, route}` at that path (per the context doc, an older flow that searched the Goods/Expense tables and a Sheet) has been replaced. At most one of the two CRM delete features can work for any one env value.

**Export.** `GET /api/tax/export` dumps every `invoice_records` row: 20 columns including `iban`, `payment_reference` and `notes`, with no LIMIT, no filters and no expenses. Cells are quoted only for `"`, `,` and newline. Nothing protects against formula injection, and there is no BOM or `;` delimiter for Dutch Excel.

**Status transitions (goods).** Values are set by the absent intake workflow: `success` | `manual_review` | `duplicate`, plus `is_duplicate`. The operator can move `status` freely between these three. Deletion is a hard delete through n8n. There is no void or soft-delete state, no audit trail and no period lock.

**Cross-cutting issues.**
- In production the Pool cache is skipped (`if NODE_ENV !== 'production'`), so every query builds a new Pool and connection. The same pattern is in `lib/db.ts`.
- `lib/tax.ts` and `lib/bank.ts`, and the two 682-line detail pages, are near-copies that have already drifted: different `money()` parsing, different `is_duplicate` handling, and column introspection only in bank.
- The customer side cannot feed a BTW return or a profit figure. The main invoice workflow extracts `subtotal_excl_vat` and `vat_amount` (node "🧮 Parse & Validate"), but "🗄️ Upsert Invoice" persists only `total`. Customer invoices may also sit in a different DB (`DATABASE_URL`) from Goods/Expenses (`TAX_/BANK_DATABASE_URL`), so a profit view has to be assembled in the app layer.

**What an accountant would need next:**
- a quarterly BTW view (5b input VAT from goods + expenses, per rate, with duplicates excluded, plus a reverse-charge flag)
- revenue excluding VAT and output VAT from customer invoices
- a profit-and-loss view (revenue minus goods minus expenses, excluding VAT, in EUR)
- one filtered, sanitized export for the accountant covering both purchase tables
- editable extracted fields, soft delete, and locking of periods already filed

> **Verifier corrections to the summary:** The summary is accurate in substance. I checked it against lib/tax.ts, lib/bank.ts, lib/reports.ts, lib/delete-everywhere.ts, lib/n8n.ts, lib/db.ts, the upload and export routes, the actions, middleware, the Dockerfile (NODE_ENV=production) and all three n8n JSONs. Small corrections and caveats:
> (1) The table schemas (30 and 28 columns; Expenses has no is_duplicate/review_reason) come from the context doc's schema attachment, not from anything in the repo. The repo code agrees with them (the bank update introspects for optional columns), but they cannot be verified against a live DB.
> (2) callDeleteInvoice falls back to `${N8N_BASE_URL}/webhook/crm-delete-invoice` when N8N_DELETE_INVOICE_WEBHOOK_URL is unset. deleteInvoiceEverywhere has no fallback and throws. So the "same env var" conflict applies only when the variable is set, which it is in .env.example.
> (3) The main invoice workflow has no webhook at all: its trigger is a Telegram Trigger. Across the three exports the only HTTP webhook paths are `invoice-delete-everywhere` and `invoice-reminder-action`, which confirms the statement in CRM-ACC-12.
> (4) "At most one of the two CRM delete features can work" assumes no unexported receiver handles both payloads. That holds for the v4 receiver in the repo. The receiver at `/crm-delete-invoice` (the .env.example value) is not in the repo, so its behaviour is unknown.
> (5) The delete v4 Drive nodes (googleDrive v3, deleteFile, no deletePermanently option) move files to trash; they do not hard-delete. This matters for CRM-ACC-13.
> (6) Wrong line references, all minor:
> - CRM-ACC-08: the unvalidated status read is at app/tax/invoices/[id]/actions.ts:20-23, not 9-12.
> - CRM-ACC-18: the production host appears on .env.example lines 12, 14, 20, 21 and 31, not 32.
> - CRM-ACC-17: the throw is at lib/delete-everywhere.ts:82-90, not 68-74.
> (7) "Load Main Invoice" has alwaysOutputData=true, so the not-found branch (404) does work. That is not a gap.
> Sensitive data: in its own redaction the reviewer correctly left out the concrete Drive folder id at .env.example:36. Its value is not reproduced here.

### Findings

#### CRM-ACC-01 · HIGH · confirmed · effort M
**Goods/Expense delete sends {id, route} to a webhook URL whose v4 receiver only accepts {invoice_number, confirm} and only deletes from `invoices`** (contract-mismatch)

- **Evidence:** lib/delete-everywhere.ts:19-20,50-53: `process.env.N8N_DELETE_INVOICE_WEBHOOK_URL` ... `body: JSON.stringify({ id, route })`. lib/n8n.ts:51-69 posts `{ invoice_number, confirm }` to the SAME env var. Delete v4 node "Prepare Delete Request": `const invoiceNumber = String(body.invoice_number ?? body.invoiceNumber ?? '')` / `if (!invoiceNumber || confirm !== invoiceNumber) {... statusCode: 400`. Its lookup is `FROM invoices WHERE lower(btrim(invoice_number::text)) = ...` and "Build Main DB Delete" deletes only from invoices, invoice_processing_locks and invoice_pending_reviews. The webhook path is `invoice-delete-everywhere`. Git: commits ce915b6/990fc09 replaced the direct `DELETE FROM ${TAX_TABLE}` / `${BANK_TABLE}` with this webhook call.
- **Impact:** If the env var points at v4 (the path whose name matches deleteInvoiceEverywhere), every Goods/Expense delete returns 400 'invoice_number confirmation is required'. The server action then throws and the operator gets a generic error page, so accounting rows cannot be deleted from the CRM. If the env var points at `/crm-delete-invoice` instead, the customer delete and the accounting delete share one receiver and at least one of them breaks. A future 'fix' that teaches v4 to accept `id` would be dangerous: ids are per-table sequences, so goods id 42 would delete customer invoice id 42.
- **Recommendation:** Split the contracts. Add `N8N_ACCOUNTING_DELETE_WEBHOOK_URL` pointing to a separate path (e.g. `accounting-record-delete`) with payload `{kind:'goods'|'expense', id, confirm: invoice_number or dedupe_key}`. The receiver should whitelist the table by `kind` and also match `dedupe_key`/`invoice_number`, so a stale id cannot delete the wrong row. Alternatively, go back to a direct parameterized DB delete (or a soft delete, see CRM-ACC-09) in the CRM, and use n8n only to trash the Drive file. Add a startup/health check that both URLs are distinct, and a contract test fixture for each payload.
- **Verifier:** Verified. delete-everywhere.ts:50-53 posts {id, route}. n8n.ts callDeleteInvoice posts {invoice_number, confirm} to the same N8N_DELETE_INVOICE_WEBHOOK_URL. In delete v4, 'Prepare Delete Request' checks the token and then requires body.invoice_number with confirm===invoice_number, otherwise it returns 400 'invoice_number confirmation is required'. Its SQL touches only invoices, invoice_processing_locks and invoice_pending_reviews. The webhook path is invoice-delete-everywhere. git show ce915b6/990fc09 confirms that `DELETE FROM ${TAX_TABLE}` and `${BANK_TABLE}` were replaced by deleteInvoiceEverywhere. Medium confidence is appropriate, because the deployed env value and any receiver at /crm-delete-invoice are not in the repo.

#### CRM-ACC-02 · MEDIUM · confirmed · effort S
**Reports and Tax KPIs include duplicate and manual_review records in spend and VAT totals** (bug)

- **Evidence:** lib/reports.ts:330-335 (and 394-399, 462-467): the WHERE clause is only `invoice_date >= $1::date AND invoice_date < $2::date`, with no status or is_duplicate filter. lib/tax.ts:352-356: `COALESCE(SUM(total_amount), 0) AS total_amount, COALESCE(SUM(vat_amount), 0) AS total_vat` over all rows, labelled 'Recoverable VAT' in app/tax/page.tsx:57.
- **Impact:** An invoice uploaded twice (status 'duplicate' / is_duplicate=true), or an unverified manual_review extraction, is counted in the monthly/yearly report, in the PDF sent to the accountant and in the 'Recoverable VAT' KPI. Input VAT (voorbelasting) is overstated, which leads to an over-claim on the BTW return and a later correction or penalty.
- **Recommendation:** Define one 'bookable' predicate in a shared helper, e.g. `status = 'success' AND COALESCE(is_duplicate,false) = false` for goods and `status IS DISTINCT FROM 'duplicate'` for expenses. Apply it to the summary, breakdown and KPIs. Show excluded rows (duplicates, manual review, undated) in a separate 'Not included' section with counts and amounts, and put an 'include unverified' toggle on the report for transparency.
- **Verifier:** The code is as described. reports.ts 330-335, 394-399 and 462-467 filter only on the date range. getTaxStats sums every row, and tax/page.tsx:57 labels the VAT KPI 'Recoverable VAT'. I lowered the severity for three reasons. (a) The intake workflow is absent, so it cannot be shown that duplicate rows are actually inserted (dedupe_key is NOT NULL and may already block exact repeats). (b) The PDF prints each row's status, so the accountant can see duplicate rows, although the summary totals still include them. (c) Excluding manual_review by default is a policy choice: those may be valid invoices still awaiting review, and dropping them could understate input VAT. Recommendation: exclude duplicates by default and show manual_review rows separately, rather than silently excluding them.

#### CRM-ACC-03 · MEDIUM · confirmed · effort M
**No quarterly period and no BTW / VAT-per-rate summary for Dutch quarterly filing** (feature-gap)

- **Evidence:** lib/reports.ts:19-21: `export type ReportPeriod = | 'month' | 'year';`, and getRange (149-202) only builds month/year ranges. The summary returns a single `SUM(vat_amount)` per currency (378-383). vat_rate is a free-text header field, while per-line rates exist only inside the line_items jsonb (`line_vat_rate`, parsed in lib/tax.ts:309-313). Goods and expenses are reported separately and never combined.
- **Impact:** The accountant cannot produce Q1–Q4 numbers for the BTW aangifte from the CRM. The work requires manually merging 6 monthly PDFs from two report types. Mixed 9%/21% invoices and reverse-charge EU purchases (VAT 0, supplier VAT number not NL) cannot be separated, so rubriek 5b/4b figures need manual reconstruction.
- **Recommendation:** Add `'quarter'` to ReportPeriod and getRange (Q1=Jan–Mar ...). Build a 'BTW overview' page/endpoint per quarter that combines goods and expenses (bookable rows only):
- total input VAT (5b)
- net and VAT per rate, via `jsonb_array_elements(line_items)` grouped by normalized rate, falling back to the header vat_rate
- rows with a non-NL EU VAT number and zero VAT, flagged as reverse charge (4b)
- rows with missing or inconsistent VAT, flagged
Offer PDF and CSV export of this view.
- **Verifier:** ReportPeriod is 'month' | 'year' (reports.ts:19-21). getRange only builds month and year ranges. The summary uses a single SUM(vat_amount) per currency. Goods and expenses are reported separately. This is a real business gap, not a defect, so I set it to medium. The reverse-charge rubric (4b) detection from vat_number is a suggestion, not something the data clearly supports.

#### CRM-ACC-04 · MEDIUM · confirmed · effort M
**Customer-invoice VAT/net is extracted but not persisted, so no output VAT, no revenue excl. VAT and no profit view are possible** (feature-gap)

- **Evidence:** Main workflow node "🧮 Parse & Validate" outputs `subtotal_excl_vat: sub, vat_amount: vat, discount_amount: disc`. Node "🗄️ Upsert Invoice" maps only: invoice_number, mollie_*, customer_*, `total`, currency, invoice_date, due_date, status, drive/central ids... (no subtotal_excl_vat / vat_amount). The `invoices` schema has only `total numeric`. No CRM page combines `invoices` with invoice_records or bank_invoice_records.
- **Impact:** The business cannot see profit (revenue minus goods minus expenses) or compute output VAT (rubriek 1a/1b) for the quarterly BTW return from the system. Revenue can only be shown VAT-inclusive, which overstates income by 21% when compared with VAT-exclusive costs.
- **Recommendation:** Add `subtotal_excl_vat`, `vat_amount` and `vat_rate` columns to `invoices`. Map the already-extracted values in "🗄️ Upsert Invoice", and backfill historical rows (re-extract from the Drive PDFs or edit manually). Then add a P&L page per month/quarter: revenue excl. VAT (by invoice_date, optionally 'paid' only) minus bookable goods minus bookable expenses excl. VAT, EUR only, merged in the app layer because the tables may live in different databases (DATABASE_URL vs TAX_/BANK_DATABASE_URL). Link the BTW view (CRM-ACC-03) to the output VAT.
- **Verifier:** Verified in the main workflow. '🧮 Parse & Validate' returns subtotal_excl_vat, vat_amount and discount_amount. The column map of '🗄️ Upsert Invoice' (operation upsert on invoices, matched on invoice_number) contains total but neither subtotal_excl_vat nor vat_amount. The schema in the context doc has only total numeric. No CRM page combines the three tables. Like CRM-ACC-03, this is a feature gap and not a defect, so I set it to medium.

#### CRM-ACC-05 · MEDIUM · confirmed · effort S
**pg Pool is not cached in production: every query creates a new Pool and connection** (performance)

- **Evidence:** lib/tax.ts:41-47: `if (process.env.NODE_ENV !== 'production') { global.__crmTaxPool = pool; }`. Same in lib/bank.ts:46-52 and lib/db.ts:25-27. getTaxPool() returns the cached pool only if `global.__crmTaxPool` is set, so in production each taxQuery/bankQuery call builds `new Pool(...)` that is never ended.
- **Impact:** Each query pays TCP + auth setup. /tax opens 4 connections per view (4 parallel queries), and a report page opens 5. Idle clients linger for 30s, so bursts or refreshes pile up connections toward Postgres max_connections, which is shared with n8n. Pages slow down and may fail with 'too many clients'.
- **Recommendation:** Cache unconditionally: `global.__crmTaxPool ??= new Pool(...)`, or use a module-level singleton. When TAX/BANK URLs equal DATABASE_URL, reuse one shared pool keyed by connection string. Fix lib/db.ts the same way.
- **Verifier:** tax.ts:41-47, bank.ts:46-52 and db.ts:25-27 cache the pool only when NODE_ENV !== 'production', and the Dockerfile sets NODE_ENV=production. Every getTaxPool, getBankPool or getPool call therefore creates a new Pool, whose clients stay idle for 30s. No other code assigns the globals. The query counts are correct: 4 on /tax, and 4-5 on report pages.

#### CRM-ACC-06 · MEDIUM · confirmed · effort S
**CSV export: formula injection, sensitive IBAN/notes, goods-only, unfiltered, Excel-unfriendly** (security)

- **Evidence:** app/api/tax/export/route.ts:4-7: `const s = String(value); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;`, with no handling of leading = + - @. lib/tax.ts:647-668 EXPORT_COLUMNS includes 'iban', 'payment_reference', 'notes'. getTaxExportRows (670-683) has no WHERE/LIMIT and reads only TAX_TABLE. No bank/expense export route exists (app/api has only tax/export), and app/bank/page.tsx has no Export action.
- **Impact:** company_name / invoice_number / notes are LLM-extracted from supplier-controlled PDFs. A value like `=HYPERLINK(...)` or `@SUM(...)` runs as a formula when the accountant opens the CSV. The file carries supplier IBANs to wherever it is emailed. The accountant cannot get expenses, a single quarter, or only bookable rows. Dutch-locale Excel expects ';' and UTF-8 BOM, so the file opens as one column and garbles non-ASCII names.
- **Recommendation:** Neutralize text cells whose first character is one of = + - @ TAB CR by prefixing `'` (text columns only, not numeric amounts). Add a UTF-8 BOM and an optional `;` delimiter. Replace the route with `/api/accounting/export?kind=goods|expenses|all&from&to&quarter&bookable=1` reusing the report filters. Add id, category, document_type, is_duplicate, review_reason and per-rate VAT. Mask IBAN by default (e.g. last 4) unless explicitly requested.
- **Verifier:** export/route.ts:4-7 quotes cells only when they contain a double quote, a comma or a newline (no CR). It does not neutralize a leading = + - @. EXPORT_COLUMNS (tax.ts:647-668) includes iban, payment_reference and notes. getTaxExportRows has no WHERE or LIMIT. app/api/tax has only export and upload, and app/bank/page.tsx has no export link. The route sits behind the auth middleware, so the formula-injection risk applies only to an authenticated operator or accountant who opens the file. Medium is fair.

#### CRM-ACC-07 · MEDIUM · confirmed · effort M
**Amounts across currencies are summed and every row is displayed with the € symbol** (bug)

- **Evidence:** lib/tax.ts:78-80 `export const CURRENCY = process.env.CURRENCY_SYMBOL || '€'`, and money() at 129 always prefixes it, ignoring row.currency (used in app/tax/invoices/page.tsx:249-263 and the detail KPIs). getTaxStats (352-387) has `SUM(total_amount)`, `AVG(total_amount)` and top suppliers `SUM(total_amount)` with no currency grouping. Reports group by `COALESCE(currency,'EUR')` (reports.ts:401-405) without normalizing case or symbols.
- **Impact:** A USD or GBP supplier invoice shows as '€ 1,000.00' in lists and detail, and is added into 'Total spend' and 'Recoverable VAT' at face value. LLM-extracted codes like 'eur' or '€' split into separate summary rows, and NULL is silently treated as EUR.
- **Recommendation:** Change money(value, currency) to use the row currency. Group KPIs and top suppliers by currency, or show EUR only with a 'non-EUR excluded' note. Normalize currency at intake (upper(trim), map '€' to EUR) and add a check constraint. For BTW, store eur_total/eur_vat with the exchange rate on invoice_date for non-EUR documents.
- **Verifier:** tax.ts money() (109-138) and bank.ts money() always prefix CURRENCY_SYMBOL and never read row.currency. getTaxStats and getTaxSuppliers sum total_amount without grouping by currency. Reports group by COALESCE(currency,'EUR') with no normalization. The practical impact depends on how many non-EUR documents exist, which cannot be checked from the repo.

#### CRM-ACC-08 · MEDIUM · confirmed · effort M
**Edit flow cannot correct extracted data, cannot clear is_duplicate, and accepts any status string** (ux)

- **Evidence:** lib/tax.ts:617-628 `SET status = $1, notes = $2, review_reason = $3, updated_at = now()` is the only editable data. app/tax/invoices/[id]/actions.ts:9-12 `String(formData.get('status') || 'success')`, with no allowlist. Badge at app/tax/invoices/[id]/page.tsx:123-127 `invoice.is_duplicate || status === 'duplicate' ? 'badge duplicate'`, and stats count `is_duplicate = true OR status = 'duplicate'` (tax.ts:362-365). Nothing ever sets is_duplicate=false.
- **Impact:** A wrong LLM-extracted invoice_date puts the invoice in the wrong month or quarter. A wrong vat_amount, total or supplier can only be fixed by SQL on the production DB. A false-positive duplicate stays shown and counted as duplicate after the operator marks it success, and it stays excluded once CRM-ACC-02 is fixed. Nothing checks that subtotal + VAT + shipping − discount ≈ total.
- **Recommendation:** Add an 'Edit extracted fields' form (invoice_date, company_name, vat_number, invoice_number, currency, subtotal, shipping, discount, vat_rate, vat_amount, total, category) with server-side validation and an arithmetic consistency warning that auto-sets manual_review. Allowlist statuses. When status leaves 'duplicate', set is_duplicate=false. Keep the original extraction in an `extracted_json` column, and record edited_at/edited_fields for audit.
- **Verifier:** updateTaxInvoice (tax.ts:617-635) updates only status, notes, review_reason and updated_at. saveTaxInvoice reads status without an allowlist; the line reference should be actions.ts:20-23, not 9-12. Nothing in the code clears is_duplicate. The detail badge (page.tsx:123-127) and the stats query (tax.ts:362-365) both use is_duplicate OR status='duplicate'. The bank update likewise has no allowlist.

#### CRM-ACC-09 · MEDIUM · confirmed · effort M
**Hard delete of bookkeeping records with no audit trail, soft-delete or period lock** (data-integrity)

- **Evidence:** app/tax/invoices/[id]/page.tsx:639-644 says 'This permanently removes this invoice from the CRM database'. Delete goes through deleteInvoiceEverywhere (lib/tax.ts:638-645, lib/bank.ts deleteBankInvoice). Earlier versions ran `DELETE FROM ${TAX_TABLE}` directly. No deleted_at/void status exists in either schema, and no table stores who deleted what.
- **Impact:** Supplier invoices already used in a filed BTW quarter can vanish, which silently changes historical reports. Dutch fiscal record-keeping (7-year retention) expects the records to stay. A mis-click on the list's one-click Delete (only a window.confirm) loses the record with no recovery path in the CRM.
- **Recommendation:** Replace delete with soft-void (`status='void'`, voided_at, void_reason). Exclude voided rows from reports and keep them visible in an archive filter. Restrict a permanent purge to an admin-only path. Add a 'locked_through' period setting that blocks edit and void for invoice_date in filed quarters. Log every edit and void into an `accounting_audit_log` table.
- **Verifier:** The detail page says the delete 'permanently removes this invoice from the CRM database'. The list page uses a TableDeleteButton guarded only by window.confirm. Git history shows the earlier direct DELETE FROM. No soft-delete or audit column exists in either schema (per the context doc). Note that, given CRM-ACC-01, accounting deletes may not currently succeed at all, but the design issue stands.

#### CRM-ACC-10 · MEDIUM · confirmed · effort S
**Records with NULL invoice_date are silently excluded from every report but counted in the overview** (data-integrity)

- **Evidence:** lib/reports.ts:330-335 `WHERE invoice_date >= $1::date AND invoice_date < $2::date` (NULL never matches). getAvailableReportYears filters `invoice_date IS NOT NULL` (220). lib/tax.ts getTaxStats (352-389) has no date filter, so undated rows are in 'Total spend' and 'Total VAT'.
- **Impact:** When the LLM fails to parse a date, the invoice and its VAT never appear in any monthly, yearly or future quarterly report or PDF. The overview total and the sum of the reports disagree, and nobody is alerted.
- **Recommendation:** At intake (or by DB constraint/trigger), force status='manual_review' when invoice_date is NULL. On report pages, show an 'Undated records (N, € X)' warning panel with links to fix them, using the edit form from CRM-ACC-08.
- **Verifier:** Report queries use invoice_date >= $1 AND < $2, so NULL dates never match. getAvailableReportYears filters out NULL dates. getTaxStats has no date filter, so the overview totals and the report totals can diverge. The overview's monthly panel also excludes NULL dates. I could not check whether intake already forces manual_review when the date is missing, because the intake workflow is absent.

#### CRM-ACC-11 · MEDIUM · confirmed · effort M
**Upload route has no size/type validation, no timeout and no processing tracking; it reports success on any 2xx** (reliability)

- **Evidence:** app/api/tax/upload/route.ts:28-61 only checks `file instanceof File && file.name`. The `accept=".pdf,image/png,image/jpeg"` is client-only (upload-form.tsx:362). Lines 124-139 `await fetch(webhook, { method: 'POST', body: forward, headers: { 'X-CRM-Token': process.env.N8N_WEBHOOK_TOKEN || '' } })` have no AbortSignal and send an empty token if it is unset. 141-171 return `ok: true` for any 2xx with no id. On error, up to 300 chars of the n8n response body are echoed to the browser (148-151).
- **Impact:** Large or arbitrary files (zip, html, exe) are buffered in memory (route handlers have no body cap) and pushed into the LLM/Drive pipeline. If the n8n webhook responds only after processing, the request can hang until a proxy timeout, and the user retries, creating duplicate processing. The operator cannot see whether the document was actually stored, flagged or rejected.
- **Recommendation:** Reject when Content-Length or file.size exceeds ~15 MB. Allowlist by magic bytes (%PDF, PNG, JPEG) as well as MIME. Use `AbortSignal.timeout(20000)`. Return 500 when N8N_WEBHOOK_TOKEN is missing. Generate an `upload_id` (crypto.randomUUID) in the CRM, forward it, have the intake workflow store it (e.g. in source_file_id or a new column) and respond 202 immediately. Add a 'Recent uploads' panel that polls for the resulting row and status. Allow multi-file upload.
- **Verifier:** upload/route.ts:43-61 checks only that the file is a File and has a name. The accept attribute exists only on the client (upload-form.tsx:362). The fetch at lines 124-139 has no timeout or AbortSignal and falls back to an empty X-CRM-Token. The route returns ok:true without any id, and it echoes 300 characters of the n8n response body back to the client. Whether the n8n webhook waits for processing to finish before responding (the hang and retry scenario) cannot be verified, because the intake workflow is absent. Medium confidence is appropriate.

#### CRM-ACC-12 · MEDIUM · confirmed · effort S
**Intake workflow and the {id, route} delete receiver are not in the repo; n8n exports are untracked** (maintainability)

- **Evidence:** Searching all three JSONs in `n8n json/` finds 0 occurrences of 'invoice_records', 'bank_invoice_records' or 'invoice-crm-upload'. The only webhook paths are `invoice-delete-everywhere` and `invoice-reminder-action`. gitStatus shows `?? "n8n json/"` (untracked). .env.example:14 points the delete URL at `/webhook/crm-delete-invoice`, which no exported workflow defines.
- **Impact:** Token verification on the upload webhook, dedupe_key logic, status assignment, the route-to-table mapping and the current receiver of the accounting delete cannot be reviewed or reproduced. Contract drift like CRM-ACC-01 goes unnoticed until production fails.
- **Recommendation:** Export and commit sanitized JSONs (credentials referenced by name only) for the upload/intake workflow(s) and any still-active accounting delete workflow. Add a CONTRACTS.md listing each CRM env URL → webhook path → payload → response, and keep `.env.example` in sync (add BANK_DATABASE_URL and BANK_INVOICE_TABLE, which are missing).
- **Verifier:** grep finds 0 occurrences of invoice_records, bank_invoice_records or invoice-crm-upload across the three JSONs. The only webhook paths are invoice-delete-everywhere and invoice-reminder-action; the main workflow has only a Telegram trigger. gitStatus shows 'n8n json/' as untracked, and git ls-files shows that only .env.example is tracked. .env.example:14 uses crm-delete-invoice, which no exported workflow defines. BANK_DATABASE_URL and BANK_INVOICE_TABLE are missing from .env.example.

#### CRM-ACC-13 · LOW · partially-correct · effort S
**Delete v4 can get permanently stuck after a partial failure (non-idempotent Drive step, unguarded DB step)** (reliability)

- **Evidence:** Node "Delete Customer Drive File" has continueOnFail=true, and "Check Customer Drive Delete" turns any error into `statusCode: 502, error: 'Customer Drive delete failed'`. The same applies to the central archive. Drive ids are not cleared in the DB after a successful Drive delete. Node "Delete Main DB Record" has no continueOnFail or error branch before "Respond Delete Result".
- **Impact:** Example: the customer Drive file is trashed, then the central archive delete fails and the workflow returns 502. On retry, the customer file id now errors (not found or already trashed), so every retry returns 502 forever, while the DB row still points at the deleted files. A DB failure after both Drive deletes leaves no webhook response (generic n8n 500) and orphaned rows.
- **Recommendation:** Make each step idempotent. Treat Drive 404/'already trashed' as success, and NULL out drive_file_id/central_drive_file_id in the DB right after each successful Drive delete (or first mark the row `deleting`). Add an error branch on the DB delete that responds with a structured `{ok:false, stage:'db'}`. Have the CRM show which stage failed.
- **Verifier:** The structural facts are correct. The Drive delete nodes have continueOnFail=true; the Check nodes turn any error into a 502; the Drive ids are not cleared after deletion; 'Delete Main DB Record' has no error branch, so a DB failure produces n8n's generic error instead of the JSON contract. However, the headline scenario 'every retry returns 502 forever' is doubtful. Both deleteFile nodes (googleDrive v3) have no deletePermanently option, so they trash the file. Trashing a file that is already in the trash normally succeeds, so a retry would pass the customer-file step and continue. A permanent 'stuck' state needs the file to be purged from trash or removed outside n8n first. That is an edge case, so low severity.

#### CRM-ACC-14 · LOW · confirmed · effort M
**Goods and Expense code paths are near-duplicates that have already drifted** (maintainability)

- **Evidence:** lib/tax.ts (683 lines) and lib/bank.ts (611 lines) duplicate the pool, fmtDate, money, parseLineItems and the list/detail queries. app/tax/invoices/[id]/page.tsx and app/bank/[id]/page.tsx are both 682 lines and differ in ~20 lines. Drift examples: bank money() strips non-numeric chars `String(value).replace(/[^0-9.-]/g,'')` but tax does not. Tax badge uses is_duplicate and bank does not. Only bank's updateBankInvoice runs an `information_schema.columns` lookup, and it does so on every save. Tax's getTaxStats/Suppliers/Months have no expense equivalents, so there is no expenses overview.
- **Impact:** Every fix (e.g. CRM-ACC-02/05/07) must be applied twice and will diverge again. Expenses lack features goods have (overview, export, upload link from the list).
- **Recommendation:** Create `lib/accounting.ts` driven by a per-kind config `{table, pool, hasIsDuplicate, hasReviewReason, routes}`, with shared list/detail/report components that take `kind`. Remove the per-save column introspection: read the column set once at startup, or align the schemas by adding review_reason and is_duplicate to bank_invoice_records.
- **Verifier:** lib/tax.ts has 683 lines and lib/bank.ts has 611; the two detail pages are both 682 lines and differ in about 24 lines each. The drift is real. bank's money() strips non-numeric characters and tax's does not. Only the tax badge uses is_duplicate. Only bank runs the information_schema lookup, and it does so on every save. bank.ts exports no stats, suppliers, months or export functions.

#### CRM-ACC-15 · LOW · confirmed · effort S
**Report page over-fetches and serializes sensitive and unbounded data to the client; queries run sequentially** (performance)

- **Evidence:** lib/reports.ts:281-326 selects iban, payment_reference, line_items and notes for all transactions in the period, with no LIMIT. AccountingReportPage.tsx passes the full `transactions` into the client component `ReportPdfButton` (actions prop, ~lines 326-347), which uses only date/company/number/VAT#/currency/amounts/status/url. getLatestReportDate, getAvailableReportYears and the three report queries are awaited one after another (AccountingReportPage.tsx:173-258; reports.ts:277-479).
- **Impact:** Yearly reports embed every row twice (rendered table plus RSC props), including IBANs and line_items JSON, in the HTML payload. Pages get slower as data grows, and sensitive fields reach the browser unnecessarily.
- **Recommendation:** Select only displayed columns. Pass a trimmed DTO to the PDF button, or generate the PDF/CSV server-side via a route using the same query. Run independent queries with Promise.all.
- **Verifier:** The transactions query (reports.ts:281-326) selects iban, payment_reference, line_items and notes with no LIMIT. AccountingReportPage passes the full transactions array to the client component ReportPdfButton (around lines 328-339), which only uses date, company, number, VAT number, currency, amounts, status and Drive URL (ReportPdfButton.tsx:304-314). The awaits at lines 174, 179 and 253 run one after another, and getAccountingReport runs its queries sequentially. Access is limited to the authenticated user, so low severity is fair.

#### CRM-ACC-16 · LOW · confirmed · effort S
**Lists are hard-capped at 1000 rows with no pagination** (ux)

- **Evidence:** lib/tax.ts:585-589 and lib/bank.ts getBankInvoices: `ORDER BY invoice_date DESC NULLS LAST, created_at DESC LIMIT 1000`. The page only prints '(capped at 1000)' (app/tax/invoices/page.tsx:323-327). Invalid `from`/`to` query strings go straight to Postgres and surface the raw DB error in the panel.
- **Impact:** Once a table passes 1000 rows, older invoices are only reachable through search or filters, and the operator cannot page through or count matches.
- **Recommendation:** Use keyset pagination (invoice_date, id) with a COUNT(*) for the active filters. Validate the date params (YYYY-MM-DD) before querying. Add period quick-filters (this quarter, last quarter).
- **Verifier:** Both list queries have LIMIT 1000, and both pages only show the '(capped at 1000)' label. from and to are passed straight into the query as parameters, so a malformed date produces a Postgres error. The page's catch block renders e.message in the error panel.

#### CRM-ACC-17 · LOW · confirmed · effort S
**Server-action failures show a generic error page; delete buttons have no pending state** (ux)

- **Evidence:** app/tax/invoices/actions.ts:9-14 and app/bank/actions.ts throw on failure (e.g. the n8n delete error from lib/delete-everywhere.ts:68-74). app/components/TableDeleteButton.tsx is a plain `<form action>` with `window.confirm` and no useFormStatus or disabled state.
- **Impact:** When n8n rejects a delete (as in CRM-ACC-01), the operator sees a generic error screen instead of the reason, and double-clicks can send duplicate delete requests.
- **Recommendation:** Return `{ok, error}` from the actions and render it with useActionState. Disable the button while pending, and show which stage failed (DB, Drive, sheet).
- **Verifier:** The actions throw: deleteInvoiceEverywhere throws at delete-everywhere.ts:82-90 (the reviewer cited 68-74). app/error.tsx shows a generic 'Something went wrong', and in production server-action error messages are hidden behind a digest. TableDeleteButton is a plain form with window.confirm and no pending or disabled state.

#### CRM-ACC-18 · LOW · confirmed · effort S
**.env.example contains a concrete Google Drive folder id and the production n8n host** (security)

- **Evidence:** .env.example:36 `CENTRAL_INVOICE_FOLDER_ID=<redacted>`, which is a real-looking Drive folder id. Lines 11-16 and 32 contain the concrete production n8n hostname in the webhook URLs. The file is tracked in git.
- **Impact:** This is not a credential, but it discloses the archive folder identifier and endpoint layout to anyone with repo access, and invites copy-pasting production values into dev setups.
- **Recommendation:** Replace with placeholders (`CENTRAL_INVOICE_FOLDER_ID=your-drive-folder-id`, `https://n8n.example.com/...`), and document BANK_DATABASE_URL and BANK_INVOICE_TABLE, which are currently missing.
- **Verifier:** The tracked .env.example contains a concrete Drive folder id at line 36 for CENTRAL_INVOICE_FOLDER_ID (value <redacted>). The production n8n hostname appears on lines 12, 14, 20, 21 and 31; the reviewer said 32, but it is 31. Neither is a credential, so low severity is appropriate.


---

## WF-MAIN: n8n main invoice workflow (102 nodes)

### How it works

## How the main invoice workflow works

**Source:** `D:/mood/plustensions-crm-next/n8n json/Invoice - Email First + Paid Upfront + v40 Reviewed Organized.json` (102 nodes, active, executionOrder v1, binaryMode separate, no errorWorkflow, `availableInMCP: true`). I dumped every node's parameters, code and SQL, plus the full connection map.

**Entry and gating.** `📥 Telegram Trigger` (message + callback_query) → `🛡️ Check Telegram Sender`. A sender is allowed if the chat id **or** the user id appears in ALLOWED_TELEGRAM_USER_IDS, ALLOWED_TELEGRAM_CHAT_IDS or ADMIN_CHAT_ID. It fails closed when nothing is configured. Unauthorized senders get `🚫 Telegram: Unauthorized Sender`. Allowed updates then run `🧱 Ensure Invoice Schema + Locks` on every update. That step does ALTER TABLE invoices ADD COLUMN IF NOT EXISTS ×16, creates `invoice_processing_locks` and `invoice_pending_reviews`, and deletes expired locks and reviews. Routing is then `🔀 Is Reminder Callback?` → `🔀 Is Approval Callback?` → `🔍 Has File?`.

**Reminder bridge.** Callback data `invoice_reminder|action|invoice|token` is parsed (only resend/snooze/paid are accepted), the callback is answered, and the action is POSTed to `$env.WEBHOOK_URL/webhook/invoice-reminder-action` with an `X-Reminder-Secret` header (secret must be at least 16 chars). The node has retry 3× and continueOnFail. Telegram only gets a message if the webhook could not be reached. This bridge exists because one bot can only have one webhook. The reminder webhook responds on receipt.

**Upload path (no DB lock, no money movement).** Has File → `💾 Get File Info` (document or largest photo; caption email regex) → `✅ Supported Invoice File?` (PDF/JPEG/PNG/GIF/WEBP, else `📤 Unsupported Invoice File`) → Telegram getFile/download (bot token from `$env`, put in the URL) → `🧱 Build LLM Request` (checks the PDF magic bytes; deterministic Dutch-invoice prompt; model `anthropic/claude-sonnet-4.6`, temperature 0, max_tokens 1500; PDF goes through the OpenRouter file-parser plugin) → `🌐 OpenRouter Extract` (no retry or error branch) → `🧮 Parse & Validate`. That node strips fences, falls back to a regex JSON match, parses European numbers, uses sub+vat as the total only when the total is missing/≤0/equal to the discount, does lightweight date normalisation, and picks the email in this order: LLM customer_email, then the first visible non-supplier email, then the caption email. It also normalises phones. Next comes `💾 Store Pending Review`: review_id = invoice# prefix + time/random nonce, stored in workflow staticData. `🧱 Build Save Pending Review SQL`/`🗄️ Save Pending Review` writes **invoice_pending_reviews** (review_id, payload jsonb, saved_at, expires_at = now()+7d). `🧾 Build Review Message` sends an HTML review with three buttons (approve / paid / reject) to the submitter chat and to ADMIN_CHAT_ID.

**Approval path.** `🧾 Parse Approval Callback` looks first in staticData (7-day TTL), then `🗄️ Load Pending Review` reads the DB → `🔁 Merge Pending Review Source` → `📣 Telegram: Answer Callback` → `🔎 Pending Invoice Found?` → `🔀 Human Approved?`.
- **Reject:** delete the static and DB review, notify. Nothing else is written.
- **Approve/paid:** `♻️ Use Approved Invoice` deletes the static entry, and in parallel `🧹 Delete Pending Review` runs. By canvas order that delete runs first. Then `🧾 Build Existing Invoice Check` runs one CTE that deletes expired locks, reads invoices by invoice_number, and INSERTs into **invoice_processing_locks** (15 minutes) unless a row with a drive file already exists.
  - If the invoice exists with a PDF, or a lock is held, the duplicate message is sent.
  - Otherwise the file is re-downloaded from Telegram → customer folder (Drive search `name contains '<code> -'` under a hard-coded parent; created if missing) → `☁️ Drive: Upload` (named `<inv> - <name> - dd/mm/yy.pdf`) → copy to the central archive → `📎 Add Drive Info` → `✅ Valid Total?`.
  - total ≤ 0: `⚠️ Manual Review`, the file is moved to DRIVE_FOLDER_MANUAL_ID, and the lock is released.
  - `💰 Paid Upfront?` true: `🗃️ Prepare Paid Record` (status paid, paid_at = sent_at = now, no Mollie link).
  - `💰 Paid Upfront?` false: `💳 Mollie: Payment Link` (90 days, reusable false, webhookUrl `/webhook/mollie-payment-status`) → `🗃️ Prepare Record` (status pending) → `✅ Mollie Link OK?`.
  - Both then go `🧪 Ensure Drive File ID` → Drive re-download → `📎 Prepare Email + WhatsApp` (Dutch paid or pending HTML template) → `📧 Has Email?` → `Send an Email` (SMTP, continueOnFail) → `✅ Email Sent OK?` → **`🗄️ Upsert Invoice`** (continueOnFail) → `✅ DB Upsert OK?` → success Telegram plus `🔓 Release Processing Lock`.
  - Every handled failure branch (Drive, archive, Mollie, no email, email, DB) sends Telegram messages and then releases the lock.

**Tables and columns written:**
- **public.invoices**: upsert matched on invoice_number. Columns set: invoice_number, mollie_payment_id (the payment-link id), mollie_checkout, customer_name, customer_code, customer_email, customer_phone, total, currency, invoice_date, due_date, status ('pending'/'paid'), paid_at, sent_at, reminder_count=0, payment_link_created_at, payment_link_expires_at, drive_file_id/url, drive_file_name, customer_folder_id, central_drive_file_id/url, central_archive_folder_id, telegram_submitter_chat_id, telegram_admin_chat_id, telegram_approved_by_user_id.
  - Not written: updated_at and next_admin_reminder_at. customer_address is extracted but not written (it is not a column).
  - DDL on invoices on every run.
- **invoice_processing_locks**: insert, expiry delete, release delete.
- **invoice_pending_reviews**: upsert, select, delete, expiry delete.
- **n8n staticData.pendingInvoices**: a full PII copy of each pending review.

**Status transitions:**
- pending review → rejected (nothing persisted)
- pending review → approved → invoices.status = 'pending' with sent_at = time the email succeeded
- pending review → paid → invoices.status = 'paid' with paid_at = sent_at = approval time

**Design rule:** email first, then DB. If the email fails or there is no valid email, nothing is written to invoices, even though Drive files and the Mollie link already exist.

**Hard-coded config (values redacted):**
- Central archive folder id fallback: 6 nodes (Add Drive Info, Prepare Record, Prepare Paid Record, Finalize Customer Folder, Build Central Archive Copy Request, Drive: Copy to Central Archive).
- Customer-folder parent id: Prepare Customer Folder, ➕ Drive: Create Customer Folder.
- n8n host fallback: Mollie: Payment Link, Forward Reminder Action.
- Evolution host and instance name: the WhatsApp nodes.
- Sender address: Send an Email.
- Company IBAN and mobile number: the email templates in Prepare Email + WhatsApp.

No plaintext API keys, tokens or chat ids were found; all secrets come from `$env`.

> **Verifier corrections to the summary:** The summary is mostly accurate. I checked it against every node's parameters, the connection map and the settings: 102 nodes, active=true, executionOrder v1, binaryMode separate, availableInMCP true, no errorWorkflow, empty pinData. I found no plaintext bot tokens or API keys. Corrections:
> (1) Approval routing skips a node. The real chain is `📣 Telegram: Answer Callback -> 🔁 Restore Callback Data -> 🔎 Pending Invoice Found?`. `🗄️ Load Pending Review` always runs; `🔁 Merge Pending Review Source` only prefers the staticData copy over the DB copy.
> (2) The Mollie webhookUrl is `$env.MOLLIE_WEBHOOK_URL || base + '/webhook/mollie-payment-status'`, so an env override exists.
> (3) Prepare Record and Prepare Paid Record also delete the staticData pending entry, a third and redundant delete.
> (4) The paid path upserts mollie_payment_id, mollie_checkout and payment_link_* as NULL. On a repair_missing_pdf match it would therefore wipe an existing payment link (adds to WF-MAIN-02).
> (5) The recipient-list builder (`[...new Set([chatId, callback_chat_id, ...])]`) appears in about 9 nodes, not 7: Review Message, No Email, Success, Rejected, Duplicate, Drive failure, Email failure, Mollie failure, DB failure.
> (6) The repo has no migrations or CREATE TABLE for invoices. lib/schema.ts only probes information_schema for optional columns. So the UNIQUE(invoice_number) question and whether sent_at got its DEFAULT now() from this workflow's DDL cannot be verified. The claim that the CRM uses sent_at as the primary invoice date is confirmed: lib/schema.ts invoiceDateExpression builds COALESCE(sent_at, invoice_date, created_at).
> (7) The reminder webhook node has no responseMode, so it defaults to responding on receipt. That part of the summary is correct.
> (8) `🔓 Release Processing Lock` falls back from $json.invoice_number to $('🧪 Ensure Drive File ID') and then $('🧾 Build Existing Invoice Check'). This is why release still works after the Manual Review Telegram node, whose output is the Telegram API response.
> (9) The delete v4 workflow matches invoices with lower(btrim(invoice_number)). The main workflow matches exactly, which is inconsistent (relevant to WF-MAIN-13).

### Findings

#### WF-MAIN-01 · HIGH · confirmed · effort M
**Email is sent before the DB upsert; DB failure leaves a customer-facing invoice with no CRM row, no retry and an unmappable Mollie link** (data-integrity)

- **Evidence:** Connections: `✅ Email Sent OK? [true] -> 🗄️ Upsert Invoice` (continueOnFail, no retry). On failure, `📣 Build DB Failure Telegram` only says: '🚨 CRITICAL: Email sent but DB/CRM save failed'. The pending review was already deleted earlier by `🧹 Delete Pending Review`.
- **Impact:** A transient Postgres error, or a bad value from the LLM (for example a malformed invoice_date/due_date from `toISO`, or a numeric/text mismatch), fails the upsert after the customer already has the email and a working Mollie link. Nothing is stored anywhere: no invoices row, no pending review, and the lock is released. The CRM never shows the invoice, reminders never fire, and a Mollie payment on that link has no row to match (mollie_payment_id was never stored). A re-upload re-uploads to Drive and sends a second email with a second payment link.
- **Recommendation:** Use an outbox/state machine. Insert the invoices row (or an `invoice_jobs` row) BEFORE external side effects with status 'sending' and all Drive/Mollie ids. Send the email, then UPDATE status='pending'/'paid' and sent_at. Enable retryOnFail on the DB nodes. Validate dates and numbers in code before any side effect. If the final update fails, keep the job row so a scheduled job or a CRM button can reconcile it. The CRM list should exclude or flag 'sending' rows.
- **Verifier:** Verified. `✅ Email Sent OK? [true] -> 🗄️ Upsert Invoice`. The Upsert node has continueOnFail and no retryOnFail. `📣 Build DB Failure Telegram` says 'CRITICAL: Email sent but DB/CRM save failed'. The pending review was already deleted (`♻️ Use Approved Invoice` fans out to `🧹 Delete Pending Review`), and the lock is released. The only duplicate guard is the invoices row (`real_duplicate` CTE), so a re-upload re-runs Drive, Mollie and email. The upsert uses attemptToConvertTypes=false, and toISO can emit odd strings such as '26-07-28', so a DB failure from LLM data is plausible. I found no other guard.

#### WF-MAIN-04 · HIGH · confirmed · effort M
**Approve deletes the pending review before processing, and thrown errors are silent: failed approvals cannot be retried and the operator is never told** (reliability)

- **Evidence:** `♻️ Use Approved Invoice -> 🧾 Build Existing Invoice Check | 🧹 Delete Pending Review`. Delete sits at y=-432, above the check at y=240, so it runs first under v1 order. The workflow settings have no `errorWorkflow`. Nodes without continueOnFail include `📡 Get Approved File Path`, `🔎 Drive: Find Customer Folder`, `➕ Drive: Create Customer Folder` and `☁️ Drive: Download Invoice Attachment`. Several Code nodes throw, e.g. `throw new Error('Missing invoice_number before duplicate check.')`.
- **Impact:** After the toast '✅ Approved. Processing invoice...', any Telegram/Drive API error, Drive download failure, missing invoice_number or Code throw ends the execution without a message. The pending review is gone (static and DB), so pressing Approve again gives 'Pending invoice not found'. The operator must re-upload, which means a new LLM call, and Drive files may already be orphaned. The upload path is just as silent: OpenRouter 429/5xx/timeouts, Telegram getFile failures for files over 20 MB, the invalid-PDF throw and JSON-parse failures all produce no message to the uploader.
- **Recommendation:** Only delete the pending review (or mark it consumed with status, approved_by and approved_at) after the final success or failure branch. Keep it re-approvable on technical failures. Add an Error Trigger workflow that notifies ADMIN_CHAT_ID and the submitter with the execution id and invoice number and releases the lock. Set retryOnFail on the OpenRouter and Telegram file nodes and add an error branch that tells the uploader.
- **Verifier:** Verified. `♻️ Use Approved Invoice` deletes the staticData entry and fans out to `🧹 Delete Pending Review` (y=-432) and `🧾 Build Existing Invoice Check` (y=240). Under v1 order the delete runs first, and it runs regardless of outcome. Settings have no errorWorkflow. `📡 Get Approved File Path`, `⬇️ Download Approved File`, `🔎 Drive: Find Customer Folder`, `➕ Drive: Create Customer Folder`, `☁️ Drive: Download Invoice Attachment` and `🌐 OpenRouter Extract` have no continueOnFail and no retry. Code nodes throw, e.g. 'Missing invoice_number before duplicate check.' After deletion, a re-press loads nothing and gives 'Pending invoice not found'.

#### WF-MAIN-02 · MEDIUM · confirmed · effort S
**'Repair missing PDF' path overwrites an existing invoice's status/paid_at/reminder_count and re-bills the customer** (data-integrity)

- **Evidence:** `🧪 Merge Existing Check With Invoice`: `repair_missing_pdf: exists && !hasExistingPdf && lockAcquired` (existing_status is fetched but never checked). `🗃️ Prepare Record` then sets `status: 'pending', paid_at: null, ... reminder_count: 0`, and `🗄️ Upsert Invoice` overwrites these on match.
- **Impact:** Any invoices row without drive_file_id/url (legacy, backlog or manually created rows) is treated as 'not a duplicate'. If that invoice is already 'paid', re-uploading its PDF sets it back to pending, clears paid_at, resets reminder_count, creates a new Mollie link and emails the customer a payment request for a paid invoice. Reminders then chase it.
- **Recommendation:** In repair mode, only update the Drive columns (drive_file_id/url, central_*, drive_file_name, customer_folder_id) and skip Mollie and email unless the operator explicitly asks. Block or warn when existing_status is 'paid' or anything other than 'pending'. Use a targeted UPDATE instead of the full upsert. Show the existing status in the review message before approval.
- **Verifier:** The code facts are correct. `🧪 Merge Existing Check With Invoice` sets `repair_missing_pdf: exists && !hasExistingPdf && lockAcquired`, and existing_status is never checked. Prepare Record and Prepare Paid Record then set status, paid_at=null (pending path) and reminder_count=0. The paid path also nulls the mollie_* columns, and the full upsert overwrites them. I lowered severity because the trigger is rare. The CRM never inserts invoices. This workflow always writes drive_file_id (`🧪 Ensure Drive File ID` throws if it is missing). Delete v4 hard-deletes rows. So only legacy or manually created rows without drive_file_id/url can hit this path.

#### WF-MAIN-03 · MEDIUM · confirmed · effort S
**Supplier-email filter discards every customer email containing 'tensions' (e.g. hair *extensions* salons)** (bug)

- **Evidence:** `🧮 Parse & Validate`: `return s.includes('plustension') || s.includes('plus-tension') || s.includes('tensions') || s.includes('+tensions');`
- **Impact:** `'extensions'.includes('tensions')` is true, so customers whose address contains 'extensions' (very plausible for a hair-extension supplier's salon customers) are rejected as the primary email AND filtered out of all_visible_emails. The invoice then has no email and stops at 'no valid email' after Drive and Mollie side effects. Or a wrong email (an accountant or another visible address) is chosen and the invoice and payment link go to the wrong recipient.
- **Recommendation:** Match supplier addresses exactly, using a configured list of supplier domains/addresses (e.g. the plustensions.nl domain plus the other company domains) compared against the domain part. Never use a substring match. Add unit tests with 'info@hairextensions…' style addresses.
- **Verifier:** Verified in `🧮 Parse & Validate`: `looksSupplierEmail` uses `s.includes('tensions')`, so any address containing 'extensions' is filtered out of both customer_email and all_visible_emails. I lowered severity for three reasons. The review message shows the chosen email, or '—' with an explicit warning, before approval. The caption email is still used when the LLM emails are filtered. A wrong-recipient outcome needs another non-supplier email on the invoice, which is unlikely. The main harm is operator friction, plus wasted Drive and Mollie side effects if the operator approves anyway.

#### WF-MAIN-05 · MEDIUM · confirmed · effort S
**Processing lock is not released on thrown errors or when a Telegram notification fails first** (reliability)

- **Evidence:** Every failure fan-out puts the Telegram node above `🔓 Release Processing Lock` (Release at y=1056; e.g. `❌ Telegram: Mollie Failed` y=912, `📨 Telegram: No Valid Email` y=752). The Telegram nodes have no continueOnFail. Code-node throws (`🔁 Restore Approved Invoice File`, `📂 Use Created Customer Folder`, `📂 Finalize Customer Folder`, `🧪 Ensure Drive File ID`, `📎 Prepare Email + WhatsApp`) never reach the Release node.
- **Impact:** If one of the 2–5 recipient chats fails (bot blocked, bad chat id), or any node throws, the lock stays in place for 15 minutes. Retries in that window get '⏳ ... بتتعمل بالفعل' (already processing). Combined with WF-MAIN-04, the operator gets no explanation. Locks also have no owner check on release (`DELETE ... WHERE invoice_number = ...`), so one execution can release another execution's lock.
- **Recommendation:** Release the lock in the Error Trigger workflow and put the release before the notifications, or set continueOnFail on all notification Telegram nodes. Release with `WHERE invoice_number=$1 AND locked_by=$2`. Consider pg_advisory_xact_lock or a status column on a job row instead of a TTL table.
- **Verifier:** Verified. Every failure fan-out connects to [Telegram node, `🔓 Release Processing Lock`], and the Telegram node sits higher on the canvas, so it runs first under v1 order: Mollie Failed y=912 vs Release y=1056; No Valid Email, Email Failed and DB Upsert Failed y=752. Drive Upload Failed shares y=1056 but has a smaller x, so it also runs first. The Manual Review path runs the `📁 → Manual` Drive move (no continueOnFail) before release. None of these nodes has continueOnFail. Thrown errors never reach release. The release query is `DELETE ... WHERE invoice_number = ...` with no locked_by check. Cross-execution release only happens after the 15-minute expiry, so that part is an edge case.

#### WF-MAIN-06 · MEDIUM · confirmed · effort M
**Validity gates (total, email) run after Drive uploads, archive copy and Mollie link creation** (reliability)

- **Evidence:** Order: `☁️ Drive: Upload -> ... ☁️ Drive: Copy to Central Archive -> 📎 Add Drive Info -> ✅ Valid Total? -> 💰 Paid Upfront? -> 💳 Mollie: Payment Link -> ... -> 📧 Has Email?`. `📨 No Email — Send Manually`: 'No DB/CRM record was created because the new rule requires a successful customer email first.'
- **Impact:** Missing email and missing or zero total are already known at review time (the review message even warns about the email), yet approval still uploads to the customer folder and central archive and creates a live 90-day Mollie link before stopping. The archive fills with invoices that are not in the CRM. `📁 → Manual` moves only the customer-folder copy, so the central copy stays. Paid-upfront invoices with no customer email are never recorded in the CRM at all, so that revenue is missing from the CRM.
- **Recommendation:** Validate before side effects: hide or disable Approve when the total is not positive or invoice_number is missing. For a missing email, offer 'record without emailing' (especially for paid upfront) or ask for an email reply. Run Mollie only after all gates pass. Make the manual-review path also remove or tag the central copy.
- **Verifier:** Verified order: Drive Upload -> Central Archive copy -> Add Drive Info -> `✅ Valid Total?` -> `💰 Paid Upfront?` -> Mollie -> ... -> `📧 Has Email?`. `📁 → Manual` moves only the customer-folder file ($('📎 Add Drive Info').driveFileId); the central copy stays. The paid-upfront path also goes through Has Email?, so paid invoices with no email are never written to invoices. The review message does warn about a missing email, but Approve stays available.

#### WF-MAIN-07 · MEDIUM · confirmed · effort S
**Image/photo invoices are uploaded and emailed as '.pdf' while the bytes are JPEG/PNG** (bug)

- **Evidence:** `📂 Finalize Customer Folder`: `item.json.drive_file_name = invoiceNumber + ' - ' + customerName + ' - ' + folderDate + '.pdf';`. `📎 Prepare Email + WhatsApp`: `bin.fileName = 'Invoice-' + ... + '.pdf'; bin.mimeType = bin.mimeType || 'application/pdf';`
- **Impact:** Photos and image documents are supported inputs (`isImage`). Drive stores a JPEG named *.pdf, and the customer receives an attachment called Invoice-X.pdf that is not a PDF. Many mail clients and accounting tools will fail to open it, so the customer may not be able to read the invoice. Telegram 'photo' uploads are also recompressed to low resolution.
- **Recommendation:** Convert images to PDF before upload (e.g. a Code node using a PDF library, or the Drive convert option). Otherwise keep the real extension and mimeType everywhere. Encourage sending invoices as documents, not compressed photos.
- **Verifier:** Verified. `📂 Finalize Customer Folder` always appends '.pdf'. `☁️ Drive: Download Invoice Attachment` sets fileName 'Invoice-X.pdf'. `📎 Prepare Email + WhatsApp` sets `bin.fileName = 'Invoice-...pdf'` and `bin.mimeType = bin.mimeType || 'application/pdf'`. Photos and image documents are accepted inputs (`isImage`), and nothing converts them, so customers receive JPEG/PNG bytes named .pdf.

#### WF-MAIN-08 · MEDIUM · partially-correct · effort M
**LLM output has weak hallucination/consistency guards and the approver sees too little to catch errors** (data-integrity)

- **Evidence:** `🧮 Parse & Validate` only recomputes when `(total === null || total <= 0 || (disc !== null && total === disc))`. `toISO` accepts any 3-part string (e.g. '28-07-26' -> '26-07-28'). The prompt asks the LLM to compute due dates: 'compute invoice_date + 14 days'. No `response_format`. `🧾 Build Review Message` shows no subtotal, VAT, due date or currency.
- **Impact:** A wrong total (for example the line-item total or the exclusive-BTW amount) passes silently whenever it is greater than 0, and the customer is billed the wrong amount through Mollie. Invalid or ambiguous dates and an LLM-computed due date can reach the DB, where they may fail the upsert after the email (see WF-MAIN-01) or skew reminder timing. Currency is not validated before Mollie. customer_name is not checked against supplier names.
- **Recommendation:** In code: assert |subtotal+vat−total| ≤ 0.02 (else flag), validate dates with a real parser (reject impossible dates; dd-mm-yy rule), compute due_date deterministically from invoice_date + the payment term, whitelist currency (EUR), normalise invoice_number, and reject customer_name values that match the supplier. Show subtotal/VAT/total/due date and a ⚠️ warnings list in the review message. Use OpenRouter `response_format` json_schema (structured outputs) instead of fence stripping and greedy regex.
- **Verifier:** These parts are verified: the recompute condition, toISO turning '28-07-26' into '26-07-28', the prompt asking the LLM to compute the due date, no response_format, and no subtotal/VAT/due date in the review message. One claim is wrong: the review message does show currency, because totalText = `(inv.currency || 'EUR') + ' ' + total`. Currency is indeed not whitelisted before Mollie, but a bad currency only fails the Mollie call, which is handled (after the Drive side effects).

#### WF-MAIN-09 · MEDIUM · confirmed · effort M
**Operator cannot correct extracted data; the caption email has the LOWEST priority and the 'edit' decision is dead code** (ux)

- **Evidence:** `🧮 Parse & Validate`: `const email = safePrimaryEmail || firstVisibleCustomerEmail || validEmail(info.captionEmail) || null;`. `📣 Telegram: Answer Callback` handles `$json.decision === 'edit'`, but `🧾 Build Review Message` only offers approve, paid and reject buttons.
- **Impact:** If the LLM picks the wrong email, total or name, the only options are approve (wrong data goes to the customer) or reject. Typing the correct email in the caption does not override an LLM-found email, so the operator has no way to fix the recipient.
- **Recommendation:** Make an explicit caption email (and optionally caption overrides like `total=…`) take precedence over the LLM. Add an 'Edit' flow: Telegram ForceReply asking for a field=value, then update the invoice_pending_reviews payload and resend the review. Or add an approval/edit screen in the CRM backed by invoice_pending_reviews.
- **Verifier:** Verified. `const email = safePrimaryEmail || firstVisibleCustomerEmail || validEmail(info.captionEmail) || null;` means the caption email is last priority. `📣 Telegram: Answer Callback` has text for decision 'edit', but `🧾 Build Review Message` only creates approve/paid/reject buttons. An 'edit' callback would also fall into the reject branch of `🔀 Human Approved?`. There is no correction flow.

#### WF-MAIN-10 · MEDIUM · confirmed · effort S
**Approval authorization is chat-OR-user based, with no approver role; any member of an allowed chat can approve or mark invoices paid** (security)

- **Evidence:** `🛡️ Check Telegram Sender`: `const senderValues = [chatId, userId]...; const sender_allowed = allowed.length > 0 && senderValues.some((x) => allowed.includes(x));`. For callbacks, chatId is the chat holding the review message, which is always ADMIN_CHAT_ID or the submitter chat.
- **Impact:** For button presses the user check is effectively skipped: if ADMIN_CHAT_ID (or an allowed chat) is a group, every member can approve, send a payment request, or press '💰 رفع كمدفوعة' (upload as paid) to record an invoice as paid with no payment link. A submitter can also approve their own upload. The unauthorized-sender reply also tells unknown users their IDs and the env-var names to add.
- **Recommendation:** For callback_query, authorize on `callback_query.from.id` against a dedicated ALLOWED_APPROVER_USER_IDS list. Restrict the 'paid' decision to admins and consider a second confirmation. Record approver and decision in an audit table. Do not reply with configuration hints to unknown senders; log them to the admin instead.
- **Verifier:** Verified in `🛡️ Check Telegram Sender`: `senderValues = [chatId, userId]` and `allowed.includes` on either one. For a callback, chatId is callback_query.message.chat.id, i.e. the submitter chat or ADMIN_CHAT_ID where the review was posted, so the presser's user id is effectively not checked. There is no separate approver list, and 'paid' has no extra restriction. `🚫 Telegram: Unauthorized Sender` replies to the unknown chat with its Chat ID, User ID and the env-var names. Real-world impact depends on whether ADMIN_CHAT_ID or allowed chats are groups, so confidence is medium.

#### WF-MAIN-12 · MEDIUM · confirmed · effort M
**Drive side effects are not idempotent: orphan files on archive failure, duplicate uploads on retry, duplicate customer folders** (reliability)

- **Evidence:** `✅ Central Archive OK? [false] -> 📣 Build Drive Upload Failure Telegram` (the customer-folder file was already uploaded). The duplicate check only treats rows in invoices as duplicates. `📂 Prepare Customer Folder` falls back to `'UNKNOWN-' + (inv.invoice_number ...)`. Search is followed by create without any lock per customer.
- **Impact:** An archive-copy failure, email failure or Mollie failure leaves files in the customer folder and/or central archive with no CRM row. A retry uploads another copy with the same name, because Drive allows duplicate names. Two invoices for a new customer approved at the same time can create two '<code> - name' folders. Every invoice without a customer_code gets its own UNKNOWN folder. A thrown error in the Drive search or create path is silent (WF-MAIN-04).
- **Recommendation:** Before uploading, search the target folder for drive_file_name and reuse the file if present. Make the central copy best-effort with a later repair job, or roll back the customer upload on failure. Cache the customer_code→folder_id mapping in a DB table with a unique key. Route missing customer codes to a single 'Unassigned' folder.
- **Verifier:** Verified. `✅ Central Archive OK? [false] -> 📣 Build Drive Upload Failure Telegram` runs after the customer-folder file is already uploaded, and there is no rollback. Nothing searches for an existing file before upload. Folder search-then-create has no lock. `📂 Prepare Customer Folder` falls back to `'UNKNOWN-' + invoice_number`, giving one folder per code-less invoice. Mollie, email and no-email failures also leave both Drive copies behind.

#### WF-MAIN-11 · LOW · confirmed · effort S
**Schema DDL (ALTER TABLE invoices ×16 + CREATE TABLEs) runs on every Telegram update** (performance)

- **Evidence:** `🧱 Ensure Invoice Schema + Locks` is on the main path after the sender check, for uploads, approval callbacks and reminder callbacks alike: `ALTER TABLE invoices ADD COLUMN IF NOT EXISTS sent_at TIMESTAMPTZ DEFAULT now(), ...`
- **Impact:** ALTER TABLE takes an ACCESS EXCLUSIVE lock on invoices even when every column already exists. Each update can queue behind long CRM reads and then block all invoice reads and writes (CRM pages, reminder workflow) while it waits. The n8n DB role also needs table-owner/DDL privileges. The schema is defined in a workflow rather than in migrations, and `sent_at DEFAULT now()` makes sent_at meaningless for rows created by other paths (the CRM uses sent_at as the primary invoice date).
- **Recommendation:** Move the DDL into a versioned migration (CRM repo). Keep only the two cleanup DELETEs, or move them to a scheduled job. Run n8n with a least-privilege role (DML only). Drop the DEFAULT now() on sent_at so that sent_at always means 'email actually sent'.
- **Verifier:** Verified. `🧱 Ensure Invoice Schema + Locks` runs on every allowed update, including reminder callbacks, before routing. It contains `ALTER TABLE invoices ADD COLUMN IF NOT EXISTS` ×16, CREATE TABLEs and cleanup DELETEs. Postgres takes the ALTER TABLE lock even when the columns exist. I lowered severity because the lock is held only briefly, traffic is low (single-operator Telegram bot) and the table is small; the main costs are DDL privileges and schema living outside migrations. I could not verify whether sent_at actually got DEFAULT now() from this DDL (the repo has no migrations). The CRM does use sent_at first in COALESCE (lib/schema.ts invoiceDateExpression).

#### WF-MAIN-13 · LOW · confirmed · effort S
**Duplicate detection and lock keys use un-normalised invoice_number, and the stored value differs from the checked value** (data-integrity)

- **Evidence:** `🧾 Build Existing Invoice Check`: `const invoiceNumber = String(inv.invoice_number || '').trim();` (used for the check and the lock). `🗄️ Upsert Invoice` writes the untrimmed `$json.invoice_number`, and `🔓 Release Processing Lock` deletes using the untrimmed `$json.invoice_number`.
- **Impact:** LLM variants such as ' 4982', '#4982' or 'F-4982' for the same invoice bypass the duplicate check, giving two rows and two emails. The release may not match the trimmed lock key, so the lock lingers for 15 minutes. Whether invoices has a UNIQUE constraint on invoice_number could not be verified from the repo (the upsert requires one).
- **Recommendation:** Normalise invoice_number once in Parse & Validate (trim, strip '#'/prefix, digits-only rule per business format) and use that value everywhere. Confirm a UNIQUE index on invoices(invoice_number) through a migration. Show 'already exists' in the review message by running the duplicate check before review, which also saves LLM and approver effort.
- **Verifier:** Verified. `🧾 Build Existing Invoice Check` trims invoice_number for the check and the lock, while `🗄️ Upsert Invoice` and `🔓 Release Processing Lock` use the untrimmed $json.invoice_number. Duplicate detection is exact-match only. The delete v4 workflow uses lower(btrim(...)), which is inconsistent. In practice the LLM rarely returns whitespace, so low severity is appropriate. The UNIQUE constraint cannot be verified from the repo; the upsert presumably works in production, which implies one exists.

#### WF-MAIN-14 · LOW · confirmed · effort S
**Dual pending-review store in workflow staticData duplicates PII and suffers last-writer-wins clobbering** (maintainability)

- **Evidence:** Both `💾 Store Pending Review` and `🧾 Build Review Message` write `store.pendingInvoices[reviewId] = {...inv, ...}`. `🧾 Parse Approval Callback` prefers `staticCandidate` over the DB.
- **Impact:** n8n persists the whole staticData object at the end of each execution, so concurrent executions overwrite each other: entries can be lost, or entries deleted by an approval can come back. Full customer PII (name, address, email, phone, totals) is kept in the workflow entity for up to 7 days, separately from the DB table that already serves this purpose. Two sources of truth make the behaviour hard to reason about.
- **Recommendation:** Remove the staticData store and use invoice_pending_reviews only, with a status column (waiting/approved/rejected/failed) instead of delete. Add a 'pending reviews' list in the CRM and a daily Telegram digest of reviews nearing expiry.
- **Verifier:** Verified. `💾 Store Pending Review` and `🧾 Build Review Message` both write `store.pendingInvoices[reviewId]`, and Parse Approval / Merge prefer the static copy over the DB. The full extracted payload, including name, address, email and phone, lives in workflow staticData. Last-writer-wins clobbering across concurrent executions is a known n8n staticData limitation; I reasoned it from that, not from observed behaviour.

#### WF-MAIN-15 · LOW · confirmed · effort S
**Review buttons stay active after a decision; approve/reject from different chats can race** (ux)

- **Evidence:** `🧾 Build Review Message` sends the same inline keyboard to `[inv.chatId, inv.telegram_submitter_chat_id, $env.ADMIN_CHAT_ID]`. No node calls editMessageReplyMarkup/editMessageText after a decision.
- **Impact:** The submitter and the admin both keep live buttons. If one presses Approve and the other presses Reject at about the same time, both can load the review. The approve branch sends the invoice while the reject branch tells users it was stopped. Later taps give confusing 'not found' or 'processing' messages.
- **Recommendation:** Atomically claim the review (`UPDATE invoice_pending_reviews SET status='approved', decided_by=... WHERE review_id=$1 AND status='waiting' RETURNING payload`) and only continue if a row is returned. Edit every review message to remove the buttons and show who decided and the outcome.
- **Verifier:** Verified. The workflow JSON contains no editMessageReplyMarkup or editMessageText call. Review buttons go to every chat in `[inv.chatId, inv.telegram_submitter_chat_id, $env.ADMIN_CHAT_ID]`. Approve and reject do not claim the review atomically, so near-simultaneous presses can both load the payload.

#### WF-MAIN-16 · LOW · confirmed · effort M
**Secrets accessed via $env and the bot token embedded in request URLs** (security)

- **Evidence:** `📡 Get File Path`: `'https://api.telegram.org/bot' + $env.TELEGRAM_BOT_TOKEN + '/getFile'` (also used in Download File, Review Approval, Answer Callback, Invoice Already Exists, Answer Reminder Callback). `🌐 OpenRouter Extract`/`💳 Mollie: Payment Link` read `$env.OPENROUTER_API_KEY`/`$env.MOLLIE_API_KEY`. Settings: `availableInMCP: true`.
- **Impact:** Env access in nodes must be enabled instance-wide, so any workflow editor can read every secret. A token in a URL can appear in HTTP error messages and execution logs. Exposing this workflow to MCP widens who can inspect or trigger it.
- **Recommendation:** Move the Telegram, OpenRouter and Mollie secrets to n8n credentials (Telegram node or httpHeaderAuth), set N8N_BLOCK_ENV_ACCESS_IN_NODE=true, and disable availableInMCP unless it is needed.
- **Verifier:** Verified. The bot token is concatenated into URLs in Get File Path, Download File, Review Approval, Answer Callback, Get Approved File Path, Download Approved File, Invoice Already Exists and Answer Reminder Callback. OPENROUTER_API_KEY and MOLLIE_API_KEY are read via $env in headers. settings.availableInMCP=true. No literal secrets are in the JSON.

#### WF-MAIN-17 · LOW · confirmed · effort S
**Dead/duplicated code and hard-coded configuration scattered across nodes** (maintainability)

- **Evidence:** Disabled and unreachable nodes: `📱 Has WhatsApp Number?` (no incoming connection), `📱 WhatsApp: Send Invoice Message`, `📄 WhatsApp: Send Invoice PDF`. `📎 Prepare Email + WhatsApp` still builds `whatsapp_pdf_base64: pdfBuffer.toString('base64')`. `repairNote` in Build Review Message can never fire, because repair_missing_pdf is only computed after approval. `📁 Keep in Customer Folder` is `return $input.all();`. The central-folder id fallback (<redacted>) is copied in 6 nodes, and the recipient-list builder is copied in 7 nodes.
- **Impact:** The base64 PDF in JSON bloats every stored execution, defeating binaryMode=separate. Copied constants drift; for example, the customer-folder parent id (<redacted>) and the company IBAN and phone in the email templates must be edited in several places. Readers cannot tell which paths are live.
- **Recommendation:** Delete the WhatsApp nodes (or re-enable them properly behind a flag), drop the base64 field and the no-op nodes, and put constants in one 'Config' Set node or in env vars (CUSTOMER_FOLDER_PARENT_ID, CENTRAL_INVOICE_FOLDER_ID with no literal fallback, company IBAN/phone). Consider replacing the HTTP self-call bridge with an Execute Workflow call.
- **Verifier:** Verified. `📱 Has WhatsApp Number?` has no incoming connection, and it and both WhatsApp senders are disabled. `whatsapp_pdf_base64: pdfBuffer.toString('base64')` is still built. `repairNote` reads inv.repair_missing_pdf, which is only computed after approval, so it never fires. `📁 Keep in Customer Folder` is `return $input.all();`. The central-folder literal (<redacted>) appears in 6 nodes and the customer-folder parent id (<redacted>) in 2. Minor factual error: the recipient builder is duplicated in about 9 nodes, not 7.


---

## WF-REM: n8n reminder workflow (96 nodes)

### How it works

## Reminder workflow (WF-REM): how it works end-to-end
Source: `n8n json/Invoice Reminder - Submitter First + Safe Actions + Backlog Catch-up v3 CRM Paid Fix (2).json` (3081 lines, 96 nodes, `active: true`, settings `timezone: Africa/Cairo`, `executionOrder: v1`, `binaryMode: separate`, **no errorWorkflow**, no sticky notes).

### Path A: daily prompt loop (cron `0 31 16 * * *` Cairo time, or Manual Catch-up)
1. **Ensure Reminder Columns** runs `ALTER TABLE invoices ADD COLUMN IF NOT EXISTS …` (12 columns) plus `CREATE INDEX idx_invoices_reminder_due (status, next_admin_reminder_at, sent_at)` on every run. It has no continueOnFail.
2. **Get Due Pending Invoices** selects rows where `status='pending'`, the customer email is not the owner's address (`IS DISTINCT FROM '<redacted>'`), `sent_at <= now()-7d`, and `now() >= COALESCE(next_admin_reminder_at, last_customer_reminder_at+7d | sent_at+7d)`. `due_date` is selected but **never used for eligibility**. It computes `reminder_state` (BLOCKED_NO_EMAIL / BLOCKED_NO_PDF / NEVER_REMINDED / DUE_AGAIN), but this value only changes the prompt text.
3. **splitInBatches v3** (batch size 1). For each invoice, **Build Telegram Reminder Message** picks a chat in this order: submitter chat, then the invoice's admin chat, then `$env.ADMIN_CHAT_ID`. If none exists it throws. It generates a token with `Date.now().toString(36)+Math.random()` (14 chars) and builds callback_data `invoice_reminder|<action>|<inv>|<token>`, throwing if that exceeds 64 bytes.
4. **Arm Reminder Prompt** runs before the send: `last_admin_reminder_at=now(), next_admin_reminder_at=now()+1 day, reminder_action_token=<t>, reminder_action_token_expires_at=now()+2 days WHERE status='pending'`. On arm failure the admin is told and no prompt is sent. Then **Telegram: Ask Submitter** posts directly to the Bot API (HTML, escaped), with 3 retries. If the send fails, **Reset Failed Prompt Arm** sets `next_admin_reminder_at=now()` and clears the token only if it still matches, then alerts the admin. **Pace 2s** loops back.

### Path B: action webhook `POST /webhook/invoice-reminder-action`
- **Callers.** (a) The main invoice workflow: its Telegram trigger applies an allow-list (`ALLOWED_TELEGRAM_USER_IDS/CHAT_IDS/ADMIN_CHAT_ID`), then **Forward Reminder Action** sends `X-Reminder-Secret`. This is new evidence: the context doc said the bridge was missing. (b) The CRM (`lib/n8n.ts`), after `app/api/actions/route.ts` arms its own `randomBytes(18)` token for 5 minutes.
- **Parsing and auth.** The webhook node has no authentication and its response mode is the default (immediate 200). **Parse Reminder Action** checks the header against `REMINDER_WEBHOOK_SECRET` with a plain `===` and requires a length of at least 16. On failure, **Telegram: Invalid Reminder Action** messages `callback_chat_id || ADMIN_CHAT_ID`, and `callback_chat_id` comes from the request.
- **Load and claim.** **Get Invoice For Action** uses a LEFT JOIN LATERAL load built by string concatenation. **Claim Reminder Action Token** is atomic: `WITH claimed AS (UPDATE … SET token=NULL WHERE invoice_number=… AND status='pending' AND token=… AND expires>now() RETURNING …)`. A blocked claim sends a reason to Telegram.
- **resend.** Email validation rejects invalid addresses, `@plustensions.nl`, and the owner address. The owner address is dropped silently (no Telegram message). Next comes the drive_file_id check. The link counts as expired if checkout, link id or expiry is missing, or if it has expired. Renewal does `POST /v2/payment-links` (90 days, `reusable:false`, webhookUrl `…/mollie-payment-status`). The new id is saved with `AND status='pending'`; if that save fails, the new link is archived as an orphan. Then the Drive download is checked, SMTP sends with the PDF attached (3 retries), the email result is checked, and `reminder_count+1, last_customer_reminder_at=now(), next_admin_reminder_at=now()+7d WHERE status='pending'` is written and checked. Every failure branch goes to Telegram.
- **snooze.** `next_admin_reminder_at=now()+7d`.
- **paid.** `status='paid', paid_at=now()`, clears token and schedule, `payment_link_expires_at=now()`, then `PATCH payment-links/{id} {archived:true}`. A failed archive produces a warning on Telegram.

### Tables and status transitions
Only `invoices` is touched. `pending` changes to `paid` only through manual "paid". No node writes `updated_at`. Nothing records who acted or what the outcome was.

### Mollie status
None of the three exports contains a webhook node for `mollie-payment-status`. The reminder and main workflows only reference it as the `webhookUrl` they pass to Mollie. Payments made through a link therefore do not change `invoices.status` in anything reviewed.

### Differences from context doc §9 (older copy)
- The owner-email exclusion **is now present**: in the selection SQL (line 59) and in Validate Reminder Customer Email (line 1405). The doc said it was absent.
- Validation now also blocks supplier-domain addresses.
- The Telegram→webhook bridge with a sender allow-list exists in the main workflow.
- The node count is still 96. Triggers, durations (7d / 1d / 2d / 90d / 2s) and the claim SQL match the doc.

### Escalation
Customer emails go out **only when a human presses Resend**. Nothing is sent automatically. There is no cap, no stage-specific wording, and the same Dutch template is used every time. Unanswered prompts repeat in practice every ~2 days because of timestamp drift (WF-REM-06).

### Stakeholder Preview nodes
These three nodes (Set Stakeholder Email, Build Preview Email + Sample PDF, Send Stakeholder Preview) have no trigger or incoming connection. They are dead code that can only send if someone runs the step manually in the editor. They contain a hard-coded external address (`<redacted>`) and a fake PDF, with no customer data.

> **Verifier corrections to the summary:** The summary is mostly accurate against the "(2)" export. I checked it: 96 nodes; cron `0 31 16 * * *`; timezone Africa/Cairo; no errorWorkflow; the 12 DDL columns and the index; the selection SQL with the owner exclusion at JSON line 59 and the validation at line 1405; the chat fallback order; the Math.random token; arm before send; the atomic claim CTE; the 90-day reusable:false link renewal with orphan archive; the paid branch that sets payment_link_expires_at=now() and PATCHes archived:true; the disconnected Stakeholder Preview nodes, which use the same production SMTP credential; and the main-workflow bridge ('🛡️ Check Telegram Sender' allow-list → '🧾 Parse Reminder Callback' → answerCallbackQuery → '🔗 Forward Reminder Action' with X-Reminder-Secret). CRM side: the 5-minute randomBytes(18) token and the 45s poll then 202 are confirmed in app/api/actions/route.ts.
> 
> Corrections:
> 1. The "Escalation" paragraph cites WF-REM-06 for the ~2-day re-prompt drift. That drift is WF-REM-05.
> 2. In 'Reset Failed Prompt Arm', the whole UPDATE (including next_admin_reminder_at=now()) only runs when the token still matches, not just the token clearing.
> 3. Outcome Telegram messages pick their chat as `telegram_submitter_chat_id || callback_chat_id || telegram_admin_chat_id || ADMIN_CHAT_ID`. The CRM sends callback_chat_id=null (lib/n8n.ts:36), so failures from CRM-triggered actions go to the original submitter's Telegram, not to the CRM user. Worth stating.
> 4. Pending rows from the main workflow ('🗃️ Prepare Record') store payment_link_expires_at = mollie.expiresAt or now+90d, and the main Mollie link is itself created with expiresAt +90d. 'Prepare Paid Record' writes NULL link fields, but only for status='paid' rows, which the reminder never selects. This affects WF-REM-02.
> 5. Neither the three exports nor the CRM code (no Mollie route under app/api) contains a mollie-payment-status receiver. This is confirmed.

### Findings

#### WF-REM-01 · HIGH · confirmed · effort M
**Mollie payments never flip invoices to paid; resend never checks whether the existing link was already paid** (data-integrity)

- **Evidence:** Node '💳 Mollie: Create New Payment Link' (line 355) sets `webhookUrl: $env.MOLLIE_WEBHOOK_URL || (base + '/webhook/mollie-payment-status')`, and the main workflow's '💳 Mollie: Payment Link' sets the same. None of the 3 exports has a webhook node with path `mollie-payment-status`; the only webhooks are `invoice-reminder-action` and `invoice-delete-everywhere`. In the resend path, '🧭 Check Payment Link Expiry' (line 289) looks only at the DB expiry and never calls GET /v2/payment-links/{id}.
- **Impact:** If no separate, unexported status workflow exists, a customer who pays through the Mollie link stays `pending`. Submitters are re-prompted about paid invoices indefinitely, and pressing Resend emails a reminder to a customer who has already paid. Revenue and paid status in the CRM depend entirely on someone pressing 'paid' by hand.
- **Recommendation:** Export and review the live `mollie-payment-status` workflow, or build one: fetch the payment or payment-link from the Mollie API (never trust the POST body), map it to an invoice by payment-link id, and run `UPDATE … SET status='paid', paid_at=… WHERE status='pending'` idempotently. In the resend branch, add a GET `/v2/payment-links/{id}` check before SMTP: if `paidAt` is set, mark the invoice paid and skip the email.
- **Verifier:** No webhook node with path mollie-payment-status exists in any of the 3 exports. The only triggers are invoice-reminder-action, invoice-delete-everywhere, the main Telegram trigger, cron and manual. The CRM has no Mollie receiver either (grep: only app/api/invoices/route.ts, page.tsx and types.ts mention mollie, all read-only). '🧭 Check Payment Link Expiry' only compares the DB expiry; there is no GET to Mollie before SMTP. The impact depends on whether an unexported live workflow exists, so confidence is medium. One partial mitigation: the email says 'Heeft u al betaald? Dan kunt u deze herinnering als niet verzonden beschouwen.'

#### WF-REM-02 · MEDIUM · partially-correct · effort M
**Renewing a link overwrites the old Mollie link id without archiving it, so customers could pay twice and the old payment would be unmapped** (data-integrity)

- **Evidence:** '🧭 Check Payment Link Expiry': `const expired = !hasCheckout || !hasPaymentLinkId || !expires || … <= Date.now();`. '🧱 Prepare New Payment Link' (line 375) then runs `UPDATE invoices SET mollie_payment_id = '<new>', mollie_checkout = '<new>' …`. There is no PATCH {archived:true} on the previous `mollie_payment_id`; only the new orphan or the paid link is ever archived.
- **Impact:** Legacy rows with NULL `payment_link_expires_at` (main-workflow 'Prepare Paid Record' writes NULL, and older rows predate the column) are treated as expired even when the original link is still live. A new link is created and the old id is lost. The customer then holds two valid links (original invoice email and reminder) and may pay twice, and any payment on the old link can no longer be matched by id.
- **Recommendation:** Before saving the new link, archive the old one (PATCH `/v2/payment-links/{old_id}` {archived:true}) when an old id exists and is not already expired at Mollie. Better still, GET the old link first and reuse it if Mollie reports it active and unpaid. Keep old ids in a `payment_links` history table so late webhooks can still be matched.
- **Verifier:** The code claim is true: the renewal UPDATE overwrites mollie_payment_id/mollie_checkout, and nothing archives the previous link. The cited cause is wrong, though. 'Prepare Paid Record' writes NULL expiry only for status:'paid' rows, which are never reminder-eligible. Normal pending rows ('🗃️ Prepare Record') store payment_link_expires_at = mollie.expiresAt or now+90d, and the main '💳 Mollie: Payment Link' is created with expiresAt +90d. So for current rows, 'expired in DB' roughly equals 'expired at Mollie', and the double-pay window does not arise. The real exposure is limited to legacy or backlog rows whose expiry or link id is NULL while the old link is still live (plausible, given the 'Backlog Catch-up' purpose and older rows that predate the column). The recommendation to archive or reuse the old link and keep link history is still sound. Severity is lowered from high.

#### WF-REM-04 · MEDIUM · confirmed · effort S
**Eligibility ignores due_date: reminders start 7 days after sending regardless of payment term** (bug)

- **Evidence:** '🧾 Get Due Pending Invoices' (line 59) selects `due_date` but filters only on `sent_at <= now() - interval '7 days'` and `now() >= COALESCE(next_admin_reminder_at, … sent_at + interval '7 days')`. The main workflow's LLM extracts `due_date (YYYY-MM-DD or null)`.
- **Impact:** An invoice with a 14- or 30-day payment term is put to the submitter as 'Unpaid invoice reminder' on day 7, before it is due. If they press Resend, the customer gets a premature payment reminder, which hurts the customer relationship. The prompt and email never mention the due date.
- **Recommendation:** Use `GREATEST(sent_at + interval '7 days', COALESCE(due_date::timestamptz, sent_at + interval '7 days'))` (or due_date + a grace period) as the first eligibility point. Show due_date and days overdue in the Telegram prompt and the email.
- **Verifier:** '🧾 Get Due Pending Invoices' selects due_date but filters only on sent_at+7d and next_admin_reminder_at. The main workflow's LLM prompt does extract due_date (including computing it from 'binnen 14 dagen' terms), and the column is a date in the invoices table. Neither the prompt nor the email mentions due_date.

#### WF-REM-08 · MEDIUM · confirmed · effort M
**Webhook returns 200 immediately and keeps no outcome or audit record, so the CRM and the Telegram bridge cannot learn the result** (contract-mismatch)

- **Evidence:** Webhook `options:{}` means responseMode is the default (onReceived), and there is no Respond-to-Webhook node. '📣 Build Missing Email Telegram' (line 1450) has `if (inv.reminder_email_error === 'excluded_customer_email') return [];`. `callback_from_user_id` is parsed but never stored. No UPDATE writes `updated_at`, or who marked paid and by what route.
- **Impact:** A CRM resend that fails (excluded or invalid email, missing PDF, Mollie or Drive or SMTP error) is invisible in the CRM. `app/api/actions/route.ts` polls for 45s and then returns 202 'processing' with no reason, and the excluded-email case produces no notice anywhere. Nobody can later audit who pressed paid, resend or snooze, or why reminder_count changed, and incremental sync by `updated_at` misses reminder writes.
- **Recommendation:** Use `responseMode: responseNode` and return `{ok, action, outcome, reason}` from each terminal branch, or write an `invoice_reminder_actions` log row (token, action, actor chat/user or CRM user, outcome, error, timestamps) that the CRM polls. Set `updated_at=now()` on every UPDATE, and add `paid_source`/`paid_by` columns.
- **Verifier:** There is no responseMode and no Respond-to-Webhook node in the reminder workflow, so the default is onReceived. '📣 Build Missing Email Telegram' returns [] for excluded_customer_email. callback_from_user_id is never persisted. app/api/actions/route.ts polls for 45s and then returns 202 'still processing' with no reason. Failure notices go to the submitter's Telegram, because CRM calls send callback_chat_id=null. One part is speculative: 'incremental sync by updated_at'. invoices has an updated_at column (default now()), but no CRM code reads it for invoices.

#### WF-REM-09 · MEDIUM · confirmed · effort L
**No escalation policy: reminders are manual only, unlimited, identical wording, and blocked invoices are re-prompted forever** (feature-gap)

- **Evidence:** A customer email is sent only from the webhook 'resend' branch. The cron path only sends Telegram prompts. `reminder_count` is only displayed (`🔁 Customer reminders sent: …`) and never compared to a maximum. The SMTP template (line 487) is a single static text. BLOCKED_NO_EMAIL and BLOCKED_NO_PDF rows still receive the full Resend/Snooze/Paid prompt every cycle.
- **Impact:** Collections depend on submitters answering Telegram prompts. Ignored invoices never escalate to the customer or to the owner. The 2nd and 3rd reminders read exactly like the 1st, with no firmer tone, no deadline, and no formal 14-day notice before collection costs, which Dutch practice expects for consumers. Submitters receive recurring prompts for invoices that cannot be sent at all.
- **Recommendation:** Add stage-based templates (reminder 1, reminder 2, final notice with a 14-day deadline) selected by `reminder_count`, plus a configurable max count after which the invoice escalates to the admin, or to an 'overdue/collection' status. Optionally auto-send stage 1 when the submitter does not answer within N days. Send BLOCKED rows a 'fix data' prompt on a weekly cadence, without the Resend button.
- **Verifier:** Customer email is sent only from the webhook resend branch. reminder_count appears only in the prompt text. The SMTP HTML is one static template. reminder_state changes only the closing sentence, and BLOCKED_NO_EMAIL/BLOCKED_NO_PDF rows still get all three buttons. This is a feature gap, not a defect.

#### WF-REM-03 · LOW · confirmed · effort S
**Non-idempotent Mollie create and SMTP send have retryOnFail without idempotency keys** (reliability)

- **Evidence:** '💳 Mollie: Create New Payment Link': retryOnFail=true, maxTries=3, timeout 60000, and the headers include only Authorization, Content-Type and Accept. '📧 SMTP: Send Customer Reminder': retryOnFail=true, maxTries=3. '🗄️ Update Reminder Sent' (`reminder_count = COALESCE(reminder_count,0) + 1`) is also retried 3x.
- **Impact:** If Mollie creates a link but the response times out, the retry creates a second link. The first is never stored or archived, leaving a live orphan link. If SMTP accepted the message but the connection dropped before the 250 reply, the customer receives duplicate reminders. A committed UPDATE whose reply was lost gets retried and double-increments `reminder_count`.
- **Recommendation:** Send an `Idempotency-Key: reminder-<invoice>-<action_token>` header to Mollie, which supports it. Set SMTP to maxTries=1, or keep retry only for connection-refused errors. Make the counter update idempotent, for example `… WHERE last_customer_reminder_at IS DISTINCT FROM <send timestamp>`, or record the send in an action log keyed by action_token.
- **Verifier:** Confirmed: '💳 Mollie: Create New Payment Link' has retryOnFail with maxTries 3 and a 60s timeout, and its headers are Authorization/Content-Type/Accept only. '📧 SMTP: Send Customer Reminder' and '🗄️ Update Reminder Sent' are also retried 3x. Duplicate effects need a timeout or connection drop after the remote side has already committed, which is rare. Lowered to low. The Mollie Idempotency-Key recommendation is valid and cheap.

#### WF-REM-05 · LOW · confirmed · effort S
**Timestamp drift: `now()+1 day` / `+7 days` against a fixed daily cron makes re-prompts every 2 days and snoozes 8 days** (bug)

- **Evidence:** The arm SQL in '🧩 Build Telegram Reminder Message' is `next_admin_reminder_at = now() + interval '1 day'`. It runs after the select and after 2s pacing per item. The next day the select checks `now() >= COALESCE(next_admin_reminder_at, …)` at the same 16:31 cron (line 21). Snooze and resend set `now() + interval '7 days'` at button-press time.
- **Impact:** Each invoice is armed a few seconds after 16:31, so on the next day `now()` at 16:31:0x is still below `next_admin_reminder_at` and the invoice is skipped. Unanswered invoices are re-prompted every 48h, not every 24h. An action pressed after 16:31 delays the next prompt by 8 days, not 7. The schedule also runs in Africa/Cairo time, not Europe/Amsterdam.
- **Recommendation:** Compare dates, not instants: `next_admin_reminder_at <= date_trunc('day', now()) + interval '1 day'`. Alternatively set `next_admin_reminder_at = date_trunc('day', now()) + interval 'N days'`. Set the workflow timezone to Europe/Amsterdam and do the Postgres date math in that zone.
- **Verifier:** The arm SQL sets next_admin_reminder_at = now() + interval '1 day'. Arm runs after the DDL, the select and the code node (and after 2s of pacing for each later item), while the next day's select runs at almost the same offset from 16:31:00. The next day's now() is therefore below next_admin_reminder_at, and an unanswered invoice is re-prompted every 48h. Snooze/resend use now()+7d at press time, which gives 8 days if pressed after 16:31. The workflow timezone is Africa/Cairo. The logic is right, but the business harm is small (prompt cadence only), so severity is lowered to low.

#### WF-REM-06 · LOW · partially-correct · effort S
**One bad invoice stops the whole prompt loop, and because ordering is oldest-first it blocks every daily run** (reliability)

- **Evidence:** '🧩 Build Telegram Reminder Message' (no continueOnFail) contains `if (!chatId) throw new Error('No Telegram submitter/admin chat id …')` and also throws when callback_data exceeds 64 bytes (an invoice number of more than ~25 bytes). '📣 Build Prompt Arm Failure Admin' and '📣 Build Prompt Send Failure Admin' `return []` when ADMIN_CHAT_ID is empty, so no item reaches '⏱️ Pace Telegram Queue 2s' → '🔁 Process Due Invoices One by One'.
- **Impact:** The failing invoice's `next_admin_reminder_at` is never advanced, and the query orders by `COALESCE(next_admin_reminder_at, sent_at+7d) ASC`. The same invoice therefore fails first every day, and no later invoice is ever prompted. The failure is silent because no errorWorkflow is configured (settings, line 3066).
- **Recommendation:** Turn throws into per-item error flags routed to an admin alert, then continue to Pace. Make every failure branch always emit an item back into the loop. Use a short token or invoice id in callback_data instead of the invoice number. Configure an errorWorkflow that alerts the admin.
- **Verifier:** '🧩 Build Telegram Reminder Message' has no continueOnFail, so its throws do stop the whole execution, and a non-advanced next_admin_reminder_at keeps the row first in the ORDER BY. The triggers are narrow, however. The no-chat throw needs the submitter chat, telegram_admin_chat_id AND $env.ADMIN_CHAT_ID all empty; ADMIN_CHAT_ID is effectively required elsewhere (the main allow-list fallback). The callback_data throw needs an invoice number longer than ~25 bytes. The reviewer also misstates the failure builders: '📣 Build Prompt Arm/Send Failure Admin' use `$env.ADMIN_CHAT_ID || inv.telegram_admin_chat_id` and return [] only when both are empty. The Telegram alert nodes have continueOnFail and loop back to Pace, as do 'Arm Reminder Prompt' and 'Ask Submitter'. Confirmed that no errorWorkflow is set.

#### WF-REM-07 · LOW · confirmed · effort S
**Webhook has no n8n-level auth, a non-timing-safe secret compare, and sends Telegram messages to a caller-chosen chat on auth failure** (security)

- **Evidence:** '🌐 Reminder Action Webhook' has parameters `{httpMethod:'POST', path:'invoice-reminder-action', options:{}}` and no authentication. '🧾 Parse Reminder Action' computes `const secretOk = secretConfigured && supplied === expected;`. '⚠️ Telegram: Invalid Reminder Action' (line 211) uses `chatId: {{ $json.callback_chat_id || $env.ADMIN_CHAT_ID }}`, where callback_chat_id comes from the unauthenticated body. In `lib/n8n.ts:53`, the delete webhook falls back to the same `REMINDER_WEBHOOK_SECRET`.
- **Impact:** Anyone who can reach the URL can create unlimited executions, and each failed request makes the bot post '⚠️ Reminder action blocked' to any chat_id it can reach, or flood the admin chat. The string comparison leaks timing information. Reusing one secret across reminder and delete endpoints widens the impact of a leak.
- **Recommendation:** Enable Header Auth credentials on the webhook node so n8n rejects the request before execution. Compare with `crypto.timingSafeEqual` on equal-length buffers. On auth failure send Telegram only to ADMIN_CHAT_ID, rate-limited, and never to the request's chat id. Use a separate secret for the delete webhook.
- **Verifier:** The webhook (typeVersion 2.1) has parameters {httpMethod, path, options:{}} with no authentication. Parse does `supplied === expected`. '⚠️ Telegram: Invalid Reminder Action' uses `$json.callback_chat_id || $env.ADMIN_CHAT_ID` from the unauthenticated body. lib/n8n.ts:53 falls back to REMINDER_WEBHOOK_SECRET for the delete token. The secret check itself holds, so the impact is limited to execution flooding and bot spam to chats the bot can already message (users who started it, or groups it is in). A timing leak over the network is negligible. Lowered to low.

#### WF-REM-10 · LOW · confirmed · effort S
**Customer email HTML interpolates unescaped DB values; English subject with Dutch body; amount unformatted** (bug)

- **Evidence:** In '📧 SMTP: Send Customer Reminder' (line 487): `<p …>Beste {{$json.customer_name}},</p>` and `factuur <strong>{{$json.invoice_number}}</strong> … {{$json.currency}} {{$json.total}}`. The subject is `=Reminder: invoice {{$json.invoice_number}} from Plus Tensions`.
- **Impact:** `customer_name` is extracted by an LLM from uploaded PDFs, so a name containing `<` or `&` breaks the markup or injects HTML into a customer-facing email. Amounts show as `EUR 121.5` instead of `€ 121,50`. The English subject on a Dutch email looks unprofessional and may hurt spam scoring. The email gives no invoice date, due date, or bank-transfer alternative.
- **Recommendation:** Build the HTML in a Code node: escape all interpolated fields, format the amount with `Intl.NumberFormat('nl-NL',{style:'currency',currency})`, and use a Dutch subject such as 'Herinnering: factuur X van Plus Tensions'. Include invoice and due dates and an IBAN/reference fallback.
- **Verifier:** The SMTP html interpolates {{$json.customer_name}}, invoice_number, currency, total and mollie_checkout without escaping. The subject is English ('Reminder: invoice ... from Plus Tensions') while the body is Dutch. The amount is printed raw. The email has no invoice date, due date or IBAN.

#### WF-REM-11 · LOW · confirmed · effort S
**Status is not re-checked between claim and send; a paid-in-between invoice gets an email and a false 'CRITICAL' alert** (bug)

- **Evidence:** The claim checks `status='pending'` once. Mollie create, Drive download and SMTP then run with no further status check. '🧱 Build Resend Update SQL' (line 515) writes `… WHERE invoice_number = '…' AND status = 'pending' RETURNING …`, and a zero-row result goes to '📣 Build Reminder DB Failure Telegram': '❌ CRITICAL: customer reminder email WAS sent, but CRM update failed'.
- **Impact:** If the invoice is marked paid during the 5-60s resend window (by CRM, Telegram, or a future Mollie webhook), the customer still receives the reminder, and operators get a misleading critical alert telling them not to press buttons.
- **Recommendation:** Re-select `status` immediately before SMTP and abort if it is not pending. Distinguish 'no row because status changed' from a DB error in the check node, by re-reading status when 0 rows return.
- **Verifier:** There is no status re-check between the claim and SMTP. '🧱 Build Resend Update SQL' has `AND status = 'pending'`. If that returns zero rows, '🧪 Check Reminder Sent DB Update' sets reminder_db_ok=false and '📣 Build Reminder DB Failure Telegram' sends '❌ CRITICAL: customer reminder email WAS sent, but CRM update failed'. A concurrent CRM 'paid' is possible because the CRM arms a fresh token and claims independently.

#### WF-REM-12 · LOW · confirmed · effort S
**Owner-email exclusion is hard-coded in two places, exact-match only, and handled silently** (maintainability)

- **Evidence:** In '🧾 Get Due Pending Invoices' (line 59): `LOWER(BTRIM(customer_email)) IS DISTINCT FROM '<redacted>'`. In '🧪 Validate Reminder Customer Email' (line 1405): `const excluded = email === '<redacted>';`. The snooze and paid branches do not check the exclusion.
- **Impact:** Adding or changing an excluded address means editing SQL and JS in a live workflow, and the two copies can drift apart. Values like 'Name <addr>' or multiple addresses in one field bypass the check. Old buttons or CRM actions can still snooze or mark paid an excluded invoice, although the owner asked for those invoices to stay untouched.
- **Recommendation:** Move exclusions into a `reminder_exclusions` table or an env list and join it in the selection SQL. Reject all actions for excluded invoices in the claim SQL. Send a short notice instead of a silent `return []`.
- **Verifier:** The owner address is hard-coded at JSON line 59 (SQL) and line 1405 (JS); value <redacted>. Both use exact-match only. The snooze and paid branches have no exclusion check. Context doc §9.8 says the owner wanted no action 'including through an older button' and statuses unchanged, so an old Paid button flipping an excluded invoice violates that requirement.

#### WF-REM-13 · LOW · confirmed · effort S
**Telegram UX: buttons are never removed after use, and a failed submitter delivery does not fall back to the admin with buttons** (ux)

- **Evidence:** Nothing in the reminder workflow calls editMessageReplyMarkup or editMessageText. In the main workflow, 'Parse Reminder Callback' captures `callback_message_id`, but 'Forward Reminder Action' forwards only `{action, invoice_number, action_token, callback_chat_id, callback_from_user_id}`. '📣 Build Prompt Send Failure Admin' sends a text-only alert to the admin, and the reset sets `next_admin_reminder_at = now()`.
- **Impact:** Old prompts keep live-looking buttons that return 'stale_or_already_used_button', which confuses operators. When a submitter has blocked the bot, the admin gets a text alert every cycle but no actionable buttons, so the invoice is never acted on.
- **Recommendation:** Forward `callback_message_id` and edit the original message after the action, removing the keyboard and appending the result. When submitter delivery fails, re-send the armed prompt with buttons to ADMIN_CHAT_ID.
- **Verifier:** Neither workflow uses editMessageReplyMarkup or editMessageText; the main workflow only calls answerCallbackQuery. 'Parse Reminder Callback' captures callback_message_id, but 'Forward Reminder Action' does not forward it. 'Build Prompt Send Failure Admin' sends a text-only alert. The reset sets next=now(), so a blocked submitter produces a text alert to the admin on every daily cycle, with no buttons.

#### WF-REM-14 · LOW · confirmed · effort S
**Daily DDL in the hot path duplicates and diverges from the main workflow's schema step** (maintainability)

- **Evidence:** '🧱 Ensure Reminder Columns' (line 38) runs `ALTER TABLE invoices ADD COLUMN IF NOT EXISTS sent_at TIMESTAMPTZ, …` on every run, with no continueOnFail. The main workflow's '🧱 Ensure Invoice Schema + Locks' adds `sent_at TIMESTAMPTZ DEFAULT now()`. `reminder_count` is not ensured even though the workflow uses it.
- **Impact:** ALTER TABLE takes an ACCESS EXCLUSIVE lock even when it is a no-op, so a long transaction on `invoices` stalls the run. The step requires table-owner rights; if the n8n DB user loses them, every daily run fails before selecting anything. There are two divergent sources of schema truth.
- **Recommendation:** Move the DDL into CRM migrations and replace the node with a cheap `SELECT` sanity check, or at least continueOnFail plus an alert. Keep a single schema definition.
- **Verifier:** '🧱 Ensure Reminder Columns' runs the ALTER on every run, with no continueOnFail, and does not include reminder_count (the main DDL does not add it either; it already exists with default 0). The main '🧱 Ensure Invoice Schema + Locks' adds `sent_at TIMESTAMPTZ DEFAULT now()`, while the reminder DDL adds it with no default, so the two definitions diverge. ALTER TABLE takes an AccessExclusiveLock even when IF NOT EXISTS makes it a no-op.

#### WF-REM-15 · LOW · confirmed · effort S
**Action token uses Math.random, and all SQL is built by string concatenation** (security)

- **Evidence:** '🧩 Build Telegram Reminder Message': `const token = (Date.now().toString(36) + Math.random().toString(36).slice(2,10)).slice(-14);`. Every query is built as `'${safeInvoice}'` using `.replace(/'/g, "''")` (Parse Reminder Action, Build Claim, Build Resend/Snooze/Paid SQL, Reset Failed Prompt Arm).
- **Impact:** The token is about 41 bits from a non-crypto PRNG, with a guessable time prefix. Today the webhook secret and the Telegram allow-list are the real controls, so this is defense in depth. Quote-doubling is correct only while `standard_conforming_strings` is on, and it is easy to miss in a future edit.
- **Recommendation:** Generate tokens with `crypto.randomBytes(12).toString('base64url')` (matching the CRM). Use Postgres node query parameters (`$1` with `queryReplacement`) instead of interpolated SQL.
- **Verifier:** Token code: `(Date.now().toString(36) + Math.random().toString(36).slice(2,10)).slice(-14)` gives a 6-char time suffix plus about 41 bits from Math.random. Every SQL statement is built by interpolation with quote doubling (Parse, Claim, Resend/Snooze/Paid, Reset, New Link). This is defense-in-depth only, because the secret and the allow-list gate access.

#### WF-REM-16 · LOW · confirmed · effort S
**Disconnected 'Stakeholder Preview' nodes are dead code with a hard-coded external recipient** (maintainability)

- **Evidence:** '⚙️ Set Stakeholder Email' (line 1044), `const STAKEHOLDER_EMAIL = '<redacted>';`, connects to '🧪 Build Preview Email + Sample PDF' and then '📧 Send Stakeholder Preview' (SMTP, production credential). None has an incoming connection or trigger.
- **Impact:** They never run on the schedule or the webhook. Using 'Execute step' on them in the editor sends a test email from the production mailbox to an external address. Only synthetic data is included, but the nodes add confusion, and the preview template already drifts from the real one (it adds a viewport meta tag).
- **Recommendation:** Delete these nodes, or move them to a separate manual 'Email preview' workflow that renders the same shared template, with the recipient taken from env.
- **Verifier:** '⚙️ Set Stakeholder Email' has no incoming connection. It chains to '🧪 Build Preview Email + Sample PDF' and then '📧 Send Stakeholder Preview', which uses the same 'SMTP account' credential as the production reminder. There is a hard-coded external recipient in the jsCode constant STAKEHOLDER_EMAIL (<redacted>). The preview HTML adds a viewport meta tag that the live template lacks.


---

## WF-DEL-X: n8n delete workflow + cross-system contracts

### How it works

## How delete and the CRM/n8n contracts work today

**Delete v4 (`CRM Delete Main Invoice v4 - Original Webhook Path`, 21 nodes, path `POST /webhook/invoice-delete-everywhere`, responseMode=responseNode).** Here is the order of nodes:
1. `Prepare Delete Request` compares the header `x-crm-token` (or `body.token`) to `$env.N8N_WEBHOOK_TOKEN` using a plain `!==`.
2. It then requires `body.invoice_number` (or `invoiceNumber`) to be equal to `body.confirm`. The value must match `/^[A-Za-z0-9._-]+$/`.
3. It builds a SELECT on `invoices`, matching on `lower(btrim(invoice_number))`.
4. `Load Main Invoice` runs the query (alwaysOutputData). `Resolve Main Invoice` returns 404 when no row is found and works out the customer and central Drive IDs from `drive_file_id`/`drive_file_url` and `central_drive_file_id`/`central_drive_file_url`.
5. `Delete Customer Drive File`, then `Delete Central Archive File` (googleDrive v3 deleteFile, continueOnFail). Any error returns 502 straight away.
6. `Build Main DB Delete` builds one statement with three CTEs. It deletes from `invoices`, from `invoice_processing_locks` (by invoice_number), and from `invoice_pending_reviews` (by `payload->>'invoice_number'`). All three use case-insensitive matching.
7. `Build Delete Response` returns 200 with `{ok:true, invoice_number, id, customer_drive_deleted, central_archive_deleted, database_deleted, processing_locks_deleted, pending_reviews_deleted}`. If no row was deleted it returns 409.

Gaps:
- The `status` field is selected but never checked, so the workflow itself does not stop a paid invoice from being deleted.
- `mollie_payment_id` is selected but never used. The payment link stays live after delete.
- Nothing is written to an audit record.
- `telegram_invoice_upload_pending` is not touched. None of the three exports reference that table.
- Drive and DB are not one transaction, and no tombstone is written. If the DB step fails after the Drive files are trashed, n8n returns a generic error.

**Contract matrix**

| # | Caller | URL (env → fallback) | Auth header | Payload | Receiver in exports | Success check vs receiver |
|---|---|---|---|---|---|---|
| A | `lib/n8n.ts:25` callReminderAction (from `app/api/actions/route.ts:207`) | `N8N_BASE_URL`+`/webhook/invoice-reminder-action` | `X-Reminder-Secret`=`REMINDER_WEBHOOK_SECRET` | action, invoice_number, action_token, callback_chat_id=null, callback_from_user_id=null | Reminder `🌐 Reminder Action Webhook` (no responseMode → onReceived). Parsed by `🧾 Parse Reminder Action` (secret ≥16 chars, exact match) | `response.ok` is always 200 ("workflow started"), even when the secret is wrong. The CRM then polls the DB for 45s and may return a 202 "processing" response that never resolves |
| B | Main `🔗 Forward Reminder Action` (n8n→n8n) | `$env.WEBHOOK_URL`, else a hard-coded host, + `/webhook/invoice-reminder-action` | same header, same env var, trimmed, length ≥16 | same fields plus the real callback chat and user IDs | same as A | Matches A. `🧪 Check Reminder Bridge Result` only catches transport/HTTP errors. A secret mismatch shows up only as a Telegram message from `⚠️ Telegram: Invalid Reminder Action` |
| C | `lib/n8n.ts:50-71` callDeleteInvoice (from `app/api/invoices/[invoiceNumber]/route.ts:58`) | `N8N_DELETE_INVOICE_WEBHOOK_URL` → `N8N_BASE_URL`+`/webhook/crm-delete-invoice` (.env.example:14 also uses `crm-delete-invoice`) | `X-CRM-Token`=`N8N_WEBHOOK_TOKEN`, falling back to `REMINDER_WEBHOOK_SECRET` | invoice_number, confirm | v4 listens on `invoice-delete-everywhere`. **No receiver for `crm-delete-invoice`** | Uses `response.ok` plus `data.error`, which fits v4. The UI reads `result.driveStatus`, which v4 never returns |
| D | `lib/delete-everywhere.ts:15-53` (Goods via `lib/tax.ts:641`, Expense via `lib/bank.ts:607`) | the same `N8N_DELETE_INVOICE_WEBHOOK_URL` (no fallback) | `X-CRM-Token`=`N8N_WEBHOOK_TOKEN` | id, route (`current`/`bank`) | **None.** v4 answers 400 "invoice_number confirmation is required" | Requires `ok:true` and fails against v4 |
| E | `app/api/tax/upload/route.ts:125-141` | `N8N_UPLOAD_WEBHOOK_URL` (.env.example:31 `invoice-crm-upload`) | `X-CRM-Token` (sent as an empty string if the env var is unset) | multipart: invoice, route, notes, source=crm, invoice_type | **None in exports** | `res.ok` only |
| F | Main `💳 Mollie: Payment Link`, Reminder `💳 Mollie: Create New Payment Link` → Mollie webhookUrl | `MOLLIE_WEBHOOK_URL` → base+`/webhook/mollie-payment-status` | Mollie (unsigned id POST) | Mollie id | **None in exports** | n/a |
| G | .env.example:19-21 admin delete URLs | `admin-delete-invoice-db-only`, `admin-delete-invoice-drive-and-db` | `DELETE_INVOICE_TOKEN` | — | **None.** No code reads these variables either | — |

**Answers to the four questions:**
1. The CRM fallback path and `.env.example` point to `/webhook/crm-delete-invoice`. v4 listens on `/webhook/invoice-delete-everywhere`. Customer delete only works if the real env value is set explicitly to the v4 path.
2. Goods/Expense delete (`{id, route}`) cannot be served by v4. It returns 400. Because both callers read the same variable, no single URL value works for both. Customer delete and Goods/Expense delete cannot both work at once.
3. The bridge sends the same header name, the same secret source, and the same body fields as the CRM. The secret contract matches. However, neither caller can see whether auth or processing succeeded, because the receiver acknowledges the request before it parses it.
4. These have no receiver in the exports: `invoice-crm-upload`, `mollie-payment-status`, `crm-delete-invoice`, the two admin-delete paths, and the old `{id, route}` delete receiver.

**DDL compared with section 7 of the context doc:**
- Neither DDL creates `invoices`. Both only `ALTER … ADD COLUMN IF NOT EXISTS`.
- The two DDLs own different columns. Main adds customer_phone, customer_folder_id, central_*, and drive_file_name. Reminder adds reminder_action_token and its `_expires_at` column.
- `sent_at` has `DEFAULT now()` in main but no default in reminder. The doc has `now()`.
- Neither DDL adds UNIQUE(invoice_number), a PK on id, a status CHECK, or an index on `lower(btrim(invoice_number))`. `🗄️ Upsert Invoice` (matchingColumns invoice_number → ON CONFLICT) needs a unique constraint that no DDL guarantees.
- `invoice_processing_locks` and `invoice_pending_reviews` match the doc exactly, plus PKs on invoice_number and review_id.
- `telegram_invoice_upload_pending` is not created, used, or cleaned up by any export.
- The only index ensured is `idx_invoices_reminder_due`, by the reminder DDL.

> **Verifier corrections to the summary:** Most of the summary matches the source: the v4 node order, the SQL, the connections, the DDL contents, the CRM callers and the env usage were all checked. Corrections:
> 
> (1) Question 1 and contract row C describe the wrong likely production state. Context doc §12.3 says v4 put the path `/webhook/invoice-delete-everywhere` back "to match the CRM request at that time". The older workflow on that path was the Goods/Expense + Sheet handler that takes `{id, route}`. So the deployed `N8N_DELETE_INVOICE_WEBHOOK_URL` most likely already points at `invoice-delete-everywhere`. If so, customer delete probably works today and Goods/Expense delete is the feature that is broken (WF-DEL-X-02). The `crm-delete-invoice` value is wrong only in the fallback in `lib/n8n.ts:54` and in `.env.example:14`.
> 
> (2) Row G overstates the admin-delete variables. `.env.example:17-18` documents them as optional admin utilities that the CRM UI does not use, for manual Postman cleanup with `DELETE_INVOICE_TOKEN`. They are documented on purpose, and nothing shows the endpoints are unauthenticated.
> 
> (3) Row A says the 202 "never resolves". The UI (`app/actions.tsx:62-76`) polls `/api/actions` for at most 20s for `paid`, then reloads the page. For `resend`/`snooze` it reloads after 2.5s. It does not keep checking indefinitely, but the "will keep checking automatically" message is misleading.
> 
> (4) In the main workflow, the central-archive copy runs right after the Drive upload. That is before `Valid Total?`, `Paid Upfront?` and Mollie, not after Mollie as the X-14 evidence chain implies. The conclusion (Drive files and the Mollie link exist before the upsert) still holds.
> 
> (5) Minor: `🧱 Ensure Invoice Schema + Locks` is a postgres v2.4 node, not v2.6.
> 
> (6) A Drive file deletion is recoverable for about 30 days only because googleDrive v3 `deleteFile` moves the file to trash by default. This also means a retry after a partial failure works: trashing an already-trashed file succeeds. That softens part of WF-DEL-X-05.

### Findings

#### WF-DEL-X-02 · HIGH · confirmed · effort M
**Goods/Expense delete ({id, route}) shares the same env URL but v4 rejects that payload, so the two delete features cannot work at the same time** (contract-mismatch)

- **Evidence:** lib/delete-everywhere.ts:19-20 `process.env.N8N_DELETE_INVOICE_WEBHOOK_URL` and :50-53 `body: JSON.stringify({ id, route })`; v4 `Prepare Delete Request`: `if (!invoiceNumber || confirm !== invoiceNumber) { ... statusCode: 400, error: 'invoice_number confirmation is required'`.
- **Impact:** When N8N_DELETE_INVOICE_WEBHOOK_URL points at v4 so that customer delete works, every Goods/Expense delete (deleteTaxInvoice, deleteBankInvoice, and the list and detail server actions) throws 'invoice_number confirmation is required' and the server action fails. When it points anywhere else, customer delete breaks. n8n will not activate two workflows on the same path and method, so the old {id, route} receiver (its `sheet_deleted` result type is still in delete-everywhere.ts) cannot run beside v4 on `invoice-delete-everywhere`.
- **Recommendation:** Split the contracts. Use separate env vars and separate webhook paths, e.g. `/webhook/crm-delete-customer-invoice` for `{invoice_number, confirm}` and `/webhook/crm-delete-tax-record` for `{id, route}`, each with its own workflow and a response that includes `ok`. Alternatively, make one router workflow branch on `route` vs `invoice_number`. Export and commit the Goods/Expense delete workflow, which is currently missing. Add a startup or health check that sends a dry-run (`?dry_run=1`) to each path.
- **Verifier:** Verified. `lib/delete-everywhere.ts:19-20` reads the same `N8N_DELETE_INVOICE_WEBHOOK_URL` and `:50-53` posts `{id, route}`. With a valid token, `Prepare Delete Request` in v4 returns 400 'invoice_number confirmation is required', and `deleteInvoiceEverywhere` throws `result.error`. The callers are `lib/tax.ts:641` and `lib/bank.ts:607`, used from `app/tax/invoices/actions.ts`, `app/tax/invoices/[id]/actions.ts`, `app/bank/actions.ts` and `app/bank/[id]/actions.ts`. Context doc §12.3 says the older receiver on `invoice-delete-everywhere` was the Goods/Expense/Sheet flow, so v4 taking over that path very likely broke Goods/Expense delete in production. This is stronger than the reviewer framed it.

#### WF-DEL-X-01 · MEDIUM · partially-correct · effort S
**Customer-invoice delete URL points to a path with no receiver (crm-delete-invoice vs invoice-delete-everywhere)** (contract-mismatch)

- **Evidence:** lib/n8n.ts:54 `const url = directUrl || (baseUrl ? `${baseUrl}/webhook/crm-delete-invoice` : '')`; .env.example:14 `N8N_DELETE_INVOICE_WEBHOOK_URL=.../webhook/crm-delete-invoice`; delete v4 node `CRM Delete Webhook` parameters `"path": "invoice-delete-everywhere"`.
- **Impact:** If the deployment follows .env.example or relies on the fallback, every customer-invoice Delete in the CRM reaches an n8n path that has no receiver in the provided exports. The result is a 404, which shows up as a 500 'n8n delete failed: 404'. It may also hit some unrelated legacy workflow that interprets `{invoice_number, confirm}` differently. Delete only works if someone has overridden the env var with the v4 path by hand, and nothing in the repo records that.
- **Recommendation:** Pick one canonical path. Give customer delete its own variable (e.g. N8N_CUSTOMER_DELETE_WEBHOOK_URL) with a fallback of `/webhook/invoice-delete-everywhere`. Update .env.example and the health route, which today reports `hasDeleteInvoiceWebhook` as true even when only N8N_BASE_URL is set. Commit the active delete workflow export next to the CRM so the path is version-controlled.
- **Verifier:** The facts are verified. `lib/n8n.ts:54` falls back to `/webhook/crm-delete-invoice`. `.env.example:14` uses `crm-delete-invoice`. The v4 `CRM Delete Webhook` path is `invoice-delete-everywhere`. Nothing in the repo references `invoice-delete-everywhere`. `/api/health` line 16 reports `hasDeleteInvoiceWebhook` as true when only `N8N_BASE_URL` is set. Critical is too high, though. Context doc §12.3 says v4 put `invoice-delete-everywhere` back to match what the CRM was already requesting, so the live env var most likely already points there. The concrete defect is a wrong fallback and wrong example config, which breaks new deployments and misleads operators. It is most likely not an outage today.

#### WF-DEL-X-03 · MEDIUM · confirmed · effort S
**Delete workflow does not block paid invoices server-side, and the check-then-delete is racy** (data-integrity)

- **Evidence:** `Prepare Delete Request` SELECTs `status` but no node checks it. `Build Main DB Delete`: `DELETE FROM invoices WHERE lower(btrim(invoice_number::text)) = lower(btrim('${safeInvoice}'))` has no status predicate. The only guard is CRM route.ts:54 `if (String(row.status || '').toLowerCase() === 'paid')`.
- **Impact:** Anyone holding N8N_WEBHOOK_TOKEN (Postman, a leaked token, the shared upload token) can delete paid invoices, along with their Drive PDFs, which accounting needs. Even from the CRM there is a window between the CRM status check and the DB delete, which runs after two Drive calls. If the invoice is marked paid in that window (Telegram 'paid' button, a future Mollie status webhook), it is still deleted.
- **Recommendation:** In `Resolve Main Invoice`, return 409 when status is 'paid' (or anything other than pending/draft). Add `AND lower(coalesce(status,'')) <> 'paid'` to the DELETE, and make `Build Delete Response` report 409 'became paid during delete' when nothing was deleted. Better still, claim the row first (`UPDATE invoices SET status='deleting' WHERE ... AND status='pending' RETURNING *`) before touching Drive.
- **Verifier:** Verified. v4 SELECTs `status` but no node checks it, and the DELETE CTE has no status predicate. The only guard is `route.ts:54` in the CRM. The same `N8N_WEBHOOK_TOKEN` is also sent by `app/api/tax/upload/route.ts`. Downgraded to medium for three reasons: exploiting it needs the n8n token, the CRM path is guarded, the race window between the CRM check and the DB delete (two Drive calls) is narrow, and the Drive files only go to trash. It is still a worthwhile defence-in-depth fix.

#### WF-DEL-X-04 · MEDIUM · confirmed · effort S
**Mollie payment link is not archived when an invoice is deleted** (bug)

- **Evidence:** v4 `Prepare Delete Request` SELECTs `mollie_payment_id`, but no v4 node uses it (no HTTP Request node exists in v4). The reminder workflow already has the pattern: `💳 Mollie: Archive Paid Link` PATCH `https://api.mollie.com/v2/payment-links/' + $json.mollie_payment_id` with `{ archived: true }`.
- **Impact:** The customer still has the email with a live payment link (expiresAt is 90 days out). They can pay an invoice that no longer exists in the CRM. Money then arrives with no invoice row to reconcile against, and the payment-status receiver is absent from the exports anyway (WF-DEL-X-09). Refunding or matching has to be done by hand.
- **Recommendation:** Before the DB delete, when mollie_payment_id is set, PATCH /v2/payment-links/{id} {archived:true}. First GET it: if the link already has a paid payment, abort with 409 'paid in Mollie'. Treat 404 from Mollie as already gone. Record `mollie_link_archived` in the response and in the audit row.
- **Verifier:** Verified. `mollie_payment_id` is selected in `sql_lookup`, but v4 has no HTTP Request node and nothing uses the value. The main `💳 Mollie: Payment Link` creates links with `expiresAt` +90 days and `reusable:false`. The reminder `💳 Mollie: Archive Paid Link` already PATCHes `{archived:true}`. Only non-paid invoices can be deleted from the CRM, so the link is live at delete time. The impact is a reconciliation or refund problem, not lost money, so medium fits better than high.

#### WF-DEL-X-05 · MEDIUM · partially-correct · effort M
**Drive-first delete has no tombstone, treats a missing file as fatal, and hides partial state** (reliability)

- **Evidence:** Connections: `Customer Drive Delete OK? [1] -> Respond Drive Error`, then `Central Delete OK? [1] -> Respond Drive Error`. `Check Customer Drive Delete`: `if (errorText) { ... statusCode: 502, error: 'Customer Drive delete failed'`. `Delete Main DB Record` has no continueOnFail and there is no error branch.
- **Impact:** (a) If the PDF was already removed or moved, or permissions changed, Drive returns an error, the workflow answers 502, and the invoice can never be deleted from the CRM. (b) If the customer copy is trashed and then the central copy fails, the reply is 502 with no indication that the customer copy is gone. The DB row stays live, and reminders keep pointing to a trashed PDF. (c) If the Postgres delete fails after both Drive deletes, n8n returns a generic workflow error with no structured body, the row remains, and the files are trashed. Note: googleDrive v3 deleteFile with default options moves files to trash rather than deleting them permanently, so they can be recovered for about 30 days. The response still says 'deleted'.
- **Recommendation:** Reorder the steps: (1) mark the row `status='deleting'` (or set `deleted_at`) and stop reminders, (2) archive the Mollie link, (3) trash the Drive files, treating 404/notFound as success, (4) hard-delete the row or keep it as a soft-deleted tombstone. Always return a per-step result object (`customer_drive: trashed|missing|failed`, `central_drive`, `mollie`, `db`) with 207/502 on partial failure, so a retry is idempotent and resumes. Add an error-workflow or Error Trigger that sends a Telegram alert to the admin.
- **Verifier:** Verified. Both Drive-check false branches go to `Respond Drive Error` (502, built from `{...source}`). `Delete Main DB Record` has no continueOnFail and no error branch. There is no tombstone. Weaker points: 'moved' files keep their ID, so deleting them still works. A retry after a partial failure succeeds because files were only trashed, and trashing again succeeds. Reminders can still download trashed files by ID. The real cases left are a permanently removed file or a permission change, which make the invoice undeletable, and a DB failure after the Drive steps, which leaves a generic n8n error. The response says 'deleted' when the files were only trashed.

#### WF-DEL-X-06 · MEDIUM · confirmed · effort M
**No audit trail for deletions** (feature-gap)

- **Evidence:** No v4 node writes any log or notification. `Build Delete Response` only returns JSON. CRM route.ts:58-64 returns the result and persists nothing. The context doc §13.2 confirms there is one shared admin session and no per-user identity.
- **Impact:** Once a row is deleted, there is no record of the invoice (customer, amount, Mollie link, Drive IDs), who deleted it, when, or from where (CRM vs Postman). This is a bookkeeping problem for a financial record. A mistaken deletion cannot be reconstructed except from n8n execution history, which may be pruned.
- **Recommendation:** Create `invoice_deletions(id bigserial, invoice_number, deleted_at timestamptz default now(), source text, actor text, row_snapshot jsonb, drive_result jsonb, mollie_result jsonb)`. Insert into it in the same SQL statement as the DELETE (`INSERT ... SELECT to_jsonb(d) FROM deleted_invoice d`). Pass `actor`/`source` from the CRM in the payload, and send a Telegram notice to ADMIN_CHAT_ID. Consider soft delete (`deleted_at`) for customer invoices instead of hard delete.
- **Verifier:** Verified. No v4 node writes an audit row or sends a notification; `Build Delete Response` only returns JSON. The CRM route persists nothing. The CRM uses a single shared admin session (`.env.example` 'single admin'; context doc §13.2). Only n8n execution history preserves what was deleted.

#### WF-DEL-X-08 · MEDIUM · confirmed · effort S
**Invoice-number whitelist makes some real invoices undeletable, and the workflow uses string-built SQL** (bug)

- **Evidence:** `Prepare Delete Request`: `if (!/^[A-Za-z0-9._-]+$/.test(invoiceNumber)) { ... error: 'Invalid invoice_number'`. The main workflow does not restrict invoice_number formats from OCR, and the reminder callback parser explicitly allows `|` within numbers (`parts.slice(2,-1).join('|')`).
- **Impact:** Invoices numbered like '2024/001', 'F 1023', or 'INV#12' are stored by the main workflow but cannot be deleted: the request returns 400, which the CRM shows as a 500. The regex exists only because the SQL is built by string interpolation.
- **Recommendation:** Use Postgres node query parameters (`$1` with queryReplacement), which v2.6 supports, in both `Load Main Invoice` and `Delete Main DB Record`. Then drop the regex and keep only a length limit. Apply the same change to other string-built SQL (reminder `Parse Reminder Action`, `Build Claim Reminder Action SQL`).
- **Verifier:** Verified. `Prepare Delete Request` enforces `/^[A-Za-z0-9._-]+$/` and returns 400 'Invalid invoice_number'. The main `Parse & Validate` keeps whatever the LLM extracted (`String(inv.invoice_number)`) with no format restriction, and `Parse Reminder Callback` explicitly supports `|` in numbers. Numbers like '2024/001' or 'F 1023' are stored but cannot be deleted. The CRM maps the 400 to a 500. Parameterized queries via `queryReplacement` are the right fix.

#### WF-DEL-X-09 · MEDIUM · partially-correct · effort M
**Referenced webhooks with no receiver in the exports: Mollie status, CRM upload, admin deletes** (feature-gap)

- **Evidence:** Main `💳 Mollie: Payment Link` and reminder `💳 Mollie: Create New Payment Link` both set `webhookUrl: $env.MOLLIE_WEBHOOK_URL || (base + '/webhook/mollie-payment-status')`. .env.example:31 `N8N_UPLOAD_WEBHOOK_URL=.../webhook/invoice-crm-upload`. .env.example:19-21 admin-delete URLs and DELETE_INVOICE_TOKEN. Grep shows no code reads DELETE_INVOICE_TOKEN or N8N_ADMIN_*.
- **Impact:** Nothing visible to the CRM marks an invoice paid when the customer pays through Mollie. Unless an unexported workflow exists, invoices stay 'pending' and the reminder workflow keeps nagging paying customers. Upload success in the CRM (route.ts:141 `if (!res.ok)`) means only that n8n accepted the request, and the processing contract cannot be reviewed. Dead admin variables suggest unauthenticated or legacy destructive endpoints may still be active in n8n.
- **Recommendation:** Export and commit the Mollie status workflow and the Goods/Expense upload workflow, and review them, including fetching the payment by id from the Mollie API rather than trusting the POST body, idempotency, and refunds. In n8n, list every active webhook path and deactivate the admin-delete ones, or document them. Remove the unused variables from .env.example. Add a contract test that lists the required webhook paths.
- **Verifier:** Verified. Both Mollie nodes set `webhookUrl` to `$env.MOLLIE_WEBHOOK_URL || base+'/webhook/mollie-payment-status'`, and no export contains that receiver or an `invoice-crm-upload` receiver. No code reads `DELETE_INVOICE_TOKEN` or `N8N_ADMIN_*`. Overstated parts: `.env.example:17-18` documents the admin URLs as intentional manual Postman utilities, so calling them 'dead' and possibly unauthenticated is speculation. The claim that nothing marks invoices paid is unverifiable, since the receiver may simply not have been exported. This is an evidence gap worth closing, not a demonstrated high-severity defect.

#### WF-DEL-X-10 · MEDIUM · confirmed · effort M
**Reminder webhook acknowledges before auth and processing, so CRM and bridge success checks are meaningless** (contract-mismatch)

- **Evidence:** Reminder `🌐 Reminder Action Webhook` parameters `{"httpMethod":"POST","path":"invoice-reminder-action","options":{}}` (default responseMode onReceived). lib/n8n.ts:43 `if (!response.ok) throw`. Main `🧪 Check Reminder Bridge Result` checks only `cur.error` / `statusCode >= 400`. app/api/actions/route.ts:223-237 returns 202 'still processing'.
- **Impact:** A wrong or rotated REMINDER_WEBHOOK_SECRET, an invalid action, or a blocked token claim all return HTTP 200 to the CRM. The CRM then holds the request for up to 45s polling the DB (ACTION_CONFIRM_TIMEOUT_MS) and replies 202 'processing', and the UI keeps checking indefinitely. The real reason only appears as a Telegram message to ADMIN_CHAT_ID, because callback_chat_id is null. The 45s held request can also hit reverse-proxy timeouts.
- **Recommendation:** Add a `Respond to Webhook` node and set responseMode=responseNode. Respond 401/400 right after `✅ Valid Reminder Action?`, 409 with `action_block_reason` after `✅ Reminder Action Claimed?`, and 202 `{accepted:true}` once claimed. In the CRM, map 401/409 to clear messages and stop polling. For the main→reminder bridge, consider an Execute Workflow call or an internal URL instead of the public URL with a hard-coded host fallback.
- **Verifier:** Verified. `🌐 Reminder Action Webhook` has no `responseMode`, so n8n uses the default (onReceived). `Parse Reminder Action` checks the secret after the ack. `🧪 Check Reminder Bridge Result` only catches transport errors or statusCode >= 400. `app/api/actions/route.ts` polls the DB for 45s (`ACTION_CONFIRM_TIMEOUT_MS`) and then returns 202. A wrong secret only shows up through `⚠️ Telegram: Invalid Reminder Action` sent to `ADMIN_CHAT_ID`. Correction: the UI does not keep checking indefinitely. It polls for at most 20s for 'paid' and then reloads the page (`app/actions.tsx:62-76`).

#### WF-DEL-X-11 · MEDIUM · confirmed · effort S
**Webhook token handling: plain compare, token fallback mismatch, one shared destructive token, secrets kept in execution data** (security)

- **Evidence:** v4 `Prepare Delete Request`: `headers['x-crm-token'] ?? headers['X-CRM-Token'] ?? body.token` and `if (token !== expected)`, where expected is `$env.N8N_WEBHOOK_TOKEN` only. lib/n8n.ts:53 `process.env.N8N_WEBHOOK_TOKEN || process.env.REMINDER_WEBHOOK_SECRET`. tax/upload/route.ts:133-136 sends the same `N8N_WEBHOOK_TOKEN` (or '').
- **Impact:** (a) If the CRM has no N8N_WEBHOOK_TOKEN, it sends the reminder secret, which v4 rejects with 401, while /api/health reports `hasN8nWebhookToken: true`. (b) The same token allows uploads and irreversible deletes, so leaking it from any upload integration gives delete rights. (c) Webhook node output includes request headers, so tokens are stored in n8n execution history for every run. (d) The `!==` comparison is not constant-time (low practical risk over the network).
- **Recommendation:** Use the Webhook node's built-in Header Auth credential so that a rejected request never starts an execution, or at least delete `headers` from the item right after validation. Issue separate secrets per capability (upload, customer-delete, tax-delete, reminder). Remove the REMINDER_WEBHOOK_SECRET fallback in callDeleteInvoice and make the health route report each variable exactly. Drop the `body.token` option.
- **Verifier:** Verified. v4 compares with `token !== expected`, where expected is `$env.N8N_WEBHOOK_TOKEN` only, and also accepts `body.token`. `lib/n8n.ts:53` falls back to `REMINDER_WEBHOOK_SECRET`. `/api/health:17` reports true when either one is set. The upload route sends `N8N_WEBHOOK_TOKEN || ''`. Point (a) only fails if the n8n token differs from the reminder secret, which is likely but conditional. Point (c), headers kept in execution data, depends on the n8n execution-saving settings; the default saves them.

#### WF-DEL-X-12 · MEDIUM · confirmed · effort M
**Schema DDL drift: no CREATE TABLE invoices, no UNIQUE(invoice_number), split column ownership, sent_at default disagreement** (maintainability)

- **Evidence:** Main `🧱 Ensure Invoice Schema + Locks` begins with `ALTER TABLE invoices ADD COLUMN IF NOT EXISTS sent_at TIMESTAMPTZ DEFAULT now(), ...`. Reminder `🧱 Ensure Reminder Columns` has `ADD COLUMN IF NOT EXISTS sent_at TIMESTAMPTZ,` (no default) plus `reminder_action_token`. Context doc §7.1 lists 37 columns, including id, created_at, updated_at, admin_notes, last_reminder_sent_at, mollie_checkout, customer_code, that no DDL creates.
- **Impact:** A fresh database cannot be bootstrapped from the workflows. `🗄️ Upsert Invoice` (ON CONFLICT invoice_number) fails with 42P10 unless a unique constraint was created by hand somewhere. Which workflow runs first decides whether sent_at has a default. The delete lookup needs central_drive_file_id, customer_folder_id, and drive_file_name, which only the main DDL adds. The CRM actions need reminder_action_token, which only the reminder DDL adds. There is no status CHECK, no updated_at trigger, and no expression index for the delete lookup. `telegram_invoice_upload_pending` (§7.6) is owned by no provided workflow.
- **Recommendation:** Move DDL into one versioned SQL migration in the CRM repo (e.g. `db/migrations/001_invoices.sql`) containing the full CREATE TABLE IF NOT EXISTS for all six tables, `UNIQUE(invoice_number)`, PK(id), `CHECK (status IN ('pending','paid','deleting',...))`, an updated_at trigger, and the reminder index. Replace both 'Ensure' nodes with a cheap version check, or remove them.
- **Verifier:** Verified. Neither DDL creates `invoices`. The main DDL adds `sent_at` with `DEFAULT now()`; the reminder DDL adds it with no default. Column ownership is split as described: `reminder_action_token*` is reminder-only, and `customer_folder_id`, `central_*` and `drive_file_name` are main-only. There is no UNIQUE, PK, CHECK or expression index. Context doc §7.1 lists 37 columns, including `id`, `created_at`, `updated_at`, `admin_notes`, `last_reminder_sent_at`, `mollie_checkout` and `customer_code`, which no DDL creates. Context doc §7.6 lists `telegram_invoice_upload_pending`, and none of the three exports reference it. The live risk is bootstrapping a fresh or staging DB; production probably has the unique constraint already, because the upsert works.

#### WF-DEL-X-13 · MEDIUM · confirmed · effort S
**Main workflow runs ALTER TABLE invoices on every Telegram update** (performance)

- **Evidence:** Connections: `✅ Telegram Sender Allowed? [0] -> 🧱 Ensure Invoice Schema + Locks -> 🔁 Restore Telegram Input After Schema`. The node runs `ALTER TABLE invoices ADD COLUMN IF NOT EXISTS ...` (16 columns) plus two CREATE TABLEs and two DELETEs.
- **Impact:** ALTER TABLE takes an ACCESS EXCLUSIVE lock on `invoices` even when every column already exists. Each Telegram message or button press, including approvals and reminder callbacks, briefly blocks CRM reads, the reminder polling in /api/actions, and the delete workflow. If a long CRM or report query is running, the ALTER waits, and every later query on invoices queues behind it, stalling the CRM.
- **Recommendation:** Run the schema migration once (deploy-time migration or manual trigger). In the hot path, replace it with the lock and review cleanup DELETEs only, or with a `SELECT 1 FROM information_schema.columns ...` guard. Move expired-lock and review cleanup to a scheduled job.
- **Verifier:** Verified. `✅ Telegram Sender Allowed?[0] -> 🧱 Ensure Invoice Schema + Locks -> 🔁 Restore Telegram Input After Schema -> 🔀 Is Reminder Callback?`. So every allowed Telegram update, including approval and reminder callbacks, runs `ALTER TABLE invoices ADD COLUMN IF NOT EXISTS` (16 columns), two CREATE TABLE IF NOT EXISTS and two DELETEs. PostgreSQL takes the ACCESS EXCLUSIVE lock before evaluating IF NOT EXISTS. The node is postgres v2.4.

#### WF-DEL-X-14 · MEDIUM · confirmed · effort L
**Orphan Drive files and Mollie links when the main workflow fails after side effects, and the delete workflow cannot clean them** (reliability)

- **Evidence:** Main connections: `💰 Paid Upfront? [1] -> 💳 Mollie: Payment Link` ... `✅ Central Archive OK?` ... `✅ Email Sent OK? [0] -> 🗄️ Upsert Invoice`; `✅ DB Upsert OK? [1] -> 📣 Build DB Failure Telegram`. v4 `Resolve Main Invoice` returns 404 when there is no DB row: `was not found in main table invoices`.
- **Impact:** When the email or DB upsert fails, the Drive customer copy, the central archive copy, and a live 90-day Mollie link already exist, but no `invoices` row does. The CRM never shows them, v4 deletes are driven only by the DB row so they cannot be removed, and the next duplicate check (real_duplicate requires a row with drive_file_id) lets a re-upload create a second set.
- **Recommendation:** Write the `invoices` row early with status 'draft'/'processing' and fill in Drive and Mollie IDs as each step succeeds, so delete and cleanup can always find what was created. Alternatively, add compensation branches on the failure paths that archive the Mollie link and trash the Drive copies. Have v4 accept `status in ('draft','processing','pending')`.
- **Verifier:** Verified. The Drive upload and central archive copy run first, then `Valid Total?`, then the Mollie link, then email, then `🗄️ Upsert Invoice` (gated by `✅ Email Sent OK?[0]`). Every failure branch (Email, Mollie, DB, Drive, Manual Review) only sends Telegram and releases the processing lock; there is no compensation and the main workflow never archives anything. The `real_duplicate` check requires an existing row with a `drive_file_id`/`url`, so a re-upload creates a second set of files and a second link. v4 returns 404 when there is no row. The reviewer's evidence chain lists the step order slightly wrong (the central archive copy comes before Mollie), but the conclusion holds.

#### WF-DEL-X-07 · LOW · partially-correct · effort S
**Case-insensitive delete can remove several rows, and its semantics differ from the CRM and the upsert; no UNIQUE(invoice_number) is ensured** (data-integrity)

- **Evidence:** `Build Main DB Delete`: `WHERE lower(btrim(invoice_number::text)) = lower(btrim('${safeInvoice}'))` with no LIMIT. Lookup uses the same expression with `LIMIT 1` and no ORDER BY. CRM route.ts lookup: `WHERE invoice_number = $1`. Main `🗄️ Upsert Invoice` matchingColumns `["invoice_number"]` (exact match). `🧱 Ensure Invoice Schema + Locks` creates no unique index.
- **Impact:** Suppose rows 'INV-1' and 'inv-1 ' (or a trailing-space variant) both exist, which is possible because extracted invoice numbers are not normalised. The CRM checks one row for paid, n8n may load the other row's Drive files, and the DELETE removes both rows, including a paid one. The response reports only the first id.
- **Recommendation:** Normalise invoice_number on write (btrim, and decide on a case policy). After deduplicating existing rows, add `CREATE UNIQUE INDEX IF NOT EXISTS invoices_invoice_number_uq ON invoices (invoice_number)` and optionally a unique index on `lower(btrim(invoice_number))`. In the delete workflow, delete by the `id` returned from the lookup (`WHERE id = $1`), not by the expression.
- **Verifier:** The code facts are verified. The DELETE matches on `lower(btrim())` with no LIMIT, and the lookup uses LIMIT 1 with no ORDER BY. The CRM matches `invoice_number = $1` exactly. `Parse & Validate` stores `String(inv.invoice_number)` without trimming. However, `🗄️ Upsert Invoice` (n8n Postgres upsert, which uses ON CONFLICT on `invoice_number`) only works if an exact unique constraint exists. So production almost certainly prevents exact duplicates already. Only case or whitespace variants of the same number could collide, which is an unlikely edge case. Deleting by the looked-up `id` is still the right fix.

#### WF-DEL-X-15 · LOW · confirmed · effort S
**Delete response and error mapping do not match the CRM UI** (ux)

- **Evidence:** app/actions.tsx:108 `const driveStatus = data.result?.driveStatus;` (v4 returns `customer_drive_deleted`/`central_archive_deleted`). route.ts:66 `{ status: 500 }` for every thrown error. lib/n8n.ts:60 fetch has no timeout/AbortSignal. v4 error responses spread the whole invoice row (`{...source, ok:false, ...}`).
- **Impact:** The 'No Drive file was linked' message never appears. 401 (bad token), 404 (already deleted), 409 (paid or race), and 502 (Drive) all reach the operator as a generic 500. A hung Drive call keeps the CRM request open indefinitely. Error bodies echo customer email, Drive URLs, and the Mollie id to the caller.
- **Recommendation:** Pass the upstream status through (404→404, 409→409, 401→502 with 'n8n auth misconfigured'). Show per-step results from WF-DEL-X-05 in the UI. Add `AbortSignal.timeout(60000)` to all n8n fetches. Have v4 return only `{ok, error, step, invoice_number}` on failure.
- **Verifier:** Verified. `app/actions.tsx:108` reads `data.result?.driveStatus`, which v4 never returns. `route.ts:66` maps every error to 500. The `fetch` at `lib/n8n.ts:60` has no timeout or AbortSignal. `Check Customer Drive Delete` and `Check Central Archive Delete` spread `...source` (the full invoice row) into the 502 body. That body goes back to the CRM server, which only shows `data.error`, so the data exposure is limited.

#### WF-DEL-X-16 · LOW · confirmed · effort S
**Cleanup scope: telegram_invoice_upload_pending is ignored, and pending-review and lock cleanup can hit in-flight work** (data-integrity)

- **Evidence:** `Build Main DB Delete` deletes from `invoice_processing_locks` and from `invoice_pending_reviews WHERE ... payload->>'invoice_number' = ...`. No reference to `telegram_invoice_upload_pending` exists in any export. Main `🧱 Build Save Pending Review SQL` stores the whole item as payload.
- **Impact:** Stale upload-pending rows for a deleted invoice remain. Conversely, an operator who re-uploads a corrected PDF with the same number while the review is pending, then deletes the old invoice, also deletes the new pending review and that run's processing lock. The approval button then says 'Pending invoice not found', and two runs can process the same number at once.
- **Recommendation:** Delete only locks and reviews created before the target invoice's `created_at`/`sent_at`, or skip active locks (`locked_until > now()`) and return 409 'invoice is being processed'. Decide who owns `telegram_invoice_upload_pending` and add its cleanup to that workflow.
- **Verifier:** Verified. `Build Main DB Delete` deletes locks by number and reviews by `payload->>'invoice_number'`, with no age or activity filter. None of the exports reference `telegram_invoice_upload_pending`. The scenario is plausible: the duplicate check and lock only run after approval (`♻️ Use Approved Invoice -> 🧾 Build Existing Invoice Check`), so a pending review for a re-upload with the same number would be wiped by the delete. It is still a rare edge case.

#### WF-DEL-X-17 · LOW · confirmed · effort S
**Hard-coded Drive folder IDs, operator email, and n8n host in workflows and .env.example** (maintainability)

- **Evidence:** Main `➕ Drive: Create Customer Folder` jsonBody `parents: ['<redacted>']`. Main `☁️ Drive: Copy to Central Archive`, `🗃️ Prepare Record`, and `🗃️ Prepare Paid Record` use the fallback `$env.CENTRAL_INVOICE_FOLDER_ID || '<redacted>'`. .env.example:36 `CENTRAL_INVOICE_FOLDER_ID=<redacted>`. Reminder `🧾 Get Due Pending Invoices` has `IS DISTINCT FROM '<redacted email>'`. `🔗 Forward Reminder Action` and both Mollie nodes fall back to a hard-coded production n8n host.
- **Impact:** Importing these workflows into staging writes into production Drive folders, makes production URLs the Mollie webhook targets, and forwards reminder actions to production n8n. A real folder ID in a committed example file reveals production layout. The owner-email exclusion cannot be changed without editing SQL.
- **Recommendation:** Move these into env vars (CUSTOMER_ROOT_FOLDER_ID, CENTRAL_INVOICE_FOLDER_ID, REMINDER_EXCLUDED_EMAILS, WEBHOOK_URL) and fail closed when they are missing instead of using a production fallback. Replace real values in .env.example with placeholders.
- **Verifier:** Verified. `➕ Drive: Create Customer Folder` has a hard-coded parent folder ID <redacted>. `CENTRAL_INVOICE_FOLDER_ID || '<redacted>'` appears 6 times in the main workflow, and `.env.example:36` contains a real folder ID <redacted>. `🧾 Get Due Pending Invoices` in the reminder workflow hard-codes an excluded email <redacted>. Both Mollie nodes and `🔗 Forward Reminder Action` fall back to the hard-coded production n8n host. A Drive folder ID is not a credential on its own, so the main risk is staging writing to production, which keeps this at low.

