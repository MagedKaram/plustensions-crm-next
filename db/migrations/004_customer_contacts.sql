-- 004_customer_contacts: the call log behind the CRM "Today" list (which salons to call and why).
-- Every row is one logged outcome of a call (or a snooze) for one sales customer. The Today list hides
-- the customer until hide_until, and the stats compare calls with the orders that followed them.
--
-- Run it once with the n8n "DB Migrations" workflow (manual trigger), after 003_sales_lines.
-- Idempotent: every statement is IF NOT EXISTS / ADD COLUMN IF NOT EXISTS / ON CONFLICT.
-- The whole text is sent as one simple query, so Postgres runs it in one implicit transaction:
-- if any statement fails, nothing is applied. Do not add BEGIN/COMMIT.
-- Additive only: no existing table or column is changed, so every running flow keeps working.
-- Only the CRM writes here (server actions); no n8n flow reads it, so nothing can send a message from it.

CREATE TABLE IF NOT EXISTS customer_contacts (
  id            BIGSERIAL PRIMARY KEY,
  -- the sales customer_key (customer code, else the normalised name), as lib/sales.ts computes it
  customer_key  TEXT NOT NULL,
  -- snapshot of the name when the call was logged, for reading the log
  customer_name TEXT,
  outcome       TEXT NOT NULL CHECK (outcome IN
                  ('ordered', 'will_order', 'called', 'no_answer', 'not_interested', 'snoozed')),
  note          TEXT CHECK (note IS NULL OR length(note) <= 500),
  -- the customer stays off the Today list until this day (Europe/Amsterdam calendar day)
  hide_until    DATE NOT NULL,
  -- the task's reason kinds when it was logged (reorder, stopped_family, shrinking, unpaid, promised)
  reasons       TEXT[] NOT NULL DEFAULT '{}',
  -- the task's score (EUR a month at risk) when it was logged, to measure whether calls bring orders
  value_at_risk NUMERIC(12,2),
  -- CRM username of the person who logged it (undo is only allowed for the same user)
  created_by    TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- the customer's last counted sales invoice day when it was logged: an invoice extracted later still
  -- counts as the order a "will order" call promised
  last_order_day DATE
);
-- For a table created by an earlier draft of this file (local development databases only).
ALTER TABLE customer_contacts ADD COLUMN IF NOT EXISTS last_order_day DATE;
CREATE INDEX IF NOT EXISTS idx_customer_contacts_key ON customer_contacts (customer_key, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_customer_contacts_created ON customer_contacts (created_at DESC);

INSERT INTO schema_migrations (version, notes)
VALUES ('004_customer_contacts', 'customer_contacts call log for the Today list')
ON CONFLICT (version) DO NOTHING;

SELECT true AS migration_004_applied;
