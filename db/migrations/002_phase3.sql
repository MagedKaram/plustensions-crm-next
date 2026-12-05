-- 002_phase3: schema for Phase 3 (CRM features), main v43 (outbox + VAT), reminder v9 (paid details),
-- Mollie v12 and named CRM users.
--
-- Run it once with the n8n "DB Migrations v2" workflow (manual trigger), after 001_phase1.
-- Idempotent: every statement is IF NOT EXISTS / ON CONFLICT, so running it again changes nothing.
-- The whole text is sent as one simple query, so Postgres runs it in one implicit transaction:
-- if any statement fails, nothing is applied. Do not add BEGIN/COMMIT.
-- Additive only: no column or table is dropped, so the Phase 1 flows keep working with it.

-- Customer invoices -----------------------------------------------------------------------------
ALTER TABLE invoices
  -- VAT split extracted by the main flow (v43 stores it; older rows stay NULL = unknown)
  ADD COLUMN IF NOT EXISTS subtotal_excl_vat NUMERIC(12,2),
  ADD COLUMN IF NOT EXISTS vat_amount NUMERIC(12,2),
  ADD COLUMN IF NOT EXISTS discount_amount NUMERIC(12,2),
  -- where due_date came from: 'invoice', 'invoice_term_<N>', 'default_<N>_days'
  ADD COLUMN IF NOT EXISTS due_date_source TEXT,
  -- how a paid invoice was paid: 'mollie', 'bank', 'cash', 'upfront', 'other'; and an optional note
  ADD COLUMN IF NOT EXISTS payment_method TEXT,
  ADD COLUMN IF NOT EXISTS payment_note TEXT,
  -- outbox: set when main v43 writes the row with status 'sending' before e-mailing the customer
  ADD COLUMN IF NOT EXISTS sending_started_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_invoices_status_sending
  ON invoices (sending_started_at) WHERE status = 'sending';

-- Named CRM users -------------------------------------------------------------------------------
-- The env login (CRM_USERNAME / CRM_PASSWORD) keeps working as a built-in admin, so nobody is
-- locked out before the first user is created. password_hash is 'scrypt$N$r$p$salt$hash' (base64url).
CREATE TABLE IF NOT EXISTS crm_users (
  username        TEXT PRIMARY KEY CHECK (username ~ '^[a-z0-9._-]{2,40}$'),
  display_name    TEXT,
  role            TEXT NOT NULL CHECK (role IN ('admin', 'operator', 'accountant')),
  password_hash   TEXT NOT NULL,
  active          BOOLEAN NOT NULL DEFAULT true,
  -- bumped on password change / disable: older sessions of this user stop working
  session_version INTEGER NOT NULL DEFAULT 1,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_login_at   TIMESTAMPTZ
);

-- Audit for everything that is not a customer invoice (those use invoice_events):
-- accounting record edits/voids, period locks, user management.
CREATE TABLE IF NOT EXISTS crm_audit_log (
  id         BIGSERIAL PRIMARY KEY,
  area       TEXT NOT NULL,          -- 'goods', 'expenses', 'period_lock', 'users'
  entity_id  TEXT,                   -- record id, period ('2026-Q3') or username
  action     TEXT NOT NULL,          -- 'edit', 'void', 'unvoid', 'clear_duplicate', 'lock', 'unlock', 'create', ...
  actor      TEXT,                   -- 'crm:<username>' or 'n8n:<flow>'
  details    JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_crm_audit_log_entity ON crm_audit_log (area, entity_id, created_at DESC);

-- Accounting period locks: a locked quarter can no longer be edited, voided or deleted in the CRM.
CREATE TABLE IF NOT EXISTS accounting_period_locks (
  period     TEXT PRIMARY KEY CHECK (period ~ '^[0-9]{4}-Q[1-4]$'),
  locked_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  locked_by  TEXT,
  note       TEXT
);

-- Goods / expense records: soft delete ("void"). Only when the tables live in this database
-- (the CRM can point TAX_/BANK_DATABASE_URL elsewhere; then run these ALTERs there by hand).
DO $$
BEGIN
  IF to_regclass('public.invoice_records') IS NOT NULL THEN
    ALTER TABLE invoice_records
      ADD COLUMN IF NOT EXISTS voided_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS voided_by TEXT,
      ADD COLUMN IF NOT EXISTS void_reason TEXT;
  END IF;
  IF to_regclass('public.bank_invoice_records') IS NOT NULL THEN
    ALTER TABLE bank_invoice_records
      ADD COLUMN IF NOT EXISTS voided_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS voided_by TEXT,
      ADD COLUMN IF NOT EXISTS void_reason TEXT;
  END IF;
END $$;

INSERT INTO schema_migrations (version, notes)
VALUES ('002_phase3', 'invoice VAT + payment details + outbox, crm_users, crm_audit_log, period locks, void columns')
ON CONFLICT (version) DO NOTHING;

SELECT true AS migration_002_applied;
