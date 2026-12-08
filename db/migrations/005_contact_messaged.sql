-- 005_contact_messaged: the call log outcome 'messaged' ("Sent a message": the salon got an e-mail or a
-- WhatsApp message from the Today list instead of a call). It hides the salon for 4 days, like a call.
--
-- Run it once with the n8n "DB Migrations" workflow (manual trigger), after 004_customer_contacts.
-- Idempotent: the outcome CHECK constraint is dropped (whatever its name) and added again with the same name.
-- The whole text is sent as one simple query, so Postgres runs it in one implicit transaction:
-- if any statement fails, nothing is applied. Do not add BEGIN/COMMIT.
-- Additive in effect: the new constraint allows every outcome the old one allowed plus 'messaged', so every
-- existing row stays valid and every running flow keeps working. Until it runs, the CRM refuses only
-- "Sent a message" (with "Sent a message needs database update 005. Log it as Talked for now.").
-- Only the CRM writes here (server actions); no n8n flow reads it, so nothing can send a message from it.

-- 004 created the constraint as an unnamed column CHECK, which Postgres names customer_contacts_outcome_check.
-- Drop every CHECK constraint on the outcome column (in case one got another name), then add it by name.
DO $$
DECLARE
  con record;
BEGIN
  FOR con IN
    SELECT c.conname
    FROM pg_constraint c
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attname = 'outcome'
    WHERE c.conrelid = 'customer_contacts'::regclass
      AND c.contype = 'c'
      AND c.conkey = ARRAY[a.attnum]
  LOOP
    EXECUTE format('ALTER TABLE customer_contacts DROP CONSTRAINT %I', con.conname);
  END LOOP;
END
$$;

ALTER TABLE customer_contacts DROP CONSTRAINT IF EXISTS customer_contacts_outcome_check;
ALTER TABLE customer_contacts ADD CONSTRAINT customer_contacts_outcome_check CHECK (outcome IN
  ('ordered', 'will_order', 'called', 'messaged', 'no_answer', 'not_interested', 'snoozed'));

INSERT INTO schema_migrations (version, notes)
VALUES ('005_contact_messaged', 'customer_contacts outcome messaged (Sent a message)')
ON CONFLICT (version) DO NOTHING;

SELECT true AS migration_005_applied;
