// Profit & loss per month or quarter of one year, per currency (never mixed).
//
// Revenue   customer invoices (table `invoices`, DATABASE_URL), except status 'sending' / 'failed'.
//           Excl. VAT where subtotal_excl_vat is known (migration 002 + main v43); older rows only
//           have the total incl. VAT and are shown separately as "VAT unknown".
//           Basis 'invoiced': invoice_date, else the Amsterdam day of sent_at.
//           Basis 'paid':     status 'paid', by the Amsterdam day of paid_at.
// Costs     bookable goods + bookable expenses excl. VAT (total - VAT, else subtotal + shipping
//           - discount, else the total, flagged), by invoice_date. Those tables may live in other databases
//           (TAX_/BANK_DATABASE_URL), so every source is queried with its own pool and merged here.
// Result    revenue (excl. VAT, plus the VAT-unknown totals) - costs.
// VAT       output VAT (customer invoices) - input VAT (goods + expenses): an estimate only.
// Undated   customer invoices that the basis cannot date (paid without paid_at, e.g. everything
//           paid before migration 001; or neither invoice_date nor sent_at) are not in any period;
//           they are counted separately and shown as a warning (and in the CSV).
// Currency  grouped like the goods/expense reports (reportCurrency / CURRENCY_SQL): upper-cased,
//           empty = EUR, '$' and other unrecognised values keep their own group.
//
// The SQL builders and mergePnl are pure and unit-tested in tests/reports-pnl.test.ts.

import { totalsFilterSql } from './accounting/bookable';
import { getRecordColumns, type RecordColumns } from './accounting/columns';
import { EXPENSES, GOODS, type AccountingKindConfig } from './accounting/kinds';
import { amountOf, compareCurrencies, reportCurrency } from './btw';
import { query } from './db';
import { DEFAULT_CURRENCY, todayIso } from './format';
import { CURRENCY_SQL } from './reports';
import {
  MAX_REPORT_YEAR,
  MIN_REPORT_YEAR,
  bucketKeyFor,
  getRange,
  yearBuckets,
  type BucketGranularity,
} from './report-range';

export type PnlBasis = 'invoiced' | 'paid';
export type PnlGranularity = BucketGranularity;

const TIME_ZONE = 'Europe/Amsterdam';

export function parsePnlBasis(value: unknown): PnlBasis {
  return value === 'paid' ? 'paid' : 'invoiced';
}

export function parsePnlGranularity(value: unknown): PnlGranularity {
  return value === 'month' ? 'month' : 'quarter';
}

/** Year from a query value; the current Amsterdam year when missing or out of range. */
export function parsePnlYear(value: unknown, today: string = todayIso()): number {
  const text = Array.isArray(value) ? value[0] : value;
  const n = typeof text === 'string' && /^\d{4}$/.test(text.trim()) ? Number(text.trim()) : NaN;
  if (Number.isInteger(n) && n >= MIN_REPORT_YEAR && n <= MAX_REPORT_YEAR) return n;
  return Number(today.slice(0, 4));
}

// ---------------------------------------------------------------------------------------------
// SQL
// ---------------------------------------------------------------------------------------------

/** Optional columns of `invoices` the revenue query uses (probed; migration 002 adds the VAT split). */
export type InvoiceRevenueColumns = {
  invoiceDate: boolean;
  sentAt: boolean;
  paidAt: boolean;
  currency: boolean;
  subtotalExclVat: boolean;
  vatAmount: boolean;
};

const INVOICE_COLUMN_NAMES: Record<keyof InvoiceRevenueColumns, string> = {
  invoiceDate: 'invoice_date',
  sentAt: 'sent_at',
  paidAt: 'paid_at',
  currency: 'currency',
  subtotalExclVat: 'subtotal_excl_vat',
  vatAmount: 'vat_amount',
};

export function invoiceRevenueColumns(found: ReadonlySet<string>): InvoiceRevenueColumns {
  const out = {} as InvoiceRevenueColumns;
  for (const [key, name] of Object.entries(INVOICE_COLUMN_NAMES) as Array<[keyof InvoiceRevenueColumns, string]>) {
    out[key] = found.has(name);
  }
  return out;
}

/** SQL date of a customer invoice for the basis, or null when the needed columns are missing. */
export function revenueDateSql(columns: InvoiceRevenueColumns, basis: PnlBasis): string | null {
  if (basis === 'paid') {
    return columns.paidAt ? `(paid_at AT TIME ZONE '${TIME_ZONE}')::date` : null;
  }
  const parts: string[] = [];
  if (columns.invoiceDate) parts.push('invoice_date::date');
  if (columns.sentAt) parts.push(`(sent_at AT TIME ZONE '${TIME_ZONE}')::date`);
  if (!parts.length) return null;
  return parts.length === 1 ? parts[0] : `COALESCE(${parts.join(', ')})`;
}

/** Which customer invoices count as revenue for the basis. */
function revenueStatusSql(basis: PnlBasis): string {
  return basis === 'paid' ? `status = 'paid'` : `COALESCE(status, '') NOT IN ('sending', 'failed')`;
}

function revenueCurrencySql(columns: InvoiceRevenueColumns): string {
  return columns.currency ? CURRENCY_SQL : `'${DEFAULT_CURRENCY}'`;
}

/**
 * Revenue per month ('YYYY-MM') and currency; $1 from, $2 to (dates, half-open).
 * null when the invoices table lacks the date columns for this basis.
 */
export function buildRevenueSql(columns: InvoiceRevenueColumns, basis: PnlBasis): string | null {
  const day = revenueDateSql(columns, basis);
  if (!day) return null;
  const currency = revenueCurrencySql(columns);
  const subtotal = columns.subtotalExclVat ? 'subtotal_excl_vat' : 'NULL::numeric';
  const vat = columns.vatAmount ? 'vat_amount' : 'NULL::numeric';
  const statusFilter = revenueStatusSql(basis);

  return `
    WITH r AS (
      SELECT ${day} AS d, ${currency} AS currency, total, ${subtotal} AS subtotal, ${vat} AS vat
      FROM invoices
      WHERE ${statusFilter}
    )
    SELECT
      to_char(d, 'YYYY-MM') AS month,
      currency,
      COUNT(*)::text AS invoice_count,
      COALESCE(SUM(subtotal) FILTER (WHERE subtotal IS NOT NULL), 0)::text AS revenue_excl,
      COALESCE(SUM(COALESCE(vat, total - subtotal, 0)) FILTER (WHERE subtotal IS NOT NULL), 0)::text AS output_vat,
      COALESCE(SUM(total) FILTER (WHERE subtotal IS NULL), 0)::text AS revenue_unknown,
      COUNT(*) FILTER (WHERE subtotal IS NULL)::text AS unknown_count
    FROM r
    WHERE d >= $1::date AND d < $2::date
    GROUP BY 1, 2
    ORDER BY 1, 2`;
}

/**
 * Customer invoices that count for the basis but have no date for it (so no period can hold them),
 * per currency, all years. No parameters. null when the date columns are missing altogether.
 */
export function buildUndatedRevenueSql(columns: InvoiceRevenueColumns, basis: PnlBasis): string | null {
  const day = revenueDateSql(columns, basis);
  if (!day) return null;
  return `
    SELECT
      ${revenueCurrencySql(columns)} AS currency,
      COUNT(*)::text AS invoice_count,
      COALESCE(SUM(total), 0)::text AS total
    FROM invoices
    WHERE ${revenueStatusSql(basis)} AND (${day}) IS NULL
    GROUP BY 1
    ORDER BY 1`;
}

/**
 * SQL for the amount excl. VAT of one goods/expense record. The data model is
 * total = subtotal + VAT + shipping - discount (lib/accounting/fields.ts totalMismatch), so the net
 * is total - VAT when both are known, else subtotal + shipping - discount, else the total (VAT
 * unknown; buildCostSql flags those). shipping_amount / discount_amount are only referenced when
 * the table has them. splitRecordVat in lib/btw.ts uses the same rule for the BTW base.
 */
export function costNetSql(columns: RecordColumns): string {
  const shipping = columns.has('shipping_amount') ? ' + COALESCE(shipping_amount, 0)' : '';
  const discount = columns.has('discount_amount') ? ' - COALESCE(discount_amount, 0)' : '';
  return `CASE
          WHEN total_amount IS NOT NULL AND vat_amount IS NOT NULL THEN total_amount - vat_amount
          WHEN subtotal_excl_vat IS NOT NULL THEN subtotal_excl_vat${shipping}${discount}
          ELSE total_amount
        END`;
}

/** Bookable costs per month and currency for one accounting table; $1 from, $2 to. */
export function buildCostSql(table: string, columns: RecordColumns): string {
  const unknownVat = 'subtotal_excl_vat IS NULL AND vat_amount IS NULL';
  return `
    SELECT
      to_char(date_trunc('month', invoice_date), 'YYYY-MM') AS month,
      ${CURRENCY_SQL} AS currency,
      COUNT(*)::text AS record_count,
      COALESCE(SUM(${costNetSql(columns)}), 0)::text AS net,
      COALESCE(SUM(total_amount) FILTER (WHERE ${unknownVat}), 0)::text AS flagged_amount,
      COUNT(*) FILTER (WHERE ${unknownVat} AND total_amount IS NOT NULL)::text AS flagged_count,
      COALESCE(SUM(vat_amount), 0)::text AS input_vat
    FROM ${table}
    WHERE invoice_date >= $1::date AND invoice_date < $2::date AND ${totalsFilterSql(columns, 'bookable')}
    GROUP BY 1, 2
    ORDER BY 1, 2`;
}

// ---------------------------------------------------------------------------------------------
// Merge (pure)
// ---------------------------------------------------------------------------------------------

export type RevenueMonthRow = {
  month: string;
  currency: string | null;
  invoice_count: string | number;
  revenue_excl: string | number;
  output_vat: string | number;
  revenue_unknown: string | number;
  unknown_count: string | number;
};

export type CostMonthRow = {
  month: string;
  currency: string | null;
  record_count: string | number;
  net: string | number;
  flagged_amount: string | number;
  flagged_count: string | number;
  input_vat: string | number;
};

export type PnlLine = {
  key: string;
  label: string;
  /** Customer invoices counted (both VAT-known and VAT-unknown). */
  invoiceCount: number;
  /** Revenue excl. VAT (invoices with a known VAT split). */
  revenueExcl: number;
  /** Total incl. VAT of invoices without a VAT split. */
  revenueVatUnknown: number;
  revenueVatUnknownCount: number;
  goods: number;
  expenses: number;
  /** Part of goods + expenses taken at the total because the VAT is unknown. */
  costsVatUnknown: number;
  costsVatUnknownCount: number;
  costRecordCount: number;
  costs: number;
  /** revenueExcl + revenueVatUnknown - costs */
  result: number;
  outputVat: number;
  inputVat: number;
  /** outputVat - inputVat (positive = to pay) */
  vatPosition: number;
};

export type PnlCurrency = {
  currency: string;
  periods: PnlLine[];
  total: PnlLine;
};

function num(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function round2(n: number) {
  return Math.round(n * 100) / 100;
}

function emptyLine(key: string, label: string): PnlLine {
  return {
    key,
    label,
    invoiceCount: 0,
    revenueExcl: 0,
    revenueVatUnknown: 0,
    revenueVatUnknownCount: 0,
    goods: 0,
    expenses: 0,
    costsVatUnknown: 0,
    costsVatUnknownCount: 0,
    costRecordCount: 0,
    costs: 0,
    result: 0,
    outputVat: 0,
    inputVat: 0,
    vatPosition: 0,
  };
}

function finish(line: PnlLine): PnlLine {
  const out: PnlLine = {
    ...line,
    revenueExcl: round2(line.revenueExcl),
    revenueVatUnknown: round2(line.revenueVatUnknown),
    goods: round2(line.goods),
    expenses: round2(line.expenses),
    costsVatUnknown: round2(line.costsVatUnknown),
    outputVat: round2(line.outputVat),
    inputVat: round2(line.inputVat),
  };
  out.costs = round2(out.goods + out.expenses);
  out.result = round2(out.revenueExcl + out.revenueVatUnknown - out.costs);
  out.vatPosition = round2(out.outputVat - out.inputVat);
  return out;
}

function addLine(target: PnlLine, source: PnlLine) {
  target.invoiceCount += source.invoiceCount;
  target.revenueExcl += source.revenueExcl;
  target.revenueVatUnknown += source.revenueVatUnknown;
  target.revenueVatUnknownCount += source.revenueVatUnknownCount;
  target.goods += source.goods;
  target.expenses += source.expenses;
  target.costsVatUnknown += source.costsVatUnknown;
  target.costsVatUnknownCount += source.costsVatUnknownCount;
  target.costRecordCount += source.costRecordCount;
  target.outputVat += source.outputVat;
  target.inputVat += source.inputVat;
}

export type PnlSources = {
  year: number;
  granularity: PnlGranularity;
  revenue: RevenueMonthRow[];
  goods: CostMonthRow[];
  expenses: CostMonthRow[];
};

/**
 * Merges the per-month rows of the three sources into one table per currency with every month or
 * quarter of the year (zeros where nothing happened) and a year total. Rows outside the year are
 * ignored. Currencies: EUR first, then alphabetical; a currency appears only when it has data.
 */
export function mergePnl(sources: PnlSources): PnlCurrency[] {
  const buckets = yearBuckets(sources.year, sources.granularity);
  const byCurrency = new Map<string, Map<string, PnlLine>>();

  const lineFor = (currency: string | null, month: string): PnlLine | null => {
    const key = bucketKeyFor(month, sources.granularity);
    const bucket = key ? buckets.find((b) => b.key === key) : undefined;
    if (!bucket) return null;
    const code = reportCurrency(currency);
    let lines = byCurrency.get(code);
    if (!lines) {
      lines = new Map(buckets.map((b) => [b.key, emptyLine(b.key, b.label)]));
      byCurrency.set(code, lines);
    }
    return lines.get(bucket.key) ?? null;
  };

  for (const row of sources.revenue) {
    const line = lineFor(row.currency, row.month);
    if (!line) continue;
    line.invoiceCount += num(row.invoice_count);
    line.revenueExcl += num(row.revenue_excl);
    line.outputVat += num(row.output_vat);
    line.revenueVatUnknown += num(row.revenue_unknown);
    line.revenueVatUnknownCount += num(row.unknown_count);
  }

  const addCosts = (rows: CostMonthRow[], field: 'goods' | 'expenses') => {
    for (const row of rows) {
      const line = lineFor(row.currency, row.month);
      if (!line) continue;
      line[field] += num(row.net);
      line.costsVatUnknown += num(row.flagged_amount);
      line.costsVatUnknownCount += num(row.flagged_count);
      line.costRecordCount += num(row.record_count);
      line.inputVat += num(row.input_vat);
    }
  };
  addCosts(sources.goods, 'goods');
  addCosts(sources.expenses, 'expenses');

  const result: PnlCurrency[] = [];
  for (const [currency, lines] of byCurrency) {
    const total = emptyLine(String(sources.year), `Total ${sources.year}`);
    const periods = buckets.map((b) => {
      const line = lines.get(b.key) ?? emptyLine(b.key, b.label);
      addLine(total, line);
      return finish(line);
    });
    result.push({ currency, periods, total: finish(total) });
  }

  return result.sort((a, b) => compareCurrencies(a.currency, b.currency));
}

export type UndatedRevenueRow = { currency: string | null; invoice_count: string | number; total: string | number };

/** Customer invoices left out of every period, per currency group. */
export type PnlUndated = { currency: string; count: number; total: number };

/** Merges the undated rows per currency group (EUR first); rows with a zero count are dropped. */
export function summarizeUndatedRevenue(rows: UndatedRevenueRow[]): PnlUndated[] {
  const byCurrency = new Map<string, PnlUndated>();
  for (const row of rows) {
    const count = num(row.invoice_count);
    if (count <= 0) continue;
    const currency = reportCurrency(row.currency);
    const acc = byCurrency.get(currency) ?? { currency, count: 0, total: 0 };
    acc.count += count;
    acc.total += amountOf(row.total) ?? 0;
    byCurrency.set(currency, acc);
  }
  return [...byCurrency.values()]
    .map((row) => ({ ...row, total: round2(row.total) }))
    .sort((a, b) => compareCurrencies(a.currency, b.currency));
}

/** 'paid invoices have no payment date' / 'invoices have no invoice date or sent date'. */
export function undatedRevenueText(basis: PnlBasis, count: number): string {
  const one = count === 1;
  if (basis === 'paid') {
    return `${count} paid ${one ? 'invoice has' : 'invoices have'} no payment date and ${one ? 'is' : 'are'} not in this P&L`;
  }
  return `${count} ${one ? 'invoice has' : 'invoices have'} neither an invoice date nor a sent date and ${one ? 'is' : 'are'} not in this P&L`;
}

// ---------------------------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------------------------

export type PnlReport = {
  year: number;
  granularity: PnlGranularity;
  basis: PnlBasis;
  currencies: PnlCurrency[];
  /** false before migration 002: every customer invoice counts as "VAT unknown". */
  invoiceVatColumns: boolean;
  /** Set when the revenue for this basis could not be computed (missing columns). */
  revenueUnavailable: string | null;
  /** Customer invoices that count for the basis but have no date for it (all years). */
  undatedRevenue: PnlUndated[];
};

async function loadInvoiceColumns(): Promise<InvoiceRevenueColumns> {
  const rows = await query<{ column_name: string }>(
    `
    SELECT column_name
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'invoices'
      AND column_name = ANY($1::text[])
    `,
    [Object.values(INVOICE_COLUMN_NAMES)],
  );
  return invoiceRevenueColumns(new Set(rows.map((row) => row.column_name)));
}

async function loadCosts(cfg: AccountingKindConfig, params: string[]): Promise<CostMonthRow[]> {
  const columns = await getRecordColumns(cfg);
  return cfg.query<CostMonthRow>(buildCostSql(cfg.table, columns), params);
}

export async function getPnlReport(year: number, granularity: PnlGranularity, basis: PnlBasis): Promise<PnlReport> {
  const range = getRange('year', year, 1);
  const params = [range.from, range.to];

  const invoiceColumns = await loadInvoiceColumns();
  const revenueSql = buildRevenueSql(invoiceColumns, basis);
  const undatedSql = buildUndatedRevenueSql(invoiceColumns, basis);

  const [revenue, undated, goods, expenses] = await Promise.all([
    revenueSql ? query<RevenueMonthRow>(revenueSql, params) : Promise.resolve([] as RevenueMonthRow[]),
    undatedSql ? query<UndatedRevenueRow>(undatedSql) : Promise.resolve([] as UndatedRevenueRow[]),
    loadCosts(GOODS, params),
    loadCosts(EXPENSES, params),
  ]);

  return {
    year,
    granularity,
    basis,
    currencies: mergePnl({ year, granularity, revenue, goods, expenses }),
    invoiceVatColumns: invoiceColumns.subtotalExclVat,
    undatedRevenue: summarizeUndatedRevenue(undated),
    revenueUnavailable: revenueSql
      ? null
      : basis === 'paid'
        ? 'The invoices table has no paid_at column, so revenue by payment date cannot be shown.'
        : 'The invoices table has neither invoice_date nor sent_at, so revenue cannot be placed in a period.',
  };
}

/**
 * Read-only helper for the P&L page: the same report as getPnlReport() plus the year per month (for
 * the month-by-month chart), from one set of queries. `months` is `report.currencies` when the
 * granularity is already 'month'.
 */
export async function getPnlOverview(
  year: number,
  granularity: PnlGranularity,
  basis: PnlBasis,
): Promise<{ report: PnlReport; months: PnlCurrency[] }> {
  const range = getRange('year', year, 1);
  const params = [range.from, range.to];

  const invoiceColumns = await loadInvoiceColumns();
  const revenueSql = buildRevenueSql(invoiceColumns, basis);
  const undatedSql = buildUndatedRevenueSql(invoiceColumns, basis);

  const [revenue, undated, goods, expenses] = await Promise.all([
    revenueSql ? query<RevenueMonthRow>(revenueSql, params) : Promise.resolve([] as RevenueMonthRow[]),
    undatedSql ? query<UndatedRevenueRow>(undatedSql) : Promise.resolve([] as UndatedRevenueRow[]),
    loadCosts(GOODS, params),
    loadCosts(EXPENSES, params),
  ]);

  const report: PnlReport = {
    year,
    granularity,
    basis,
    currencies: mergePnl({ year, granularity, revenue, goods, expenses }),
    invoiceVatColumns: invoiceColumns.subtotalExclVat,
    undatedRevenue: summarizeUndatedRevenue(undated),
    revenueUnavailable: revenueSql
      ? null
      : basis === 'paid'
        ? 'The invoices table has no paid_at column, so revenue by payment date cannot be shown.'
        : 'The invoices table has neither invoice_date nor sent_at, so revenue cannot be placed in a period.',
  };
  const months = granularity === 'month' ? report.currencies : mergePnl({ year, granularity: 'month', revenue, goods, expenses });
  return { report, months };
}

export const PNL_BASIS_LABELS: Record<PnlBasis, string> = {
  invoiced: 'Invoiced',
  paid: 'Paid',
};

// ---------------------------------------------------------------------------------------------
// CSV (Dutch Excel dialect, see lib/csv.ts)
// ---------------------------------------------------------------------------------------------

export const PNL_CSV_HEADER = [
  'Currency',
  'Period',
  'Customer invoices',
  'Revenue excl. VAT',
  'Revenue VAT unknown (incl. VAT)',
  'Invoices VAT unknown',
  'Goods excl. VAT',
  'Expenses excl. VAT',
  'Costs excl. VAT',
  'Costs at total (VAT unknown)',
  'Cost records VAT unknown',
  'Result',
  'Output VAT',
  'Input VAT',
  'VAT position',
] as const;

/**
 * Header + one line per currency and period (and a year total per currency). When customer invoices
 * could not be dated for the basis, a second block after an empty line lists them per currency.
 */
export function pnlCsvLines(
  report: Pick<PnlReport, 'currencies'> & Partial<Pick<PnlReport, 'basis' | 'undatedRevenue'>>,
  cells: { separator: string; text: (value: unknown) => string; amount: (value: number) => string },
): string[] {
  const lines = [PNL_CSV_HEADER.map((h) => cells.text(h)).join(cells.separator)];
  for (const cur of report.currencies) {
    for (const line of [...cur.periods, cur.total]) {
      lines.push(
        [
          cells.text(cur.currency),
          cells.text(line.label),
          String(line.invoiceCount),
          cells.amount(line.revenueExcl),
          cells.amount(line.revenueVatUnknown),
          String(line.revenueVatUnknownCount),
          cells.amount(line.goods),
          cells.amount(line.expenses),
          cells.amount(line.costs),
          cells.amount(line.costsVatUnknown),
          String(line.costsVatUnknownCount),
          cells.amount(line.result),
          cells.amount(line.outputVat),
          cells.amount(line.inputVat),
          cells.amount(line.vatPosition),
        ].join(cells.separator),
      );
    }
  }
  const undated = report.undatedRevenue ?? [];
  if (undated.length) {
    const basis = report.basis ?? 'invoiced';
    const count = undated.reduce((sum, row) => sum + row.count, 0);
    lines.push('');
    lines.push(cells.text(`Not in this P&L: ${undatedRevenueText(basis, count)}`));
    lines.push(['Currency', 'Customer invoices without date', 'Total incl. VAT'].map((h) => cells.text(h)).join(cells.separator));
    for (const row of undated) {
      lines.push([cells.text(row.currency), String(row.count), cells.amount(row.total)].join(cells.separator));
    }
  }
  return lines;
}
