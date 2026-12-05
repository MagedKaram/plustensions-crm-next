// CSV export of Goods (/api/tax/export) and Expenses (/api/bank/export): one implementation.
// Pure module (filter parsing, links, file name, CSV text), unit-tested in
// tests/accounting-export.test.ts. The route handler is export-route.ts.
//
// Rules: the same filters as the list (q, status, from, to, undated), bookable records only unless
// include=all, voided records never (unless voided=1). IBANs are masked unless iban=full, which
// needs the accounting.export_full_iban permission on top of accounting.export.

import { PLAIN_CSV_SEPARATOR, plainCsvDocument, readTaxExportFilters, taxExportCell } from '../csv';

import { parseIncludeMode } from './bookable';
import type { AccountingKind } from './kinds';
import { EXPORT_COLUMNS, type RecordFilters } from './sql';

export type ExportFilters = Required<Pick<RecordFilters, 'q' | 'status' | 'from' | 'to' | 'undated' | 'voided' | 'include'>>;

const TRUE_FLAGS = new Set(['1', 'true', 'yes', 'on']);

/** '1' / 'true' / 'yes' / 'on' -> true. */
export function isFlagOn(value: unknown): boolean {
  return typeof value === 'string' && TRUE_FLAGS.has(value.trim().toLowerCase());
}

/** Validated export filters from the query string (throws UserFacingError 400 on bad input). */
export function readExportFilters(params: URLSearchParams): ExportFilters {
  const base = readTaxExportFilters(params);
  return {
    ...base,
    undated: isFlagOn(params.get('undated')),
    voided: isFlagOn(params.get('voided')),
    include: parseIncludeMode(params.get('include')),
  };
}

/** True when the request asks for unmasked IBANs. */
export function wantsFullIban(params: URLSearchParams): boolean {
  return params.get('iban') === 'full';
}

/** Query string for an export link (only the filters that are set). */
export function exportQueryString(filters: Partial<ExportFilters>, fullIban = false): string {
  const params = new URLSearchParams();
  if (filters.q) params.set('q', filters.q);
  if (filters.status) params.set('status', filters.status);
  if (filters.from) params.set('from', filters.from);
  if (filters.to) params.set('to', filters.to);
  if (filters.undated) params.set('undated', '1');
  if (filters.voided) params.set('voided', '1');
  if (filters.include === 'all') params.set('include', 'all');
  if (fullIban) params.set('iban', 'full');
  return params.toString();
}

/**
 * File names: tax_invoice_records[_from_to][_undated][_all][_incl_voided].csv /
 * expense_invoice_records... '_incl_voided' only when voided rows really are in the file
 * (voided=1 together with include=all; the bookable filter drops voided rows anyway).
 */
export function exportFileName(kind: AccountingKind, filters: ExportFilters): string {
  const base = kind === 'goods' ? 'tax_invoice_records' : 'expense_invoice_records';
  // Only validated YYYY-MM-DD values go into the file name.
  const range = filters.from || filters.to ? `_${filters.from || 'start'}_${filters.to || 'end'}` : '';
  const undated = filters.undated ? '_undated' : '';
  const all = filters.include === 'all' ? '_all' : '';
  const voided = filters.voided && filters.include === 'all' ? '_incl_voided' : '';
  return `${base}${range}${undated}${all}${voided}.csv`;
}

/** The CSV text (header + one line per row), plain dialect from lib/csv.ts. */
export function exportCsv(rows: ReadonlyArray<Record<string, unknown>>, fullIban: boolean): string {
  const lines = [EXPORT_COLUMNS.join(PLAIN_CSV_SEPARATOR)];
  for (const row of rows) {
    lines.push(EXPORT_COLUMNS.map((c) => taxExportCell(c, row[c], fullIban)).join(PLAIN_CSV_SEPARATOR));
  }
  return plainCsvDocument(lines);
}
