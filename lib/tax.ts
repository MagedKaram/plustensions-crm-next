// Goods (tax) invoices. The list/get/update/delete/export/statistics code is shared with Expenses
// in lib/accounting; the exports below keep the old names working.

import type { IncludeMode } from './accounting/bookable';
import { GOODS } from './accounting/kinds';
import {
  countUndated,
  deleteRecord,
  getExportRows,
  getRecord,
  listRecords,
  updateRecord,
  type AccountingRecord,
} from './accounting/records';
import type { RecordFilters } from './accounting/sql';
import { getAccountingOverview, getMonthTotalsSince, getRangeTotals } from './accounting/stats';

export { taxQuery } from './accounting/db';
export { TAX_TABLE } from './accounting/kinds';
export { parseLineItems, type LineItem } from './accounting/format';
export { EXPORT_COLUMNS } from './accounting/sql';

export type TaxInvoice = AccountingRecord;

/**
 * Everything the /tax overview shows: per-currency KPIs, top suppliers, months and the status
 * summary over bookable records (or, with mode 'all', every record that is not voided), plus the
 * excluded / undated / voided counts.
 */
export function getTaxOverview(mode: IncludeMode) {
  return getAccountingOverview(GOODS, mode);
}

/** Goods records without an invoice date (not voided). */
export function countUndatedTaxInvoices() {
  return countUndated(GOODS);
}

/** First page (50 rows) of the list; the CRM pages use listRecordPage. */
export function getTaxInvoices(filters: RecordFilters) {
  return listRecords(GOODS, filters);
}

export function getTaxInvoice(id: number) {
  return getRecord(GOODS, id);
}

/** Old status / notes / review reason update (no audit, no lock check); the CRM uses updateRecordFields. */
export function updateTaxInvoice(id: number, status: string, notes: string, reviewReason: string) {
  return updateRecord(GOODS, id, { status, notes, review_reason: reviewReason });
}

export function deleteTaxInvoice(id: number, actor?: string) {
  return deleteRecord(GOODS, id, actor);
}

/** Same filters as the Goods Invoices list, every matching row (no page limit). */
export function getTaxExportRows(filters: RecordFilters = {}) {
  return getExportRows(GOODS, filters);
}

/** Goods totals per currency (count, total, VAT) for invoice dates in [from, to). */
export function getGoodsRangeTotals(mode: IncludeMode, from: string, to: string) {
  return getRangeTotals(GOODS, mode, from, to);
}

/** Goods totals per month and currency for invoice dates on or after `from` (YYYY-MM-DD). */
export function getGoodsMonthTotals(mode: IncludeMode, from: string) {
  return getMonthTotalsSince(GOODS, mode, from);
}
