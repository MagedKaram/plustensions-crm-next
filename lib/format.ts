// Shared display formatting for customer invoices (and any page that shows money or dates).
// Pure module: safe to import from server and client components.

import type { DbTimestamp } from './types';

const TIME_ZONE = 'Europe/Amsterdam';

/** Currency code used when a row has none. */
export const DEFAULT_CURRENCY = 'EUR';

// Currency groups. Money is grouped per currency and never added across currencies. Empty or
// NULL counts as EUR; a few unambiguous symbols map to their ISO code; every other value keeps its
// own upper-cased group, so '$' or 'XYZ' never lands in EUR. currencyGroupSql() gives the same
// result in SQL (tests/reports-btw.test.ts pins both).
export const CURRENCY_ALIASES: Record<string, string> = {
  '\u20ac': 'EUR',
  EURO: 'EUR',
  EUROS: 'EUR',
  '\u00a3': 'GBP',
  'US$': 'USD',
};

/** The currency group of a raw value: trimmed and upper-cased; empty/NULL -> EUR; symbol -> ISO. */
export function currencyGroup(raw: unknown): string {
  const code = raw === null || raw === undefined ? '' : String(raw).trim().toUpperCase();
  if (!code) return DEFAULT_CURRENCY;
  return CURRENCY_ALIASES[code] ?? code;
}

/** True for a well-formed 3-letter code ('EUR', 'USD'); false for groups such as '$'. */
export function isCurrencyCode(code: string): boolean {
  return /^[A-Z]{3}$/.test(code);
}

/** SQL expression with the same grouping as currencyGroup() for a text column (no parameters). */
export function currencyGroupSql(column = 'currency'): string {
  const upper = `upper(btrim(${column}::text))`;
  const aliases = Object.entries(CURRENCY_ALIASES)
    .map(([from, to]) => `WHEN '${from.replace(/'/g, "''")}' THEN '${to}'`)
    .join(' ');
  return `COALESCE(CASE ${upper} WHEN '' THEN '${DEFAULT_CURRENCY}' ${aliases} ELSE ${upper} END, '${DEFAULT_CURRENCY}')`;
}

/** Same as currencyGroup(), under its old name. Never folds an unknown currency into EUR. */
export function normalizeCurrency(currency: string | null | undefined): string {
  return currencyGroup(currency);
}

/** Parses numeric DB values ('1234.50', 1234.5, ' 12 ') to a number; null/invalid -> null. */
export function toNumber(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = typeof value === 'number' ? value : Number(String(value).replace(/[^0-9.-]/g, ''));
  return Number.isFinite(n) ? n : null;
}

const moneyFormatters = new Map<string, Intl.NumberFormat>();
function moneyFormatter(currency: string) {
  let f = moneyFormatters.get(currency);
  if (!f) {
    f = new Intl.NumberFormat('nl-NL', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    moneyFormatters.set(currency, f);
  }
  return f;
}

/** 'EUR 1.234,50' (Dutch grouping and decimal comma). Missing value -> 'EUR 0,00'. */
export function money(value: string | number | null | undefined, currency: string | null | undefined = DEFAULT_CURRENCY): string {
  const code = normalizeCurrency(currency);
  return `${code} ${moneyFormatter(DEFAULT_CURRENCY).format(toNumber(value) ?? 0)}`;
}

export type CurrencyAmount = { currency: string | null; amount: string | number | null };

/**
 * Formats per-currency totals without ever adding different currencies together:
 * 'EUR 1.234,50 · USD 200,00'. Rows with the same currency are summed. Empty -> 'EUR 0,00'.
 */
export function moneyByCurrency(rows: CurrencyAmount[], separator = ' · '): string {
  const totals = sumByCurrency(rows);
  if (totals.length === 0) return money(0);
  return totals.map((t) => money(t.amount, t.currency)).join(separator);
}

/** Sums amounts per normalised currency, EUR first, then alphabetical. */
export function sumByCurrency(rows: CurrencyAmount[]): Array<{ currency: string; amount: number }> {
  const map = new Map<string, number>();
  for (const row of rows) {
    const code = normalizeCurrency(row.currency);
    map.set(code, (map.get(code) ?? 0) + (toNumber(row.amount) ?? 0));
  }
  return [...map.entries()]
    .map(([currency, amount]) => ({ currency, amount: Math.round(amount * 100) / 100 }))
    .sort((a, b) => (a.currency === DEFAULT_CURRENCY ? -1 : b.currency === DEFAULT_CURRENCY ? 1 : a.currency.localeCompare(b.currency)));
}

const pad2 = (n: number) => String(n).padStart(2, '0');

/**
 * Calendar date (DATE column) as dd-mm-yyyy, with no time-zone conversion.
 * Prefer selecting to_char(col, 'YYYY-MM-DD'); a Date here is node-pg's parse of a
 * DATE (local midnight), so its local parts are the calendar day.
 */
export function dateOnly(value: DbTimestamp | null | undefined): string {
  if (!value) return '—';
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return '—';
    return `${pad2(value.getDate())}-${pad2(value.getMonth() + 1)}-${value.getFullYear()}`;
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  return match ? `${match[3]}-${match[2]}-${match[1]}` : '—';
}

const dateTimeFormat = new Intl.DateTimeFormat('nl-NL', {
  timeZone: TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** Point in time (timestamptz) as dd-mm-yyyy HH:mm in Europe/Amsterdam. */
export function dateTime(value: DbTimestamp | null | undefined): string {
  if (!value) return '—';
  const parsed = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(parsed.getTime())) return '—';
  const parts = Object.fromEntries(dateTimeFormat.formatToParts(parsed).map((part) => [part.type, part.value]));
  return `${parts.day}-${parts.month}-${parts.year} ${parts.hour}:${parts.minute}`;
}

/** Today's calendar date in Europe/Amsterdam as YYYY-MM-DD. */
export function todayIso(now: Date = new Date()): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' })
      .formatToParts(now)
      .map((p) => [p.type, p.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}`;
}

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Calendar parts of a DATE ('YYYY-MM-DD' or node-pg Date) or of a timestamptz in Amsterdam. */
function calendarParts(value: DbTimestamp | null | undefined, isDate: boolean): { y: number; m: number; d: number; time: string } | null {
  if (!value) return null;
  if (isDate) {
    if (value instanceof Date) {
      if (Number.isNaN(value.getTime())) return null;
      return { y: value.getFullYear(), m: value.getMonth() + 1, d: value.getDate(), time: '' };
    }
    const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
    return match ? { y: Number(match[1]), m: Number(match[2]), d: Number(match[3]), time: '' } : null;
  }
  const text = dateTime(value);
  const match = /^(\d{2})-(\d{2})-(\d{4}) (\d{2}:\d{2})$/.exec(text);
  return match ? { y: Number(match[3]), m: Number(match[2]), d: Number(match[1]), time: match[4] } : null;
}

/**
 * Short day for lists: '19 Dec' in the current year, '19 Dec 2025' otherwise. `kind` says whether the
 * value is a calendar DATE (no time-zone shift) or a point in time (shown in Europe/Amsterdam).
 */
export function shortDate(value: DbTimestamp | null | undefined, kind: 'date' | 'time' = 'date', now: Date = new Date()): string {
  const parts = calendarParts(value, kind === 'date');
  if (!parts) return '—';
  const thisYear = Number(todayIso(now).slice(0, 4));
  return `${parts.d} ${SHORT_MONTHS[parts.m - 1]}${parts.y === thisYear ? '' : ` ${parts.y}`}`;
}

/** '7 Dec, 20:14' (Europe/Amsterdam; year added when it is not this year). */
export function shortDateTime(value: DbTimestamp | null | undefined, now: Date = new Date()): string {
  const parts = calendarParts(value, false);
  if (!parts) return '—';
  return `${shortDate(value, 'time', now)}, ${parts.time}`;
}
