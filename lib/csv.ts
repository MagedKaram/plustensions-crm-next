// CSV helpers shared by the export routes. Pure functions (no DB, no request objects), so they are
// unit-tested in tests/core-csv.test.ts against the output the routes produced before this module existed.
//
// Two dialects:
// - Dutch Excel (accountant follow-up export): ';' separator, UTF-8 BOM, CRLF, decimal comma, and
//   phone numbers / numeric codes written as ="..." text formulas so leading zeros survive.
// - Plain CSV (tax invoice records export): ',' separator, LF, amounts as plain numbers, IBANs masked.

import { UserFacingError } from './errors';

export type CsvSeparator = ',' | ';';

/**
 * Text from customers or invoices (names, notes, file names...) can start with = + - @ (or a tab / CR)
 * and would run as a formula in Excel/LibreOffice. A leading ' makes the spreadsheet treat it as text.
 */
export function guardFormula(text: string): string {
  return /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
}

const NEEDS_QUOTES: Record<CsvSeparator, RegExp> = {
  ',': /[",\n\r]/,
  ';': /[";\n\r]/,
};

/** Wrap in double quotes (doubling inner quotes) when the text holds a quote, the separator or a line break. */
export function quoteCsv(text: string, separator: CsvSeparator): string {
  return NEEDS_QUOTES[separator].test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** A text cell: '' for null/undefined, otherwise formula-guarded and quoted for `separator`. */
export function csvTextCell(value: unknown, separator: CsvSeparator): string {
  if (value === null || value === undefined) return '';
  return quoteCsv(guardFormula(String(value)), separator);
}

// ---------------------------------------------------------------------------------------------
// Dutch Excel dialect (accountant export)
// ---------------------------------------------------------------------------------------------

export const EXCEL_NL_SEPARATOR = ';' as const;
const EXCEL_NL_BOM = '﻿';
const EXCEL_NL_NEWLINE = '\r\n';

/** Text cell for the Dutch Excel dialect. */
export function excelNlCell(value: unknown): string {
  return csvTextCell(value, EXCEL_NL_SEPARATOR);
}

/**
 * Phone numbers (+31612345678 / 0612345678) and numeric customer codes as text formulas
 * (="0612345678"): Excel then keeps the leading 0 and shows no apostrophe. Only digits and a
 * leading + pass this check (ASCII 0-9 only), so nothing here can be turned into a real formula;
 * any other value goes through excelNlCell() and its formula guard.
 */
export function excelNlDigitsCell(value: unknown): string {
  const s = String(value ?? '').trim().replace(/[\s\-().]/g, '');
  return /^\+?[0-9]{1,20}$/.test(s) ? `"=""${s}"""` : excelNlCell(value);
}

/** Money with two decimals and a decimal comma (12.5 -> "12,50"); '' when not a finite number. */
export function excelNlAmount(value: string | number | null): string {
  const n = Number(value);
  return Number.isFinite(n) ? n.toFixed(2).replace('.', ',') : '';
}

/** The whole file: BOM + CRLF-joined lines, so Dutch Excel opens it directly with the right encoding. */
export function excelNlDocument(lines: string[]): string {
  return EXCEL_NL_BOM + lines.join(EXCEL_NL_NEWLINE);
}

// ---------------------------------------------------------------------------------------------
// Plain CSV dialect (tax invoice records export)
// ---------------------------------------------------------------------------------------------

export const PLAIN_CSV_SEPARATOR = ',' as const;

/** Text cell for the plain CSV dialect. */
export function plainCsvCell(value: unknown): string {
  return csvTextCell(value, PLAIN_CSV_SEPARATOR);
}

/** A plain number stays a number (negative values work); anything else is handled as guarded text. */
export function plainCsvNumberCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  const s = String(value).trim();
  return /^-?\d+(\.\d+)?$/.test(s) ? s : plainCsvCell(value);
}

/** NL91ABNA0417164300 -> "NL91 **** **** **** 4300": country code, check digits and last 4 only. */
export function maskIban(value: unknown): string {
  if (value === null || value === undefined) return '';
  const s = String(value).replace(/\s+/g, '').toUpperCase();
  if (!s) return '';
  if (s.length < 12) return '****';
  return `${s.slice(0, 4)} **** **** **** ${s.slice(-4)}`;
}

/** The whole file: LF-joined lines, no BOM. */
export function plainCsvDocument(lines: string[]): string {
  return lines.join('\n');
}

// Amount columns of the tax export: written as plain numbers so spreadsheets keep them numeric.
const TAX_NUMERIC_COLUMNS = new Set([
  'subtotal_excl_vat',
  'shipping_amount',
  'discount_amount',
  'vat_rate',
  'vat_amount',
  'total_amount',
]);

const TAX_IBAN_COLUMNS = new Set(['iban']);

/** One cell of the tax export: numbers for amount columns, masked IBAN unless `fullIban`, else text. */
export function taxExportCell(column: string, value: unknown, fullIban: boolean): string {
  if (TAX_NUMERIC_COLUMNS.has(column)) return plainCsvNumberCell(value);
  if (TAX_IBAN_COLUMNS.has(column) && !fullIban) return plainCsvCell(maskIban(value));
  return plainCsvCell(value);
}

/** `value` when it is '' or a real calendar date as YYYY-MM-DD; otherwise a UserFacingError naming `label`. */
export function validDate(value: string, label: string): string {
  if (!value) return '';
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  const d = m ? new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))) : null;
  if (!m || !d || d.toISOString().slice(0, 10) !== value) {
    throw new UserFacingError(`${label} must be a date as YYYY-MM-DD.`);
  }
  return value;
}

export type TaxExportFilters = { q: string; status: string; from: string; to: string };

/** Validated filters of the tax export query string (q, status, from, to). */
export function readTaxExportFilters(params: URLSearchParams): TaxExportFilters {
  const q = (params.get('q') || '').trim();
  const status = (params.get('status') || '').trim();
  const from = validDate((params.get('from') || '').trim(), 'From');
  const to = validDate((params.get('to') || '').trim(), 'To');
  if (q.length > 200) throw new UserFacingError('Search text is too long.');
  if (status && !/^[A-Za-z0-9_-]{1,50}$/.test(status)) throw new UserFacingError('Unknown status.');
  if (from && to && from > to) throw new UserFacingError('From date is after To date.');
  return { q, status, from, to };
}
