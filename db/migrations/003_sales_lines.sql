-- 003_sales_lines: product lines of the invoices Plus Tensions sends to salons, for the CRM sales
-- analysis (who stopped buying, what each customer buys, which products sell).
--
-- Run it once with the n8n "DB Migrations v3" workflow (manual trigger), after 002_phase3.
-- Idempotent: every statement is IF NOT EXISTS / ON CONFLICT / CREATE OR REPLACE.
-- The whole text is sent as one simple query, so Postgres runs it in one implicit transaction:
-- if any statement fails, nothing is applied. Do not add BEGIN/COMMIT.
-- Additive only: no existing table or column is changed, so every running flow keeps working.

-- One row per product as it is sold, with names cleaned the same way by the history import and by
-- the "Invoice Lines Extractor" flow (dropped L fixed, MOOD care lines without the brand prefix).
-- family groups the shades and sizes of one product (MOOD COLOR CREAM), variant is the shade/size.
CREATE TABLE IF NOT EXISTS products (
  id           BIGSERIAL PRIMARY KEY,
  name         TEXT NOT NULL UNIQUE,
  family       TEXT NOT NULL,
  variant      TEXT,
  needs_review BOOLEAN NOT NULL DEFAULT false,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_products_family ON products (family);

-- One row per customer invoice whose lines were read. Kept apart from invoices on purpose:
-- archive invoices that are not in the CRM list still count in the analysis ("analytics only"),
-- and nothing here can trigger a reminder, payment link or email.
CREATE TABLE IF NOT EXISTS sales_invoices (
  invoice_number           TEXT PRIMARY KEY,
  invoice_date             DATE NOT NULL,
  customer_code            TEXT,
  customer_name            TEXT,
  subtotal_before_discount NUMERIC(12,2),
  discount_amount          NUMERIC(12,2),
  total_excl_vat           NUMERIC(12,2),
  vat_amount               NUMERIC(12,2),
  total_incl_vat           NUMERIC(12,2),
  line_count               INTEGER NOT NULL,
  checks_ok                BOOLEAN NOT NULL,
  check_notes              TEXT,
  source                   TEXT NOT NULL CHECK (source IN ('pdf_import', 'flow')),
  source_ref               TEXT,
  extracted_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_sales_invoices_customer ON sales_invoices (customer_code, invoice_date DESC);
CREATE INDEX IF NOT EXISTS idx_sales_invoices_date ON sales_invoices (invoice_date DESC);

-- Every printed line, in invoice order. Shipping ("verzenden kosten") has is_product = false and no
-- product. Returns booked on an invoice keep their negative quantity and total.
CREATE TABLE IF NOT EXISTS sales_invoice_lines (
  invoice_number TEXT NOT NULL REFERENCES sales_invoices (invoice_number) ON DELETE CASCADE,
  line_no        INTEGER NOT NULL,
  raw_name       TEXT NOT NULL,
  product_id     BIGINT REFERENCES products (id),
  quantity       NUMERIC(12,3) NOT NULL,
  list_price     NUMERIC(12,2),
  discount_pct   NUMERIC(6,2),
  unit_net_price NUMERIC(12,2),
  line_total     NUMERIC(12,2) NOT NULL,
  is_product     BOOLEAN NOT NULL,
  PRIMARY KEY (invoice_number, line_no)
);
CREATE INDEX IF NOT EXISTS idx_sales_invoice_lines_product ON sales_invoice_lines (product_id);

-- The invoices the analysis counts. An extracted invoice counts while it is in the CRM list, or when
-- it was never deleted after it was read (archive invoices missing from the CRM). An invoice deleted
-- in the CRM after its lines were read drops out on its own; reading it again brings it back.
CREATE OR REPLACE VIEW sales_invoices_counted AS
SELECT s.*
FROM sales_invoices s
WHERE EXISTS (SELECT 1 FROM invoices i WHERE i.invoice_number::text = s.invoice_number)
   OR NOT EXISTS (
     SELECT 1 FROM invoice_events e
     WHERE e.invoice_number = s.invoice_number
       AND e.event_type = 'deleted'
       AND e.created_at > s.extracted_at
   );

-- Save the lines the "Invoice Lines Extractor" flow read for one invoice, in one call (one transaction):
-- new product names are added with needs_review = true, the invoice row is upserted and its lines replaced.
-- A read whose checks failed never replaces a read whose checks passed (it is reported, not saved).
-- p: {invoice_number, invoice_date, customer_code, customer_name, subtotal_before_discount, discount_amount,
--     total_excl_vat, vat_amount, total_incl_vat, checks_ok, check_notes, source_ref,
--     lines: [{line_no, raw_name, product_name, family, variant, is_product, quantity, list_price,
--              discount_pct, unit_net_price, line_total}]}
CREATE OR REPLACE FUNCTION save_sales_invoice(p JSONB) RETURNS JSONB
LANGUAGE plpgsql AS $fn$
DECLARE
  v_number    TEXT := btrim(p->>'invoice_number');
  v_ok        BOOLEAN := COALESCE((p->>'checks_ok')::boolean, false);
  v_new_prods INTEGER := 0;
  v_lines     INTEGER := 0;
BEGIN
  IF v_number IS NULL OR v_number = '' THEN
    RAISE EXCEPTION 'save_sales_invoice: invoice_number is missing';
  END IF;
  IF jsonb_typeof(p->'lines') IS DISTINCT FROM 'array' OR jsonb_array_length(p->'lines') = 0 THEN
    RAISE EXCEPTION 'save_sales_invoice: no lines for invoice %', v_number;
  END IF;
  -- Two reads of the same invoice (upload, then an edit) run one after the other, so the check below
  -- always sees the other read's committed result.
  PERFORM pg_advisory_xact_lock(hashtext('save_sales_invoice:' || v_number));
  IF NOT v_ok AND EXISTS (SELECT 1 FROM sales_invoices WHERE invoice_number = v_number AND checks_ok) THEN
    RETURN jsonb_build_object('invoice_number', v_number, 'saved', false, 'reason', 'kept_earlier_checked_read');
  END IF;

  INSERT INTO products (name, family, variant, needs_review)
  SELECT DISTINCT ON (x.product_name) x.product_name, COALESCE(x.family, x.product_name), x.variant, true
  FROM jsonb_to_recordset(p->'lines') AS x(product_name TEXT, family TEXT, variant TEXT, is_product BOOLEAN)
  WHERE x.is_product AND x.product_name IS NOT NULL AND x.product_name <> ''
  ORDER BY x.product_name
  ON CONFLICT (name) DO NOTHING;
  GET DIAGNOSTICS v_new_prods = ROW_COUNT;

  INSERT INTO sales_invoices AS s (invoice_number, invoice_date, customer_code, customer_name, subtotal_before_discount,
    discount_amount, total_excl_vat, vat_amount, total_incl_vat, line_count, checks_ok, check_notes, source, source_ref,
    extracted_at)
  VALUES (v_number, (p->>'invoice_date')::date, NULLIF(p->>'customer_code', ''), NULLIF(p->>'customer_name', ''),
    (p->>'subtotal_before_discount')::numeric, (p->>'discount_amount')::numeric, (p->>'total_excl_vat')::numeric,
    (p->>'vat_amount')::numeric, (p->>'total_incl_vat')::numeric, jsonb_array_length(p->'lines'), v_ok,
    NULLIF(p->>'check_notes', ''), 'flow', NULLIF(p->>'source_ref', ''), now())
  ON CONFLICT (invoice_number) DO UPDATE SET
    invoice_date = EXCLUDED.invoice_date, customer_code = EXCLUDED.customer_code, customer_name = EXCLUDED.customer_name,
    subtotal_before_discount = EXCLUDED.subtotal_before_discount, discount_amount = EXCLUDED.discount_amount,
    total_excl_vat = EXCLUDED.total_excl_vat, vat_amount = EXCLUDED.vat_amount, total_incl_vat = EXCLUDED.total_incl_vat,
    line_count = EXCLUDED.line_count, checks_ok = EXCLUDED.checks_ok, check_notes = EXCLUDED.check_notes,
    source = EXCLUDED.source, source_ref = EXCLUDED.source_ref, extracted_at = now();

  DELETE FROM sales_invoice_lines WHERE invoice_number = v_number;
  INSERT INTO sales_invoice_lines (invoice_number, line_no, raw_name, product_id, quantity, list_price, discount_pct,
    unit_net_price, line_total, is_product)
  SELECT v_number, x.line_no, x.raw_name, CASE WHEN x.is_product THEN pr.id END, x.quantity, x.list_price,
    x.discount_pct, x.unit_net_price, x.line_total, x.is_product
  FROM jsonb_to_recordset(p->'lines') AS x(line_no INTEGER, raw_name TEXT, product_name TEXT, is_product BOOLEAN,
    quantity NUMERIC, list_price NUMERIC, discount_pct NUMERIC, unit_net_price NUMERIC, line_total NUMERIC)
  LEFT JOIN products pr ON pr.name = x.product_name;
  GET DIAGNOSTICS v_lines = ROW_COUNT;

  RETURN jsonb_build_object('invoice_number', v_number, 'saved', true, 'lines', v_lines, 'new_products', v_new_prods,
    'checks_ok', v_ok);
END
$fn$;

INSERT INTO schema_migrations (version, notes)
VALUES ('003_sales_lines', 'products, sales_invoices, sales_invoice_lines, sales_invoices_counted view, save_sales_invoice()')
ON CONFLICT (version) DO NOTHING;

SELECT true AS migration_003_applied;
