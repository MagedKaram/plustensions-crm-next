// Goods / expense accounting reports (month, quarter, year).
//
// Totals count bookable records only (lib/accounting/bookable.ts) unless the page asks for
// include=all; voided records never count. Rows without invoice_date cannot be placed in a period:
// they are counted separately ("needs a date"). The BTW split per rate is computed here, on the
// server, so line_items never reach the browser; the client only gets slim display rows.

import type { QueryResultRow } from 'pg';

import { totalsFilterSql, voidedSql, type IncludeMode } from './accounting/bookable';
import { getRecordColumns, type RecordColumns } from './accounting/columns';
import { accountingKind, type AccountingKind } from './accounting/kinds';
import { reportCurrencySql, summarizeBtw, type BtwCurrencySummary } from './btw';
import { getRange, selectionPart, type ReportPeriod, type ReportRange, type ReportSelection } from './report-range';

export type ReportKind = AccountingKind;

// ReportPeriod and getRange live in ./report-range (pure, unit-tested).
export type { ReportPeriod };

/** One record as shown in the report table and the PDF (no IBAN, notes or line items). */
export type ReportRow = {
  id: string;
  invoice_date: string;
  company_name: string;
  invoice_number: string;
  vat_number: string;
  currency: string;
  subtotal_excl_vat: string | null;
  vat_amount: string | null;
  total_amount: string | null;
  status: string | null;
  is_duplicate: boolean;
  google_drive_url: string | null;
};

type TransactionRow = QueryResultRow &
  Omit<ReportRow, 'is_duplicate'> & {
    is_duplicate: boolean | null;
    vat_rate: string | null;
    line_items: unknown;
    shipping_amount: string | null;
    discount_amount: string | null;
  };

export type ReportSummary = {
  currency: string;
  invoice_count: string;
  subtotal: string;
  shipping: string;
  discount: string;
  vat: string;
  total: string;
};

export type MonthlyBreakdown = {
  month: string;
  currency: string;
  invoice_count: string;
  subtotal: string;
  vat: string;
  total: string;
};

export type ExcludedReason = 'voided' | 'duplicate' | 'manual_review' | 'other';

/** Records in the period that the totals leave out, per reason and currency. */
export type ExcludedRow = {
  reason: ExcludedReason;
  currency: string;
  count: string;
  total: string;
};

/**
 * Records without invoice_date (they cannot be placed in any period), per currency. Every
 * non-voided record counts, whatever the include mode, so the number matches the list behind
 * ?undated=1 (which shows duplicates and manual-review records too).
 */
export type UndatedRow = {
  currency: string;
  count: string;
  total: string;
};

export type AccountingReport = {
  include: IncludeMode;
  range: ReportRange;
  transactions: ReportRow[];
  summary: ReportSummary[];
  /** Per month and currency; filled for quarter and year reports. */
  monthlyBreakdown: MonthlyBreakdown[];
  excluded: ExcludedRow[];
  undated: UndatedRow[];
  btw: BtwCurrencySummary[];
};

/**
 * Currency group of a record: trimmed and upper-cased, empty or NULL counts as EUR, '€' is EUR;
 * any other value ('$', 'XYZ') keeps its own group and is never folded into EUR. Same result as
 * reportCurrency() in lib/btw.ts, which the TS merges use.
 */
export const CURRENCY_SQL = reportCurrencySql('currency');

const IN_RANGE = `invoice_date >= $1::date AND invoice_date < $2::date`;

export type ReportSql = {
  /** $1 from, $2 to */
  transactions: string;
  /** $1 from, $2 to */
  summary: string;
  /** $1 from, $2 to */
  breakdown: string;
  /** $1 from, $2 to */
  excluded: string;
  /** no parameters */
  undated: string;
  /** no parameters */
  years: string;
  /** no parameters */
  latestDate: string;
};

/**
 * The report queries for one table. Pure, so the include-mode filtering is unit-tested.
 * `table` must already be a validated identifier (lib/accounting/kinds.ts).
 */
export function buildReportSql(table: string, columns: RecordColumns, include: IncludeMode): ReportSql {
  const counted = totalsFilterSql(columns, include);
  const notVoided = totalsFilterSql(columns, 'all');
  const duplicate = columns.has('is_duplicate')
    ? `(status = 'duplicate' OR COALESCE(is_duplicate, false))`
    : `status = 'duplicate'`;
  const reason = `CASE WHEN ${voidedSql(columns)} THEN 'voided' WHEN ${duplicate} THEN 'duplicate' WHEN status = 'manual_review' THEN 'manual_review' ELSE 'other' END`;
  const isDuplicate = columns.has('is_duplicate') ? 'COALESCE(is_duplicate, false)' : 'false';

  return {
    transactions: `
      SELECT
        id::text AS id,
        invoice_date::text AS invoice_date,
        COALESCE(company_name, '') AS company_name,
        COALESCE(invoice_number, '') AS invoice_number,
        COALESCE(vat_number, '') AS vat_number,
        ${CURRENCY_SQL} AS currency,
        subtotal_excl_vat::text AS subtotal_excl_vat,
        vat_rate::text AS vat_rate,
        vat_amount::text AS vat_amount,
        total_amount::text AS total_amount,
        shipping_amount::text AS shipping_amount,
        discount_amount::text AS discount_amount,
        line_items,
        google_drive_url,
        status,
        ${isDuplicate} AS is_duplicate
      FROM ${table}
      WHERE ${IN_RANGE} AND ${counted}
      ORDER BY invoice_date ASC, processed_at ASC NULLS LAST, id ASC`,
    summary: `
      SELECT
        ${CURRENCY_SQL} AS currency,
        COUNT(*)::text AS invoice_count,
        COALESCE(SUM(subtotal_excl_vat), 0)::text AS subtotal,
        COALESCE(SUM(shipping_amount), 0)::text AS shipping,
        COALESCE(SUM(discount_amount), 0)::text AS discount,
        COALESCE(SUM(vat_amount), 0)::text AS vat,
        COALESCE(SUM(total_amount), 0)::text AS total
      FROM ${table}
      WHERE ${IN_RANGE} AND ${counted}
      GROUP BY 1
      ORDER BY 1`,
    breakdown: `
      SELECT
        to_char(date_trunc('month', invoice_date), 'YYYY-MM') AS month,
        ${CURRENCY_SQL} AS currency,
        COUNT(*)::text AS invoice_count,
        COALESCE(SUM(subtotal_excl_vat), 0)::text AS subtotal,
        COALESCE(SUM(vat_amount), 0)::text AS vat,
        COALESCE(SUM(total_amount), 0)::text AS total
      FROM ${table}
      WHERE ${IN_RANGE} AND ${counted}
      GROUP BY 1, 2
      ORDER BY 1, 2`,
    excluded: `
      SELECT
        ${reason} AS reason,
        ${CURRENCY_SQL} AS currency,
        COUNT(*)::text AS count,
        COALESCE(SUM(total_amount), 0)::text AS total
      FROM ${table}
      WHERE ${IN_RANGE} AND NOT ${counted}
      GROUP BY 1, 2
      ORDER BY 1, 2`,
    undated: `
      SELECT
        ${CURRENCY_SQL} AS currency,
        COUNT(*)::text AS count,
        COALESCE(SUM(total_amount), 0)::text AS total
      FROM ${table}
      WHERE invoice_date IS NULL AND ${notVoided}
      GROUP BY 1
      ORDER BY 1`,
    years: `
      SELECT DISTINCT EXTRACT(YEAR FROM invoice_date)::int AS year
      FROM ${table}
      WHERE invoice_date IS NOT NULL AND ${notVoided}
      ORDER BY year DESC`,
    latestDate: `
      SELECT MAX(invoice_date)::text AS latest_date
      FROM ${table}
      WHERE ${notVoided}`,
  };
}

async function reportContext(kind: ReportKind, include: IncludeMode) {
  const cfg = accountingKind(kind);
  const columns = await getRecordColumns(cfg);
  return { cfg, sql: buildReportSql(cfg.table, columns, include) };
}

export async function getAvailableReportYears(kind: ReportKind): Promise<number[]> {
  const { cfg, sql } = await reportContext(kind, 'all');
  const rows = await cfg.query<{ year: number }>(sql.years);
  return rows.map((row) => Number(row.year)).filter((year) => Number.isInteger(year));
}

/** The latest invoice_date of a non-voided record ('YYYY-MM-DD'), or null. */
export async function getLatestReportDate(kind: ReportKind): Promise<string | null> {
  const { cfg, sql } = await reportContext(kind, 'all');
  const rows = await cfg.query<{ latest_date: string | null }>(sql.latestDate);
  return rows[0]?.latest_date || null;
}

function slimRow(row: TransactionRow): ReportRow {
  return {
    id: String(row.id),
    invoice_date: row.invoice_date,
    company_name: row.company_name,
    invoice_number: row.invoice_number,
    vat_number: row.vat_number,
    currency: row.currency,
    subtotal_excl_vat: row.subtotal_excl_vat,
    vat_amount: row.vat_amount,
    total_amount: row.total_amount,
    status: row.status,
    is_duplicate: Boolean(row.is_duplicate),
    google_drive_url: row.google_drive_url,
  };
}

export async function getAccountingReport(
  kind: ReportKind,
  selection: ReportSelection,
  include: IncludeMode,
): Promise<AccountingReport> {
  const { cfg, sql } = await reportContext(kind, include);
  const range = getRange(selection.period, selection.year, selectionPart(selection));
  const params = [range.from, range.to];

  const [transactions, summary, monthlyBreakdown, excluded, undated] = await Promise.all([
    cfg.query<TransactionRow>(sql.transactions, params),
    cfg.query<ReportSummary & QueryResultRow>(sql.summary, params),
    selection.period === 'month'
      ? Promise.resolve([] as MonthlyBreakdown[])
      : cfg.query<MonthlyBreakdown & QueryResultRow>(sql.breakdown, params),
    cfg.query<ExcludedRow & QueryResultRow>(sql.excluded, params),
    cfg.query<UndatedRow & QueryResultRow>(sql.undated),
  ]);

  const btw = summarizeBtw(
    transactions,
    summary.map((row) => ({ currency: row.currency, vat: row.vat })),
  );

  return {
    include,
    range,
    transactions: transactions.map(slimRow),
    summary,
    monthlyBreakdown,
    excluded,
    undated,
    btw,
  };
}

export const EXCLUDED_REASON_LABELS: Record<ExcludedReason, string> = {
  voided: 'Voided',
  duplicate: 'Duplicate',
  manual_review: 'Manual review',
  other: 'Other',
};
