-- LOCAL DEVELOPMENT ONLY. Never run this against the live database.
--
-- The live `invoices` table was created by the n8n main flow, not by a migration, so a fresh local
-- Postgres has no table for 001_phase1.sql to ALTER. This file creates a minimal `invoices` table with
-- the base columns the CRM reads; the migrations then add the rest (001, 002) and the sales tables (003).
-- Idempotent: IF NOT EXISTS everywhere.

CREATE TABLE IF NOT EXISTS invoices (
  id                    BIGSERIAL PRIMARY KEY,
  invoice_number        TEXT NOT NULL,
  customer_name         TEXT,
  customer_code         TEXT,
  customer_email        TEXT,
  customer_address      TEXT,
  total                 NUMERIC(12,2),
  currency              TEXT DEFAULT 'EUR',
  status                TEXT,
  invoice_date          DATE,
  due_date              DATE,
  mollie_checkout       TEXT,
  mollie_payment_id     TEXT,
  mollie_status         TEXT,
  drive_file_url        TEXT,
  drive_file_id         TEXT,
  reminder_count        INTEGER DEFAULT 0,
  last_reminder_sent_at TIMESTAMPTZ,
  -- the dev seed writes 'dev-seed' here, so its rows are easy to find and remove
  admin_notes           TEXT,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);
