// Per-kind configuration for the two accounting record tables. Everything that differs between
// Goods (tax invoices) and Expenses (bank invoices) lives here; the code in records.ts, sql.ts,
// actions.ts and app/components/accounting/* is shared and only reads this config.

import type { DeleteInvoiceRoute } from '../delete-everywhere';

import { bankQuery, taxQuery, type AccountingQueryFn } from './db';

export type AccountingKind = 'goods' | 'expenses';

export const ACCOUNTING_KINDS: readonly AccountingKind[] = ['goods', 'expenses'];

const TABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** The env table name when it is a plain SQL identifier, else the default (safe to interpolate). */
export function accountingTableName(raw: string | undefined, fallback: string) {
  const value = raw || fallback;
  return TABLE_NAME.test(value) ? value : fallback;
}

export const TAX_TABLE = accountingTableName(process.env.TAX_INVOICE_TABLE, 'invoice_records');

export const BANK_TABLE = accountingTableName(process.env.BANK_INVOICE_TABLE, 'bank_invoice_records');

export type AccountingLabels = {
  /** 'Goods Invoice' */
  singular: string;
  /** 'Goods Invoices' */
  plural: string;
  /** 'goods invoice' (inside sentences) */
  lower: string;
  /** 'goods invoices' (inside sentences) */
  lowerPlural: string;
  /** 'Goods invoice' (start of a sentence) */
  sentence: string;
  /** 'Goods invoices' (start of a sentence) */
  sentencePlural: string;
};

export type AccountingKindConfig = {
  kind: AccountingKind;
  /** Validated table name (only identifier we ever interpolate into SQL). */
  table: string;
  /** Query function bound to this kind's pool. */
  query: AccountingQueryFn;
  /** Route value for the n8n accounting delete flow (lib/delete-everywhere.ts). */
  deleteRoute: DeleteInvoiceRoute;
  labels: AccountingLabels;
  /** List page URL. */
  listPath: string;
  /** Detail page URL. */
  detailPath: (id: string | number) => string;
  /**
   * Pages whose rows or totals change when a record changes (edit, void, restore, delete). The
   * record's own detail page is revalidated on top of these.
   */
  deleteRevalidatePaths: readonly string[];
  /** crm_audit_log.area of this kind's records. */
  auditArea: 'goods' | 'expenses';
  /** CSV export route of this kind (null: no export). */
  exportPath: string | null;
  /** Upload page linked from the list page (null: no link). */
  uploadPath: string | null;
  /** Columns the list query selects. */
  listColumns: readonly string[];
  /** ORDER BY of the list and export queries. */
  orderBy: string;
  /**
   * The table has an `is_duplicate` column that the UI treats as "duplicate" next to
   * status = 'duplicate'. Static on purpose: Expenses never used the flag, even if a future
   * migration adds it. (Runtime column probing for optional columns: columns.ts.)
   */
  hasIsDuplicate: boolean;
};

const BASE_LIST_COLUMNS = [
  'id',
  'invoice_date',
  'company_name',
  'invoice_number',
  'vat_number',
  'currency',
  'subtotal_excl_vat',
  'vat_amount',
  'total_amount',
  'status',
] as const;

export const GOODS: AccountingKindConfig = {
  kind: 'goods',
  table: TAX_TABLE,
  query: taxQuery,
  deleteRoute: 'current',
  labels: {
    singular: 'Goods Invoice',
    plural: 'Goods Invoices',
    lower: 'goods invoice',
    lowerPlural: 'goods invoices',
    sentence: 'Goods invoice',
    sentencePlural: 'Goods invoices',
  },
  listPath: '/tax/invoices',
  detailPath: (id) => `/tax/invoices/${id}`,
  deleteRevalidatePaths: ['/tax', '/tax/invoices', '/periods'],
  auditArea: 'goods',
  exportPath: '/api/tax/export',
  uploadPath: '/tax/upload',
  listColumns: [...BASE_LIST_COLUMNS, 'is_duplicate', 'google_drive_url'],
  orderBy: 'invoice_date DESC NULLS LAST, created_at DESC',
  hasIsDuplicate: true,
};

export const EXPENSES: AccountingKindConfig = {
  kind: 'expenses',
  table: BANK_TABLE,
  query: bankQuery,
  deleteRoute: 'bank',
  labels: {
    singular: 'Expense Invoice',
    plural: 'Expense Invoices',
    lower: 'expense invoice',
    lowerPlural: 'expense invoices',
    sentence: 'Expense invoice',
    sentencePlural: 'Expense invoices',
  },
  listPath: '/bank',
  detailPath: (id) => `/bank/${id}`,
  deleteRevalidatePaths: ['/bank', '/periods'],
  auditArea: 'expenses',
  exportPath: '/api/bank/export',
  uploadPath: null,
  listColumns: [...BASE_LIST_COLUMNS, 'google_drive_url'],
  // created_at may be missing or NULL in the expenses table.
  orderBy: 'invoice_date DESC NULLS LAST, created_at DESC NULLS LAST',
  hasIsDuplicate: false,
};

const CONFIGS: Record<AccountingKind, AccountingKindConfig> = {
  goods: GOODS,
  expenses: EXPENSES,
};

export function isAccountingKind(value: unknown): value is AccountingKind {
  return value === 'goods' || value === 'expenses';
}

export function accountingKind(kind: AccountingKind | AccountingKindConfig): AccountingKindConfig {
  return typeof kind === 'string' ? CONFIGS[kind] : kind;
}
