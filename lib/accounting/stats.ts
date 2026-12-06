// Totals for the Goods overview (/tax) and the Periods page. Every sum is per currency
// (CURRENCY_SQL) and, unless the user includes everything, over bookable records only
// (bookable.ts). The builders are pure and unit-tested; the runners below them query the kind's DB.

import { bookableSql, totalsFilterSql, voidedSql, type IncludeMode } from './bookable';
import { getRecordColumns } from './columns';
import { accountingKind, type AccountingKind, type AccountingKindConfig } from './kinds';
import { buildRecordFilters, CURRENCY_SQL, type ColumnSet, type RecordFilters, type SqlQuery } from './sql';

type TableRef = Pick<AccountingKindConfig, 'table'>;

/** Today in the business time zone, as a DATE expression. */
const TODAY_SQL = `(now() AT TIME ZONE 'Europe/Amsterdam')::date`;
const MONTH_START_SQL = `date_trunc('month', ${TODAY_SQL})::date`;

/** Duplicate condition: status 'duplicate', or the is_duplicate flag when the column exists. */
export function duplicateSql(columns: ColumnSet): string {
  return columns.has('is_duplicate')
    ? `(status = 'duplicate' OR COALESCE(is_duplicate, false) = true)`
    : `status = 'duplicate'`;
}

/** Per-currency KPIs of the records the totals count. */
export function buildCurrencyTotalsQuery(cfg: TableRef, columns: ColumnSet, mode: IncludeMode): SqlQuery {
  const filter = totalsFilterSql(columns, mode);
  const thisMonth = `invoice_date >= ${MONTH_START_SQL} AND invoice_date < (${MONTH_START_SQL} + interval '1 month')`;
  return {
    text: `
    SELECT ${CURRENCY_SQL} AS currency,
      COUNT(*)::int AS count,
      COALESCE(SUM(total_amount), 0)::text AS total,
      COALESCE(SUM(vat_amount), 0)::text AS vat,
      COALESCE(SUM(total_amount) FILTER (WHERE ${thisMonth}), 0)::text AS month_total,
      (COUNT(*) FILTER (WHERE ${thisMonth}))::int AS month_count,
      COALESCE(AVG(total_amount), 0)::text AS average
    FROM ${cfg.table}
    WHERE ${filter}
    GROUP BY 1
    ORDER BY 1
    `,
    params: [],
  };
}

/** Records that exist but are not counted (not voided, not in the totals filter), per currency. */
export function buildExcludedTotalsQuery(cfg: TableRef, columns: ColumnSet, mode: IncludeMode): SqlQuery {
  return {
    text: `
    SELECT ${CURRENCY_SQL} AS currency,
      COUNT(*)::int AS count,
      COALESCE(SUM(total_amount), 0)::text AS total
    FROM ${cfg.table}
    WHERE NOT (${voidedSql(columns)}) AND NOT (${totalsFilterSql(columns, mode)})
    GROUP BY 1
    ORDER BY 1
    `,
    params: [],
  };
}

/** Workflow counts over every record that is not voided, plus the voided count. */
export function buildRecordCountsQuery(cfg: TableRef, columns: ColumnSet): SqlQuery {
  const live = `NOT (${voidedSql(columns)})`;
  return {
    text: `
    SELECT
      (COUNT(*) FILTER (WHERE ${live}))::int AS records,
      (COUNT(*) FILTER (WHERE ${live} AND status = 'manual_review'))::int AS manual_review,
      (COUNT(*) FILTER (WHERE ${live} AND ${duplicateSql(columns)}))::int AS duplicates,
      (COUNT(*) FILTER (WHERE ${live} AND invoice_date IS NULL))::int AS undated,
      (COUNT(*) FILTER (WHERE ${voidedSql(columns)}))::int AS voided
    FROM ${cfg.table}
    `,
    params: [],
  };
}

/** Top suppliers by spend, per (supplier, currency). */
export function buildTopSuppliersQuery(cfg: TableRef, columns: ColumnSet, mode: IncludeMode, limit = 8): SqlQuery {
  return {
    text: `
    SELECT company_name, ${CURRENCY_SQL} AS currency,
      COUNT(*)::int AS invoices,
      COALESCE(SUM(total_amount), 0)::text AS total
    FROM ${cfg.table}
    WHERE ${totalsFilterSql(columns, mode)}
    GROUP BY 1, 2
    ORDER BY COALESCE(SUM(total_amount), 0) DESC, 1
    LIMIT $1
    `,
    params: [limit],
  };
}

/** Spend per month and currency for the latest `months` months that have dated records. */
export function buildMonthlyTotalsQuery(cfg: TableRef, columns: ColumnSet, mode: IncludeMode, months = 6): SqlQuery {
  const filter = totalsFilterSql(columns, mode);
  return {
    text: `
    SELECT to_char(date_trunc('month', invoice_date), 'YYYY-MM') AS month,
      ${CURRENCY_SQL} AS currency,
      COALESCE(SUM(total_amount), 0)::text AS total,
      COALESCE(SUM(vat_amount), 0)::text AS vat
    FROM ${cfg.table}
    WHERE ${filter}
      AND invoice_date IS NOT NULL
      AND date_trunc('month', invoice_date) IN (
        SELECT DISTINCT date_trunc('month', invoice_date)
        FROM ${cfg.table}
        WHERE ${filter} AND invoice_date IS NOT NULL
        ORDER BY 1 DESC
        LIMIT $1
      )
    GROUP BY 1, 2
    ORDER BY 1 DESC, 2
    `,
    params: [months],
  };
}

/** Records per status (not voided), and how many of them the totals count. */
export function buildStatusSummaryQuery(cfg: TableRef, columns: ColumnSet, mode: IncludeMode): SqlQuery {
  return {
    text: `
    SELECT COALESCE(status, 'unknown') AS status,
      COUNT(*)::int AS count,
      (COUNT(*) FILTER (WHERE ${totalsFilterSql(columns, mode)}))::int AS counted
    FROM ${cfg.table}
    WHERE NOT (${voidedSql(columns)})
    GROUP BY 1
    ORDER BY 2 DESC, 1
    `,
    params: [],
  };
}

/** Bookable totals per quarter and currency for invoice dates in [from, to). */
export function buildQuarterTotalsQuery(cfg: TableRef, columns: ColumnSet, from: string, to: string): SqlQuery {
  return {
    text: `
    SELECT EXTRACT(YEAR FROM invoice_date)::int AS year,
      EXTRACT(QUARTER FROM invoice_date)::int AS quarter,
      ${CURRENCY_SQL} AS currency,
      COUNT(*)::int AS count,
      COALESCE(SUM(total_amount), 0)::text AS total,
      COALESCE(SUM(vat_amount), 0)::text AS vat
    FROM ${cfg.table}
    WHERE ${bookableSql(columns)}
      AND invoice_date >= $1::date
      AND invoice_date < $2::date
    GROUP BY 1, 2, 3
    ORDER BY 1 DESC, 2 DESC, 3
    `,
    params: [from, to],
  };
}

// ---------------------------------------------------------------------------------------------
// Runners
// ---------------------------------------------------------------------------------------------

export type CurrencyTotals = {
  currency: string;
  count: number;
  total: string;
  vat: string;
  month_total: string;
  month_count: number;
  average: string;
};

export type ExcludedTotals = { currency: string; count: number; total: string };

export type RecordCounts = {
  records: number;
  manual_review: number;
  duplicates: number;
  undated: number;
  voided: number;
};

export type SupplierTotals = { company_name: string | null; currency: string; invoices: number; total: string };

export type MonthTotals = { month: string; currency: string; total: string; vat: string };

export type StatusSummary = { status: string; count: number; counted: number };

export type AccountingOverview = {
  mode: IncludeMode;
  /** Optional columns found (so the page can say whether voiding exists yet). */
  hasVoidColumns: boolean;
  totals: CurrencyTotals[];
  excluded: ExcludedTotals[];
  counts: RecordCounts;
  suppliers: SupplierTotals[];
  months: MonthTotals[];
  statuses: StatusSummary[];
};

const EMPTY_COUNTS: RecordCounts = { records: 0, manual_review: 0, duplicates: 0, undated: 0, voided: 0 };

/** Everything the overview page shows, for one kind. */
export async function getAccountingOverview(
  kind: AccountingKind | AccountingKindConfig,
  mode: IncludeMode,
): Promise<AccountingOverview> {
  const cfg = accountingKind(kind);
  const columns = await getRecordColumns(cfg);
  const run = <T extends Record<string, unknown>>(q: SqlQuery) => cfg.query<T>(q.text, q.params);

  const [totals, excluded, counts, suppliers, months, statuses] = await Promise.all([
    run<CurrencyTotals>(buildCurrencyTotalsQuery(cfg, columns, mode)),
    run<ExcludedTotals>(buildExcludedTotalsQuery(cfg, columns, mode)),
    run<RecordCounts>(buildRecordCountsQuery(cfg, columns)),
    run<SupplierTotals>(buildTopSuppliersQuery(cfg, columns, mode)),
    run<MonthTotals>(buildMonthlyTotalsQuery(cfg, columns, mode)),
    run<StatusSummary>(buildStatusSummaryQuery(cfg, columns, mode)),
  ]);

  return {
    mode,
    hasVoidColumns: columns.has('voided_at'),
    totals,
    excluded,
    counts: counts[0] ?? EMPTY_COUNTS,
    suppliers,
    months,
    statuses,
  };
}

export type QuarterTotals = { period: string; currency: string; count: number; total: string; vat: string };

/** Bookable totals per quarter ('2026-Q3') and currency for invoice dates in [from, to). */
export async function getQuarterTotals(
  kind: AccountingKind | AccountingKindConfig,
  from: string,
  to: string,
): Promise<QuarterTotals[]> {
  const cfg = accountingKind(kind);
  const columns = await getRecordColumns(cfg);
  const q = buildQuarterTotalsQuery(cfg, columns, from, to);
  const rows = await cfg.query<{ year: number; quarter: number; currency: string; count: number; total: string; vat: string }>(
    q.text,
    q.params,
  );
  return rows.map((row) => ({
    period: `${row.year}-Q${row.quarter}`,
    currency: row.currency,
    count: Number(row.count),
    total: row.total,
    vat: row.vat,
  }));
}

// ---------------------------------------------------------------------------------------------
// Read-only helpers for the purchases charts (goods overview, expenses list). Same rules as above:
// per currency, the totals filter of `mode` (bookable unless include=all; voided never counts).
// ---------------------------------------------------------------------------------------------

/** Per-currency count, total and VAT for invoice dates in [from, to). */
export function buildRangeTotalsQuery(cfg: TableRef, columns: ColumnSet, mode: IncludeMode, from: string, to: string): SqlQuery {
  return {
    text: `
    SELECT ${CURRENCY_SQL} AS currency,
      COUNT(*)::int AS count,
      COALESCE(SUM(total_amount), 0)::text AS total,
      COALESCE(SUM(vat_amount), 0)::text AS vat
    FROM ${cfg.table}
    WHERE ${totalsFilterSql(columns, mode)}
      AND invoice_date >= $1::date
      AND invoice_date < $2::date
    GROUP BY 1
    ORDER BY 1
    `,
    params: [from, to],
  };
}

/** Per month ('YYYY-MM') and currency: count, total and VAT for invoice dates on or after `from`. */
export function buildMonthsSinceQuery(cfg: TableRef, columns: ColumnSet, mode: IncludeMode, from: string): SqlQuery {
  return {
    text: `
    SELECT to_char(date_trunc('month', invoice_date), 'YYYY-MM') AS month,
      ${CURRENCY_SQL} AS currency,
      COUNT(*)::int AS count,
      COALESCE(SUM(total_amount), 0)::text AS total,
      COALESCE(SUM(vat_amount), 0)::text AS vat
    FROM ${cfg.table}
    WHERE ${totalsFilterSql(columns, mode)}
      AND invoice_date >= $1::date
    GROUP BY 1, 2
    ORDER BY 1, 2
    `,
    params: [from],
  };
}

/** Per category and currency for invoice dates in [from, to); null when the table has no category column. */
export function buildCategoryTotalsQuery(
  cfg: TableRef,
  columns: ColumnSet,
  mode: IncludeMode,
  from: string,
  to: string,
): SqlQuery | null {
  if (!columns.has('category')) return null;
  return {
    text: `
    SELECT NULLIF(btrim(category), '') AS category,
      ${CURRENCY_SQL} AS currency,
      COUNT(*)::int AS count,
      COALESCE(SUM(total_amount), 0)::text AS total
    FROM ${cfg.table}
    WHERE ${totalsFilterSql(columns, mode)}
      AND invoice_date >= $1::date
      AND invoice_date < $2::date
    GROUP BY 1, 2
    ORDER BY COALESCE(SUM(total_amount), 0) DESC, 1
    `,
    params: [from, to],
  };
}

export type RangeTotals = { currency: string; count: number; total: string; vat: string };
export type MonthCountTotals = { month: string; currency: string; count: number; total: string; vat: string };
export type CategoryTotals = { category: string | null; currency: string; count: number; total: string };

/** Per-currency totals for invoice dates in [from, to). */
export async function getRangeTotals(
  kind: AccountingKind | AccountingKindConfig,
  mode: IncludeMode,
  from: string,
  to: string,
): Promise<RangeTotals[]> {
  const cfg = accountingKind(kind);
  const columns = await getRecordColumns(cfg);
  const q = buildRangeTotalsQuery(cfg, columns, mode, from, to);
  return cfg.query<RangeTotals>(q.text, q.params);
}

/** Totals per month and currency for invoice dates on or after `from` (YYYY-MM-DD). */
export async function getMonthTotalsSince(
  kind: AccountingKind | AccountingKindConfig,
  mode: IncludeMode,
  from: string,
): Promise<MonthCountTotals[]> {
  const cfg = accountingKind(kind);
  const columns = await getRecordColumns(cfg);
  const q = buildMonthsSinceQuery(cfg, columns, mode, from);
  return cfg.query<MonthCountTotals>(q.text, q.params);
}

/** Totals per category and currency for invoice dates in [from, to); [] without a category column. */
export async function getCategoryTotals(
  kind: AccountingKind | AccountingKindConfig,
  mode: IncludeMode,
  from: string,
  to: string,
): Promise<CategoryTotals[]> {
  const cfg = accountingKind(kind);
  const columns = await getRecordColumns(cfg);
  const q = buildCategoryTotalsQuery(cfg, columns, mode, from, to);
  return q ? cfg.query<CategoryTotals>(q.text, q.params) : [];
}

/** Records per status (not voided); same query as the overview's status summary. */
export async function getStatusCounts(kind: AccountingKind | AccountingKindConfig): Promise<StatusSummary[]> {
  const cfg = accountingKind(kind);
  const columns = await getRecordColumns(cfg);
  const q = buildStatusSummaryQuery(cfg, columns, 'bookable');
  return cfg.query<StatusSummary>(q.text, q.params);
}

/**
 * Records per status among the rows the list shows for `filters`, ignoring the status filter
 * itself (so each status tab shows how many rows it would list). Same WHERE as the list
 * (buildRecordFilters): voided rows only when "Show voided" is on.
 */
export function buildFilteredStatusCountsQuery(cfg: TableRef, columns: ColumnSet, filters: RecordFilters): SqlQuery {
  const { where, params } = buildRecordFilters({ ...filters, status: undefined }, [], columns);
  return {
    text: `
    SELECT COALESCE(status, 'unknown') AS status,
      COUNT(*)::int AS count
    FROM ${cfg.table}
    ${where}
    GROUP BY 1
    ORDER BY 2 DESC, 1
    `,
    params,
  };
}

export type StatusCount = { status: string; count: number };

/** Rows per status for the list's filters (status filter ignored). */
export async function getFilteredStatusCounts(kind: AccountingKind | AccountingKindConfig, filters: RecordFilters): Promise<StatusCount[]> {
  const cfg = accountingKind(kind);
  const columns = await getRecordColumns(cfg);
  const q = buildFilteredStatusCountsQuery(cfg, columns, filters);
  return cfg.query<StatusCount>(q.text, q.params);
}
