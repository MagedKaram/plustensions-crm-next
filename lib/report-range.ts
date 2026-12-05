// Date ranges and period selection for accounting reports and the P&L. Pure (no DB), so it is
// unit-tested in tests/core-report-range.test.ts and tests/reports-range.test.ts.
//
// A range is half-open: from <= invoice_date < to, both as 'YYYY-MM-DD'.
// To add a period: add it to ReportPeriod and give it a case in getRange; the `never` check below
// makes the compiler point at every switch that still lacks it.

import { todayIso } from './format';

export type ReportPeriod =
  | 'month'
  | 'quarter'
  | 'year';

export const REPORT_PERIODS: readonly ReportPeriod[] = ['month', 'quarter', 'year'];

export type ReportRange = { from: string; to: string };

export const MIN_REPORT_YEAR = 2000;
export const MAX_REPORT_YEAR = 2200;

export const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;

function isoDay(year: number, month: number): string {
  return `${year}-${String(month).padStart(2, '0')}-01`;
}

/** First day of the month `months` after year/month (month 1..12), as 'YYYY-MM-01'. */
function addMonths(year: number, month: number, months: number): string {
  const index = year * 12 + (month - 1) + months;
  return isoDay(Math.floor(index / 12), (index % 12) + 1);
}

function assertYear(year: number) {
  if (!Number.isInteger(year) || year < MIN_REPORT_YEAR || year > MAX_REPORT_YEAR) {
    throw new Error('Invalid report year');
  }
}

function assertMonth(month: number) {
  if (!Number.isInteger(month) || month < 1 || month > 12) {
    throw new Error('Invalid report month');
  }
}

function assertQuarter(quarter: number) {
  if (!Number.isInteger(quarter) || quarter < 1 || quarter > 4) {
    throw new Error('Invalid report quarter');
  }
}

/** Quarter (1..4) of a month (1..12). */
export function quarterOfMonth(month: number): number {
  return Math.floor((month - 1) / 3) + 1;
}

/**
 * The [from, to) range of a report. `part` is the month (1..12) for 'month', the quarter (1..4)
 * for 'quarter', and ignored for 'year'.
 * Throws Error('Invalid report year' | 'Invalid report month' | 'Invalid report quarter').
 */
export function getRange(period: ReportPeriod, year: number, part: number): ReportRange {
  assertYear(year);
  switch (period) {
    case 'year':
      return { from: isoDay(year, 1), to: isoDay(year + 1, 1) };
    case 'quarter': {
      assertQuarter(part);
      const firstMonth = part * 3 - 2;
      return { from: isoDay(year, firstMonth), to: addMonths(year, firstMonth, 3) };
    }
    case 'month':
      assertMonth(part);
      return { from: isoDay(year, part), to: addMonths(year, part, 1) };
    default: {
      const unknownPeriod: never = period;
      throw new Error(`Unknown report period: ${String(unknownPeriod)}`);
    }
  }
}

export function parseReportPeriod(value: unknown): ReportPeriod {
  return value === 'year' || value === 'quarter' ? value : 'month';
}

/** A resolved report selection: always a valid year, month and quarter (month/quarter agree when one was defaulted). */
export type ReportSelection = {
  period: ReportPeriod;
  year: number;
  month: number;
  quarter: number;
};

function intParam(value: unknown): number {
  const text = Array.isArray(value) ? value[0] : value;
  if (typeof text !== 'string' || !/^\d{1,4}$/.test(text.trim())) return NaN;
  return Number(text.trim());
}

/**
 * Period, year, month and quarter from the page's searchParams. Defaults: the month of the latest
 * record (`latestDate` 'YYYY-MM-DD'), else the Europe/Amsterdam month of `now`. Out-of-range values fall
 * back to the default; the quarter defaults to the quarter of the chosen month.
 */
export function resolveReportSelection(
  params: { period?: unknown; year?: unknown; month?: unknown; quarter?: unknown },
  latestDate: string | null,
  now: Date = new Date(),
): ReportSelection {
  // Without data the default is today's month in Europe/Amsterdam, not the server's local month.
  const today = todayIso(now);
  const todayYear = Number(today.slice(0, 4));
  const todayMonth = Number(today.slice(5, 7));
  const latest = /^(\d{4})-(\d{2})/.exec(latestDate || '');
  let defaultYear = latest ? Number(latest[1]) : todayYear;
  let defaultMonth = latest ? Number(latest[2]) : todayMonth;
  if (defaultYear < MIN_REPORT_YEAR || defaultYear > MAX_REPORT_YEAR || defaultMonth < 1 || defaultMonth > 12) {
    defaultYear = Math.min(Math.max(todayYear, MIN_REPORT_YEAR), MAX_REPORT_YEAR);
    defaultMonth = todayMonth;
  }

  const rawPeriod = Array.isArray(params.period) ? params.period[0] : params.period;
  const period = parseReportPeriod(rawPeriod);

  const y = intParam(params.year);
  const year = Number.isInteger(y) && y >= MIN_REPORT_YEAR && y <= MAX_REPORT_YEAR ? y : defaultYear;

  const m = intParam(params.month);
  const month = Number.isInteger(m) && m >= 1 && m <= 12 ? m : defaultMonth;

  const q = intParam(params.quarter);
  const quarter = Number.isInteger(q) && q >= 1 && q <= 4 ? q : quarterOfMonth(month);

  return { period, year, month, quarter };
}

/** The `part` argument of getRange for a selection. */
export function selectionPart(selection: ReportSelection): number {
  return selection.period === 'quarter' ? selection.quarter : selection.month;
}

/** 'March 2026', 'Q1 2026' or '2026'. */
export function periodLabel(selection: ReportSelection): string {
  switch (selection.period) {
    case 'year':
      return String(selection.year);
    case 'quarter':
      return `Q${selection.quarter} ${selection.year}`;
    default:
      return `${MONTH_NAMES[selection.month - 1]} ${selection.year}`;
  }
}

/** '2026-03', '2026-Q1' or '2026' (file names, period keys). */
export function periodKey(selection: ReportSelection): string {
  switch (selection.period) {
    case 'year':
      return String(selection.year);
    case 'quarter':
      return `${selection.year}-Q${selection.quarter}`;
    default:
      return `${selection.year}-${String(selection.month).padStart(2, '0')}`;
  }
}

/** Granularity of a P&L or breakdown table. */
export type BucketGranularity = 'month' | 'quarter';

export type PeriodBucket = {
  /** '2026-03' or '2026-Q1' */
  key: string;
  /** 'Mar 2026' or 'Q1 2026' */
  label: string;
  from: string;
  to: string;
};

/** The months or quarters of a year, in order. */
export function yearBuckets(year: number, granularity: BucketGranularity): PeriodBucket[] {
  assertYear(year);
  if (granularity === 'quarter') {
    return [1, 2, 3, 4].map((quarter) => ({
      key: `${year}-Q${quarter}`,
      label: `Q${quarter} ${year}`,
      ...getRange('quarter', year, quarter),
    }));
  }
  return MONTH_NAMES.map((name, index) => ({
    key: `${year}-${String(index + 1).padStart(2, '0')}`,
    label: `${name.slice(0, 3)} ${year}`,
    ...getRange('month', year, index + 1),
  }));
}

/** Bucket key of a month key 'YYYY-MM' (or a date 'YYYY-MM-DD'); null when unparseable. */
export function bucketKeyFor(monthOrDate: string, granularity: BucketGranularity): string | null {
  const m = /^(\d{4})-(\d{2})/.exec(monthOrDate || '');
  if (!m) return null;
  const month = Number(m[2]);
  if (month < 1 || month > 12) return null;
  return granularity === 'quarter' ? `${m[1]}-Q${quarterOfMonth(month)}` : `${m[1]}-${m[2]}`;
}
