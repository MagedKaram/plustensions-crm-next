// Sales analysis queries (server only: uses the database). Reads the invoices whose product lines
// were extracted (migration 003) ALWAYS through the view sales_invoices_counted, which hides invoices
// deleted in the CRM after they were read.
//
// Money is EUR excl. VAT. Customer revenue is the invoice total excl. VAT (shipping included);
// product and family numbers use product lines only (is_product: shipping is left out). Returns keep
// their negative quantity and total, so they reduce units and revenue, but a return never counts as
// "bought" (times bought, last bought and order days use lines with a positive quantity only).
// Families are never merged: "MOOD COLOR 100ML" and "MOOD COLOR CREAM" stay apart.
//
// Every value from the request is a $n parameter; the SQL text is built from constants only.
// The rules (status, usual gap, stopped buying) live in lib/sales-logic.ts.

import { query } from './db';
import {
  cents,
  countByStatus,
  customerReorder,
  daysBetween,
  familyHabit,
  monthKeys,
  normalizeCustomerName,
  REORDER_STATUS_PRIORITY,
  salesRange,
  stoppedBuyingFamily,
  trendRatio,
  type CustomerReorder,
  type ReorderStatus,
  type SalesPeriod,
  type SalesRange,
} from './sales-logic';

// ---------------------------------------------------------------------------------------------
// Shared SQL (constant text)
// ---------------------------------------------------------------------------------------------

/** Customer name as used for grouping and CRM matching; same as normalizeCustomerName(). */
export function nameSql(column: string): string {
  return `lower(btrim(regexp_replace(COALESCE(${column}, ''), '\\s+', ' ', 'g')))`;
}

/**
 * The family of a line (`p` = products, `l` = sales_invoice_lines): always trimmed and never empty, so
 * it matches the trimmed ?name= of the family page. Falls back to the product name, then the line text.
 */
const FAMILY_SQL = `COALESCE(NULLIF(btrim(p.family), ''), NULLIF(btrim(p.name), ''), btrim(l.raw_name))`;

/**
 * CTEs `range_params` ($1..$4), `inv` (one row per counted invoice, with its customer_key and amount) and `pl` (its product
 * lines). customer_key: the customer code; an invoice without a code borrows the code of another
 * invoice with the same name; else the normalised name; else the invoice number.
 */
export const SALES_CTES = `range_params AS (
    SELECT $1::date AS from_day, $2::date AS to_day, $3::date AS prev_from, $4::date AS prev_to
  ),
  inv_raw AS (
    SELECT s.invoice_number, s.invoice_date, s.customer_code, s.customer_name,
      NULLIF(btrim(s.customer_code), '') AS code,
      ${nameSql('s.customer_name')} AS norm_name,
      COALESCE(
        s.total_excl_vat,
        (SELECT SUM(l.line_total) FROM sales_invoice_lines l WHERE l.invoice_number = s.invoice_number),
        0
      ) AS amount
    FROM sales_invoices_counted s
  ),
  inv AS (
    SELECT
      COALESCE(
        code,
        CASE WHEN norm_name <> '' THEN MAX(code) OVER (PARTITION BY norm_name) END,
        NULLIF(norm_name, ''),
        'invoice ' || invoice_number
      ) AS customer_key,
      *
    FROM inv_raw
  ),
  pl AS (
    SELECT inv.customer_key, inv.invoice_number, inv.invoice_date,
      l.product_id,
      COALESCE(NULLIF(btrim(p.name), ''), btrim(l.raw_name)) AS product_name,
      ${FAMILY_SQL} AS family,
      p.variant,
      COALESCE(p.needs_review, true) AS needs_review,
      l.quantity, l.line_total
    FROM inv
    JOIN sales_invoice_lines l ON l.invoice_number = inv.invoice_number
    LEFT JOIN products p ON p.id = l.product_id
    WHERE l.is_product
  ),
  crm AS (
    SELECT NULLIF(btrim(customer_code), '') AS code, ${nameSql('customer_name')} AS norm_name,
      MAX(btrim(customer_name)) AS name
    FROM invoices
    GROUP BY 1, 2
  )`;

/**
 * The CRM customer page key of a sales customer: its code when the CRM has an invoice with that
 * code, else the CRM's spelling of its name when the CRM has that name; NULL otherwise.
 * The arguments are qualified column names (constants, never input).
 */
export function crmKeySql(codeColumn: string, normNameColumn: string): string {
  return `COALESCE(
    (SELECT crm.code FROM crm WHERE crm.code = ${codeColumn} LIMIT 1),
    (SELECT MAX(crm.name) FROM crm WHERE ${normNameColumn} <> '' AND crm.norm_name = ${normNameColumn})
  )`;
}

// Range parameters are always $1..$4: from (NULL = all time), to (exclusive), previous from, previous to.
// Every query passes them (SALES_CTES names all four in range_params, so Postgres knows their types
// even when a query uses only some of them).
const IN_PERIOD = `(($1::date IS NULL OR invoice_date >= $1::date) AND invoice_date < $2::date)`;
const IN_PREVIOUS = `($3::date IS NOT NULL AND invoice_date >= $3::date AND invoice_date < $4::date)`;

export function rangeParams(range: SalesRange): Array<string | null> {
  return [range.from, range.to, range.prevFrom, range.prevTo];
}

const money = (column: string) => `COALESCE(ROUND(SUM(${column}), 2), 0)::float8`;
const moneyWhere = (column: string, filter: string) => `COALESCE(ROUND(SUM(${column}) FILTER (WHERE ${filter}), 2), 0)::float8`;
const units = (filter?: string) =>
  `COALESCE(ROUND(SUM(quantity)${filter ? ` FILTER (WHERE ${filter})` : ''}, 3), 0)::float8`;
export const DAY = (column: string) => `to_char(${column}, 'YYYY-MM-DD')`;

const TOP_FAMILIES = 8;
const TOP_PRODUCTS = 10;
const TO_CALL = 10;
/** Products to check listed on the overview (the rest is counted as "+N more"). */
export const NEEDS_REVIEW_SHOWN = 8;

/** Path of a CRM customer page, or null. */
export function crmHref(crmKey: string | null): string | null {
  const key = String(crmKey ?? '').trim();
  return key ? `/customers/${encodeURIComponent(key)}` : null;
}

// ---------------------------------------------------------------------------------------------
// Customers
// ---------------------------------------------------------------------------------------------

export type SalesCustomer = CustomerReorder & {
  key: string;
  name: string;
  code: string | null;
  /** Invoices (not order days). */
  invoices: number;
  /** Revenue excl. VAT in the selected period and in the previous period of the same length. */
  revenue: number;
  previousRevenue: number;
  totalRevenue: number;
  trend: number | null;
  topFamily: string | null;
  /** CRM customer page, when the CRM has this customer. */
  href: string | null;
};

type CustomerRow = {
  customer_key: string;
  name: string | null;
  code: string | null;
  days: string[] | null;
  invoices: number;
  revenue: number;
  prev_revenue: number;
  total_revenue: number;
  top_family: string | null;
  crm_key: string | null;
};

function toSalesCustomer(row: CustomerRow, today: string): SalesCustomer | null {
  const reorder = customerReorder(row.days ?? [], today);
  if (!reorder) return null;
  const revenue = cents(Number(row.revenue));
  const previousRevenue = cents(Number(row.prev_revenue));
  return {
    ...reorder,
    key: row.customer_key,
    name: row.name?.trim() || row.code || row.customer_key,
    code: row.code,
    invoices: Number(row.invoices) || 0,
    revenue,
    previousRevenue,
    totalRevenue: cents(Number(row.total_revenue)),
    trend: trendRatio(revenue, previousRevenue),
    topFamily: row.top_family,
    href: crmHref(row.crm_key),
  };
}

/**
 * Every customer with a counted invoice: reorder status as of `today`, revenue in the period and the
 * previous period, top family (by product revenue in the period, else all time) and CRM link.
 * Not sorted or filtered: use sortCustomers / filterByStatus from lib/sales-logic.
 * `onlyKey`: just that sales customer_key (a $5 parameter; [] when it has no counted invoice).
 */
export async function getSalesCustomers(period: SalesPeriod, today: string, onlyKey?: string | null): Promise<SalesCustomer[]> {
  const range = salesRange(period, today);
  const one = typeof onlyKey === 'string';
  const rows = await query<CustomerRow>(one ? CUSTOMERS_ONE_SQL : CUSTOMERS_SQL, one ? [...rangeParams(range), onlyKey] : rangeParams(range));
  return rows.map((row) => toSalesCustomer(row, today)).filter((c): c is SalesCustomer => c !== null);
}

/** The query of getSalesCustomers; `oneKey` adds "only customer_key = $5" (constant text either way). */
function customersSql(oneKey: boolean): string {
  const onlyInv = oneKey ? 'WHERE inv.customer_key = $5' : '';
  const onlyPl = oneKey ? 'WHERE pl.customer_key = $5' : '';
  return `WITH ${SALES_CTES},
    cust AS (
      SELECT customer_key,
        array_agg(DISTINCT ${DAY('invoice_date')}) AS days,
        COUNT(*)::int AS invoices,
        ${moneyWhere('amount', IN_PERIOD)} AS revenue,
        ${moneyWhere('amount', IN_PREVIOUS)} AS prev_revenue,
        ${money('amount')} AS total_revenue,
        MAX(code) AS group_code
      FROM inv ${onlyInv} GROUP BY customer_key
    ),
    latest AS (
      SELECT DISTINCT ON (customer_key) customer_key, customer_name, norm_name
      FROM inv ${onlyInv} ORDER BY customer_key, invoice_date DESC, invoice_number DESC
    ),
    fam AS (
      SELECT customer_key, family,
        SUM(line_total) FILTER (WHERE ${IN_PERIOD}) AS period_rev,
        SUM(line_total) AS all_rev
      FROM pl ${onlyPl} GROUP BY customer_key, family
    ),
    top_family AS (
      SELECT DISTINCT ON (customer_key) customer_key, family
      FROM fam
      ORDER BY customer_key, COALESCE(period_rev, 0) > 0 DESC, period_rev DESC NULLS LAST, all_rev DESC, family
    )
    SELECT cust.customer_key, latest.customer_name AS name, cust.group_code AS code, cust.days, cust.invoices,
      cust.revenue, cust.prev_revenue, cust.total_revenue, top_family.family AS top_family,
      ${crmKeySql('cust.group_code', 'latest.norm_name')} AS crm_key
    FROM cust
    JOIN latest ON latest.customer_key = cust.customer_key
    LEFT JOIN top_family ON top_family.customer_key = cust.customer_key`;
}
const CUSTOMERS_SQL = customersSql(false);
const CUSTOMERS_ONE_SQL = customersSql(true);

// ---------------------------------------------------------------------------------------------
// One customer: what they buy
// ---------------------------------------------------------------------------------------------

export type ProductStat = {
  productId: number | null;
  name: string;
  family: string;
  variant: string | null;
  needsReview: boolean;
  /** Invoices with a positive quantity of it. */
  timesBought: number;
  /** Net units and revenue (returns subtract). */
  units: number;
  revenue: number;
  lastBought: string | null;
};

export type FamilyStat = {
  family: string;
  timesBought: number;
  /** Distinct order days with a positive quantity (used by the stopped-buying rule). */
  orderDays: number;
  units: number;
  revenue: number;
  firstBought: string | null;
  lastBought: string | null;
  /** The customer's order days from the first to the last day it bought the family. */
  habitOrders: number;
  /** The customer's order days since it last bought the family. */
  missedOrders: number;
  /** Bought regularly, not lately, while the customer still orders other things. */
  stopped: boolean;
  /** Days since the family was last bought (null when never bought with a positive quantity). */
  daysSinceLast: number | null;
};

export type SalesCustomerProducts = {
  customer: SalesCustomer;
  products: ProductStat[];
  families: FamilyStat[];
  /** The families of `families` with stopped = true, most revenue first. */
  stoppedFamilies: FamilyStat[];
};

// $5 = key as given, $6 = key as a normalised name. Resolves a sales key, a customer code, a
// customer name or a CRM key that is an e-mail (through the CRM invoices with that e-mail).
export const WANTED_CTES = `crm_match AS (
    SELECT NULLIF(btrim(customer_code), '') AS code, ${nameSql('customer_name')} AS norm_name
    FROM invoices
    WHERE lower(btrim(customer_email)) = lower(btrim($5))
  ),
  wanted AS (
    SELECT DISTINCT customer_key FROM inv
    WHERE customer_key = btrim($5)
      OR code = btrim($5)
      OR (norm_name <> '' AND norm_name = $6)
      OR code IN (SELECT code FROM crm_match WHERE code IS NOT NULL)
      OR (norm_name <> '' AND norm_name IN (SELECT norm_name FROM crm_match WHERE norm_name <> ''))
  )`;

type ProductRow = {
  product_id: string | number | null;
  name: string;
  family: string;
  variant: string | null;
  needs_review: boolean;
  times: number;
  units: number;
  revenue: number;
  last_bought: string | null;
};

type FamilyRow = {
  family: string;
  times: number;
  order_days: number;
  /** Distinct days bought with a positive quantity ('YYYY-MM-DD'). */
  family_days: string[] | null;
  units: number;
  revenue: number;
  first_bought: string | null;
  last_bought: string | null;
};

function toProductStat(row: ProductRow): ProductStat {
  return {
    productId: row.product_id === null ? null : Number(row.product_id),
    name: row.name,
    family: row.family,
    variant: row.variant,
    needsReview: Boolean(row.needs_review),
    timesBought: Number(row.times) || 0,
    units: Number(row.units) || 0,
    revenue: cents(Number(row.revenue)),
    lastBought: row.last_bought,
  };
}

/**
 * What one customer buys, all time. `key` may be the sales key, a customer code, a customer name or
 * a CRM customer key (code, e-mail or name); several matching groups are shown as one customer.
 * The customer's revenue fields use `period`. Null when no counted invoice matches.
 */
export async function getSalesCustomerProducts(
  key: string,
  today: string,
  period: SalesPeriod = '12m',
): Promise<SalesCustomerProducts | null> {
  const wanted = String(key ?? '').trim();
  if (!wanted || wanted.length > 300) return null;
  const range = salesRange(period, today);
  const params = [...rangeParams(range), wanted, normalizeCustomerName(wanted)];
  const prefix = `WITH ${SALES_CTES}, ${WANTED_CTES},
    mine AS (SELECT * FROM inv WHERE customer_key IN (SELECT customer_key FROM wanted)),
    mine_pl AS (SELECT * FROM pl WHERE customer_key IN (SELECT customer_key FROM wanted))`;

  const [head, products, families] = await Promise.all([
    query<CustomerRow>(
      `${prefix},
      latest AS (
        SELECT customer_key, customer_name, norm_name FROM mine
        ORDER BY invoice_date DESC, invoice_number DESC LIMIT 1
      ),
      top_family AS (
        SELECT family FROM mine_pl GROUP BY family
        ORDER BY COALESCE(SUM(line_total) FILTER (WHERE ${IN_PERIOD}), 0) > 0 DESC,
          SUM(line_total) FILTER (WHERE ${IN_PERIOD}) DESC NULLS LAST, SUM(line_total) DESC, family
        LIMIT 1
      ),
      agg AS (
        SELECT array_agg(DISTINCT ${DAY('invoice_date')}) AS days, COUNT(*)::int AS invoices,
          ${moneyWhere('amount', IN_PERIOD)} AS revenue,
          ${moneyWhere('amount', IN_PREVIOUS)} AS prev_revenue,
          ${money('amount')} AS total_revenue,
          MAX(code) AS group_code
        FROM mine
      )
      SELECT latest.customer_key, latest.customer_name AS name, agg.group_code AS code, agg.days, agg.invoices,
        agg.revenue, agg.prev_revenue, agg.total_revenue, (SELECT family FROM top_family) AS top_family,
        ${crmKeySql('agg.group_code', 'latest.norm_name')} AS crm_key
      FROM agg CROSS JOIN latest`,
      params,
    ),
    query<ProductRow>(
      `${prefix}
      SELECT product_id, product_name AS name, MAX(family) AS family, MAX(variant) AS variant,
        bool_or(needs_review) AS needs_review,
        COUNT(DISTINCT invoice_number) FILTER (WHERE quantity > 0)::int AS times,
        ${units()} AS units,
        ${money('line_total')} AS revenue,
        ${DAY('MAX(invoice_date) FILTER (WHERE quantity > 0)')} AS last_bought
      FROM mine_pl
      GROUP BY product_id, product_name
      ORDER BY revenue DESC, name`,
      params,
    ),
    query<FamilyRow>(
      `${prefix}
      SELECT family,
        COUNT(DISTINCT invoice_number) FILTER (WHERE quantity > 0)::int AS times,
        COUNT(DISTINCT invoice_date) FILTER (WHERE quantity > 0)::int AS order_days,
        array_agg(DISTINCT ${DAY('invoice_date')}) FILTER (WHERE quantity > 0) AS family_days,
        ${units()} AS units,
        ${money('line_total')} AS revenue,
        ${DAY('MIN(invoice_date) FILTER (WHERE quantity > 0)')} AS first_bought,
        ${DAY('MAX(invoice_date) FILTER (WHERE quantity > 0)')} AS last_bought
      FROM mine_pl
      GROUP BY family
      ORDER BY revenue DESC, family`,
      params,
    ),
  ]);

  const customer = head[0] ? toSalesCustomer(head[0], today) : null;
  if (!customer) return null;

  const customerDays = head[0].days ?? [];
  const familyStats: FamilyStat[] = families.map((row) => {
    const lastBought = row.last_bought;
    const familyDays = row.family_days ?? [];
    const habit = familyHabit(familyDays, customerDays);
    return {
      family: row.family,
      timesBought: Number(row.times) || 0,
      orderDays: Number(row.order_days) || 0,
      units: Number(row.units) || 0,
      revenue: cents(Number(row.revenue)),
      firstBought: row.first_bought,
      lastBought,
      daysSinceLast: lastBought ? Math.max(0, daysBetween(lastBought, today)) : null,
      habitOrders: habit.habitOrders,
      missedOrders: habit.missedOrders,
      stopped: stoppedBuyingFamily({ familyDays, customerDays, usualGapDays: customer.usualGapDays, today }),
    };
  });

  return {
    customer,
    products: products.map(toProductStat),
    families: familyStats,
    stoppedFamilies: familyStats.filter((f) => f.stopped),
  };
}

// ---------------------------------------------------------------------------------------------
// Overview
// ---------------------------------------------------------------------------------------------

export type MonthRevenue = { month: string; revenue: number; invoices: number };

export type RankedItem = {
  productId: number | null;
  name: string;
  family: string;
  revenue: number;
  units: number;
  customers: number;
};

export type ReviewProduct = {
  productId: number | null;
  name: string;
  family: string;
  /** Lines on counted invoices, and their revenue (all time). */
  lines: number;
  revenue: number;
  lastSold: string | null;
};

export type SalesOverview = {
  range: SalesRange;
  revenue: number;
  previousRevenue: number;
  trend: number | null;
  invoices: number;
  previousInvoices: number;
  /** Customers with an invoice in the period. */
  activeBuyers: number;
  previousBuyers: number;
  /** Product lines only (no shipping), net of returns. */
  productRevenue: number;
  units: number;
  months: MonthRevenue[];
  topFamilies: RankedItem[];
  topProducts: RankedItem[];
  statusCounts: Record<ReorderStatus, number>;
  customerCount: number;
  /** Customers to call first: "time to reorder" and "stopped buying", most urgent first. */
  toCall: SalesCustomer[];
  /** The first NEEDS_REVIEW_SHOWN products that need a check, last sold first. */
  needsReview: ReviewProduct[];
  /** All products that need a check (needsReview holds at most NEEDS_REVIEW_SHOWN of them). */
  needsReviewCount: number;
  /** Product lines that have no product row (counted invoices). */
  unmatchedLines: number;
};

type RankedRow = {
  product_id?: string | number | null;
  name: string;
  family: string;
  revenue: number;
  units: number;
  customers: number;
};

const toRanked = (row: RankedRow): RankedItem => ({
  productId: row.product_id === null || row.product_id === undefined ? null : Number(row.product_id),
  name: row.name,
  family: row.family,
  revenue: cents(Number(row.revenue)),
  units: Number(row.units) || 0,
  customers: Number(row.customers) || 0,
});

/** Every month from `from` (or the first month with data) to today's month, zero-filled. */
function fillMonths(rows: Array<{ month: string; revenue: number; invoices: number }>, from: string | null, today: string): MonthRevenue[] {
  const byMonth = new Map(rows.map((r) => [r.month, r]));
  const first = from ? from.slice(0, 7) : rows.map((r) => r.month).sort()[0];
  if (!first) return [];
  return monthKeys(first, today.slice(0, 7)).map((month) => ({
    month,
    revenue: cents(Number(byMonth.get(month)?.revenue ?? 0)),
    invoices: Number(byMonth.get(month)?.invoices ?? 0),
  }));
}

export async function getSalesOverview(period: SalesPeriod, today: string): Promise<SalesOverview> {
  const range = salesRange(period, today);
  const params = rangeParams(range);
  // The chart starts at a month boundary: $1 = chartFrom, $2 = to ($3, $4 unused).
  const chartParams = [range.chartFrom, range.to, null, null];

  const [totals, productTotals, months, families, products, review, customers] = await Promise.all([
    query<{ revenue: number; prev_revenue: number; invoices: number; prev_invoices: number; buyers: number; prev_buyers: number }>(
      `WITH ${SALES_CTES}
      SELECT ${moneyWhere('amount', IN_PERIOD)} AS revenue,
        ${moneyWhere('amount', IN_PREVIOUS)} AS prev_revenue,
        COUNT(*) FILTER (WHERE ${IN_PERIOD})::int AS invoices,
        COUNT(*) FILTER (WHERE ${IN_PREVIOUS})::int AS prev_invoices,
        COUNT(DISTINCT customer_key) FILTER (WHERE ${IN_PERIOD})::int AS buyers,
        COUNT(DISTINCT customer_key) FILTER (WHERE ${IN_PREVIOUS})::int AS prev_buyers
      FROM inv`,
      params,
    ),
    query<{ revenue: number; units: number; unmatched: number }>(
      `WITH ${SALES_CTES}
      SELECT ${moneyWhere('line_total', IN_PERIOD)} AS revenue, ${units(IN_PERIOD)} AS units,
        COUNT(*) FILTER (WHERE product_id IS NULL)::int AS unmatched
      FROM pl`,
      params,
    ),
    query<{ month: string; revenue: number; invoices: number }>(
      `WITH ${SALES_CTES}
      SELECT to_char(invoice_date, 'YYYY-MM') AS month, ${money('amount')} AS revenue, COUNT(*)::int AS invoices
      FROM inv
      WHERE ($1::date IS NULL OR invoice_date >= $1::date) AND invoice_date < $2::date
      GROUP BY 1 ORDER BY 1`,
      chartParams,
    ),
    query<RankedRow>(
      `WITH ${SALES_CTES}
      SELECT family AS name, family, ${money('line_total')} AS revenue, ${units()} AS units,
        COUNT(DISTINCT customer_key)::int AS customers
      FROM pl WHERE ${IN_PERIOD}
      GROUP BY family
      ORDER BY revenue DESC, family
      LIMIT ${TOP_FAMILIES}`,
      params,
    ),
    query<RankedRow>(
      `WITH ${SALES_CTES}
      SELECT product_id, product_name AS name, MAX(family) AS family, ${money('line_total')} AS revenue, ${units()} AS units,
        COUNT(DISTINCT customer_key)::int AS customers
      FROM pl WHERE ${IN_PERIOD}
      GROUP BY product_id, product_name
      ORDER BY revenue DESC, name
      LIMIT ${TOP_PRODUCTS}`,
      params,
    ),
    query<{
      product_id: string | number | null;
      name: string;
      family: string;
      lines: number;
      revenue: number;
      last_sold: string | null;
      total: number;
    }>(
      `WITH ${SALES_CTES},
      used AS (
        SELECT product_id, COUNT(*)::int AS lines, SUM(line_total) AS revenue,
          MAX(invoice_date) FILTER (WHERE quantity > 0) AS last_sold
        FROM pl WHERE product_id IS NOT NULL GROUP BY product_id
      )
      SELECT p.id AS product_id, p.name, COALESCE(NULLIF(btrim(p.family), ''), btrim(p.name)) AS family, COALESCE(used.lines, 0) AS lines,
        COALESCE(ROUND(used.revenue, 2), 0)::float8 AS revenue, ${DAY('used.last_sold')} AS last_sold,
        COUNT(*) OVER ()::int AS total
      FROM products p
      LEFT JOIN used ON used.product_id = p.id
      WHERE p.needs_review
      ORDER BY used.last_sold DESC NULLS LAST, p.name
      LIMIT ${NEEDS_REVIEW_SHOWN}`,
      params,
    ),
    getSalesCustomers(period, today),
  ]);

  const t = totals[0];
  const revenue = cents(Number(t?.revenue ?? 0));
  const previousRevenue = cents(Number(t?.prev_revenue ?? 0));
  const toCall = customers
    .filter((c) => c.status === 'due' || c.status === 'lapsed')
    .sort(
      (a, b) =>
        REORDER_STATUS_PRIORITY[a.status] - REORDER_STATUS_PRIORITY[b.status] ||
        b.totalRevenue - a.totalRevenue ||
        a.name.localeCompare(b.name),
    )
    .slice(0, TO_CALL);

  const needsReview: ReviewProduct[] = review.map((row) => {
    return {
      productId: row.product_id === null ? null : Number(row.product_id),
      name: row.name,
      family: row.family,
      lines: Number(row.lines) || 0,
      revenue: cents(Number(row.revenue)),
      lastSold: row.last_sold,
    };
  });

  return {
    range,
    revenue,
    previousRevenue,
    trend: trendRatio(revenue, previousRevenue),
    invoices: Number(t?.invoices ?? 0),
    previousInvoices: Number(t?.prev_invoices ?? 0),
    activeBuyers: Number(t?.buyers ?? 0),
    previousBuyers: Number(t?.prev_buyers ?? 0),
    productRevenue: cents(Number(productTotals[0]?.revenue ?? 0)),
    units: Number(productTotals[0]?.units ?? 0),
    months: fillMonths(months, range.chartFrom, today),
    topFamilies: families.map(toRanked),
    topProducts: products.map(toRanked),
    statusCounts: countByStatus(customers),
    customerCount: customers.length,
    toCall,
    needsReview,
    needsReviewCount: Number(review[0]?.total ?? 0),
    unmatchedLines: Number(productTotals[0]?.unmatched ?? 0),
  };
}

// ---------------------------------------------------------------------------------------------
// Families and products
// ---------------------------------------------------------------------------------------------

export type FamilyListItem = {
  family: string;
  /** Same as family (so sortProducts works on families and products alike). */
  name: string;
  products: number;
  needsReview: boolean;
  revenue: number;
  previousRevenue: number;
  trend: number | null;
  units: number;
  customers: number;
  /** Last day sold with a positive quantity, any time. */
  lastSold: string | null;
};

export type ProductListItem = FamilyListItem & {
  productId: number | null;
  name: string;
  variant: string | null;
};

type ListRow = {
  product_id?: string | number | null;
  name?: string;
  variant?: string | null;
  family: string;
  products?: number;
  needs_review: boolean;
  revenue: number;
  prev_revenue: number;
  units: number;
  customers: number;
  last_sold: string | null;
};

function toFamilyItem(row: ListRow): FamilyListItem {
  const revenue = cents(Number(row.revenue));
  const previousRevenue = cents(Number(row.prev_revenue));
  return {
    family: row.family,
    name: row.family,
    products: Number(row.products ?? 1) || 0,
    needsReview: Boolean(row.needs_review),
    revenue,
    previousRevenue,
    trend: trendRatio(revenue, previousRevenue),
    units: Number(row.units) || 0,
    customers: Number(row.customers) || 0,
    lastSold: row.last_sold,
  };
}

const LIST_METRICS = `${moneyWhere('line_total', IN_PERIOD)} AS revenue,
        ${moneyWhere('line_total', IN_PREVIOUS)} AS prev_revenue,
        ${units(IN_PERIOD)} AS units,
        COUNT(DISTINCT customer_key) FILTER (WHERE ${IN_PERIOD} AND quantity > 0)::int AS customers,
        ${DAY('MAX(invoice_date) FILTER (WHERE quantity > 0)')} AS last_sold,
        bool_or(needs_review) AS needs_review`;

/** Every family that was ever sold, with numbers for the period. Not sorted: use sortProducts. */
export async function getSalesFamilies(period: SalesPeriod, today: string): Promise<FamilyListItem[]> {
  const rows = await query<ListRow>(
    `WITH ${SALES_CTES}
    SELECT family, COUNT(DISTINCT COALESCE(product_id::text, product_name))::int AS products, ${LIST_METRICS}
    FROM pl GROUP BY family`,
    rangeParams(salesRange(period, today)),
  );
  return rows.map(toFamilyItem);
}

/** Every product that was ever sold, with numbers for the period. Not sorted: use sortProducts. */
export async function getSalesProducts(period: SalesPeriod, today: string): Promise<ProductListItem[]> {
  const rows = await query<ListRow>(
    `WITH ${SALES_CTES}
    SELECT product_id, product_name AS name, MAX(variant) AS variant, MAX(family) AS family, ${LIST_METRICS}
    FROM pl GROUP BY product_id, product_name`,
    rangeParams(salesRange(period, today)),
  );
  return rows.map((row) => ({
    ...toFamilyItem(row),
    productId: row.product_id === null || row.product_id === undefined ? null : Number(row.product_id),
    name: row.name ?? row.family,
    variant: row.variant ?? null,
    products: 1,
  }));
}

// ---------------------------------------------------------------------------------------------
// One family
// ---------------------------------------------------------------------------------------------

export type FamilyVariant = {
  productId: number | null;
  name: string;
  variant: string | null;
  needsReview: boolean;
  /** In the period. */
  units: number;
  revenue: number;
  customers: number;
  /** All time. */
  totalUnits: number;
  lastSold: string | null;
};

export type FamilyCustomer = {
  key: string;
  name: string;
  code: string | null;
  href: string | null;
  /** Invoices with this family (positive quantity), all time. */
  timesBought: number;
  orderDays: number;
  units: number;
  revenue: number;
  /** Revenue of this family in the selected period. */
  periodRevenue: number;
  firstBought: string | null;
  lastBought: string | null;
  /** The customer's own reorder status (all products). */
  status: ReorderStatus;
  usualGapDays: number;
  /** The customer's order days from the first to the last day it bought the family. */
  habitOrders: number;
  /** The customer's order days since it last bought the family. */
  missedOrders: number;
  customerLastOrder: string;
  stopped: boolean;
};

export type SalesFamily = {
  family: string;
  range: SalesRange;
  revenue: number;
  previousRevenue: number;
  trend: number | null;
  units: number;
  variants: FamilyVariant[];
  months: MonthRevenue[];
  /** Everyone who bought the family, last bought first. */
  customers: FamilyCustomer[];
  /** Customers who stopped buying the family while still ordering other things. */
  stoppedCustomers: FamilyCustomer[];
};

/** One family exactly as stored (never merged with a similar name); null when it was never sold. */
export async function getSalesFamily(family: string, period: SalesPeriod, today: string): Promise<SalesFamily | null> {
  const name = String(family ?? '').trim();
  if (!name || name.length > 200) return null;
  const range = salesRange(period, today);
  const params = [...rangeParams(range), name];
  const prefix = `WITH ${SALES_CTES},
    fpl AS (SELECT * FROM pl WHERE family = $5)`;

  const [totals, variants, months, buyers] = await Promise.all([
    query<{ lines: number; revenue: number; prev_revenue: number; units: number }>(
      `${prefix}
      SELECT COUNT(*)::int AS lines, ${moneyWhere('line_total', IN_PERIOD)} AS revenue,
        ${moneyWhere('line_total', IN_PREVIOUS)} AS prev_revenue, ${units(IN_PERIOD)} AS units
      FROM fpl`,
      params,
    ),
    query<{
      product_id: string | number | null;
      name: string;
      variant: string | null;
      needs_review: boolean;
      units: number;
      revenue: number;
      customers: number;
      total_units: number;
      last_sold: string | null;
    }>(
      `${prefix}
      SELECT product_id, product_name AS name, MAX(variant) AS variant, bool_or(needs_review) AS needs_review,
        ${units(IN_PERIOD)} AS units, ${moneyWhere('line_total', IN_PERIOD)} AS revenue,
        COUNT(DISTINCT customer_key) FILTER (WHERE ${IN_PERIOD} AND quantity > 0)::int AS customers,
        ${units()} AS total_units,
        ${DAY('MAX(invoice_date) FILTER (WHERE quantity > 0)')} AS last_sold
      FROM fpl GROUP BY product_id, product_name
      ORDER BY revenue DESC, total_units DESC, name`,
      params,
    ),
    query<{ month: string; revenue: number; invoices: number }>(
      `${prefix}
      SELECT to_char(invoice_date, 'YYYY-MM') AS month, ${money('line_total')} AS revenue,
        COUNT(DISTINCT invoice_number)::int AS invoices
      FROM fpl
      WHERE ($6::date IS NULL OR invoice_date >= $6::date) AND invoice_date < $2::date
      GROUP BY 1 ORDER BY 1`,
      [...params, range.chartFrom],
    ),
    query<{
      customer_key: string;
      name: string | null;
      code: string | null;
      crm_key: string | null;
      days: string[] | null;
      times: number;
      order_days: number;
      family_days: string[] | null;
      units: number;
      revenue: number;
      period_revenue: number;
      first_bought: string | null;
      last_bought: string | null;
    }>(
      `${prefix},
      fam AS (
        SELECT customer_key,
          COUNT(DISTINCT invoice_number) FILTER (WHERE quantity > 0)::int AS times,
          COUNT(DISTINCT invoice_date) FILTER (WHERE quantity > 0)::int AS order_days,
          array_agg(DISTINCT ${DAY('invoice_date')}) FILTER (WHERE quantity > 0) AS family_days,
          ${units()} AS units,
          ${money('line_total')} AS revenue,
          ${moneyWhere('line_total', IN_PERIOD)} AS period_revenue,
          ${DAY('MIN(invoice_date) FILTER (WHERE quantity > 0)')} AS first_bought,
          ${DAY('MAX(invoice_date) FILTER (WHERE quantity > 0)')} AS last_bought
        FROM fpl GROUP BY customer_key
      ),
      cust AS (
        SELECT customer_key, array_agg(DISTINCT ${DAY('invoice_date')}) AS days, MAX(code) AS group_code
        FROM inv WHERE customer_key IN (SELECT customer_key FROM fam)
        GROUP BY customer_key
      ),
      latest AS (
        SELECT DISTINCT ON (customer_key) customer_key, customer_name, norm_name
        FROM inv WHERE customer_key IN (SELECT customer_key FROM fam)
        ORDER BY customer_key, invoice_date DESC, invoice_number DESC
      )
      SELECT fam.*, latest.customer_name AS name, cust.group_code AS code, cust.days,
        ${crmKeySql('cust.group_code', 'latest.norm_name')} AS crm_key
      FROM fam
      JOIN cust ON cust.customer_key = fam.customer_key
      JOIN latest ON latest.customer_key = fam.customer_key
      ORDER BY fam.last_bought DESC NULLS LAST, fam.revenue DESC`,
      params,
    ),
  ]);

  if (!totals[0] || Number(totals[0].lines) === 0) return null;
  const revenue = cents(Number(totals[0].revenue));
  const previousRevenue = cents(Number(totals[0].prev_revenue));

  const customers: FamilyCustomer[] = [];
  for (const row of buyers) {
    const reorder = customerReorder(row.days ?? [], today);
    if (!reorder) continue;
    const familyDays = row.family_days ?? [];
    const customerDays = row.days ?? [];
    const habit = familyHabit(familyDays, customerDays);
    customers.push({
      key: row.customer_key,
      name: row.name?.trim() || row.code || row.customer_key,
      code: row.code,
      href: crmHref(row.crm_key),
      timesBought: Number(row.times) || 0,
      orderDays: Number(row.order_days) || 0,
      units: Number(row.units) || 0,
      revenue: cents(Number(row.revenue)),
      periodRevenue: cents(Number(row.period_revenue)),
      firstBought: row.first_bought,
      lastBought: row.last_bought,
      status: reorder.status,
      usualGapDays: reorder.usualGapDays,
      habitOrders: habit.habitOrders,
      missedOrders: habit.missedOrders,
      customerLastOrder: reorder.lastOrder,
      stopped: stoppedBuyingFamily({ familyDays, customerDays, usualGapDays: reorder.usualGapDays, today }),
    });
  }

  return {
    family: name,
    range,
    revenue,
    previousRevenue,
    trend: trendRatio(revenue, previousRevenue),
    units: Number(totals[0].units) || 0,
    variants: variants.map((row) => ({
      productId: row.product_id === null ? null : Number(row.product_id),
      name: row.name,
      variant: row.variant,
      needsReview: Boolean(row.needs_review),
      units: Number(row.units) || 0,
      revenue: cents(Number(row.revenue)),
      customers: Number(row.customers) || 0,
      totalUnits: Number(row.total_units) || 0,
      lastSold: row.last_sold,
    })),
    months: fillMonths(months, range.chartFrom, today),
    customers,
    stoppedCustomers: customers.filter((c) => c.stopped).sort((a, b) => b.revenue - a.revenue),
  };
}

/**
 * True when `error` says the sales tables (migration 003) or a column they need are not there yet
 * (Postgres undefined_table / undefined_column). Pages show "no sales data yet" instead of an error.
 */
export function isSalesSchemaMissing(error: unknown): boolean {
  const code = error && typeof error === 'object' ? (error as { code?: unknown }).code : undefined;
  return code === '42P01' || code === '42703';
}
