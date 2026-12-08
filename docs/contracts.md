# CRM <-> n8n contracts

The one reference for every contract between the CRM (this Next.js app) and the n8n workflows, and for
the database schema they share. Everything here was read from the code on branch `phase3-4-finish`:

- CRM: `lib/n8n.ts`, `lib/delete-everywhere.ts`, `lib/accounting/records.ts`, `app/api/actions/route.ts`,
  `app/api/invoices/[invoiceNumber]/route.ts`, `app/api/tax/upload/route.ts`, `lib/tax-upload.ts`,
  `lib/session-server.ts`, `lib/events.ts`, `lib/audit.ts`, `lib/action-completion.ts`, `lib/schema.ts`,
  `lib/invoice-list.ts`, `lib/invoice-detail.ts`, `app/page.tsx`, `app/invoices/[invoiceNumber]/page.tsx`,
  `.env.example`.
- n8n exports (the versions this branch deploys), folder `n8n json/phase3/`:

  | Short name | Export file | Trigger(s) |
  |---|---|---|
  | main v43 | `Invoice - Email First + Paid Upfront + v43 Outbox + VAT + Edit.json` | Telegram trigger (no webhook path) |
  | reminder v9 | `Invoice Reminder - v9 Paid Details + Params.json` | `POST /webhook/invoice-reminder-action`, daily cron `0 31 15 * * *`, manual |
  | delete v7 | `CRM Delete Main Invoice v7 - Params.json` | `POST /webhook/invoice-delete-everywhere` |
  | Mollie v12 | `Invoice Payment Status Checker Mollie v12 - Events.json` | `POST /webhook/mollie-payment-status`, every 6 hours, manual |
  | accounting delete v2 | `CRM Delete Accounting Record v2 - Params + Audit.json` | `POST /webhook/crm-delete-accounting-record` |
  | DB Migrations v2 | `DB Migrations v2.json` | manual only |

  All six set `settings.errorWorkflow = tlq1t5NfS1VcowDT` (Invoice Error Alert v1). None of the webhook nodes
  uses n8n-level authentication: auth is done in the first Code node.
- Previous live versions used for the compatibility notes: `n8n json/phase1/Invoice Reminder - v8 Escalation + Audit.json`,
  `n8n json/phase1/CRM Delete Main Invoice v6 - Paid Guard + Audit.json`,
  `n8n json/new-phase0/CRM Delete Accounting Record v1.json`.
- Schema: `db/migrations/001_phase1.sql`, `db/migrations/002_phase3.sql` (the `🧱 Apply 002_phase3` node of
  DB Migrations v2 runs exactly this file's text).

**Verification (2026-12-06).** The SQL of the CRM and of all phase3 flows (408 statements: with migration 002
applied first, and the pre-002 variants without it) was executed against the production database inside
transactions that were rolled back. All passed except the 10 expected pre-002 "table does not exist" cases, which
the code handles (section 5.2).

Section 7 lists the inconsistencies found while writing this document and their current status.

---

## 1. Overview

### 1.1 Who calls what

| CRM module | Calls | n8n flow | CRM permission |
|---|---|---|---|
| `app/api/actions/route.ts` (POST) -> `lib/n8n.ts` `callReminderAction()` | `POST {N8N_BASE_URL}/webhook/invoice-reminder-action` | reminder v9 | `invoices.act` |
| `app/api/invoices/[invoiceNumber]/route.ts` (DELETE) -> `lib/n8n.ts` `callDeleteInvoice()` | `POST` customer delete URL (2.2) | delete v7 | `invoices.delete` |
| `lib/accounting/records.ts` `deleteRecord()` (via `lib/tax.ts`, `lib/bank.ts`, `lib/accounting/actions.ts`) -> `lib/delete-everywhere.ts` `deleteInvoiceEverywhere()` | `POST` accounting delete URL (2.3) | accounting delete v2 | `accounting.delete` (`lib/accounting/actions.ts`) |
| `app/api/tax/upload/route.ts` | `POST N8N_UPLOAD_WEBHOOK_URL` (multipart) | upload intake (no export in the repo, 2.4) | `accounting.upload` |
| none (Mollie calls it) | `POST /webhook/mollie-payment-status` | Mollie v12 | - |
| none (Telegram) | main v43 forwards Telegram reminder buttons to `/webhook/invoice-reminder-action` | main v43 -> reminder v9 | - |
| `app/api/today/digest/route.ts` (GET, called BY n8n) | n8n calls `GET {CRM_PUBLIC_URL}/api/today/digest` (2.7) | Today Digest v1 (`n8n json/today/`, not deployed) | none: header `X-Digest-Secret` |

The CRM never calls n8n for `PATCH /api/invoices/[invoiceNumber]` (mark a stuck `sending` invoice as sent) or for
the accountant hand-off: those write the database directly (section 3, section 4).

The audit actor sent to n8n is `actorFor(user)` from `lib/session-server.ts`: `crm:<name>`, where `<name>` is the
username with every character outside `[A-Za-z0-9._@-]` replaced by `_`, cut to 60 characters. So a signed-in user's
actor always matches `/^crm:[A-Za-z0-9._@-]{1,60}$/`, the pattern reminder v9, delete v7 and accounting delete v2
accept; plain `crm` is returned only without a user. Usernames of `crm_users` rows are limited to
`^[a-z0-9._-]{2,40}$` (CHECK in 002) and pass unchanged; only the env admin (`CRM_USERNAME`, free text) can be
rewritten.

### 1.2 CRM environment (n8n-related and shared)

| Variable | Read in | Use |
|---|---|---|
| `N8N_BASE_URL` | `lib/n8n.ts`, `lib/delete-everywhere.ts` | Base for the reminder URL (required), and fallback base for both delete URLs |
| `REMINDER_WEBHOOK_SECRET` | `lib/n8n.ts`, `lib/today-digest.ts` | Header `X-Reminder-Secret` of the reminder call; trimmed, must be >= 16 chars. Also the secret n8n sends as `X-Digest-Secret` to `GET /api/today/digest` (2.7; missing, short or `change-this...` = 503) |
| `CRM_PUBLIC_URL` | `lib/public-url.ts`, `lib/origin.ts`, `lib/today-digest.ts` | Public CRM origin. The Today digest builds its Telegram links from it (no links when unset) |
| `N8N_WEBHOOK_TOKEN` | `lib/n8n.ts`, `lib/delete-everywhere.ts`, `app/api/tax/upload/route.ts` | Header `X-CRM-Token` for customer delete, accounting delete and upload. Trimmed and required (500 when empty) by both deletes; sent untrimmed, `''` when unset, by the upload |
| `N8N_CUSTOMER_DELETE_WEBHOOK_URL` (legacy `N8N_DELETE_INVOICE_WEBHOOK_URL`) | `lib/n8n.ts` `customerDeleteUrl()` | Customer delete URL; else `N8N_BASE_URL + /webhook/invoice-delete-everywhere` |
| `N8N_ACCOUNTING_DELETE_WEBHOOK_URL` | `lib/delete-everywhere.ts` | Accounting delete URL; else `N8N_BASE_URL + /webhook/crm-delete-accounting-record` |
| `N8N_UPLOAD_WEBHOOK_URL` | `app/api/tax/upload/route.ts` | Upload intake URL; no fallback (missing = 500 `not_configured`) |
| `TAX_UPLOAD_MAX_MB`, `TAX_UPLOAD_TIMEOUT_MS` | `lib/tax-upload.ts` | 1..50 MB (default 15); 5000..300000 ms (default 180000) |
| `REMINDER_MAX_CUSTOMER_REMINDERS` | `lib/schema.ts` `maxCustomerReminders()` | 1..10, default 3. **Must equal the n8n value** (reminder v9 reads the same name) |
| `PAYMENT_TERM_DAYS` | `lib/schema.ts` `paymentTermDays()` | 1..90, default 14. **Must equal the n8n value** (main v43 and reminder v9) |
| `RESEND_COOLDOWN_HOURS` | `lib/action-completion.ts` | CRM-only Resend cooldown, default 24, 0 = off, max 168 |
| `TAX_INVOICE_TABLE`, `BANK_INVOICE_TABLE` | `lib/accounting/kinds.ts` | Goods / expense tables. **Must equal the n8n values** (accounting delete v2) |
| `DATABASE_URL`, `TAX_DATABASE_URL`, `BANK_DATABASE_URL` | `lib/db.ts`, `lib/accounting/db.ts` | `invoices`, `invoice_events`, `crm_*` live in `DATABASE_URL`; goods in `TAX_DATABASE_URL` (else `DATABASE_URL`); expenses in `BANK_DATABASE_URL` (else TAX, else DATABASE) |

All of these are listed in `.env.example` (the legacy `N8N_DELETE_INVOICE_WEBHOOK_URL` only in a comment).

### 1.3 n8n environment per phase3 flow (`$env.*` names found in each export)

| Flow | `$env` names |
|---|---|
| main v43 | `TELEGRAM_BOT_TOKEN`, `OPENROUTER_API_KEY`, `OPENROUTER_SITE_URL`, `PAYMENT_TERM_DAYS`, `SUPPLIER_EMAIL_DOMAINS`, `ALLOWED_CURRENCIES`, `CENTRAL_INVOICE_FOLDER_ID`, `MOLLIE_API_KEY`, `WEBHOOK_URL`, `MOLLIE_WEBHOOK_URL`, `ADMIN_CHAT_ID`, `DRIVE_FOLDER_MANUAL_ID`, `CUSTOMER_PARENT_FOLDER_ID`, `ALLOWED_TELEGRAM_USER_IDS`, `ALLOWED_TELEGRAM_CHAT_IDS`, `ALLOWED_APPROVER_USER_IDS`, `ALLOWED_PAID_APPROVER_USER_IDS`, `REMINDER_WEBHOOK_SECRET` |
| reminder v9 | `PAYMENT_TERM_DAYS`, `REMINDER_MAX_CUSTOMER_REMINDERS`, `REMINDER_EXCLUDED_EMAILS`, `ADMIN_CHAT_ID`, `TELEGRAM_BOT_TOKEN`, `REMINDER_WEBHOOK_SECRET`, `MOLLIE_API_KEY`, `WEBHOOK_URL`, `MOLLIE_WEBHOOK_URL`, `SUPPLIER_EMAIL_DOMAINS` |
| delete v7 | `N8N_WEBHOOK_TOKEN`, `MOLLIE_API_KEY` |
| Mollie v12 | `MOLLIE_API_KEY`, `ADMIN_CHAT_ID`, `THANK_YOU_GIF_URL` |
| accounting delete v2 | `N8N_WEBHOOK_TOKEN`, `TAX_INVOICE_TABLE` (default `invoice_records`), `BANK_INVOICE_TABLE` (default `bank_invoice_records`) |
| DB Migrations v2 | none |

Shared secrets: `REMINDER_WEBHOOK_SECRET` (CRM, main v43, reminder v9) and `N8N_WEBHOOK_TOKEN` (CRM, delete v7,
accounting delete v2, and the upload intake on the CRM side). Postgres access in n8n is the "Postgres account"
credential of each flow, not an env variable.

---

## 2. Webhooks

### 2.1 Reminder action (reminder v9)

| | |
|---|---|
| URL | `POST {N8N_BASE_URL}/webhook/invoice-reminder-action` (node `🌐 Reminder Action Webhook`, `responseMode: responseNode`) |
| Auth | Header `X-Reminder-Secret` = `REMINDER_WEBHOOK_SECRET` (CRM `lib/n8n.ts`; n8n `$env.REMINDER_WEBHOOK_SECRET`). `🧾 Parse Reminder Action` trims the env value, requires >= 16 chars, and compares with `crypto.timingSafeEqual` on SHA-256 digests. |
| CRM timeout | 80 000 ms (`REMINDER_ACTION_TIMEOUT_MS`). Then the route polls the invoice row for up to 45 s every 750 ms. |
| Other callers | main v43 `🔗 Forward Reminder Action` (Telegram buttons): URL from `$env.WEBHOOK_URL` (default `https://n8n.moodmee.nl/`), same header, timeout 60 s, body without the optional fields. |

**Request body (JSON).** Values are read from `body`, then from the query string.

| Field | Type | Required | Rule (reminder v9) |
|---|---|---|---|
| `action` | string | yes | `resend` / `snooze` / `paid` (lower-cased) |
| `invoice_number` | string | yes | non-empty after trim |
| `action_token` | string | yes (for a successful claim) | must equal `invoices.reminder_action_token` and not be expired |
| `callback_chat_id` | string/null | no | empty = **CRM mode** (answer with the result); set = Telegram mode. The CRM sends `null`. |
| `callback_from_user_id` | string/null | no | Telegram user; the CRM sends `null` |
| `paid_at` | string | no | `YYYY-MM-DD`, a real date, year >= 2000, not after today in Europe/Amsterdam |
| `payment_method` | string | no | `bank` / `cash` / `mollie` / `other` (lower-cased) |
| `payment_note` | string | no | text, at most 500 chars after trim; empty = NULL |
| `actor` | string | no | `/^crm:[A-Za-z0-9._@-]{1,60}$/` |

The CRM (`app/api/actions/route.ts`) always sends `actor = actorFor(user)`; for `paid` it adds the fields that
`validatePaidDetails()` (`lib/action-completion.ts`) accepted (same rules as above). `definedOnly()` drops
`undefined`, `null` and `''`, so blank optional fields are not sent.

**Invalid input.** Any of: bad/short secret, unknown action, empty invoice number, or **any** invalid optional field
(including an `actor` that does not match the pattern) makes `token_ok = false`, so nothing runs and the result is
`outcome: "invalid"` with `reason` = the first error (for example `invalid actor (expected crm:<username>)`). An
invalid actor would therefore block resend and snooze too, not only paid; the CRM's `actorFor()` always produces a
matching actor for a signed-in user (1.1), so CRM calls do not hit this.

**Before the action runs** the CRM route itself refuses (HTTP 409, no n8n call) when the invoice is not `pending`,
when Resend is asked for a no-email invoice, when `reminder_count >= REMINDER_MAX_CUSTOMER_REMINDERS`, or during the
Resend cooldown. It then arms a one-time token: `reminder_action_token = <random 18 bytes base64url>`,
`reminder_action_token_expires_at = now() + 5 minutes`, only while the row is `pending` (this overwrites a Telegram
button token, which makes old buttons stale).

**Claim (n8n).** `🗄️ Claim Reminder Action Token` clears the token in one UPDATE that requires: row `pending`, token
equal and not expired, `schema_migrations` has `002_phase3`, and for `resend` also `reminder_count < REMINDER_MAX_CUSTOMER_REMINDERS`
and no Resend started in the last 10 minutes (`reminder_send_started_at`). Block reasons (`reason` field):
`invoice_not_found`, `db_migration_002_missing`, `invoice_not_pending_<status>`, `old_button_without_action_token`,
`stale_or_already_used_button`, `action_button_expired`, `max_reminders_reached`, `resend_in_progress`,
`claim_db_error: ...`, `action_already_claimed_by_another_execution`.

**Responses.** Telegram mode: `📤 Respond Accepted (Telegram)` answers `200 {"ok":true,"accepted":true}` before
validation. CRM mode: every ending goes through a `🧾 Result: ...` node and `📤 Respond With Result`, always
**HTTP 200**, body `{ok, action, invoice_number, outcome, message, reason, statusCode: 200, from_crm: true}`
(`reason` is null or at most 400 chars).

| `ok` | `outcome` | Result node / meaning | CRM answer (`app/api/actions/route.ts`) |
|---|---|---|---|
| false | `invalid` | Result: Invalid (secret, action, invoice number or optional field rejected) | 502 with `message (reason)` |
| false | `blocked` | Result: Blocked Claim (reasons above; special texts for `max_reminders_reached`, `db_migration_002_missing`, `resend_in_progress`) | 409 |
| false | `blocked` | Result: Blocked Email (`reason` = e-mail error), Blocked PDF (`missing_pdf`), Blocked Mollie (Mollie check failed or needs a manual check) | 409 |
| true | `already_paid` | Result: Already Paid: Mollie shows the payment, invoice marked paid, no e-mail | polls; answers `{ok:true, already_paid:true}` |
| false | `failed` | Already Paid but the DB update failed; Mollie Link Failed; Link DB Failed; PDF Download Failed; Email Failed; Snooze Failed; Paid Failed | 502 |
| true | `sent` | Result: Sent (`message` says `n/MAX`, or "Final reminder sent" at the limit) | polls until `reminder_count` or `last_customer_reminder_at` moved |
| false | `sent_db_failed` | e-mail sent, DB update failed ("Do not press Resend again") | 502 |
| true | `snoozed` | Result: Snoozed | polls until `next_admin_reminder_at` is about 7 days ahead |
| true | `paid` | Result: Paid | polls until `status = 'paid'`, then compares the stored `paid_at` (Amsterdam day) and `payment_method` with the requested ones (`paidDetailsWarning()`, `lib/action-completion.ts`); `{ok:true, warning}` when a requested value was not stored (reminder v8), else `{ok:true}` |

Other HTTP answers reach the CRM only when no Respond node runs (for example `🗄️ Get Invoice For Action` has no
error handling, so a DB error there ends the run and n8n answers by itself), or from a proxy. `lib/n8n.ts` maps:
a body with the result shape -> 500 with that message; 502/503/504/524 -> treated as "no answer yet" and the route
polls; other 5xx -> 500 "The n8n reminder workflow failed (HTTP n)"; 4xx -> logged, generic error with a reference
id. A fetch timeout is also "no answer yet". When polling ends without the expected change the route answers
`202 {ok:false, processing:true, ...}` and the browser keeps checking. On every failure the route clears the token
it armed (`clearTokenIfStillOwned`).

**Side effects (each change and its `invoice_events` row are written in one statement).**

| Action | `invoices` change (only `WHERE status = 'pending'`) | Event (`source = 'n8n:reminder-v9'`) |
|---|---|---|
| resend, link expired | new Mollie link: `mollie_payment_id`, `mollie_checkout`, `payment_link_created_at = now()`, `payment_link_expires_at = now() + 90 days`; the replaced `pl_` link is archived in Mollie | `payment_link_replaced` |
| resend, Mollie shows paid | `status='paid'`, `paid_at = COALESCE(paid_at, Mollie paidAt, now())`, `payment_method='mollie'`, `next_admin_reminder_at=NULL` | `paid_found_before_reminder` |
| resend, sent | `reminder_count + 1`, `reminder_send_started_at = NULL`, `last_customer_reminder_at = now()`, `next_admin_reminder_at` = start of the Amsterdam day + 7 days | `reminder_sent` |
| snooze | `next_admin_reminder_at` = start of the Amsterdam day + 7 days | `snoozed` |
| paid | `status='paid'`, `paid_at` = `paid_at` 12:00 Europe/Amsterdam (else `now()`), `payment_method` = given or `'other'`, `payment_note`, token cleared, `next_admin_reminder_at=NULL`, `payment_link_expires_at=now()`; then the Mollie `pl_` link is archived | `marked_paid_manually` |

The five `UPDATE ... RETURNING` nodes behind these changes and the cron prompt (`🗄️ Arm Reminder Prompt`,
`🗄️ Update New Payment Link`, `🗄️ Update Reminder Sent`, `🗄️ Snooze One Week`, `🗄️ Mark Paid Manually`) have
`alwaysOutputData` and no leading SQL comment, so an update that matched 0 rows (for example paid or deleted
meanwhile) still reaches its `🧪 Check ...` node, which reports the failure (for a CRM call a `failed` / `sent_db_failed`
result) instead of the run ending silently. `🗄️ Mark Paid From Mollie` always returns the current row (outer `SELECT`), so
it needs neither.

Event actor (`event_actor` from `🧾 Parse Reminder Action`): the valid `actor` when the call is in CRM mode; otherwise
the v8 rule: `telegram:<callback_from_user_id>`, else `telegram` when a chat id is set, else `crm`.

Idempotency: the token is single-use (claimed by one UPDATE). A Resend is also guarded by `reminder_send_started_at`
for 10 minutes. Every write is conditional on `status = 'pending'`, so a paid or deleted invoice is never changed.

**Daily cron (no CRM contract, but shared rows).** `🧱 Check Schema + Backfill Due Dates` raises an error unless
`001_phase1` and `002_phase3` are recorded, then backfills `due_date` for `pending` `no_email` rows without dates.
`🧾 Get Due Pending Invoices` picks only `status = 'pending'` rows (never `sending`), skips `REMINDER_EXCLUDED_EMAILS`
(default `facturen@salonmaher.nl`) and stops after `REMINDER_MAX_CUSTOMER_REMINDERS` (no-email rows excepted).
`🗄️ Arm Reminder Prompt` sets `last_admin_reminder_at`, `next_admin_reminder_at` (next Amsterdam day) and a Telegram
token valid 2 days.

**Compatibility with reminder v8 (the previous live version).** v8 reads only `action`, `invoice_number`,
`action_token`, `callback_chat_id`, `callback_from_user_id`; it ignores `paid_at`, `payment_method`, `payment_note`
and `actor`. With v8 live, Mark paid from the CRM still works but stores `paid_at = now()` and no `payment_method`
(v8 predates the column); the CRM detects this and answers `{ok:true, warning}` ("... activate Reminder v9 after DB
Migrations v2", see the `paid` row above). Every event from a CRM call has actor `crm` and source `n8n:reminder-v8`. v8 answers
with the same `{ok, outcome, message, reason}` shape. v9 refuses to act before migration 002 (`db_migration_002_missing`).

### 2.2 Customer invoice delete (delete v7)

| | |
|---|---|
| URL | `N8N_CUSTOMER_DELETE_WEBHOOK_URL`, else `N8N_DELETE_INVOICE_WEBHOOK_URL`, else `N8N_BASE_URL + /webhook/invoice-delete-everywhere` (node `CRM Delete Webhook`, `POST`, `responseMode: responseNode`) |
| Auth | Header `X-CRM-Token` = `N8N_WEBHOOK_TOKEN`, trimmed, no fallback (empty -> 500 before any call; `lib/n8n.ts`). n8n `Prepare Delete Request` compares with `$env.N8N_WEBHOOK_TOKEN` (untrimmed), `timingSafeEqual` on SHA-256 digests. |
| CRM timeout | 60 000 ms (`CUSTOMER_DELETE_TIMEOUT_MS`), covers the body too. Timeout -> `DeleteUnconfirmedError` (504). |

**Request body:** `{invoice_number, confirm, actor?}`.

| Field | Required | Rule (delete v7) |
|---|---|---|
| `invoice_number` (alias `invoiceNumber`) | yes | trimmed, non-empty, must match `/^[A-Za-z0-9._-]+$/` |
| `confirm` | yes | must equal `invoice_number` (the CRM sends the same value; the CRM route already required the browser's `confirm` to equal the number) |
| `actor` | no | `/^crm:[A-Za-z0-9._@-]{1,60}$/`. An invalid value **never blocks**: actor becomes `crm` and the value is stored as `rejected_actor` (control characters replaced, max 100 chars). |

Before calling, the CRM route (`app/api/invoices/[invoiceNumber]/route.ts`) answers 400 when the browser's `confirm`
differs from the number, 400 when the number fails delete v7's pattern (`DELETABLE_INVOICE_NUMBER` in `lib/n8n.ts`;
message from `undeletableInvoiceNumberMessage()`: the number contains characters the delete workflow does not accept,
nothing was changed), 404 when the row is missing (exact match) and 409 for `paid` rows.

**Responses** (body is always JSON; error bodies are `{ok:false, statusCode, error, ...}`):

| HTTP | `error` / meaning |
|---|---|
| 500 | `N8N_WEBHOOK_TOKEN is not configured in n8n` |
| 401 | `Unauthorized` |
| 400 | `invoice_number confirmation is required`, `Invalid invoice_number` (the CRM's pre-checks keep its calls from reaching either) |
| 404 | `Invoice #<n> was not found in main table invoices` (lookup is `lower(btrim())`, case/space-insensitive) |
| 409 | `Paid invoices cannot be deleted.`; `Several invoices match this number (spaces/case). Nothing was deleted; ...` |
| 502 | `Mollie payment link could not be archived; invoice NOT deleted` (+ `mollie_payment_id`, `mollie_link_archived:false`, `mollie_error` with keys redacted) |
| 502 | `Customer Drive delete failed` / `Central archive Drive delete failed` (+ `details`). A file that is already gone counts as success (`already_gone`). |
| 500 | `Database delete failed after the Mollie/Drive steps. Retrying the delete is safe ...` (+ `details`, `steps`) |
| 409 | `The invoice was not deleted from the database: it was paid or removed meanwhile. ...` (+ `steps`) |
| 200 | `{ok:true, invoice_number, id, customer_drive_deleted, central_archive_deleted, database_deleted:true, processing_locks_deleted, pending_reviews_deleted, mollie_link_archived, steps, audit_rows, driveStatus}`; `driveStatus` is `deleted`, `missing` or `skipped_no_drive_file` (read by `app/actions.tsx`) |

CRM mapping (`lib/n8n.ts`): non-2xx with a string `error` -> `UserFacingError` 500 `n8n delete failed: <status> <error>`;
other non-2xx -> generic error with a reference id. The route then writes `delete_failed` to `invoice_events` with
`{error}` and actor `actorFor(user)`. A timeout (`DeleteUnconfirmedError`, 504 "Refresh the page to see whether the
invoice was deleted") is recorded as `delete_unconfirmed` instead, since delete v7 may still finish and write its own
`deleted` event.

**Order and side effects.** 1) If the row is `pending` or `sending` and `mollie_payment_id` starts with `pl_`, archive
the Mollie payment link (failure stops everything). 2) Delete the customer Drive file, then the central archive file.
3) `Delete Main DB Record`, one statement: `DELETE FROM invoices WHERE id = <looked-up id> AND status <> 'paid'`,
`INSERT invoice_events` `deleted` (source `n8n:delete-v7`, actor, details `{row: <full row>, steps: {mollie_link_archived, mollie_payment_id, customer_drive, central_drive}, rejected_actor?}`),
and delete `invoice_processing_locks` / `invoice_pending_reviews` of that number only if the row went. A `sending`
row can be deleted. Retrying is safe: missing Drive files are skipped.

**Compatibility with delete v6.** Same path, header, body and responses; v6 ignores `actor` and writes the `deleted`
event with actor `crm` and source `n8n:delete-v6`.

### 2.3 Goods / expense record delete (accounting delete v2)

| | |
|---|---|
| URL | `N8N_ACCOUNTING_DELETE_WEBHOOK_URL`, else `N8N_BASE_URL + /webhook/crm-delete-accounting-record` (node `CRM Accounting Delete Webhook`, `POST`, `responseMode: responseNode`) |
| Auth | Header `X-CRM-Token` = `N8N_WEBHOOK_TOKEN` (CRM trims it; no fallback). n8n `Prepare Accounting Delete`: `$env.N8N_WEBHOOK_TOKEN` (untrimmed), `timingSafeEqual` on SHA-256 digests. |
| CRM timeout | 60 000 ms (`DELETE_TIMEOUT_MS`), covers the body. Timeout -> `UserFacingError` 504 "did not answer within 60 seconds". |

**Request body** (`deleteRequestBody()` in `lib/delete-everywhere.ts`):
`{kind: 'goods'|'expense', route: 'current'|'bank', id, dedupe_key, confirm: String(id), actor?}`.

| Field | Rule (accounting delete v2) |
|---|---|
| `kind` | `goods` or `expense`; derived from `route` when missing |
| `route` | optional; when sent it must match `kind` (`current` = goods, `bank` = expense) |
| `id` | positive safe integer |
| `confirm` | must equal `String(id)` |
| `dedupe_key` | required, at most 500 chars, no NUL. The CRM refuses (409) to call without one. |
| `actor` | optional `crm:<username>` pattern (always met by `actorFor()`); invalid -> actor `crm` + `rejected_actor` in the audit details, never blocks |

Before calling, `deleteRecord()` (`lib/accounting/records.ts`) checks the record exists (404) and that its quarter is
not locked (`accounting_period_locks`); n8n does not check period locks.

**Responses** (`{ok:false, statusCode, error, ...}` on failure):

| HTTP | `error` |
|---|---|
| 500 | `N8N_WEBHOOK_TOKEN is not configured in n8n`; `Invalid table name configured` (env table name fails `/^[A-Za-z_][A-Za-z0-9_]*$/`) |
| 401 | `Unauthorized` |
| 400 | `kind must be goods or expense`, `kind and route do not match`, `Invalid id`, `confirm must equal the id`, `dedupe_key is required` |
| 500 | `Run DB Migrations v2 first (migration 002_phase3 is missing, so the audit log does not exist). Nothing was deleted.` |
| 500 | `Database delete failed` (+ `details`) |
| 404 | `Record not found (id and dedupe_key did not match)` |
| 200 | `{ok:true, type:'accounting_record', kind, route, id, invoice_number, company_name, database_deleted:true, drive_deleted:false, google_drive_url, audit_rows}` |

CRM mapping: any non-2xx or `ok:false` JSON -> `UserFacingError` 502 with the flow's `error`; non-JSON body -> generic
error with a reference id.

**Side effects.** One statement: `DELETE FROM <table> WHERE id = $2 AND dedupe_key = $3` (table = validated env
name, lower-cased) plus `INSERT INTO crm_audit_log (area 'goods'|'expenses', entity_id = id, action 'delete', actor, details {invoice_number, company_name, google_drive_url, dedupe_key, rejected_actor?})`.
The Drive file is not deleted (its URL is returned) and the reply's `audit_rows` is the number of audit rows inserted.
`deleteInvoiceEverywhere()` (`lib/delete-everywhere.ts`) returns the parsed reply with `audit_rows` normalised to a
number (`auditRowsOf()`: a number or numeric text, else 0). `deleteRecord()` (`lib/accounting/records.ts`) writes the
CRM-side row (`recordAudit(area, id, 'delete', actor, {invoice_number, company_name, invoice_date})`, to
`DATABASE_URL`) **only when `audit_rows` is not >= 1**, so with v2 there is exactly one `delete` row (the flow's,
written with its Postgres credential, atomic with the DELETE).

**Compatibility with accounting delete v1.** Same path, header, body and responses (v1 had no 002 check); v1 ignores
`actor`, writes no audit row and sends no `audit_rows`, so the CRM writes the one `delete` row itself.

### 2.4 Goods / expense upload intake (no export in the repository)

No file under `n8n json/` (nor anywhere else in the repo) contains the path `invoice-crm-upload`, so the n8n side
cannot be documented from code. The CRM side (`app/api/tax/upload/route.ts`, `lib/tax-upload.ts`):

| | |
|---|---|
| URL | `POST N8N_UPLOAD_WEBHOOK_URL` (`.env.example`: `https://n8n.moodmee.nl/webhook/invoice-crm-upload`) |
| Headers | `X-CRM-Token: N8N_WEBHOOK_TOKEN` (untrimmed; sent as `''` when unset), `X-CRM-Processing-Id: <uuid>` |
| Body | `multipart/form-data`: `invoice` (file), `route` (`current`/`bank`), `notes`, `source='crm'`, `invoice_type` (`goods` for current, `expense` for bank), `processing_id` (same uuid) |
| CRM checks first | permission `accounting.upload`; one file only; size <= `TAX_UPLOAD_MAX_MB`; type PDF/JPEG/PNG/WEBP by MIME or extension **and** by magic bytes; `route` required |
| Timeout | `TAX_UPLOAD_TIMEOUT_MS` (default 180 000 ms); timeout -> 504 "may still finish" |
| Response used | only `res.ok`. 2xx -> `{ok:true, route, invoice_type, processing_id}`; non-2xx -> 502 `n8n_rejected` (n8n body logged with a reference id); network error -> 502 |

No idempotency key is checked on the CRM side; `processing_id` is the only correlation value.

### 2.5 Mollie payment status (Mollie v12) - not called by the CRM

`POST /webhook/mollie-payment-status` (node `🌐 Mollie Payment Webhook`, `responseMode` not set: n8n answers when the
request is received; no Respond node). No auth: `🧾 Parse Mollie Webhook` accepts only an id matching
`/^(tr|pl)_[A-Za-z0-9]{4,64}$/` (from `body.id`, `id`, `query.id`, `params.id`, `entityId`) and re-reads the payment
from the Mollie API with `$env.MOLLIE_API_KEY`. The URL is given to Mollie when a link is created
(`$env.MOLLIE_WEBHOOK_URL` or `WEBHOOK_URL + /webhook/mollie-payment-status`, in main v43 and reminder v9).

Shared-state effects:
- Paid: `Mark Invoice Paid` sets `status='paid'`, `paid_at = COALESCE(paid_at, Mollie paidAt, now())`,
  `mollie_payment_id`, `next_admin_reminder_at=NULL`, `payment_method='mollie'` `WHERE status <> 'paid'` (so it also
  pays `sending` rows) and writes `paid_mollie` in the same statement. `🔬 Check Paid Schema` routes to
  `Set Paid Without payment_method (pre-002)` when `invoices.payment_method` does not exist yet.
- Refund / chargeback: `Record Refund Event` inserts one `refund_or_chargeback` row per payment id + refunded +
  charged-back amount, serialized with `pg_advisory_xact_lock`, so repeats insert nothing.
- The 6-hourly backup checks up to 100 `pending`/`sending` rows with a Mollie id or checkout, plus up to 50 Mollie
  rows paid in the last 120 days (refund check only).

### 2.6 main v43 (Telegram) - shared rows only

main v43 has no webhook (only `📥 Telegram Trigger`). Its contracts with the CRM are the `invoices` rows it writes
(section 4), its `invoice_events` row (section 3), and forwarding Telegram reminder buttons to 2.1. `🧱 Check Schema +
Purge Expired` raises an error unless `001_phase1` **and** `002_phase3` are recorded.

### 2.7 Today digest (Today Digest v1) - n8n calls the CRM

The only call in this direction. `n8n json/today/Today Digest v1.json` (inactive, not imported): schedule
`0 30 8 * * 1-5` (workflow timezone Europe/Amsterdam) -> `GET {$env.CRM_PUBLIC_URL}/api/today/digest` with header
`X-Digest-Secret: {$env.REMINDER_WEBHOOK_SECRET}` -> IF `count > 0` -> Telegram sendMessage to `$env.ADMIN_CHAT_ID`
(credential "Telegram account", `parse_mode` HTML, text = `$json.text` as sent, not escaped again).
`settings.errorWorkflow = tlq1t5NfS1VcowDT`.

| | |
|---|---|
| Auth | No session: `middleware.ts` lets exactly `GET /api/today/digest` through (other methods and sub-paths still need a session). The route compares `X-Digest-Secret` with `REMINDER_WEBHOOK_SECRET` in constant time (`safeEqual`). |
| Answers | 503 `{error}` while the CRM secret is missing, < 16 chars or `change-this...`; 401 `{error: "Unauthorized"}` for a missing or wrong header; 500 `{error: "... (ref <id>)"}` on a database error; 200 otherwise. Always `Cache-Control: no-store`. Read only. |
| 200 body | `{ date, count, atRisk, top: [{ name, code, reasons: [text], value, href }] (max 5), text }`. `reasons` = the card's reason lines (more running-low products share one "Also running low: ..." line); `count` = visible salons on today's list (same as the nav badge); `href` absolute from `CRM_PUBLIC_URL`, else the relative path; `text` = Telegram HTML, every value escaped (`& < > "`), no emoji or U+FE0F. Without the sales tables: `count: 0`. |
| n8n env | `CRM_PUBLIC_URL` (new for n8n: no other flow knows the CRM URL; unset = `https://crm-host-not-set.invalid`, which fails into the error workflow), `REMINDER_WEBHOOK_SECRET`, `ADMIN_CHAT_ID`. |

---

## 3. `invoice_events`

Table from 001 (`id, invoice_number, event_type, source, actor, details jsonb, created_at`), no foreign key, so
events survive a deleted invoice. CRM writes go through `recordInvoiceEvent()` (`lib/events.ts`): `source = 'crm'`,
best effort (errors and a missing table are ignored), actor max 200 chars. The CRM labels every type below
(`EVENT_LABELS` in `lib/invoice-detail.ts`).

| `event_type` | Writer (`source`) | Actor | `details` keys | Atomic with the change? |
|---|---|---|---|---|
| `created_and_emailed`, `created_no_email`, `created_paid_upfront`, `pdf_repaired` | main v43 `🗄️ Log Invoice Event` (`n8n:main-v43`) | `telegram:<approver user id>` or `telegram` | `total, currency, email, mollie_payment_id, drive_file_id, review_id, subtotal_excl_vat, vat_amount, due_date_source` | no (separate node, `onError: continueRegularOutput`) |
| `payment_link_replaced` | reminder v9 (`n8n:reminder-v9`) | event actor (2.1) | `old_mollie_payment_id, old_checkout, new_mollie_payment_id` | yes |
| `reminder_sent` | reminder v9 | event actor | `stage, link_status, email, mollie_payment_id, reminder_count` | yes |
| `snoozed` | reminder v9 | event actor | `next_admin_reminder_at` | yes |
| `marked_paid_manually` | reminder v9 | event actor | `reminder_count, paid_date, paid_at, payment_method, payment_note` | yes |
| `paid_found_before_reminder` | reminder v9 | event actor | `mollie_payment_id, paid_at, amount` (Mollie `{value, currency}`) | yes |
| `paid_mollie` | Mollie v12 (`n8n:mollie-v12`) | `mollie` | `mollie_payment_id, paid_at, amount` (`{value, currency}` or null) | yes |
| `refund_or_chargeback` | Mollie v12 | `mollie` | `mollie_payment_id, amount_refunded, amount_charged_back, amount {value, currency}, mollie_status` | n/a (deduplicated insert) |
| `deleted` | delete v7 (`n8n:delete-v7`) | `crm:<user>` (`crm` only for a missing/invalid actor) | `row` (full row snapshot), `steps {mollie_link_archived, mollie_payment_id, customer_drive, central_drive}`, `rejected_actor?` | yes |
| `delete_failed` (n8n answered with an error), `delete_unconfirmed` (timeout: outcome unknown) | CRM `app/api/invoices/[invoiceNumber]/route.ts` (`crm`) | `actorFor(user)` | `error` (max 500 chars) | no (after the call) |
| `sending_resolved` | CRM PATCH `mark_sent` (`crm`) | `actorFor(user)` | `resolution:'mark_sent', new_status` (the status the UPDATE returned: `pending` or `paid`), `sent_at, sending_started_at` | no (after the UPDATE) |
| `accountant_handoff`, `accountant_handoff_undone` | CRM `app/accountant/actions.ts` (`crm`) | `actorFor(user)` | `{}` | no |

Actor formats: `crm:<username>` (CRM user via `actorFor()`, characters outside `[A-Za-z0-9._@-]` replaced by `_`;
also passed through by reminder v9 / delete v7), `crm` (older flows, or a flow call without a valid actor), `telegram:<telegram user id>` / `telegram` (Telegram buttons and approvals), `mollie`
(Mollie v12). `actorLabel()` in `lib/invoice-detail.ts` also renders `n8n` / `n8n:*` as "Automation", but no phase3
flow writes such an actor to `invoice_events` (the flow name is in `source`).

`crm_audit_log` (002) is the audit for everything else: CRM `lib/audit.ts` / `lib/users.ts` write areas `goods`,
`expenses` (`edit`, `clear_duplicate`, `void`, `unvoid`, `delete`), `period_lock` (`lock`, `unlock`) and `users`
(`create`, `update`, `reset_password`, `enable`, `disable`, `sign_out_everywhere`). The `goods`/`expenses` `delete`
row is written by accounting delete v2, or by the CRM when the flow reports no `audit_rows` (v1), never by both (2.3).

---

## 4. `invoices.status`, `payment_method`, `delivery_status`

### 4.1 Status values written by the phase3 flows and the CRM

| Status | Set by | Cleared / changed by |
|---|---|---|
| `sending` | main v43 `📮 Outbox: Insert Sending Row` (`INSERT ... ON CONFLICT (invoice_number) DO NOTHING`, `delivery_status='sending'`, `sending_started_at=now()`, `sent_at=NULL`) before the customer e-mail | main v43 `📮 Outbox: Mark Sent`; main v43 `📮 Outbox: Delete Unsent Row`; CRM PATCH `mark_sent`; Mollie v12 (paid); delete v7 |
| `pending` | main v43 Mark Sent (e-mail went out), main v43 no-email / repair path (`🗄️ Upsert Invoice`), CRM PATCH `mark_sent` (rows not paid upfront and without `paid_at`) | reminder v9 paid / Mollie check, Mollie v12, delete v7 |
| `paid` | main v43 paid upfront (`status='paid'`, `payment_method='upfront'`; with an e-mail through the outbox, Mark Sent keeps `paid`; without one through `🗄️ Upsert Invoice`), Mollie paying a `sending` row (Mark Sent keeps it), CRM PATCH `mark_sent` for `sending` rows with `payment_method = 'upfront'` or a `paid_at`, reminder v9 (`marked_paid_manually`, `paid_found_before_reminder`), Mollie v12 | never changed back; delete v7 and the CRM refuse to delete it |

`failed` and `manual_review` are filter options in the CRM (`STATUS_OPTIONS`, `lib/invoice-list.ts`), but no phase3
flow writes them.

### 4.2 The `sending` outbox (main v43)

1. `Outbox: Insert Sending Row` writes the full row with `status='sending'`. If 0 rows are inserted (the number
   exists) or the insert fails, nothing is e-mailed.
2. The e-mail is sent. On success `Outbox: Mark Sent` updates `WHERE invoice_number = $1 AND status IN ('sending','paid')`:
   `status = 'paid'` if the row is already paid (Mollie) or the invoice is paid upfront, else `pending`;
   `sent_at = now()`, `delivery_status` (`emailed`), `paid_at = COALESCE(paid_at, ...)`,
   `payment_method = COALESCE(payment_method, ...)` and all invoice columns. 0 rows updated is reported as
   "Invoice row not found in status 'sending'" (Telegram DB alert) and no `created_*` event is written.
3. On e-mail failure `Outbox: Delete Unsent Row` deletes the row only `WHERE status = 'sending' AND drive_file_id = <this run's file>`.
4. A re-approval of a number whose row is still `sending` is blocked (`duplicate_reason: 'stuck_sending'`, Telegram:
   "check the CRM, mark it sent or delete it, then approve again").

Who ignores `sending`: reminder v9 (all queries are `status = 'pending'`), CRM KPIs/aging/totals
(`COUNTED_SQL = status IS DISTINCT FROM 'sending'`, `lib/invoice-list.ts`), customer open amounts and statements
(`lib/customers.ts`), and the CRM actions route (only `pending` accepts Resend/Snooze/Mark paid). Mollie v12 still
checks and pays `sending` rows.

**Stuck rule (CRM).** A row is stuck when `status = 'sending' AND sending_started_at < now() - interval '15 minutes'`
(`STUCK_SENDING_MINUTES = 15`, `stuckSendingExpression()`; same SQL in `lib/customers.ts`, `lib/invoice-detail.ts`).
The list shows a "Sending" badge, a "Stuck" badge and a stuck panel (`app/components/invoices/ListPanels.tsx`);
before 002 (`sending_started_at` missing) nothing is ever stuck.

**What the CRM allows on a `sending` row** (`app/actions.tsx`): Delete (`invoices.delete`, goes to delete v7) and
"Mark as sent" (`invoices.resolve_sending`). Mark as sent is `PATCH /api/invoices/<n>` with `{action:'mark_sent'}`,
one UPDATE built by `markSentSql()` (`lib/invoice-list.ts`), mirroring main v43 `📮 Outbox: Mark Sent`:

- `SET status = CASE WHEN lower(btrim(COALESCE(payment_method,''))) = 'upfront' OR paid_at IS NOT NULL THEN 'paid' ELSE 'pending' END`
  (`resolvedSendingStatusExpression()`), `sent_at = COALESCE(sent_at, sending_started_at, now())`,
  `delivery_status = 'emailed'`;
- `WHERE invoice_number = $1 AND status = 'sending' AND <stuck>`: the 15-minute rule is part of the UPDATE, so a
  younger row (v43 may still be sending) is never changed;
- `RETURNING` the new status, which goes into the `sending_resolved` event and the answer `{ok:true, status}`.

When 0 rows are updated the route re-reads the row: 404 when it is missing; 409 with `notStuckYetMessage()` ("less
than 15 minutes ago ... Mark as sent is possible from <time>", or "the time ... is not recorded" when
`sending_started_at` is NULL) when it is `sending` but not stuck; 409 "not in the sending state" otherwise. The list
page, the stuck panel and the invoice page offer the button only for stuck rows (`app/page.tsx`,
`app/components/invoices/ListPanels.tsx`, `app/invoices/[invoiceNumber]/page.tsx`).

### 4.3 `payment_method` (002)

| Value | Written by |
|---|---|
| `mollie` | Mollie v12 `Mark Invoice Paid`; reminder v9 `Mark Paid From Mollie`; reminder v9 Mark paid when the CRM chose it |
| `bank`, `cash`, `other` | reminder v9 Mark paid (from the request; default `other` when none was sent) |
| `upfront` | main v43 paid-upfront approval |

The CRM's Mark paid dialog offers `bank` (default), `cash`, `mollie`, `other` (`PAYMENT_METHODS` in
`lib/action-completion.ts`, same list as reminder v9) and labels `upfront` as "Paid upfront" (`lib/invoice-detail.ts`).

### 4.4 `delivery_status`

`emailed` (main v43 after the e-mail, and CRM PATCH `mark_sent`), `no_email` (saved without e-mail), `sending`
(outbox insert; replaced by `emailed` when v43 or the CRM marks the row sent). The CRM treats a
row as no-email when `delivery_status = 'no_email'` or the e-mail is empty (`noEmailExpression()`, `lib/schema.ts`).

---

## 5. Schema

### 5.1 What 002_phase3 adds and who uses it

| Object | Written by | Read by |
|---|---|---|
| `invoices.subtotal_excl_vat`, `vat_amount`, `discount_amount` (NUMERIC(12,2), NULL = unknown) | main v43 (outbox insert, Mark Sent, upsert) | CRM invoice page (`lib/invoice-detail.ts`); list/export read `subtotal_excl_vat`, `vat_amount` (`lib/invoice-list.ts`) |
| `invoices.due_date_source` (`invoice`, `invoice_term_<N>`, `default_<N>_days`) | main v43 | CRM invoice page (`dueDateSourceLabel()`), list |
| `invoices.payment_method`, `payment_note` | 4.3 (note: reminder v9 only) | CRM list, export, invoice page, timeline |
| `invoices.sending_started_at` + partial index `idx_invoices_status_sending` | main v43 outbox insert | CRM stuck rule (also inside the PATCH `mark_sent` UPDATE); main v43 duplicate check |
| `crm_users` | CRM `lib/users.ts` | CRM sessions (`lib/session-server.ts`) |
| `crm_audit_log` | CRM `lib/audit.ts`, `lib/users.ts`; accounting delete v2 | CRM record history |
| `accounting_period_locks` | CRM `lib/periods.ts` | CRM edit/void/delete guards |
| `invoice_records` / `bank_invoice_records` `.voided_at`, `voided_by`, `void_reason` (only if the tables are in this DB) | CRM void/unvoid (`lib/accounting/sql.ts`) | CRM lists, reports, P&L (`lib/accounting/bookable.ts`) |
| `schema_migrations` row `002_phase3` | DB Migrations v2 | main v43 and reminder v9 (refuse to run without it), accounting delete v2 (refuses to delete), reminder v9 claim |

### 5.2 How the CRM works before 002

| Probe | Where | Effect when missing |
|---|---|---|
| `information_schema.columns` for `invoices` (`sending_started_at, subtotal_excl_vat, vat_amount, payment_method, payment_note, due_date_source, paid_at`), cached 5 min | `invoicePhase3Columns()`, `lib/invoice-list.ts` | typed `NULL` instead of the column; stuck = `false` |
| all `invoices` columns + `to_regclass('public.invoice_events')`, cached | `invoiceSchema()` / `optionalColumn()`, `lib/invoice-detail.ts` | `NULL::type AS col`; no timeline when the table is missing |
| 001 columns (`accountant_handoff_at`, `delivery_status`, ...) | `invoiceOptionalColumns()`, `lib/schema.ts` | features hidden |
| `to_regclass('public.crm_users')` | `lib/users.ts` | only the env admin can sign in; user pages answer 503 |
| Postgres error `42P01` on `crm_audit_log` / `accounting_period_locks` | `lib/audit.ts`, `lib/periods.ts` | audit skipped silently; period locks unavailable (lock/unlock refused) |
| accounting table columns (`voided_at`, ...) | `lib/accounting/sql.ts`, `lib/accounting/bookable.ts` | void refused with 409 "needs database migration 002"; lists/reports skip the filter |
| PATCH `mark_sent` | `invoiceListColumns()` -> `markSentSql()` | each part is used only if its column exists: `sent_at`, `delivery_status`, the paid test (`payment_method`, `paid_at`; none -> `'pending'`), the 15-minute condition (`sending_started_at`) |

The flows do not degrade the same way: main v43, reminder v9 (cron and claim) and accounting delete v2 refuse to work
without `002_phase3`; Mollie v12 has a pre-002 branch; delete v7 does not need 002.

---

## 6. Deploy order

1. **Run DB Migrations v2** (manual trigger). It reports the state, stops unless `001_phase1` is recorded, applies
   `002_phase3.sql` (one implicit transaction, idempotent, additive only) and reports again. Additive means the live
   Phase 1 flows (main v42, reminder v8, delete v6, accounting delete v1, Mollie v11) and the CRM on `main` keep
   working with it. It must come first because main v43 and reminder v9 raise or block without it, and accounting
   delete v2 refuses every delete. If goods/expense tables live in another database (`TAX_DATABASE_URL` /
   `BANK_DATABASE_URL`), run the void-column ALTERs there by hand (comment in 002).
2. **Swap the flows, one at a time: deactivate the old version, then activate the new one.** Each pair shares a
   trigger: the same webhook path (`invoice-reminder-action`, `invoice-delete-everywhere`,
   `crm-delete-accounting-record`, `mollie-payment-status`), the same Telegram bot (main v42/v43) or the same
   schedule (two active reminder or Mollie flows would both run the cron jobs and send duplicate prompts / alerts).
   Suggested order and why:
   - Mollie v11 -> v12 first: v12 also pays `sending` rows and writes `paid_mollie`; v11's backup query only reads
     `status = 'pending'`.
   - Reminder v8 -> v9, delete v6 -> v7, accounting delete v1 -> v2: all accept the CRM's current bodies (the new
     fields are optional); v8/v6/v1 accept the same bodies and ignore the new fields.
   - Main v42 -> v43 last among the flows: from then on `sending` rows exist. Reminder v8/v9 ignore them; the CRM on
     `main` has no `sending` handling (no stuck warning, no Mark as sent), so keep the gap to step 3 short.
3. **Deploy the CRM.** It works before and after each step (it probes columns and tables, section 5.2), but deploying
   it after the flows avoids a window where an operator enters a paid date / method that reminder v8 drops
   (`paid_at = now()`, no method; the CRM then shows a warning) and gives the `sending` rows written by main v43 their
   stuck warning and Mark as sent action. Keep the shared env values equal on both sides before step 2:
   `REMINDER_WEBHOOK_SECRET`, `N8N_WEBHOOK_TOKEN`, `REMINDER_MAX_CUSTOMER_REMINDERS`, `PAYMENT_TERM_DAYS`,
   `TAX_INVOICE_TABLE`, `BANK_INVOICE_TABLE`. `N8N_WEBHOOK_TOKEN` must be set in the CRM (the customer delete no
   longer falls back to `REMINDER_WEBHOOK_SECRET`) and should have no surrounding whitespace, since the CRM trims it
   for both deletes and the flows compare the untrimmed n8n value.

Rollback is the reverse swap (deactivate new, activate old); 002 stays, since the old flows work with it.

---

## 7. Inconsistencies: status

Items 1-9 are the inconsistencies found when this document was first written; 10 was found while updating it.

1. **Fallback actor `crm` rejected by reminder v9.** **Resolved** (`lib/session-server.ts` `actorFor()`): characters
   outside `[A-Za-z0-9._@-]` are replaced by `_` and the name is cut to 60, so a signed-in user's actor always matches
   `/^crm:[A-Za-z0-9._@-]{1,60}$/` and the env admin can Resend / Snooze / Mark paid again; delete v7 and accounting
   delete v2 no longer store `rejected_actor: "crm"` for CRM calls. Plain `crm` is used only without a user.
2. **Customer delete token fallback and trimming.** **Resolved on the CRM side** (`lib/n8n.ts` `callDeleteInvoice()`):
   the token is `N8N_WEBHOOK_TOKEN` trimmed, with no `REMINDER_WEBHOOK_SECRET` fallback (empty -> 500 before the call),
   like `lib/delete-everywhere.ts`. **Open:** delete v7 `Prepare Delete Request` and accounting delete v2
   `Prepare Accounting Delete` compare with the untrimmed `$env.N8N_WEBHOOK_TOKEN`, and the upload route
   (`app/api/tax/upload/route.ts`) still sends the untrimmed value (`''` when unset). An env value with surrounding
   whitespace therefore gives 401 on the deletes. To do: keep the value free of whitespace on both sides (section 6, step 3),
   or trim in the flows and in the upload route.
3. **Two `delete` audit rows per goods/expense delete with accounting delete v2.** **Resolved**
   (`lib/accounting/records.ts` `deleteRecord()`, `lib/delete-everywhere.ts`): the CRM writes its own `delete` row only
   when the reply has no `audit_rows >= 1`, so v2 yields one row (the flow's, atomic with the DELETE) and v1 still gets
   the CRM's row. The two-databases concern goes away with the duplicate.
4. **15-minute stuck rule only enforced on the list page.** **Resolved** (`lib/invoice-list.ts` `markSentSql()`,
   `app/api/invoices/[invoiceNumber]/route.ts`, `app/invoices/[invoiceNumber]/page.tsx`): the stuck condition is in
   the UPDATE's WHERE (409 with `notStuckYetMessage()` when too young), the invoice page shows Mark as sent only for
   stuck rows, the status becomes `paid` for paid-upfront / `paid_at` rows (else `pending`), `delivery_status` is set
   to `emailed`, and `sending_resolved` carries the real new status. Residual (by design): a v43 run still busy after
   15 minutes would find no `sending` row in `📮 Outbox: Mark Sent` and alert; the admin is told to check the mailbox
   first.
5. **Invoice number pattern on delete.** **Resolved** (`app/api/invoices/[invoiceNumber]/route.ts`, `lib/n8n.ts`
   `isDeletableInvoiceNumber()`): the route answers 400 with an explanation before calling n8n. **Open (minor):** such
   rows cannot be deleted through the CRM at all (only by hand in the database), and delete v7 looks the row up with
   `lower(btrim())` while the CRM pre-check is exact. Since the CRM always passes the stored number this only matters
   for hand-made calls; no change planned.
6. **Upload intake contract cannot be checked.** **Open:** no export with `invoice-crm-upload` exists in the repo, so
   the n8n side of 2.4 (token compare, fields read, answer) is undocumented. To do: export the live upload flow into
   `n8n json/` and document it here; the CRM still sends an empty `X-CRM-Token` when `N8N_WEBHOOK_TOKEN` is unset (2).
7. **`.env.example` drift.** **Resolved** for the variables that matter: `.env.example` now lists `BANK_DATABASE_URL`,
   `BANK_INVOICE_TABLE`, `REMINDER_MAX_CUSTOMER_REMINDERS` and `RESEND_COOLDOWN_HOURS`. **Open:** listed but not read
   by any file in `app/`, `lib/` or `middleware.ts`: `CURRENCY_SYMBOL`, `CENTRAL_INVOICE_FOLDER_ID`,
   `NEXT_PUBLIC_APP_NAME`, `DELETE_INVOICE_TOKEN`, `N8N_ADMIN_DELETE_DB_ONLY_URL`, `N8N_ADMIN_DELETE_DRIVE_AND_DB_URL`
   (the admin-delete ones are documented there as manual Postman utilities); read but not listed: the legacy
   `CRM_TOKEN` (`lib/session.ts`, `app/api/health/route.ts`). An invalid `TAX_INVOICE_TABLE` / `BANK_INVOICE_TABLE`
   still silently falls back to the default in the CRM (`accountingTableName()`, `lib/accounting/kinds.ts`) but makes
   accounting delete v2 answer 500. To do: drop or comment the unread entries, and consider refusing an invalid table
   name in the CRM instead of falling back.
8. **Stale version names in CRM comments and texts.** **Resolved:** `.env.example`, `lib/n8n.ts` and
   `lib/delete-everywhere.ts` name reminder v9, delete v7 and accounting delete v2; `app/api/actions/route.ts` now
   points to DB migration 001 / "DB Migrations v1" when the token columns are missing. The
   `lib/schema.ts` `effectiveDueDateExpression()` comment now names reminder v8/v9 too.
9. **`crm_audit_log.actor` comment.** **Open, left as is:** 002 documents `'crm:<username>' or 'n8n:<flow>'`, but
   accounting delete v2 writes `crm:<username>` or `crm`, never `n8n:*`. Changing the comment in
   `db/migrations/002_phase3.sql` would also require regenerating DB Migrations v2, whose `🧱 Apply 002_phase3` node
   embeds the same text, for a comment only.
10. **Actor collisions after rewriting (new, minor).** **Resolved:** `usernameError()` in `lib/users.ts` also
    reserves the rewritten form of the env admin name (`a b` -> `a_b`), so no named user can get the env admin's actor.
