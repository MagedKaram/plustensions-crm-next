# Plus Tensions CRM and n8n: Improvement Plan

**Date:** 2 December 2026
**Scope:** The local CRM source (`plustensions-crm-next`, `main` at `ada4501`) and the three n8n exports in `n8n json/`: the main invoice workflow v40 (102 nodes), Reminder v3 copy "(2)" (96 nodes) and Delete Main Invoice v4 (21 nodes).
**Method:** Six independent readers covered six areas: customer invoices, security and deploy, accounting, the main workflow, the reminder workflow, and delete plus cross-system contracts. A separate verifier then re-opened the source for each area and tried to disprove every finding. 106 findings survived: 99 confirmed, 7 partially correct with corrected severity, 0 refuted. Every finding, with its evidence and the verifier's notes, is in [`review-findings.md`](review-findings.md). Finding IDs below link back to it.
**Nothing was changed:** no files except these two docs, no workflow runs, no production DB, n8n, Mollie or Telegram calls, and no real `.env` was read.

---

## 1. What the system is, as the code actually behaves

```
Telegram (photo/PDF) ──► n8n MAIN v40
   sender allow-list → schema DDL → lock → OpenRouter LLM extract → validate
   → Telegram review [Approve / Reject / Paid-upfront]   (pending review stored in DB + staticData)
   → duplicate check → Drive customer folder upload → central-archive copy
   → Mollie payment link (+90 d) → SMTP email (+ WhatsApp via Evolution API)
   → UPSERT public.invoices (only after the email succeeded) → release lock → Telegram success
   └─ also bridges reminder-button callbacks → POST /webhook/invoice-reminder-action

n8n REMINDER v3 (daily 16:31 Africa/Cairo + manual catch-up)
   pending & sent_at ≥ 7 d & next_admin_reminder_at due → arm token → Telegram prompt to submitter
   /webhook/invoice-reminder-action  (responds 200 immediately)
   → secret check → atomic token claim → resend (Mollie renew if expired → Drive PDF → SMTP → count+1)
                                        | snooze (+7 d) | paid (status=paid, archive link)

n8n DELETE v4  /webhook/invoice-delete-everywhere  {invoice_number, confirm}
   → trash customer Drive file → trash central copy → DELETE invoices + lock + pending review

CRM (Next 15.3.4, pg)
   customer invoices: reads invoices; Resend/Snooze/Paid → arms token → reminder webhook → polls DB ≤45 s
   delete → N8N_DELETE_INVOICE_WEBHOOK_URL (fallback /webhook/crm-delete-invoice)
   Goods/Expenses/Reports: invoice_records / bank_invoice_records; delete → SAME env URL with {id, route}
   upload → N8N_UPLOAD_WEBHOOK_URL (receiver not exported)
```

**Corrections to the earlier context document.** The newer files show:
- The **Telegram callback bridge exists**: the main workflow's `🔗 Forward Reminder Action` node forwards button presses to the reminder webhook.
- The **owner-email exclusion is now in the reminder export**. It is hard-coded in two places and is exact-match only (WF-REM-12).
- **Reminders are never automatic.** The daily job only asks a human on Telegram. A customer gets an email only when someone presses Resend.
- **There is still no `mollie-payment-status` receiver** in any export, so nothing in the provided material marks an invoice paid when the customer pays.

---

## 2. Top risks, in order

| # | Risk | Why it matters | Findings |
|---|---|---|---|
| 1 | **Next.js 15.3.4 / React 19.0.0 are in the affected range of the Dec-2025 React Server Components pre-auth RCE** (CVE-2025-55182 / CVE-2025-66478). `/login` is public. | Anyone on the internet could run code in the CRM container, which holds the DB URL and every webhook secret. | CRM-SEC-01 |
| 2 | **Goods/Expense delete is almost certainly broken in production.** It sends `{id, route}` to the same URL as customer delete, and the v4 receiver rejects that payload with 400. | Accounting rows cannot be deleted. A naive "fix" could delete a *customer* invoice with the same numeric id. | CRM-ACC-01, WF-DEL-X-02, CRM-INV-03 |
| 3 | **Paying through Mollie never marks the invoice paid** in any exported workflow, and Resend never asks Mollie whether the link was already paid. | Customers who paid are still chased, and paid status depends on someone clicking a button. | WF-REM-01, WF-DEL-X-09 |
| 4 | **The CRM reports "Reminder sent" when nothing was sent** if the invoice was reminded before: Date objects are compared by reference. | The operator thinks the customer was chased. | CRM-INV-01 |
| 5 | **Email is sent before the DB write.** If the upsert fails, the customer holds an invoice and a payment link that the CRM has no record of. A failed approval cannot be retried, and errors are silent (no error workflow). | Invoices are lost, double emails go out on re-upload, and payments cannot be matched. | WF-MAIN-01, WF-MAIN-04, WF-MAIN-05 |
| 6 | **A new Postgres pool on every query in production.** The `NODE_ENV` guard disables caching. | One click on an action can leave about 40 connections open, and the DB is shared with n8n, so the CRM can starve the workflows. | CRM-SEC-02, CRM-ACC-05 |
| 7 | **The supplier-email filter drops any address containing "tensions"**, which includes every *extensions* salon. | The customer email goes missing, or the wrong recipient is chosen. | WF-MAIN-03 |
| 8 | **Delete has no server-side protection**: it does not block paid invoices, leaves the Mollie link live, keeps no audit trail, and does not handle partial failure. | A paid invoice can be deleted directly through the webhook, and a deleted invoice can still be paid. | CRM-INV-04/05/06, WF-DEL-X-03..08 |

---

## 3. The plan, in phases

Effort: **S** ≈ under half a day, **M** ≈ 1–3 days, **L** ≈ a week. Every n8n change should be made in a **copy** of the workflow, tested on test invoices, then switched over. Never run two active workflows on the same webhook path.

### Phase 0: Stop the bleeding (this week, about 2–3 days in total)

| Step | Change | Where | Effort | Finding |
|---|---|---|---|---|
| 0.1 | Upgrade `next` to the latest patched 15.x (at least 15.3.6; confirm the current minimum with `npm audit` and the official advisory), plus `react`/`react-dom` to a patched 19.x. Rebuild and redeploy. **Then rotate** the DB password, `REMINDER_WEBHOOK_SECRET`, `N8N_WEBHOOK_TOKEN` and `CRM_AUTH_TOKEN`/`CRM_PASSWORD`. | package.json, Coolify env | S | CRM-SEC-01 |
| 0.2 | Cache the pg pools unconditionally (`globalThis.__crmPool ??= new Pool(...)`), reuse one pool when the URLs match, and set `application_name`, `connectionTimeoutMillis` and `statement_timeout`. Cache the `information_schema` lookup. | lib/db.ts, lib/tax.ts, lib/bank.ts, lib/schema.ts | S | CRM-SEC-02, CRM-ACC-05 |
| 0.3 | Compare timestamps by value (`getTime()`) in `actionCompleted`, and fix `lib/types.ts` (`Date \| string \| null`). | app/api/actions/route.ts | S | CRM-INV-01 |
| 0.4 | **Split the delete contracts.** Customer delete gets `N8N_CUSTOMER_DELETE_WEBHOOK_URL` → `/webhook/invoice-delete-everywhere`. Goods/Expense delete gets `N8N_ACCOUNTING_DELETE_WEBHOOK_URL` → a new path that takes `{kind, id, confirm}`. Alternatively, Goods/Expense delete can go back to a parameterized DB delete in the CRM, with n8n only trashing the Drive file. Remove the wrong `/crm-delete-invoice` fallback and fix `.env.example` and `/api/health`. | lib/n8n.ts, lib/delete-everywhere.ts, new small n8n flow | M | CRM-INV-03, CRM-ACC-01, WF-DEL-X-01/02 |
| 0.5 | Replace the `'tensions'` substring check with an exact list of supplier domains and addresses. | main `🧮 Parse & Validate` | S | WF-MAIN-03 |
| 0.6 | **Find out whether a live Mollie status workflow exists** (see §5). If none exists, build it in Phase 1. | n8n | S | WF-REM-01 |
| 0.7 | Delete the untracked debug snapshots (`crm-reminder-debug.*`, `README-REMINDER-FIX.txt`). Sanitize the hard-coded e-mail addresses in the exports, then commit them under `n8n/` so the workflows are versioned with the CRM. | repo | S | CRM-SEC-13, CRM-ACC-12 |

### Phase 1: Make the money flows correct and recoverable (1–2 weeks)

**1A. Main invoice workflow v40 → v41**
1. **Outbox / state machine.** After approval and validation, insert the `invoices` row first with `status='sending'`. Then do Drive, Mollie and email, and finish with `UPDATE … status='pending'|'paid', sent_at=now()`. If the last step fails, the row stays visible and can be reconciled. The CRM hides or flags `sending` rows. *(WF-MAIN-01, WF-DEL-X-14; M–L)*
2. **Mark the pending review consumed only at the end.** Keep it re-approvable after technical failures. *(WF-MAIN-04; S)*
3. **Add an Error Trigger workflow** for all three workflows. It sends a Telegram message to the admin and the submitter with the execution id and invoice number, and releases the processing lock. Set `retryOnFail` on OpenRouter, Telegram getFile and the DB nodes. *(WF-MAIN-04/05, WF-REM-06; S)*
4. **Validate before any side effect.** Check total and email *before* the Drive upload and Mollie. Assert that subtotal + VAT = total (±0.02). Parse dates strictly, compute `due_date` in code from the payment term, whitelist EUR, and use OpenRouter `response_format: json_schema`. *(WF-MAIN-06/08; M)*
5. **Show more in the review message**: subtotal, VAT, total, due date, the chosen email, and a ⚠️ warnings list. Make the dead "edit" decision real: let the operator reply with a corrected email or amount. *(WF-MAIN-08/09; M)*
6. **Guard the "repair missing PDF" path.** Update only the Drive columns, and never reset status, Mollie or reminders on a paid invoice. *(WF-MAIN-02; S)*
7. **Approvals authorize the person pressing the button** (`callback_query.from.id` against `ALLOWED_APPROVER_USER_IDS`), not the chat. Restrict "paid upfront" to admins. Stop replying with config hints to unknown senders. *(WF-MAIN-10; S)*
8. **Keep image invoices as images, or convert them to PDF.** Today JPEG/PNG bytes are named `.pdf`. *(WF-MAIN-07; S)*
9. Normalize `invoice_number` with `btrim` and use the same value for the lock, the duplicate check and storage. Remove the review buttons after a decision. *(WF-MAIN-13/15; S)*

**1B. Reminder workflow v3 → v4**
1. **Respond with the real result.** Switch the webhook to `responseMode: responseNode` and return `{ok, action, outcome: sent|snoozed|paid|blocked, reason}`. The CRM then shows the actual reason ("no email", "excluded", "Mollie failed", and so on) instead of polling and guessing. Also write an `invoice_events` row (see 1D). *(CRM-INV-02, WF-REM-08, WF-DEL-X-10; M)*
2. **Before every resend**, GET the Mollie payment link. If it is paid, mark the invoice paid and skip the email. Re-check `status='pending'` right before SMTP. *(WF-REM-01/11; S)*
3. When renewing a link, **archive the old link** (or reuse it if it is still active) and keep link history. *(WF-REM-02; S)*
4. **Base eligibility on `due_date`**: first prompt at `GREATEST(sent_at + 7d, due_date + grace)`. Show the due date and days overdue in the prompt and the email. *(WF-REM-04, CRM-INV-07; S)*
5. **Escalation policy.** Use staged wording (friendly → firm → final), a maximum reminder count, and stop re-prompting invoices that are blocked (no email or PDF) until the data is fixed. Optionally, a later opt-in auto-send for stage 1. *(WF-REM-09; M)*
6. Make the loop resilient: per-item errors go to an alert and the loop always continues. Use `crypto.randomBytes` for tokens. Escape HTML in emails. Format amounts in Dutch and write the subject in Dutch. Move the owner exclusion into an env list. Delete the disconnected "Stakeholder Preview" nodes. Run the cron at the business time zone. *(WF-REM-05/06/10/12/15/16; S each)*

**1C. Mollie payment-status workflow (new, unless one already exists)**
`POST /webhook/mollie-payment-status` → **never trust the body**: GET the payment from the Mollie API. Map it to the invoice by payment-link id, including historic link ids. Run `UPDATE … SET status='paid', paid_at=<mollie paidAt> WHERE status='pending'` idempotently. Handle refunds and chargebacks. Notify Telegram. *(WF-REM-01; M)*

**1D. Delete workflow v4 → v5, plus an audit trail**
Order the steps so a retry is safe: verify the token in constant time → **refuse if paid** → mark the row `deleting` → **archive the Mollie link** → trash the Drive files (treat not-found as success) → delete *by id* (or soft-delete with `deleted_at`) → return a per-step result. Record who and what in a new `invoice_events` table, which the reminder and main flows also write to. *(CRM-INV-04/05/06, WF-DEL-X-03..08/11/15/16; M)*

**1E. Schema migrations instead of DDL on every run**
Move `🧱 Ensure Invoice Schema + Locks` and `🧱 Ensure Reminder Columns` into one versioned SQL migration folder in the repo (`db/migrations/`). Add `UNIQUE (invoice_number)` (after checking for duplicates), `invoice_events`, the VAT columns (Phase 3) and a `deleted_at` column. Remove the `ALTER TABLE` statements from the hot paths. *(WF-MAIN-11, WF-REM-14, WF-DEL-X-12/13; M)*

### Phase 2: Security hardening of the CRM (about 1 week)

| Change | Effort | Finding |
|---|---|---|
| Signed, expiring session tokens (HMAC/JWT with `exp` and a `sessionVersion` for logout-everywhere). Drop the `CRM_PASSWORD`-as-cookie fallback. Set `secure` by default in production. Use timing-safe compares everywhere, including the n8n secret checks. | M | CRM-SEC-04, WF-REM-07, WF-DEL-X-11 |
| Rate-limit `/api/login` and log failed and successful logins. | S | CRM-SEC-05 |
| Fix the open redirect in `next=` (`/\host`, tab and newline bypasses). | S | CRM-SEC-03 |
| Check `Origin` on state-changing route handlers. Re-check the session inside server actions (defence in depth). | S | CRM-SEC-06/11 |
| Add security headers (CSP, frame-ancestors, HSTS, nosniff) and `poweredByHeader: false`. | S | CRM-SEC-09 |
| Dockerfile: `npm ci`, non-root user, `HEALTHCHECK`, `.dockerignore`. | S | CRM-SEC-08 |
| `/api/health`: public response shows liveness only; config flags move behind auth. Fix the README. | S | CRM-SEC-10 |
| Do not show raw DB or n8n error text to the browser; log it server-side. | S | CRM-INV-21, CRM-SEC-14 |
| Remove dead auth code (`lib/auth.ts` fails open, `loginAction`, GET `/logout`). | S | CRM-SEC-12 |
| CSV export: neutralise `= + - @` cells, mask IBAN unless explicitly requested, add filters. | S | CRM-ACC-06 |
| Upload route: size and MIME limits, a timeout, and a processing id to track. | S | CRM-ACC-11 |
| Later: named user accounts with roles (operator vs accountant vs admin) and the audit log from 1D. | L | CRM-SEC-14 |

### Phase 3: Features for operators and the accountant (2–3 weeks, can run in parallel with Phase 2)

**Collections (customer invoices)**
- **Overdue and aging.** Add a Due column with a days-overdue badge. Add KPIs for overdue count and amount, and aging buckets: not due / 1–30 / 31–60 / 61–90 / 90+. Add an "Overdue" filter and sort. *(CRM-INV-07)*
- **Invoice detail page with an activity timeline** from `invoice_events`: created, emailed, each reminder prompt, resend, snooze, paid (manual or Mollie), payment-link renewals. *(CRM-INV-12)*
- **Mark paid** with a date, method (bank, cash, Mollie) and note. *(CRM-INV-11)*
- **Customer page.** Link each customer to their invoices and add a printable statement of open items. *(CRM-INV-16)*
- Show only valid action buttons per status, sortable columns, bulk snooze/resend with confirmation, a CSV export, and a resend cooldown. *(CRM-INV-09/10/14/15)*
- Mobile card layout and accessibility fixes. *(CRM-INV-18/19)*
- **Group money by currency** everywhere and stop labelling mixed sums as EUR. *(CRM-INV-08, CRM-ACC-07)*

**Accounting**
- **Exclude `is_duplicate` and `manual_review`** from report and VAT totals, with a toggle to include them. *(CRM-ACC-02)*
- **Quarterly period and a BTW summary per rate** (input VAT from Goods and Expenses). *(CRM-ACC-03)*
- **Store VAT on customer invoices.** The LLM already extracts `subtotal_excl_vat` and `vat_amount`, but the upsert drops them. Add the columns, map them, and backfill. This enables **output VAT and a P&L page**: revenue excl. VAT minus goods minus expenses, per month and quarter. *(CRM-ACC-04)*
- Show records with a NULL `invoice_date` in a "needs date" queue instead of silently dropping them from reports. *(CRM-ACC-10)*
- Edit extracted fields (amounts, date, supplier), clear `is_duplicate`, and restrict status to a fixed list. *(CRM-ACC-08)*
- Soft delete and a period lock for filed quarters. *(CRM-ACC-09)*
- Pagination instead of the 1000-row cap. *(CRM-ACC-16)*

### Phase 4: Engineering foundation (ongoing, start alongside Phase 0)

- **Version everything together:** sanitized n8n exports in `n8n/`, SQL in `db/migrations/`, and a `docs/contracts.md` that lists every webhook (path, method, auth header, request and response). *(CRM-ACC-12, WF-DEL-X-09)*
- **Tests:** add Vitest. Start with `actionCompleted`, the session helpers, the CSV escaping and the report period maths. Add contract fixtures for each webhook payload. *(CRM-SEC-15)*
- **CI** (GitHub Actions): `tsc --noEmit`, lint (the current lint script cannot run), tests and `npm audit`. Renovate or Dependabot for security updates. *(CRM-SEC-15)*
- **Deduplicate the Goods and Expense code paths**, which are near-copies that have already drifted, and the duplicated invoice SQL and unused API endpoints. *(CRM-ACC-14, CRM-INV-20)*
- Move hard-coded Drive folder ids, emails and hosts into env or config. *(WF-MAIN-17, WF-DEL-X-17, CRM-ACC-18)*

---

## 4. Suggested order of execution

```
Week 1   Phase 0 (0.1 → 0.7)        + Phase 4: repo layout, CI, tests skeleton
Week 2   1B.1–1B.4 reminder v4  + 1C Mollie status  + 1E migrations (invoice_events, UNIQUE)
Week 3   1A main v41 (outbox, error workflow, validation, approver auth)  + 1D delete v5
Week 4   Phase 2 security hardening
Week 5–6 Phase 3 collections + accounting features
```
The CRM reads the new `invoice_events` table and the webhook result contract (1B.1). So build 1E and 1B before the CRM timeline and action-feedback features.

---

## 5. What I need from you to close the remaining gaps

1. **Does a live `mollie-payment-status` workflow exist in n8n?** If so, export it. It decides whether step 1C is "review" or "build".
2. **The Goods/Expense upload/processing workflow** (`invoice-crm-upload`) and any old `{id, route}` delete workflow. Neither is in the folder.
3. **The value of `N8N_DELETE_INVOICE_WEBHOOK_URL` in Coolify**: just the path, not the token. It shows which delete feature is broken today.
4. **Is `ADMIN_CHAT_ID` a Telegram group?** If it is, any member can currently approve invoices and mark them paid (WF-MAIN-10).
5. **Business time zone:** the reminder cron runs on `Africa/Cairo` while the customers are Dutch. Which should invoice dates and reminder times follow?
6. **Customer payment terms:** is 14 days the standard? It is used as the fallback for `due_date` and overdue logic.
