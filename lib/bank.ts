// Expense (bank) invoices. The list/get/update/delete/export code is shared with Goods in
// lib/accounting; the exports below keep the old names working.

import { EXPENSES } from './accounting/kinds';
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

export { bankQuery } from './accounting/db';
export { BANK_TABLE } from './accounting/kinds';
export { parseLineItems, type LineItem } from './accounting/format';

export type BankInvoice = AccountingRecord;

/** First page (50 rows) of the list; the CRM pages use listRecordPage. */
export function getBankInvoices(filters: RecordFilters) {
  return listRecords(EXPENSES, filters);
}

export function getBankInvoice(id: number) {
  return getRecord(EXPENSES, id);
}

/** Old status / notes / review reason update (no audit, no lock check); the CRM uses updateRecordFields. */
export function updateBankInvoice(id: number, status: string, notes: string, reviewReason: string) {
  return updateRecord(EXPENSES, id, { status, notes, review_reason: reviewReason });
}

export function deleteBankInvoice(id: number, actor?: string) {
  return deleteRecord(EXPENSES, id, actor);
}

/** Expense records without an invoice date (not voided). */
export function countUndatedBankInvoices() {
  return countUndated(EXPENSES);
}

/** Same filters as the Expense Invoices list, every matching row (no page limit). */
export function getBankExportRows(filters: RecordFilters = {}) {
  return getExportRows(EXPENSES, filters);
}
