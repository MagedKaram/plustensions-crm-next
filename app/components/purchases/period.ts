// Small pure helpers for the purchases pages (goods, expenses). Kept here (not imported from
// lib/dashboard) so the purchases pages only depend on files in their own area and on lib/format.
// No database imports: safe to use from any component.

import { DEFAULT_CURRENCY, toNumber } from '@/lib/format';

export type QuarterRange = { from: string; to: string; label: string; year: number; quarter: number };

const pad2 = (n: number) => String(n).padStart(2, '0');

/** The calendar quarter of `today` (YYYY-MM-DD): [from, to) dates and a label like 'Q4 2026'. */
export function quarterRange(today: string): QuarterRange {
  const [y, m] = today.split('-').map(Number);
  const quarter = Math.floor(((m || 1) - 1) / 3) + 1;
  const startMonth = (quarter - 1) * 3 + 1;
  const next = new Date(Date.UTC(y, startMonth - 1 + 3, 1));
  return {
    from: `${y}-${pad2(startMonth)}-01`,
    to: `${next.getUTCFullYear()}-${pad2(next.getUTCMonth() + 1)}-01`,
    label: `Q${quarter} ${y}`,
    year: y,
    quarter,
  };
}

/** First day (YYYY-MM-01) of the month `count - 1` months before the month of `today`. */
export function monthsBackStart(today: string, count: number): string {
  const [y, m] = today.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 - (count - 1), 1));
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-01`;
}

/** 'YYYY-MM' keys of this month and the `count - 1` months before it, oldest first. */
export function lastMonthKeys(today: string, count = 6): string[] {
  const [y, m] = today.split('-').map(Number);
  const keys: string[] = [];
  for (let i = count - 1; i >= 0; i -= 1) {
    const d = new Date(Date.UTC(y, m - 1 - i, 1));
    keys.push(`${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}`);
  }
  return keys;
}

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** 'Mar' for '2026-03'; 'Jan 27' when the year differs from `thisYear`. */
export function monthLabel(key: string, thisYear?: number): string {
  const [y, m] = key.split('-').map(Number);
  const name = MONTH_NAMES[(m || 1) - 1] || key;
  return thisYear && y !== thisYear ? `${name} ${String(y).slice(2)}` : name;
}

/** Per-currency amounts as numbers (rows with the same currency are summed). */
export function amountsOf<T extends { currency: string }>(rows: readonly T[], pick: (row: T) => unknown) {
  const map = new Map<string, number>();
  for (const row of rows) map.set(row.currency, (map.get(row.currency) ?? 0) + (toNumber(pick(row) as string | number | null) ?? 0));
  return [...map.entries()].map(([currency, amount]) => ({ currency, amount: Math.round(amount * 100) / 100 }));
}

/** EUR first, then alphabetical (the same order as compareCurrency in lib/invoice-list). */
function compareCurrency(a: string, b: string): number {
  if (a === b) return 0;
  if (a === DEFAULT_CURRENCY) return -1;
  if (b === DEFAULT_CURRENCY) return 1;
  return a.localeCompare(b);
}

/** The currency with the most money (EUR on a tie or when there is nothing). */
export function leadingCurrency(amounts: Array<{ currency: string; amount: number }>): string {
  let best = { currency: 'EUR', amount: -1 };
  for (const a of amounts) if (a.amount > best.amount || (a.amount === best.amount && compareCurrency(a.currency, best.currency) < 0)) best = a;
  return best.currency;
}

/** Sum of a count column over the rows in one currency only (never mixes currencies). */
export function countIn<T extends { currency: string }>(rows: readonly T[], currency: string, pick: (row: T) => unknown): number {
  return rows.filter((row) => row.currency === currency).reduce((n, row) => n + (Number(pick(row)) || 0), 0);
}

/** 'shipping' -> 'Shipping', '' / null -> 'No category'. */
export function categoryLabel(value: unknown): string {
  const s = String(value ?? '').trim().replace(/_/g, ' ');
  if (!s) return 'No category';
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export const plural = (count: number, word: string, many = `${word}s`) => `${count} ${count === 1 ? word : many}`;
