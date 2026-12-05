// Which goods/expense records count in totals, reports, BTW and P&L.
//
// "Bookable" = not voided, not a duplicate, not waiting for manual review. Lists still show every
// record (with badges); totals use bookableSql() unless the user explicitly includes everything.
// Only columns that exist are referenced, so this works before migration 002 (no voided_at) and on
// the Expenses table (no is_duplicate).

import type { RecordColumns } from './columns';

export type IncludeMode = 'bookable' | 'all';

/** ?include=all in the URL shows everything; anything else means bookable only. */
export function parseIncludeMode(value: unknown): IncludeMode {
  return value === 'all' ? 'all' : 'bookable';
}

function col(alias: string | undefined, name: string) {
  return alias ? `${alias}.${name}` : name;
}

/** SQL condition (no parameters) for a voided record; 'false' when the column does not exist. */
export function voidedSql(columns: RecordColumns, alias?: string): string {
  return columns.has('voided_at') ? `${col(alias, 'voided_at')} IS NOT NULL` : 'false';
}

/** SQL condition (no parameters) for a bookable record. */
export function bookableSql(columns: RecordColumns, alias?: string): string {
  const parts = [
    `${col(alias, 'status')} IS DISTINCT FROM 'duplicate'`,
    `${col(alias, 'status')} IS DISTINCT FROM 'manual_review'`,
  ];
  if (columns.has('is_duplicate')) parts.push(`COALESCE(${col(alias, 'is_duplicate')}, false) = false`);
  if (columns.has('voided_at')) parts.push(`${col(alias, 'voided_at')} IS NULL`);
  return `(${parts.join(' AND ')})`;
}

/**
 * The condition for a totals query: bookable only, or with include=all every record that is not
 * voided (a voided record is never counted).
 */
export function totalsFilterSql(columns: RecordColumns, mode: IncludeMode, alias?: string): string {
  if (mode === 'all') return columns.has('voided_at') ? `${col(alias, 'voided_at')} IS NULL` : 'true';
  return bookableSql(columns, alias);
}
