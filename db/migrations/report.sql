-- Read-only state report. The "DB Migrations" workflow runs it before and after 001_phase1.
SELECT
  (SELECT count(*) FROM invoices) AS invoices,
  (SELECT count(*) FROM (SELECT invoice_number FROM invoices GROUP BY invoice_number HAVING count(*) > 1) d)
    AS exact_duplicate_numbers,
  (SELECT count(*) FROM (SELECT lower(btrim(invoice_number::text)) FROM invoices GROUP BY 1 HAVING count(*) > 1) d)
    AS normalized_duplicate_numbers,
  (SELECT count(*) FROM invoices WHERE invoice_number::text <> btrim(invoice_number::text))
    AS untrimmed_numbers,
  EXISTS (
    SELECT 1
    FROM pg_index i
    JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = i.indkey[0]
    WHERE i.indrelid = 'public.invoices'::regclass
      AND i.indisunique AND i.indnatts = 1 AND i.indpred IS NULL AND i.indexprs IS NULL
      AND a.attname = 'invoice_number'
  ) AS has_unique_invoice_number,
  to_regclass('public.invoice_events') IS NOT NULL AS has_invoice_events,
  to_regclass('public.schema_migrations') IS NOT NULL AS has_schema_migrations,
  EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'invoices' AND column_name = 'accountant_handoff_at'
  ) AS has_accountant_handoff_at,
  (SELECT count(*) FROM invoices
    WHERE status = 'pending' AND COALESCE(reminder_count, 0) >= 3) AS pending_with_3_reminders;
