-- LOCAL DEVELOPMENT ONLY: invented sales data for the sales analysis pages. Never run this live.
--
-- Every salon, customer code, product line and amount below is made up. Customer codes start with DEV,
-- e-mail addresses use the reserved .example domain, invoice numbers start at 90000.
--
-- Idempotent: it first removes what an earlier run added (sales_invoices with source_ref 'dev-seed',
-- their lines, CRM invoices with admin_notes 'dev-seed', and seed products no other line uses), then
-- fills everything again. Dates are relative to current_date, so a re-run keeps the data "recent".
-- setseed() makes the random choices the same on every run (same day = same data).
--
-- Run:  node db/dev/run-sql.mjs db/dev/seed-sales.sql      (after db/migrations/003_sales_lines.sql)
--
-- Shape: 30 salons with different buying rhythms (profile column below):
--   regular      every 3 to 6 weeks for 20 months
--   slowing      every 4 to 5 weeks, then every 2 to 4 months for the last ~7 months
--   stopped      regular, then nothing for the last 4 to 10 months
--   new          first order 2 to 5 months ago
--   family_drop  regular, but stopped buying one product family ~6 months ago (one switched family)
--   one_order    a single order 30 or 48 days ago (the Today list's "New salon" reason). Built in step 5b
--                with fixed lines and invoice numbers 99000+, outside the random stream, so adding them did
--                not change any other salon's data.
-- Lines: 3 to 10 products per invoice from the salon's usual products, sometimes a return (negative
-- quantity) or a product that still needs review, and "VERZENDEN KOSTEN" (is_product false) on small orders.
-- CRM invoices: the customer page is built from the invoices table, so the last 12 months of each salon
-- (or its last 2 invoices when it stopped earlier) are copied there too, marked admin_notes = 'dev-seed'.
-- Phones: a few salons get an invented customer_phone (unallocated 06-00 / 010-000 numbers) in different
-- shapes, plus one field with two numbers (no WhatsApp link), so the Today list's WhatsApp button shows locally.

DO $seed$
DECLARE
  today       DATE := current_date;
  s           RECORD;
  o           RECORD;
  p           RECORD;
  d           DATE;
  step        INT;
  n_lines     INT;
  v_line      INT;
  v_qty       NUMERIC;
  v_unit      NUMERIC;
  v_gross     NUMERIC;
  v_net       NUMERIC;
  v_fav       TEXT[];
  v_ship      NUMERIC := 12.50;
  v_num       INT := 99000;
BEGIN
  PERFORM setseed(0.4242);

  -- 1. Remove an earlier run -------------------------------------------------------------------------
  DELETE FROM invoices WHERE admin_notes = 'dev-seed';
  DELETE FROM sales_invoices WHERE source_ref = 'dev-seed';   -- lines go with ON DELETE CASCADE

  DROP TABLE IF EXISTS seed_products, seed_salons, seed_orders, seed_numbered;

  -- 2. Product catalogue -----------------------------------------------------------------------------
  CREATE TEMP TABLE seed_products (
    ord          SERIAL,
    name         TEXT PRIMARY KEY,
    family       TEXT NOT NULL,
    variant      TEXT,
    kind         TEXT NOT NULL,
    list_price   NUMERIC(12,2) NOT NULL,
    needs_review BOOLEAN NOT NULL DEFAULT false
  ) ON COMMIT DROP;

  -- MOOD COLOR CREAM: 20 shades
  INSERT INTO seed_products (name, family, variant, kind, list_price)
  SELECT 'MOOD COLOR CREAM ' || v, 'MOOD COLOR CREAM', v, 'cream', 7.45
  FROM unnest(ARRAY['1/0','3/0','4/0','5/0','5/66','6/0','6/1','6/34','7/0','7/1','7/43','8/0','8/1','8/43',
                    '9/0','9/1','10/0','10/21','12/11','0/00']) AS v;

  -- MOOD COLOR 100ML: a different family, 8 shades
  INSERT INTO seed_products (name, family, variant, kind, list_price)
  SELECT 'MOOD COLOR 100ML ' || v, 'MOOD COLOR 100ML', v, 'color100', 8.20
  FROM unnest(ARRAY['4/0','5/0','6/0','7/0','7/3','8/0','9/0','10/1']) AS v;

  -- MOOD DEMI DOUBLE 100ML: 6 shades
  INSERT INTO seed_products (name, family, variant, kind, list_price)
  SELECT 'MOOD DEMI DOUBLE 100ML ' || v, 'MOOD DEMI DOUBLE 100ML', v, 'demi', 9.10
  FROM unnest(ARRAY['5.0','6.1','7.0','8.1','9.21','10.12']) AS v;

  -- Developers
  INSERT INTO seed_products (name, family, variant, kind, list_price)
  SELECT 'OXI ' || v || ' 1000ML', 'OXI 1000ML', v, 'oxi', 6.95
  FROM unnest(ARRAY['10 VOL','20 VOL','30 VOL','40 VOL']) AS v;

  -- Care lines and bleach
  INSERT INTO seed_products (name, family, variant, kind, list_price) VALUES
    ('COLOR PROTECT SHAMPOO 1000ML',      'COLOR PROTECT SHAMPOO',      '1000ML', 'care',   18.50),
    ('COLOR PROTECT SHAMPOO 250ML',       'COLOR PROTECT SHAMPOO',      '250ML',  'care',    7.90),
    ('COLOR PROTECT MASK 500ML',          'COLOR PROTECT MASK',         '500ML',  'care',   19.90),
    ('COLOR PROTECT CONDITIONER 1000ML',  'COLOR PROTECT CONDITIONER',  '1000ML', 'care',   19.50),
    ('ULTRA CARE RESTORING SHAMPOO 1000ML','ULTRA CARE RESTORING SHAMPOO','1000ML','care',  21.00),
    ('ULTRA CARE RESTORING MASK 1000ML',  'ULTRA CARE RESTORING MASK',  '1000ML', 'care',   26.50),
    ('CELL FORCE SHAMPOO 1000ML',         'CELL FORCE SHAMPOO',         '1000ML', 'care',   22.50),
    ('CELL FORCE LOTION 100ML',           'CELL FORCE LOTION',          '100ML',  'care',   24.50),
    ('SILVER SHAMPOO 1000ML',             'SILVER SHAMPOO',             '1000ML', 'care',   19.00),
    ('SILVER SHAMPOO 250ML',              'SILVER SHAMPOO',             '250ML',  'care',    8.40),
    ('DAILY CARE SHAMPOO 1000ML',         'DAILY CARE SHAMPOO',         '1000ML', 'care',   15.90),
    ('DAILY CARE CONDITIONER 1000ML',     'DAILY CARE CONDITIONER',     '1000ML', 'care',   16.90),
    ('DERMA CLEANSING SHAMPOO 1000ML',    'DERMA CLEANSING SHAMPOO',    '1000ML', 'care',   23.00),
    ('MOOD BLEACHING POWDER 500G',        'MOOD BLEACHING POWDER',      '500G',   'bleach', 21.00),
    ('MOOD BLEACHING POWDER 1000G',       'MOOD BLEACHING POWDER',      '1000G',  'bleach', 36.00),
    ('MOOD COLOR REMOVER 2X100ML',        'MOOD COLOR REMOVER',         '2X100ML','bleach', 14.50);

  -- Names the extractor did not recognise yet (needs_review: the family is the name itself)
  INSERT INTO seed_products (name, family, variant, kind, list_price, needs_review) VALUES
    ('COLOR PROTECT SHAMPO 1000ML',   'COLOR PROTECT SHAMPO 1000ML',   NULL, 'review', 18.50, true),
    ('MOOD COLOR CREAM 7/0 OUD MODEL','MOOD COLOR CREAM 7/0 OUD MODEL',NULL, 'review',  6.50, true),
    ('PROMO BOX NAJAAR',              'PROMO BOX NAJAAR',              NULL, 'review', 49.00, true),
    ('KAM CARBON 1 ST',               'KAM CARBON 1 ST',               NULL, 'review',  3.25, true);

  DELETE FROM products pr
  USING seed_products sp
  WHERE pr.name = sp.name
    AND NOT EXISTS (SELECT 1 FROM sales_invoice_lines l WHERE l.product_id = pr.id);

  INSERT INTO products (name, family, variant, needs_review)
  SELECT name, family, variant, needs_review FROM seed_products ORDER BY ord
  ON CONFLICT (name) DO NOTHING;

  -- 3. Salons ----------------------------------------------------------------------------------------
  CREATE TEMP TABLE seed_salons (
    code          TEXT PRIMARY KEY,
    name          TEXT NOT NULL,
    town          TEXT NOT NULL,
    profile       TEXT NOT NULL,
    start_ago     INT NOT NULL,     -- first order, days before today
    stop_ago      INT,              -- last possible order, days before today (stopped salons)
    imin          INT NOT NULL,     -- days between orders
    imax          INT NOT NULL,
    slow_from_ago INT,              -- slowing salons: from this day on ...
    slow_imin     INT,              -- ... the gap is this long
    slow_imax     INT,
    discount      NUMERIC(6,2) NOT NULL,
    mix           TEXT[] NOT NULL,  -- product kinds the salon buys
    drop_family   TEXT,             -- family_drop: not bought any more from drop_from_ago on
    drop_from_ago INT,
    switch_family TEXT,             -- family bought only from drop_from_ago on
    fav           TEXT[]
  ) ON COMMIT DROP;

  INSERT INTO seed_salons (code, name, town, profile, start_ago, stop_ago, imin, imax, slow_from_ago, slow_imin, slow_imax,
                           discount, mix, drop_family, drop_from_ago, switch_family) VALUES
    ('DEV1001', 'Kapsalon Lindeboom',        'Amersfoort', 'regular',     600, NULL, 21, 35, NULL, NULL, NULL, 10, '{cream,oxi,care,bleach}', NULL, NULL, NULL),
    ('DEV1002', 'Studio Haarwerk',           'Zwolle',     'regular',     596, NULL, 24, 40, NULL, NULL, NULL,  5, '{cream,oxi,care}',        NULL, NULL, NULL),
    ('DEV1003', 'Salon Bellezza',            'Utrecht',    'regular',     590, NULL, 21, 30, NULL, NULL, NULL, 15, '{color100,oxi,care,demi}', NULL, NULL, NULL),
    ('DEV1004', 'Hairstudio Noorderlicht',   'Groningen',  'regular',     598, NULL, 28, 42, NULL, NULL, NULL, 10, '{cream,oxi,demi,bleach}', NULL, NULL, NULL),
    ('DEV1005', 'Kapsalon De Krul',          'Haarlem',    'regular',     585, NULL, 21, 42, NULL, NULL, NULL,  0, '{cream,oxi,care}',        NULL, NULL, NULL),
    ('DEV1006', 'Salon Vlinder',             'Breda',      'regular',     600, NULL, 30, 42, NULL, NULL, NULL, 10, '{cream,oxi,care,bleach}', NULL, NULL, NULL),
    ('DEV1007', 'Knipperlicht Kappers',      'Delft',      'regular',     570, NULL, 21, 28, NULL, NULL, NULL, 20, '{cream,oxi,demi,care,bleach}', NULL, NULL, NULL),
    ('DEV1008', 'Hair by Anouk',             'Leiden',     'regular',     592, NULL, 28, 42, NULL, NULL, NULL,  5, '{cream,oxi,care}',        NULL, NULL, NULL),
    ('DEV1009', 'Salon Zilverberk',          'Apeldoorn',  'regular',     580, NULL, 24, 38, NULL, NULL, NULL, 10, '{color100,oxi,care,bleach}', NULL, NULL, NULL),
    ('DEV1010', 'Kapperij Het Hoekje',       'Tilburg',    'regular',     600, NULL, 21, 35, NULL, NULL, NULL,  0, '{cream,oxi}',             NULL, NULL, NULL),
    ('DEV1011', 'Studio Lokken',             'Nijmegen',   'regular',     560, NULL, 25, 40, NULL, NULL, NULL, 15, '{cream,oxi,demi,care}',   NULL, NULL, NULL),
    ('DEV1012', 'Salon Morgenrood',          'Arnhem',     'regular',     595, NULL, 21, 32, NULL, NULL, NULL, 10, '{cream,oxi,care,bleach}', NULL, NULL, NULL),
    ('DEV1013', 'Kapsalon Zonnehoek',        'Almere',     'slowing',     600, NULL, 25, 35,  220,   70,  110, 10, '{cream,oxi,care}',        NULL, NULL, NULL),
    ('DEV1014', 'Haarsalon Mirella',         'Venlo',      'slowing',     590, NULL, 24, 32,  200,   60,   95,  5, '{cream,oxi,bleach}',      NULL, NULL, NULL),
    ('DEV1015', 'Salon Kleurrijk',           'Deventer',   'slowing',     585, NULL, 28, 36,  240,   75,  120, 15, '{cream,oxi,demi,care}',   NULL, NULL, NULL),
    ('DEV1016', 'The Hair Lounge',           'Dordrecht',  'slowing',     600, NULL, 21, 30,  180,   55,   80, 10, '{color100,oxi,care}',     NULL, NULL, NULL),
    ('DEV1017', 'Kapsalon Vrijheid',         'Enschede',   'slowing',     575, NULL, 26, 34,  210,   65,  100,  0, '{cream,oxi,care}',        NULL, NULL, NULL),
    ('DEV1018', 'Salon Parelmoer',           'Alkmaar',    'stopped',     600,  130, 24, 38, NULL, NULL, NULL, 10, '{cream,oxi,care}',        NULL, NULL, NULL),
    ('DEV1019', 'Kapsalon Het Atelier',      'Hilversum',  'stopped',     590,  175, 21, 35, NULL, NULL, NULL,  5, '{cream,oxi,demi}',        NULL, NULL, NULL),
    ('DEV1020', 'Studio Stijl en Co',        'Den Bosch',  'stopped',     598,  210, 28, 42, NULL, NULL, NULL, 15, '{cream,oxi,care,bleach}', NULL, NULL, NULL),
    ('DEV1021', 'Salon Lotusbloem',          'Gouda',      'stopped',     580,  250, 25, 40, NULL, NULL, NULL, 10, '{color100,oxi,care}',     NULL, NULL, NULL),
    ('DEV1022', 'Kapsalon Duinzicht',        'Zandvoort',  'stopped',     600,  280, 30, 45, NULL, NULL, NULL,  0, '{cream,oxi}',             NULL, NULL, NULL),
    ('DEV1023', 'Hairdesign Rivierenland',   'Tiel',       'stopped',     595,  300, 21, 36, NULL, NULL, NULL, 10, '{cream,oxi,care,bleach}', NULL, NULL, NULL),
    ('DEV1024', 'Salon Nova',                'Rotterdam',  'new',         150, NULL, 20, 30, NULL, NULL, NULL,  5, '{cream,oxi,care}',        NULL, NULL, NULL),
    ('DEV1025', 'Kapsalon Groen',            'Ede',        'new',         110, NULL, 21, 28, NULL, NULL, NULL,  0, '{cream,oxi}',             NULL, NULL, NULL),
    ('DEV1026', 'Studio Glans',              'Maastricht', 'new',          80, NULL, 18, 26, NULL, NULL, NULL, 10, '{color100,oxi,care,demi}', NULL, NULL, NULL),
    ('DEV1027', 'Salon Amberlicht',          'Leeuwarden', 'new',          62, NULL, 20, 30, NULL, NULL, NULL,  5, '{cream,oxi,care}',        NULL, NULL, NULL),
    ('DEV1028', 'Kapsalon De Molen',         'Schiedam',   'family_drop', 600, NULL, 21, 35, NULL, NULL, NULL, 10, '{cream,color100,oxi,care}', 'MOOD COLOR CREAM', 185, 'MOOD COLOR 100ML'),
    ('DEV1029', 'Salon Kapwerk',             'Emmen',      'family_drop', 590, NULL, 24, 36, NULL, NULL, NULL,  5, '{cream,oxi,care,bleach}', 'MOOD COLOR CREAM', 170, NULL),
    ('DEV1030', 'Haarstudio Puur',           'Roermond',   'family_drop', 585, NULL, 25, 38, NULL, NULL, NULL, 15, '{cream,oxi,care}',        'COLOR PROTECT SHAMPOO', 200, NULL);

  -- one_order: a single order, fixed products (fav), see step 5b. Not in the random loops below.
  INSERT INTO seed_salons (code, name, town, profile, start_ago, stop_ago, imin, imax, discount, mix, fav) VALUES
    ('DEV1031', 'Salon Eerste Kleur',        'Lelystad',   'one_order',    30, NULL, 0, 0, 10, '{cream,oxi,care}',
       ARRAY['MOOD COLOR CREAM 6/0', 'MOOD COLOR CREAM 7/0', 'MOOD COLOR CREAM 8/43', 'OXI 20 VOL 1000ML', 'COLOR PROTECT SHAMPOO 1000ML']),
    ('DEV1032', 'Kapsalon Nieuwe Start',     'Zeist',      'one_order',    48, NULL, 0, 0,  5, '{color100,oxi,bleach}',
       ARRAY['MOOD COLOR 100ML 7/0', 'MOOD COLOR 100ML 8/0', 'OXI 30 VOL 1000ML', 'MOOD BLEACHING POWDER 500G']);

  -- Usual products of each salon
  FOR s IN SELECT * FROM seed_salons WHERE profile <> 'one_order' ORDER BY code LOOP
    v_fav := ARRAY[]::TEXT[];
    IF 'cream' = ANY (s.mix) THEN
      v_fav := v_fav || ARRAY(SELECT name FROM seed_products WHERE kind = 'cream' ORDER BY random() LIMIT 5 + floor(random() * 5)::int);
    END IF;
    IF 'color100' = ANY (s.mix) THEN
      v_fav := v_fav || ARRAY(SELECT name FROM seed_products WHERE kind = 'color100' ORDER BY random() LIMIT 3 + floor(random() * 4)::int);
    END IF;
    IF 'demi' = ANY (s.mix) THEN
      v_fav := v_fav || ARRAY(SELECT name FROM seed_products WHERE kind = 'demi' ORDER BY random() LIMIT 2 + floor(random() * 3)::int);
    END IF;
    IF 'oxi' = ANY (s.mix) THEN
      v_fav := v_fav || ARRAY(SELECT name FROM seed_products WHERE kind = 'oxi' AND variant IN ('20 VOL', '30 VOL'))
                     || ARRAY(SELECT name FROM seed_products WHERE kind = 'oxi' AND variant IN ('10 VOL', '40 VOL') ORDER BY random() LIMIT 1);
    END IF;
    IF 'care' = ANY (s.mix) THEN
      v_fav := v_fav || ARRAY(SELECT name FROM seed_products WHERE kind = 'care' ORDER BY random() LIMIT 2 + floor(random() * 4)::int);
      -- the salon that drops COLOR PROTECT SHAMPOO must have bought it before
      IF s.drop_family = 'COLOR PROTECT SHAMPOO' THEN
        v_fav := v_fav || ARRAY['COLOR PROTECT SHAMPOO 1000ML', 'COLOR PROTECT SHAMPOO 250ML'];
      END IF;
    END IF;
    IF 'bleach' = ANY (s.mix) THEN
      v_fav := v_fav || ARRAY(SELECT name FROM seed_products WHERE kind = 'bleach' ORDER BY random() LIMIT 1 + floor(random() * 2)::int);
    END IF;
    UPDATE seed_salons SET fav = ARRAY(SELECT DISTINCT unnest(v_fav)) WHERE code = s.code;
  END LOOP;

  -- 4. Order dates -----------------------------------------------------------------------------------
  CREATE TEMP TABLE seed_orders (code TEXT NOT NULL, invoice_date DATE NOT NULL) ON COMMIT DROP;

  FOR s IN SELECT * FROM seed_salons WHERE profile <> 'one_order' ORDER BY code LOOP
    d := today - s.start_ago;
    LOOP
      -- no invoices on Saturday or Sunday
      IF extract(isodow FROM d) = 6 THEN d := d + 2; ELSIF extract(isodow FROM d) = 7 THEN d := d + 1; END IF;
      EXIT WHEN d >= today;
      EXIT WHEN s.stop_ago IS NOT NULL AND d > today - s.stop_ago;
      INSERT INTO seed_orders VALUES (s.code, d);
      IF s.slow_from_ago IS NOT NULL AND d >= today - s.slow_from_ago THEN
        step := s.slow_imin + floor(random() * (s.slow_imax - s.slow_imin + 1))::int;
      ELSE
        step := s.imin + floor(random() * (s.imax - s.imin + 1))::int;
      END IF;
      d := d + step;
    END LOOP;
  END LOOP;

  CREATE TEMP TABLE seed_numbered ON COMMIT DROP AS
  SELECT (90000 + row_number() OVER (ORDER BY invoice_date, code) - 1)::text AS invoice_number, code, invoice_date
  FROM seed_orders;

  -- 5. Invoices and lines ----------------------------------------------------------------------------
  FOR o IN
    SELECT n.invoice_number, n.invoice_date, sl.code, sl.name, sl.discount, sl.fav, sl.drop_family, sl.drop_from_ago, sl.switch_family
    FROM seed_numbered n JOIN seed_salons sl USING (code)
    ORDER BY n.invoice_number
  LOOP
    INSERT INTO sales_invoices (invoice_number, invoice_date, customer_code, customer_name, line_count, checks_ok,
                                source, source_ref, extracted_at)
    VALUES (o.invoice_number, o.invoice_date, o.code, o.name, 0, true,
            CASE WHEN o.invoice_date < today - 120 THEN 'pdf_import' ELSE 'flow' END, 'dev-seed',
            CASE WHEN o.invoice_date < today - 120 THEN (today - 110)::timestamp + interval '14 hours'
                 ELSE o.invoice_date::timestamp + interval '10 hours' END);

    v_line := 0;
    n_lines := 3 + floor(random() * 8)::int;

    FOR p IN
      SELECT sp.* FROM seed_products sp
      WHERE sp.name = ANY (o.fav)
        AND NOT (o.drop_family IS NOT NULL AND o.invoice_date >= today - o.drop_from_ago AND sp.family = o.drop_family)
        AND NOT (o.switch_family IS NOT NULL AND o.invoice_date < today - o.drop_from_ago AND sp.family = o.switch_family)
      ORDER BY random()
      LIMIT n_lines
    LOOP
      v_qty := CASE p.kind
        WHEN 'cream'    THEN (1 + floor(random() * 4)) * 3
        WHEN 'color100' THEN (1 + floor(random() * 4)) * 3
        WHEN 'demi'     THEN 2 + floor(random() * 5)
        WHEN 'oxi'      THEN 1 + floor(random() * 4)
        WHEN 'bleach'   THEN 1 + floor(random() * 3)
        ELSE 1 + floor(random() * 6) END;
      v_line := v_line + 1;
      v_unit := round(p.list_price * (1 - o.discount / 100), 2);
      INSERT INTO sales_invoice_lines (invoice_number, line_no, raw_name, product_id, quantity, list_price, discount_pct,
                                       unit_net_price, line_total, is_product)
      SELECT o.invoice_number, v_line, p.name, pr.id, v_qty, p.list_price, o.discount, v_unit, round(v_qty * v_unit, 2), true
      FROM products pr WHERE pr.name = p.name;
    END LOOP;

    -- now and then a product name that still needs review
    IF random() < 0.05 THEN
      SELECT * INTO p FROM seed_products WHERE kind = 'review' ORDER BY random() LIMIT 1;
      v_qty := 1 + floor(random() * 2);
      v_line := v_line + 1;
      v_unit := round(p.list_price * (1 - o.discount / 100), 2);
      INSERT INTO sales_invoice_lines (invoice_number, line_no, raw_name, product_id, quantity, list_price, discount_pct,
                                       unit_net_price, line_total, is_product)
      SELECT o.invoice_number, v_line, p.name, pr.id, v_qty, p.list_price, o.discount, v_unit, round(v_qty * v_unit, 2), true
      FROM products pr WHERE pr.name = p.name;
    END IF;

    -- now and then a return booked on the invoice (negative quantity and total)
    IF random() < 0.04 THEN
      SELECT sp.* INTO p FROM seed_products sp WHERE sp.name = ANY (o.fav) ORDER BY random() LIMIT 1;
      v_qty := -(1 + floor(random() * 2));
      v_line := v_line + 1;
      v_unit := round(p.list_price * (1 - o.discount / 100), 2);
      INSERT INTO sales_invoice_lines (invoice_number, line_no, raw_name, product_id, quantity, list_price, discount_pct,
                                       unit_net_price, line_total, is_product)
      SELECT o.invoice_number, v_line, p.name, pr.id, v_qty, p.list_price, o.discount, v_unit, round(v_qty * v_unit, 2), true
      FROM products pr WHERE pr.name = p.name;
    END IF;

    -- shipping on small orders
    SELECT COALESCE(sum(line_total), 0) INTO v_net FROM sales_invoice_lines WHERE invoice_number = o.invoice_number;
    IF v_net < 175 THEN
      v_line := v_line + 1;
      INSERT INTO sales_invoice_lines (invoice_number, line_no, raw_name, product_id, quantity, list_price, discount_pct,
                                       unit_net_price, line_total, is_product)
      VALUES (o.invoice_number, v_line, 'VERZENDEN KOSTEN', NULL, 1, v_ship, 0, v_ship, v_ship, false);
    END IF;

    SELECT COALESCE(sum(round(quantity * list_price, 2)), 0), COALESCE(sum(line_total), 0)
      INTO v_gross, v_net
    FROM sales_invoice_lines WHERE invoice_number = o.invoice_number;

    UPDATE sales_invoices SET
      subtotal_before_discount = v_gross,
      discount_amount          = v_gross - v_net,
      total_excl_vat           = v_net,
      vat_amount               = round(v_net * 0.21, 2),
      total_incl_vat           = v_net + round(v_net * 0.21, 2),
      line_count               = v_line
    WHERE invoice_number = o.invoice_number;
  END LOOP;

  -- 5b. one_order salons: one invoice each, fixed quantities (no random(), so the data above is unchanged)
  FOR s IN SELECT * FROM seed_salons WHERE profile = 'one_order' ORDER BY code LOOP
    d := today - s.start_ago;
    IF extract(isodow FROM d) = 6 THEN d := d + 2; ELSIF extract(isodow FROM d) = 7 THEN d := d + 1; END IF;
    INSERT INTO sales_invoices (invoice_number, invoice_date, customer_code, customer_name, line_count, checks_ok,
                                source, source_ref, extracted_at)
    VALUES (v_num::text, d, s.code, s.name, 0, true, 'flow', 'dev-seed', d::timestamp + interval '10 hours');
    v_line := 0;
    FOR p IN SELECT sp.* FROM seed_products sp WHERE sp.name = ANY (s.fav) ORDER BY sp.ord LOOP
      v_qty := CASE p.kind WHEN 'cream' THEN 6 WHEN 'color100' THEN 6 WHEN 'demi' THEN 3 WHEN 'oxi' THEN 2
                           WHEN 'bleach' THEN 1 ELSE 2 END;
      v_line := v_line + 1;
      v_unit := round(p.list_price * (1 - s.discount / 100), 2);
      INSERT INTO sales_invoice_lines (invoice_number, line_no, raw_name, product_id, quantity, list_price, discount_pct,
                                       unit_net_price, line_total, is_product)
      SELECT v_num::text, v_line, p.name, pr.id, v_qty, p.list_price, s.discount, v_unit, round(v_qty * v_unit, 2), true
      FROM products pr WHERE pr.name = p.name;
    END LOOP;
    SELECT COALESCE(sum(line_total), 0) INTO v_net FROM sales_invoice_lines WHERE invoice_number = v_num::text;
    IF v_net < 175 THEN
      v_line := v_line + 1;
      INSERT INTO sales_invoice_lines (invoice_number, line_no, raw_name, product_id, quantity, list_price, discount_pct,
                                       unit_net_price, line_total, is_product)
      VALUES (v_num::text, v_line, 'VERZENDEN KOSTEN', NULL, 1, v_ship, 0, v_ship, v_ship, false);
    END IF;
    SELECT COALESCE(sum(round(quantity * list_price, 2)), 0), COALESCE(sum(line_total), 0)
      INTO v_gross, v_net
    FROM sales_invoice_lines WHERE invoice_number = v_num::text;
    UPDATE sales_invoices SET
      subtotal_before_discount = v_gross,
      discount_amount          = v_gross - v_net,
      total_excl_vat           = v_net,
      vat_amount               = round(v_net * 0.21, 2),
      total_incl_vat           = v_net + round(v_net * 0.21, 2),
      line_count               = v_line
    WHERE invoice_number = v_num::text;
    v_num := v_num + 1;
  END LOOP;

  -- a few reads whose checks did not pass (they still count, the page can show them)
  UPDATE sales_invoices SET checks_ok = false, check_notes = 'Sum of lines differs from the invoice total by 0.01'
  WHERE source_ref = 'dev-seed' AND invoice_number IN ('90017', '90233', '90388');

  -- 6. Matching CRM invoices (the customer page reads the invoices table) ----------------------------
  INSERT INTO invoices (invoice_number, customer_name, customer_code, customer_email, customer_address, total, currency,
                        status, invoice_date, due_date, due_date_source, sent_at, paid_at, payment_method,
                        subtotal_excl_vat, vat_amount, discount_amount, reminder_count, admin_notes, created_at, updated_at)
  SELECT x.invoice_number, x.customer_name, x.customer_code,
         'info@' || lower(regexp_replace(x.customer_name, '[^A-Za-z0-9]+', '-', 'g')) || '.example',
         x.town, x.total_incl_vat, 'EUR', x.status, x.invoice_date, x.invoice_date + 14, 'invoice_term_14',
         x.sent_at,
         CASE WHEN x.status = 'paid'
              THEN (LEAST(x.invoice_date + 2 + floor(x.r2 * 24)::int, today - 1)::timestamp + interval '11 hours')
                     AT TIME ZONE 'Europe/Amsterdam' END,
         CASE WHEN x.status = 'paid' THEN CASE WHEN x.r3 < 0.6 THEN 'mollie' WHEN x.r3 < 0.95 THEN 'bank' ELSE 'cash' END END,
         x.total_excl_vat, x.vat_amount, x.discount_amount,
         CASE WHEN x.status = 'pending' AND x.invoice_date + 14 < today THEN 1 ELSE 0 END,
         'dev-seed', x.sent_at, x.sent_at
  FROM (
    SELECT si.*, ss.town,
           (si.invoice_date::timestamp + interval '9 hours 15 minutes') AT TIME ZONE 'Europe/Amsterdam' AS sent_at,
           CASE WHEN si.invoice_date >= today - 14 THEN 'pending'
                WHEN si.invoice_date >= today - 45 AND si.r1 < 0.35 THEN 'pending'
                WHEN si.invoice_date < today - 45 AND si.r1 < 0.03 THEN 'pending'
                ELSE 'paid' END AS status
    FROM (
      SELECT s2.*, random() AS r1, random() AS r2, random() AS r3,
             row_number() OVER (PARTITION BY s2.customer_code ORDER BY s2.invoice_date DESC) AS recent_rank,
             max(s2.invoice_date) OVER (PARTITION BY s2.customer_code) AS last_date
      FROM sales_invoices s2
      WHERE s2.source_ref = 'dev-seed'
      ORDER BY s2.invoice_number
    ) si
    JOIN seed_salons ss ON ss.code = si.customer_code
    WHERE si.invoice_date >= today - 365
       OR (si.last_date < today - 365 AND si.recent_rank <= 2)
  ) x
  ORDER BY x.invoice_number;

  -- 7. Invented phone numbers in the shapes the CRM sees (+31, 0031, 06, 0xx), one field with two numbers
  UPDATE invoices SET customer_phone = CASE customer_code
      WHEN 'DEV1001' THEN '+31 (0)6 0000 0001'
      WHEN 'DEV1014' THEN '06-00000014 / 010-0000014'
      WHEN 'DEV1017' THEN '06 00000017'
      WHEN 'DEV1029' THEN '0031 10 000 0029'
      WHEN 'DEV1031' THEN '010-0000031'
    END
  WHERE admin_notes = 'dev-seed' AND customer_code IN ('DEV1001', 'DEV1014', 'DEV1017', 'DEV1029', 'DEV1031');
END
$seed$;

-- Summary of what is there now
SELECT
  (SELECT count(*) FROM sales_invoices WHERE source_ref = 'dev-seed')                                  AS sales_invoices,
  (SELECT count(*) FROM sales_invoice_lines l JOIN sales_invoices s USING (invoice_number)
     WHERE s.source_ref = 'dev-seed')                                                                    AS sales_lines,
  (SELECT count(*) FROM products)                                                                        AS products,
  (SELECT count(DISTINCT customer_code) FROM sales_invoices WHERE source_ref = 'dev-seed')               AS salons,
  (SELECT count(*) FROM invoices WHERE admin_notes = 'dev-seed')                                         AS crm_invoices;
