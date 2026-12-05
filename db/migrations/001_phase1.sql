-- 001_phase1: schema for the Phase 1 flows (main v42, reminder v8, delete v6) and the CRM.
--
-- Run it once with the n8n "DB Migrations" workflow (manual trigger). It is idempotent: every
-- statement is IF NOT EXISTS / ON CONFLICT, so running it again changes nothing.
-- The whole text is sent as one simple query, so Postgres runs it in one implicit transaction:
-- if any statement fails, nothing is applied. Do not add BEGIN/COMMIT.
--
-- After this has run, main v42 and reminder v8 no longer run ALTER TABLE on every execution;
-- they only check that this version is recorded in schema_migrations.

CREATE TABLE IF NOT EXISTS schema_migrations (
  version    TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  notes      TEXT
);

-- Columns the flows used to add at run time (main v41 "Ensure Invoice Schema + Locks" and
-- reminder v7 "Ensure Reminder Columns"), plus accountant_handoff_at for the CRM follow-up list.
ALTER TABLE invoices
  ADD COLUMN IF NOT EXISTS sent_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS last_admin_reminder_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS next_admin_reminder_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS last_customer_reminder_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS paid_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS payment_link_created_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS payment_link_expires_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS customer_phone TEXT,
  ADD COLUMN IF NOT EXISTS customer_folder_id TEXT,
  ADD COLUMN IF NOT EXISTS telegram_submitter_chat_id TEXT,
  ADD COLUMN IF NOT EXISTS telegram_admin_chat_id TEXT,
  ADD COLUMN IF NOT EXISTS telegram_approved_by_user_id TEXT,
  ADD COLUMN IF NOT EXISTS central_drive_file_id TEXT,
  ADD COLUMN IF NOT EXISTS central_drive_file_url TEXT,
  ADD COLUMN IF NOT EXISTS central_archive_folder_id TEXT,
  ADD COLUMN IF NOT EXISTS drive_file_name TEXT,
  ADD COLUMN IF NOT EXISTS delivery_status TEXT,
  ADD COLUMN IF NOT EXISTS reminder_action_token TEXT,
  ADD COLUMN IF NOT EXISTS reminder_action_token_expires_at TIMESTAMPTZ,
  -- set when a Resend is claimed, cleared when it is recorded: stops two Resends running at once
  ADD COLUMN IF NOT EXISTS reminder_send_started_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS accountant_handoff_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_invoices_reminder_due
  ON invoices (status, next_admin_reminder_at, sent_at);

CREATE TABLE IF NOT EXISTS invoice_processing_locks (
  invoice_number TEXT PRIMARY KEY,
  locked_by      TEXT,
  locked_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  locked_until   TIMESTAMPTZ NOT NULL DEFAULT now() + interval '15 minutes'
);

CREATE TABLE IF NOT EXISTS invoice_pending_reviews (
  review_id  TEXT PRIMARY KEY,
  payload    JSONB NOT NULL,
  saved_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT now() + interval '7 days'
);

-- Audit trail. No foreign key on purpose: events must survive a deleted invoice.
CREATE TABLE IF NOT EXISTS invoice_events (
  id             BIGSERIAL PRIMARY KEY,
  invoice_number TEXT NOT NULL,
  event_type     TEXT NOT NULL,
  source         TEXT NOT NULL,
  actor          TEXT,
  details        JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_invoice_events_number ON invoice_events (invoice_number, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_invoice_events_type ON invoice_events (event_type, created_at DESC);

-- One row per invoice number. The main flow's upsert (ON CONFLICT (invoice_number)) already needs
-- such an index, so it most likely exists. Only create it when it is missing and the data has no
-- duplicates; otherwise leave the table alone (the report step shows the duplicate count).
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_index i
    JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = i.indkey[0]
    WHERE i.indrelid = 'public.invoices'::regclass
      AND i.indisunique
      AND i.indnatts = 1
      AND i.indpred IS NULL
      AND i.indexprs IS NULL
      AND a.attname = 'invoice_number'
  ) AND NOT EXISTS (
    SELECT 1 FROM invoices GROUP BY invoice_number HAVING count(*) > 1
  ) THEN
    CREATE UNIQUE INDEX invoices_invoice_number_unique ON invoices (invoice_number);
  END IF;
END $$;

INSERT INTO schema_migrations (version, notes)
VALUES ('001_phase1', 'invoice_events, accountant_handoff_at, run-time columns, unique invoice_number')
ON CONFLICT (version) DO NOTHING;

SELECT true AS migration_001_applied;
