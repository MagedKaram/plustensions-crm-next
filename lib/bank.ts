// Expense (bank) invoices. The list/get/update/delete/export code is shared with Goods in
// lib/accounting; the exports below keep the old names working.

import { getRecordColumns } from './accounting/columns';
import { bankQuery } from './accounting/db';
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
import { getCategoryTotals } from './accounting/stats';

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

/** Expense totals per category and currency for invoice dates in [from, to) (bookable only). */
export function getExpenseCategoryTotals(from: string, to: string) {
  return getCategoryTotals(EXPENSES, 'bookable', from, to);
}

/**
 * Category of each expense id (read-only lookup for the list page, which selects the shared list
 * columns only). Empty map when the table has no category column or no ids are given.
 */
export async function getExpenseCategories(ids: number[]): Promise<Map<number, string>> {
  const clean = ids.filter((id) => Number.isSafeInteger(id) && id > 0);
  if (!clean.length) return new Map();
  const columns = await getRecordColumns(EXPENSES);
  if (!columns.has('category')) return new Map();
  const rows = await bankQuery<{ id: number | string; category: string | null }>(
    `SELECT id, category FROM ${EXPENSES.table} WHERE id = ANY($1::int[])`,
    [clean],
  );
  return new Map(rows.filter((r) => r.category).map((r) => [Number(r.id), String(r.category)]));
}
